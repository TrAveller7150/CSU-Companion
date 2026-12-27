import unittest
from copy import deepcopy

from degree_progress import build_progress


def pages():
    return dict(
        semester="2026-2027-1",
        text="测试专业本科培养方案\n最低修满 50 学分，毕业设计答辩合格。",
        selection=[[["课程名称", "课程编码"], ["实践", "B"], ["跨期课", "C"]]],
        execution=[[["开课学期", "课程编号", "课程名称", "学分", "课程属性"],
                    ["2026-2027-1", "B", "实践", "0.2", "必修"],
                    ["2026-2027-1", "C", "跨期课", "2", "必修"],
                    ["2026-2027-1", "D", "没选", "3", "选修"]]],
        curriculum=[
            [["课程类别", "必修课", "选修课", "合计"],
             ["合计", "38", "", "12", "", "50"]],
            [["课程类别", "课程编号", "课程名称", "课程属性", "学分", "开课学期", "学分要求"],
             ["专业", "专业选修课", "X", "原理", "选修", "2.5", "40", "1", "三选一，选修6个学分，总计8学分"],
             ["通识", "外语类", "Y", "英语", "选修", "2", "32", "1", "限定选修2学分"],
             ["通识", "文化素质类学分", "含艺术类课程", "6学分"],
             ["课外研学", "课外学分", "其中创新创业实践2学分", "4学分"]],
            [["课程编号", "课程名称", "课程属性", "学分", "备注"],
             ["A", "导论", "必修", "3", ""], ["第1学期建议 最低修读 3 学分"],
             ["B", "实践", "必修", "0.2", ""], ["C", "跨期课", "必修", "0", "下一学期计成绩"],
             ["D", "没选", "选修", "3", ""], ["第2学期建议 最低修读 0.2 学分"]]],
        summary=[
            [["类别", "毕业要求", "已修"], ["必修课学分(含毕设/论文)", "", "0"],
             ["专业选修课学分", "", "4.5"], ["全校性选修课学分", "", "0"],
             ["课外研学", "", "1"], ["总学分", "最低 分", "5.5"], ["未认定的学分共", "0 分"]],
            [["学年学期1", "课程编号"], ["2025-2026-2学期\n总学分要求：3", "A"],
             ["2026-2027-1学期\n总学分要求：0.2", "B"]],
            [["研学类别", "学分"], ["技能考试", "1"]]],
        grades=[[["课程", "成绩", "学分", "课程属性", "课程性质", "获得学期"],
                 ["[X]原理", "合格", "2.5", "选修", "专业选修课", "2025-2026-2"],
                 ["[Y]英语", "优", "2", "选修", "外语类", "2025-2026-2"]]])


class DegreeTest(unittest.TestCase):
    def test_pending_excludes_earned_and_deferred_and_groups_by_code(self):
        sample = pages()
        sample["selection"][0].extend([["没选", "D"], ["原理", "X"]])
        sample["execution"][0].append(["2026-2027-1", "X", "原理", "2.5", "选修"])
        sample["curriculum"][1].append(["专业", "专业选修课", "D", "没选", "选修", "3", "48", "2", "总计8学分"])
        sample["curriculum"][2].insert(-1, ["X", "原理", "选修", "2.5", ""])
        data = build_progress(**sample)
        self.assertEqual(data["pending"], 3.2)
        self.assertEqual(data["taking"], 5.7)
        self.assertEqual(data["earned"], 5.5)
        self.assertEqual(data["categories"]["专业选修课"]["pending"], 3)
        self.assertEqual(data["categories"]["必修课"]["pending"], 0.2)
        self.assertEqual([c["status"] for c in data["courses"]], ["pending","deferred","pending","earned"])

    def test_selected_only_and_term_credit(self):
        data = build_progress(**pages())
        self.assertEqual(data["earned"], 5.5)
        self.assertEqual(data["minimum"], 50)
        self.assertEqual(data["taking"], 0.2)
        self.assertEqual([(r["name"], r["credits"]) for r in data["courses"]], [("实践", 0.2), ("跨期课", 0)])
        self.assertEqual(data["courses"][1]["note"], "下一学期计成绩")
        self.assertIn("导论", data["overdue"])

    def test_do_not_mix_electives_or_infer_subgroups(self):
        data = build_progress(**pages())
        self.assertEqual(data["official"]["专业选修课学分"], 4.5)
        self.assertEqual(data["categories"]["专业选修课"]["credits"], 2.5)
        self.assertEqual(data["categories"]["专业选修课"]["target"], 8)
        self.assertEqual(data["categories"]["外语类"]["credits"], 2)
        self.assertEqual(data["categories"]["课外研学"]["items"], ["技能考试 · 1"])
        self.assertEqual(data["categories"]["文化素质类"]["target"], 6)

    def test_failed_duplicate_and_unearned_do_not_inflate(self):
        sample = pages()
        rows = sample["grades"][0]
        rows.extend([deepcopy(rows[1]), ["[A]导论", "59", "3", "必修", "学科基础课", "2025-2026-2"],
                     ["[Z]写作", "良", "2", "选修", "专业选修课", ""]])
        data = build_progress(**sample)
        self.assertEqual(data["categories"]["专业选修课"]["credits"], 2.5)
        self.assertTrue(data["warnings"])
        self.assertIn("导论", data["overdue"])

    def test_no_guess_when_source_missing_or_inconsistent(self):
        for key in ("semester", "summary", "curriculum", "grades", "selection", "execution"):
            sample = pages()
            sample[key] = [] if key != "semester" else "2026-2027-2"
            with self.subTest(key=key), self.assertRaises(ValueError):
                build_progress(**sample)
        sample = pages()
        sample["selection"][0].append(["跨计划", "NOT-IN-PLAN"])
        data = build_progress(**sample)
        self.assertIsNone(data["taking"])
        self.assertIsNone(data["courses"][-1]["credits"])
        self.assertTrue(data["warnings"])

    def test_different_credits_for_same_id_and_uncertified_research(self):
        sample = pages()
        sample["grades"][0].append(["[X]原理", "优", "4", "选修", "专业选修课", "2025-2026-2"])
        sample["summary"][0][-1][-1] = "2 分"
        data = build_progress(**sample)
        self.assertEqual(data["categories"]["专业选修课"]["items"], [])
        self.assertEqual(data["earned"], 5.5)
        self.assertTrue(any("未认定" in msg for msg in data["warnings"]))

    def test_incomplete_selection_and_mismatched_research_rejected(self):
        sample = pages()
        sample["selection"][0].append(["缺少编号"])
        with self.assertRaises(ValueError):
            build_progress(**sample)
        sample = pages()
        sample["summary"][2].append(["技能考试", "1"])
        data = build_progress(**sample)
        self.assertEqual(data["categories"]["课外研学"]["credits"], 1)
        self.assertTrue(any("研学" in msg for msg in data["warnings"]))
