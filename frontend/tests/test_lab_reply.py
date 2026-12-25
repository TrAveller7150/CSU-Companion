import sys
import unittest
from pathlib import Path
from datetime import date

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from academic_rules import lab_time


class LabReplyTest(unittest.TestCase):
    def test_matching_question_and_reply(self):
        course = dict(course='示例', weeks=[16], dayOfWeek=1, periodStart=5, periodEnd=6)
        args = ('示例', [course], date(2026, 9, 7))
        q = dict(sentAt='1797816350', text='老师，今天下午第一节是实验课还是正常上课？')
        a = dict(sentAt='1797816461', text='今天下午实验课')
        slot = lab_time.reply(q, a, *args)
        self.assertEqual(slot, dict(date='2026-12-21', start=5, end=6))
        for text in ['今天下午没有实验课', '今天下午实验课？', '今天下午实验课报告', '今天下午实验课取消']:
            self.assertIsNone(lab_time.reply(q, dict(a, text=text), *args))
        self.assertIsNone(lab_time.reply(q, dict(a, sentAt='1797826461'), *args))
        self.assertIsNone(lab_time.reply(q, a, '另一门', *args[1:]))
        self.assertIsNone(lab_time.reply(q, a, '示例', [course, course], args[2]))
