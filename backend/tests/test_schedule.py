import tempfile
import subprocess
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import academic
from academic_rules import schedule
import screenshots
import timetable


class ScheduleTests(unittest.TestCase):
    def test_screenshot_recognizes_saved_group_image_before_model(self):
        text = '数据库课程通知，请大家在12月31日前提交实验报告，多份文件合并成一个PDF。'
        msg = dict(id='ocr-1', accountAlias='qq', groupAlias='class', text=text, sentAt=1797910500)
        draft = dict(kind='homework', course='数据库', title='提交实验报告', deadline='2026-12-31',
                     location='', requirements='合并为 PDF')
        task = academic.handle('save', dict(message=msg, draft=draft), self.db)['task']
        server = Mock(academic_db_path=self.db)
        result = screenshots.handle('screenshot', dict(text=text.replace('提交', '提\n交')), server)
        self.assertEqual(result['existingTask']['id'], task['id'])
        server.batch.config.assert_not_called()
        server.batch.config.return_value = dict(baseUrl='https://example.invalid')
        variant = dict(draft, title='实验报告')
        with patch.object(academic, '_extract_with_model', return_value=(variant, {})):
            result = screenshots.handle('screenshot', dict(text='数据库实验报告12月31日截止'), server)
            self.assertEqual(result['existingTask']['id'], task['id'])
        uploaded = dict(msg, id='manual', groupAlias='聊天截图', accountAlias='screenshots')
        self.assertEqual(academic.handle('save', dict(message=uploaded, draft=variant), self.db),
                         {'error': 'screenshot_duplicate'})
        self.assertEqual(len(academic.handle('list', {}, self.db)['tasks']), 1)

    def test_screenshot_does_not_merge_distinct_homework(self):
        msg = dict(id='m1', accountAlias='qq', groupAlias='class', text='交报告', sentAt=1797910500)
        draft = dict(kind='homework', course='数据库', title='提交实验报告', deadline='2026-12-31',
                     location='', requirements='')
        academic.handle('save', dict(message=msg, draft=draft), self.db)
        server = Mock(academic_db_path=self.db)
        server.batch.config.return_value = dict(baseUrl='https://example.invalid')
        for changes in [dict(course='图形学'), dict(title='实验二报告'), dict(deadline='2027-01-03'),
                        dict(deadline=''), dict(kind='change'), dict(deadline='2026-12-31 16:00')]:
            variant = dict(dict(draft, title='实验报告'), **changes)
            with patch.object(academic, '_extract_with_model', return_value=(variant, {})):
                result = screenshots.handle('screenshot', dict(text='12月31日16:00，请查看通知'), server)
                self.assertIn('draft', result)

    def test_ocr_timeout_and_worker_failure_allow_retry(self):
        import base64
        encoded = base64.b64encode(b'image').decode()
        outcomes = [subprocess.TimeoutExpired('ocr', 30),
                    subprocess.CompletedProcess([], 1, b''),
                    subprocess.CompletedProcess([], 0, b'{"text":"CSU"}')]
        with patch.object(subprocess, 'run', side_effect=outcomes) as run:
            self.assertEqual(screenshots.recognize(encoded), {'error': 'ocr_timeout'})
            self.assertEqual(screenshots.recognize(encoded), {'error': 'ocr_failed'})
            self.assertEqual(screenshots.recognize(encoded), {'text': 'CSU'})
            self.assertGreater(run.call_args.kwargs['timeout'], 0)

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.db = Path(tmp.name) / "academic.sqlite"
        timetable._timetable(self.db, dict(firstMonday="2026-09-07", courses=[
            dict(course="软件工程", weeks=[16], periodStart=3, periodEnd=4, dayOfWeek=2)
        ]))
        self.message = dict(id="m1", text="第16周周二第3-4节实验课", sentAt=1797910500)
        self.draft = dict(course="软件工程", title="第一次上机", kind="lab", deadline="2026-12-22")
        self.slot = dict(date="2026-12-22", start=3, end=4, replaces="软件工程")

    def api(self, action, **body):
        return academic.handle(action, body, self.db)

    def test_week_priority_and_cross_year(self):
        self.assertEqual(schedule.suggest("第19周周二7-8\n节", "2026-11-01", self.db),
                         dict(date="2027-01-12", start=7, end=8, replaces=""))
        self.assertIsNone(schedule.suggest("第20周周三上机", "", self.db))
        self.assertIsNone(schedule.suggest("第16周周二13-15节", "", self.db))

    def test_clock_ranges_and_blocks(self):
        for text in ("第16周周二10:00-11:40", "第16周周二第二大节"):
            self.assertEqual(schedule.suggest(text, "", self.db), dict(self.slot, replaces=""))
        self.assertIsNone(schedule.suggest("10:30-11:00", "2026-12-22", self.db))

    def test_invalid_override_leaves_no_task_or_history(self):
        for key, value in (("date", "2026-12-23"), ("replaces", "另一门课"), ("end", 3),
                           ("date", "2026-02-30"), ("start", True), ("end", 13)):
            result = self.api("save", draft=self.draft, message=self.message, slot={**self.slot,key:value})
            self.assertIn(result["error"], ("invalid_slot", "invalid_replacement"))
        self.assertEqual(self.api("list")["tasks"], [])

    def test_placement_and_restore(self):
        self.api("save", message=self.message, draft=self.draft, slot=self.slot)
        task, = self.api("list")["tasks"]
        self.assertEqual(task["slot"], self.slot)
        self.api("unschedule", taskId=task["id"])
        self.assertNotIn("slot", self.api("list")["tasks"][0])
        self.assertEqual(len(timetable.handle("timetable", {}, self.db)["courses"]), 1)

    def test_memo_persists(self):
        task = self.api("save", message=self.message, draft=dict(self.draft, kind="homework"))["task"]
        self.assertEqual(self.api("complete", taskId=task["id"], done="false")["error"], "invalid_request")
        for value in (True, False):
            self.api("complete", taskId=task["id"], done=value)
            self.assertEqual(self.api("list")["tasks"][0]["done"], value)

    def test_screenshot_missing_date_and_empty_input(self):
        server = Mock(academic_db_path=self.db)
        server.batch.config.return_value = dict(baseUrl="https://example.invalid")
        with patch.object(academic, "_extract_with_model", return_value=(dict(self.draft,kind="exam"), {"workload":"较大"})):
            r = screenshots.handle("screenshot", dict(text="上午10点考试，7-8节"), server)
            self.assertNotIn("slot", r)
            self.assertEqual(r["draft"]["deadline"], "")
            self.assertEqual(r["facts"]["workload"], "较大")
        self.assertEqual(screenshots.handle("screenshot", dict(text="  "), server)["error"], "empty_text")
        self.assertEqual(screenshots.recognize("not-valid-image")["error"], "ocr_failed")
