"""ranking 纯函数测试：只使用合成任务，不访问外部数据。"""

from __future__ import annotations

import copy
import math
import unittest
from datetime import datetime

from academic_rules import ranking

NOW = datetime(2026, 3, 10, 12, 0)
WEIGHTS = {
    "数据结构": [
        {"name": "高占比", "weight": 60, "count": 1, "equal": True},
        {"name": "低占比", "weight": 10, "count": 1, "equal": True},
        {"name": "报告", "weight": 30, "count": 1, "equal": True},
    ],
    "操作系统": [
        {"name": "高占比", "weight": 10, "count": 1, "equal": True},
        {"name": "低占比", "weight": 60, "count": 1, "equal": True},
    ],
}
FACTOR_KEYS = {"time", "workload", "grade", "risk", "credits"}


def make_task(task_id: int = 1, **overrides) -> dict:
    value = {
        "id": task_id,
        "kind": "homework",
        "course": "数据结构",
        "title": f"任务{task_id}",
        "deadline": "2026-03-12 12:00",
        "location": "",
        "requirements": "",
        "groupAlias": "group-a",
        "accountAlias": "acc-a",
        "messageId": f"m{task_id}",
        "sentAt": "2026-03-09T10:00:00+08:00",
        "version": 1,
        "createdAt": "2026-03-09T10:00:00Z",
        "updatedAt": "2026-03-09T10:00:00Z",
        "category": "高占比",
        "mandatory": False,
        "minutes": 60,
    }
    value.update(overrides)
    return value


def by_id(items: list[dict]) -> dict[int, dict]:
    return {item["id"]: item for item in items}


def reason_text(item: dict) -> str:
    return "；".join(item["reasons"])


def grade_score(percent: float) -> float:
    return 100.0 * min(1.0, math.sqrt(percent / 50.0))


class RankingTests(unittest.TestCase):
    def test_filters_done_and_scheduled_lab_change_and_preserves_fields(self) -> None:
        slot = {"date": "2026-03-11", "start": 1, "end": 2, "replaces": ""}
        tasks = [
            make_task(1, requirements="保留我", customNote="x"),
            make_task(2, done=True),
            make_task(3, kind="lab", slot=slot),
            make_task(4, kind="change", slot=slot),
            make_task(5, kind="lab"),
            make_task(6, kind="change"),
            make_task(7, kind="exam", slot=slot),
        ]
        original = copy.deepcopy(tasks)

        result = ranking.rank(tasks, WEIGHTS, "balanced", NOW)

        self.assertEqual(tasks, original)
        self.assertEqual({item["id"] for item in result}, {1, 5, 6, 7})
        self.assertEqual(len(result), 4)
        source = {item["id"]: item for item in tasks}
        for item in result:
            self.assertIsNot(item, source[item["id"]])
            for key, value in source[item["id"]].items():
                if key not in (
                    "score",
                    "reasons",
                    "factors",
                    "workloadLabel",
                ):
                    self.assertEqual(item[key], value)
            self.assertIsInstance(item["score"], (int, float))
            self.assertNotIsInstance(item["score"], bool)
            self.assertTrue(math.isfinite(item["score"]))
            self.assertIsInstance(item["reasons"], list)
            self.assertTrue(item["reasons"])
            self.assertTrue(all(isinstance(reason, str) for reason in item["reasons"]))
            self.assertEqual(set(item["factors"]), FACTOR_KEYS)
            self.assertIsInstance(item["workloadLabel"], str)
            self.assertTrue(item["workloadLabel"])
        scores = [item["score"] for item in result]
        self.assertEqual(scores, sorted(scores, reverse=True))

    def test_deadline_date_end_of_day_and_overdue(self) -> None:
        tasks = [
            make_task(1, deadline="2026-03-10"),
            make_task(2, deadline="2026-03-11 12:00"),
            make_task(3, deadline="2026-03-10 11:59"),
            make_task(4, deadline=""),
        ]

        result = ranking.rank(tasks, WEIGHTS, "balanced", NOW)

        self.assertEqual([item["id"] for item in result], [3, 1, 2, 4])
        info = by_id(result)
        self.assertIn("已过截止", reason_text(info[3]))
        self.assertIn("当天末", reason_text(info[1]))
        self.assertNotIn("已过截止", reason_text(info[1]))
        self.assertIn("未知", reason_text(info[4]))
        self.assertEqual(info[3]["factors"]["time"], 100.0)
        self.assertAlmostEqual(
            info[1]["factors"]["time"],
            100.0 * 2 ** (-(0.5 / 3.0)),
            places=6,
        )
        self.assertAlmostEqual(
            info[2]["factors"]["time"],
            100.0 * 2 ** (-(1.0 / 3.0)),
            places=6,
        )
        self.assertEqual(info[4]["factors"]["time"], 20.0)
        self.assertGreater(info[3]["score"], info[1]["score"])
        self.assertGreater(info[1]["score"], info[2]["score"])
        self.assertGreater(info[2]["score"], info[4]["score"])

    def test_time_factor_formula_three_and_six_days(self) -> None:
        tasks = [
            make_task(1, deadline="2026-03-13 12:00"),
            make_task(2, deadline="2026-03-16 12:00"),
            make_task(3, deadline=""),
        ]

        info = by_id(ranking.rank(tasks, WEIGHTS, "balanced", NOW))

        self.assertAlmostEqual(info[1]["factors"]["time"], 50.0, places=6)
        self.assertAlmostEqual(info[2]["factors"]["time"], 25.0, places=6)
        self.assertEqual(info[3]["factors"]["time"], 20.0)
        self.assertIn("截止时间未知", reason_text(info[3]))

    def test_workload_and_urgency_priority(self) -> None:
        tasks = [
            make_task(
                1,
                deadline="2026-03-10 13:00",
                category="低占比",
                minutes=30,
                mandatory=False,
            ),
            make_task(
                2,
                deadline="2026-04-10 12:00",
                category="低占比",
                minutes=30,
                mandatory=True,
            ),
            make_task(
                3,
                deadline="2026-03-10 13:00",
                category="低占比",
                minutes=180,
                mandatory=False,
            ),
        ]

        result = ranking.rank(tasks, WEIGHTS, "research", NOW)

        self.assertEqual([item["id"] for item in result], [3, 1, 2])
        info = by_id(result)
        self.assertGreater(info[1]["score"], info[2]["score"])
        self.assertGreater(info[3]["score"], info[1]["score"])
        self.assertIn("180", reason_text(info[3]))
        self.assertGreater(info[3]["factors"]["workload"], info[1]["factors"]["workload"])

    def test_strategy_reverses_equal_deadline_and_workload(self) -> None:
        tasks = [
            make_task(
                1,
                title="高占比非必过",
                deadline="2026-03-20 12:00",
                category="高占比",
                mandatory=False,
                minutes=120,
            ),
            make_task(
                2,
                title="低占比必过",
                deadline="2026-03-20 12:00",
                category="低占比",
                mandatory=True,
                minutes=120,
            ),
        ]

        research = ranking.rank(tasks, WEIGHTS, "research", NOW)
        graduate = ranking.rank(tasks, WEIGHTS, "graduate", NOW)

        self.assertEqual([item["id"] for item in research], [1, 2])
        self.assertEqual([item["id"] for item in graduate], [2, 1])
        self.assertNotEqual(
            [item["id"] for item in research],
            [item["id"] for item in graduate],
        )
        self.assertGreater(research[0]["score"], research[1]["score"])
        self.assertGreater(graduate[0]["score"], graduate[1]["score"])
        self.assertIn("60%", reason_text(by_id(research)[1]))
        self.assertIn("不等同单项得分", reason_text(by_id(research)[1]))
        self.assertIn("10%", reason_text(by_id(graduate)[2]))
        self.assertIn("必过", reason_text(by_id(graduate)[2]))

    def test_strategy_weights_change_sensitivity(self) -> None:
        common = {"deadline": "2026-03-12 12:00", "minutes": 120}
        high = make_task(1, category="高占比", mandatory=False, **common)
        low = make_task(2, category="低占比", mandatory=False, **common)

        gaps = {}
        for strategy in ("balanced", "research", "graduate"):
            info = by_id(ranking.rank([high, low], WEIGHTS, strategy, NOW))
            gaps[strategy] = info[1]["score"] - info[2]["score"]
        self.assertGreater(gaps["research"], gaps["balanced"])
        self.assertGreater(gaps["balanced"], gaps["graduate"])
        self.assertGreater(gaps["graduate"], 0)

        far_common = {"deadline": "2026-03-20 12:00", "minutes": 120}
        mandatory = make_task(3, category="高占比", mandatory=True, **far_common)
        optional = make_task(4, category="高占比", mandatory=False, **far_common)
        mandatory_gaps = {}
        for strategy in ("balanced", "research", "graduate"):
            info = by_id(ranking.rank([mandatory, optional], WEIGHTS, strategy, NOW))
            mandatory_gaps[strategy] = info[3]["score"] - info[4]["score"]
        self.assertAlmostEqual(
            mandatory_gaps["balanced"],
            mandatory_gaps["research"],
            places=6,
        )
        self.assertGreater(mandatory_gaps["graduate"], mandatory_gaps["balanced"])
        self.assertGreater(mandatory_gaps["research"], 0)

    def test_unknown_values_explained_and_no_grade_prediction(self) -> None:
        unknown = make_task(
            1,
            course="",
            category="",
            deadline="",
            minutes=None,
            mandatory=None,
        )
        unconfigured = make_task(2, course="数据结构", category="不存在类别")
        invalid_weights = {
            "数据结构": [{"name": "不存在类别", "weight": "很多"}],
        }

        result = ranking.rank([unknown, unconfigured], invalid_weights, "balanced", NOW)
        info = by_id(result)
        unknown_text = reason_text(info[1])
        for phrase in (
            "截止时间未知",
            "工作量待估",
            "必过标记未知",
            "考核类别未知",
            "不等同单项得分",
            "不预测成绩",
        ):
            self.assertIn(phrase, unknown_text)
        self.assertEqual(info[1]["workloadLabel"], "待估")
        self.assertEqual(info[1]["factors"]["workload"], 50.0)
        invalid_text = reason_text(info[2])
        self.assertIn("配置无效", invalid_text)
        self.assertIn("不等同单项得分", invalid_text)
        for item in result:
            self.assertEqual(set(item["factors"]), FACTOR_KEYS)
            self.assertTrue(math.isfinite(item["score"]))
            self.assertGreaterEqual(item["score"], 0)
            self.assertLessEqual(item["score"], 100)
            for value in item["factors"].values():
                self.assertTrue(math.isfinite(value))
                self.assertGreaterEqual(value, 0)
                self.assertLessEqual(value, 100)

    def test_unknown_strategy_rejected_and_ties_stable(self) -> None:
        with self.assertRaises(ValueError):
            ranking.rank([], WEIGHTS, "other", NOW)

        first = make_task(1)
        second = make_task(2)
        result = ranking.rank([first, second], WEIGHTS, "balanced", NOW)
        self.assertEqual([item["id"] for item in result], [1, 2])
        self.assertEqual(result[0]["score"], result[1]["score"])

    def test_workload_labels_precedence_and_legacy_minutes(self) -> None:
        for label, expected in (
            ("极小", 10.0),
            ("较小", 25.0),
            ("一般", 50.0),
            ("较大", 75.0),
            ("极大", 100.0),
        ):
            item = ranking.rank(
                [make_task(1, workload=label)], WEIGHTS, "balanced", NOW
            )[0]
            self.assertAlmostEqual(item["factors"]["workload"], expected)
            self.assertEqual(item["workloadLabel"], label)
            self.assertIn(label, reason_text(item))

        personal = ranking.rank(
            [
                make_task(
                    1,
                    workload="极大",
                    facts={"workload": "极小"},
                    minutes=30,
                )
            ],
            WEIGHTS,
            "balanced",
            NOW,
        )[0]
        self.assertEqual(personal["factors"]["workload"], 100.0)
        self.assertEqual(personal["workloadLabel"], "极大")

        facts_only = ranking.rank(
            [make_task(1, facts={"workload": "一般"})],
            WEIGHTS,
            "balanced",
            NOW,
        )[0]
        self.assertEqual(facts_only["factors"]["workload"], 50.0)
        self.assertEqual(facts_only["workloadLabel"], "一般")

        facts_over_minutes = ranking.rank(
            [
                make_task(
                    1,
                    workload="无效标签",
                    facts={"workload": "较小"},
                    minutes=180,
                )
            ],
            WEIGHTS,
            "balanced",
            NOW,
        )[0]
        self.assertEqual(facts_over_minutes["factors"]["workload"], 25.0)
        self.assertEqual(facts_over_minutes["workloadLabel"], "较小")

        legacy = ranking.rank(
            [make_task(1, minutes=180)], WEIGHTS, "balanced", NOW
        )[0]
        self.assertEqual(legacy["factors"]["workload"], 75.0)
        self.assertEqual(legacy["workloadLabel"], "较大")
        self.assertIn("180", reason_text(legacy))

        unknown = ranking.rank(
            [make_task(1, minutes=None)], WEIGHTS, "balanced", NOW
        )[0]
        self.assertEqual(unknown["factors"]["workload"], 50.0)
        self.assertEqual(unknown["workloadLabel"], "待估")
        self.assertIn("待估", reason_text(unknown))

    def test_grade_factor_count_equal_and_unknown_fallback(self) -> None:
        grouped_task = make_task(
            1, category="多次作业", kind="homework"
        )
        grouped_weights = {
            "数据结构": [
                {"name": "多次作业", "weight": 40, "count": 4, "equal": True}
            ]
        }
        grouped = ranking.rank(
            [grouped_task], grouped_weights, "balanced", NOW
        )[0]
        self.assertAlmostEqual(
            grouped["factors"]["grade"], grade_score(10.0), places=6
        )
        self.assertIn("10%", reason_text(grouped))
        self.assertIn("不等同单项得分", reason_text(grouped))

        single = ranking.rank(
            [make_task(1, category="高占比", kind="homework")],
            WEIGHTS,
            "balanced",
            NOW,
        )[0]
        self.assertAlmostEqual(single["factors"]["grade"], 100.0, places=6)

        for kind, expected, kind_name, percent_text in (
            ("exam", 75, "考试", "75分"),
            ("homework", 35, "作业", "35分"),
            ("lab", 20, "其他", "20分"),
        ):
            item = ranking.rank(
                [
                    make_task(
                        1,
                        course="未知课程",
                        category="未知类别",
                        kind=kind,
                    )
                ],
                {},
                "balanced",
                NOW,
            )[0]
            self.assertAlmostEqual(item["factors"]["grade"], expected, places=6)
            text = reason_text(item)
            self.assertIn("估算", text)
            self.assertIn(kind_name, text)
            self.assertIn(percent_text, text)
            self.assertIn("不等同单项得分", text)

        ordinary_weights = {
            "数据结构": [{"name": "普通类别", "weight": 30}]
        }
        ordinary = ranking.rank(
            [
                make_task(
                    1,
                    course="数据结构",
                    category="普通类别",
                    kind="homework",
                )
            ],
            ordinary_weights,
            "balanced",
            NOW,
        )[0]
        self.assertAlmostEqual(
            ordinary["factors"]["grade"], 35.0, places=6
        )
        self.assertIn("不将普通类别当作单项", reason_text(ordinary))

        invalid_count_weights = {
            "数据结构": [
                {"name": "普通类别", "weight": 30, "count": 0, "equal": True}
            ]
        }
        invalid_count = ranking.rank(
            [
                make_task(
                    1,
                    course="数据结构",
                    category="普通类别",
                    kind="exam",
                )
            ],
            invalid_count_weights,
            "balanced",
            NOW,
        )[0]
        self.assertAlmostEqual(
            invalid_count["factors"]["grade"], 75.0, places=6
        )
        self.assertIn("不将普通类别当作单项", reason_text(invalid_count))

    def test_risk_factor_mandatory_facts_and_critical(self) -> None:
        def item_for(**overrides: object) -> dict:
            return ranking.rank(
                [make_task(1, **overrides)], WEIGHTS, "balanced", NOW
            )[0]

        for risk, expected in (
            ("serious", 90.0),
            ("exam", 75.0),
            ("normal", 40.0),
            ("optional", 5.0),
        ):
            item = item_for(facts={"risk": risk})
            self.assertEqual(item["factors"]["risk"], expected)
            self.assertIn("风险", reason_text(item))

        mandatory = item_for(
            mandatory=True,
            facts={"risk": "optional"},
            deadline="2026-03-20 12:00",
        )
        self.assertEqual(mandatory["factors"]["risk"], 100.0)
        self.assertIn("必过", reason_text(mandatory))

        critical = item_for(facts={"risk": "critical"})
        self.assertEqual(critical["factors"]["risk"], 90.0)
        self.assertIn("较高风险", reason_text(critical))
        self.assertIn("不视为必过", reason_text(critical))

        critical_unknown_mandatory = item_for(
            mandatory=None, facts={"risk": "critical"}
        )
        self.assertEqual(critical_unknown_mandatory["factors"]["risk"], 90.0)

        critical_mandatory = item_for(
            mandatory=True,
            facts={"risk": "critical"},
            deadline="2026-03-20 12:00",
        )
        self.assertEqual(critical_mandatory["factors"]["risk"], 100.0)

        model_mandatory = item_for(
            mandatory=False,
            facts={
                "risk": "critical",
                "mandatory": True,
                "override": "mandatory",
            },
        )
        self.assertEqual(model_mandatory["factors"]["risk"], 90.0)

        model_replacement = item_for(
            mandatory=False,
            facts={"risk": "optional", "mandatory": True},
        )
        self.assertEqual(model_replacement["factors"]["risk"], 5.0)

        low_confidence = item_for(
            kind="homework",
            facts={"risk": "serious", "confidence": "low"},
        )
        self.assertEqual(low_confidence["factors"]["risk"], 40.0)
        self.assertIn("置信度低", reason_text(low_confidence))

        low_confidence_exam = item_for(
            kind="exam",
            facts={"risk": "critical", "riskConfidence": "low"},
        )
        self.assertEqual(low_confidence_exam["factors"]["risk"], 75.0)
        self.assertIn("置信度低", reason_text(low_confidence_exam))

        unknown_exam = item_for(kind="exam")
        self.assertEqual(unknown_exam["factors"]["risk"], 75.0)
        self.assertIn("考试类型", reason_text(unknown_exam))

        unknown_other = item_for(kind="homework")
        self.assertEqual(unknown_other["factors"]["risk"], 40.0)
        self.assertIn("非考试类型", reason_text(unknown_other))

        unknown_mystery = item_for(kind="exam", facts={"risk": "mystery"})
        self.assertEqual(unknown_mystery["factors"]["risk"], 75.0)

    def test_credits_factor_mapping_and_unknown(self) -> None:
        for credits, expected in (
            (0.2, 14.0),
            (2.5, 60.0),
            (3.5, 80.0),
            (4.5, 95.0),
            (1, 30.0),
            (2, 50.0),
            (3, 70.0),
            (4, 90.0),
            (5, 100.0),
            (None, 50.0),
            (0, 50.0),
            (6, 50.0),
            ("3", 50.0),
            (True, 50.0),
        ):
            item = ranking.rank(
                [make_task(1, credits=credits)], WEIGHTS, "balanced", NOW
            )[0]
            self.assertEqual(item["factors"]["credits"], expected)

        valid = ranking.rank(
            [make_task(1, credits=4)], WEIGHTS, "balanced", NOW
        )[0]
        self.assertIn("4", reason_text(valid))
        unknown = ranking.rank(
            [make_task(1, credits=None)], WEIGHTS, "balanced", NOW
        )[0]
        self.assertIn("未知", reason_text(unknown))

    def test_strategy_weights_exact_score_and_48h_mandatory_floor(self) -> None:
        custom_weights = {
            "课程": [
                {"name": "小测", "weight": 20, "count": 1, "equal": True}
            ]
        }
        task = make_task(
            1,
            course="课程",
            category="小测",
            deadline="2026-03-13 12:00",
            workload="较大",
            credits=3,
            mandatory=False,
            facts={"risk": "normal"},
        )
        expected_factors = {
            "time": 50.0,
            "workload": 75.0,
            "grade": grade_score(20.0),
            "risk": 40.0,
            "credits": 70.0,
        }
        strategy_weights = {
            "balanced": (0.30, 0.15, 0.25, 0.20, 0.10),
            "research": (0.25, 0.15, 0.30, 0.20, 0.10),
            "graduate": (0.30, 0.10, 0.10, 0.45, 0.05),
        }
        order = ("time", "workload", "grade", "risk", "credits")
        for strategy, strategy_w in strategy_weights.items():
            item = ranking.rank(
                [task], custom_weights, strategy, NOW
            )[0]
            for key, value in expected_factors.items():
                self.assertAlmostEqual(
                    item["factors"][key], value, places=6
                )
            expected_score = sum(
                weight * expected_factors[key]
                for weight, key in zip(strategy_w, order)
            )
            self.assertAlmostEqual(
                item["score"], round(expected_score, 4), places=4
            )

        near = make_task(
            1,
            deadline="2026-03-12 12:00",
            mandatory=True,
            workload="极小",
            kind="lab",
            credits=1,
        )
        far = make_task(
            2,
            deadline="2026-03-12 13:00",
            mandatory=True,
            workload="极小",
            kind="lab",
            credits=1,
        )
        past = make_task(
            3,
            deadline="2026-03-10 11:00",
            mandatory=True,
            workload="极小",
            kind="lab",
            credits=1,
        )
        floored = by_id(
            ranking.rank([near, far, past], WEIGHTS, "balanced", NOW)
        )
        self.assertEqual(floored[1]["score"], 90.0)
        self.assertIn("保底90", reason_text(floored[1]))
        self.assertLess(floored[2]["score"], 90.0)
        self.assertNotIn("保底90", reason_text(floored[2]))
        self.assertLess(floored[3]["score"], 90.0)
        self.assertNotIn("保底90", reason_text(floored[3]))

    def test_legacy_estimate_is_labelled_and_manual_wins(self):
        tasks = [make_task(1,minutes=None,title="提交实验报告",requirements="几份实验报告合并成一个 PDF"),
                 make_task(2,minutes=None,title="期末考试",kind="exam"),
                 make_task(3,minutes=None,title="期末考试",kind="exam",workload="较小")]
        items=by_id(ranking.rank(tasks, {}, "graduate", NOW))
        self.assertEqual([items[i]["workloadLabel"] for i in (1,2,3)], ["较大","较大","较小"])
        self.assertIn("暂估",reason_text(items[1]))

    def test_graduate_fallback_only_reminder_zero(self) -> None:
        fallback = make_task(1, fallback=True, mandatory=False)
        normal = make_task(2)

        graduate = by_id(
            ranking.rank([fallback, normal], WEIGHTS, "graduate", NOW)
        )
        self.assertEqual(graduate[1]["score"], 0.0)
        self.assertIn("替代方案", reason_text(graduate[1]))
        self.assertIn("仅保留提醒", reason_text(graduate[1]))
        self.assertEqual(set(graduate[1]["factors"]), FACTOR_KEYS)
        self.assertGreater(graduate[2]["score"], 0.0)

        balanced = by_id(
            ranking.rank([fallback], WEIGHTS, "balanced", NOW)
        )
        self.assertGreater(balanced[1]["score"], 0.0)

        mandatory_fallback = make_task(3, fallback=True, mandatory=True)
        graduate_mandatory = by_id(
            ranking.rank([mandatory_fallback], WEIGHTS, "graduate", NOW)
        )
        self.assertGreater(graduate_mandatory[3]["score"], 0.0)


if __name__ == "__main__":
    unittest.main()
