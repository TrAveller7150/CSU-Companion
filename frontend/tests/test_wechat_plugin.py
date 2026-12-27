"""Synthetic tests for the built-in WeChat plugin service and launcher boundary.

No real WeChat data, network or model call is used here.
"""

from __future__ import annotations

import http.client
import importlib.util
import json
import sys
import tempfile
import threading
import time
import unittest
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

FRONTEND_DIR = Path(__file__).resolve().parents[1]
CSU_ROOT = FRONTEND_DIR.parent
for path in (FRONTEND_DIR, CSU_ROOT, FRONTEND_DIR / "tests"):
    if str(path) not in sys.path:
        sys.path.insert(0, str(path))

from plugins import PluginError  # noqa: E402
from plugins.wechat import WeChatPlugin  # noqa: E402
from plugins.wechat.engine import EngineError  # noqa: E402
from sources import wechat_bridge as bridge  # noqa: E402
import batch  # noqa: E402
import wechat_import  # noqa: E402
import academic  # noqa: E402


TZ = timezone(timedelta(hours=8))
T = int(datetime(2026, 12, 20, 9, 0, 0, tzinfo=TZ).timestamp())
G1 = "1001@chatroom"
G2 = "2002@chatroom"
ACCOUNT = "wechat-local"


def iso(stamp: int) -> str:
    return datetime.fromtimestamp(stamp, TZ).isoformat(timespec="seconds")


def synthetic_message(message_id: str, message_type: str, content: str, stamp: int) -> dict:
    return {
        "platform": "wechat",
        "conversation_id": G1,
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
        "content_hash": "x" * 64,
    }


def synthetic_snapshot(group_id: str = G1, group_name: str = "合成课程群") -> dict:
    messages = [
        synthetic_message("wechat:g:1", "text", "周五前交实验报告", T + 10),
        synthetic_message("wechat:g:2", "announcement", "群公告：调课到周四", T + 20),
        synthetic_message("wechat:g:3", "system", '"老师"邀请"同学"加入了群聊', T + 30),
        synthetic_message("wechat:g:4", "image", "[图片]", T + 40),
    ]
    for message in messages:
        message["conversation_id"] = group_id
        message["conversation_name"] = group_name
    return {
        "schema": bridge.SNAPSHOT_SCHEMA,
        "generated_at": iso(T + 100),
        "platform": "wechat",
        "account_alias": ACCOUNT,
        "conversation": {"id": group_id, "name": group_name},
        "range": {
            "start": iso(T), "end_exclusive": iso(T + 3600),
            "start_epoch": T, "end_epoch_exclusive": T + 3600,
        },
        "coverage": {"state": "unverified", "scan_complete": True},
        "messages": messages,
    }


class FakeEngine:
    def __init__(self) -> None:
        self.groups = [{"id": G1, "name": "合成课程群"}, {"id": G2, "name": "合成第二群"}]
        self.snapshots: dict[str, dict] = {}
        self.calls: list[tuple] = []
        self.unavailable: EngineError | None = None
        self.available = True
        self.ffmpeg = True
        self.sync_error: EngineError | None = None
        self.activity: dict[str, int] = {}
        self.signature: dict[str, int] = {"version": 1}
        self.decoded_image: Path | None = None

    def probe(self) -> dict:
        if not self.available:
            return {"available": False, "code": "wechat_not_running", "message": "未检测到微信", "hint": "先登录微信。"}
        return {"available": True, "code": "ready", "message": "微信本地数据可用", "hint": ""}

    def ffmpeg_available(self) -> bool:
        return self.ffmpeg

    def list_groups(self, *, force: bool = False) -> list[dict]:
        self.calls.append(("list_groups", force))
        if self.unavailable is not None:
            raise self.unavailable
        return list(self.groups)

    def group_activity(self) -> dict[str, int]:
        return dict(self.activity)

    def source_signature(self) -> dict[str, int]:
        return dict(self.signature)

    def sync_group(self, group_id: str, *, start: int, end: int, media: bool = False, now=None) -> dict:
        self.calls.append(("sync_group", group_id, start, end, media, now))
        if self.sync_error is not None:
            raise self.sync_error
        name = next(item["name"] for item in self.groups if item["id"] == group_id)
        snapshot = synthetic_snapshot(group_id, name)
        if self.decoded_image is not None:
            for message in snapshot["messages"]:
                if message["message_type"] == "image":
                    message["attachments"] = [{
                        "type": "image",
                        "decoded_path": str(self.decoded_image),
                        "decoded_from": "thumbnail",
                    }]
        self.snapshots[group_id] = snapshot
        by_type: dict[str, int] = {}
        for message in snapshot["messages"]:
            by_type[message["message_type"]] = by_type.get(message["message_type"], 0) + 1
        return {
            "groupId": group_id, "groupName": name, "exported": 4, "new": 4, "changed": 0,
            "appended": 4, "byType": by_type, "earliest": iso(T + 10), "latest": iso(T + 40),
            "mediaDecoded": 0, "mediaRequested": media, "range": snapshot["range"],
        }

    def load_snapshot(self, group_id: str) -> dict | None:
        return self.snapshots.get(group_id)

    def close(self) -> None:
        self.calls.append(("close",))


class FakeBatch:
    def __init__(self) -> None:
        self.remembered: list[dict] = []
        self.runs: list[dict] = []
        self.result: dict = {"started": True}

    def remember_groups(self, records) -> None:
        self.remembered.extend(records)

    def handle(self, action: str, body: dict) -> dict:
        self.runs.append({"action": action, "body": json.loads(json.dumps(body))})
        return dict(self.result)


class PluginServiceTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name)
        self.engine = FakeEngine()
        self.batch = FakeBatch()
        self.server = SimpleNamespace(
            academic_db_path=self.root / "academic.sqlite3",
            batch=self.batch,
        )
        self.plugin = WeChatPlugin(
            self.server,
            data_dir=self.root / "wechat_plugin",
            engine=self.engine,
            now=lambda: T + 100,
        )

    def test_status_and_groups_shape(self) -> None:
        status = self.plugin.handle("status", {}, "GET")
        self.assertTrue(status["ok"])
        self.assertEqual(status["apiVersion"], 1)
        self.assertEqual(status["plugin"]["name"], "wechat")
        self.assertTrue(status["available"])
        self.assertFalse(status["busy"])
        self.assertEqual(status["selectedGroupIds"], [])
        self.assertEqual(status["defaults"]["days"], 30)
        self.assertTrue(status["ffmpeg"])

        groups = self.plugin.handle("groups", {}, "GET")
        self.assertTrue(groups["ok"])
        self.assertTrue(groups["available"])
        self.assertEqual({item["id"] for item in groups["groups"]}, {G1, G2})
        self.assertTrue(all(item["selected"] is False for item in groups["groups"]))
        self.assertEqual(groups["groups"][0]["messageCount"], 0)
        refreshed = self.plugin.handle("groups/refresh", {}, "POST")
        self.assertTrue(refreshed["available"])
        self.assertIn(("list_groups", True), self.engine.calls)

        self.engine.available = False
        status = self.plugin.handle("status", {}, "GET")
        self.assertTrue(status["ok"])
        self.assertFalse(status["available"])
        self.assertEqual(status["code"], "wechat_not_running")
        self.assertIn("先登录微信", status["hint"])

    def test_selection_persists_and_is_validated(self) -> None:
        result = self.plugin.handle("selection", {"groupIds": [G2, G1]}, "POST")
        self.assertTrue(result["ok"])
        self.assertEqual(result["selectedGroupIds"], [G2, G1])
        self.assertEqual([g["name"] for g in result["selectedGroups"]], ["合成第二群", "合成课程群"])
        config = json.loads(self.plugin.config_path.read_text(encoding="utf-8"))
        self.assertEqual(config["selected_group_ids"], [G2, G1])
        groups = self.plugin.handle("groups", {}, "GET")
        self.assertEqual({item["id"] for item in groups["groups"] if item["selected"]}, {G1, G2})

        with self.assertRaises(PluginError) as raised:
            self.plugin.handle("selection", {"groupIds": ["nope@chatroom"]}, "POST")
        self.assertEqual(raised.exception.code, "group_not_found")
        with self.assertRaises(PluginError) as raised:
            self.plugin.handle("selection", {"groupIds": ["x"], "extra": 1}, "POST")
        self.assertEqual(raised.exception.code, "invalid_request")

    def test_sync_then_analyze_reuses_batch_contract(self) -> None:
        result = self.plugin.handle("sync", {"groupIds": [G1], "days": 30, "analyze": False}, "POST")
        self.assertTrue(result["ok"])
        self.assertEqual(result["totalNew"], 4)
        self.assertEqual(result["totalExported"], 4)
        group = result["groups"][0]
        self.assertEqual(group["byType"], {"text": 1, "announcement": 1, "system": 1, "image": 1})
        self.assertEqual(group["projectableCount"], 2)
        self.assertEqual(group["range"], synthetic_snapshot()["range"])
        self.assertIsNone(result["analyze"])
        config = json.loads(self.plugin.config_path.read_text(encoding="utf-8"))
        self.assertEqual(config["selected_group_ids"], [G1])
        self.assertEqual(config["groups"][G1]["messageCount"], 4)
        self.assertNotIn("周五前交实验报告", self.plugin.config_path.read_text(encoding="utf-8"))

        analyzed = self.plugin.handle("analyze", {}, "POST")
        self.assertTrue(analyzed["ok"])
        self.assertTrue(analyzed["started"])
        self.assertEqual(analyzed["submitted"], 2)
        self.assertEqual(analyzed["types"], ["announcement", "text"])
        self.assertEqual(len(self.batch.runs), 1)
        call = self.batch.runs[0]
        self.assertEqual(call["action"], "run")
        messages = call["body"]["messages"]
        self.assertEqual([item["text"] for item in messages], ["周五前交实验报告", "群公告：调课到周四"])
        for item in messages:
            self.assertEqual(set(item), {"id", "text", "sentAt", "groupAlias", "accountAlias"})
            self.assertRegex(item["id"], r"^[0-9a-f]{64}$")
            self.assertIs(type(item["sentAt"]), int)
            self.assertEqual(item["accountAlias"], ACCOUNT)
            self.assertEqual(item["groupAlias"], G1)
        self.assertEqual(self.batch.remembered, [
            {"accountAlias": ACCOUNT, "groupAlias": G1, "groupName": "合成课程群"}
        ])

        with_analyze = self.plugin.handle("sync", {"groupIds": [G1], "days": 30, "analyze": True}, "POST")
        self.assertTrue(with_analyze["analyze"]["started"])
        self.assertEqual(len(self.batch.runs), 2)

    def test_analyze_preconditions_and_batch_errors(self) -> None:
        with self.assertRaises(PluginError) as raised:
            self.plugin.handle("analyze", {}, "POST")
        self.assertEqual(raised.exception.code, "no_groups_selected")

        self.plugin.handle("sync", {"groupIds": [G2], "days": 30}, "POST")
        with self.assertRaises(PluginError) as raised:
            self.plugin.handle("analyze", {"groupIds": [G1]}, "POST")
        self.assertEqual(raised.exception.code, "no_snapshot")
        self.assertEqual(raised.exception.http_status, 409)

        self.batch.result = {"error": "batch_busy"}
        with self.assertRaises(PluginError) as raised:
            self.plugin.handle("analyze", {"groupIds": [G2]}, "POST")
        self.assertEqual(raised.exception.code, "batch_busy")
        self.assertEqual(raised.exception.http_status, 409)
        self.assertEqual(len(self.batch.runs), 1)

        self.batch.result = {"started": True}
        analysis = self.plugin.handle("analyze", {"groupIds": [G2], "types": ["text"]}, "POST")
        self.assertEqual(analysis["submitted"], 1)
        self.assertEqual([item["text"] for item in self.batch.runs[-1]["body"]["messages"]],
                         ["周五前交实验报告"])

    def test_sync_validation_and_busy(self) -> None:
        with self.assertRaises(PluginError) as raised:
            self.plugin.handle("sync", {}, "POST")
        self.assertEqual(raised.exception.code, "no_groups_selected")
        with self.assertRaises(PluginError) as raised:
            self.plugin.handle("sync", {"groupIds": [G1], "days": 0}, "POST")
        self.assertEqual(raised.exception.code, "invalid_range")
        with self.assertRaises(PluginError) as raised:
            self.plugin.handle("sync", {"groupIds": [G1], "bogus": 1}, "POST")
        self.assertEqual(raised.exception.code, "invalid_request")
        with self.assertRaises(PluginError) as raised:
            self.plugin.handle("sync", {"groupIds": [G1], "types": ["text", "bogus"]}, "POST")
        self.assertEqual(raised.exception.code, "invalid_request")
        with self.assertRaises(PluginError) as raised:
            self.plugin.handle("sync", {"groupIds": [G1], "media": "yes"}, "POST")
        self.assertEqual(raised.exception.code, "invalid_request")
        with self.assertRaises(PluginError) as raised:
            self.plugin.handle("sync", {"groupIds": [G1], "start": "not-a-date"}, "POST")
        self.assertEqual(raised.exception.code, "invalid_range")

        self.assertTrue(self.plugin._lock.acquire(blocking=False))
        try:
            with self.assertRaises(PluginError) as raised:
                self.plugin.handle("sync", {"groupIds": [G1]}, "POST")
            self.assertEqual(raised.exception.code, "wechat_busy")
            self.assertEqual(raised.exception.http_status, 409)
        finally:
            self.plugin._lock.release()

    def test_methods_and_unknown_actions(self) -> None:
        with self.assertRaises(PluginError) as raised:
            self.plugin.handle("status", {}, "POST")
        self.assertEqual(raised.exception.http_status, 405)
        with self.assertRaises(PluginError) as raised:
            self.plugin.handle("nope", {}, "GET")
        self.assertEqual(raised.exception.http_status, 404)
        with self.assertRaises(PluginError) as raised:
            self.plugin.handle("sync", {"groupIds": [G1]}, "GET")
        self.assertEqual(raised.exception.code, "method_not_allowed")

    def test_sync_partial_error_returns_errors(self) -> None:
        self.engine.sync_error = EngineError("sync_failed", "无法读取微信消息。", hint="模拟失败")
        with self.assertRaises(PluginError) as raised:
            self.plugin.handle("sync", {"groupIds": [G1]}, "POST")
        self.assertEqual(raised.exception.code, "sync_failed")
        self.assertIn("模拟失败", raised.exception.hint)

    def test_sync_persists_saved_store_and_overview_is_qq_style(self) -> None:
        result = self.plugin.handle("sync", {"groupIds": [G1], "days": 30, "analyze": False}, "POST")
        self.assertTrue(result["ok"])
        with closing(academic._connect(self.root / "academic.sqlite3")) as db:
            records = wechat_import.saved(db)
        self.assertEqual(len(records), 1)
        record = records[0]
        self.assertEqual(record["groupId"], G1)
        self.assertEqual(record["accountAlias"], ACCOUNT)
        self.assertEqual(record["name"], "合成课程群")
        self.assertEqual(record["source"], "wechat-local")
        self.assertEqual(record["messageCount"], 4)
        self.assertEqual(record["projectableCount"], 2)
        self.assertEqual([m["text"] for m in record["messages"]],
                         ["周五前交实验报告", "群公告：调课到周四"])

        overview = self.plugin.handle("overview", {}, "GET")
        self.assertTrue(overview["ok"])
        self.assertTrue(overview["online"])
        self.assertEqual(overview["account"]["alias"], ACCOUNT)
        self.assertEqual(len(overview["groups"]), 2)
        group = next(item for item in overview["groups"] if item["groupId"] == G1)
        self.assertTrue(group["synced"])
        self.assertEqual(group["projectableCount"], 2)
        self.assertEqual(group["messageCount"], 4)
        self.assertEqual(overview["synced"][0]["name"], "合成课程群")
        self.assertNotIn("周五前交实验报告", json.dumps(overview, ensure_ascii=False))
        self.assertNotIn("messages", overview["synced"][0])

        # Offline overview keeps saved metadata and the WeChat hint.
        self.engine.available = False
        offline = self.plugin.handle("overview", {}, "GET")
        self.assertTrue(offline["ok"])
        self.assertFalse(offline["online"])
        self.assertIsNone(offline["account"])
        self.assertEqual(offline["groups"], [])
        self.assertEqual(len(offline["synced"]), 1)
        self.assertIn("先登录", offline["hint"])

    def test_group_lists_sort_by_latest_activity(self) -> None:
        self.engine.activity = {G1: T + 10, G2: T + 50}
        groups = self.plugin.handle("groups", {}, "GET")
        self.assertEqual([item["id"] for item in groups["groups"]], [G2, G1])
        self.assertEqual(groups["groups"][0]["lastMessageAt"], T + 50)
        overview = self.plugin.handle("overview", {}, "GET")
        self.assertEqual([item["groupId"] for item in overview["groups"]], [G2, G1])
        self.assertEqual(overview["groups"][0]["lastMessageAt"], T + 50)

    def test_sync_ocr_is_saved_reused_and_selected_for_analysis(self) -> None:
        image = self.root / "ocr-image.png"
        image.write_bytes(b"fake-image-for-mocked-ocr")
        self.engine.decoded_image = image
        import screenshots

        with patch.object(screenshots, "recognize", return_value={"text": "实验报告周五前交"}) as ocr:
            result = self.plugin.handle(
                "sync", {"groupIds": [G1], "media": True, "analyze": False}, "POST"
            )
        self.assertTrue(result["ok"])
        self.assertEqual(ocr.call_count, 1)
        self.assertEqual(result["groups"][0]["ocrTextCount"], 1)
        self.assertEqual(result["groups"][0]["projectableCount"], 3)
        with closing(academic._connect(self.root / "academic.sqlite3")) as db:
            records = wechat_import.saved(db)
        texts = {message["id"]: message["text"] for message in records[0]["messages"]}
        ocr_ids = [identifier for identifier in texts if identifier.startswith("ocr-")]
        self.assertEqual(len(ocr_ids), 1)
        self.assertEqual(texts[ocr_ids[0]], "实验报告周五前交")
        self.assertEqual(records[0]["ocrTextCount"], 1)

        # Re-sync reuses the saved OCR row instead of running recognition again.
        with patch.object(screenshots, "recognize", return_value={"text": "不应重跑"}) as again:
            repeated = self.plugin.handle(
                "sync", {"groupIds": [G1], "media": True, "analyze": False}, "POST"
            )
        self.assertEqual(again.call_count, 0)
        self.assertEqual(repeated["groups"][0]["ocrTextCount"], 1)
        analyzed = self.plugin.handle("analyze", {}, "POST")
        self.assertEqual(analyzed["submitted"], 3)  # 2 text/announcement + 1 OCR
        self.assertEqual([m["text"] for m in self.batch.runs[-1]["body"]["messages"]][-1], "实验报告周五前交")

    def test_auto_poll_syncs_only_when_db_changed_and_preserves_selection(self) -> None:
        self.plugin.handle("sync", {"groupIds": [G1], "days": 30, "analyze": False}, "POST")
        self.plugin.handle("selection", {"groupIds": [G2]}, "POST")
        self.assertEqual(self.plugin._auto_signature, {"version": 1})
        self.engine.signature = {"version": 2}
        state = self.plugin._auto_poll_once()
        self.assertEqual(state["lastStatus"], "success")
        self.assertEqual(state["lastNew"], 4)
        self.assertEqual(self.plugin._config["selected_group_ids"], [G2])
        self.assertEqual(len(self.batch.runs), 1)
        runs = len(self.batch.runs)
        unchanged = self.plugin._auto_poll_once()
        self.assertEqual(unchanged["lastStatus"], "unchanged")
        self.assertEqual(len(self.batch.runs), runs)

    def test_auto_poll_thread_starts_polls_and_stops(self) -> None:
        self.plugin.handle("sync", {"groupIds": [G1], "days": 30, "analyze": False}, "POST")
        self.engine.signature = {"version": 2}
        self.assertTrue(self.plugin.start_auto_poll(interval=1.0))
        try:
            deadline = time.time() + 5
            while time.time() < deadline and not self.batch.runs:
                time.sleep(0.05)
            state = self.plugin.auto_poll_status()
        finally:
            self.plugin.stop_auto_poll()
        self.assertTrue(self.batch.runs)
        self.assertEqual(state["lastStatus"], "success")
        self.assertTrue(state["running"])
        self.assertFalse(self.plugin.auto_poll_status()["running"])


class BatchGroupMetadataTests(unittest.TestCase):
    """The plugin registers WeChat group names through the existing memory API."""

    def test_registered_group_gets_course_context_for_extra_messages(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "academic.sqlite3"
            server = Mock(academic_db_path=db_path)
            server.qq_service.bootstrap.return_value = {"packages": []}
            server.llama_supervisor.ensure_started.return_value = (True, None)
            instance = batch.Batch(server)
            with closing(instance.connect()) as db, db:
                db.execute("CREATE TABLE timetable (id INTEGER PRIMARY KEY, content TEXT)")
                db.execute(
                    "INSERT INTO timetable VALUES (1, ?)",
                    (json.dumps({
                        "firstMonday": "2026-09-07",
                        "courses": [{"course": "分布式与云计算"}],
                    }, ensure_ascii=False),),
                )
            instance.remember_groups([{
                "accountAlias": ACCOUNT, "groupAlias": G1, "groupName": "分布式与云计算2026",
            }])
            with closing(instance.connect()) as db:
                table = {"firstMonday": "2026-09-07", "courses": [{"course": "分布式与云计算"}]}
                self.assertEqual(
                    instance.group_metadata(db, table, (ACCOUNT, G1)),
                    ("课程群", "分布式与云计算"),
                )
                self.assertEqual(
                    instance.group_metadata(db, table, (ACCOUNT, "unknown@chatroom")),
                    ("其他群", ""),
                )


class SavedWeChatStoreTests(unittest.TestCase):
    """Real reading and old plaintext snapshots share one projectable store."""

    def test_snapshot_selection_merges_with_real_saved_messages(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            db_path = root / "academic.sqlite3"
            folder = root / "wechat-import"
            folder.mkdir()
            (folder / "snapshot-x.json").write_text(
                json.dumps(synthetic_snapshot(G1), ensure_ascii=False), encoding="utf-8"
            )
            extra = {
                "id": "wechat:g:99", "text": "另一条旧文本", "sentAt": T + 5,
                "groupAlias": G1, "accountAlias": ACCOUNT,
            }
            wechat_import.merge_saved(db_path, [{
                "groupId": G1, "accountAlias": ACCOUNT, "name": "合成课程群",
                "messages": [extra], "messageCount": 9, "lastSyncAt": T + 200,
                "source": "wechat-local",
            }])

            class StoreBatch:
                server = SimpleNamespace(academic_db_path=db_path)

                @staticmethod
                def connect():
                    return academic._connect(db_path)

            batch = StoreBatch()
            preview = wechat_import.preview(batch, False)
            self.assertEqual(preview["imported"], ["合成课程群"])
            self.assertEqual(preview["saved"][0]["projectableCount"], 1)
            candidate = next(item for item in preview["groups"] if item["groupId"] == G1)
            selected = json.loads(wechat_import.selection(db_path, [candidate["id"]]))
            self.assertEqual(len(selected), 1)
            self.assertEqual(selected[0]["projectableCount"], 3)
            self.assertEqual(selected[0]["messageCount"], 9)
            self.assertEqual(
                {message["text"] for message in selected[0]["messages"]},
                {"周五前交实验报告", "群公告：调课到周四", "另一条旧文本"},
            )
            # school.setup persists the JSON returned by selection; mirror that here.
            wechat_import.merge_saved(db_path, selected)
            self.assertEqual(wechat_import.search(batch, {"query": "旧文本"})["total"], 1)
            self.assertEqual(wechat_import.search(batch, {"query": "实验"})["total"], 1)
            self.assertEqual(wechat_import.preview(batch, True)["imported"], ["合成课程群"])


class DummyPlugin:
    def __init__(self) -> None:
        self.calls: list[tuple[str, dict, str]] = []
        self.closed = False

    def handle(self, action: str, body: dict, method: str) -> dict:
        self.calls.append((action, body, method))
        if action == "fixed":
            return {"ok": True, "apiVersion": 1, "echo": body}
        if action == "fail":
            raise PluginError("demo_code", "演示失败", http_status=409, hint="演示提示")
        if action == "wrong_method":
            raise PluginError("method_not_allowed", "该接口仅接受 POST。", http_status=405)
        raise PluginError("not_found", "未找到。", http_status=404)

    def close(self) -> None:
        self.closed = True


class DummyQqService:
    def bootstrap(self) -> dict:
        return {"ok": True, "apiVersion": 1, "packages": [], "synced": []}

    def overview(self) -> dict:
        return {"ok": True, "apiVersion": 1, "online": False, "account": None,
                "groups": [], "synced": []}


class LauncherPluginRoutingTests(unittest.TestCase):
    def setUp(self) -> None:
        spec = importlib.util.spec_from_file_location(
            "csu_launcher_wechat_plugin_test", FRONTEND_DIR / "launcher.py"
        )
        assert spec is not None and spec.loader is not None
        self.launcher = importlib.util.module_from_spec(spec)
        sys.modules[spec.name] = self.launcher
        spec.loader.exec_module(self.launcher)
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        base = Path(self._tmp.name)
        self.dist = base / "dist"
        self.dist.mkdir()
        (self.dist / "index.html").write_text("<html></html>", encoding="utf-8")
        exports = base / "exports"
        exports.mkdir()
        self.db_path = base / "academic.sqlite3"
        self.plugin = DummyPlugin()
        self.server, self.token = self.launcher.create_server(
            self.dist,
            exports,
            snapshot_payload={"available": False, "source": None},
            qq_service=DummyQqService(),
            academic_db_path=self.db_path,
            plugins={"wechat": self.plugin},
        )
        self.thread = threading.Thread(
            target=self.server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True
        )
        self.thread.start()
        self.addCleanup(self._stop)

    def _stop(self) -> None:
        self.server.shutdown()
        self.thread.join(timeout=3)
        self.server.server_close()
        self.assertTrue(self.plugin.closed)

    def request(self, method: str, action: str, body: bytes | None = None,
                *, content_type: str | None = "application/json") -> tuple[int, dict]:
        connection = http.client.HTTPConnection("127.0.0.1", self.server.port, timeout=5)
        try:
            headers = {"Content-Type": content_type} if content_type else {}
            connection.request(method, f"/api/{self.token}/{action}", body=body, headers=headers)
            response = connection.getresponse()
            payload = json.loads(response.read().decode("utf-8"))
            return response.status, payload
        finally:
            connection.close()

    def test_plugin_route_get_and_post_and_errors(self) -> None:
        status, payload = self.request("GET", "wechat/fixed")
        self.assertEqual(status, 200)
        self.assertEqual(payload, {"ok": True, "apiVersion": 1, "echo": {}})
        self.assertEqual(self.plugin.calls[-1], ("fixed", {}, "GET"))

        status, payload = self.request("POST", "wechat/fixed", b'{"x":1}')
        self.assertEqual(status, 200)
        self.assertEqual(payload["echo"], {"x": 1})
        self.assertEqual(self.plugin.calls[-1], ("fixed", {"x": 1}, "POST"))

        status, payload = self.request("POST", "wechat/fail", b"{}")
        self.assertEqual(status, 409)
        self.assertEqual((payload["code"], payload["hint"]), ("demo_code", "演示提示"))

        status, payload = self.request("GET", "wechat/missing")
        self.assertEqual(status, 404)
        self.assertEqual(payload["code"], "not_found")

        status, payload = self.request("POST", "wechat/wrong_method", b"{}")
        self.assertEqual(status, 405)
        self.assertEqual(payload["code"], "method_not_allowed")

    def test_plugin_route_rejects_bad_transport(self) -> None:
        status, payload = self.request("POST", "wechat/fixed", b'{"x":1}', content_type="text/plain")
        self.assertEqual(status, 415)
        self.assertEqual(payload["code"], "invalid_content_type")
        status, payload = self.request("POST", "wechat/fixed", b"not-json")
        self.assertEqual(status, 400)
        self.assertEqual(payload["code"], "invalid_json")
        status, payload = self.request("POST", "wechat/fixed", b"[]")
        self.assertEqual(status, 400)
        self.assertEqual(payload["code"], "invalid_json")

        calls_before = len(self.plugin.calls)
        status, payload = self.request("GET", "qq/overview")
        self.assertEqual(status, 200)
        self.assertEqual(payload["online"], False)
        self.assertEqual(len(self.plugin.calls), calls_before)  # QQ route not routed to plugin
        status, payload = self.request("GET", "unknown/action")
        self.assertEqual((status, payload["code"]), (404, "not_found"))

    def test_unknown_plugin_host_is_still_rejected_without_plugin(self) -> None:
        spec = importlib.util.spec_from_file_location(
            "csu_launcher_wechat_no_plugin_test", FRONTEND_DIR / "launcher.py"
        )
        assert spec is not None and spec.loader is not None
        launcher = importlib.util.module_from_spec(spec)
        sys.modules[spec.name] = launcher
        spec.loader.exec_module(launcher)
        server, token = launcher.create_server(
            self.dist,
            Path(self._tmp.name) / "exports2",
            snapshot_payload={"available": False, "source": None},
            academic_db_path=Path(self._tmp.name) / "other.sqlite3",
            plugins={},
        )
        thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        thread.start()
        try:
            connection = http.client.HTTPConnection("127.0.0.1", server.port, timeout=5)
            connection.request("GET", f"/api/{token}/wechat/status")
            response = connection.getresponse()
            payload = json.loads(response.read().decode("utf-8"))
            connection.close()
            self.assertEqual(response.status, 404)
            self.assertEqual(payload["code"], "not_found")
        finally:
            server.shutdown()
            thread.join(timeout=3)
            server.server_close()


if __name__ == "__main__":
    unittest.main()
