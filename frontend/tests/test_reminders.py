"""提醒检查的合成测试：仅使用临时数据库与模拟回调。"""

from datetime import datetime
from pathlib import Path
import tempfile
import unittest

import academic
import reminders


class ReminderTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.db = Path(tmp.name) / "academic.sqlite"
        self.seq = 0

    def _save(self, deadline="", *, kind="homework", slot=None):
        self.seq += 1
        n = self.seq
        body = {
            "message": {
                "id": f"m{n}",
                "text": "synthetic",
                "sentAt": "2026-01-01T07:00:00+08:00",
                "groupAlias": "g",
                "accountAlias": "a",
            },
            "draft": {
                "kind": kind,
                "course": "c",
                "title": f"t{n}",
                "deadline": deadline,
                "location": "",
                "requirements": "",
            },
        }
        if slot is not None:
            body["slot"] = slot
        result = academic.handle("save", body, self.db)
        self.assertIn("task", result)
        return result["task"]

    def _defer(self, task, deadline):
        self.seq += 1
        result = academic.handle(
            "save",
            {
                "message": {
                    "id": f"m{self.seq}",
                    "text": "postpone",
                    "sentAt": "2026-01-01T08:05:00+08:00",
                    "groupAlias": "g",
                    "accountAlias": "a",
                },
                "draft": {"deadline": deadline},
                "taskId": task["id"],
                "version": task["version"],
                "fields": ["deadline"],
            },
            self.db,
        )
        self.assertIn("task", result)
        return result["task"]

    @staticmethod
    def _recorder(result=True):
        calls = []

        def notify(count):
            calls.append(count)
            return result

        return calls, notify

    def test_failure_retry_and_restart_dedupe(self):
        self._save("2026-01-01 09:30")
        now = datetime(2026, 1, 1, 8, 0)
        failed, notify_failed = self._recorder(False)
        self.assertEqual(reminders.check(self.db, now, notify_failed), 0)
        self.assertEqual(failed, [1])
        self.assertEqual(reminders.check(self.db, now, notify_failed), 0)
        self.assertEqual(failed, [1, 1])

        sent, notify = self._recorder()
        self.assertEqual(reminders.check(self.db, now, notify), 1)
        self.assertEqual(sent, [1])
        self.assertEqual(reminders.check(self.db, now, notify), 0)
        self.assertEqual(sent, [1])

    def test_deferral_notifies_again(self):
        task = self._save("2026-01-01 09:30")
        now = datetime(2026, 1, 1, 8, 0)
        calls, notify = self._recorder()
        reminders.check(self.db, now, notify)
        self._defer(task, "2026-01-01 10:00")
        reminders.check(self.db, now, notify)
        reminders.check(self.db, now, notify)
        self.assertEqual(calls, [1, 1])

    def test_done_and_overdue_are_ignored(self):
        done_task = self._save("2026-01-01 09:00")
        self._save("2026-01-01 07:00")
        academic.handle("complete", {"taskId": done_task["id"], "done": True}, self.db)
        calls, notify = self._recorder()
        reminders.check(self.db, datetime(2026, 1, 1, 8, 0), notify)
        self.assertEqual(calls, [])

        later_task = self._save("2026-01-01 20:00")
        reminders.check(self.db, datetime(2026, 1, 1, 8, 0), notify)
        academic.handle("complete", {"taskId": later_task["id"], "done": True}, self.db)
        reminders.check(self.db, datetime(2026, 1, 1, 18, 0), notify)
        self.assertEqual(calls, [1])

    def test_special_clock_and_before_date(self):
        task = dict(deadline='2026-01-01 18:30', slot=dict(start=9, date='2026-01-01'))
        self.assertEqual(reminders.effective_deadline(task), datetime(2026, 1, 1, 18, 30))
        self._save('2026-01-02')
        task = dict(id=1, deadline='2026-01-02', requirements='1月2日前提交')
        self.assertEqual(reminders._reminder_key(task, datetime(2026, 1, 1, 12))[2], '24h')
        self.assertEqual(reminders._reminder_key(task, datetime(2026, 1, 1, 22))[2], '2h')

    def test_exam_slot_and_other_period_fallback(self):
        self._save(
            kind="exam",
            deadline="2026-01-02",
            slot={"date": "2026-01-01", "start": 3, "end": 4, "replaces": ""},
        )
        self._save(
            kind="exam",
            deadline="2026-01-01 18:00",
            slot={"date": "2026-01-01", "start": 4, "end": 5, "replaces": ""},
        )
        calls, notify = self._recorder()
        reminders.check(self.db, datetime(2026, 1, 1, 8, 30), notify)
        self.assertEqual(calls, [2])

    def test_merged_count_tier_upgrade_and_date_only(self):
        self._save("2026-01-01 09:30")
        self._save("2026-01-01 20:00")
        self._save("2026-01-01")
        calls, notify = self._recorder()
        reminders.check(self.db, datetime(2026, 1, 1, 8, 0), notify)
        self.assertEqual(calls, [3])
        reminders.check(self.db, datetime(2026, 1, 1, 18, 0), notify)
        self.assertEqual(calls, [3, 1])
        reminders.check(self.db, datetime(2026, 1, 1, 18, 30), notify)
        self.assertEqual(calls, [3, 1])
        reminders.check(self.db, datetime(2026, 1, 1, 22, 0), notify)
        self.assertEqual(calls, [3, 1, 1])


if __name__ == "__main__":
    unittest.main()
