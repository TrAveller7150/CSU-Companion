import batch
import sqlite3
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

import academic
import inbox

MSG = {"id": "m1", "text": "1月15日交报告", "sentAt": 1735689600,
       "groupAlias": "g", "accountAlias": "a"}
DRAFT = {"kind": "homework", "course": "课程", "title": "报告",
         "deadline": "2099-01-15", "location": "", "requirements": ""}


class FactsTest(unittest.TestCase):
    def test_prompt_and_academic_facts(self):
        for word in ("facts", "workload", "极小", "极大", "risk", "critical",
                     "serious", "exam", "normal", "optional", "condition",
                     "alternative", "reason", "confidence", "high", "medium",
                     "low", "必过", "降权", "分数", "个人资格"):
            self.assertIn(word, inbox.PROMPT)
        with tempfile.TemporaryDirectory() as d:
            db = str(Path(d) / "a.db")
            facts = {"workload": "极大", "risk": "critical", "condition": "需选课",
                     "alternative": "长" * 100, "reason": "通知", "confidence": "high",
                     "extra": "忽略"}
            facts["riskEvidence"] = "缺交无法结课"
            saved = academic.handle("save", {"message": dict(MSG, text="1月15日交报告，缺交无法结课"), "draft": DRAFT, "facts": facts}, db)
            tid = saved["task"]["id"]
            expected = {"workload": "极大", "risk": "critical", "riskEvidence": "缺交无法结课", "condition": "需选课",
                        "reason": "通知", "confidence": "high"}
            listed = academic.handle("list", {}, db)["tasks"]
            self.assertEqual(listed[0]["facts"], expected)
            bad = academic.handle("save", {
                "message": dict(MSG, id="m2"), "draft": dict(DRAFT, title="其他"),
                "facts": {"workload": "超大", "risk": "urgent", "confidence": "certain"}}, db)
            listed = academic.handle("list", {}, db)["tasks"]
            self.assertEqual(next(t for t in listed if t["id"] == bad["task"]["id"])["facts"], {})
            update = academic.handle("save", {
                "message": dict(MSG, id="m3", text="补充"), "draft": dict(DRAFT, title="报告2"),
                "taskId": tid, "version": 1, "fields": ["title"],
                "facts": {"workload": "极小"}}, db)
            self.assertNotIn("error", update)
            listed = academic.handle("list", {"accountAlias": "a"}, db)["tasks"]
            self.assertEqual(next(t for t in listed if t["id"] == tid)["facts"], expected)
            con = academic._connect(db)
            with con:
                con.execute("DELETE FROM tasks WHERE id=?", (tid,))
            self.assertEqual(con.execute("SELECT COUNT(*) FROM task_facts WHERE task_id=?", (tid,)).fetchone()[0], 0)
            con.close()

    def test_background_risk_needs_source_and_preserves_manual_workload(self):
        import planner
        with tempfile.TemporaryDirectory() as d:
            server = SimpleNamespace(academic_db_path=Path(d)/'b.db')
            target = batch.Batch(server)
            messages = [MSG, dict(MSG, id='m2', text='缺交无法结课')]
            facts = dict(workload='较大', risk='serious', riskEvidence='缺交无法结课')
            inbox.apply(target, messages, [dict(DRAFT, ids=[0, 1], high=True, facts=facts)])
            task, = planner.handle('plan', {}, server)['tasks']
            self.assertEqual(task['leadDays'], 5)
            self.assertEqual(task['riskLabel'], '缺交无法结课')
            self.assertTrue(planner.handle('save-plan-task', dict(task, workload='较小'), server)['ok'])
            task, = planner.handle('plan', {}, server)['tasks']
            self.assertEqual(task['leadDays'], 2)
            self.assertEqual(task['facts'], facts)

    def test_old_db_and_inbox_apply(self):
        with tempfile.TemporaryDirectory() as d:
            db = str(Path(d) / "a.db")
            academic.handle("save", {"message": MSG, "draft": DRAFT}, db)
            con = sqlite3.connect(db)
            con.execute("DROP TABLE task_facts")
            con.commit()
            con.close()
            self.assertEqual(academic.handle("list", {}, db)["tasks"][0]["facts"], {})

            target = batch.Batch(SimpleNamespace(academic_db_path=Path(d)/'b.db'))
            events = [dict(DRAFT,ids=[0], high=True, facts=dict(workload='较大')),
                      dict(DRAFT,ids=[0], high=True,title='待定事项', facts=dict(condition='条件不明',score=100))]
            inbox.apply(target,[MSG],events)
            task, = academic._handle_list({},target.server.academic_db_path)['tasks']
            self.assertEqual(task['facts'],{'workload':'较大'})
            pending, = target.status()['pending']
            self.assertEqual(pending['facts'],{'condition':'条件不明'})
            self.assertEqual(pending['message']['text'],MSG['text'])
