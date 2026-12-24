import tempfile
import unittest
from contextlib import closing
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import academic
import batch
import schedule
import timetable


class AdjustmentsTest(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path=Path(tmp.name)/'test.db'
        timetable._timetable(self.path,dict(firstMonday='2026-09-07',courses=[
            dict(course='图形学',weeks=[15,16,17],dayOfWeek=2,periodStart=1,periodEnd=2),
            dict(course='物理',weeks=[15,16,17],dayOfWeek=3,periodStart=9,periodEnd=10)]))
        self.packages=[]
        self.b=batch.Batch(SimpleNamespace(academic_db_path=self.path,qq_service=SimpleNamespace(
            bootstrap=lambda:dict(packages=self.packages))))
        self.text='接下来两周的两次1-2节课，现将两次上机合并，安排在12月24日下午56节+78节。\n12月24日 5-6节 A楼\n12月24日 7-8节 B楼'
        self.add('图形学课群',[(18,self.text),(19,'上机地点调整：\n12月24日 5-8节（2:00-5：00）信息楼四楼 407； 408')])
        self.add('班群',[(18,'【转发】'+self.text),(22,'这周三物理不用上课，上周一起上了实验。下次研讨在17或18周')])

    def add(self,name,rows):
        messages=[dict(id=str(day),text=text,sentAt=int(datetime(2026,12,day,16,tzinfo=academic.BEIJING).timestamp())) for day,text in rows]
        self.packages.append(dict(record=dict(groupName=name),package=dict(accountAlias='a',groupAlias=name,messages=messages)))

    def replay(self):
        with patch('academic._post_json') as post:
            self.b.lock.acquire();self.b.run([])
            post.assert_not_called()
        self.assertNotIn('problem',self.b.progress)
        return academic._handle_list({},self.path)['tasks']

    def test_reconcile(self):
        task,=self.replay()
        self.assertEqual(task['course'],'图形学')
        self.assertEqual(task['slot'],dict(date='2026-12-24',start=5,end=8,replaces=''))
        self.assertIn('407',task['location'])
        table=timetable._timetable(self.path)
        self.assertEqual([c['weeks'] for c in table['courses']],[[15],[15,17]])
        self.assertEqual(sorted(c['date'] for c in table['changes']),['2026-12-22','2026-12-23','2026-12-29'])
        self.assertTrue(all(c['sources'][0]['text'] for c in table['changes']))
        timetable.save_lesson(self.path,dict(idx=1,week=16,undo=True,stamp=table['importedAt']))
        schedule.update('unschedule',dict(taskId=task['id']),self.path)
        self.assertNotIn('slot',self.replay()[0])
        self.assertFalse(timetable._timetable(self.path).get('changes'))

    def test_existing_automatic(self):
        with closing(self.b.connect()): pass
        m=dict(self.packages[1]['package']['messages'][0],accountAlias='a',groupAlias='班群')
        academic._handle_save(dict(message=m,draft=dict(course='物理',kind='lab',title='上机',deadline='2026-12-24'),
            slot=dict(date='2026-12-24',start=5,end=6,replaces='')),self.path,automatic=True)
        task,=self.replay()
        self.assertEqual((task['course'],task['slot']['end']),('图形学',8))
        self.assertEqual(len(self.replay()),1)

    def test_multiple_ranges(self):
        self.assertEqual(schedule.suggest(self.text,'2026-12-24',self.path),dict(date='2026-12-24',start=5,end=8,replaces=''))
        self.assertIsNone(schedule.suggest('12月24日5-6节或7-8节任选','2026-12-24',self.path))
