"""Only synthetic plaintext from Notice Hub's own test fixtures."""
import tempfile
import unittest
from pathlib import Path

from sources.notice_export import Batch, epoch
from noticehub.infrastructure.sqlite.store import Store
from noticehub.receivers import wechat_receiver
from tests.test_wechat_receiver import GROUP, GROUP_OTHER, build_message_db


class WechatFeedTest(unittest.TestCase):
    def test_history_live_late_and_reopen(self):
        start = epoch("2026-12-01T00:00:00+08:00")
        batch = Batch("wechat","demo",GROUP,start,start+86400)
        messages = [(1,1,1,start-1,"范围外"),(2,1,1,start,"历史")]
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)/"hub.sqlite3"
            store = Store(path)
            store.insert_message(msg_id="outside",group_id=GROUP_OTHER,ts=start,content="其他群",source="wechat")
            cursor = {}
            for expected in [1,2,0]:
                updates = {}
                records = wechat_receiver.read_messages_from_db(
                    build_message_db(GROUP,messages),{GROUP},{GROUP:"合成课程群"},
                    since_ts=start-1,since_rowids=cursor,rowid_updates=updates)
                for record in records:
                    store.insert_message(**record)
                cursor = updates
                self.assertEqual(batch.refresh_wechat(path),expected)
                if len(messages)==2:
                    messages.extend([(3,1,1,start+30,"新消息"),(4,1,1,start+10,"迟到"),(5,1,1,start+86400,"次日")])
            self.assertEqual([m["text"] for m in batch.package("demo")["messages"]],["历史","迟到","新消息"])
            fresh = Batch("wechat","demo",GROUP,start,start+86400)
            self.assertEqual(fresh.refresh_wechat(path),3)
            self.assertEqual(fresh.rows,batch.rows)
