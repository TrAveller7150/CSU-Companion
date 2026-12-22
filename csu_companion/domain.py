"""协议校验、规则候选、截止时间解析与建议排序等纯领域逻辑。"""

from __future__ import annotations

import json
import math
import re
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Mapping


SUPPORTED_PLATFORMS = ("qq",)
SUPPORTED_COVERAGE = "unverified"
CANDIDATE_KINDS = ("homework", "exam", "postponement")
TASK_STATUSES = ("pending", "done")
CANDIDATE_STATUSES = ("pending", "confirmed", "dismissed")

_PACKAGE_KEYS = frozenset(
    {
        "version",
        "platform",
        "accountAlias",
        "groupAlias",
        "start",
        "endExclusive",
        "exportedAt",
        "coverage",
        "messages",
    }
)
_MESSAGE_KEYS = frozenset({"id", "sentAt", "text"})
_HEX64 = re.compile(r"^[0-9a-f]{64}$")
_MAX_EPOCH = 10_000_000_000


class ValidationError(ValueError):
    """输入数据不符合 QQ v1 协议或表单校验失败。"""


class ImportConflictError(ValueError):
    """同一消息标识出现不同内容，整批导入必须回滚。"""


def _reject_constant(value: str) -> Any:
    raise ValidationError(f"JSON 不允许非有限数值：{value}")


def _unique_object(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ValidationError(f"JSON 对象包含重复字段：{key}")
        result[key] = value
    return result


def parse_package_json(text: str) -> Any:
    """严格解析 JSON：拒绝重复字段、NaN 与 Infinity。"""
    if not isinstance(text, str):
        raise ValidationError("JSON 内容必须是文本")
    try:
        return json.loads(
            text,
            object_pairs_hook=_unique_object,
            parse_constant=_reject_constant,
        )
    except ValidationError:
        raise
    except json.JSONDecodeError as exc:
        raise ValidationError(
            f"JSON 语法错误（第 {exc.lineno} 行第 {exc.colno} 列）：{exc.msg}"
        ) from exc


def load_package_file(path: str | Path) -> dict[str, Any]:
    """读取并严格校验一个 QQ v1 JSON 文件。"""
    try:
        text = Path(path).read_text(encoding="utf-8-sig")
    except (OSError, UnicodeError) as exc:
        raise ValidationError(f"无法读取 JSON 文件：{exc}") from exc
    return validate_package(parse_package_json(text))


def _require_int(value: Any, label: str) -> int:
    if type(value) is not int:
        raise ValidationError(f"{label} 必须是整数")
    return value


def _require_alias(value: Any, label: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValidationError(f"{label} 必须是非空文本")
    if value != value.strip():
        raise ValidationError(f"{label} 不能包含首尾空白")
    return value


def validate_package(package: Any) -> dict[str, Any]:
    """严格校验 QQ v1 导出包，返回规范化后的新字典。"""
    if not isinstance(package, dict):
        raise ValidationError("导入包顶层必须是 JSON 对象")

    keys = set(package)
    missing = _PACKAGE_KEYS - keys
    extra = keys - _PACKAGE_KEYS
    if missing:
        raise ValidationError(f"导入包缺少字段：{', '.join(sorted(missing))}")
    if extra:
        raise ValidationError(f"导入包包含未知字段：{', '.join(sorted(extra))}")

    version = _require_int(package["version"], "version")
    if version != 1:
        raise ValidationError("仅支持 version=1 的导出包")

    platform = package["platform"]
    if not isinstance(platform, str) or platform not in SUPPORTED_PLATFORMS:
        raise ValidationError("仅支持 platform=qq")

    coverage = package["coverage"]
    if coverage != SUPPORTED_COVERAGE:
        raise ValidationError("仅接受 coverage=unverified 的导出包")

    account_alias = _require_alias(package["accountAlias"], "accountAlias")
    group_alias = _require_alias(package["groupAlias"], "groupAlias")

    start = _require_int(package["start"], "start")
    end_exclusive = _require_int(package["endExclusive"], "endExclusive")
    exported_at = _require_int(package["exportedAt"], "exportedAt")
    if not 0 < start < _MAX_EPOCH:
        raise ValidationError("start 必须是正的 Unix 秒时间戳")
    if not start < end_exclusive < _MAX_EPOCH:
        raise ValidationError("endExclusive 必须大于 start 且在有效时间范围内")
    if not 0 < exported_at < _MAX_EPOCH:
        raise ValidationError("exportedAt 必须是正的 Unix 秒时间戳")

    raw_messages = package["messages"]
    if type(raw_messages) is not list:
        raise ValidationError("messages 必须是数组")

    messages: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for index, item in enumerate(raw_messages):
        where = f"messages[{index}]"
        if not isinstance(item, dict):
            raise ValidationError(f"{where} 必须是对象")
        item_keys = set(item)
        item_missing = _MESSAGE_KEYS - item_keys
        item_extra = item_keys - _MESSAGE_KEYS
        if item_missing:
            raise ValidationError(
                f"{where} 缺少字段：{', '.join(sorted(item_missing))}"
            )
        if item_extra:
            raise ValidationError(
                f"{where} 包含未知字段：{', '.join(sorted(item_extra))}"
            )

        message_id = item["id"]
        if not isinstance(message_id, str) or not _HEX64.fullmatch(message_id):
            raise ValidationError(f"{where}.id 必须是 64 位小写十六进制 SHA-256")
        if message_id in seen_ids:
            raise ValidationError(f"{where}.id 在同一导入包内重复")
        seen_ids.add(message_id)

        sent_at = _require_int(item["sentAt"], f"{where}.sentAt")
        if not start <= sent_at < end_exclusive:
            raise ValidationError(f"{where}.sentAt 超出导入包时间范围")

        text = item["text"]
        if not isinstance(text, str) or not text.strip():
            raise ValidationError(f"{where}.text 必须是非空文本")
        if "\x00" in text:
            raise ValidationError(f"{where}.text 不能包含 NUL 字符")

        messages.append({"id": message_id, "sentAt": sent_at, "text": text})

    return {
        "version": 1,
        "platform": platform,
        "accountAlias": account_alias,
        "groupAlias": group_alias,
        "start": start,
        "endExclusive": end_exclusive,
        "exportedAt": exported_at,
        "coverage": coverage,
        "messages": messages,
    }


@dataclass(frozen=True)
class DetectedCandidate:
    """规则识别出的候选，供人工确认。"""

    kind: str
    rule_name: str
    suggested_deadline: int | None


_HOMEWORK_RE = re.compile(
    r"作业|实验|报告|论文|习题|练习|课程设计|大作业|提交|截止|\bddl\b",
    re.IGNORECASE,
)
_EXAM_RE = re.compile(
    r"考试|测验|期中|期末|小测|随堂测|考场|监考|\bexam\b|\bquiz\b",
    re.IGNORECASE,
)
_POSTPONE_RE = re.compile(
    r"改到|改成|改至|改期|延期|推迟|顺延|延后|调整到|调到|延至|改时间",
    re.IGNORECASE,
)
_RULE_DEFS = (
    ("homework", _HOMEWORK_RE, "作业与提交"),
    ("exam", _EXAM_RE, "考试安排"),
    ("postponement", _POSTPONE_RE, "延期调整"),
)

_WEEKDAYS = {"一": 0, "二": 1, "三": 2, "四": 3, "五": 4, "六": 5, "日": 6, "天": 6}
_PERIOD_OFFSET = {"上午": 0, "下午": 12, "晚上": 12, "中午": 12}

_ABS_DATE_RE = re.compile(
    r"(?<!\d)(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?"
    r"(?:\s*(上午|下午|晚上|中午)?\s*(\d{1,2})\s*[:：]\s*(\d{2}))?"
)
_MONTH_DAY_RE = re.compile(
    r"(?<!\d)(\d{1,2})\s*月\s*(\d{1,2})\s*日"
    r"(?:\s*(上午|下午|晚上|中午)?\s*(\d{1,2})\s*[:：]\s*(\d{2}))?"
)
_RELATIVE_RE = re.compile(
    r"(今天|明天|后天)(?:\s*(上午|下午|晚上|中午)?\s*(\d{1,2})\s*[:：]\s*(\d{2}))?"
)
_WEEKDAY_RE = re.compile(
    r"(?:周|星期|礼拜)([一二三四五六日天])"
    r"(?:\s*(上午|下午|晚上|中午)?\s*(\d{1,2})\s*[:：]\s*(\d{2}))?"
)


def _local_tz(sent_at: int) -> Any:
    return datetime.fromtimestamp(sent_at).astimezone().tzinfo


def _make_time(
    tz: Any,
    year: int,
    month: int,
    day: int,
    hour: int | None,
    minute: int | None,
    period: str | None,
) -> datetime | None:
    hh = 23 if hour is None else hour
    mm = 59 if minute is None else minute
    if period in _PERIOD_OFFSET and hour is not None and hh < 12:
        hh += _PERIOD_OFFSET[period]
    if not 0 <= hh <= 23 or not 0 <= mm <= 59:
        return None
    try:
        return datetime(year, month, day, hh, mm, tzinfo=tz)
    except ValueError:
        return None


def parse_deadline_hint(text: str, sent_at: int, tz: Any = None) -> int | None:
    """从中文通知中尽力提取截止时间；无法确定时返回 None，交给人工填写。"""
    if not isinstance(text, str) or not text.strip():
        return None
    if tz is None:
        tz = _local_tz(sent_at)
    base = datetime.fromtimestamp(sent_at, tz)

    match = _ABS_DATE_RE.search(text)
    if match:
        year, month, day = int(match.group(1)), int(match.group(2)), int(match.group(3))
        candidate = _make_time(
            tz,
            year,
            month,
            day,
            int(match.group(5)) if match.group(5) else None,
            int(match.group(6)) if match.group(6) else None,
            match.group(4),
        )
        if candidate is not None:
            return int(candidate.timestamp())

    match = _MONTH_DAY_RE.search(text)
    if match:
        month, day = int(match.group(1)), int(match.group(2))
        candidate = _make_time(
            tz,
            base.year,
            month,
            day,
            int(match.group(4)) if match.group(4) else None,
            int(match.group(5)) if match.group(5) else None,
            match.group(3),
        )
        if candidate is not None:
            if candidate < base - timedelta(days=180):
                candidate = candidate.replace(year=base.year + 1)
            return int(candidate.timestamp())

    match = _RELATIVE_RE.search(text)
    if match:
        delta_days = {"今天": 0, "明天": 1, "后天": 2}[match.group(1)]
        target = base + timedelta(days=delta_days)
        candidate = _make_time(
            tz,
            target.year,
            target.month,
            target.day,
            int(match.group(3)) if match.group(3) else None,
            int(match.group(4)) if match.group(4) else None,
            match.group(2),
        )
        if candidate is not None:
            return int(candidate.timestamp())

    match = _WEEKDAY_RE.search(text)
    if match:
        target_index = _WEEKDAYS[match.group(1)]
        delta_days = (target_index - base.weekday()) % 7
        target = base + timedelta(days=delta_days)
        candidate = _make_time(
            tz,
            target.year,
            target.month,
            target.day,
            int(match.group(3)) if match.group(3) else None,
            int(match.group(4)) if match.group(4) else None,
            match.group(2),
        )
        if candidate is not None:
            if delta_days == 0 and candidate < base:
                candidate += timedelta(days=7)
            return int(candidate.timestamp())

    return None


def detect_candidates(
    text: str, sent_at: int, tz: Any = None
) -> list[DetectedCandidate]:
    """按确定性关键词规则标记作业、考试与延期候选。"""
    if not isinstance(text, str) or not text.strip():
        return []
    suggested = parse_deadline_hint(text, sent_at, tz=tz)
    found: list[DetectedCandidate] = []
    for kind, pattern, label in _RULE_DEFS:
        match = pattern.search(text)
        if match:
            found.append(
                DetectedCandidate(
                    kind=kind,
                    rule_name=f"{label}：{match.group(0)}",
                    suggested_deadline=suggested,
                )
            )
    return found


def parse_local_datetime(text: str, tz: Any = None) -> int:
    """解析人工输入的本地时间（YYYY-MM-DD HH:MM）并返回 Unix 秒。"""
    if not isinstance(text, str) or not text.strip():
        raise ValidationError("请输入截止时间，格式为 YYYY-MM-DD HH:MM")
    raw = text.strip()
    parsed: datetime | None = None
    for fmt in ("%Y-%m-%d %H:%M", "%Y/%m/%d %H:%M", "%Y-%m-%d %H:%M:%S"):
        try:
            parsed = datetime.strptime(raw, fmt)
            break
        except ValueError:
            continue
    if parsed is None:
        raise ValidationError("截止时间格式应为 YYYY-MM-DD HH:MM")
    if tz is not None:
        parsed = parsed.replace(tzinfo=tz)
    timestamp = int(parsed.timestamp())
    if timestamp <= 0:
        raise ValidationError("截止时间必须在 1970 年之后")
    return timestamp


def format_local(ts: int | None, tz: Any = None) -> str:
    """把 Unix 秒格式化为本地 YYYY-MM-DD HH:MM；空值显示为占位符。"""
    if ts is None:
        return "—"
    dt = datetime.fromtimestamp(int(ts), tz) if tz is not None else datetime.fromtimestamp(int(ts))
    return dt.strftime("%Y-%m-%d %H:%M")


def _required_text(value: Any, label: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValidationError(f"{label}不能为空")
    return value.strip()


def _required_number(value: Any, label: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValidationError(f"{label}必须是数字")
    number = float(value)
    if not math.isfinite(number):
        raise ValidationError(f"{label}必须是有限数字")
    return number


def validate_task_fields(
    *,
    course: Any,
    title: Any,
    deadline: Any,
    estimated_hours: Any,
    weight: Any,
    evidence: Any,
) -> dict[str, Any]:
    """校验人工确认/编辑任务时填写的字段。"""
    cleaned_course = _required_text(course, "课程")
    cleaned_title = _required_text(title, "任务标题")
    cleaned_evidence = _required_text(evidence, "原文证据")
    if type(deadline) is not int or deadline <= 0:
        raise ValidationError("截止时间必须是有效的 Unix 秒时间戳")
    hours = _required_number(estimated_hours, "预估工时")
    if not 0 < hours <= 1000:
        raise ValidationError("预估工时必须大于 0 且不超过 1000 小时")
    grade_weight = _required_number(weight, "成绩权重")
    if not 0 < grade_weight <= 100:
        raise ValidationError("成绩权重必须大于 0 且不超过 100（百分比）")
    return {
        "course": cleaned_course,
        "title": cleaned_title,
        "deadline": deadline,
        "estimated_hours": hours,
        "weight": grade_weight,
        "evidence": cleaned_evidence,
    }


def recommendation_sort_key(task: Mapping[str, Any]) -> tuple[Any, ...]:
    """建议顺序：截止升序；同截止按成绩权重降序，再按工时降序与编号稳定排序。"""
    return (
        int(task["deadline"]),
        -float(task["weight"]),
        -float(task["estimated_hours"]),
        int(task["id"]),
    )
