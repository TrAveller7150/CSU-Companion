import json
import sqlite3
from contextlib import closing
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
                draft=dict(kind='exam', course='测试', title='测试'+str(i), deadline='2099-12-31')), self.path)
            self.assertIn('task', saved)

    def call(self, action='plan', **body):
        return planner.handle(action, body, self.server)

    def task(self, task_id):
        return next(t for t in self.call()['tasks'] if t['id'] == task_id)

    def test_credits_use_only_current_unambiguous_selection(self):
        table = dict(semester="2026-2027-1", firstMonday="2026-09-07", courses=[], remarks=[])
        timetable._timetable(self.path, table)
        degree = dict(semester=table["semester"], courses=[
            dict(name="测试", credits=2.5), dict(name="实习", credits=1.5)])
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("CREATE TABLE school_meta(key TEXT PRIMARY KEY, value TEXT)")
            db.execute("INSERT INTO school_meta VALUES('degree',?)", (json.dumps(degree),))
        plan = self.call()
        self.assertEqual(plan["tasks"][0]["credits"], 2.5)
        self.assertEqual(plan["courseCredits"]["实习"], 1.5)
        self.assertIn("实习", plan["courses"])
        with closing(sqlite3.connect(self.path)) as db, db:
            degree["courses"].append(dict(name="测试",credits=3))
            db.execute("UPDATE school_meta SET value=?", (json.dumps(degree),))
        self.assertNotIn("测试", self.call()["courseCredits"])
        timetable._timetable(self.path, dict(table, semester="2026-2027-2"))
        self.assertEqual(self.call()["courseCredits"], {})

    def test_preferences(self):
        items = [dict(name=k, weight=w, count=1, equal=True) for k, w in zip('甲乙丙', [60, 10, 30])]
        for invalid in (items[:2], items + items, [dict(name='甲', weight=90), items[0] | dict(weight=10)]):
            self.assertIn('code', self.call('save-weights', course='测试', items=invalid))
        self.assertTrue(self.call('save-weights', course='测试', items=items)['ok'])
        for i, t in enumerate(self.call()['tasks']):
            payload = dict(t, category=items[i]['name'], mandatory=bool(i), minutes=60,
                           workload='一般', note='开卷')
            self.assertIn('code', self.call('save-plan-task', **dict(payload, workload='不存在')))
            self.assertTrue(self.call('save-plan-task', **payload)['ok'])
            self.assertEqual(self.call('save-plan-task', **payload)['error'], 'version_conflict')
        for strategy, lead in [('research', 3), ('graduate', 4)]:
            self.call('save-strategy', strategy=strategy)
            plan = self.call()
            self.assertEqual(plan['tasks'][0]['category'], '乙')
            self.assertEqual(plan['tasks'][0]['leadDays'], lead)
            self.assertEqual(plan['tasks'][0]['assessmentLabel'], '占总评 10%')
            self.assertEqual(plan['tasks'][0]['note'], '开卷')
            self.assertEqual(plan['tasks'][0]['workload'], '一般')
        t = plan['tasks'][0]
        with patch.object(planner, 'model', return_value=dict(workload='极小', reason='开卷')) as ask:
            suggestion = self.call('suggest-task', **t)
            self.assertEqual(suggestion['workload'], '极小')
            self.assertNotIn('minutes', suggestion)
            self.assertEqual(ask.call_args.args[-1]['note'], '开卷')
        saved = self.task(t['id'])
        self.assertEqual(saved['minutes'], 60)
        self.assertEqual(saved['workload'], t['workload'])
        legacy = {k: v for k, v in saved.items() if k != 'workload'}
        legacy['minutes'] = 45
        self.assertTrue(self.call('save-plan-task', **legacy)['ok'])
        updated = self.task(saved['id'])
        self.assertEqual(updated['workload'], saved['workload'])
        self.assertEqual(updated['minutes'], 45)
        self.assertTrue(self.call('save-plan-task', **dict(updated, deadline='2027-01-11', location='楼A'))['ok'])
        listed = academic.handle('list', {}, self.path)['tasks']
        self.assertEqual(next(x for x in listed if x['id'] == updated['id'])['deadline'], '2027-01-11')

    def test_workload_validation_and_preservation(self):
        t = self.call()['tasks'][0]
        for bad in ('未知', '极大 ', None, 2, True):
            self.assertIn('code', self.call('save-plan-task', **dict(t, workload=bad)))
        self.assertTrue(self.call('save-plan-task', **dict(t, workload='极大', minutes=None))['ok'])
        saved = self.task(t['id'])
        self.assertEqual(saved['workload'], '极大')
        self.assertTrue(self.call('save-plan-task', **dict(saved, workload=''))['ok'])
        cleared = self.task(t['id'])
        self.assertIn(cleared.get('workload'), ('',) + planner.WORKLOADS)
        with closing(sqlite3.connect(self.path)) as db, db:
            row = db.execute('SELECT level FROM task_workload WHERE task_id=?', (t['id'],)).fetchone()
        self.assertEqual(row[0], '')

    def test_assessment_items_old_and_equal_count(self):
        old = [dict(name='甲', weight=50), dict(name='乙', weight=50)]
        self.assertTrue(self.call('save-weights', course='测试', items=old)['ok'])
        self.assertEqual(self.call()['weights']['测试'], old)
        mixed = [dict(name='作业', weight=40, count=5, equal=True),
                 dict(name='期末', weight=60, count=1, equal=True)]
        self.assertTrue(self.call('save-weights', course='测试', items=mixed)['ok'])
        self.assertEqual(self.call()['weights']['测试'], mixed)
        for item in (
            dict(name='作业', weight=100, count=0, equal=True),
            dict(name='作业', weight=100, count=-1, equal=True),
            dict(name='作业', weight=100, count=1.5, equal=True),
            dict(name='作业', weight=100, count='2', equal=True),
            dict(name='作业', weight=100, count=True, equal=True),
            dict(name='作业', weight=100, count=2),
            dict(name='作业', weight=100, equal=True),
            dict(name='作业', weight=100, count=2, equal=False),
        ):
            self.assertIn('code', self.call('save-weights', course='测试', items=[item]))
        single = [dict(name='论文', weight=100, count=1, equal=True)]
        self.assertTrue(self.call('save-weights', course='测试', items=single)['ok'])
        self.assertEqual(self.call()['weights']['测试'], single)
        self.assertTrue(self.call('save-weights', course='测试', items=old)['ok'])

    def test_legacy_minutes_and_missing_workload_table(self):
        task_id = academic.handle('list', {}, self.path)['tasks'][0]['id']
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute('CREATE TABLE preferences(task INTEGER PRIMARY KEY, category TEXT, '
                       'mandatory INTEGER, minutes INTEGER, note TEXT)')
            db.execute('INSERT INTO preferences VALUES(?,?,?,?,?)', (task_id, '', 0, 60, '旧备注'))
        plan = self.call()
        task = next(t for t in plan['tasks'] if t['id'] == task_id)
        self.assertEqual((task['minutes'], task['note']), (60, '旧备注'))
        self.assertIn(task.get('workload'), ('',) + planner.WORKLOADS)
        with closing(sqlite3.connect(self.path)) as db, db:
            columns = [row[1] for row in db.execute('PRAGMA table_info(task_workload)')]
        self.assertEqual(columns, ['task_id', 'level'])
        legacy = {k: v for k, v in task.items() if k not in ('workload', 'minutes')}
        self.assertTrue(self.call('save-plan-task', **legacy)['ok'])
        self.assertEqual(self.task(task_id)['minutes'], 60)

    def test_suggest_weights_prompt_and_invalid_result(self):
        with patch.object(planner, 'model', return_value=dict(items=[dict(name='甲', weight=100)])) as ask:
            self.assertTrue(self.call('suggest-weights', text='考核说明')['items'])
            self.assertIn('严格无依据不填', ask.call_args.args[1])
        with patch.object(planner, 'model', return_value=dict(items=[dict(name='甲', weight=100, count=2, equal=False)])):
            self.assertIn('code', self.call('suggest-weights', text='考核说明'))
        with patch.object(planner, 'model', return_value=dict(workload='未知', reason='x')):
            t = self.call()['tasks'][0]
            self.assertIn('code', self.call('suggest-task', **t))

    def test_lesson(self):
        data = timetable._timetable(self.path, dict(firstMonday='2026-09-07', courses=[
            dict(course='测试', dayOfWeek=1, weeks=[1, 2], periodStart=1, periodEnd=2, location='A')]))
        body = dict(idx=0, week=1, stamp=data['importedAt'], date='2026-09-09', start=5, end=6, location='B', cancel=False)
        for bad in [dict(start=8), dict(week=3), dict(date='2026-09-31'), dict(stamp='old')]:
            self.assertIn('code', self.call('save-lesson', **(body | bad)))
        self.assertTrue(self.call('save-lesson', **body)['ok'])
        original, moved = self.call()['table']['courses']
        self.assertEqual(original['weeks'], [2])
        self.assertEqual((moved['weeks'], moved['dayOfWeek'], moved['periodStart']), ([1], 3, 5))
        self.call('save-lesson', **dict(body, cancel=True))
        self.assertEqual(timetable._timetable(self.path)['courses'], [original])
        self.call('save-lesson', **body, undo=True)
        self.assertEqual(timetable._timetable(self.path), data)

    def test_exam_move(self):
        slot = dict(date='2026-12-23', start=1, end=2, replaces='')
        saved = academic.handle('save', dict(message=dict(id='e', text='期末', sentAt=1797910500),
            draft=dict(kind='exam', course='测试', title='期末', deadline='2026-12-23 08:00'), slot=slot), self.path)
        self.assertIn('task', saved)
        t = self.call()['scheduled'][0]
        moved = dict(slot, date='2026-12-25', start=5, end=6)
        self.assertTrue(self.call('save-plan-task', **dict(t, slot=moved))['ok'])
        plan = self.call()
        self.assertEqual(plan['scheduled'][0]['deadline'], '2026-12-25 14:00')
        self.assertEqual(next(t['deadline'] for t in plan['tasks'] if t.get('slot') == moved), '2026-12-25 14:00')

    def test_fallback_is_graduation_only(self):
        task = self.call()['tasks'][0]
        self.assertTrue(self.call('save-plan-task', **dict(task, fallback=True))['ok'])
        self.call('save-strategy', strategy='graduate')
        first, last = self.call()['tasks']
        self.assertTrue(last['fallback'])
        self.assertFalse(last['recommend'])
        self.assertTrue(first['recommend'])
        self.call('save-strategy', strategy='research')
        a, b = self.call()['tasks']
        self.assertTrue(a['recommend'] and b['recommend'])
        self.assertEqual(a['prepareOn'], b['prepareOn'])
        self.assertIn('code', self.call('save-plan-task', **dict(last, mandatory=True)))

    def test_login_prompt(self):
        import launcher
        from unittest.mock import Mock
        service = Mock(onebot_port=13001)
        with patch('qq_sync.OneBotClient') as client, patch('os.startfile') as start:
            self.assertTrue(launcher.qq_login(service, True)['online'])
            start.assert_not_called()
            client.return_value.get_login_info.side_effect = OSError()
            self.assertFalse(launcher.qq_login(service, False)['online'])
            start.assert_not_called()
            with patch('pathlib.Path.is_file', return_value=True):
                self.assertTrue(launcher.qq_login(service, True)['started'])
                start.assert_called_once()
