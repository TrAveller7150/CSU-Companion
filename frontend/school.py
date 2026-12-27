"""学校教务后台同步与本地状态存储。"""

from __future__ import annotations

from collections.abc import Mapping
from contextlib import closing
from datetime import datetime, timezone
import json
from pathlib import Path
import sqlite3
import threading

import timetable

_SAFE_ERROR = "同步失败，请稍后重试。"


def _clean_grades(value):
    if not isinstance(value, (list, tuple)):
        return []
    cleaned = []
    for item in value:
        if not isinstance(item, dict):
            continue
        row = {}
        for key in ("semester", "course", "score", "credits"):
            raw = item.get(key)
            if raw is None or isinstance(raw, bool):
                break
            if isinstance(raw, (int, float)):
                text = str(raw)
            elif isinstance(raw, str):
                text = raw.strip()
            else:
                break
            if not text:
                break
            row[key] = text
        else:
            cleaned.append(row)
    return cleaned


class School:
    def __init__(self, path):
        self.path = Path(path)
        self._lock = threading.RLock()
        self.stop = threading.Event()
        self._running = False
        self._phase = "idle"
        self._message = ""
        self._needs_monday = False
        self._needs_confirm = False
        self._pending = None
        self._initialized = False
        self._verified = False
        self._grade_note = ""

    def _connect(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        return sqlite3.connect(self.path)

    def _init_db(self):
        with closing(self._connect()) as db, db:
            db.execute(
                "CREATE TABLE IF NOT EXISTS school_meta "
                "(key TEXT PRIMARY KEY, value TEXT NOT NULL)"
            )
            db.execute(
                "CREATE TABLE IF NOT EXISTS school_grades ("
                "semester TEXT NOT NULL, course TEXT NOT NULL, "
                "score TEXT NOT NULL, credits TEXT NOT NULL, "
                "synced_at TEXT NOT NULL)"
            )

    def setup(self, online=None, imported=False, wechat=None):
        with self._lock:
            self._init_db()
            with closing(self._connect()) as db, db:
                keys = {r[0] for r in db.execute("SELECT key FROM school_meta WHERE value='1'")}
                if online and imported and 'verified' in keys and not self._running and not self._pending:
                    if wechat and 'ready' not in keys:
                        db.execute("REPLACE INTO analysis_state(name,value) VALUES('wechat_import',?)", (wechat,))
                    db.execute("INSERT OR REPLACE INTO school_meta VALUES('ready','1')")
                    keys.add('ready')
                return dict(ready='ready' in keys, online=bool(online))

    def _onboarding(self):
        with closing(self._connect()) as db:
            row = db.execute(
                "SELECT value FROM school_meta WHERE key='onboarding'"
            ).fetchone()
        return row is None or row[0] != "0"

    def _finish_onboarding(self):
        with closing(self._connect()) as db, db:
            db.execute(
                "INSERT INTO school_meta(key, value) VALUES('onboarding', '0') "
                "ON CONFLICT(key) DO UPDATE SET value='0'"
            )

    def _read_raw(self):
        with closing(self._connect()) as db:
            exists = db.execute(
                "SELECT 1 FROM sqlite_master "
                "WHERE type='table' AND name='timetable'"
            ).fetchone()
            if not exists:
                return None, ""
            row = db.execute(
                "SELECT content, imported_at FROM timetable WHERE id=1"
            ).fetchone()
        if not row:
            return None, ""
        return json.loads(row[0]), row[1]

    def _read_grades(self):
        with closing(self._connect()) as db:
            rows = db.execute(
                "SELECT semester, course, score, credits "
                "FROM school_grades ORDER BY rowid"
            ).fetchall()
        return [
            {
                "semester": row[0],
                "course": row[1],
                "score": row[2],
                "credits": row[3],
            }
            for row in rows
        ]

    def _save_grades(self, grades, degree=None):
        stamp = datetime.now(timezone.utc).isoformat()
        with closing(self._connect()) as db, db:
            if degree:
                snapshot = dict(degree, updated=stamp)
                db.execute("REPLACE INTO school_meta VALUES('degree', ?)", (json.dumps(snapshot, ensure_ascii=False),))
            db.execute("REPLACE INTO school_meta VALUES('degree_stale', ?)", ("0" if degree else "1",))
            db.execute("DELETE FROM school_grades")
            db.executemany(
                "INSERT INTO school_grades "
                "(semester, course, score, credits, synced_at) "
                "VALUES (?, ?, ?, ?, ?)",
                [
                    (
                        grade["semester"],
                        grade["course"],
                        grade["score"],
                        grade["credits"],
                        stamp,
                    )
                    for grade in grades
                ],
            )

    def _status(self):
        raw, imported_at = self._read_raw()
        courses = raw.get("courses", []) if isinstance(raw, dict) else []
        names = {
            course.get("course")
            for course in courses
            if isinstance(course, dict) and course.get("course")
        }
        return {
            "onboarding": not raw and self._onboarding(),
            "verified": self._verified,
            "running": self._running,
            "phase": self._phase,
            "message": self._message + self._grade_note,
            "semester": raw.get("semester", "") if isinstance(raw, dict) else "",
            "courseCount": len(names),
            "updated": datetime.fromisoformat(imported_at).astimezone().strftime("%Y-%m-%d %H:%M") if imported_at else "",
            "grades": self._read_grades(),
            "needsMonday": self._needs_monday,
            "needsConfirm": self._needs_confirm,
        }

    def handle(self, action, body=None):
        with self._lock:
            if not self._initialized:
                self._init_db()
                with closing(self._connect()) as db:
                    self._verified = bool(db.execute("SELECT 1 FROM school_meta WHERE key='verified'").fetchone())
                self._initialized = True
            if action == "school-progress":
                with closing(self._connect()) as db:
                    meta = dict(db.execute("SELECT key,value FROM school_meta WHERE key IN ('degree','degree_stale')"))
                return dict(snapshot=json.loads(meta.get("degree", "null")), stale=meta.get("degree_stale") == "1")
            if action == "school-skip":
                if self._pending:
                    self._pending = None
                    self._needs_monday = self._needs_confirm = False
                    self._phase, self._message = "idle", "已保留原课表。"
                self._finish_onboarding()
                return self._status()
            if action == "school-start":
                if not self._running:
                    self._grade_note = ""
                    self._running = True
                    self._phase = "running"
                    self._message = "正在同步。"
                    self._needs_monday = False
                    self._needs_confirm = False
                    self._pending = None
                    remember = (body or {}).get('remember') is True
                    threading.Thread(target=self._run, args=(remember,), daemon=True).start()
                return self._status()
            if action == "school-apply":
                return self._apply(body)
            return self._status()

    def close(self):
        with self._lock:
            self.stop.set()

    def _progress(self, message):
        with self._lock:
            if not self.stop.is_set():
                self._message = message if isinstance(message, str) else "正在同步。"

    def _run(self, remember=False):
        browser = None
        try:
            import school_browser as browser

            xls, grades, degree = browser.fetch(self._progress, self.stop, remember=remember)
            if self.stop.is_set():
                with self._lock:
                    self._phase = "idle"
                    self._message = ""
                return
            parsed = timetable.parse_timetable_xls(xls)
            if not isinstance(parsed, dict):
                raise ValueError()
            cleaned_grades = _clean_grades(grades)
            self._progress("正在核对中南大学校历。")
            monday = timetable.resolve_monday(parsed["semester"], self._read_raw()[0])
            with self._lock:
                if self.stop.is_set():
                    self._phase = "idle"
                    self._message = ""
                    return
                self._finish_sync(parsed, cleaned_grades, degree, monday)
        except Exception as exc:
            school_error = getattr(browser, "SchoolError", None)
            if (
                isinstance(school_error, type)
                and issubclass(school_error, BaseException)
                and isinstance(exc, school_error)
            ):
                text = str(exc).strip()
                message = text or _SAFE_ERROR
            else:
                message = _SAFE_ERROR
            with self._lock:
                if self.stop.is_set():
                    self._phase = "idle"
                    self._message = ""
                else:
                    self._phase = "error"
                    self._message = message
        finally:
            with self._lock:
                self._running = False

    def _finish_sync(self, parsed, grades, degree, monday):
        semester = parsed.get("semester", "")
        if degree and degree.get("semester") != semester:
            degree = None
        existing, _ = self._read_raw()
        if grades:
            self._save_grades(grades, degree)
            self._grade_note = f" 本次读取 {len(grades)} 条成绩。"
            self._grade_note += " 学业进度已更新。" if degree else " 学业进度未更新，请稍后重试。"
        else:
            with closing(self._connect()) as db, db:
                db.execute("REPLACE INTO school_meta VALUES('degree_stale','1')")
            self._grade_note = " 本次未读取到成绩，已保留本机原有记录。"
        if existing and existing["semester"] == semester:
            monday = existing["firstMonday"]
        elif monday:
            self._grade_note += f" 中南大学校历显示第 1 周周一为 {monday}。"
        self._finish_onboarding()
        self._pending = dict(parsed, firstMonday=monday)
        if not monday:
            self._needs_monday = True
            self._phase = "needsMonday"
            self._message = f"未能核对 {semester} 校历，请选择第 1 周的周一。"
        else:
            self._commit(existing)

    def _commit(self, existing):
        if existing == self._pending:
            self._message = "课表已是最新。"
        elif existing and not self._needs_confirm:
            self._needs_confirm = True
            self._phase = "needsConfirm"
            self._message = f"检测到 {self._pending['semester']} 课表更新，请确认后应用。"
            return
        else:
            timetable._timetable(self.path, self._pending)
            self._message = "课表已更新。"
        self._pending = None
        self._needs_confirm = False
        with closing(self._connect()) as db, db:
            db.execute("INSERT OR REPLACE INTO school_meta VALUES('verified','1')")
        self._verified = True
        self._phase = "done"

    def _apply(self, body):
        if self._pending is None or self._running:
            return self._status()
        if self._needs_monday:
            try:
                self._pending["firstMonday"] = timetable.validate_first_monday(
                    body.get("firstMonday") if isinstance(body, Mapping) else None)
            except timetable.TimetableError:
                self._message = "日期无效，请选择星期一。"
                return self._status()
            self._needs_monday = False
        self._commit(self._read_raw()[0])
        return self._status()
