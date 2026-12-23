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
