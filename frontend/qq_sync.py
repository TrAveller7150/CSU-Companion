"""本机 QQ 选群同步与 SQLite 持久化（阶段 4）。

只连接 127.0.0.1:13001 的本机 OneBot：先 get_login_info/get_group_list 供用户选群，
仅在用户明确选择群并触发同步时才惰性复用 poc.notice_export.Batch 拉取历史。
令牌优先环境变量 CSU_ONEBOT_TOKEN，否则在运行时从 LOCALAPPDATA 下的 NapCat 本地
配置加载；令牌、配置路径和底层异常细节不会出现在接口响应或日志中。
"""

from __future__ import annotations

import hashlib
import http.client
import json
import os
import re
import socket
import sqlite3
import sys
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Callable, Iterator, Mapping

_FORWARD_LABEL = re.compile(r"^【转发 · \d{4}-\d{2}-\d{2} \d{2}:\d{2}】")
ONEBOT_HOST = "127.0.0.1"
ONEBOT_PORT = 13001
ONEBOT_TIMEOUT_SECONDS = 10
MAX_ONEBOT_RESPONSE_BYTES = 8 * 1024 * 1024
MAX_CONFIG_BYTES = 1024 * 1024
INITIAL_WINDOW_SECONDS = 30 * 24 * 3600
OVERLAP_SECONDS = 300
TOKEN_ENV = "CSU_ONEBOT_TOKEN"
API_VERSION = 1

_SAFE_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_SAFE_FILE_PART = re.compile(r"[^A-Za-z0-9_-]")


class SyncError(Exception):
    """可安全返回给本地界面的同步错误，不携带令牌或本机路径。"""

    def __init__(self, code: str, message: str, http_status: int = 500) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.http_status = http_status


def _onebot_auth_error() -> SyncError:
    return SyncError(
        "onebot_auth_failed",
        "本机 OneBot 鉴权失败，请检查本机令牌配置后重试。",
        502,
    )


def _onebot_unavailable() -> SyncError:
    return SyncError(
        "onebot_unavailable",
        "无法连接本机 127.0.0.1:13001 OneBot 服务，请确认 QQ/OneBot 已启动。",
        502,
    )


def _onebot_protocol_error() -> SyncError:
    return SyncError(
        "onebot_protocol_error",
        "本机 OneBot 返回了无法识别的响应，请检查 OneBot 配置。",
        502,
    )


def _sync_failed(message: str = "读取 QQ 群历史失败，已保留上次同步数据。") -> SyncError:
    return SyncError("sync_failed", message, 502)


def _storage_error() -> SyncError:
    return SyncError("storage_error", "本机同步数据库不可用，已保留已有数据。", 500)


def _conflict_error() -> SyncError:
    return SyncError(
        "sync_conflict",
        "同一条消息标识出现不同时间或原文，本次同步已回滚并保留上次数据。",
        409,
    )


def default_localappdata(env: Mapping[str, str] | None = None) -> Path:
    values = os.environ if env is None else env
    base = values.get("LOCALAPPDATA")
    if base:
        return Path(base)
    return Path.home() / "AppData" / "Local"


def default_config_path(env: Mapping[str, str] | None = None) -> Path:
    return (
        default_localappdata(env)
        / "CSUCompanion"
        / "NapCat"
        / "config"
        / "onebot11.json"
    )


def default_db_path(env: Mapping[str, str] | None = None) -> Path:
    return default_localappdata(env) / "CSUCompanion" / "csu.sqlite3"


def account_alias_for(account_id: str) -> str:
    return str(account_id)


def group_alias_for(group_id: str) -> str:
    return str(group_id)


def _read_json_file(path: Path, limit: int) -> Any:
    try:
        with path.open("rb") as handle:
            raw = handle.read(limit + 1)
    except OSError:
        return None
    if len(raw) > limit:
        return None
    try:
        return json.loads(raw.decode("utf-8-sig"))
    except (UnicodeError, ValueError):
        return None


def _port_matches(value: Any) -> bool:
    if type(value) is int:
        return value == ONEBOT_PORT
    if isinstance(value, str) and value.strip().isdigit():
        return int(value.strip()) == ONEBOT_PORT
    return False


def _extract_onebot_token(data: Any) -> str:
    if not isinstance(data, dict):
        return ""
    entries: list[dict[str, Any]] = []

    def add_section(value: Any) -> None:
        if isinstance(value, list):
            entries.extend(item for item in value if isinstance(item, dict))
        elif isinstance(value, dict):
            entries.append(value)

    network = data.get("network")
    if isinstance(network, dict):
        for key in ("httpServers", "httpSseServers", "http"):
            if key in network:
                add_section(network[key])
    for key in ("httpServers", "httpSseServers", "http"):
        if key in data:
            add_section(data[key])
    if "port" in data or "token" in data:
        entries.append(data)

    for entry in entries:
        if entry.get("enable") is False:
            continue
        if not _port_matches(entry.get("port")):
            continue
        token = entry.get("token")
        if isinstance(token, str) and token.strip():
            return token
    return ""


def load_local_onebot_token(
    config_path: str | Path | None = None,
    env: Mapping[str, str] | None = None,
) -> str:
    """运行时只读固定本地配置；失败或缺失时返回空令牌，不抛出、不泄露路径。"""
    path = (
        Path(config_path)
        if config_path is not None
        else default_config_path(env)
    )
    data = _read_json_file(path, MAX_CONFIG_BYTES)
    if not isinstance(data, dict):
        return ""
    return _extract_onebot_token(data)


def resolve_onebot_token(
    config_path: str | Path | None = None,
    env: Mapping[str, str] | None = None,
) -> str:
    values = os.environ if env is None else env
    env_token = values.get(TOKEN_ENV)
    if isinstance(env_token, str) and env_token.strip():
        return env_token
    return load_local_onebot_token(config_path=config_path, env=values)


@contextmanager
def _temporary_env_token(token: str) -> Iterator[None]:
    """Batch.fetch 只从环境变量读令牌；本机配置令牌仅在此次 fetch 期间临时注入。"""
    old = os.environ.get(TOKEN_ENV)
    changed = False
    if (not old or not old.strip()) and token:
        os.environ[TOKEN_ENV] = token
        changed = True
    try:
        yield
    finally:
        if changed:
            if old is None:
                os.environ.pop(TOKEN_ENV, None)
            else:
                os.environ[TOKEN_ENV] = old


def _normalize_onebot_id(value: Any) -> str:
    if type(value) is int and value >= 0:
        text = str(value)
    elif isinstance(value, str):
        text = value.strip()
    else:
        raise _onebot_protocol_error()
    if not _SAFE_ID.fullmatch(text):
        raise _onebot_protocol_error()
    return text


class OneBotClient:
    """仅访问 127.0.0.1 上指定端口的最小 OneBot HTTP 客户端（只允许两个只读查询）。"""

    ALLOWED_ACTIONS = frozenset({"get_login_info", "get_group_list", "get_recent_contact"})

    def __init__(
        self,
        port: int = ONEBOT_PORT,
        timeout: float = ONEBOT_TIMEOUT_SECONDS,
    ) -> None:
        if type(port) is not int or not 1 <= port <= 65535:
            raise ValueError("Invalid OneBot port")
        self.port = port
        self.timeout = timeout

    def call(self, action: str, payload: Mapping[str, Any] | None = None, token: str = "") -> Any:
        if action not in self.ALLOWED_ACTIONS:
            raise _onebot_protocol_error()
        body = json.dumps(
            dict(payload or {}),
            ensure_ascii=False,
            separators=(",", ":"),
        ).encode("utf-8")
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json",
            "Content-Length": str(len(body)),
        }
        if token and token.strip():
            headers["Authorization"] = f"Bearer {token}"

        connection = http.client.HTTPConnection(
            ONEBOT_HOST,
            self.port,
            timeout=self.timeout,
        )
        try:
            connection.request("POST", f"/{action}", body=body, headers=headers)
            response = connection.getresponse()
            status = response.status
            raw = response.read(MAX_ONEBOT_RESPONSE_BYTES + 1)
        except (OSError, http.client.HTTPException, socket.timeout, TimeoutError):
            raise _onebot_unavailable() from None
        finally:
            try:
                connection.close()
            except OSError:
                pass

        if status in (401, 403):
            raise _onebot_auth_error()
        if status != 200:
            raise _onebot_unavailable()
        if len(raw) > MAX_ONEBOT_RESPONSE_BYTES:
            raise _onebot_protocol_error()
        try:
            parsed = json.loads(raw.decode("utf-8"))
        except (UnicodeError, ValueError):
            raise _onebot_protocol_error() from None
        if not isinstance(parsed, dict):
            raise _onebot_protocol_error()
        retcode = parsed.get("retcode")
        if type(retcode) is bool or retcode not in (0, "0"):
            if retcode in (401, 403, 1403, "401", "403", "1403"):
                raise _onebot_auth_error()
            raise _onebot_protocol_error()
        data = parsed.get("data")
        if not isinstance(data, (dict, list)):
            raise _onebot_protocol_error()
        return data

    def get_login_info(self, token: str) -> dict[str, Any]:
        data = self.call("get_login_info", {}, token)
        if not isinstance(data, dict):
            raise _onebot_protocol_error()
        account_id = _normalize_onebot_id(data.get("user_id"))
        nickname = data.get("nickname")
        if not isinstance(nickname, str):
            nickname = ""
        nickname = nickname.strip()[:128] or f"QQ {account_id}"
        return {"id": account_id, "nickname": nickname}

    def recent_group_times(self, token: str) -> dict[str, int]:
        # NapCat also includes previews and private chats. Keep only group timestamps.
        try:
            recent = self.call("get_recent_contact", {"count": 100}, token)
        except SyncError:
            return {}
        latest: dict[str, int] = {}
        if isinstance(recent, list):
            for row in recent:
                if not isinstance(row, dict) or str(row.get("chatType")) != "2":
                    continue
                group, stamp = str(row.get("peerUin")), str(row.get("msgTime"))
                if group.isdecimal() and stamp.isdecimal() and len(stamp) <= 10:
                    latest[group] = max(latest.get(group, 0), int(stamp))
        return latest

    def get_group_list(self, token: str) -> list[dict[str, Any]]:
        data = self.call("get_group_list", {}, token)
        if not isinstance(data, list):
            raise _onebot_protocol_error()
        groups: list[dict[str, Any]] = []
        seen: set[str] = set()
        for item in data[:5000]:
            if not isinstance(item, dict):
                continue
            raw_id = item.get("group_id")
            if raw_id is None:
                continue
            try:
                group_id = _normalize_onebot_id(raw_id)
            except SyncError:
                continue
            if group_id in seen:
                continue
            seen.add(group_id)
            name = item.get("group_name")
            if not isinstance(name, str):
                name = ""
            name = name.strip()[:128] or f"群 {group_id}"
            member_count = item.get("member_count")
            max_member_count = item.get("max_member_count")
            groups.append(
                {
                    "groupId": group_id,
                    "groupName": name,
                    "memberCount": member_count
                    if type(member_count) is int and member_count >= 0
                    else None,
                    "maxMemberCount": max_member_count
                    if type(max_member_count) is int and max_member_count >= 0
                    else None,
                }
            )
        return groups


def _validate_package(package: Any) -> dict[str, Any]:
    root = str(Path(__file__).resolve().parents[1])
    if root not in sys.path:
        sys.path.insert(0, root)
    try:
        from csu_companion import domain as csu_domain
    except Exception:
        raise _sync_failed("QQ 导出校验组件不可用，已保留上次同步数据。") from None
    try:
        return csu_domain.validate_package(package)
    except Exception:
        raise _sync_failed("QQ 导出数据校验失败，已保留上次同步数据。") from None


def _load_batch_class() -> Any:
    root = str(Path(__file__).resolve().parents[1])
    if root not in sys.path:
        sys.path.insert(0, root)
    try:
        from poc.notice_export import Batch
    except Exception:
        raise _sync_failed("无法加载本机 QQ 导出模块，已保留上次同步数据。") from None
    return Batch


SCHEMA = """
CREATE TABLE IF NOT EXISTS qq_sync_groups (
    account_id TEXT NOT NULL,
    group_id TEXT NOT NULL,
    account_alias TEXT NOT NULL,
    group_alias TEXT NOT NULL,
    account_nickname TEXT NOT NULL DEFAULT '',
    group_name TEXT NOT NULL DEFAULT '',
    first_start INTEGER NOT NULL,
    last_start INTEGER NOT NULL,
    last_end_exclusive INTEGER NOT NULL,
    last_synced_at INTEGER NOT NULL,
    package_start INTEGER NOT NULL,
    package_end_exclusive INTEGER NOT NULL,
    message_count INTEGER NOT NULL,
    package_json TEXT NOT NULL,
    package_sha256 TEXT NOT NULL,
    PRIMARY KEY (account_id, group_id)
);

CREATE TABLE IF NOT EXISTS qq_sync_messages (
    account_id TEXT NOT NULL,
    group_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    sent_at INTEGER NOT NULL,
    text TEXT NOT NULL,
    first_synced_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, group_id, message_id)
);
"""


def _connect(db_path: Path) -> sqlite3.Connection:
    if str(db_path) != ":memory:":
        db_path.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(str(db_path), timeout=10, isolation_level=None)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA busy_timeout = 5000")
    connection.executescript(SCHEMA)
    return connection


def _record_from_row(row: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "accountId": row["account_id"],
        "groupId": row["group_id"],
        "accountAlias": row["account_alias"],
        "groupAlias": row["group_alias"],
        "accountNickname": row["account_nickname"],
        "groupName": row["group_name"],
        "start": int(row["package_start"]),
        "endExclusive": int(row["package_end_exclusive"]),
        "lastFetchedStart": int(row["last_start"]),
        "lastFetchedEndExclusive": int(row["last_end_exclusive"]),
        "lastSyncAt": int(row["last_synced_at"]),
        "messageCount": int(row["message_count"]),
    }


def _package_file_name(account_id: str, group_id: str) -> str:
    safe_account = _SAFE_FILE_PART.sub("_", account_id)[:32] or "account"
    safe_group = _SAFE_FILE_PART.sub("_", group_id)[:32] or "group"
    return f"qq-sync-{safe_account}-{safe_group}.json"


def _compute_fetch_range(
    existing: Mapping[str, Any] | None,
    now: int,
) -> tuple[int, int]:
    if existing is None:
        end = max(now + 1, 2)
        start = max(1, now - INITIAL_WINDOW_SECONDS)
        if start >= end:
            start = max(1, end - 1)
        return start, end
    previous_end = int(existing["last_end_exclusive"])
    start = max(1, previous_end - OVERLAP_SECONDS)
    # Upgrade old seven-day caches once, only on an explicit sync of that group.
    if existing.get("first_start", 1) > max(1, now - INITIAL_WINDOW_SECONDS):
        start = min(start, max(1, now - INITIAL_WINDOW_SECONDS))
    end = max(now + 1, previous_end, start + 1)
    if start >= end:
        start = max(1, end - 1)
    return start, end


class QqSyncService:
    """本机 QQ 群同步服务：惰性 I/O、事务持久化、重启恢复。"""

    def __init__(
        self,
        *,
        db_path: str | Path | None = None,
        config_path: str | Path | None = None,
        onebot_port: int = ONEBOT_PORT,
        batch_factory: Callable[[str, str, str, int, int], Any] | None = None,
        onebot_client: Any | None = None,
        clock: Callable[[], float] | None = None,
    ) -> None:
        self.db_path = Path(db_path) if db_path is not None else None
        self.config_path = Path(config_path) if config_path is not None else None
        self.onebot_port = int(onebot_port)
        self.image_handler = None
        self._batch_factory = batch_factory
        self._onebot = onebot_client or OneBotClient(self.onebot_port)
        self._clock = clock or time.time
        self._lock = threading.Lock()

    def _resolved_db_path(self) -> Path:
        return self.db_path if self.db_path is not None else default_db_path()

    def _resolve_token(self) -> str:
        return resolve_onebot_token(config_path=self.config_path)

    def _now(self) -> int:
        try:
            value = int(self._clock())
        except Exception:
            value = 0
        return value if value > 0 else int(time.time())

    def _open_db(self) -> sqlite3.Connection:
        try:
            return _connect(self._resolved_db_path())
        except Exception:
            raise _storage_error() from None

    def _query_synced(self, connection: sqlite3.Connection) -> list[dict[str, Any]]:
        rows = connection.execute(
            """
            SELECT * FROM qq_sync_groups
            ORDER BY last_synced_at DESC, account_id ASC, group_id ASC
            """
        ).fetchall()
        return [_record_from_row(row) for row in rows]

    def _load_synced_records(self) -> list[dict[str, Any]]:
        connection = self._open_db()
        try:
            return self._query_synced(connection)
        except SyncError:
            raise
        except Exception:
            raise _storage_error() from None
        finally:
            connection.close()

    def bootstrap(self) -> dict[str, Any]:
        connection = self._open_db()
        try:
            rows = connection.execute(
                """
                SELECT * FROM qq_sync_groups
                ORDER BY last_synced_at DESC, account_id ASC, group_id ASC
                """
            ).fetchall()
            packages: list[dict[str, Any]] = []
            synced: list[dict[str, Any]] = []
            for row in rows:
                record = _record_from_row(row)
                synced.append(record)
                try:
                    package = json.loads(row["package_json"])
                except (TypeError, ValueError):
                    continue
                packages.append(
                    {
                        "fileName": _package_file_name(
                            row["account_id"], row["group_id"]
                        ),
                        "package": package,
                        "record": record,
                    }
                )
            return {
                "ok": True,
                "apiVersion": API_VERSION,
                "packages": packages,
                "synced": synced,
            }
        except SyncError:
            raise
        except Exception:
            raise _storage_error() from None
        finally:
            connection.close()

    def overview(self) -> dict[str, Any]:
        synced = self._load_synced_records()
        try:
            token = self._resolve_token()
            account = self._onebot.get_login_info(token)
            raw_groups = self._onebot.get_group_list(token)
        except SyncError as exc:
            return {
                "ok": False,
                "apiVersion": API_VERSION,
                "online": False,
                "code": exc.code,
                "message": exc.message,
                "account": None,
                "groups": [],
                "synced": synced,
            }

        account_id = str(account["id"])
        records_by_key = {
            (record["accountId"], record["groupId"]): record for record in synced
        }
        groups: list[dict[str, Any]] = []
        latest = self._onebot.recent_group_times(token)
        for group in raw_groups:
            group_id = str(group["groupId"])
            record = records_by_key.get((account_id, group_id))
            groups.append(
                {
                    "groupId": group_id,
                    "groupName": group["groupName"],
                    "lastMessageAt": latest.get(group_id),
                    "memberCount": group.get("memberCount"),
                    "maxMemberCount": group.get("maxMemberCount"),
                    "alias": group_alias_for(group_id),
                    "synced": record is not None,
                    "messageCount": record["messageCount"] if record else 0,
                    "lastSyncAt": record["lastSyncAt"] if record else None,
                    "start": record["start"] if record else None,
                    "endExclusive": record["endExclusive"] if record else None,
                }
            )
        return {
            "ok": True,
            "apiVersion": API_VERSION,
            "online": True,
            "account": {
                "id": account_id,
                "nickname": account["nickname"],
                "alias": account_alias_for(account_id),
            },
            "groups": groups,
            "synced": synced,
        }

    def _fetch_package(
        self,
        account_id: str,
        group_id: str,
        start: int,
        end: int,
        token: str,
    ) -> Any:
        try:
            if self._batch_factory is not None:
                batch = self._batch_factory("qq", account_id, group_id, start, end)
            else:
                batch_type = _load_batch_class()
                batch = batch_type("qq", account_id, group_id, start, end)
        except SyncError:
            raise
        except Exception:
            raise _sync_failed() from None

        try:
            with _temporary_env_token(token):
                batch.fetch(self.onebot_port)
            return batch.package(group_id), getattr(batch,"images",{})
        except SyncError:
            raise
        except Exception:
            raise _sync_failed() from None

    def _persist_success(
        self,
        *,
        account: Mapping[str, Any],
        group: Mapping[str, Any],
        account_id: str,
        group_id: str,
        fetch_start: int,
        fetch_end: int,
        now: int,
        fetched: Mapping[str, Any],
    ) -> dict[str, Any]:
        connection = self._open_db()
        try:
            connection.execute("BEGIN IMMEDIATE")
            try:
                row = connection.execute(
                    """
                    SELECT * FROM qq_sync_groups
                    WHERE account_id = ? AND group_id = ?
                    """,
                    (account_id, group_id),
                ).fetchone()
                existing_messages: dict[str, tuple[int, str]] = {}
                for item in connection.execute(
                    """
                    SELECT message_id, sent_at, text FROM qq_sync_messages
                    WHERE account_id = ? AND group_id = ?
                    """,
                    (account_id, group_id),
                ):
                    existing_messages[str(item["message_id"])] = (
                        int(item["sent_at"]),
                        str(item["text"]),
                    )
                merged = dict(existing_messages)
                added = 0
                duplicates = 0
                for message in fetched["messages"]:
                    message_id = message["id"]
                    pair = (int(message["sentAt"]), message["text"])
                    if message_id in existing_messages:
                        if existing_messages[message_id] != pair:
                            old_time,old_text = existing_messages[message_id]
                            if (old_time != pair[0] or not _FORWARD_LABEL.match(old_text)
                                    or not _FORWARD_LABEL.match(pair[1])
                                    or _FORWARD_LABEL.sub('',old_text) != _FORWARD_LABEL.sub('',pair[1])):
                                raise _conflict_error()
                            connection.execute('UPDATE qq_sync_messages SET text=? WHERE account_id=? AND group_id=? AND message_id=?',
                                               (pair[1],account_id,group_id,message_id))
                            merged[message_id] = pair
                        duplicates += 1
                        continue
                    merged[message_id] = pair
                    added += 1
                    connection.execute(
                        """
                        INSERT INTO qq_sync_messages
                            (account_id, group_id, message_id, sent_at, text, first_synced_at)
                        VALUES (?, ?, ?, ?, ?, ?)
                        """,
                        (
                            account_id,
                            group_id,
                            message_id,
                            pair[0],
                            pair[1],
                            now,
                        ),
                    )

                account_alias = (
                    str(row["account_alias"])
                    if row is not None
                    else account_alias_for(account_id)
                )
                group_alias = (
                    str(row["group_alias"])
                    if row is not None
                    else group_alias_for(group_id)
                )
                first_start = (
                    min(int(row["first_start"]), fetch_start)
                    if row is not None
                    else fetch_start
                )
                previous_end = (
                    int(row["last_end_exclusive"]) if row is not None else fetch_end
                )
                sent_times = [pair[0] for pair in merged.values()]
                package_start = min(
                    [first_start, *sent_times]
                )
                package_start = max(1, package_start)
                package_end = max(previous_end, fetch_end)
                if sent_times:
                    package_end = max(package_end, max(sent_times) + 1)
                if package_start >= package_end:
                    package_end = package_start + 1
                exported_at = max(1, now)
                messages = [
                    {"id": message_id, "sentAt": pair[0], "text": pair[1]}
                    for message_id, pair in merged.items()
                ]
                messages.sort(key=lambda item: (item["sentAt"], item["id"]))
                package = {
                    "version": 1,
                    "platform": "qq",
                    "accountAlias": account_alias,
                    "groupAlias": group_alias,
                    "start": package_start,
                    "endExclusive": package_end,
                    "exportedAt": exported_at,
                    "coverage": "unverified",
                    "messages": messages,
                }
                normalized = _validate_package(package)
                package_json = json.dumps(
                    normalized,
                    ensure_ascii=False,
                    separators=(",", ":"),
                )
                package_sha256 = hashlib.sha256(
                    package_json.encode("utf-8")
                ).hexdigest()
                account_nickname = str(account.get("nickname") or "")
                group_name = str(group.get("groupName") or "")
                connection.execute(
                    """
                    INSERT INTO qq_sync_groups (
                        account_id, group_id, account_alias, group_alias,
                        account_nickname, group_name, first_start, last_start,
                        last_end_exclusive, last_synced_at, package_start,
                        package_end_exclusive, message_count, package_json,
                        package_sha256
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(account_id, group_id) DO UPDATE SET
                        account_alias = excluded.account_alias,
                        group_alias = excluded.group_alias,
                        account_nickname = excluded.account_nickname,
                        group_name = excluded.group_name,
                        first_start = excluded.first_start,
                        last_start = excluded.last_start,
                        last_end_exclusive = excluded.last_end_exclusive,
                        last_synced_at = excluded.last_synced_at,
                        package_start = excluded.package_start,
                        package_end_exclusive = excluded.package_end_exclusive,
                        message_count = excluded.message_count,
                        package_json = excluded.package_json,
                        package_sha256 = excluded.package_sha256
                    """,
                    (
                        account_id,
                        group_id,
                        account_alias,
                        group_alias,
                        account_nickname,
                        group_name,
                        first_start,
                        fetch_start,
                        fetch_end,
                        exported_at,
                        package_start,
                        package_end,
                        len(messages),
                        package_json,
                        package_sha256,
                    ),
                )
                connection.execute("COMMIT")
            except SyncError:
                connection.execute("ROLLBACK")
                raise
            except Exception:
                try:
                    connection.execute("ROLLBACK")
                except Exception:
                    pass
                raise _storage_error() from None
        finally:
            connection.close()

        record = {
            "accountId": account_id,
            "groupId": group_id,
            "accountAlias": account_alias,
            "groupAlias": group_alias,
            "accountNickname": account_nickname,
            "groupName": group_name,
            "start": package_start,
            "endExclusive": package_end,
            "lastFetchedStart": fetch_start,
            "lastFetchedEndExclusive": fetch_end,
            "lastSyncAt": exported_at,
            "messageCount": len(messages),
        }
        return {
            "ok": True,
            "apiVersion": API_VERSION,
            "fileName": _package_file_name(account_id, group_id),
            "package": normalized,
            "summary": {
                "added": added,
                "duplicates": duplicates,
                "totalMessages": len(messages),
                "fetchStart": fetch_start,
                "fetchEndExclusive": fetch_end,
            },
            "record": record,
        }

    def sync_group(self, group_id: Any) -> dict[str, Any]:
        if type(group_id) is int and group_id >= 0:
            requested = str(group_id)
        elif isinstance(group_id, str):
            requested = group_id.strip()
        else:
            raise SyncError("invalid_request", "请选择一个有效的 QQ 群。", 400)
        if not _SAFE_ID.fullmatch(requested):
            raise SyncError("invalid_request", "请选择一个有效的 QQ 群。", 400)

        with self._lock:
            token = self._resolve_token()
            account = self._onebot.get_login_info(token)
            groups = self._onebot.get_group_list(token)
            selected = next(
                (group for group in groups if str(group["groupId"]) == requested),
                None,
            )
            if selected is None:
                raise SyncError(
                    "group_not_found",
                    "所选群不在当前登录账号的群列表中，未读取历史。",
                    400,
                )
            account_id = str(account["id"])
            now = self._now()
            connection = self._open_db()
            try:
                existing_row = connection.execute(
                    """
                    SELECT * FROM qq_sync_groups
                    WHERE account_id = ? AND group_id = ?
                    """,
                    (account_id, requested),
                ).fetchone()
                existing = (
                    {
                        "first_start": int(existing_row["first_start"]),
                        "last_end_exclusive": int(existing_row["last_end_exclusive"]),
                        "last_start": int(existing_row["last_start"]),
                    }
                    if existing_row is not None
                    else None
                )
            except Exception:
                raise _storage_error() from None
            finally:
                connection.close()

            fetch_start, fetch_end = _compute_fetch_range(existing, now)
            fetched, images = self._fetch_package(
                account_id,
                requested,
                fetch_start,
                fetch_end,
                token,
            )
            normalized = _validate_package(fetched)
            if (
                normalized["platform"] != "qq"
                or normalized["accountAlias"] != account_alias_for(account_id)
                or normalized["groupAlias"] != group_alias_for(requested)
            ):
                raise _sync_failed(
                    "QQ 导出数据与所选账号或群不一致，已保留上次同步数据。"
                )
            if (
                normalized["start"] != fetch_start
                or normalized["endExclusive"] != fetch_end
            ):
                raise _sync_failed(
                    "QQ 导出数据时间范围不一致，已保留上次同步数据。"
                )
            result = self._persist_success(
                account=account,
                group=selected,
                account_id=account_id,
                group_id=requested,
                fetch_start=fetch_start,
                fetch_end=fetch_end,
                now=now,
                fetched=normalized,
            )
            if images and self.image_handler:
                self.image_handler(normalized["accountAlias"],normalized["groupAlias"],images)
            return result
