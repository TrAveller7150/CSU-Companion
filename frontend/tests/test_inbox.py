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
