"""QQ 同步测试：仅使用临时库、合成数据和本地假对象，不联网、不读取真实配置。"""

from __future__ import annotations

import contextlib
import hashlib
import importlib.util
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

FRONTEND_DIR = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("csu_qq_sync", FRONTEND_DIR / "qq_sync.py")
assert SPEC is not None and SPEC.loader is not None
qq_sync = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = qq_sync
SPEC.loader.exec_module(qq_sync)


def msg_id(label: str) -> str:
    return hashlib.sha256(label.encode("utf-8")).hexdigest()


def message(label: str, sent_at: int, text: str = "") -> dict:
    return {"id": msg_id(label), "sentAt": sent_at, "text": text or f"消息 {label}"}


@contextlib.contextmanager
def _noop_env_token(_token: str):
    yield


class FakeOneBot:
    def recent_group_times(self, token: str) -> dict:
        return {}

    def __init__(self) -> None:
        self.tokens: list[str] = []

    def get_login_info(self, token: str) -> dict:
        self.tokens.append(token)
        return {"id": "10001", "nickname": "测试账号"}

    def get_group_list(self, token: str) -> list[dict]:
        self.tokens.append(token)
        return [
            {
                "groupId": "20001",
                "groupName": "测试群",
                "memberCount": 12,
                "maxMemberCount": 200,
            }
        ]


class FakeBatch:
    def __init__(
        self,
        factory: "FakeBatchFactory",
        account_id: str,
        group_id: str,
        start: int,
        end: int,
        response: object,
    ) -> None:
        self.factory = factory
        self.account_id = account_id
        self.group_id = group_id
        self.start = start
        self.end = end
        self.response = response

    def fetch(self, port: int) -> None:
        self.factory.ports.append(port)
        if isinstance(self.response, Exception):
            raise self.response

    def package(self, group_id: str) -> dict:
        return {
            "version": 1,
            "platform": "qq",
            "accountAlias": self.account_id,
            "groupAlias": group_id,
            "start": self.start,
            "endExclusive": self.end,
            "exportedAt": self.start,
            "coverage": "unverified",
            "messages": self.response,
        }


class FakeBatchFactory:
    def __init__(self, responses: list[object]) -> None:
        self._responses = iter(responses)
        self.calls: list[tuple] = []
        self.ports: list[int] = []

    def __call__(
        self,
        platform: str,
        account_id: str,
        group_id: str,
        start: int,
        end: int,
    ) -> FakeBatch:
        self.calls.append((platform, account_id, group_id, start, end))
        return FakeBatch(
            self,
            account_id,
            group_id,
            start,
            end,
            next(self._responses),
        )


class QqSyncServiceTests(unittest.TestCase):
    def setUp(self) -> None:
        self._temp = tempfile.TemporaryDirectory()
        self.addCleanup(self._temp.cleanup)
        self.db_path = Path(self._temp.name) / "csu.sqlite3"
        self.config_path = Path(self._temp.name) / "missing-onebot.json"
        token_patch = mock.patch.object(
            qq_sync, "resolve_onebot_token", return_value="dummy-token"
        )
        env_patch = mock.patch.object(
            qq_sync, "_temporary_env_token", _noop_env_token
        )
        token_patch.start()
        self.addCleanup(token_patch.stop)
        env_patch.start()
        self.addCleanup(env_patch.stop)

    def make_service(self, factory: FakeBatchFactory, onebot: FakeOneBot, now: list[int]):
        return qq_sync.QqSyncService(
            db_path=self.db_path,
            config_path=self.config_path,
            onebot_port=qq_sync.ONEBOT_PORT,
            batch_factory=factory,
            onebot_client=onebot,
            clock=lambda: now[0],
        )

    def test_first_window_is_thirty_days(self):
        now = 1_800_000_000
        self.assertEqual(qq_sync._compute_fetch_range(None, now), (now - 30 * 86400, now + 1))

    def test_existing_seven_day_cache_expands_once(self):
        now = 1_800_000_000
        old = dict(first_start=now-7*86400, last_end_exclusive=now-3600)
        start, end = qq_sync._compute_fetch_range(old, now)
        self.assertEqual(start, now-30*86400)
        current = dict(first_start=start, last_end_exclusive=end)
        self.assertEqual(qq_sync._compute_fetch_range(current, now+1)[0], end-300)

    def test_recent_activity_is_group_only(self) -> None:
        client = qq_sync.OneBotClient()
        with mock.patch.object(client, "call", return_value=[
            {"chatType": 1, "peerUin": "1", "msgTime": "500"},
            {"chatType": 2, "peerUin": "2", "msgTime": "420", "lastestMsg": {"text": "ignored"}},
            {"chatType": 2, "peerUin": "2", "msgTime": "300"},
            {"chatType": 2, "peerUin": "3", "msgTime": None}, None,
        ]):
            self.assertEqual(client.recent_group_times("test"), {"2": 420})
        with mock.patch.object(client, "call", side_effect=qq_sync._onebot_protocol_error()):
            self.assertEqual(client.recent_group_times("test"), {})

    def test_forward_timezone_upgrade(self):
        old = message("a",999_800,"【转发 · 2026-12-18 04:30】上机通知")
        new = message("a",999_800,"【转发 · 2026-12-18 20:30】上机通知")
        bad = message("a",999_800,"【转发 · 2026-12-18 20:30】其他内容")
        service = self.make_service(FakeBatchFactory([[old],[new],[bad]]),FakeOneBot(),[1_000_000])
        service.sync_group("20001")
        self.assertEqual(service.sync_group("20001")["summary"]["duplicates"],1)
        self.assertEqual(service.bootstrap()["packages"][0]["package"]["messages"],[new])
        with self.assertRaises(qq_sync.SyncError):
            service.sync_group("20001")

    def test_sync_restart_incremental_and_bootstrap(self) -> None:
        now = [1_000_000]
        first = message("a", 999_800, "第一条")
        second = message("b", 999_900, "第二条")
        third = message("c", 1_000_000, "第三条")
        factory = FakeBatchFactory([[first, second]])
        onebot = FakeOneBot()
        service = self.make_service(factory, onebot, now)

        overview = service.overview()
        self.assertTrue(overview["ok"])
        self.assertTrue(overview["online"])
        self.assertEqual(overview["account"]["id"], "10001")
        self.assertEqual(overview["groups"][0]["groupId"], "20001")
        self.assertFalse(overview["groups"][0]["synced"])
        self.assertIn("dummy-token", onebot.tokens)

        result = service.sync_group("20001")
        self.assertTrue(result["ok"])
        self.assertEqual(result["apiVersion"], 1)
        self.assertEqual(
            result["summary"],
            {
                "added": 2,
                "duplicates": 0,
                "totalMessages": 2,
                "fetchStart": 1,
                "fetchEndExclusive": 1_000_001,
            },
        )
        self.assertEqual(factory.calls[0][3:], (1, 1_000_001))
        self.assertEqual(factory.ports, [qq_sync.ONEBOT_PORT])

        now[0] = 1_000_100
        factory2 = FakeBatchFactory([[first, second, third]])
        restarted = self.make_service(factory2, FakeOneBot(), now)
        before = restarted.overview()
        self.assertTrue(before["groups"][0]["synced"])
        self.assertEqual(before["groups"][0]["messageCount"], 2)

        second_run = restarted.sync_group("20001")
        self.assertEqual(factory2.calls[0][3:], (999_701, 1_000_101))
        self.assertEqual(second_run["summary"]["added"], 1)
        self.assertEqual(second_run["summary"]["duplicates"], 2)
        self.assertEqual(second_run["summary"]["totalMessages"], 3)

        boot = restarted.bootstrap()
        self.assertTrue(boot["ok"])
        self.assertEqual(boot["apiVersion"], 1)
        self.assertEqual(len(boot["packages"]), 1)
        self.assertEqual(
            boot["packages"][0]["fileName"], "qq-sync-10001-20001.json"
        )
        self.assertEqual(len(boot["packages"][0]["package"]["messages"]), 3)
        record = boot["synced"][0]
        self.assertEqual(record["messageCount"], 3)
        self.assertEqual(record["lastSyncAt"], 1_000_100)
        self.assertEqual(record["lastFetchedStart"], 999_701)
        self.assertEqual(record["lastFetchedEndExclusive"], 1_000_101)
        self.assertEqual(record["start"], 1)
        self.assertEqual(record["endExclusive"], 1_000_101)

    def test_failed_sync_rolls_back_and_preserves_last_data(self) -> None:
        now = [1_000_000]
        original = message("a", 999_800, "原文")
        second = message("b", 999_900, "第二条")
        conflicting = message("a", 999_800, "被篡改的原文")
        extra = message("c", 1_000_000, "不应保留")
        factory = FakeBatchFactory(
            [[original, second], [extra, conflicting], RuntimeError("上游细节")]
        )
        service = self.make_service(factory, FakeOneBot(), now)
        service.sync_group("20001")

        now[0] = 1_000_100
        with self.assertRaises(qq_sync.SyncError) as conflict:
            service.sync_group("20001")
        self.assertEqual(conflict.exception.code, "sync_conflict")
        self.assertEqual(conflict.exception.http_status, 409)

        now[0] = 1_000_200
        with self.assertRaises(qq_sync.SyncError) as failed:
            service.sync_group("20001")
        self.assertEqual(failed.exception.code, "sync_failed")
        self.assertEqual(failed.exception.http_status, 502)
        self.assertNotIn("上游细节", str(failed.exception))

        boot = service.bootstrap()
        record = boot["synced"][0]
        self.assertEqual(record["messageCount"], 2)
        self.assertEqual(record["lastSyncAt"], 1_000_000)
        self.assertEqual(record["lastFetchedEndExclusive"], 1_000_001)
        messages = boot["packages"][0]["package"]["messages"]
        self.assertEqual([item["id"] for item in messages], [original["id"], second["id"]])
        self.assertEqual(messages[0]["text"], "原文")
        self.assertNotIn(extra["id"], [item["id"] for item in messages])


class OneBotAuthTests(unittest.TestCase):
    def test_auth_header_and_safe_auth_errors(self) -> None:
        responses = [
            (
                200,
                json.dumps(
                    {"retcode": 0, "data": {"user_id": 10001, "nickname": "Tester"}},
                    ensure_ascii=False,
                ).encode("utf-8"),
            ),
            (401, b"{}"),
            (200, b'{"retcode":403,"data":{}}'),
        ]
        instances: list = []

        class FakeResponse:
            def __init__(self, status: int, payload: bytes) -> None:
                self.status = status
                self.payload = payload

            def read(self, limit: int | None = None) -> bytes:
                return self.payload

        class FakeConnection:
            def __init__(self, host: str, port: int, timeout: float) -> None:
                self.host = host
                self.port = port
                self.timeout = timeout
                self.request_args = None
                instances.append(self)

            def request(self, method, path, body=None, headers=None) -> None:
                self.request_args = (method, path, body, headers)

            def getresponse(self) -> FakeResponse:
                status, payload = responses.pop(0)
                return FakeResponse(status, payload)

            def close(self) -> None:
                pass

        with mock.patch.object(
            qq_sync.http.client, "HTTPConnection", FakeConnection
        ):
            client = qq_sync.OneBotClient(port=qq_sync.ONEBOT_PORT, timeout=3)
            info = client.get_login_info("secret-token")
            self.assertEqual(info, {"id": "10001", "nickname": "Tester"})
            self.assertEqual(instances[0].host, "127.0.0.1")
            self.assertEqual(instances[0].port, qq_sync.ONEBOT_PORT)
            method, path, _body, headers = instances[0].request_args
            self.assertEqual((method, path), ("POST", "/get_login_info"))
            self.assertEqual(headers["Authorization"], "Bearer secret-token")

            with self.assertRaises(qq_sync.SyncError) as denied:
                client.get_login_info("secret-token")
            self.assertEqual(denied.exception.code, "onebot_auth_failed")
            self.assertEqual(denied.exception.http_status, 502)
            self.assertNotIn("secret-token", str(denied.exception))

            with self.assertRaises(qq_sync.SyncError) as retcode_denied:
                client.get_login_info("secret-token")
            self.assertEqual(retcode_denied.exception.code, "onebot_auth_failed")

            count = len(instances)
            with self.assertRaises(qq_sync.SyncError) as blocked:
                client.call("send_private_msg", {}, "secret-token")
            self.assertEqual(blocked.exception.code, "onebot_protocol_error")
            self.assertEqual(len(instances), count)

    def test_token_resolution_from_synthetic_config_and_env(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            config = Path(tmp) / "onebot11.json"
            config.write_text(
                json.dumps(
                    {
                        "network": {
                            "httpServers": [
                                {"enable": True, "port": 13001, "token": "local-secret"}
                            ]
                        }
                    }
                ),
                encoding="utf-8",
            )
            self.assertEqual(
                qq_sync.load_local_onebot_token(config_path=config, env={}),
                "local-secret",
            )
            self.assertEqual(
                qq_sync.resolve_onebot_token(config_path=config, env={}),
                "local-secret",
            )
            self.assertEqual(
                qq_sync.resolve_onebot_token(
                    config_path=config, env={qq_sync.TOKEN_ENV: "env-secret"}
                ),
                "env-secret",
            )


if __name__ == "__main__":
    unittest.main()
