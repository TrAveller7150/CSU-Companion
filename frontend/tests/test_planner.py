import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch

import academic
import planner
import timetable


class PlanTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / 'test.db'
        self.server = SimpleNamespace(academic_db_path=self.path)
        for i in range(2):
            saved = academic.handle('save', dict(message=dict(id=str(i), text='考试', sentAt=1797910500),
                draft=dict(kind='exam', course='测试', title='测试'+str(i), deadline='2026-12-31')), self.path)
            self.assertIn('task', saved)

    def call(self, action='plan', **body):
        return planner.handle(action, body, self.server)

    def test_preferences(self):
        items = [dict(name=k, weight=w) for k,w in zip('甲乙丙', [60,10,30])]
        for invalid in (items[:2], items + items, [dict(name='甲',weight=90), items[0] | dict(weight=10)]):
            self.assertIn('code', self.call('save-weights', course='测试', items=invalid))
        self.assertTrue(self.call('save-weights', course='测试', items=items)['ok'])
        for i,t in enumerate(self.call()['tasks']):
            payload = dict(t, category=items[i]['name'], mandatory=bool(i), minutes=60, note='开卷')
            self.assertTrue(self.call('save-plan-task', **payload)['ok'])
            self.assertEqual(self.call('save-plan-task', **payload)['error'], 'version_conflict')
        for strategy, first in [('research','甲'), ('graduate','乙')]:
            self.call('save-strategy', strategy=strategy)
            plan = self.call()
            self.assertEqual(plan['tasks'][0]['category'], first)
            self.assertEqual(plan['tasks'][0]['note'], '开卷')
        t = plan['tasks'][0]
        with patch.object(planner, 'model', return_value=dict(minutes=20,reason='开卷')) as ask:
            self.assertEqual(self.call('suggest-task', **t)['minutes'], 20)
            self.assertEqual(ask.call_args.args[-1]['note'], '开卷')
        self.assertEqual(self.call()['tasks'][0]['minutes'], 60)
        self.call('save-plan-task', **dict(t, deadline='2027-01-11', location='楼A'))
        self.assertEqual(academic.handle('list', {}, self.path)['tasks'][1]['deadline'], '2027-01-11')

    def test_lesson(self):
        data = timetable._timetable(self.path, dict(firstMonday='2026-09-07', courses=[
            dict(course='测试', dayOfWeek=1, weeks=[1,2], periodStart=1, periodEnd=2, location='A')]))
        body = dict(idx=0,week=1,stamp=data['importedAt'],date='2026-09-09',start=5,end=6,location='B',cancel=False)
        for bad in [dict(start=8),dict(week=3),dict(date='2026-09-31'),dict(stamp='old')]:
            self.assertIn('code', self.call('save-lesson', **(body | bad)))
        self.assertTrue(self.call('save-lesson', **body)['ok'])
        original, moved = self.call()['table']['courses']
        self.assertEqual(original['weeks'],[2])
        self.assertEqual((moved['weeks'], moved['dayOfWeek'], moved['periodStart']), ([1],3,5))
        self.call('save-lesson', **dict(body,cancel=True))
        self.assertEqual(timetable._timetable(self.path)['courses'], [original])
        self.call('save-lesson', **body, undo=True)
        self.assertEqual(timetable._timetable(self.path),data)

    def test_exam_move(self):
        slot = dict(date='2026-12-23',start=1,end=2,replaces='')
        saved = academic.handle('save', dict(message=dict(id='e',text='期末',sentAt=1797910500),
            draft=dict(kind='exam',course='测试',title='期末',deadline='2026-12-23 08:00'),slot=slot), self.path)
        self.assertIn('task', saved)
        t = self.call()['scheduled'][0]
        moved = dict(slot,date='2026-12-25',start=5,end=6)
        self.assertTrue(self.call('save-plan-task', **dict(t,slot=moved))['ok'])
        plan = self.call()
        self.assertEqual(plan['scheduled'][0]['deadline'], '2026-12-25 14:00')
        self.assertEqual(next(t['deadline'] for t in plan['tasks'] if t.get('slot') == moved), '2026-12-25 14:00')

    def test_fallback_is_graduation_only(self):
        task=self.call()['tasks'][0]
        self.assertTrue(self.call('save-plan-task',**dict(task,fallback=True))['ok'])
        self.call('save-strategy',strategy='graduate')
        first,last=self.call()['tasks']
        self.assertTrue(last['fallback'])
        self.assertLess(last['score'],first['score'])
        self.call('save-strategy',strategy='research')
        a,b=self.call()['tasks']
        self.assertEqual(a['score'],b['score'])
        self.assertIn('code',self.call('save-plan-task',**dict(last,mandatory=True)))

    def test_login_prompt(self):
        import launcher
        from unittest.mock import Mock
        service=Mock(onebot_port=13001)
        with patch('qq_sync.OneBotClient') as client, patch('os.startfile') as start:
            self.assertTrue(launcher.qq_login(service,True)['online'])
            start.assert_not_called()
            client.return_value.get_login_info.side_effect=OSError()
            self.assertFalse(launcher.qq_login(service,False)['online'])
            start.assert_not_called()
            with patch('pathlib.Path.is_file',return_value=True):
                self.assertTrue(launcher.qq_login(service,True)['started'])
                start.assert_called_once()
