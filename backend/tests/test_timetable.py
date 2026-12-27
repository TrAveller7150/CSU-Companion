"""课表解析与本地存储测试：仅使用临时库与合成工作簿，不联网、不读真实文件。"""

from __future__ import annotations

import base64
import importlib.util
import io
import json
import sqlite3
from contextlib import closing
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

BACKEND_DIR = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("csu_timetable", BACKEND_DIR / "timetable.py")
assert SPEC is not None and SPEC.loader is not None
timetable = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = timetable
SPEC.loader.exec_module(timetable)

MONDAY = "2026-08-31"


class FakeSheet:
    def __init__(self, rows: list[list[object]]) -> None:
        self._rows = rows
        self.nrows = len(rows)
        self.ncols = max((len(row) for row in rows), default=0)

    def cell_value(self, rowx: int, colx: int) -> object:
        row = self._rows[rowx]
        return row[colx] if colx < len(row) else ""


class FakeWorkbook:
    def __init__(self, rows: list[list[object]]) -> None:
        self._sheet = FakeSheet(rows)
        self.nsheets = 1

    def sheet_by_index(self, index: int) -> FakeSheet:
        if index != 0:
            raise IndexError(index)
        return self._sheet


def make_rows() -> list[list[object]]:
    rows: list[list[object]] = [
        ["2026-2027学年第一学期个人课表 张三 学号20260001"],
        ["学期：2026-2027-1", "姓名：张三"],
        ["", "星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"],
    ]
    for label in ("1－2", "3－4", "5－6", "7－8", "9－10", "11－12"):
        rows.append([label] + [" "] * 7)
    rows.append(["备注", " "])
    return rows


def encode_base64(raw: bytes) -> str:
    return base64.b64encode(raw).decode("ascii")


class TimetableParseTests(unittest.TestCase):
    def test_parse_weeks_ranges_parity_and_invalid(self) -> None:
        self.assertEqual(
            timetable.parse_weeks("3-6,8-13,15-18[周]"),
            list(range(3, 7)) + list(range(8, 14)) + list(range(15, 19)),
        )
        self.assertEqual(timetable.parse_weeks("7,11[周]"), [7, 11])
        self.assertEqual(timetable.parse_weeks("1-8[周](单)"), [1, 3, 5, 7])
        self.assertEqual(timetable.parse_weeks("2-8[周]双周"), [2, 4, 6, 8])
        self.assertEqual(timetable.parse_weeks("1－4[周]"), [1, 2, 3, 4])
        self.assertEqual(timetable.parse_weeks("第3-5周"), [3, 4, 5])
        for invalid in ("", "abc", "0-4[周]", "5-3[周]", "1-4[周](单)(双)", "1-99[周]"):
            with self.subTest(invalid=invalid):
                with self.assertRaises(ValueError):
                    timetable.parse_weeks(invalid)

    def test_parse_period_and_teacher(self) -> None:
        self.assertEqual(timetable.parse_period_label("1－2"), (1, 2))
        self.assertEqual(timetable.parse_period_label("3-4节"), (3, 4))
        self.assertEqual(timetable.parse_period_label("11－12 节次"), (11, 12))
        for invalid in ("", "节次", "12-1", "0-2", "13-14"):
            with self.subTest(invalid=invalid):
                with self.assertRaises(ValueError):
                    timetable.parse_period_label(invalid)
        self.assertEqual(timetable.parse_teacher("李老师(讲师)"), ("李老师", "讲师"))
        self.assertEqual(timetable.parse_teacher("王老师()"), ("王老师", ""))
        self.assertEqual(timetable.parse_teacher("张老师"), ("张老师", ""))

    def test_parse_sheet_multi_course_parity_remarks_and_no_personal_header(self) -> None:
        rows = make_rows()
        rows[3][2] = (
            "数据库\n李老师(讲师)\n7,11[周]\n教学楼502\n\n"
            "操作系统\n王老师()\n6[周]\n教学楼302"
        )
        rows[4][1] = "操作系统实验\n王老师()\n3-6,8-13,15-18[周]\n实验楼301"
        rows[5][3] = (
            "大学英语\n赵老师(副教授)\n1-8[周](单)\n外语楼101\n\n"
            "体育\n钱老师()\n1-8[周](双)\n操场"
        )
        rows[9] = ["备注", "数据库实践课（无节次）\n请查看群通知"]

        with mock.patch.object(
            timetable, "_open_workbook", return_value=FakeWorkbook(rows)
        ) as opener:
            parsed = timetable.parse_timetable_xls(b"synthetic-xls-bytes")

        opener.assert_called_once_with(b"synthetic-xls-bytes")
        self.assertEqual(parsed["semester"], "2026-2027-1")
        self.assertEqual(parsed["remarks"], ["数据库实践课（无节次）\n请查看群通知"])

        by_course = {item["course"]: item for item in parsed["courses"]}
        self.assertEqual(
            set(by_course),
            {"数据库", "操作系统", "操作系统实验", "大学英语", "体育"},
        )
        db = by_course["数据库"]
        self.assertEqual(db["teacher"], "李老师")
        self.assertEqual(db["teacherTitle"], "讲师")
        self.assertEqual(db["dayOfWeek"], 1)
        self.assertEqual(db["weekdayLabel"], "星期一")
        self.assertEqual((db["periodStart"], db["periodEnd"]), (1, 2))
        self.assertEqual(db["periodText"], "1-2")
        self.assertEqual(db["weeks"], [7, 11])
        self.assertEqual(db["weekText"], "7,11[周]")
        self.assertEqual(db["location"], "教学楼502")

        self.assertEqual(by_course["操作系统"]["location"], "教学楼302")
        self.assertEqual(by_course["操作系统"]["teacherTitle"], "")
        self.assertEqual(by_course["操作系统实验"]["dayOfWeek"], 0)
        self.assertEqual(by_course["操作系统实验"]["periodStart"], 3)
        self.assertEqual(
            by_course["操作系统实验"]["weeks"],
            list(range(3, 7)) + list(range(8, 14)) + list(range(15, 19)),
        )
        self.assertEqual(by_course["大学英语"]["weeks"], [1, 3, 5, 7])
        self.assertEqual(by_course["体育"]["weeks"], [2, 4, 6, 8])
        self.assertNotIn("数据库实践课（无节次）", by_course)

        serialized = json.dumps(parsed, ensure_ascii=False)
        self.assertNotIn("张三", serialized)
        self.assertNotIn("学号20260001", serialized)
        self.assertNotIn("个人课表", serialized)

    def test_multiple_courses_without_blank_line_are_supported(self) -> None:
        rows = make_rows()
        rows[3][2] = (
            "课程一\n甲老师()\n1-2[周]\n一教101\n"
            "课程二\n乙老师(助教)\n3-4[周]\n一教102"
        )
        with mock.patch.object(
            timetable, "_open_workbook", return_value=FakeWorkbook(rows)
        ):
            parsed = timetable.parse_timetable_xls(b"synthetic")
        self.assertEqual(
            [(item["course"], item["weeks"], item["location"]) for item in parsed["courses"]],
            [("课程一", [1, 2], "一教101"), ("课程二", [3, 4], "一教102")],
        )

    def test_invalid_workbook_shape_and_cells_raise_friendly_codes(self) -> None:
        bad_period = make_rows()
        bad_period[3][0] = "节次"
        with mock.patch.object(
            timetable, "_open_workbook", return_value=FakeWorkbook(bad_period)
        ):
            with self.assertRaises(timetable.TimetableError) as context:
                timetable.parse_timetable_xls(b"synthetic")
        self.assertEqual(context.exception.code, "invalid_period")

        bad_week = make_rows()
        bad_week[3][2] = "数据库\n李老师(讲师)\n教学楼502"
        with mock.patch.object(
            timetable, "_open_workbook", return_value=FakeWorkbook(bad_week)
        ):
            with self.assertRaises(timetable.TimetableError) as context:
                timetable.parse_timetable_xls(b"synthetic")
        self.assertEqual(context.exception.code, "invalid_week_spec")

        bad_semester = make_rows()
        bad_semester[1] = ["没有学期信息"]
        with mock.patch.object(
            timetable, "_open_workbook", return_value=FakeWorkbook(bad_semester)
        ):
            with self.assertRaises(timetable.TimetableError) as context:
                timetable.parse_timetable_xls(b"synthetic")
        self.assertEqual(context.exception.code, "invalid_semester")

        bad_header = make_rows()
        bad_header[2] = ["", "星期日", "星期一", "星期二"]
        with mock.patch.object(
            timetable, "_open_workbook", return_value=FakeWorkbook(bad_header)
        ):
            with self.assertRaises(timetable.TimetableError) as context:
                timetable.parse_timetable_xls(b"synthetic")
        self.assertEqual(context.exception.code, "invalid_timetable_format")


class TimetableStorageTests(unittest.TestCase):
    def setUp(self) -> None:
        self._temp = tempfile.TemporaryDirectory()
        self.addCleanup(self._temp.cleanup)
        self.db_path = Path(self._temp.name) / "academic.sqlite3"

    def rows_with_courses(self) -> list[list[object]]:
        rows = make_rows()
        rows[3][2] = (
            "数据库\n李老师(讲师)\n7,11[周]\n教学楼502\n\n"
            "操作系统\n王老师()\n6[周]\n教学楼302"
        )
        rows[9] = ["备注", "数据库实践课（无节次）"]
        return rows

    def import_rows(
        self,
        rows: list[list[object]],
        *,
        first_monday: str = MONDAY,
        raw: bytes = b"synthetic-xls",
    ) -> dict:
        with mock.patch.object(
            timetable, "_open_workbook", return_value=FakeWorkbook(rows)
        ):
            return timetable.handle(
                "import-timetable",
                {"xlsBase64": encode_base64(raw), "firstMonday": first_monday},
                self.db_path,
            )

    def state(self) -> dict:
        return timetable.handle("timetable", {}, self.db_path)

    def test_automatic_calendar_and_manual_override(self):
        rows = self.rows_with_courses()
        with mock.patch("term_calendar.lookup", return_value="2026-09-07") as lookup:
            self.assertEqual(self.import_rows(rows, first_monday="")["firstMonday"], "2026-09-07")
            manual = self.import_rows(rows, first_monday=MONDAY)
            self.assertEqual(self.import_rows(rows, first_monday=""), manual)
            lookup.assert_called_once_with("2026-2027-1")
            rows[1][0] = "学期：2026-2027-2"
            lookup.return_value = None
            self.assertEqual(self.import_rows(rows, first_monday="")["error"], "calendar_unavailable")
            self.assertEqual(self.state(), manual)

    def test_empty_state_import_idempotent_restart_and_tables(self) -> None:
        empty = self.state()
        self.assertEqual(
            empty,
            {
                "semester": "",
                "firstMonday": "",
                "importedAt": "",
                "courses": [],
                "remarks": [],
            },
        )

        rows = self.rows_with_courses()
        first = self.import_rows(rows)
        self.assertNotIn("error", first)
        self.assertEqual(first["semester"], "2026-2027-1")
        self.assertEqual(first["firstMonday"], MONDAY)
        self.assertTrue(first["importedAt"])
        self.assertEqual(len(first["courses"]), 2)
        self.assertEqual(first["courses"][0]["course"], "数据库")
        self.assertEqual(first["courses"][1]["course"], "操作系统")
        self.assertEqual(first["remarks"], ["数据库实践课（无节次）"])

        second = self.import_rows(rows)
        self.assertEqual(second, first)
        self.assertEqual(len(self.state()["courses"]), 2)

        # 每次 handle 重新连接 SQLite，等价于重启后恢复。
        self.assertEqual(self.state(), first)
        self.assertTrue(self.db_path.is_file())

        with closing(sqlite3.connect(str(self.db_path))) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM timetable").fetchone()[0], 1)
        self.assertEqual(self.import_rows(make_rows())["error"], "invalid_timetable_format")
        self.assertEqual(self.state(), first)

    def test_invalid_inputs_return_friendly_errors_and_preserve_old_data(self) -> None:
        rows = self.rows_with_courses()
        saved = self.import_rows(rows)
        self.assertNotIn("error", saved)

        bad_cases: list[tuple[str, dict, str]] = [
            (
                "sunday",
                {
                    "xlsBase64": encode_base64(b"synthetic"),
                    "firstMonday": "2026-09-06",
                },
                "invalid_first_monday",
            ),
            (
                "bad date",
                {
                    "xlsBase64": encode_base64(b"synthetic"),
                    "firstMonday": "2026/08/31",
                },
                "invalid_first_monday",
            ),
            (
                "bad base64",
                {"xlsBase64": "!!!not-base64!!!", "firstMonday": MONDAY},
                "invalid_base64",
            ),
            (
                "missing file",
                {"firstMonday": MONDAY},
                "invalid_base64",
            ),
            (
                "too large",
                {
                    "xlsBase64": encode_base64(b"x" * (timetable.MAX_XLS_BYTES + 1)),
                    "firstMonday": MONDAY,
                },
                "payload_too_large",
            ),
        ]
        for name, body, expected_code in bad_cases:
            with self.subTest(name=name):
                result = timetable.handle("import-timetable", body, self.db_path)
                self.assertEqual(result.get("error"), expected_code)
                self.assertIsInstance(result.get("message"), str)
                self.assertNotEqual(result["message"], "")
                self.assertNotIn("Traceback", result["message"])
                self.assertEqual(self.state(), saved)

        # 直接构造不同错误的工作簿，确认全部失败都不覆盖旧数据。
        bad_period_rows = make_rows()
        bad_period_rows[3][0] = "节次"
        bad_week_rows = make_rows()
        bad_week_rows[3][2] = "数据库\n李老师(讲师)\n教学楼502"
        bad_semester_rows = make_rows()
        bad_semester_rows[1] = ["无学期"]
        malformed_cases = [
            ("bad period", bad_period_rows, "invalid_period"),
            ("bad week", bad_week_rows, "invalid_week_spec"),
            ("bad semester", bad_semester_rows, "invalid_semester"),
        ]
        for name, bad_rows, expected_code in malformed_cases:
            with self.subTest(name=name):
                result = self.import_rows(bad_rows)
                self.assertEqual(result.get("error"), expected_code)
                self.assertTrue(result.get("message"))
                self.assertEqual(self.state(), saved)

        with mock.patch.object(
            timetable,
            "_open_workbook",
            side_effect=timetable.TimetableError("invalid_xls"),
        ):
            result = timetable.handle(
                "import-timetable",
                {"xlsBase64": encode_base64(b"not-xls"), "firstMonday": MONDAY},
                self.db_path,
            )
        self.assertEqual(result.get("error"), "invalid_xls")
        self.assertTrue(result.get("message"))
        self.assertEqual(self.state(), saved)

        invalid_body = timetable.handle("import-timetable", [], self.db_path)
        self.assertEqual(invalid_body.get("error"), "invalid_request")
        self.assertEqual(self.state(), saved)

    def test_real_xlrd_rejects_invalid_bytes(self) -> None:
        if importlib.util.find_spec("xlrd") is None:
            self.skipTest("当前环境未安装 xlrd")
        invalid = timetable.handle(
            "import-timetable",
            {"xlsBase64": encode_base64(b"not an xls workbook"), "firstMonday": MONDAY},
            self.db_path,
        )
        self.assertEqual(invalid.get("error"), "invalid_xls")
        self.assertTrue(invalid.get("message"))

    def test_real_xlrd_parses_generated_xls_when_xlwt_available(self) -> None:
        if (
            importlib.util.find_spec("xlrd") is None
            or importlib.util.find_spec("xlwt") is None
        ):
            self.skipTest("当前环境未同时安装 xlrd 与 xlwt，跳过真实 XLS 生成")
        import xlwt

        rows = self.rows_with_courses()
        workbook = xlwt.Workbook(encoding="utf-8")
        sheet = workbook.add_sheet("课表")
        for row_index, row in enumerate(rows):
            for col_index, value in enumerate(row):
                sheet.write(row_index, col_index, value)
        stream = io.BytesIO()
        workbook.save(stream)
        raw = stream.getvalue()
        self.assertTrue(raw.startswith(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"))

        result = timetable.handle(
            "import-timetable",
            {"xlsBase64": encode_base64(raw), "firstMonday": MONDAY},
            self.db_path,
        )
        self.assertNotIn("error", result)
        self.assertEqual(result["semester"], "2026-2027-1")
        self.assertEqual([course["course"] for course in result["courses"]], ["数据库", "操作系统"])
        self.assertEqual(result["remarks"], ["数据库实践课（无节次）"])
        self.assertNotIn("张三", json.dumps(result, ensure_ascii=False))


class LauncherTimetableRouteTests(unittest.TestCase):
    def test_timetable_actions_are_registered_without_removing_existing_actions(self) -> None:
        spec = importlib.util.spec_from_file_location(
            "csu_launcher_timetable_test", BACKEND_DIR.parent / "frontend" / "launcher.py"
        )
        assert spec is not None and spec.loader is not None
        launcher = importlib.util.module_from_spec(spec)
        sys.modules[spec.name] = launcher
        spec.loader.exec_module(launcher)

        self.assertIn("timetable", launcher.ACADEMIC_ACTIONS)
        self.assertIn("import-timetable", launcher.ACADEMIC_ACTIONS)
        for action in ("extract", "save", "list", "history", "status", "run", "configure", "ignore"):
            self.assertIn(action, launcher.ACADEMIC_ACTIONS)
        self.assertEqual(len(launcher.ACADEMIC_ACTIONS), len(set(launcher.ACADEMIC_ACTIONS)))


if __name__ == "__main__":
    unittest.main()
