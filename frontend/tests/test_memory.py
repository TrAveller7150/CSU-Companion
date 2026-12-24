import json
import tempfile
import unittest
from contextlib import closing
from datetime import datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import academic
import batch
import inbox
import questions
import timetable
from test_timetable import FakeWorkbook, make_rows


class MemoryTest(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.path = Path(root.name)/'academic.db'
        self.b = batch.Batch(SimpleNamespace(academic_db_path=self.path))
        self.today = datetime.now(academic.BEIJING).date()
        self.start = (self.today-timedelta(days=self.today.weekday()+14)).isoformat()
        self.table = dict(firstMonday=self.start, courses=[dict(course='软件测试')],
                          profile=dict(major='软件工程', year=2024, number=5))
        timetable._timetable(self.path,self.table)
        self.sent = int(datetime.combine(self.today,datetime.min.time(),academic.BEIJING).timestamp())+18*3600

    def apply(self,text,kind='homework',condition='',mid='1',**extra):
        m = dict(id=mid,accountAlias='a',groupAlias='g',sentAt=self.sent,text=text)
        e = dict(ids=[0],course='软件测试',kind=kind,title='实验课' if kind=='lab' else '项目计划书',
                 high=True,facts=dict(condition=condition))
        inbox.apply(self.b,[m],[dict(e,**extra)])
        questions.organize(self.b)
        return self.b.status()

    def test_xls(self):
        rows=make_rows()
        rows[1].append('班级：软件工程2405 学号：12345678')
        with patch.object(timetable,'_open_workbook',return_value=FakeWorkbook(rows)):
            table=timetable.parse_timetable_xls(b'xls')
        self.assertEqual(table['profile'],self.table['profile'])
        self.assertNotIn('12345678',json.dumps(table))

    def test_all_and_later_deadline(self):
        state=self.apply('24级软工同学全部参加，请提交项目计划书，截止时间另行通知。',condition='24级软工全体同学参加')
        self.assertFalse(state['pending'])
        task,=state['added']
        self.assertEqual(task['deadline'],'')
        day=self.today+timedelta(days=2)
        state=self.apply(f'项目计划书请于{day.month}月{day.day}日前提交',mid='2',deadline=day.isoformat())
        self.assertFalse(state['pending'])
        tasks=academic._handle_list({},self.path)['tasks']
        self.assertEqual([t['deadline'] for t in tasks],[day.isoformat()])

    def test_roles_and_other_year(self):
        for i,limit in enumerate(['24级软工全体组长','23级软工全体同学','体测不及格']):
            state=self.apply(limit+'请提交材料',condition=limit,mid=str(i))
            self.assertFalse(state['added'])
        self.assertTrue(state['pending'])

    def test_evening(self):
        state=self.apply('大家注意晚上的软件测试实验课','lab',high=False)
        self.assertFalse(state['pending'])
        task,=academic._handle_list({},self.path)['tasks']
        self.assertEqual(task['slot'],dict(date=self.today.isoformat(),start=9,end=10,replaces=''))
        self.assertIn('推断',task['requirements'])
        self.b.handle('undo-auto',task)
        questions.organize(self.b)
        self.assertFalse(self.b.status()['added'])

    def test_conflict(self):
        self.table['courses'].append(dict(course='其他课',weeks=[3],dayOfWeek=self.today.isoweekday()%7,periodStart=9,periodEnd=10))
        timetable._timetable(self.path,self.table)
        state=self.apply('今晚软件测试实验课','lab')
        self.assertFalse(state['added'])
        self.assertIn('冲突',state['pending'][0]['question'])

    def test_prompt_scope(self):
        self.b.server.qq_service=SimpleNamespace(bootstrap=lambda:dict(packages=[dict(record=dict(groupName='软件测试课程群123456789'),package=dict(accountAlias='a',groupAlias='g',messages=[dict(id='x',sentAt=self.sent,text='24级软工今晚实验课')]))]))
        with closing(self.b.connect()) as db, db:
            db.execute('INSERT INTO study_answers VALUES(?,?,?,?)',(self.start,'无关课程','team',''))
        with patch.object(self.b,'config',return_value=dict(batch.LOCAL,baseUrl='https://api.deepseek.com',apiKey='mock')), patch('academic._post_json') as post, patch('academic._parse_model_content',return_value={'events':[]}):
            self.b.lock.acquire();self.b.run([])
            body=post.call_args.args[1]['messages'][1]['content']
        self.assertIn('软件工程',body)
        self.assertNotIn('123456789',body)
        self.assertNotIn('无关课程',body)
        self.assertEqual(batch.Batch(self.b.server).status()['study']['groups'][0]['course'],'软件测试')

    def test_missed_historical_lab(self):
        old = self.today-timedelta(days=7)
        m = dict(id='old',accountAlias='a',groupAlias='g',sentAt=self.sent-7*86400,text='大家注意晚上的软件测试实验课')
        with patch('academic._post_json'),patch('academic._parse_model_content',return_value={'events':[]}):
            events=inbox.extract([m],batch.LOCAL,'',self.start,{'courses':['软件测试']})
        inbox.apply(self.b,[m],events)
        questions.organize(self.b)
        task,=academic._handle_list({},self.path)['tasks']
        self.assertEqual(task['slot']['date'],old.isoformat())

    def test_historical_date_without_slot(self):
        self.sent -= 86400
        day = (self.today-timedelta(days=1)).isoformat()
        state=self.apply('今晚软件测试实验课','lab',deadline=day)
        self.assertEqual(state['added'][0]['deadline'],day)

    def test_role_is_not_mine_by_default(self):
        state=self.apply('24级软工全体同学参加，项目计划书仅由组长提交',condition='24级软工全体同学参加')
        self.assertFalse(state['added'])
        self.assertNotIn('符合吗',state['pending'][0]['question'])

    def test_high_without_date(self):
        state=self.apply('请完成项目计划书，时间待定')
        self.assertFalse(state['pending'])
        self.assertEqual(state['added'][0]['deadline'],'')

    def test_automatic_respects_user_edit(self):
        state=self.apply('请完成项目计划书，时间待定')
        t=state['added'][0]
        academic.handle('complete',dict(taskId=t['id'],done=True),self.path)
        day=self.today+timedelta(days=2)
        state=self.apply(f'项目计划书请于{day.month}月{day.day}日前提交',mid='2',deadline=day.isoformat())
        self.assertEqual(academic._handle_list({},self.path)['tasks'][0]['deadline'],'')
