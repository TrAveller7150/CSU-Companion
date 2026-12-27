import json
import tempfile
import unittest
from contextlib import closing
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import academic
import batch
from academic_rules import schedule
import timetable


class AdjustmentsTest(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path=Path(tmp.name)/'test.db'
        timetable._timetable(self.path,dict(firstMonday='2026-09-07',profile=dict(number=5),courses=[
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

    def test_parallel_labs_use_only_our_exact_class_and_each_dates_room(self):
        self.packages=[]
        timetable._timetable(self.path,dict(firstMonday='2026-09-07',courses=[
            dict(course='图形学',weeks=[15],dayOfWeek=5,periodStart=7,periodEnd=8),
            dict(course='图形学',weeks=[16,17,18],dayOfWeek=1,periodStart=9,periodEnd=10),
            dict(course='物理',weeks=[16,17,18],dayOfWeek=1,periodStart=5,periodEnd=6)]))
        self.add('班群',[(18,'《图形学》，实验教学安排如下：\n1、本周五（12月18日）7-8节不在教室上课，为实验课，实验地点：信息楼405、407。\n2、周一（12月21日）5-6节、9-10节不在教室上课，为实验课，实验地点：信息楼405、407、404。\n3、周一（12月28日）5-6节、9-10节不在教室上课，为实验课，实验地点：信息楼404。\n4、周一（1月4日）5-6节、9-10节不在教室上课，为实验课，实验地点：信息楼505。')])
        self.replay()
        tasks=self.replay()
        self.assertEqual(sorted((t['slot']['date'],t['slot']['start'],t['slot']['end'],t['location']) for t in tasks),
                         [('2026-12-18',7,8,'信息楼405、407'),('2026-12-21',9,10,'信息楼405、407、404'),
                          ('2026-12-28',9,10,'信息楼404'),('2027-01-04',9,10,'信息楼505')])
        self.assertTrue(all('课表' in t['requirements'] for t in tasks))
        self.assertEqual(self.b.status()['pending'],[])
        self.assertTrue(self.b.handle('undo-auto',dict(id=tasks[0]['id']))['ok'])
        self.assertEqual(len(self.replay()),3)

    def test_dated_labs_do_not_guess(self):
        from academic_rules import lab_time
        from datetime import date
        text='《图形学》实验课\n周一（12月28日）5-6节、9-10节实验地点：信息楼404。'
        course=dict(course='图形学',weeks=[17],dayOfWeek=1,periodStart=9,periodEnd=10)
        for t,others in [(text,[]),(text+'如有变化另行通知',[course]),(text.replace('周一','周二'),[course]),
                         (text,[course,dict(course,periodStart=5,periodEnd=6)])]:
            self.assertFalse(lab_time.dated(t,date(2026,9,7),others))

    def shorthand(self):
        self.packages=[]
        self.original='12月22日 1-2节 上机地点是 信息楼404\n12月29日 1-2节 上机地点是 信息楼404\n汇报同学另交材料。'
        self.add('GFX课程群',[(15,self.original),(18,self.text),(19,'上机地点调整：\n12月24日 5-8节（2:00-5:00）信息楼 503')])

    def test_shorthand_group_uses_matching_dates_and_supersedes_old_lab_only(self):
        import memory, inbox
        self.shorthand()
        with closing(self.b.connect()) as db:
            groups,rows=self.b.synced_notices(db,memory.table(db))
            self.assertEqual(groups[('a','GFX课程群')],('课程群','图形学'))
            self.assertEqual(self.b.group_metadata(db,memory.table(db),('a','GFX课程群')),('课程群','图形学'))
        inbox.apply(self.b,rows[:1],[dict(ids=[0],kind='lab',title='旧安排',course='',deadline='2026-12-29'),
                                    dict(ids=[0],kind='homework',title='另交材料',course='图形学',deadline='2099-12-22')])
        self.assertEqual([i['draft']['title'] for i in self.b.status()['pending']],['另交材料'])
        task,=self.replay()
        self.assertEqual((task['course'],task['slot']['date'],task['slot']['end']),('图形学','2026-12-24',8))
        self.assertIn('503',task['location'])
        self.assertEqual(sorted(c['date'] for c in timetable._timetable(self.path)['changes']),['2026-12-22','2026-12-29'])

    def test_reply_rechecks_later_notices(self):
        import json
        self.shorthand()
        msg=dict(id='event-legacy',accountAlias='a',groupAlias='GFX课程群',text=self.original,
                 sentAt=str(self.packages[0]['package']['messages'][0]['sentAt']))
        item=dict(message=msg,draft=dict(kind='lab',title='上机',course='',deadline='2026-12-29',location='404',requirements=''),
                  slot=dict(date='2026-12-29',start=1,end=2,replaces=''),matches=[])
        with closing(self.b.connect()) as db,db:
            db.execute("INSERT INTO analysis VALUES('a','GFX课程群','15',NULL)")
            row=db.execute("INSERT INTO analysis VALUES(?,?,?,?)",('a','GFX课程群',msg['id'],json.dumps(item))).lastrowid
        result=self.b.handle('answer',dict(key=row,action='reply',answer='是图形学的课'))
        self.assertIn('2026-12-24',result['feedback'])
        task,=self.replay()
        self.assertEqual(task['slot']['date'],'2026-12-24')
        self.assertFalse(self.b.status()['pending'])
        with closing(self.b.connect()) as db:
            self.assertIn(self.original,[r[0] for r in db.execute('select message_text from history where task_id=?',(task['id'],))])

    def test_ambiguous_or_unrelated_group_is_not_bound(self):
        import memory
        self.shorthand()
        with closing(self.b.connect()) as db:
            table=memory.table(db)
            rows=self.packages[0]['package']['messages']
            self.assertEqual(memory.group(db,('a','g'),'班群',table,rows)[1],'')
            self.assertEqual(memory.group(db,('a','g'),'GFX课程群',table,rows[1:])[1],'')
            other=[dict(text='12月22日 第1 至 2节 实验课地点：机房A\n12月29日 第1 至 2节 实验课地点：机房B')]
            self.assertEqual(memory.group(db,('a','g'),'GFX教学群',table,other)[1],'图形学')
            self.assertEqual(memory.group(db,('a','g'),'《图 形 学》课程群',table)[1],'图形学')
            table['courses'].append(dict(table['courses'][0],course='数学'))
            self.assertEqual(memory.group(db,('a','g'),'GFX课程群',table,rows)[1],'')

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

    def test_notice_replay(self):
        self.packages=[]
        self.add('班群',[(14,'【转发 · 2026-12-14 21:10】物理期末考试安排在本周五上午3-4节，5-6班在404'),
                        (15,'[文件]图形学考试签到表.pdf'),(16,'图形学期末考试时间是18周的周五（1月8日）3-4节，地点后续通知')])
        self.add('年级群',[(19,'体测的复测时间：12月26日的8：00-11：00，13：30-15：30'),
                          (9,'体测不及格的补考将在下学期刚开学时进行，仅测试长跑')])
        tasks=self.replay()
        self.assertEqual(sorted(t['slot']['date'] for t in tasks if t.get('slot')),['2026-12-18','2027-01-08'])
        fitness,=[t for t in tasks if '复测' in t['title']]
        makeup,=[t for t in tasks if '补考' in t['title']]
        self.assertFalse(makeup['deadline'])
        self.assertIn('下学期',makeup['title'])
        self.assertEqual(fitness['deadline'],'2026-12-26 15:30')
        self.assertIn('下学期',fitness['requirements'])
        self.assertEqual(len(self.replay()),4)
        self.b.handle('undo-auto',dict(id=fitness['id']))
        self.assertEqual(len(self.replay()),3)
        self.b.handle('undo-auto',dict(id=makeup['id']))
        self.assertEqual(len(self.replay()),2)

    def test_exam_requires_consistent_evidence(self):
        from academic_rules import confirmed_notices
        from datetime import date
        for text in ('物理期末考试本周五（12月19日）3-4节','物理期末考试本周五3-4节取消',
                     '历史期末考试本周五3-4节','物理期末考试本周五3-4节，1-2班在401'):
            self.assertIsNone(confirmed_notices.exam(text,date(2026,12,14),date(2026,9,7),{'物理':'物理'},{'number':5}))

    def test_same_slot_needs_evidence(self):
        self.packages[0]['package']['messages'].append(dict(id='extra',text='12月24日 5-8节（2:00-5:00）信息楼四楼 407； 408',sentAt=1797739200))
        self.replay()
        for idx,text in enumerate(['12月24日 5-8节（2:00-5:00）信息楼四楼 407； 408\n项目汇报','另一门课也上机']):
            m=dict(id='copy'+str(idx),accountAlias='a',groupAlias='图形学课群',text=text,sentAt=1797739200)
            academic._handle_save(dict(message=m,draft=dict(course='图形学',kind='lab',title=str(idx),deadline='2026-12-24'),
                slot=dict(date='2026-12-24',start=5,end=8,replaces='')),self.path,automatic=True)
        self.assertEqual(len(self.replay()),2)

    def test_same_class_number_in_another_major_is_not_our_room(self):
        from academic_rules import confirmed_notices
        from datetime import date
        def exam(rooms):
            return confirmed_notices.exam('物理期末考试本周五3-4节，'+rooms,date(2026,12,14),date(2026,9,7),
                                          {'物理':'物理'},dict(major='临床医学',majorAliases=['临床'],year=2024,number=5))
        self.assertIsNone(exam('土木4-6班在403'))
        self.assertEqual(exam('土木4-6班在403，临床4-6班在502')['draft']['location'],'502')
        self.assertIsNone(exam('临床4-6班在403，临床4-6班在502'))

    def test_concentrated_labs_replace_only_matching_weeks(self):
        self.packages=[]
        self.add('图形学课群',[(14,'图形学实验课共6课时（15周-17周每周2课时），集中安排2次上，分别是第15周和第17周的星期四下午5-7节')])
        tasks=self.replay()
        self.assertEqual(len(tasks),2)
        self.assertEqual(len(self.replay()),2)
        table=timetable._timetable(self.path)
        self.assertEqual([c['course'] for c in table['courses']],['物理'])
        self.assertEqual(sorted(c['week'] for c in table['changes']),[15,16,17])
        self.assertTrue(all(c['sources'][0]['group']=='图形学课群' for c in table['changes']))
        timetable.save_lesson(self.path,dict(idx=0,week=16,undo=True,stamp=table['importedAt']))
        self.replay()
        self.assertEqual(timetable._timetable(self.path)['courses'][0]['weeks'],[16])
        schedule.update('unschedule',dict(taskId=tasks[0]['id']),self.path)
        self.replay()
        self.assertFalse(timetable._timetable(self.path).get('changes'))

    def propose(self,text,**override):
        self.packages=[]
        self.add('图形学课群',[(14,text)])
        args=dict(ids=[0],kind='replace_lessons',course='图形学',firstWeek=15,lastWeek=17,slots='2026-12-17 5-7,2026-12-31 5-7')
        args.update(override)
        config=dict(batch.LOCAL,baseUrl='https://api.deepseek.com',apiKey='mock')
        response=dict(choices=[dict(message=dict(content=json.dumps(dict(events=[args]))))])
        with patch.object(self.b,'config',return_value=config), patch('academic._post_json',return_value=response) as post:
            self.b.lock.acquire()
            self.b.run([])
            self.assertIn('replace_lessons',post.call_args_list[0].args[1]['messages'][0]['content'])
        self.assertNotIn('problem',self.b.progress)
        return timetable._timetable(self.path)

    alternate='第15至17周的实验我们放到两天下午做完，12月17日5-7节、12月31日5-7节，地点：实验楼501。'

    def test_replacement_tool_checks_evidence_and_replays_once(self):
        table=self.propose(self.alternate)
        self.assertEqual(sorted(c['week'] for c in table['changes']),[15,16,17])
        self.assertEqual(table['changes'][0]['sources'][0]['text'],self.alternate)
        self.assertEqual([t['slot']['date'] for t in sorted(self.replay(),key=lambda t:t['deadline'])],
                         ['2026-12-17','2026-12-31'])
        self.assertFalse(self.b.status()['pending'])

    def test_replacement_asks_then_accepts_missing_week_and_dates(self):
        table=self.propose('后几周的实验我们就放到两天下午一次性做完。',firstWeek=0,lastWeek=0,slots='')
        self.assertFalse(table.get('changes'))
        item,=self.b.status()['pending']
        self.assertIn('周',item['question'])
        result=self.b.handle('answer',dict(key=item['key'],action='reply',answer='第15到17周，12月17日5-7节、12月31日5-7节'))
        self.assertIn('已',result['feedback'])
        self.assertEqual(len(self.replay()),2)
        self.assertFalse(self.b.status()['pending'])

    def test_replacement_partial_reply_keeps_weeks(self):
        self.propose('后几周实验放两天做完。',firstWeek=0,lastWeek=0,slots='')
        item,=self.b.status()['pending']
        self.b.handle('answer',dict(key=item['key'],action='reply',answer='第15至17周'))
        item,=self.b.status()['pending']
        self.assertIn('哪几天',item['question'])
        self.b.handle('answer',dict(key=item['key'],action='reply',answer='12月17日5-7节，12月31日5-7节'))
        self.assertEqual(len(self.replay()),2)
        self.assertIn('第15至17周',timetable._timetable(self.path)['changes'][0]['sources'][0]['text'])

    def test_replacement_validates_weekdays_without_specific_template(self):
        text='第15到17周的实验我们分两次上完，定在第15周和第17周的周四下午5-7节。'
        self.assertEqual(len(self.propose(text).get('changes',[])),3)

    def test_replacement_does_not_cancel_normal_lessons_for_additional_labs(self):
        table=self.propose(self.alternate+'这两次都是加课，原课正常上。')
        self.assertFalse(table.get('changes'))

    def test_replacement_atomic_if_second_insert_fails(self):
        from academic_rules import replacement
        msg=dict(id='atomic',accountAlias='a',groupAlias='g',text=self.alternate,sentAt='1797235200')
        save=academic._handle_save
        with closing(self.b.connect()) as db:
            def fail(body,*args,**kwargs):
                if body['slot']['date']=='2026-12-31':
                    raise RuntimeError('failed second insert')
                return save(body,*args,**kwargs)
            with patch('academic._handle_save',side_effect=fail),self.assertRaises(RuntimeError):
                replacement.apply(db,msg,'课群','图形学')
            for name in ('analysis','tasks','history','placements','lesson_changes'):
                self.assertFalse(db.execute('select 1 from '+name).fetchone())

    def test_replacement_disallows_fabricated_dates(self):
        table=self.propose(self.alternate,slots='2026-12-17 5-7,2026-12-30 5-7')
        self.assertFalse(table.get('changes'))
        self.assertFalse(self.replay())

    def test_replacement_blocks_conflicts(self):
        table=self.propose('第15至17周的实验合到12月16日8-10节、12月31日5-7节。',slots='2026-12-16 8-10,2026-12-31 5-7')
        self.assertFalse(table.get('changes'))
        self.assertIn('物理',self.b.status()['pending'][0]['question'])
        self.assertFalse(self.replay())

    def test_replacement_respects_manual_override(self):
        stamp=timetable._timetable(self.path)['importedAt']
        timetable.save_lesson(self.path,dict(idx=0,week=16,stamp=stamp,date='2026-12-22',
                                             start=1,end=2,location='A',cancel=False))
        timetable.save_lesson(self.path,dict(idx=0,week=16,undo=True,stamp=stamp))
        self.assertFalse(self.propose(self.alternate).get('changes'))
        self.assertFalse(self.replay())

    def test_concentrated_labs_must_balance(self):
        self.packages=[]
        self.add('图形学课群',[(14,'图形学实验课共6课时（15周-17周每周2课时），集中安排2次上，分别是第15周和第17周的星期四下午5-8节')])
        self.replay()
        self.assertFalse(timetable._timetable(self.path).get('changes'))
