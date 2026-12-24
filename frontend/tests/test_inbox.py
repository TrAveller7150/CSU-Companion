import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import academic
import batch
import inbox


class InboxTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name)/'db'
        self.b = batch.Batch(SimpleNamespace(academic_db_path=self.path))
        self.rows = [dict(id='x', accountAlias='a', groupAlias='g', sentAt=1797910500,
                          text='12月29日提交项目报告')]
        self.event = dict(ids=[0], kind='homework', course='测试', title='报告',
                          high=True, deadline='2099-12-29')

    def test_replay_undo(self):
        for _ in range(2):
            inbox.apply(self.b,self.rows,[self.event])
        state = self.b.status()
        self.assertEqual(state['pending'],[])
        item, = state['added']
        self.assertTrue(self.b.handle('undo-auto',item)['ok'])
        inbox.apply(self.b,self.rows,[self.event])
        self.assertEqual(academic._handle_list({},self.path)['tasks'],[])

    def test_completed_protected(self):
        inbox.apply(self.b,self.rows,[self.event])
        item, = self.b.status()['added']
        academic.handle('complete',dict(taskId=item['id'],done=True),self.path)
        self.assertEqual(self.b.handle('undo-auto',item)['error'],'version_conflict')

    def test_conflict_question_and_old(self):
        events = [dict(self.event,kind='change'),dict(self.event,title='项目',question='你负责吗？'),
                  dict(self.event,title='未定',deadline=''),dict(self.event,title='历史',deadline='2020-12-29')]
        inbox.apply(self.b,self.rows,events)
        state = self.b.status()
        self.assertFalse(state['added'])
        self.assertEqual(len(state['pending']),3)
        self.assertEqual(sum(x['quick'] for x in state['pending']),2)

    def test_condition_generates_followup_question(self):
        condition = '仅限已修读课程设计的学生'
        event = dict(self.event, deadline='', facts={'condition': condition, 'risk': 'normal'})
        inbox.apply(self.b, self.rows, [event])
        state = self.b.status()
        self.assertFalse(state['added'])
        item, = state['pending']
        self.assertEqual(item['question'], f'本次要求{condition}，你符合吗？')
        self.assertTrue(item['quick'])

    def test_condition_question_keeps_full_condition_and_limit(self):
        condition = '限' * 90
        event = dict(self.event, deadline='', facts={'condition': condition})
        inbox.apply(self.b, self.rows, [event])
        item, = self.b.status()['pending']
        self.assertEqual(item['question'], f'本次要求{condition}，你符合吗？')
        self.assertEqual(len(item['question']), 100)

        long_event = dict(self.event, title='长条件', deadline='',
                          facts={'condition': '限' * 120})
        inbox.apply(self.b, self.rows, [long_event])
        item, = [x for x in self.b.status()['pending'] if x['draft']['title'] == '长条件']
        self.assertLessEqual(len(item['question']), 100)
        self.assertTrue(item['question'].startswith('本次要求'))
        self.assertTrue(item['question'].endswith('，你符合吗？'))

    def test_pending_question_dedupe_keeps_different_conditions(self):
        rows = [dict(self.rows[0], id=k) for k in 'xyzw']
        events = [
            dict(self.event, ids=[0], title='项目', question='你负责吗？',
                 facts={'condition': '仅限A班'}),
            dict(self.event, ids=[1], title='项目', question='是你负责吗？',
                 facts={'condition': '仅限A班'}),
            dict(self.event, ids=[2], title='项目', question='你负责吗？',
                 facts={'condition': '仅限B班'}),
        ]
        inbox.apply(self.b, rows, events)
        self.assertEqual(len(self.b.status()['pending']), 2)
        inbox.apply(self.b, rows, [
            dict(self.event, ids=[3], title='项目', question='再确认一次？',
                 facts={'condition': '仅限A班'})
        ])
        self.assertEqual(len(self.b.status()['pending']), 2)

    def test_existing_task_new_restriction_needs_review(self):
        rows = [dict(self.rows[0], id='x'),
                dict(self.rows[0], id='y', text='12月29日提交项目报告，仅限已修读课程的学生')]
        inbox.apply(self.b, rows[:1], [dict(self.event, ids=[0])])
        task, = academic._handle_list({}, self.path)['tasks']
        restricted = dict(self.event, ids=[1], facts={'condition': '仅限已修读课程的学生'})
        inbox.apply(self.b, rows, [restricted])
        state = self.b.status()
        self.assertEqual(len(state['added']), 1)
        item, = state['pending']
        self.assertEqual(item['question'], '本次要求仅限已修读课程的学生，你符合吗？')
        self.assertEqual(item['draft']['deadline'], task['deadline'])
        self.assertTrue(item['matches'])
        tasks = academic._handle_list({}, self.path)['tasks']
        self.assertEqual(len(tasks), 1)
        self.assertEqual(tasks[0]['deadline'], task['deadline'])

    def test_existing_task_high_risk_evidence_is_verifiable(self):
        rows = [dict(self.rows[0], id='x'),
                dict(self.rows[0], id='y', text='12月29日提交项目报告，地点改为A楼')]
        inbox.apply(self.b, rows[:1], [dict(self.event, ids=[0])])
        alert = dict(self.event, ids=[1], facts={'risk': 'serious'})
        inbox.apply(self.b, rows, [alert])
        state = self.b.status()
        self.assertEqual(len(state['added']), 1)
        item, = state['pending']
        self.assertIn('核对已有任务',item['question'])
        self.assertFalse(item['quick'])
        self.assertEqual(item['message']['text'], '12月29日提交项目报告，地点改为A楼')
        self.assertTrue(item['matches'])
        self.assertEqual(len(academic._handle_list({}, self.path)['tasks']), 1)

    def test_missing_evidence_and_invalid_ids(self):
        inbox.apply(self.b,self.rows,[dict(self.event,deadline='2099-12-30')])
        self.assertFalse(self.b.status()['added'])
        with patch('academic._post_json'), patch('academic._parse_model_content',
                                                   return_value={'events':[{'ids':[9]}]}):
            with self.assertRaises(academic._ApiError):
                inbox.extract(self.rows,batch.LOCAL,'','')

    def test_group_run(self):
        self.b.server.qq_service = SimpleNamespace(bootstrap=lambda:dict(packages=[dict(
            package=dict(messages=self.rows,groupAlias='g',accountAlias='a'))]))
        with patch.object(self.b,'config',return_value=dict(batch.LOCAL,baseUrl='https://api.deepseek.com')), \
                patch('inbox.extract',return_value=[self.event]) as extract:
            for _ in range(2):
                self.b.lock.acquire()
                self.b.run([])
            self.assertEqual(extract.call_count,1)
            self.assertEqual(len(self.b.status()['added']),1)

    def test_historical_labs_only_in_calendar(self):
        import planner
        lab = dict(self.event,kind='lab',title='上机',deadline='2020-12-29 14:00',
                   slot=dict(date='2020-12-29',start=5,end=6,replaces=''))
        events = [lab,dict(lab,title='待核实',slot=None),dict(self.event,title='旧作业',deadline='2020-12-29')]
        for _ in range(2):
            inbox.apply(self.b,self.rows,events,audited=True)
        tasks = academic._handle_list({},self.path)['tasks']
        self.assertEqual(len(tasks),2)
        self.assertEqual(sum('slot' in t for t in tasks),1)
        self.assertFalse(self.b.status()['pending'])
        plan = planner.handle('plan',{},self.b.server)
        self.assertEqual(plan['scheduled'],[])
        self.assertEqual(plan['tasks'],[])
