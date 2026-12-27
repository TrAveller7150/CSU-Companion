"""Offline tests for the WeChat -> CSU academic/run projection bridge."""

from __future__ import annotations

import json
import sqlite3
import sys
import tempfile
import threading
import unittest
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "frontend"))

import academic  # noqa: E402
import batch  # noqa: E402
import wechat_bridge as bridge  # noqa: E402


TZ = timezone(timedelta(hours=8))
T = int(datetime(2026, 12, 20, 9, 0, 0, tzinfo=TZ).timestamp())
GROUP = "424242@chatroom"


def iso(stamp: int) -> str:
    return datetime.fromtimestamp(stamp, TZ).isoformat(timespec="seconds")


def message(
    message_id: str,
    message_type: str,
    content: str,
    stamp: int,
    **extra,
) -> dict:
    return {
        "platform": "wechat",
        "conversation_id": GROUP,
        "conversation_name": "合成课程群",
        "message_id": message_id,
        "sender_id": "wxid_teacher",
        "sender_name": "老师",
        "timestamp": iso(stamp),
        "message_type": message_type,
        "content": content,
        "attachments": [],
        "forwarded_messages": [],
        "quoted_message": None,
        **extra,
    }


def snapshot() -> dict:
    return {
        "schema": bridge.SNAPSHOT_SCHEMA,
        "generated_at": iso(T + 100),
        "platform": "wechat",
        "account_alias": "wechat-local",
        "conversation": {"id": GROUP, "name": "合成课程群"},
        "range": {
            "start": iso(T),
            "end_exclusive": iso(T + 3600),
            "start_epoch": T,
            "end_epoch_exclusive": T + 3600,
        },
        "coverage": {"state": "unverified"},
        "messages": [
            message("wechat:g:1", "text", "周五前交实验报告", T + 10),
            message("wechat:g:2", "announcement", "群公告：调课到周四", T + 20),
            message("wechat:g:3", "system", '"老师"邀请"同学"加入了群聊', T + 30),
            message("wechat:g:4", "image", "[图片]", T + 40),
            message("wechat:g:5", "file", "[文件] 实验指导书.pdf", T + 50),
            message("wechat:g:6", "text", "   ", T + 60),
            message("wechat:g:7", "forward", "[合并转发] 聊天记录", T + 70),
            message("wechat:g:8", "text", "收到", T + 80),
        ],
    }


class ProjectionTests(unittest.TestCase):
    def test_default_projection_is_exact_run_contract(self):
        projected, stats = bridge.project_messages(
            snapshot()["messages"],
            account_alias="wechat-local",
            group_alias=GROUP,
            include_types=bridge.parse_types("text,announcement"),
            conversation_id=GROUP,
        )
        self.assertEqual(stats["projected"], 3)
        self.assertEqual(stats["input_by_type"]["system"], 1)
        self.assertEqual([item["text"] for item in projected], ["周五前交实验报告", "群公告：调课到周四", "收到"])
        for item in projected:
            self.assertEqual(set(item), {"id", "text", "sentAt", "groupAlias", "accountAlias"})
            self.assertRegex(item["id"], r"^[0-9a-f]{64}$")
            self.assertIs(type(item["sentAt"]), int)
            self.assertEqual(item["groupAlias"], GROUP)
            self.assertEqual(item["accountAlias"], "wechat-local")
            normalized = academic._message_from(item)
            self.assertEqual(set(normalized), {"id", "text", "sentAt", "groupAlias", "accountAlias"})
        self.assertEqual(projected[0]["sentAt"], T + 10)
        self.assertNotIn("附件", json.dumps(projected, ensure_ascii=False))

    def test_projection_is_stable_and_order_independent(self):
        messages = snapshot()["messages"]
        first, _ = bridge.project_messages(
            messages, account_alias="a", group_alias="g",
            include_types={"text", "announcement"}, conversation_id=GROUP,
        )
        second, _ = bridge.project_messages(
            list(reversed(messages)), account_alias="a", group_alias="g",
            include_types={"text", "announcement"}, conversation_id=GROUP,
        )
        self.assertEqual(first, second)
        self.assertEqual(len({item["id"] for item in first}), len(first))
        other, _ = bridge.project_messages(
            messages, account_alias="b", group_alias="g",
            include_types={"text", "announcement"}, conversation_id=GROUP,
        )
        self.assertFalse({item["id"] for item in first} & {item["id"] for item in other})

    def test_other_types_can_be_selected(self):
        projected, stats = bridge.project_messages(
            snapshot()["messages"],
            account_alias="a", group_alias="g",
            include_types={"file", "forward"}, conversation_id=GROUP,
        )
        self.assertEqual([item["text"] for item in projected], [
            "[文件] 实验指导书.pdf", "[合并转发] 聊天记录",
        ])
        self.assertEqual(stats["projected"], 2)

    def test_duplicate_id_same_content_is_deduplicated_conflict_is_rejected(self):
        duplicated = snapshot()["messages"] + [snapshot()["messages"][0]]
        projected, _ = bridge.project_messages(
            duplicated, account_alias="a", group_alias="g",
            include_types={"text"}, conversation_id=GROUP,
        )
        self.assertEqual([item["text"] for item in projected], ["周五前交实验报告", "收到"])
        conflicting = duplicated + [message("wechat:g:1", "text", "被更正过的正文", T + 90)]
        with self.assertRaises(bridge.BridgeError):
            bridge.project_messages(
                conflicting, account_alias="a", group_alias="g",
                include_types={"text"}, conversation_id=GROUP,
            )

    def test_snapshot_and_jsonl_loaders(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            snap_path = base / "snapshot.json"
            snap_path.write_text(json.dumps(snapshot(), ensure_ascii=False), encoding="utf-8")
            loaded, source, kind = bridge.load_messages(snap_path)
            self.assertEqual(kind, "snapshot")
            self.assertEqual(source["kind"], "snapshot")
            self.assertEqual(loaded["account_alias"], "wechat-local")
            self.assertEqual(loaded["conversation_id"], GROUP)
            self.assertEqual(len(loaded["messages"]), 8)

            feed_path = base / "new.jsonl"
            feed_path.write_text(
                "\n".join(json.dumps(item, ensure_ascii=False) for item in snapshot()["messages"][:3]),
                encoding="utf-8",
            )
            loaded, source, kind = bridge.load_messages(feed_path)
            self.assertEqual(kind, "jsonl")
            self.assertEqual(source["kind"], "jsonl")
            self.assertEqual(loaded["conversation_id"], GROUP)
            self.assertEqual(loaded["account_alias"], "")
            with self.assertRaises(bridge.BridgeError):
                bridge.project_messages(
                    loaded["messages"], account_alias="", group_alias="", include_types={"text"},
                    conversation_id=GROUP,
                )

            single = base / "single.jsonl"
            single.write_text(json.dumps(snapshot()["messages"][0], ensure_ascii=False), encoding="utf-8")
            loaded, _source, kind = bridge.load_messages(single)
            self.assertEqual(kind, "jsonl")
            self.assertEqual(len(loaded["messages"]), 1)

    def test_snapshot_validation_rejects_bad_ranges_and_shapes(self):
        bad = snapshot()
        bad["messages"][0]["timestamp"] = iso(T - 1)
        with self.assertRaises(bridge.BridgeError):
            bridge._load_snapshot(bad)
        bad = snapshot()
        bad["platform"] = "qq"
        with self.assertRaises(bridge.BridgeError):
            bridge._load_snapshot(bad)
        bad = snapshot()
        del bad["messages"][0]["content"]
        with self.assertRaises(bridge.BridgeError):
            bridge._load_snapshot(bad)
        bad = snapshot()
        bad["messages"][0]["conversation_id"] = "another@chatroom"
        with self.assertRaises(bridge.BridgeError):
            bridge._load_snapshot(bad)
        with self.assertRaises(bridge.BridgeError):
            bridge.parse_types("text,nope")

    def test_jsonl_correction_keeps_latest_version(self):
        old = message("wechat:g:1", "text", "旧正文", T + 10)
        new = message("wechat:g:1", "text", "更正后的正文", T + 20)
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.jsonl"
            path.write_text(
                "\n".join(json.dumps(item, ensure_ascii=False) for item in (old, new)),
                encoding="utf-8",
            )
            loaded, _source, kind = bridge.load_messages(path)
            self.assertEqual(kind, "jsonl")
            self.assertEqual(len(loaded["messages"]), 1)
            self.assertEqual(loaded["messages"][0]["content"], "更正后的正文")
            projected, _ = bridge.project_messages(
                loaded["messages"], account_alias="wechat-local", group_alias=GROUP,
                include_types={"text"}, conversation_id=GROUP,
            )
            self.assertEqual([item["text"] for item in projected], ["更正后的正文"])

    def test_jsonl_preserves_custom_account_alias(self):
        messages = [message("wechat:g:1", "text", "周五交实验报告", T + 10)]
        messages[0]["account_alias"] = "wechat-student-2"
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.jsonl"
            path.write_text("\n".join(json.dumps(item, ensure_ascii=False) for item in messages),
                            encoding="utf-8")
            loaded, _source, _kind = bridge.load_messages(path)
            self.assertEqual(loaded["account_alias"], "wechat-student-2")
            projected, _ = bridge.project_messages(
                loaded["messages"], account_alias=loaded["account_alias"], group_alias=GROUP,
                include_types={"text"}, conversation_id=GROUP,
            )
            self.assertEqual(projected[0]["accountAlias"], "wechat-student-2")

    def test_cli_dry_run_writes_projection_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            source = base / "snapshot.json"
            out = base / "projection.json"
            source.write_text(json.dumps(snapshot(), ensure_ascii=False), encoding="utf-8")
            self.assertEqual(bridge.main(["--input", str(source), "--out", str(out)]), 0)
            payload = json.loads(out.read_text(encoding="utf-8"))
            self.assertEqual(list(payload), ["messages"])
            self.assertEqual(len(payload["messages"]), 3)
            self.assertEqual(set(payload["messages"][0]), {"id", "text", "sentAt", "groupAlias", "accountAlias"})


class PostTests(unittest.TestCase):
    def test_post_to_local_http_contract(self):
        captured: list[dict] = []

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                captured.append({
                    "path": self.path,
                    "content_type": self.headers.get("Content-Type"),
                    "body": json.loads(self.rfile.read(length)),
                })
                response = b'{"started":true}'
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(response)))
                self.end_headers()
                self.wfile.write(response)

            def log_message(self, *_args):
                pass

        server = HTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            projected, _ = bridge.project_messages(
                snapshot()["messages"], account_alias="a", group_alias="g",
                include_types={"text", "announcement"}, conversation_id=GROUP,
            )
            reply = bridge.post_projection(
                f"http://127.0.0.1:{server.server_port}", "test-token", projected, timeout=5
            )
        finally:
            server.shutdown()
            server.server_close()
            thread.join(2)
        self.assertEqual(reply, {"started": True})
        self.assertEqual(len(captured), 1)
        self.assertEqual(captured[0]["path"], "/api/test-token/academic/run")
        self.assertEqual(captured[0]["content_type"], "application/json")
        self.assertEqual(captured[0]["body"]["messages"], projected)

    def test_post_rejects_error_response(self):
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                response = b'{"error":"batch_busy"}'
                self.send_response(200)
                self.send_header("Content-Length", str(len(response)))
                self.end_headers()
                self.wfile.write(response)

            def log_message(self, *_args):
                pass

        server = HTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with self.assertRaises(bridge.BridgeError) as raised:
                bridge.post_projection(f"http://127.0.0.1:{server.server_port}", "tok", [{"id": "x"}])
            self.assertNotIn("tok", str(raised.exception))
        finally:
            server.shutdown()
            server.server_close()
            thread.join(2)


class ExistingBatchIntegrationTests(unittest.TestCase):
    """Feed the projection into the real existing Batch queue with model calls stubbed."""

    def test_batch_accepts_projection_and_dedupes_second_run_without_model(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "academic.sqlite3"
            server = Mock(academic_db_path=db_path)
            server.qq_service.bootstrap.return_value = {"packages": []}
            server.llama_supervisor.ensure_started.return_value = (True, None)
            queue = batch.Batch(server)
            projected, _ = bridge.project_messages(
                snapshot()["messages"], account_alias="wechat-local", group_alias=GROUP,
                include_types={"text", "announcement"}, conversation_id=GROUP,
            )
            config = {"baseUrl": "https://example.invalid/v1", "model": "test", "apiKey": "test"}

            def wait():
                self.assertTrue(queue.lock.acquire(timeout=5))
                queue.lock.release()

            with patch.object(queue, "config", return_value=config), \
                    patch.object(batch.academic, "handle", return_value={"draft": {"kind": "other"}}) as model:
                self.assertTrue(queue.handle("run", {"messages": projected})["started"])
                wait()
                self.assertEqual(model.call_count, 3)
                self.assertEqual((queue.progress["done"], queue.progress["total"]), (3, 3))

                self.assertTrue(queue.handle("run", {"messages": projected})["started"])
                wait()
                self.assertEqual(model.call_count, 3)
                self.assertEqual((queue.progress["done"], queue.progress["total"]), (0, 0))

            connection = sqlite3.connect(db_path)
            try:
                rows = connection.execute("SELECT account, grp, mid, result FROM analysis ORDER BY mid").fetchall()
            finally:
                connection.close()
            self.assertEqual(len(rows), 3)
            self.assertTrue(all(row[0] == "wechat-local" and row[1] == GROUP for row in rows))
            self.assertTrue(all(row[3] is None for row in rows))
            self.assertEqual(server.qq_service.bootstrap.call_count, 2)
            self.assertEqual(server.qq_service.sync_group.call_count, 0)


if __name__ == "__main__":
    unittest.main()
