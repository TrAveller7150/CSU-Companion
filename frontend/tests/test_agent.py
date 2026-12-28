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

    def test_created_task_keeps_workload_and_only_sourced_risk(self):
        import json
        self.a.text='周五交数学报告，不交不能参加考试'
        for i,quote in enumerate(('不交不能参加考试','挂科重修')):
            payload=dict(kind='homework',course='数学',title='报告'+str(i),date='2026-12-25',
                         workload='较大',risk='serious',riskEvidence=quote,reason='整理多份材料')
            name,args=agent.parse_call(dict(id='x',function=dict(name='create_event',arguments=json.dumps(payload))),agent.TOOLS)
            self.a.apply(name,args)
            row=self.db.execute('SELECT content FROM task_facts ORDER BY task_id DESC LIMIT 1').fetchone()
            facts=json.loads(row[0])
            self.assertEqual(facts['workload'],'较大')
            self.assertEqual('riskEvidence' in facts, i==0)
            self.assertEqual('risk' in facts, i==0)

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

    def test_search_prefers_distinct_evidence_and_keeps_the_match(self):
        import agent_context as ctx
        def row(t,text):
            return dict(groupAlias='g',accountAlias='a',sentAt=1797800000+t,text=text)
        rows=[row(1,'原通知'*200+'高 等 数 学改在303，邮箱 demo@site.org'),
              row(2,'高等数学改为周三'),row(3,'高等数学改为周三'),row(4,'收到')]
        found=ctx.search(rows,('a','g'),1797800005,'2026-09-07','高等数学')
        self.assertEqual(len(found),2)
        self.assertIn('周三',found[0][1])
        self.assertIn('303',found[1][1])
        self.assertNotIn('site.org',str(found))
        self.assertEqual(len(ctx.search(rows,('a','g'),1797800005,'2026-09-07')),2)

    def test_interactive_repeated_lookup_asks_instead_of_looping(self):
        import academic, json
        from unittest.mock import patch
        def request(i,**args):
            fn=dict(name='get_schedule',arguments=json.dumps(args))
            return dict(choices=[dict(message=dict(tool_calls=[dict(id=i,function=fn)]))])
        day='2026-12-29'
        with patch.object(academic,'_post_json',side_effect=[
                request('1',date=day),request('2',date=day,until=day)]) as post:
            with patch.object(self.a,'query',wraps=self.a.query) as query:
                result=agent.invoke(self.a,batch.LOCAL)
                self.assertTrue(result['ask'])
                self.assertEqual(query.call_count,1)
                self.assertEqual(post.call_count,2)

    def test_history_uses_alias_and_local_sending_day(self):
        import agent_context as ctx
        row=dict(groupAlias='g',accountAlias='a',sentAt=1797800000,text='高数上机安排')
        def find(word):
            return ctx.search([row],('a','g'),1797800001,'2026-09-07',word,{'高数':'高等数学'})
        hits=find('高等数学')
        self.assertEqual(len(hits),1)
        self.assertEqual(find(hits[0][0][:10]),hits)
        self.assertFalse(find('2026-12-01'))
        self.assertEqual(ctx.search([row],('a','g'),1797800001,'2026-09-07','数学',{},'数学'),hits)
        self.assertFalse(find('物理'))

    def test_history_reserves_last_round_for_a_decision(self):
        import academic,json
        from unittest.mock import patch
        def call(name,**args):
            fn=dict(name=name,arguments=json.dumps(args))
            return dict(choices=[dict(message=dict(tool_calls=[dict(id=name,function=fn)]))])
        self.a.lookup=lambda word:[] if word else [['2026-12-28','今天实验']]
        with patch.object(academic,'_post_json',side_effect=[
                call('search_messages',keyword='数学'),call('get_schedule',date='2026-12-28'),
                call('search_messages',keyword=''),dict(choices=[dict(message=dict(content='{"answer":"周一早八"}'))])]) as post:
            result=agent.invoke(self.a,batch.LOCAL)
            self.assertEqual(result['reply'],'周一早八')
            self.assertNotIn('tools',post.call_args.args[1])
            self.assertNotIn('101',post.call_args.args[1]['messages'][1]['content'])

    def test_history_repeat_uses_only_evidence_not_another_read(self):
        import academic, json
        from unittest.mock import patch,Mock
        self.a.lookup=Mock(return_value=[['2026-12-14 10:00','数学期末考试本周五3-4节']])
        fn=dict(name='search_messages',arguments=json.dumps({'keyword':'数学'}))
        first=dict(choices=[dict(message=dict(tool_calls=[dict(id='x',function=fn)]))])
        last=dict(choices=[dict(message=dict(content='{"question":"你指的是这次期末考试吗？"}'))])
        with patch.object(academic,'_post_json',side_effect=[first,first,last]) as post:
            result=agent.invoke(self.a,batch.LOCAL)
            self.assertTrue(result['ask'])
            self.assertEqual(self.a.lookup.call_count,1)
            self.assertNotIn('tools',post.call_args.args[1])
            self.assertIn('2026-12-18',str(post.call_args.args[1]['messages']))

    def test_history_checks_group_and_time_before_using_reply(self):
        hits=[['2026-12-28 07:32:00','今天上午实验课'],
              ['2026-12-28 07:30:00','今天上午第一节是实验课还是正常上课？']]
        self.assertFalse(agent.history_evidence(self.a,hits).get('verifiedLabs'))
        self.a.history_course='数学'
        self.assertEqual(agent.history_evidence(self.a,hits)['verifiedLabs'][0]['start'],1)
        hits[0][0]='2026-12-28 07:40:01'
        self.assertFalse(agent.history_evidence(self.a,hits).get('verifiedLabs'))

    def test_empty_sources_not_advertised(self):
        import academic
        from unittest.mock import patch
        row=agent.evidence('数学下周一考试')
        with patch.object(academic,'_post_json',return_value=dict(choices=[dict(message=dict(content='{"events":[]}'))])) as post:
            self.batch.extract_block(self.db,[row],[row],batch.LOCAL,'数学',self.a.table,'课程群')
        self.assertEqual({t['function']['name'] for t in post.call_args.args[1]['tools']},
                         {'get_schedule','get_course'})

    def test_agent_window_is_scoped_and_not_numbered(self):
        import academic, json, memory
        from datetime import datetime
        from unittest.mock import patch
        t=int(datetime(2026,12,28,12,tzinfo=academic.BEIJING).timestamp())
        def row(i,**kw):
            return dict(dict(id=str(i),accountAlias='me',groupAlias='g',text=f'消息{i}',sentAt=t+i),**kw)
        rows=[row(i) for i in range(48)]
        rows[44]['text']='上机安排 '+('文'*150)
        rows[45]['text']='改到周四 123456789'
        extra=[row(60,groupAlias='h'),row(61,accountAlias='other'),row(62,text='收到'),
               row(63,text='[文件]私人文档'),row(3700)]
        with patch.object(academic,'_post_json',return_value=dict(choices=[dict(message=dict(content='{"events":[]}'))])) as post:
            for block in memory.blocks(rows):
                self.batch.extract_block(self.db,rows+extra,block,batch.LOCAL,'数学',self.a.table,'课程群')
        a,b=[json.loads(call.args[1]['messages'][1]['content']) for call in post.call_args_list]
        self.assertEqual([len(a['messages']),len(b['messages'])],[45,3])
        self.assertEqual([r[1] for r in a['context']['window']['after']],['改到周四 [隐去]','消息46'])
        self.assertEqual([r[1] for r in b['context']['window']['before']],['消息42','消息43',rows[44]['text'][:140]])
        self.assertNotIn('after',b['context']['window'])
        self.assertEqual([r[0] for r in b['messages']],[0,1,2])
        self.assertFalse(memory.agent_window([rows[0],*extra],[rows[0]]))
        midnight=row(99,sentAt=t-43200)
        self.assertFalse(memory.agent_window([row(98,sentAt=t-43201),midnight],[midnight]))

    def test_agent_window_at_character_limit_and_equal_times(self):
        import memory
        m=dict(id='a',accountAlias='me',groupAlias='g',text='文'*4800,sentAt=1798417080)
        rows=[m,dict(m,id='b',text='后文')]
        a,b=memory.blocks(rows)
        self.assertEqual(memory.agent_window(rows,a)['after'][0][1],'后文')
        self.assertEqual(memory.agent_window(rows,b)['before'][0][1],'文'*140)

    def test_window_never_marks_reference_rows_as_analyzed(self):
        import academic, inbox
        from unittest.mock import patch
        a=dict(id='a',accountAlias='me',groupAlias='g',text='时间有调整',sentAt=1798417080)
        b=dict(a,id='b',text='周四提交作业',sentAt=1798417081)
        with patch.object(academic,'_post_json',return_value=dict(choices=[dict(message=dict(content='{"events":[]}'))])):
            events=self.batch.extract_block(self.db,[a,b],[a],batch.LOCAL,'数学',self.a.table,'课程群')
        inbox.apply(self.batch,[a],events)
        self.assertEqual([r[0] for r in self.db.execute('SELECT mid FROM analysis')],['a'])
        with patch.object(academic,'_post_json',return_value=dict(choices=[dict(message=dict(content='{"events":[{"ids":[1]}]}'))])):
            with self.assertRaises(academic._ApiError):
                self.batch.extract_block(self.db,[a,b],[a],batch.LOCAL,'数学',self.a.table,'课程群')

    def test_verified_reply_survives_block_boundary_and_empty_output(self):
        import academic
        from datetime import datetime
        from unittest.mock import patch
        t=int(datetime(2026,12,28,7,30,tzinfo=academic.BEIJING).timestamp())
        row=dict(id='a',accountAlias='me',groupAlias='g',text='今天上午实验课',sentAt=t)
        prev=dict(row,id='q',text='今天上午第一节是实验课还是正常上课？',sentAt=t-45)
        def check(prior):
            with patch.object(academic,'_post_json',return_value=dict(choices=[dict(message=dict(content='{"events":[]}'))])) as post:
                events=self.batch.extract_block(self.db,[prior,row],[row],batch.LOCAL,'数学',self.a.table,'课程群')
            self.assertEqual('正常上课' in str(post.call_args),prior['groupAlias']=='g')
            return events
        self.assertFalse(check(dict(prev,groupAlias='other')))
        self.assertFalse(check(dict(prev,sentAt=t-601)))
        event,=check(prev)
        self.assertEqual(event['verifiedSlot'],dict(date='2026-12-28',start=1,end=2))
        self.assertEqual(event['ids'],[0])

    def test_ambiguous_clock_is_checked_without_remote_lookup(self):
        import academic, json
        from unittest.mock import patch
        row=agent.evidence('物理一会儿上实验')
        event=dict(ids=[0],kind='lab',course='物理',title='实验',deadline='2026-12-28 08:00',high=True)
        with patch.object(academic,'_post_json',return_value=dict(choices=[dict(message=dict(content=json.dumps(dict(events=[event]))))])):
            result,=self.batch.extract_block(self.db,[row],[row],batch.LOCAL,'',self.a.table,'班群')
        self.assertEqual(result['deadline'],'2026-12-28')
        self.assertFalse(result['high'])

    def test_background_tool_boundary(self):
        from unittest.mock import patch
        import academic, agent_context
        call=dict(id='1',function=dict(name='search_messages',arguments='{"keyword":"实验"}'))
        first=dict(choices=[dict(message=dict(tool_calls=[call]))])
        last=dict(choices=[dict(message=dict(content='{"events":[]}'))])
        def run(paused):
            payload=dict(messages=[{}])
            self.a.lookup=lambda word:[[word]]
            return agent_context.extract('',payload,'',self.a,lambda:paused)
        with patch.object(academic,'_post_json',side_effect=[first,last]) as post:
            self.assertEqual(run(False),dict(events=[]))
            self.assertEqual(post.call_count,2)
            self.assertNotIn('search_messages',[t['function']['name'] for t in post.call_args.args[1]['tools']])
        with patch.object(academic,'_post_json',return_value=first) as post:
            with self.assertRaises(academic._ApiError):
                run(True)
            call['function']['name']='save_memory'
            with self.assertRaises(academic._ApiError):
                run(False)
            self.assertEqual(post.call_count,1)

    def test_shared_background_reads_and_budget(self):
        import academic, agent_context, json
        from unittest.mock import patch
        self.a.apply('create_event',dict(kind='homework',course='数学',title='个人报告',date='2026-12-30'))
        agent_context.save(self.a,'数学','同组同学负责提交')
        self.a.lookup=lambda word:[['2026-12-24','按上次分组']]
        def request(*names):
            args={'get_schedule':{'date':'2026-12-28'},'get_memory':{'course':'数学'},
                  'get_course':{'course':'数学'},'get_tasks':{'course':'数学'}}
            return dict(choices=[dict(message=dict(tool_calls=[
                dict(id=name,function=dict(name=name,arguments=json.dumps(args[name]))) for name in names]))])
        final=dict(choices=[dict(message=dict(content='{"events":[]}'))])
        def run():
            return agent_context.extract('',dict(messages=[{}]),'',self.a,lambda:False)
        with patch.object(academic,'_post_json',side_effect=[
                request('get_schedule','get_course'),request('get_memory'),final]) as post:
            self.assertEqual(run(),{'events':[]})
            self.assertEqual(post.call_count,3)
            first=post.call_args_list[0].args[1]
            self.assertEqual({t['function']['name'] for t in first['tools']},
                             {'get_schedule','get_tasks','get_course','get_memory','search_messages'})
            self.assertNotIn('tools',post.call_args.args[1])
            output=str(post.call_args.args[1]['messages'])
            for value in ['同组同学负责提交','老师','101']:
                self.assertIn(value,output)
            self.assertNotIn(self.a.stamp,output)
        with patch.object(academic,'_post_json',side_effect=[request('get_tasks'),request('get_tasks'),final]) as post:
            with patch.object(self.a,'query',wraps=self.a.query) as query:
                run()
                self.assertEqual(query.call_count,1)
        with patch.object(academic,'_post_json',side_effect=[
                request('get_schedule','get_tasks'),request('get_course','get_memory'),final]) as post:
            with patch.object(self.a,'query',wraps=self.a.query) as query:
                run()
                self.assertEqual(query.call_count,3)
                self.assertNotIn('tools',post.call_args.args[1])
                self.assertIn('上限',post.call_args.args[1]['messages'][-1]['content'])

    def test_interactive_history_can_be_checked_against_schedule(self):
        import academic, json
        from unittest.mock import patch
        self.a.lookup=lambda word:[['2026-12-24','下周一正常上课']]
        def response(name,**args):
            call=dict(id=name,function=dict(name=name,arguments=json.dumps(args)))
            return dict(choices=[dict(message=dict(tool_calls=[call]))])
        with patch.object(academic,'_post_json',side_effect=[
                response('search_messages',keyword='正常'),response('get_schedule',date='2026-12-28'),
                response('answer',text='周一早八')]) as post:
            result=agent.invoke(self.a,batch.LOCAL)
            self.assertEqual(result['trace'],['search_messages','get_schedule','answer'])
            tools={t['function']['name'] for t in post.call_args_list[1].args[1]['tools']}
            self.assertEqual(tools,{'get_course','get_memory','get_tasks','get_schedule','ask_user','answer'})

    def test_background_only_returns_requested_context(self):
        import academic, agent_context, json
        from unittest.mock import patch
        agent_context.save(self.a,'数学','同组同学负责提交')
        self.db.execute('INSERT INTO study_answers VALUES(?,?,?,?)',('2026-09-07','数学','team',''))
        self.db.commit()
        self.assertEqual(self.a.query('get_memory',dict(course='数学'))['reportAnswers'],{'数学':'team'})
        self.assertEqual(self.a.query('get_course',dict(teacher='老'))[0]['course'],'数学')
        self.assertEqual(self.a.query('get_course',{}),['数学'])
        row=dict(agent.evidence('数学交报告'),sentAt='1798417080')
        prior=dict(row,id='earlier',text='无关前文',sentAt=str(int(row['sentAt'])-15))
        final=dict(choices=[dict(message=dict(content='{"events":[]}'))])
        with patch.object(academic,'_post_json',return_value=final) as post:
            self.batch.extract_block(self.db,[prior,row],[row],batch.LOCAL,'数学',self.a.table,'课程群')
        content=post.call_args.args[1]['messages'][1]['content']
        ctx=json.loads(content)['context']
        self.assertEqual(ctx.pop('window')['before'][0][1],'无关前文')
        self.assertEqual(ctx,{'groupType':'课程群'})
        self.assertNotIn('同组同学',content)

    def test_background_rejects_unscoped_calls_and_pauses_between_rounds(self):
        from unittest.mock import patch
        import academic, agent_context
        def run(args,stopped=None):
            call=dict(id='x',function=dict(name='get_tasks',arguments=args))
            with patch.object(academic,'_post_json',return_value=dict(choices=[dict(message=dict(tool_calls=[call]))])) as post:
                with self.assertRaises(academic._ApiError):
                    agent_context.extract('',dict(messages=[{}]),'',self.a,stopped)
                self.assertEqual(post.call_count,1)
        run('{"account":"someone-else"}')
        run('{"course":42}')
        run('{"course":"数学"}',iter([False,True]).__next__)

    def test_background_task_preview_has_no_identifiers_or_other_terms(self):
        self.a.apply('create_event',dict(kind='homework',course='数学',title='个人报告',date='2026-12-30'))
        self.assertFalse(self.a.seen)
        preview=self.a.query('get_tasks',dict(course='数学'),preview=True)
        self.assertEqual(len(preview),1)
        self.assertNotIn('id',preview[0])
        self.assertFalse(self.a.seen)
        with self.db:
            self.db.execute("UPDATE tasks SET deadline='',created_at='2025-09-30'")
        self.assertFalse(self.a.query('get_tasks',dict(course='数学'),preview=True))

    def test_lab_time_is_not_borrowed_from_another_course(self):
        import academic, json
        from unittest.mock import patch
        row=agent.evidence('物理一会儿上实验')
        row['sentAt']='1798417080'
        call=dict(id='slot',function=dict(name='get_schedule',arguments='{"date":"2026-12-28"}'))
        first=dict(choices=[dict(message=dict(tool_calls=[call]))])
        for course,text,due in [('物理','一会儿上实验','2026-12-28'),('数学','上午上实验','2026-12-28 08:00'),
                                ('物理','08:00上实验','2026-12-28 08:00')]:
            event=dict(ids=[0],kind='lab',course=course,title='实验',deadline='2026-12-28 08:00',high=True)
            final=dict(choices=[dict(message=dict(content=json.dumps(dict(events=[event]))))])
            with patch.object(academic,'_post_json',side_effect=[first,final]):
                message=dict(row,text=course+text)
                results=self.batch.extract_block(self.db,[message],[message],batch.LOCAL,'',self.a.table,'班群')
            self.assertEqual(results[0]['deadline'],due)
            if len(due)==10:
                self.assertFalse(results[0]['high'])

    def test_original(self):
        q=dict(date='2026-12-28')
        target=self.a.query('get_schedule',q)[0]['id']
        r=self.a.apply('cancel_event',dict(id=target))
        self.assertFalse(self.a.query('get_schedule',q))
        agent.undo(self.db,r['undo'])
        self.assertEqual(len(self.a.query('get_schedule',q)),1)
