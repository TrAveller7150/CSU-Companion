import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from datetime import datetime, timedelta

import academic
import batch
import inbox
import timetable


class StudyTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name)/'db'
        self.b = batch.Batch(SimpleNamespace(academic_db_path=self.path))
        today = datetime.now(academic.BEIJING).date()
        self.day = today.isoformat()
        self.term = (today-timedelta(days=today.weekday()+14)).isoformat()
        timetable._timetable(self.path,dict(firstMonday=self.term,courses=[]))
        for n, course in enumerate(['甲','甲','乙']):
            self.msg = dict(id=str(n), text='实验', sentAt=1700000000, groupAlias='g', accountAlias='a')
            academic._handle_save(dict(message=self.msg,draft=dict(kind='lab',title=str(n),course=course,deadline=self.day)),self.path)

    def answer(self, answer, **extra):
        return self.b.handle('study', dict(course='甲', answer=answer, **extra))

    def questions(self):
        return batch.Batch(self.b.server).status()['study']['questions']

    def test_course_once_and_undo(self):
        self.assertCountEqual(self.questions(), ['甲','乙'])
        for choice in ['team','no','later']:
            self.assertTrue(self.answer(choice)['ok'])
            self.assertEqual(self.questions(),['乙'])
            self.answer('forget')
            self.assertIn('甲', self.questions())
        self.assertIn('error',self.answer('needed',deadline='oops'))
        self.assertTrue(self.answer('needed')['ok'])
        self.answer('needed')
        self.answer('forget')
        self.assertEqual(self.questions(),['乙'])
        self.assertEqual(len(academic._handle_list({},self.path)['tasks']),4)

    def test_alias_and_term(self):
        self.assertTrue(self.answer('alias',alias='甲课')['ok'])
        inbox.apply(self.b,[self.msg],[dict(ids=[0],kind='homework',course='甲课',title='实验报告',deadline=self.day)],audited=True)
        self.assertEqual(self.questions(),['乙'])
        self.answer('remove',alias='甲课')
        self.assertFalse(self.b.status()['study']['aliases'])
        self.answer('alias',alias='甲课')
        timetable._timetable(self.path,dict(firstMonday='2099-01-05',courses=[]))
        self.assertFalse(self.b.status()['study']['aliases'])
        self.assertFalse(self.questions())

    def test_delegation_is_specific_to_day_group_and_title(self):
        event = dict(ids=[0],kind='homework',course='甲',title='答辩',deadline='2099-12-10',question='你负责吗？')
        inbox.apply(self.b,[self.msg],[event])
        item, = self.b.status()['pending']
        self.assertTrue(self.answer('delegate',key=item['key'])['ok'])
        inbox.apply(self.b,[dict(self.msg,id='next')],[event])
        self.assertFalse(self.b.status()['pending'])
        inbox.apply(self.b,[dict(self.msg,id='other',groupAlias='g2')],[event])
        inbox.apply(self.b,[dict(self.msg,id='later')],[dict(event,deadline='2099-12-20')])
        self.assertEqual(len(self.b.status()['pending']),2)

    def test_report_from_group(self):
        from unittest.mock import Mock
        self.b.server.qq_service=Mock()
        now = datetime.now(academic.BEIJING)
        sent = int(now.timestamp())
        messages = [dict(id='d',sentAt=sent,text='甲实验报告明晚21:00截止，请提交'),
                    dict(id='x',sentAt=sent,text='乙实验报告12月31日截止')]
        self.b.server.qq_service.bootstrap.return_value={'packages':[dict(record={'groupName':'班群'},package=dict(accountAlias='a',groupAlias='g',messages=messages))]}
        deadline=(now+timedelta(days=1)).date().isoformat()+' 21:00'
        self.assertIn(deadline,self.b.status()['study']['hints']['甲'])
        self.assertTrue(self.answer('needed')['ok'])
        self.assertEqual(academic._handle_list({},self.path)['tasks'][-1]['deadline'],deadline)

    def test_extension(self):
        import study
        sent=int(datetime(2026,12,16,tzinfo=academic.BEIJING).timestamp())
        self.assertEqual(study.report_date('实验3-4提交接口已发布，延迟到20号本周日晚上截止',sent),'2026-12-20')
        self.assertFalse(study.report_date('实验课12月21日，论文报告另行提交',sent))
        self.assertFalse(study.report_date('实验报告今天发布，提交时间待通知',sent))
        self.assertFalse(study.report_date('实验报告12月20日提交，12月21日截止',sent))
        self.assertEqual(study.report_date('实验报告截止时间是明晚21:00',sent),'2026-12-17 21:00')
