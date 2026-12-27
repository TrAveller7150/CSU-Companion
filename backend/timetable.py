"""中南大学教务 OLE XLS 课表解析与本地存储。

公开入口：``handle(action, body, db_path) -> dict``，始终返回 JSON 兼容 dict。

接口约定：
- timetable: 返回已导入课表；无数据时返回空字段与空数组。
- import-timetable:
  body={xlsBase64, firstMonday}；
  xlsBase64 为小文件 base64，firstMonday 留空自动核对，手填须为 YYYY-MM-DD 且为星期一。
  解析完整通过后才在同一个 SQLite 事务中替换课表数据；任何解析/校验失败
  都不修改旧数据。重复导入相同内容与相同 firstMonday 为幂等操作。

返回结构：
- semester: 如 "2026-2027-1"（额外提取班级信息，不保留个人表头）
- firstMonday: "YYYY-MM-DD"
- importedAt: UTC ISO 时间
- courses: [{course, teacher, teacherTitle, dayOfWeek, weekdayLabel,
  periodStart, periodEnd, periodText, weeks, weekText, location, rawText}]
  dayOfWeek 使用 0=星期日, 1=星期一, ..., 6=星期六。
- remarks: [str]，第 9 行无节次实践课/备注，仅保留展示，不假设时间。

错误统一返回 ``{"error": code, "message": 中文提示}``；数据库表与 academic
共用同一个 SQLite 文件但使用独立的 timetable 表。
"""

from __future__ import annotations

import base64
import binascii
from contextlib import closing
import json
import re
import sqlite3
from collections.abc import Mapping
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any

MAX_XLS_BYTES = 44 * 1024
MAX_WEEK_NUMBER = 60

_ERROR_MESSAGES: dict[str, str] = {
    "invalid_request": "请求格式无效。",
    "invalid_db_path": "本机课表存储路径无效。",
    "invalid_first_monday": "第一周周一日期无效，请选择星期一（YYYY-MM-DD）。",
    "calendar_unavailable": "未能核对校历，请手动选择第 1 周周一后重新导入。",
    "invalid_base64": "课表文件内容编码无效，请重新选择 XLS 文件。",
    "invalid_xls": "无法读取该文件，请确认是教务系统导出的 XLS 课表。",
    "xls_reader_unavailable": "当前环境缺少 XLS 解析组件，无法导入课表。",
    "payload_too_large": "课表文件过大，请选择较小的 XLS 文件。",
    "invalid_timetable_format": "课表格式与预期不符，请确认文件完整且未被修改。",
    "invalid_semester": "未能从课表中识别学期信息。",
    "invalid_period": "未能识别课表节次。",
    "invalid_week_spec": "课表周次格式无法解析。",
    "invalid_course_cell": "课表单元格内容无法解析。",
    "storage_error": "本机课表数据库读写失败，已保留原有课表。",
    "internal_error": "服务内部错误，请稍后重试。",
}

_SEMESTER_RE = re.compile(r"(\d{4})\s*[-－—–−]\s*(\d{4})\s*[-－—–−]\s*([12])")
_FIRST_MONDAY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_PERIOD_RE = re.compile(
    r"^(\d+)\s*[-－—–−~～至]\s*(\d+)\s*(?:节次?)?$"
)
_FULLWIDTH_DIGITS = str.maketrans("０１２３４５６７８９", "0123456789")
_WEEK_CHARS_RE = re.compile(
    r"^[0-9０-９\s,，、;；\-－—–−~～至周单双第\[\]【】()（）]+$"
)
_WEEKDAY_NAMES = {
    "星期日": 0,
    "星期天": 0,
    "周日": 0,
    "周天": 0,
    "星期一": 1,
    "周一": 1,
    "星期二": 2,
    "周二": 2,
    "星期三": 3,
    "周三": 3,
    "星期四": 4,
    "周四": 4,
    "星期五": 5,
    "周五": 5,
    "星期六": 6,
    "周六": 6,
}
_WEEKDAY_LABELS = ("星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六")

class TimetableError(Exception):
    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code
        self.message = _ERROR_MESSAGES.get(code, code)


def _error_result(code: str) -> dict[str, str]:
    return {"error": code, "message": _ERROR_MESSAGES.get(code, code)}


def _is_week_line(line: str) -> bool:
    text = line.strip()
    if not text or not re.search(r"\d", text):
        return False
    if not _WEEK_CHARS_RE.fullmatch(text):
        return False
    return any(marker in text for marker in "周单双[]【】")


def parse_weeks(text: str) -> list[int]:
    """把类似 3-6,8-13,15-18[周]、1-16[周](单) 的周次解析为升序周次。"""
    if not isinstance(text, str):
        raise ValueError("week spec must be text")
    raw = text.strip()
    if not raw:
        raise ValueError("empty week spec")
    has_odd = "单" in raw
    has_even = "双" in raw
    if has_odd and has_even:
        raise ValueError("mixed week parity")
    normalized = raw.translate(_FULLWIDTH_DIGITS)
    normalized = re.sub(r"[（）()\[\]【】\s周第]", "", normalized)
    normalized = re.sub(r"[单双]周?", "", normalized)
    weeks: list[int] = []
    for token in re.split(r"[,，、;；]+", normalized):
        token = token.strip()
        if not token:
            continue
        match = re.fullmatch(r"(\d+)(?:[-－—–−~～至](\d+))?", token)
        if match is None:
            raise ValueError("invalid week token")
        start = int(match.group(1))
        end = int(match.group(2)) if match.group(2) is not None else start
        if start < 1 or end < 1 or start > end or end > MAX_WEEK_NUMBER:
            raise ValueError("week number out of range")
        weeks.extend(range(start, end + 1))
    if has_odd:
        weeks = [week for week in weeks if week % 2 == 1]
    elif has_even:
        weeks = [week for week in weeks if week % 2 == 0]
    result = sorted(set(weeks))
    if not result:
        raise ValueError("empty week result")
    return result


def parse_period_label(text: str) -> tuple[int, int]:
    if not isinstance(text, str):
        raise ValueError("period label must be text")
    value = text.strip().translate(_FULLWIDTH_DIGITS)
    match = _PERIOD_RE.fullmatch(value)
    if match is None:
        raise ValueError("invalid period label")
    start = int(match.group(1))
    end = int(match.group(2))
    if start < 1 or end < start or end > 12:
        raise ValueError("period out of range")
    return start, end


def parse_teacher(text: str) -> tuple[str, str]:
    value = (text or "").strip()
    match = re.match(r"^(.*?)[（(](.*?)[)）]\s*$", value)
    if match is None:
        return value, ""
    return match.group(1).strip(), match.group(2).strip()


def _cell_text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    if isinstance(value, bool):
        return ""
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        if value.is_integer():
            return str(int(value))
        return str(value)
    return ""


def _header_label(value: str) -> str:
    return re.sub(r"\s+", "", value)


def _split_cell_blocks(text: str) -> list[list[str]]:
    normalized = text.replace("\r\n", "\n").replace("\r", "\n").strip()
    if not normalized:
        return []
    raw_blocks = [
        block.strip()
        for block in re.split(r"\n[ \t]*\n+", normalized)
        if block.strip()
    ]
    blocks: list[list[str]] = []
    for raw_block in raw_blocks:
        lines = [line.strip() for line in raw_block.split("\n") if line.strip()]
        if not lines:
            continue
        week_indices = [i for i, line in enumerate(lines) if _is_week_line(line)]
        if len(week_indices) <= 1:
            blocks.append(lines)
            continue
        if len(lines) == 4 * len(week_indices) and all(
            week_indices[index] == 4 * index + 2
            for index in range(len(week_indices))
        ):
            for index in range(len(week_indices)):
                blocks.append(lines[4 * index : 4 * index + 4])
            continue
        starts = [max(0, index - 2) for index in week_indices]
        for index, start in enumerate(starts):
            end = starts[index + 1] if index + 1 < len(starts) else len(lines)
            chunk = lines[start:end]
            if chunk:
                blocks.append(chunk)
    return blocks


def _parse_course_block(
    lines: list[str],
    *,
    day_of_week: int,
    period_start: int,
    period_end: int,
) -> dict[str, Any]:
    week_index = next(
        (index for index, line in enumerate(lines) if _is_week_line(line)),
        None,
    )
    if week_index is None:
        raise TimetableError("invalid_week_spec")
    if week_index == 0 or not lines[0].strip():
        raise TimetableError("invalid_course_cell")
    course = lines[0].strip()
    teacher_line = ""
    if week_index > 1:
        teacher_line = " ".join(lines[1:week_index]).strip()
    teacher, teacher_title = parse_teacher(teacher_line)
    try:
        weeks = parse_weeks(lines[week_index])
    except ValueError:
        raise TimetableError("invalid_week_spec") from None
    location = " ".join(lines[week_index + 1 :]).strip()
    return {
        "course": course,
        "teacher": teacher,
        "teacherTitle": teacher_title,
        "dayOfWeek": day_of_week,
        "weekdayLabel": _WEEKDAY_LABELS[day_of_week],
        "periodStart": period_start,
        "periodEnd": period_end,
        "periodText": f"{period_start}-{period_end}",
        "weeks": weeks,
        "weekText": lines[week_index].strip(),
        "location": location,
        "rawText": "\n".join(lines),
    }


def _parse_cell(
    text: str,
    *,
    day_of_week: int,
    period_start: int,
    period_end: int,
) -> list[dict[str, Any]]:
    entries: list[dict[str, Any]] = []
    for block in _split_cell_blocks(text):
        entries.append(
            _parse_course_block(
                block,
                day_of_week=day_of_week,
                period_start=period_start,
                period_end=period_end,
            )
        )
    return entries


def _open_workbook(raw: bytes) -> Any:
    try:
        import xlrd  # type: ignore[import-not-found]
    except Exception:
        raise TimetableError("xls_reader_unavailable") from None
    try:
        return xlrd.open_workbook(file_contents=raw, on_demand=False)
    except Exception:
        raise TimetableError("invalid_xls") from None


def parse_timetable_xls(raw: bytes) -> dict[str, Any]:
    """解析教务 OLE XLS 字节，返回规范化课表；不读取个人表头。"""
    if not isinstance(raw, (bytes, bytearray)) or len(raw) == 0:
        raise TimetableError("invalid_xls")
    if len(raw) > MAX_XLS_BYTES:
        raise TimetableError("payload_too_large")
    workbook = _open_workbook(bytes(raw))
    try:
        nsheets = int(getattr(workbook, "nsheets", 0) or 0)
        if nsheets < 1:
            raise TimetableError("invalid_xls")
        sheet = workbook.sheet_by_index(0)
        nrows = int(sheet.nrows)
        ncols = int(sheet.ncols)
    except TimetableError:
        raise
    except Exception:
        raise TimetableError("invalid_xls") from None

    if nrows < 9 or ncols < 8:
        raise TimetableError("invalid_timetable_format")

    row1_text = " ".join(
        _cell_text(sheet.cell_value(1, col)) for col in range(ncols)
    )
    semester_match = _SEMESTER_RE.search(row1_text)
    if semester_match is None:
        raise TimetableError("invalid_semester")
    semester = (
        f"{semester_match.group(1)}-{semester_match.group(2)}-"
        f"{semester_match.group(3)}"
    )

    weekday_columns: dict[int, int] = {}
    for col in range(1, ncols):
        label = _header_label(_cell_text(sheet.cell_value(2, col)))
        day = _WEEKDAY_NAMES.get(label)
        if day is not None:
            weekday_columns[col] = day
    if len(weekday_columns) != 7 or set(weekday_columns.values()) != set(range(7)):
        raise TimetableError("invalid_timetable_format")

    period_rows: list[tuple[int, int, int]] = []
    for row_index in range(3, 9):
        label = _cell_text(sheet.cell_value(row_index, 0)).strip()
        try:
            period_start, period_end = parse_period_label(label)
        except ValueError:
            raise TimetableError("invalid_period") from None
        period_rows.append((row_index, period_start, period_end))

    courses: list[dict[str, Any]] = []
    for row_index, period_start, period_end in period_rows:
        for col, day_of_week in sorted(weekday_columns.items()):
            cell = _cell_text(sheet.cell_value(row_index, col))
            if not cell.strip():
                continue
            courses.extend(
                _parse_cell(
                    cell,
                    day_of_week=day_of_week,
                    period_start=period_start,
                    period_end=period_end,
                )
            )

    remarks: list[str] = []
    if nrows > 9:
        for col in range(ncols):
            text = (
                _cell_text(sheet.cell_value(9, col))
                .replace("\r\n", "\n")
                .replace("\r", "\n")
                .strip()
            )
            if not text:
                continue
            if text in ("备注", "备注：", "备注:"):
                continue
            remarks.append(text)

    result = dict(semester=semester, courses=courses, remarks=remarks)
    match = re.search(r'班级\s*[:：]\s*([\u4e00-\u9fff]{2,24})(\d{2})(\d{2})(?!\d)', row1_text)
    if match and 0 < int(match[3]) and 0 <= int(semester[:4])-2000-int(match[2]) <= 8:
        result['profile'] = dict(major=match[1],year=2000+int(match[2]),number=int(match[3]))
    return result


def validate_first_monday(value: Any) -> str:
    if not isinstance(value, str):
        raise TimetableError("invalid_first_monday")
    text = value.strip()
    if not _FIRST_MONDAY_RE.fullmatch(text):
        raise TimetableError("invalid_first_monday")
    try:
        parsed = date.fromisoformat(text)
    except ValueError:
        raise TimetableError("invalid_first_monday") from None
    if parsed.weekday() != 0:
        raise TimetableError("invalid_first_monday")
    return text


def resolve_monday(semester, existing):
    if existing and existing.get("semester") == semester and existing.get("firstMonday"):
        return existing["firstMonday"]
    import term_calendar
    return term_calendar.lookup(semester)


def _decode_xls_base64(value: Any) -> bytes:
    if not isinstance(value, str) or not value.strip():
        raise TimetableError("invalid_base64")
    compact = re.sub(r"\s+", "", value)
    try:
        raw = base64.b64decode(compact, validate=True)
    except (binascii.Error, ValueError):
        raise TimetableError("invalid_base64") from None
    if not raw:
        raise TimetableError("invalid_base64")
    if len(raw) > MAX_XLS_BYTES:
        raise TimetableError("payload_too_large")
    return raw


def _timetable(db_path: Any, incoming: dict | None = None) -> dict:
    # 只整体替换一份学期课表。原始文件和个人表头不入库。
    if not isinstance(db_path, (str, Path)) or not str(db_path).strip():
        raise TimetableError("invalid_db_path")
    Path(db_path).parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(db_path)) as db, db:
        db.execute("CREATE TABLE IF NOT EXISTS timetable (id INTEGER PRIMARY KEY CHECK(id=1), "
                   "content TEXT NOT NULL, imported_at TEXT NOT NULL)")
        if incoming is not None:
            db.execute("INSERT INTO timetable VALUES(1, ?, ?) ON CONFLICT(id) DO UPDATE SET "
                       "content=excluded.content, imported_at=excluded.imported_at "
                       "WHERE timetable.content <> excluded.content",
                       (json.dumps(incoming, ensure_ascii=False), datetime.now(timezone.utc).isoformat()))
        row = db.execute("SELECT content, imported_at FROM timetable WHERE id=1").fetchone()
        if not row:
            return dict(semester="", firstMonday="", importedAt="", courses=[], remarks=[])
        return apply_lessons(db, dict(json.loads(row[0]), importedAt=row[1]))


def lesson_fields(value):
    day = date.fromisoformat(value["date"])
    start, end = value["start"], value["end"]
    location, cancel = value["location"], value["cancel"]
    if (type(start) is not int or type(end) is not int or not 1 <= start <= end <= 12
            or type(cancel) is not bool or not isinstance(location, str) or len(location) > 200):
        raise ValueError()
    return dict(date=day.isoformat(), start=start, end=end, location=location.strip(), cancel=cancel)


def lesson_week(table, day):
    week = (day - date.fromisoformat(table["firstMonday"])).days // 7 + 1
    if not 1 <= week <= 53:
        raise ValueError()
    return week


def apply_lessons(db, table):
    db.execute("CREATE TABLE IF NOT EXISTS lesson_changes(stamp TEXT, idx INTEGER, week INTEGER, "
               "content TEXT, PRIMARY KEY(stamp,idx,week))")
    changes = []
    for idx, week, raw in db.execute("SELECT idx, week, content FROM lesson_changes WHERE stamp=?",
                                     (table["importedAt"],)):
        item = json.loads(raw)
        required = item.get("taskIds", [item["taskId"]] if item.get("taskId") else [])
        if item.get("restored") or any(not db.execute(
                "SELECT 1 FROM placements WHERE task_id=? AND slot IS NOT NULL",(task,)).fetchone() for task in required):
            continue
        course = table["courses"][idx]
        course["weeks"].remove(week)
        changes.append(dict(item, idx=idx, week=week, course=course["course"]))
        if not item["cancel"]:
            day = date.fromisoformat(item["date"])
            table["courses"].append(dict(course, weeks=[lesson_week(table, day)],
                dayOfWeek=day.isoweekday() % 7, periodStart=item["start"], periodEnd=item["end"],
                location=item["location"], periodText=f"{item['start']}-{item['end']}节",
                weekText=f"第{lesson_week(table, day)}周", weekdayLabel="星期"+"一二三四五六日"[day.weekday()]))
    if changes:
        table["changes"] = changes
        table["courses"] = [c for c in table["courses"] if c["weeks"]]
    return table


def save_lesson(path, body):
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        raw, stamp = db.execute("SELECT content, imported_at FROM timetable WHERE id=1").fetchone()
        table = json.loads(raw)
        idx, week = body["idx"], body["week"]
        if (stamp != body["stamp"] or type(idx) is not int or type(week) is not int
                or not 0 <= idx < len(table["courses"]) or week not in table["courses"][idx]["weeks"]):
            raise ValueError()
        if body.get("undo") is True:
            db.execute("UPDATE lesson_changes SET content=? WHERE stamp=? AND idx=? AND week=?",
                       (json.dumps(dict(restored=True)),stamp,idx,week))
        else:
            value = lesson_fields(body)
            lesson_week(table, date.fromisoformat(value["date"]))
            db.execute("INSERT OR REPLACE INTO lesson_changes VALUES(?,?,?,?)",
                       (stamp, idx, week, json.dumps(value)))
        return {"ok": True}


def handle(action: Any, body: Any, db_path: Any) -> dict[str, Any]:
    """执行 timetable / import-timetable，始终返回 JSON 兼容 dict。"""
    try:
        if not isinstance(action, str):
            raise TimetableError("invalid_request")
        if body is None:
            body = {}
        if not isinstance(body, Mapping):
            raise TimetableError("invalid_request")
        if action == "timetable":
            return _timetable(db_path)
        if action == "import-timetable":
            value = body.get("firstMonday")
            monday = None if value in (None, "") else validate_first_monday(value)
            parsed = parse_timetable_xls(_decode_xls_base64(body.get("xlsBase64")))
            if not parsed["courses"]:
                raise TimetableError("invalid_timetable_format")
            if not monday:
                monday = resolve_monday(parsed["semester"], _timetable(db_path))
                if not monday:
                    raise TimetableError("calendar_unavailable")
            return _timetable(db_path, dict(parsed, firstMonday=monday))
        raise TimetableError("invalid_request")
    except TimetableError as exc:
        return {"error": exc.code, "message": exc.message}
    except sqlite3.Error:
        return _error_result("storage_error")
    except OSError:
        return _error_result("storage_error")
    except Exception:
        return _error_result("internal_error")
