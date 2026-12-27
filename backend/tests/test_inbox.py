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

    def test_exam_answer_and_reference(self):
        exam = dict(self.event, title='体测补考',kind='exam',deadline='',facts={'condition':'体测不及格'})
        inbox.apply(self.b, self.rows, [exam,dict(self.event,kind='change',title='安排待通知',deadline='')])
        state = self.b.status()
        self.assertEqual(len(state['reference']),1)
        item, = state['pending']
        self.assertTrue(item['quick'])
        result = self.b.handle('answer', dict(key=item['key'],answer='我符合',action='reply'))
        self.assertIn('task',result)
        self.assertEqual(result['task']['deadline'],'')
        self.assertFalse(self.b.status()['pending'])

    def test_ask_only_for_missing_lab_period_and_keep_date(self):
        inbox.apply(self.b,self.rows,[dict(self.event,kind='lab',title='上机实验',high=False)])
        item,=self.b.status()['pending']
        self.assertIn('2099-12-29',item['question'])
        self.assertNotIn('哪天',item['question'])
        self.assertFalse(item['quick'])
        def reply(text):
            return self.b.handle('answer',dict(key=item['key'],action='reply',answer=text))
        for text in ['第5-6节或第7-8节','第15-16节','不确定','应该是第5-6节']:
            self.assertIn('error',reply(text))
        self.assertFalse(academic._handle_list({},self.path)['tasks'])
        self.assertIn('task',reply('第5-6节'))
        task,=academic._handle_list({},self.path)['tasks']
        self.assertEqual(task['slot']['date'],'2099-12-29')
        self.assertEqual(task['slot']['start'],5)

    def test_ask_for_date_then_period_across_reloads(self):
        inbox.apply(self.b,self.rows,[dict(self.event,kind='lab',title='上机',deadline='',high=False)])
        item,=self.b.status()['pending']
        result=self.b.handle('answer',dict(key=item['key'],action='reply',answer='2099年12月30日'))
        self.assertNotIn('task',result)
        again=batch.Batch(self.b.server)
        follow,=again.status()['pending']
        self.assertIn('2099-12-30',follow['question'])
        self.assertIn('task',again.handle('answer',dict(key=follow['key'],action='reply',answer='第3-4节')))

    def test_exam_known_date_accept_clock_only(self):
        inbox.apply(self.b,self.rows,[dict(self.event,kind='exam',title='期末考试',high=False)])
        item,=self.b.status()['pending']
        self.assertIn('几点',item['question'])
        result=self.b.handle('answer',dict(key=item['key'],action='reply',answer='下午2:30'))
        self.assertEqual(result['task']['deadline'],'2099-12-29 14:30')

    def test_answer_date_and_ignore(self):
        inbox.apply(self.b,self.rows,[dict(self.event,deadline=''),dict(self.event,title='问卷',deadline='')])
        first,second=self.b.status()['pending']
        result=self.b.handle('answer',dict(key=first['key'],action='reply',answer='2026年12月31日提交'))
        self.assertEqual(result['task']['deadline'],'2026-12-31')
        self.b.handle('answer',dict(key=second['key'],action='reply',answer='我已交了'))
        self.assertFalse(self.b.status()['pending'])
        self.assertEqual(len(academic._handle_list({},self.path)['tasks']),1)

    def test_relative_date_auto_add_and_not_unknown(self):
        from datetime import datetime
        rows=[dict(self.rows[0],text='明天交报告',sentAt=int(datetime(2099,12,28,10,tzinfo=academic.BEIJING).timestamp()))]
        inbox.apply(self.b,rows,[self.event,dict(self.event,title='冲突',deadline='2099-12-30')])
        self.assertEqual(len(self.b.status()['added']),1)
        self.assertEqual(len(self.b.status()['pending']),1)

    def test_old_lab_notice_may_still_be_upcoming(self):
        from datetime import datetime, timedelta
        yesterday = datetime.now(academic.BEIJING) - timedelta(days=1)
        for i,text in enumerate(['明天实验','2099年12月31日实验','第十九周实验','今天实验']):
            rows=[dict(self.rows[0],id=str(i),text=text,sentAt=int(yesterday.timestamp()))]
            inbox.apply(self.b,rows,[dict(self.event,title=text,kind='lab',deadline='')])
        state = self.b.status()
        self.assertEqual([r['draft']['title'] for r in state['reference']],['今天实验'])
        self.assertEqual(len(state['pending']),3)

    def test_ambiguous_answer_is_not_a_confirmation(self):
        inbox.apply(self.b,self.rows,[dict(self.event,deadline='')])
        item, = self.b.status()['pending']
        for text in ['明天或后天交','明天不用提交','12月25日还是12月26日']:
            self.assertEqual(self.b.handle('answer',dict(key=item['key'],action='reply',answer=text)).get('error'),'answer_unclear')
        self.assertIn('task',self.b.handle('answer',dict(key=item['key'],action='reply',answer='是我负责的')))

    def test_quick_deadline_change_preserves_task(self):
        inbox.apply(self.b,self.rows,[self.event])
        inbox.apply(self.b,[dict(self.rows[0],id='y',text='延期至12月30日')],
                    [dict(self.event,kind='change',deadline='2099-12-30')])
        item, = self.b.status()['pending']
        self.assertTrue(item['updateDeadline'])
        result=self.b.handle('answer',dict(key=item['key'],action='reply',answer='确认更新截止时间'))
        self.assertEqual(result['task']['deadline'],'2099-12-30')
        self.assertEqual(result['task']['kind'],'homework')

    def test_class_range_does_not_look_like_a_future_date(self):
        rows=[dict(self.rows[0],text='4-6班下周实验',sentAt=1700000000)]
        inbox.apply(self.b, rows, [dict(self.event,kind='lab',deadline='')])
        self.assertEqual(len(self.b.status()['reference']),1)

    def test_change_can_be_a_separate_reminder(self):
        inbox.apply(self.b,self.rows,[dict(self.event,course='',kind='change',deadline='')])
        item, = self.b.status()['pending']
        result=self.b.handle('answer',dict(key=item['key'],action='reply',answer='明天提醒我'))
        self.assertEqual(result['task']['kind'],'other')
        self.assertTrue(result['task']['deadline'])

    def test_later_exam_detail_suppresses_duplicate_postponement(self):
        import questions
        earlier=dict(self.event,title='体测复测延期',kind='change')
        later=dict(self.event,title='体测复测',kind='exam',deadline='2099-12-29 08:00',question='适用于你吗？')
        inbox.apply(self.b,self.rows,[earlier])
        inbox.apply(self.b,[dict(self.rows[0],id='y',groupAlias='other',sentAt=1797910501)],[later])
        questions.organize(self.b)
        state=self.b.status()
        item, = state['pending']
        self.assertEqual(state['reference'][0]['draft']['title'],'体测复测延期')
        self.b.handle('answer',dict(key=item['key'],action='accept',answer='确认加入'))
        self.assertFalse(self.b.status()['pending'])
