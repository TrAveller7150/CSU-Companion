"""ranking 纯函数测试：只使用合成任务，不访问外部数据。"""

from __future__ import annotations

import copy
import math
import unittest
from datetime import datetime

import ranking

NOW = datetime(2026, 3, 10, 12, 0)
WEIGHTS = {
    "数据结构": [
        {"name": "高占比", "weight": 60},
        {"name": "低占比", "weight": 10},
        {"name": "报告", "weight": 30},
    ],
    "操作系统": [
        {"name": "高占比", "weight": 10},
        {"name": "低占比", "weight": 60},
    ],
}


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
                if key not in ("score", "reasons"):
                    self.assertEqual(item[key], value)
            self.assertIsInstance(item["score"], (int, float))
            self.assertNotIsInstance(item["score"], bool)
            self.assertTrue(math.isfinite(item["score"]))
            self.assertIsInstance(item["reasons"], list)
            self.assertTrue(item["reasons"])
            self.assertTrue(all(isinstance(reason, str) for reason in item["reasons"]))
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
        self.assertGreater(info[3]["score"], info[1]["score"])
        self.assertGreater(info[1]["score"], info[2]["score"])
        self.assertGreater(info[2]["score"], info[4]["score"])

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
                category="高占比",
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

    def test_strategy_reverses_equal_deadline_and_workload(self) -> None:
        tasks = [
            make_task(
                1,
                title="高占比非必过",
                deadline="2026-03-12 12:00",
                category="高占比",
                mandatory=False,
                minutes=120,
            ),
            make_task(
                2,
                title="低占比必过",
                deadline="2026-03-12 12:00",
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

        mandatory = make_task(3, category="高占比", mandatory=True, **common)
        optional = make_task(4, category="高占比", mandatory=False, **common)
        mandatory_gaps = {}
        for strategy in ("balanced", "research", "graduate"):
            info = by_id(ranking.rank([mandatory, optional], WEIGHTS, strategy, NOW))
            mandatory_gaps[strategy] = info[3]["score"] - info[4]["score"]
        self.assertGreater(mandatory_gaps["graduate"], mandatory_gaps["balanced"])
        self.assertGreater(mandatory_gaps["balanced"], mandatory_gaps["research"])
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
            "估计剩余分钟未知",
            "必过标记未知",
            "考核类别未知",
            "不等同单项得分",
            "不预测成绩",
        ):
            self.assertIn(phrase, unknown_text)
        invalid_text = reason_text(info[2])
        self.assertIn("配置无效", invalid_text)
        self.assertIn("不等同单项得分", invalid_text)
        for item in result:
            self.assertTrue(math.isfinite(item["score"]))
            self.assertGreaterEqual(item["score"], 0)
            self.assertLessEqual(item["score"], 100)

    def test_unknown_strategy_rejected_and_ties_stable(self) -> None:
        with self.assertRaises(ValueError):
            ranking.rank([], WEIGHTS, "other", NOW)

        first = make_task(1)
        second = make_task(2)
        result = ranking.rank([first, second], WEIGHTS, "balanced", NOW)
        self.assertEqual([item["id"] for item in result], [1, 2])
        self.assertEqual(result[0]["score"], result[1]["score"])


if __name__ == "__main__":
    unittest.main()
