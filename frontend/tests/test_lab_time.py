import unittest
from datetime import date, datetime, timedelta, timezone

from academic_rules.lab_time import evening, weekly


class EveningTests(unittest.TestCase):
    def test_tonight_variants_and_late_time(self):
        sent = datetime(2026, 12, 31, 23, 59)
        for text in (
            "今晚有实验课，请准时参加",
            "今天晚上有上机课",
            "我们今晚有实验课，请准时参加",
        ):
            self.assertEqual(evening(text, sent), date(2026, 12, 31))

    def test_tomorrow_variants_roll_over_year(self):
        sent = datetime(2026, 12, 31, 8, 0)
        for text in ("明晚有实验课", "明天晚上有上机课"):
            self.assertEqual(evening(text, sent), date(2027, 1, 1))

    def test_evening_window_reminders(self):
        for hour, minute in ((16, 0), (17, 30), (18, 59)):
            sent = datetime(2026, 3, 5, hour, minute)
            cases = (
                "提醒大家注意，晚上有高等数学实验课",
                "晚上有计算机上机课，请准时参加",
                "晚上有物理实验课",
                "提醒大家注意晚上的大学物理实验课，请提前十分钟到实验室",
            )
            for text in cases:
                with self.subTest(hour=hour, minute=minute, text=text):
                    self.assertEqual(evening(text, sent), date(2026, 3, 5))

    def test_explicit_target_wins_in_evening_window(self):
        sent = datetime(2026, 3, 5, 17, 0)
        self.assertEqual(evening("明晚有实验课", sent), date(2026, 3, 6))
        self.assertEqual(evening("明天晚上有上机课", sent), date(2026, 3, 6))
        self.assertEqual(evening("提醒大家注意，明天晚上有物理实验课", sent), date(2026, 3, 6))

    def test_outside_evening_window_is_not_inferred(self):
        text = "提醒大家注意，晚上有物理实验课"
        for sent in (
            datetime(2026, 3, 5, 15, 59),
            datetime(2026, 3, 5, 19, 0),
            datetime(2026, 3, 5, 23, 0),
        ):
            self.assertIsNone(evening(text, sent))

    def test_valid_details_are_not_over_rejected(self):
        sent = datetime(2026, 3, 5, 10, 0)
        cases = ("今晚有实验课，请提前十分钟到实验室", "今晚有实验课，请提前到实验室", "今晚有实验课，不用带电脑", "今晚有实验课，地点在3号实验楼")
        for text in cases:
            with self.subTest(text=text):
                expected = date(2026, 3, 6) if ("明晚" in text or "我校" in text) else date(2026, 3, 5)
                self.assertEqual(evening(text, sent), expected)

    def test_cancellations_are_rejected(self):
        sent = datetime(2026, 3, 5, 17, 0)
        cases = ("今晚实验课取消", "今晚实验课暂停一次", "今晚实验课不上了", "今晚实验课不用上了")
        for text in cases:
            with self.subTest(text=text):
                self.assertIsNone(evening(text, sent))

    def test_changes_are_rejected(self):
        sent = datetime(2026, 3, 5, 17, 0)
        cases = ("今晚实验课推迟", "今晚实验课延期举行", "今晚实验课时间调整", "今晚实验课时间变了")
        for text in cases:
            with self.subTest(text=text):
                self.assertIsNone(evening(text, sent))

    def test_questions_are_rejected(self):
        sent = datetime(2026, 3, 5, 17, 0)
        cases = ("今晚有实验课吗？", "今晚有实验课?", "请问今晚有实验课", "今晚实验课几点开始")
        for text in cases:
            with self.subTest(text=text):
                self.assertIsNone(evening(text, sent))

    def test_reports_are_rejected(self):
        sent = datetime(2026, 3, 5, 17, 0)
        cases = ("今晚有实验报告", "今晚实验课报告已交", "今晚实验课已经上完了", "今晚实验课上过了")
        for text in cases:
            with self.subTest(text=text):
                self.assertIsNone(evening(text, sent))

    def test_mixed_times_or_dates_are_rejected(self):
        sent = datetime(2026, 3, 5, 17, 0)
        cases = ("今晚和明晚都有实验课", "今晚有实验课，明晚有上机课", "今晚有实验课，明天还有", "明晚有实验课，后天有上机课")
        for text in cases:
            with self.subTest(text=text):
                self.assertIsNone(evening(text, sent))

    def test_explicit_clock_times_and_periods_are_rejected(self):
        sent = datetime(2026, 3, 5, 17, 0)
        cases = ("今晚19:00有实验课", "今晚七点有实验课", "今晚7点半有实验课", "今晚实验课七点三十分开始")
        for text in cases:
            with self.subTest(text=text):
                self.assertIsNone(evening(text, sent))

    def test_non_course_and_ambiguous_texts_are_rejected(self):
        sent = datetime(2026, 3, 5, 17, 0)
        cases = ("今晚去实验室", "今晚有实验", "今晚有上机", "今晚有化学课")
        for text in cases:
            with self.subTest(text=text):
                self.assertIsNone(evening(text, sent))

    def test_forwarded_markers_are_rejected(self):
        sent = datetime(2026, 3, 5, 10, 0)
        cases = ("【转发】今晚有实验课", "转发：明晚有上机课", "Fwd: 今晚有实验课", "FW：今晚有实验课")
        for text in cases:
            with self.subTest(text=text):
                self.assertIsNone(evening(text, sent))

    def test_aware_beijing_datetime_and_invalid_inputs(self):
        sent = datetime(2026, 3, 5, 17, 0, tzinfo=timezone(timedelta(hours=8)))
        self.assertEqual(evening("提醒大家注意，晚上有物理实验课", sent), date(2026, 3, 5))
        for bad_text in ("", "   ", None, 123):
            self.assertIsNone(evening(bad_text, sent))
        self.assertIsNone(evening("今晚有实验课", "2026-03-05 17:00"))


class WeeklyTests(unittest.TestCase):
    def setUp(self):
        self.monday = "2026-02-23"

    def test_central_sessions_use_explicit_weeks_only(self):
        text = "物理实验课共8课时（12周-15周每周2课时），集中安排2次上，分别是第12周和第14周的星期三下午5-8节，地点教学楼"
        self.assertEqual(
            weekly(text, self.monday),
            [
                dict(date="2026-05-13", start=5, end=8, replaces=""),
                dict(date="2026-05-27", start=5, end=8, replaces=""),
            ],
        )

    def test_single_week_schedule(self):
        self.assertEqual(
            weekly("单周第12周周三第5-6节", self.monday),
            [dict(date="2026-05-13", start=5, end=6, replaces="")],
        )
        self.assertEqual(
            weekly("第12周星期三下午5-8节，地点教学楼", self.monday),
            [dict(date="2026-05-13", start=5, end=8, replaces="")],
        )

    def test_duplicate_weeks_are_deduplicated_and_sorted(self):
        text = "第14周、第12周周三第5-6节，第12周周三第5-6节"
        self.assertEqual(
            weekly(text, self.monday),
            [
                dict(date="2026-05-13", start=5, end=6, replaces=""),
                dict(date="2026-05-27", start=5, end=6, replaces=""),
            ],
        )

    def test_multiple_weekdays_or_periods_or_ranges_are_rejected(self):
        cases = (
            "第12周周三和周四第5-6节",
            "第12周周三第5-6节和第7-8节",
            "第12周周三第5-6节，第13周周四第5-6节",
            "第12-15周周三第5-6节",
            "第12周至第14周周三第5-6节",
        )
        for text in cases:
            with self.subTest(text=text):
                self.assertEqual(weekly(text, self.monday), [])

    def test_cancellations_and_changes_are_rejected(self):
        cases = (
            "第12周周三第5-6节取消",
            "第12周周三第5-6节暂停一次",
            "第12周周三第5-6节调课至周五",
            "第12周周三第5-6节推迟",
            "第12周周三第5-6节时间调整",
        )
        for text in cases:
            with self.subTest(text=text):
                self.assertEqual(weekly(text, self.monday), [])

    def test_missing_or_invalid_parts_are_rejected(self):
        cases = (
            "单周周三第5-6节",
            "第12周第5-6节",
            "第12周周三",
            "第12周周三下午",
        )
        for text in cases:
            with self.subTest(text=text):
                self.assertEqual(weekly(text, self.monday), [])
        for bad_text, bad_monday in (
            ("", self.monday),
            ("第12周周三第5-6节", ""),
            ("第12周周三第5-6节", "2026-02-30"),
            (None, self.monday),
            ("第12周周三第5-6节", None),
        ):
            self.assertEqual(weekly(bad_text, bad_monday), [])


if __name__ == "__main__":
    unittest.main()
