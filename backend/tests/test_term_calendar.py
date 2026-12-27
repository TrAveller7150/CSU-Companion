import unittest
from unittest.mock import patch

import term_calendar


AUTUMN = """中南大学 2026—2027 年校历
第一学期（2026.9.6—2027.1.29）
本科新生：9 月 14 日下午
日 一 二 三 四 五 六
1
九月
6 7 8 9 10 11 12
2 13 14 15 16 17 18 19"""
SPRING = """中南大学 2025—2026 年校历
第二学期（2026.3.1—2026.7.10）
日 一 二 三 四 五 六
1 三月 1 2 3 4 5 6 7"""


class CalendarTest(unittest.TestCase):
    def test_monday_is_checked_against_week_one(self):
        self.assertEqual(term_calendar.parse("2026-2027-1", AUTUMN), "2026-09-07")
        self.assertEqual(term_calendar.parse("2025-2026-2", SPRING), "2026-03-02")
        for text in (SPRING, AUTUMN.replace("第一", "第二"), AUTUMN.replace("6 7", "6 8"),
                     AUTUMN.replace("9.6", "9.31"), AUTUMN.replace("九月", "十月"),
                     AUTUMN.replace("2026—", "2025—"), AUTUMN.split("日 一")[0]):
            with self.subTest(text=text):
                self.assertIsNone(term_calendar.parse("2026-2027-1", text))

    def test_index_selects_exact_semester_and_fails_closed(self):
        index = ('<a href="info/1050/12.htm">2026-2027学年第一学期校历</a>'
                 '<a href="info/1050/13.htm">2025-2026学年第二学期校历</a>')
        with patch.object(term_calendar, "_read", side_effect=[
            index.encode(), b'showVsbpdfIframe("/__local/a.pdf","100%")', b"invalid",
        ]) as read:
            self.assertIsNone(term_calendar.lookup("2025-2026-2"))
            self.assertEqual([c.args[0] for c in read.call_args_list],
                             ["/cyxx.htm", "/info/1050/13.htm", "/__local/a.pdf"])
        with patch.object(term_calendar, "_read", return_value=index.encode()) as read:
            self.assertIsNone(term_calendar.lookup("2027-2028-1"))
            read.assert_called_once()
        with patch.object(term_calendar, "_read", side_effect=TimeoutError):
            self.assertIsNone(term_calendar.lookup("2026-2027-1"))
