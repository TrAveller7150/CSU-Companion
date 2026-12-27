from contextlib import closing
import json
import sqlite3
import sys
import tempfile
import threading
import time
import types
import unittest
from pathlib import Path
from unittest import mock

import timetable
from school import School

KEYS = {
    "onboarding", "running", "phase", "message", "semester", "courseCount",
    "updated", "grades", "needsMonday", "needsConfirm",
}


def _course(name="数学", weeks=None):
    return {
        "course": name, "teacher": "", "teacherTitle": "", "dayOfWeek": 1,
        "weekdayLabel": "星期一", "periodStart": 1, "periodEnd": 2,
        "periodText": "1-2", "weeks": list(weeks or [1, 2]),
        "weekText": "1-2周", "location": "A101", "rawText": name,
    }


def _parsed(semester="2026-2027-1", name="数学"):
    return {"semester": semester, "courses": [_course(name)], "remarks": []}


def _fake_fetch(result):
    def fetch(progress, stop, remember=False):
        progress("正在登录")
        if isinstance(result, BaseException):
            raise result
        return (*result, None) if len(result) == 2 else result

    module = types.ModuleType("school_browser")
    module.fetch = fetch
    return mock.patch.dict(sys.modules, {"school_browser": module})


def _wait_done(school, timeout=2.0):
    deadline = time.time() + timeout
    status = school.handle("school-status", {})
    while status["running"] and time.time() < deadline:
        time.sleep(0.01)
        status = school.handle("school-status", {})
    return status


class SchoolTest(unittest.TestCase):
    def setUp(self):
        lookup = mock.patch("term_calendar.lookup", return_value="2026-09-07")
        self.lookup = lookup.start()
        self.addCleanup(lookup.stop)

    def test_progress_survives_restart_and_incomplete_sync(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "school.db"
            school = School(path)
            self.assertIsNone(school.handle("school-progress")["snapshot"])
            grades = [dict(semester="2025-2026-1", course="示例课", score="合格", credits="2")]
            with mock.patch.object(timetable, "parse_timetable_xls", return_value=_parsed()):
                for degree in ({"earned": 2, "semester": "2026-2027-1"}, {"earned": 3, "semester": "2026-2027-2"}, None):
                    with _fake_fetch((b"raw", grades, degree)):
                        school.handle("school-start")
                        self.assertEqual(_wait_done(school)["phase"], "done")
                    result = School(path).handle("school-progress")
                    self.assertEqual(result["stale"], not degree or degree["semester"] != "2026-2027-1")
                    self.assertEqual(result["snapshot"]["earned"], 2)
                    self.assertNotIn("score", result["snapshot"])

    def test_setup_requires_verified_school_and_online_qq(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "school.db"
            school = School(path)
            school.handle("school-skip", {})
            self.assertFalse(school.setup(True)["ready"])
            timetable._timetable(path, dict(_parsed(), firstMonday="2026-09-07"))
            self.assertFalse(school.setup(True)["ready"])
            with mock.patch.object(timetable, "parse_timetable_xls", return_value=_parsed()), \
                    _fake_fetch((b"raw", None)):
                school.handle("school-start", {})
                self.assertEqual(_wait_done(school)["phase"], "done")
            self.assertFalse(school.setup(False)["ready"])
            self.assertFalse(School(path).setup()["ready"])
            self.assertFalse(school.setup(True)["ready"])
            self.assertFalse(school.setup(False, imported=True)["ready"])
            self.assertTrue(school.setup(True, imported=True)["ready"])
            self.assertTrue(School(path).setup()["ready"])

    def test_onboarding_and_skip_persist(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "school.db"
            school = School(path)
            status = school.handle("school-status", {})
            self.assertTrue(KEYS.issubset(status))
            self.assertTrue(status["onboarding"])
            self.assertFalse(status["running"])
            self.assertIsInstance(status["courseCount"], int)
            self.assertEqual(status["grades"], [])

            skipped = school.handle("school-skip", {})
            self.assertFalse(skipped["onboarding"])
            again = School(path).handle("school-status", {})
            self.assertFalse(again["onboarding"])

    def test_start_imports_timetable_and_cleans_grades(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "school.db"
            grades = [
                {"semester": " 2026-2027-1 ", "course": " 高数 ", "score": " 95 ",
                 "credits": " 4 ", "teacher": "忽略"},
                {"semester": "2026-2027-1", "course": "", "score": "1", "credits": "1"},
                {"semester": "2026-2027-1", "course": "英语", "score": None, "credits": "2"},
            ]
            school = School(path)
            with mock.patch.object(timetable, "parse_timetable_xls", return_value=_parsed()), \
                    _fake_fetch((b"raw", grades)):
                started = school.handle("school-start", {})
                self.assertTrue(started["running"])
                status = _wait_done(school)

            self.assertEqual(status["phase"], "done")
            self.assertFalse(status["onboarding"])
            self.assertEqual(status["semester"], "2026-2027-1")
            self.assertIn("中南大学校历", status["message"])
            self.assertIn("2026-09-07", status["message"])
            self.assertEqual(status["courseCount"], 1)
            self.assertEqual(status["grades"], [
                {"semester": "2026-2027-1", "course": "高数", "score": "95", "credits": "4"},
            ])
            with closing(sqlite3.connect(path)) as db, db:
                content, = db.execute("SELECT content FROM timetable WHERE id=1").fetchone()
                stored = json.loads(content)
                self.assertEqual(stored["firstMonday"], "2026-09-07")
                self.assertNotIn("grades", stored)
                columns = [row[1] for row in db.execute("PRAGMA table_info(school_grades)")]
                self.assertEqual(columns, ["semester", "course", "score", "credits", "synced_at"])
                self.assertEqual(db.execute(
                    "SELECT semester, course, score, credits FROM school_grades"
                ).fetchall(), [("2026-2027-1", "高数", "95", "4")])

    def test_change_needs_confirm_apply_preserves_changes(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "school.db"
            old = dict(_parsed(name="旧课"), firstMonday="2026-09-14")
            timetable._timetable(path, old)
            timetable._timetable(path)
            with closing(sqlite3.connect(path)) as db, db:
                stamp, = db.execute("SELECT imported_at FROM timetable WHERE id=1").fetchone()
                db.execute(
                    "INSERT INTO lesson_changes VALUES(?,?,?,?)",
                    (stamp, 0, 1, json.dumps({
                        "date": "2026-09-14", "start": 1, "end": 2,
                        "location": "B101", "cancel": True,
                    })),
                )

            school = School(path)
            self.assertFalse(school.handle("school-status", {})["onboarding"])
            with mock.patch.object(timetable, "parse_timetable_xls", return_value=_parsed(name="新课")), \
                    _fake_fetch((b"raw", None)):
                school.handle("school-start", {})
                status = _wait_done(school)
            self.assertTrue(status["needsConfirm"])
            self.lookup.assert_not_called()
            self.assertEqual(status["courseCount"], 1)
            with closing(sqlite3.connect(path)) as db, db:
                raw, new_stamp = db.execute(
                    "SELECT content, imported_at FROM timetable WHERE id=1"
                ).fetchone()
                self.assertEqual(new_stamp, stamp)
                self.assertEqual(json.loads(raw)["courses"][0]["course"], "旧课")
                self.assertEqual(db.execute("SELECT COUNT(*) FROM lesson_changes").fetchone()[0], 1)

            applied = school.handle("school-apply", {})
            self.assertFalse(applied["needsConfirm"])
            with closing(sqlite3.connect(path)) as db, db:
                stored = json.loads(db.execute(
                    "SELECT content FROM timetable WHERE id=1"
                ).fetchone()[0])
                self.assertEqual(stored["courses"][0]["course"], "新课")
                self.assertEqual(stored["firstMonday"], "2026-09-14")
                self.assertEqual(db.execute("SELECT COUNT(*) FROM lesson_changes").fetchone()[0], 1)

    def test_identical_raw_content_not_rewritten(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "school.db"
            old = timetable._timetable(path, dict(_parsed(), firstMonday="2026-09-07"))
            school = School(path)
            with mock.patch.object(timetable, "parse_timetable_xls", return_value=_parsed()), \
                    _fake_fetch((b"raw", None)):
                school.handle("school-start", {})
                status = _wait_done(school)
            self.assertFalse(status["needsConfirm"])
            self.assertFalse(status["needsMonday"])
            self.assertEqual(timetable._timetable(path)["importedAt"], old["importedAt"])

    def test_unknown_semester_needs_monday_then_apply(self):
        self.lookup.return_value = None
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "school.db"
            school = School(path)
            with mock.patch.object(timetable, "parse_timetable_xls",
                                   return_value=_parsed(semester="2025-2026-2")), \
                    _fake_fetch((b"raw", None)):
                school.handle("school-start", {})
                status = _wait_done(school)
            self.assertTrue(status["needsMonday"])
            self.lookup.assert_called_once_with("2025-2026-2")
            self.assertFalse(status["needsConfirm"])
            with closing(sqlite3.connect(path)) as db, db:
                exists = db.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='timetable'"
                ).fetchone()
                self.assertEqual(db.execute("SELECT COUNT(*) FROM timetable").fetchone()[0]
                                 if exists else 0, 0)

            invalid = school.handle("school-apply", {"firstMonday": "2025-09-02"})
            self.assertTrue(invalid["needsMonday"])
            self.assertEqual(invalid["courseCount"], 0)
            applied = school.handle("school-apply", {"firstMonday": "2025-09-01"})
            self.assertFalse(applied["needsMonday"])
            self.assertEqual(applied["semester"], "2025-2026-2")
            with closing(sqlite3.connect(path)) as db, db:
                stored = json.loads(db.execute(
                    "SELECT content FROM timetable WHERE id=1"
                ).fetchone()[0])
                self.assertEqual(stored["firstMonday"], "2025-09-01")

    def test_failure_preserves_data_and_grades_not_cleared(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "school.db"
            school = School(path)
            grade = [{"semester": "2026-2027-1", "course": "高数", "score": "95", "credits": "4"}]
            with mock.patch.object(timetable, "parse_timetable_xls", return_value=_parsed()), \
                    _fake_fetch((b"raw", grade)):
                school.handle("school-start", {})
                _wait_done(school)
            with closing(sqlite3.connect(path)) as db, db:
                stamp, = db.execute("SELECT imported_at FROM timetable WHERE id=1").fetchone()

            with mock.patch.object(timetable, "parse_timetable_xls", return_value=_parsed()), \
                    _fake_fetch((b"raw", [])):
                school.handle("school-start", {})
                status = _wait_done(school)
            self.assertEqual(status["grades"], grade)

            with mock.patch.object(timetable, "parse_timetable_xls",
                                   side_effect=RuntimeError("secret-token")), \
                    _fake_fetch((b"raw", None)):
                school.handle("school-start", {})
                status = _wait_done(school)
            self.assertEqual(status["phase"], "error")
            self.assertNotIn("secret-token", json.dumps(status, ensure_ascii=False))
            with closing(sqlite3.connect(path)) as db, db:
                self.assertEqual(db.execute(
                    "SELECT imported_at FROM timetable WHERE id=1"
                ).fetchone()[0], stamp)
                self.assertEqual(db.execute("SELECT COUNT(*) FROM school_grades").fetchone()[0], 1)

    def test_start_does_not_spawn_duplicate_and_close_sets_stop(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "school.db"
            started = threading.Event()
            release = threading.Event()
            stopped = threading.Event()
            calls = []

            def fetch(progress, stop, remember=False):
                calls.append(1)
                started.set()
                if stop.wait(2):
                    stopped.set()
                    return b"", None, None
                release.wait(2)
                return b"raw", None, None

            module = types.ModuleType("school_browser")
            module.fetch = fetch
            school = School(path)
            with mock.patch.dict(sys.modules, {"school_browser": module}), \
                    mock.patch.object(timetable, "parse_timetable_xls", return_value=_parsed()):
                school.handle("school-start", {})
                self.assertTrue(started.wait(1))
                second = school.handle("school-start", {})
                self.assertTrue(second["running"])
                self.assertEqual(len(calls), 1)
                school.close()
                self.assertTrue(stopped.wait(1))
                self.assertFalse(_wait_done(school)["running"])


if __name__ == "__main__":
    unittest.main()
