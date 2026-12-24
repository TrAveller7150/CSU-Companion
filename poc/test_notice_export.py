"""Synthetic fixtures only. Run with the workspace nh-venv."""
import json
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

from notice_export import Batch, epoch, HistoryClient
from unittest.mock import Mock
from noticehub.infrastructure.sqlite.store import Store
from tests.test_catchup import history_message

T = epoch("2026-12-18T08:00:00+08:00")


def batch(platform="qq"):
    return Batch(platform, "demo", "g1", T, T+60)


class ExportTest(unittest.TestCase):
    def test_wechat_jsonl(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "sample.jsonl"
            header = dict(_type="header", meta=dict(type="group", platform="wechat", groupId="g1"))
            rows = [header, dict(_type="member")]
            rows += [dict(_type="message", type=0, content="实验延期", timestamp=T+i,
                          platformMessageId=str(i)) for i in (-1, 0, 59, 60, 59)]
            rows.append(dict(_type="message", type=1, timestamp=T))

            def write():
                path.write_text("\n".join(map(json.dumps, rows)), encoding="utf-8-sig")

            write()
            b = batch("wechat")
            b.chatlab(path)
            b.chatlab(path)
            self.assertEqual(sorted(m["sentAt"] for m in b.rows.values()), [T, T+59])
            for field, invalid in [("platformMessageId", ""), ("timestamp", T*1000)]:
                rows.append(dict(rows[3], **{field: invalid}))
                write()
                with self.assertRaises(ValueError):
                    b.chatlab(path)
                rows.pop()
            header["meta"]["groupId"] = "g2"
            write()
            with self.assertRaises(ValueError):
                b.chatlab(path)

    def test_forward_beijing(self):
        from unittest.mock import patch
        from datetime import datetime, timezone
        class UTCClock(datetime):
            @classmethod
            def fromtimestamp(cls, ts, tz=None):
                return datetime.fromtimestamp(ts,tz or timezone.utc)
        c = HistoryClient('http://127.0.0.1')
        c.batch = batch()
        child = dict(time=T-60,raw_message='上机通知')
        segment = dict(type='forward',data=dict(id='abc',content=[child]))
        with patch('notice_export.datetime',UTCClock):
            c.expand_forwards([dict(time=T,message_id='p',group_id='g1',message=[segment])])
        row, = c.batch.rows.values()
        self.assertEqual(row['text'],'【转发 · 2026-12-18 07:59】上机通知')
        self.assertEqual(row['sentAt'],T)

    def test_forwards(self):
        c = HistoryClient('http://127.0.0.1')
        c.batch = batch()
        c.call = Mock(return_value={'data':{'messages':[{'message':[{'type':'text','data':{'text':'期末考试'}}]}]}})
        m = dict(time=T, message_id='p', group_id='g1', message=[dict(type='forward', data={'id':'r'})])
        c.expand_forwards([dict(m,time=T-1),dict(m,group_id='g2')])
        c.call.assert_not_called()
        c.expand_forwards([m,m])
        row, = c.batch.rows.values()
        self.assertIn('期末考试',row['text'])
        c.call.side_effect = RuntimeError()
        c.expand_forwards([m])
        self.assertEqual(len(c.batch.rows),1)

    def test_image_scope_and_replay(self):
        c = HistoryClient('http://127.0.0.1')
        c.batch = batch()
        img = lambda name: dict(type='image',data=dict(file=name))
        m = dict(time=T,group_id='g1',message=[img('a.jpg'),img('../private.png'),
                 dict(type='forward',data=dict(id='r',content=[dict(message=[img('b.png')])]))])
        c.expand_forwards([dict(m,time=T-1),dict(m,group_id='g2')])
        self.assertFalse(c.batch.images)
        c.expand_forwards([m,m])
        self.assertEqual(c.batch.images,{'a.jpg':T,'b.png':T})
        self.assertNotIn('images',c.batch.package('g'))

    def test_http(self):
        calls = []

        def msg(i, **kwargs):
            return history_message(str(i), time=T+i, message_seq=i+50, **kwargs)

        pages = [[msg(60), msg(59, text="作业延期到周五"), msg(10, group="g2"),
                  msg(8, user="999"), msg(5, message_type="private"), msg(3)],
                 [msg(3), msg(0), msg(-1)]]

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                calls.append((self.path, json.loads(self.rfile.read(int(self.headers["Content-Length"])))))
                data = {"data": {"messages": pages.pop(0)}} if pages else {"retcode": 500}
                self.send_response(200)
                self.end_headers()
                self.wfile.write(json.dumps(data).encode())

        with HTTPServer(("127.0.0.1", 0), Handler) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                b = batch()
                self.assertEqual(b.fetch(server.server_port), 9)
                self.assertEqual([c[1].get("message_seq") for c in calls], [None, 53])
                self.assertTrue(all(c[1]["reverse_order"] and c[1]["count"] == 50 for c in calls))
                self.assertTrue(all(c[0] == "/get_group_msg_history" and c[1]["group_id"] == "g1" for c in calls))
                self.assertEqual([r["sentAt"]-T for r in b.package("demo")["messages"]], [0, 3, 59])
                with self.assertRaises(RuntimeError):
                    batch().fetch(server.server_port)
            finally:
                server.shutdown()
                thread.join()

    def test_snapshot(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "test.db"
            store = Store(path)
            for source in ("wechat", "onebot", "onebot-catchup", "qqbot"):
                for i in (-1, 0, 59, 60):
                    store.insert_message(msg_id=f"{source}:{i}", source=source, group_id="g1",
                                         sender_name="PRIVATE", ts=T+i, content="实验报告📚")
            store.insert_message(msg_id="other", source="wechat", group_id="g2", ts=T, content="PRIVATE")
            for platform, expected in [("qq", 4), ("wechat", 2)]:
                b = batch(platform)
                b.snapshot(path)
                b.snapshot(path)
                self.assertEqual(len(b.rows), expected)
                self.assertNotIn("PRIVATE", json.dumps(b.package("demo")))

    def test_validation(self):
        with self.assertRaises(ValueError):
            epoch("2026-12-18T08:00:00")
        with self.assertRaises(ValueError):
            Batch("qq", "demo", "g1", T, T)
        b = batch()
        b.insert_message(msg_id="1", group_id="g1", ts="2026-12-18T08:00:00+08:00", content="A")
        with self.assertRaises(ValueError):
            b.insert_message(msg_id="1", group_id="g1", ts="2026-12-18T08:00:00+08:00", content="B")


if __name__ == "__main__":
    unittest.main()
