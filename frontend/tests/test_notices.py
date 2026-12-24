import json
import tempfile
import unittest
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


class NoticeTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name)/'db'
        self.b = batch.Batch(SimpleNamespace(academic_db_path=self.path))
        self.b.server.llama_supervisor=SimpleNamespace(ensure_started=lambda:(True,None))
        self.b.server.qq_service = SimpleNamespace(bootstrap=lambda: {'packages': []})
        self.sent = int(datetime(2026,12,9,18,7,tzinfo=academic.BEIJING).timestamp())
        timetable._timetable(self.path,dict(firstMonday='2026-09-07', courses=[dict(course='物理')]))

    def row(self, text, n=0, group='g'):
        return dict(id=str(n),accountAlias='a',groupAlias=group,text=text,sentAt=self.sent+n)

    def run_batch(self, rows):
        self.b.lock.acquire()
        self.b.run(rows)
        self.assertNotIn('problem',self.b.progress)

    def test_file_only(self):
        rows=[self.row('[文件]'+name,i) for i,name in enumerate(['实验3指导书.docx','考试签到表.xls','11组作业.pdf','课件.pptx'])]
        with patch('academic._post_json') as post:
            self.run_batch(rows)
            post.assert_not_called()
        self.assertEqual(self.b.progress['done'],4)
        inbox.apply(self.b,rows,[dict(ids=[0],kind='lab',course='物理',title='实验')])
        self.assertFalse(self.b.status()['pending'])
        self.assertFalse(memory.file_only('[文件]指导书.pdf\n请于明天提交报告'))

    def test_local_context(self):
        rows=[self.row('物理课安排'),self.row('明天下午',1),self.row('另一群',2,'h'),self.row('另一天',86400)]
        with patch('academic._post_json',return_value={}) as post, patch('academic._parse_model_content',return_value={'kind':'other'}):
            self.run_batch(rows[:1])
            self.run_batch(rows)
            payload=json.loads(post.call_args_list[1].args[1]['messages'][1]['content'])
            self.assertIn('物理课安排',str(payload))
            self.assertNotIn('另一',str(payload))
        self.assertEqual([len(b) for b in memory.blocks([rows[0],rows[1],rows[3]])],[2,1])

    def test_multiple_sessions(self):
        m=self.row('物理实验课共8课时（15周-18周每周2课时），集中安排2次上，分别是第15周和第17周的星期四下午5-8节，地点教学楼')
        with patch('academic.handle',return_value={'draft':dict(course='物理',kind='lab',title='实验课',deadline='')}):
            self.run_batch([m])
            self.run_batch([m])
        tasks=academic._handle_list({},self.path)['tasks']
        self.assertEqual(sorted((t['slot']['date'],t['slot']['start'],t['slot']['end']) for t in tasks),[('2026-12-17',5,8),('2026-12-31',5,8)])
        self.assertFalse(self.b.status()['pending'])

    def test_evening_without_model(self):
        with patch('academic._post_json') as post:
            self.run_batch([self.row('大家注意晚上的物理实验课')])
            post.assert_not_called()
        task,=academic._handle_list({},self.path)['tasks']
        self.assertEqual(task['slot'],dict(date='2026-12-09',start=9,end=10,replaces=''))

    def test_shared_pause(self):
        other=batch.Batch(self.b.server)
        self.b.handle('pause',{})
        self.assertTrue(other.status()['paused'])
        self.assertEqual(other.handle('run',{}),{'error':'batch_paused'})

    def test_ocr_followup(self):
        now=datetime.now(academic.BEIJING)
        day=now.date()+timedelta(days=2)
        text=f'物理 请通知大家于{day.month}月{day.day}日前提\n交实验报告。\n对于没提交的请登记，后续不需要大家去催'
        item=dict(message=dict(self.row(text),id='ocr-x',sentAt=int(now.timestamp())),draft=dict(course='物理',kind='homework',title='提交实验报告',deadline=day.isoformat()))
        self.assertTrue(questions.automatic(item,{},None))
        item['message']['text']=text.replace('大家','仅限组长')
        self.assertFalse(questions.automatic(item,{},None))
