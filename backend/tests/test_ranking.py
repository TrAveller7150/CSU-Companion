"""排序只使用准备窗口和有依据的约束，学分及考核用于展示。"""
import copy
import unittest
from datetime import datetime

from academic_rules import ranking

NOW = datetime(2026, 3, 10, 12)


def task(i=1, **kwargs):
    return dict(dict(id=i, course="数学", title="报告", kind="homework",
                     deadline="2026-03-15 14:00", workload="一般"), **kwargs)


def rank(*items, strategy="balanced", weights=None):
    return ranking.rank(list(items), weights or {}, strategy, NOW)


class RankingTests(unittest.TestCase):
    def test_filter_and_keep_scheduled_exam(self):
        slot = dict(date="2026-03-11", start=3, end=4)
        items = [task(1, done=True), task(2, kind="lab", slot=slot), task(3, kind="change", slot=slot),
                 task(4, kind="exam", slot=slot, deadline=""), task(5, kind="lab")]
        before = copy.deepcopy(items)
        actual = rank(*items)
        self.assertEqual(items, before)
        self.assertEqual([t["id"] for t in actual], [4, 5])
        self.assertTrue(actual[0]["dueSoon"])

    def test_windows_and_workload_priority(self):
        items = [task(i, workload=v) for i, v in enumerate(("极小", "较小", "一般", "较大", "极大"))]
        result = rank(*items)
        self.assertEqual([t["leadDays"] for t in result], [7, 4, 2, 1, 0])
        self.assertEqual([t["id"] for t in result], [4, 3, 2, 1, 0])
        self.assertEqual(result[1]["prepareOn"], "2026-03-11")

    def test_24h_inclusive_outweighs_large_future_job(self):
        big = task(1, deadline="2026-03-11 12:01", workload="极大")
        tiny = task(2, deadline="2026-03-11 12:00", workload="极小")
        self.assertEqual(rank(big, tiny)[0]["id"], 2)
        self.assertIn("24 小时", rank(big, tiny)[0]["priorityReason"])

    def test_two_urgent_items_earliest_first(self):
        items = rank(task(1, deadline="2026-03-10 19:00", workload="极大"),
                     task(2, deadline="2026-03-10 13:00", workload="极小"))
        self.assertEqual([t["id"] for t in items], [2, 1])

    def test_ranking_does_not_double_count_exam_or_weight_or_credits(self):
        items = [task(1, credits=1, category="报告"), task(2, kind="exam", category="考试", credits=5)]
        for strategy in ("balanced", "research", "graduate"):
            for percent in (10, 60):
                weights = {"数学": [dict(name="报告", weight=percent, count=1),
                                  dict(name="考试", weight=100-percent, count=1)]}
                a, b = rank(*items, strategy=strategy, weights=weights)
                self.assertEqual(a["id"], 1)
                self.assertEqual(a["prepareOn"], b["prepareOn"])
                self.assertIn(str(percent)+"%", a["assessmentLabel"])
                self.assertEqual(b["credits"], 5)

    def test_category_total_is_not_a_single_report(self):
        for item, expected in [(dict(weight=60), "合计占总评 60%"), (dict(weight=60, count=3), "合计占总评 60%"),
                               (dict(weight=60, count=3, equal=True), "占总评 20%")]:
            result, = rank(task(category="报告"), weights={"数学": [dict(name="报告", **item)]})
            self.assertIn(expected, result["assessmentLabel"])

    def test_far_future_and_unknown_dates_stay_visible(self):
        result = rank(task(1, deadline=""), task(2, deadline="2026-06-01"), task(3, deadline="invalid"))
        self.assertEqual([i["id"] for i in result], [2, 1, 3])
        self.assertTrue(all(i["recommend"] for i in result))
        self.assertEqual(result[1]["prepareOn"], "")
        self.assertIn("待定", result[1]["priorityReason"])

    def test_past_and_optional_are_reminders_only(self):
        items = rank(task(1, deadline="2026-03-10 12:00"), task(2, facts={"risk":"optional"}),
                     task(3, mandatory=True, facts={"risk":"optional"}))
        self.assertEqual([t["id"] for t in items if t["recommend"]], [3])

    def test_date_only_and_before_are_consistent_with_reminders(self):
        a, b = rank(task(1, deadline="2026-03-11", requirements="3月11日）前提交"),
                    task(2, deadline="2026-03-11"))
        self.assertTrue(a["dueSoon"])
        self.assertFalse(b["dueSoon"])
        self.assertFalse(a["overdue"])

    def test_homework_can_outrank_exam(self):
        items = [task(1, kind="exam", title="期末考试", deadline="2026-03-21", workload=""),
                 task(2, title="提交实验报告", deadline="2026-03-13", requirements="几份实验报告合并成一个 PDF", workload="")]
        for s in ("balanced", "research", "graduate"):
            a, b = rank(*items, strategy=s)
            self.assertEqual(a["id"], 2)
            self.assertEqual(a["workloadLabel"], "较大")
            self.assertEqual(b["leadDays"], 9 if s=="research" else 7)

    def test_manual_workload_overrides_facts_and_legacy_minutes(self):
        a = task(title="期末考试", kind="exam", workload="极小", facts={"workload":"较大"}, minutes=60)
        self.assertEqual(rank(a)[0]["leadDays"], 0)
        self.assertEqual(rank(dict(a, workload=""))[0]["leadDays"], 4)
        self.assertEqual(rank(dict(a, workload="", facts={}))[0]["leadDays"], 1)

    def test_unconfirmed_risk_never_promotes_a_task(self):
        for facts in ({"risk":"critical"}, {"risk":"serious","confidence":"low","riskEvidence":"不得参加考试"}):
            self.assertEqual(rank(task(facts=facts))[0]["leadDays"], 2)

    def test_verified_consequence_or_manual_requirement(self):
        for t in (task(mandatory=True), task(facts=dict(risk="serious", riskEvidence="不交无法参加考试"))):
            self.assertEqual(rank(t)[0]["leadDays"], 3)
            self.assertEqual(rank(t,strategy="graduate")[0]["leadDays"], 4)
            self.assertTrue(rank(t)[0]["riskLabel"])

    def test_accepted_fallback(self):
        t = task(fallback=True)
        self.assertEqual(rank(t)[0]["leadDays"], 1)
        self.assertEqual(rank(t, strategy="research")[0]["leadDays"], 2)
        self.assertFalse(rank(t, strategy="graduate")[0]["recommend"])
        self.assertTrue(rank(dict(t, mandatory=True), strategy="graduate")[0]["recommend"])

    def test_ties_stable_and_bad_strategy_rejected(self):
        self.assertEqual([i["id"] for i in rank(task(2), task(1))], [2, 1])
        with self.assertRaises(ValueError):
            rank(task(), strategy="unknown")
