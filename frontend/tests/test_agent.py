import unittest
import tempfile
from pathlib import Path
import launcher
import batch
import timetable
import agent


class AgentTest(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.academic_db_path=Path(temp.name)/'academic.sqlite3'
        self.batch=batch.Batch(self)
        timetable._timetable(self.academic_db_path,dict(firstMonday='2026-09-07',semester='秋',
            courses=[dict(course='数学',teacher='老师',weeks=[16,17],periodStart=1,periodEnd=2,dayOfWeek=1,location='101')]))
        self.db=self.batch.connect()
        self.addCleanup(self.db.close)
        self.a=agent.Session(self.db,'下周一早八数学实验','2026-12-25')
        self.lab=dict(course='数学',kind='lab',title='实验',date='2026-12-28',time='08:00')

    def test_lifecycle(self):
        result=self.a.apply('create_event',self.lab)
        found=self.a.query('get_schedule',dict(date='2026-12-28'))
        self.assertEqual(len(found),1)
        self.assertEqual(found[0]['start'],1)
        target=found[0]['id']
        moved=self.a.apply('update_event',dict(id=target,date='2027-01-04'))
        self.assertEqual(self.a.query('get_schedule',dict(date='2027-01-04'))[0]['end'],2)
        with self.assertRaises(ValueError):
            agent.undo(self.db,result['undo'])
        agent.undo(self.db,moved['undo'])
        self.a.query('get_schedule',dict(date='2026-12-28'))
        cancelled=self.a.apply('cancel_event',dict(id=target))
        self.assertFalse(self.a.query('get_schedule',dict(date='2026-12-28',kind='lab')))
        agent.undo(self.db,cancelled['undo'])
        self.assertEqual(self.a.query('get_schedule',dict(date='2026-12-28'))[0]['kind'],'lab')

    def test_conflict_and_unknown(self):
        with self.assertRaises(ValueError):
            self.a.apply('cancel_event',dict(id='T1'))
        self.a.apply('create_event',self.lab)
        for draft in [self.lab,dict(self.lab,kind='exam'),dict(self.lab,time='08:30'),dict(self.lab,date='invalid')]:
            with self.assertRaises(ValueError):
                self.a.apply('create_event',draft)
        self.assertEqual(self.db.execute('SELECT count(*) FROM tasks').fetchone()[0],1)

    def test_deadline_and_undo(self):
        added=self.a.apply('create_event',dict(kind='homework',course='数学',title='个人报告',
                                               date='2026-12-30',time='16:30'))
        row=self.a.query('get_tasks',{})[0]
        moved=self.a.apply('update_event',dict(id=row['id'],shiftDays=2))
        self.assertEqual(self.a.query('get_tasks',{})[0]['deadline'],'2027-01-01 16:30')
        agent.undo(self.db,moved['undo'])
        self.assertEqual(self.a.query('get_tasks',{})[0]['deadline'],'2026-12-30 16:30')

    def test_evidence_rejects_wrong_class(self):
        source=dict(verifiedSlot=dict(date='2026-12-28',course='数学',start=1,end=2,location='403'))
        with self.assertRaises(ValueError):
            agent.check_notice(source,dict(self.lab,location='508'))
        agent.check_notice(source,dict(self.lab,location='403'))

    def test_semester_memory(self):
        import agent_context as ctx
        session=self.a
        ctx.save(session,'数学','实验由组长提交')
        self.assertEqual(ctx.relevant(self.db,'2026-09-07',['数学']),{'数学':'实验由组长提交'})
        self.assertEqual(ctx.relevant(self.db,'2026-09-07',['软件测试']),{})
        self.assertEqual(ctx.relevant(self.db,'2027-02-22',['数学']),{})
        with self.assertRaises(ValueError):
            ctx.save(session,'数学','账号 123456789')
        ctx.save(session,'数学','')
        self.assertFalse(ctx.relevant(self.db,'2026-09-07',['数学']))

    def test_search_scope(self):
        import agent_context as ctx
        m=dict(groupAlias='g',accountAlias='a',sentAt='1797800000',text='实验地点 404 123456789',id='m')
        others=[dict(m,**diff) for diff in [dict(groupAlias='b'),dict(accountAlias='b'),dict(sentAt='1797900000'),
                dict(sentAt='1797800001'),dict(sentAt='1600000000')]]
        found=ctx.search([m,*others],('a','g'),1797800001,'2026-09-07','实验')
        self.assertEqual(len(found),1)
        self.assertNotIn('123456789',str(found))
        self.assertIn('404',str(found))

    def test_background_tool_boundary(self):
        from unittest.mock import patch
        import academic, agent_context
        call=dict(id='1',function=dict(name='search_messages',arguments='{"keyword":"实验"}'))
        first=dict(choices=[dict(message=dict(tool_calls=[call]))])
        last=dict(choices=[dict(message=dict(content='{"events":[]}'))])
        def run(paused):
            payload=dict(messages=[{}])
            return agent_context.extract('',payload,'',lambda word:[[word]],lambda:paused)
        with patch.object(academic,'_post_json',side_effect=[first,last]) as post:
            self.assertEqual(run(False),dict(events=[]))
            self.assertEqual(post.call_count,2)
            self.assertNotIn('tools',post.call_args.args[1])
        with patch.object(academic,'_post_json',return_value=first) as post:
            with self.assertRaises(academic._ApiError):
                run(True)
            call['function']['name']='save_memory'
            with self.assertRaises(academic._ApiError):
                run(False)
            self.assertEqual(post.call_count,2)

    def test_original(self):
        q=dict(date='2026-12-28')
        target=self.a.query('get_schedule',q)[0]['id']
        r=self.a.apply('cancel_event',dict(id=target))
        self.assertFalse(self.a.query('get_schedule',q))
        agent.undo(self.db,r['undo'])
        self.assertEqual(len(self.a.query('get_schedule',q)),1)
