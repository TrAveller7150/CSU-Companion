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
import memory
import questions
import timetable
from .test_timetable import FakeWorkbook, make_rows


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
        self.b.handle('study',dict(answer='major-alias',course='软件工程',alias='软工',term=self.start))
        with closing(self.b.connect()) as db:
            self.table = memory.table(db)
        self.sent = int(datetime.combine(self.today,datetime.min.time(),academic.BEIJING).timestamp())+18*3600

    def apply(self,text,kind='homework',condition='',mid='1',**extra):
        m = dict(id=mid,accountAlias='a',groupAlias='g',sentAt=self.sent,text=text)
        e = dict(ids=[0],course='软件测试',kind=kind,title='实验课' if kind=='lab' else '项目计划书',
                 high=True,facts=dict(condition=condition))
        inbox.apply(self.b,[m],[dict(e,**extra)])
        questions.organize(self.b)
        return self.b.status()

    def test_first_use_identity_is_term_scoped(self):
        self.assertEqual(self.b.status()['study']['profile']['number'],5)
        fields=dict(answer='profile',course='环境工程',year='2025',number='03',alias='环工',term=self.start)
        for patch in [dict(year='25'),dict(number='0'),dict(number='2503'),dict(course='@x'),dict(alias='全体')]:
            self.assertIn('error',self.b.handle('study',dict(fields,**patch)))
        self.assertTrue(self.b.handle('study',fields)['ok'])
        with closing(self.b.connect()) as db:
            import agent
            self.assertEqual(agent.Session(db,'',self.start).table['profile'],
                             dict(major='环境工程',year=2025,number=3,majorAliases=['环工']))
            self.assertEqual(memory.table(db)['profile']['major'],'环境工程')
        self.assertEqual(timetable._timetable(self.path)['profile']['major'],'软件工程')
        timetable._timetable(self.path,dict(self.table,firstMonday='2028-03-06'))
        self.assertEqual(self.b.status()['study']['profile']['major'],'软件工程')

    def test_course_list_for_exams(self):
        with closing(self.b.connect()) as db:
            context = memory.relevant(db,('a','g'),self.table,'班群','',[dict(text='本周五期末考试')])
            self.assertEqual(context['semesterCourses'],['软件测试'])
            self.assertEqual(context['student'], self.table['profile'])

    def test_identity_and_courses_do_not_depend_on_trigger_words(self):
        for major,short in [('土木工程','土木'),('临床医学','临床'),('计算机科学与技术','计科')]:
            profile=dict(major=major,year=2024,number=5)
            timetable._timetable(self.path,dict(firstMonday=self.start,profile=profile,courses=[dict(course='高等数学')]))
            body=dict(answer='major-alias',course=major,alias=short,term=self.start)
            self.assertTrue(self.b.handle('study',body)['ok'])
            with closing(self.b.connect()) as db:
                table=memory.table(db)
                ctx=memory.relevant(db,('a','g'),table,'年级群','',[dict(text='明天换到隔壁教室')])
                self.assertEqual(ctx['semesterCourses'],['高等数学'])
                self.assertEqual(ctx['student'],dict(profile,majorAliases=[short]))
                for name in [short,major]:
                    self.assertTrue(memory.everyone(ctx['student'],name+'2405班全体同学'))
                for scope in ['软工全体学生',short+'2406班全体同学',short+'全体组长','23级'+short+'全体同学']:
                    self.assertFalse(memory.everyone(ctx['student'],scope))
            self.assertTrue(self.b.handle('study',dict(body,answer='remove-major-alias'))['ok'])
            self.assertFalse(memory.everyone(self.b.status()['study']['profile'],short+'全体学生'))

    def test_unconfirmed_names_and_invalid_aliases(self):
        for alias in ('全体','.*','某人12345678','短\n名','软件工程',''):
            self.assertIn('error', self.b.handle('study',dict(term=self.start,course='软件工程',answer='major-alias',alias=alias)))
        self.assertIn('error',self.b.handle('study',dict(term=self.start,course='土木工程',answer='major-alias',alias='土木')))
        self.assertIn('error',self.b.handle('study',dict(term=self.start,course='另一门课',answer='alias',alias='软件测试')))
        with closing(self.b.connect()) as db:
            table=memory.table(db)
            table['courses']=[dict(course='可视化技术')]
            self.assertEqual(memory.group(db,('a','g'),'VIS课程群',table)[1],'')
        with self.subTest('专业简称不跨学期'):
            timetable._timetable(self.path,dict(self.table,firstMonday='2099-02-02'))
            self.assertFalse(memory.everyone(self.b.status()['study']['profile'],'软工全体学生'))

    def test_old_forms_require_an_answer(self):
        self.sent -= 14*86400
        state=self.apply('所有同学需要填写一下体测完成情况',title='填写体测完成情况')
        self.assertFalse(state['added'])
        item,=state['pending']
        self.assertIn('还需要',item['question'])
        self.assertTrue(self.b.handle('answer',dict(key=item['key'],action='reply',answer='已填了'))['ignored'])

    def test_formal_name_takes_priority_and_removed_alias_stays_removed(self):
        import agent
        table=dict(self.table,courses=[dict(course='可视化技术'),dict(course='科学计算与数学建模')])
        timetable._timetable(self.path,table)
        def session():
            with closing(self.b.connect()) as db:
                return agent.Session(db,'',self.start).aliases
        self.assertEqual(session(),{})
        for alias,course in [('机器学习','科学计算与数学建模'),('VIS','可视化技术')]:
            args=dict(answer='alias',course=course,alias=alias,term=self.start)
            self.assertTrue(self.b.handle('study',args)['ok'])
            self.assertEqual(session()[alias],course)
        with closing(self.b.connect()) as db:
            self.assertEqual(memory.group(db,('a','g'),'VIS课程群',table)[1],'可视化技术')
        self.assertTrue(self.b.handle('study',dict(args,answer='remove'))['ok'])
        self.assertNotIn('VIS',session())
        table['courses'].append(dict(course='机器学习'))
        timetable._timetable(self.path,table)
        self.assertNotIn('机器学习',session())

    def test_course_list_is_not_evidence_for_unrelated_notices(self):
        msg=dict(id='1',accountAlias='a',groupAlias='g',sentAt=self.sent,text='本周学院活动，请全体同学完成组队')
        event=dict(ids=[0],course='软件测试',kind='homework',title='组队',high=True)
        with patch('academic._post_json'),patch('academic._parse_model_content',return_value={'events':[event]}):
            events=inbox.extract([msg],batch.LOCAL,'',self.start,dict(groupType='班群',semesterCourses=['软件测试']))
        inbox.apply(self.b,[msg],events)
        questions.organize(self.b)
        self.assertFalse(self.b.status()['added'])
        self.assertTrue(self.b.status()['pending'])

    def test_message_minute_is_not_lab_time(self):
        msg=dict(sentAt=self.sent+18*60,text='一会去机房做实验')
        event=dict(ids=[0],kind='lab',course='软件测试',deadline=self.today.isoformat()+' 18:18')
        with patch('academic._post_json'),patch('academic._parse_model_content',return_value={'events':[event]}):
            events=inbox.extract([msg],batch.LOCAL,'',self.start)
        self.assertEqual(events[0]['deadline'],self.today.isoformat())

    def test_retest_delay_is_not_a_second_deadline(self):
        day = self.today+timedelta(days=1)
        date = day.isoformat()
        with closing(self.b.connect()): pass
        msg=dict(accountAlias='a',groupAlias='year',id='details',text='体测复测时间',sentAt=self.sent)
        academic._handle_save(dict(message=msg,draft=dict(course='体育',kind='other',title='体测复测（按需参加）',
            deadline=date+' 15:30')),self.path,automatic=True)
        state=self.apply(f'体测复测已延期到{day.month}月{day.day}日',kind='change',title='体测复测延期',deadline=date)
        self.assertFalse(state['pending'])
        self.assertEqual(len(academic._handle_list({},self.path)['tasks']),1)

    def test_migrate_only_untouched_old_forms(self):
        with closing(self.b.connect()): pass
        msg=dict(accountAlias='a',groupAlias='g',id='event-1',text='请填报',sentAt=self.sent-15*86400)
        draft=dict(course='班级',kind='homework',title='填报情况',deadline='')
        academic._handle_save(dict(message=msg,draft=draft),self.path,automatic=True)
        academic._handle_save(dict(message=dict(msg,id='manual-1'),draft=dict(draft,title='本人登记')),self.path)
        for _ in range(2):
            questions.organize(self.b)
        item,=self.b.status()['pending']
        self.assertEqual(item['draft']['title'],'填报情况')
        self.assertIn('task',self.b.handle('answer',dict(key=item['key'],action='reply',answer='需要')))
        questions.organize(self.b)
        self.assertFalse(self.b.status()['pending'])
        self.assertEqual(len(academic._handle_list({},self.path)['tasks']),2)

    def test_xls(self):
        rows=make_rows()
        rows[1].append('班级：软件工程2405 学号：12345678')
        with patch.object(timetable,'_open_workbook',return_value=FakeWorkbook(rows)):
            table=timetable.parse_timetable_xls(b'xls')
        self.assertEqual(table['profile'],dict(major='软件工程',year=2024,number=5))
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

    def test_second_deliverable_retains_its_own_timing(self):
        day=self.today+timedelta(days=6)
        text=f'24级软工同学全部参加，请完成课程设计。组队表于{day.month}月{day.day}日提交，设计报告于下学期开学提交。'
        msg=dict(id='m',accountAlias='a',groupAlias='g',sentAt=self.sent,text=text)
        event=dict(ids=[0],course='软件测试',kind='homework',title='组队表',deadline=day.isoformat(),high=True)
        with patch('academic._post_json'),patch('academic._parse_model_content',return_value={'events':[event]}):
            events=inbox.extract([msg],batch.LOCAL,'',self.start,{'student':self.table['profile']})
        inbox.apply(self.b,[msg],events)
        questions.organize(self.b)
        tasks=academic._handle_list({},self.path)['tasks']
        self.assertEqual(len(tasks),2)
        report,=[t for t in tasks if '设计报告' in t['title']]
        self.assertEqual(report['deadline'],'')
        self.assertIn('下学期开学',report['requirements'])

    def test_labs_on_different_nights(self):
        self.apply('今晚软件测试实验课','lab')
        state=self.apply('明晚软件测试实验课','lab',mid='2')
        self.assertEqual(len(state['added']),2)

    def test_combined_title_cannot_share_one_deadline(self):
        text='24级软工全体同学参加，分组表于1月31日提交，实践报告于下学期开学提交。'
        events=[dict(kind='homework',ids=[0],title='分组表与实践报告提交',course='实践',deadline='2027-01-31')]
        memory.separate_submissions(text,events,0,self.table['profile'])
        self.assertEqual([(e['title'],e['deadline']) for e in events],[('分组表提交','2027-01-31'),('实践报告提交','')])
        self.assertIn('下学期开学',events[1]['requirements'])

    def test_missed_collective_notice_retries_only_once(self):
        msg=dict(sentAt=self.sent,text='24级软工全体同学参加，1月31日提交报告，委员收齐。')
        with patch('agent_context.extract',return_value=dict(events=[])),patch('academic._post_json') as post, \
                patch('academic._parse_model_content',return_value=dict(events=[])):
            self.assertEqual(inbox.extract([msg],batch.LOCAL,'',self.start,session=object()),[])
            self.assertEqual(post.call_count,1)

    def test_variations(self):
        import memory
        for scope in ['所有软件工程学生','24级软工同学全部参加','软工24级全体同学参加','软件工程2405班全体同学']:
            self.assertTrue(memory.everyone(self.table['profile'],scope),scope)
        for scope in ['全体未交作业的学生','24级软工全体组长','软件工程2404班全体同学']:
            self.assertFalse(memory.everyone(self.table['profile'],scope))

    def test_group_override(self):
        record=dict(accountAlias='a',groupAlias='g',groupName='课程讨论')
        self.b.remember_groups([record])
        result=self.b.handle('study',dict(term=self.start,course='软件测试',answer='group',account='a',group='g'))
        self.assertIn('ok',result)
        self.b.remember_groups([record])
        self.assertEqual(self.b.status()['study']['groups'][0]['course'],'软件测试')

    def test_history_in_same_group_for_implicit_change(self):
        import memory
        self.apply('今晚软件测试实验课','lab')
        with closing(self.b.connect()) as db:
            related=memory.relevant(db,('a','g'),self.table,'班群','',[dict(text='原定实验改到下周，地点不变')])
            self.assertEqual(related['related'][0][0],'软件测试')
            self.assertEqual(related['student'],self.table['profile'])
            other=memory.relevant(db,('other','g'),self.table,'班群','',[dict(text='原定实验课改到下周')])
            self.assertNotIn('related',other)

    def test_past_notices_use_teaching_week_and_original_time(self):
        with closing(self.b.connect()) as db:
            for i,txt in enumerate(['下周（第二周）周五实验课','第十八周实验课','2020-01-02 12:30 今天实验课']):
                item=dict(message=dict(id=str(i),accountAlias='a',groupAlias='g',text=txt,sentAt=self.sent-14*86400),draft=dict(kind='lab',course='测试',title='实验课'))
                with db:
                    db.execute('INSERT INTO analysis VALUES(?,?,?,?)',('a','g',str(i),json.dumps(item)))
        state=self.b.status()
        self.assertEqual(len(state['reference']),2)
        self.assertEqual(len(state['pending']),1)

    def test_repeated_nights_in_one_batch(self):
        messages=[dict(id=str(i),accountAlias='a',groupAlias='g',sentAt=self.sent+86400*i,text='今晚软件测试实验课') for i in range(2)]
        inbox.apply(self.b,messages,[dict(ids=[i],kind='lab',title='实验课',course='软件测试') for i in range(2)])
        questions.organize(self.b)
        self.assertEqual(len(self.b.status()['added']),2)

    def test_no_deadline_does_not_require_a_date_question(self):
        state=self.apply('全班同学提交项目计划书。')
        self.assertEqual(len(state['added']),1)

    def test_mixed_dates_do_not_fill_existing(self):
        self.apply('请完成项目计划书，时间待定')
        d=self.today+timedelta(days=4)
        state=self.apply(f'任务表{d.month}月{d.day}日提交，项目计划书下学期交',mid='2',deadline=d.isoformat())
        self.assertEqual(academic._handle_list({},self.path)['tasks'][0]['deadline'],'')

    def test_deadline_precision_and_roles(self):
        d=self.today+timedelta(days=4)
        label=f'{d.month}月{d.day}日'
        self.apply(label+'前提交项目计划书',deadline=d.isoformat()+' 23:59')
        task,=academic._handle_list({},self.path)['tasks']
        self.assertEqual(task['deadline'],d.isoformat())
        self.assertIn(label+'前提交',task['requirements'])
        self.apply(label+'下午三点提交附件',title='附件',mid='clock',deadline=d.isoformat()+' 15:00')
        self.apply(label+' 9：30提交文档',title='文档',mid='clock2',deadline=d.isoformat()+' 09:30')
        tasks=academic._handle_list({},self.path)['tasks']
        self.assertEqual([t['deadline'][-5:] for t in tasks[1:]],['15:00','09:30'])

    def test_high_is_not_enough(self):
        d=self.today+timedelta(days=4)
        label=f'{d.month}月{d.day}日'
        for i,(text,facts) in enumerate([('仅由组长提交汇总表',{}),('无需提交汇总表',{}),
                ('请提交汇总表',dict(confidence='low')),('建议有需要的同学提交汇总表',dict(risk='optional'))]):
            state=self.apply(label+text,title='汇总表'+str(i),mid=str(i),deadline=d.isoformat(),facts=facts)
            self.assertFalse(state['added'])
        self.assertFalse(self.b.status()['pending'] and any('无需提交' in p['message']['text'] for p in self.b.status()['pending']))

    def test_forward_timestamp_is_not_a_deadline(self):
        d=self.today+timedelta(days=4)
        self.apply(f'【转发 · 15:30】{d.month}月{d.day}日提交项目计划书',deadline=d.isoformat()+' 15:30')
        task,=academic._handle_list({},self.path)['tasks']
        self.assertEqual(task['deadline'],d.isoformat())

    def test_only_retry_missing_dated_role(self):
        rows=[dict(text=t,sentAt=self.sent) for t in ('收到','只有组长需要在12月29日16:00前提交展示视频。','作业三无需提交。')]
        retry=dict(ids=[0],kind='homework',course='软件测试',title='展示视频',high=True,deadline='2099-12-29 16:00')
        with patch('academic._post_json') as post,patch('academic._parse_model_content',side_effect=[dict(events=[]),dict(events=[retry])]):
            events=inbox.extract(rows,batch.LOCAL,'软件测试',self.start,{'groupType':'课程群'})
            self.assertEqual(post.call_count,2)
            self.assertEqual(events[0]['ids'],[1])
            self.assertTrue(events[0]['question'])
            self.assertEqual(len(json.loads(post.call_args.args[1]['messages'][1]['content'])['messages']),1)
