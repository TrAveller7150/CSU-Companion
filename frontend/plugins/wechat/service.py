"""HTTP-agnostic service behind the built-in WeChat local-history plugin.

The launcher exposes this object under ``/api/<token>/wechat/*``.  Keeping the
service independent from ``BaseHTTPRequestHandler`` makes the contract easy to
test and lets a future frontend or CLI reuse it directly.
"""

from __future__ import annotations

import base64
import hashlib
import json
import logging
import os
import sys
import threading
import time
from collections.abc import Mapping
from contextlib import closing
from pathlib import Path
from typing import Any, Callable

_CSU_ROOT = Path(__file__).resolve().parents[3]
_FRONTEND_DIR = Path(__file__).resolve().parents[2]
for _path in (_CSU_ROOT, _FRONTEND_DIR):
    if str(_path) not in sys.path:
        sys.path.insert(0, str(_path))

from sources import wechat_bridge as bridge  # noqa: E402
from sources import wechat_local_export as wx  # noqa: E402
import academic  # noqa: E402
from plugins import PluginError  # noqa: E402

from .engine import EngineError, LocalWeChatEngine  # noqa: E402


PLUGIN_NAME = "wechat"
PLUGIN_TITLE = "微信本地消息"
PLUGIN_VERSION = "1.0.0"
API_VERSION = 1
DEFAULT_DAYS = 30
DEFAULT_TYPES = ("text", "announcement")
DEFAULT_MEDIA = True
AUTO_POLL_ENV = "CSU_WECHAT_POLL_SECONDS"
AUTO_POLL_DISABLE_ENV = "CSU_WECHAT_AUTO_POLL"
AUTO_POLL_DEFAULT_SECONDS = 60
AUTO_POLL_MIN_SECONDS = 15
AUTO_SYNC_DAYS = 30
OCR_MAX_CHARS = 6000

_SYNC_KEYS = {"groupIds", "days", "start", "end", "all", "media", "analyze", "types"}
_ANALYZE_KEYS = {"groupIds", "types"}
_SELECTION_KEYS = {"groupIds"}


def default_data_dir(server: Any) -> Path:
    """Plugin-owned data lives next to the CSU academic database."""
    db_path = getattr(server, "academic_db_path", None)
    if db_path:
        return Path(db_path).resolve().parent / "wechat_plugin"
    base = os.environ.get("LOCALAPPDATA")
    root = Path(base) if base else Path.home() / "AppData" / "Local"
    return root / "CSUCompanion" / "wechat_plugin"


def _default_config() -> dict[str, Any]:
    return {
        "version": 1,
        "account_alias": "wechat-local",
        "selected_group_ids": [],
        "groups": {},
        "defaults": {
            "days": DEFAULT_DAYS,
            "media": DEFAULT_MEDIA,
            "types": list(DEFAULT_TYPES),
        },
    }


def _empty_group_meta() -> dict[str, Any]:
    return {
        "name": "",
        "lastSyncAt": None,
        "messageCount": 0,
        "newCount": 0,
        "changedCount": 0,
        "byType": {},
        "projectableCount": 0,
        "lastMessageAt": None,
        "lastRange": None,
    }


class WeChatPlugin:
    """Built-in WeChat local-history plugin."""

    name = PLUGIN_NAME
    version = PLUGIN_VERSION

    def __init__(
        self,
        server: Any,
        *,
        data_dir: str | Path | None = None,
        engine: Any | None = None,
        now: Callable[[], float] | None = None,
        logger: logging.Logger | None = None,
    ) -> None:
        self.server = server
        self.data_dir = Path(data_dir) if data_dir is not None else default_data_dir(server)
        self.logger = logger or logging.getLogger("csu.wechat_plugin")
        self._now = now or time.time
        self._lock = threading.Lock()
        self._config_error = ""
        self._config = _default_config()
        try:
            self._config = self._load_config()
        except Exception as exc:  # noqa: BLE001 - plugin remains diagnosable
            self._config_error = f"微信插件配置损坏：{exc}"
            self._config = _default_config()
        self.account_alias = str(self._config.get("account_alias") or "wechat-local")
        self.engine = engine if engine is not None else LocalWeChatEngine(
            self.data_dir,
            account_alias=self.account_alias,
            logger=self.logger,
            now=self._now,
        )
        self._auto_stop = threading.Event()
        self._auto_thread: threading.Thread | None = None
        self._auto_interval = self._configured_poll_seconds()
        self._auto_signature: dict[str, Any] | None = None
        self._auto_state: dict[str, Any] = {
            "enabled": False,
            "intervalSeconds": self._auto_interval,
            "running": False,
            "lastCheckAt": None,
            "lastSuccessAt": None,
            "lastError": "",
            "lastStatus": "idle",
            "lastNew": 0,
            "nextCheckAt": None,
        }

    # -- config -----------------------------------------------------------------

    @property
    def config_path(self) -> Path:
        return self.data_dir / "plugin.json"

    def _load_config(self) -> dict[str, Any]:
        if not self.config_path.is_file():
            return _default_config()
        try:
            raw = json.loads(self.config_path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            raise ValueError(f"读不出 {self.config_path.name}") from exc
        if not isinstance(raw, dict) or raw.get("version") != 1:
            raise ValueError("版本不是 1")
        account_alias = raw.get("account_alias", "wechat-local")
        if not isinstance(account_alias, str) or not account_alias.strip():
            raise ValueError("account_alias 为空")
        selected = raw.get("selected_group_ids", [])
        if not isinstance(selected, list) or any(not isinstance(x, str) or not x for x in selected):
            raise ValueError("selected_group_ids 无效")
        groups = raw.get("groups", {})
        if not isinstance(groups, dict):
            raise ValueError("groups 无效")
        if any(not isinstance(key, str) or not isinstance(value, dict) for key, value in groups.items()):
            raise ValueError("groups 条目无效")
        defaults = raw.get("defaults", {})
        if not isinstance(defaults, dict):
            raise ValueError("defaults 无效")
        defaults = {
            "days": defaults.get("days", DEFAULT_DAYS),
            "media": defaults.get("media", DEFAULT_MEDIA),
            "types": defaults.get("types", list(DEFAULT_TYPES)),
        }
        if type(defaults["days"]) is not int or defaults["days"] <= 0:
            raise ValueError("defaults.days 无效")
        if type(defaults["media"]) is not bool:
            raise ValueError("defaults.media 无效")
        if not isinstance(defaults["types"], list) or not defaults["types"]:
            raise ValueError("defaults.types 无效")
        return {
            "version": 1,
            "account_alias": account_alias.strip(),
            "selected_group_ids": list(dict.fromkeys(x.strip() for x in selected if x.strip())),
            "groups": groups,
            "defaults": defaults,
        }

    def _save_config(self) -> None:
        self.data_dir.mkdir(parents=True, exist_ok=True)
        temp = self.config_path.with_name(f".{self.config_path.name}.{os.getpid()}.tmp")
        try:
            temp.write_text(json.dumps(self._config, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            os.replace(temp, self.config_path)
        finally:
            if temp.exists():
                temp.unlink(missing_ok=True)

    def _ensure_config_ok(self) -> None:
        if self._config_error:
            raise PluginError(
                "plugin_config_error",
                self._config_error,
                http_status=500,
                hint="请备份并删除 %LOCALAPPDATA%\\CSUCompanion\\wechat_plugin\\plugin.json 后重启启动器。",
            )

    # -- helpers ----------------------------------------------------------------

    def _group_meta(self, group_id: str) -> dict[str, Any]:
        stored = self._config.get("groups", {}).get(group_id)
        if not isinstance(stored, dict):
            return _empty_group_meta()
        meta = _empty_group_meta()
        meta.update(stored)
        meta.setdefault("name", "")
        return meta

    def _public_group(self, group_id: str, name: str, selected: bool) -> dict[str, Any]:
        meta = self._group_meta(group_id)
        return {
            "id": group_id,
            "name": name or meta.get("name") or group_id,
            "selected": selected,
            "lastSyncAt": meta.get("lastSyncAt"),
            "messageCount": int(meta.get("messageCount") or 0),
            "newCount": int(meta.get("newCount") or 0),
            "changedCount": int(meta.get("changedCount") or 0),
            "byType": meta.get("byType") or {},
            "projectableCount": int(meta.get("projectableCount") or 0),
            "lastMessageAt": meta.get("lastMessageAt"),
            "lastRange": meta.get("lastRange"),
        }

    def _probe(self) -> dict[str, Any]:
        try:
            result = self.engine.probe()
            if not isinstance(result, Mapping):
                raise ValueError("probe 返回格式无效")
            return dict(result)
        except Exception as exc:  # noqa: BLE001
            self.logger.warning("微信插件可用性检查失败：%s", exc)
            return {
                "available": False,
                "code": "unavailable",
                "message": "微信读取组件暂不可用",
                "hint": str(exc)[:200],
            }

    def _ffmpeg_available(self) -> bool:
        check = getattr(self.engine, "ffmpeg_available", None)
        if not callable(check):
            return False
        try:
            return bool(check())
        except Exception:  # noqa: BLE001
            return False

    def _activity_map(self) -> dict[str, int]:
        reader = getattr(self.engine, "group_activity", None)
        if not callable(reader):
            return {}
        try:
            raw = reader()
        except Exception as exc:  # noqa: BLE001 - fall back to saved/meta timestamps
            self.logger.warning("读取微信群活跃时间失败：%s", exc)
            return {}
        result: dict[str, int] = {}
        if isinstance(raw, Mapping):
            for key, value in raw.items():
                try:
                    result[str(key)] = int(value)
                except (TypeError, ValueError):
                    continue
        return result

    @staticmethod
    def _activity_sort_key(item: Mapping[str, Any]) -> tuple[bool, int, str]:
        """Most recently active groups first, like QQ's recent-contact ordering."""
        value = item.get("lastMessageAt")
        try:
            epoch = int(value) if value is not None else 0
        except (TypeError, ValueError):
            epoch = 0
        return (
            epoch <= 0,
            -epoch,
            str(item.get("groupName") or item.get("name") or item.get("groupId") or ""),
        )

    def _types_from_body(self, body: Mapping[str, Any]) -> set[str]:
        raw = body.get("types")
        if raw is None:
            raw = self._config.get("defaults", {}).get("types", list(DEFAULT_TYPES))
        if isinstance(raw, str):
            candidates = raw
        elif isinstance(raw, list) and all(isinstance(item, str) for item in raw):
            candidates = ",".join(raw)
        else:
            raise PluginError("invalid_request", "types 必须是字符串数组。")
        try:
            return bridge.parse_types(candidates)
        except bridge.BridgeError as exc:
            raise PluginError("invalid_request", str(exc)) from exc

    def _group_map(self, *, force: bool = False) -> dict[str, str]:
        try:
            groups = self.engine.list_groups(force=force)
        except EngineError as exc:
            status = 503 if exc.code in ("wechat_unavailable", "wechat_not_running") else 500
            raise PluginError(exc.code, exc.message, http_status=status, hint=exc.hint) from exc
        result: dict[str, str] = {}
        for item in groups:
            if isinstance(item, Mapping) and item.get("id") and item.get("name"):
                result[str(item["id"])] = str(item["name"])
        return result

    def _require_groups(self, requested: Any) -> tuple[list[str], dict[str, str]]:
        if requested is None:
            raw = self._config.get("selected_group_ids", [])
        elif isinstance(requested, list) and all(isinstance(item, str) and item.strip() for item in requested):
            raw = [item.strip() for item in requested]
        else:
            raise PluginError("invalid_request", "groupIds 必须是非空字符串数组。")
        group_ids = list(dict.fromkeys(raw))
        if not group_ids:
            raise PluginError(
                "no_groups_selected",
                "还没有选择要同步的微信群。",
                hint="先调用 /wechat/groups 获取群列表，再通过 /wechat/selection 或 /wechat/sync 的 groupIds 选择。",
            )
        known = self._group_map()
        missing = [gid for gid in group_ids if gid not in known]
        if missing:
            raise PluginError(
                "group_not_found",
                "没有找到所选微信群：" + "、".join(missing[:5]),
                hint="请刷新微信群列表后重新选择。",
            )
        return group_ids, known

    def _mark_selected(self, group_ids: list[str], known: Mapping[str, str]) -> None:
        self._config["selected_group_ids"] = list(group_ids)
        for gid in group_ids:
            meta = self._config["groups"].setdefault(gid, _empty_group_meta())
            meta["name"] = known.get(gid) or meta.get("name") or gid

    def _locked_error(self) -> PluginError:
        return PluginError(
            "wechat_busy",
            "微信同步或分析正在进行，请稍候。",
            http_status=409,
            hint="等待当前请求完成后再试。",
        )

    # -- auto polling -----------------------------------------------------------

    def _configured_poll_seconds(self) -> int:
        raw = os.environ.get(AUTO_POLL_ENV, "").strip()
        try:
            value = int(raw) if raw else AUTO_POLL_DEFAULT_SECONDS
        except ValueError:
            value = AUTO_POLL_DEFAULT_SECONDS
        return max(AUTO_POLL_MIN_SECONDS, min(3600, value))

    def auto_poll_status(self) -> dict[str, Any]:
        return {**self._auto_state, "intervalSeconds": self._auto_interval}

    def start_auto_poll(self, interval: float | None = None) -> bool:
        """Start the launcher-owned background poll; never called by tests/create_server."""
        disabled = os.environ.get(AUTO_POLL_DISABLE_ENV, "").strip().lower()
        if disabled in ("0", "false", "off", "no"):
            self._auto_state.update(enabled=False, running=False, lastStatus="disabled")
            return False
        if self._auto_thread is not None and self._auto_thread.is_alive():
            self._auto_state["enabled"] = True
            return True
        if interval is not None:
            try:
                self._auto_interval = max(1.0, min(3600.0, float(interval)))
            except (TypeError, ValueError):
                self._auto_interval = float(self._configured_poll_seconds())
        else:
            self._auto_interval = float(self._configured_poll_seconds())
        self._auto_stop.clear()
        self._auto_state.update(
            enabled=True,
            running=True,
            lastError="",
            lastStatus="idle",
            nextCheckAt=None,
        )
        self._auto_thread = threading.Thread(
            target=self._auto_loop,
            name="csu-wechat-auto-poll",
            daemon=True,
        )
        self._auto_thread.start()
        return True

    def stop_auto_poll(self) -> None:
        self._auto_stop.set()
        thread = self._auto_thread
        if thread is not None and thread.is_alive() and thread is not threading.current_thread():
            thread.join(timeout=2.0)
        self._auto_thread = None
        self._auto_state.update(enabled=False, running=False, nextCheckAt=None)

    def _auto_loop(self) -> None:
        try:
            while not self._auto_stop.is_set():
                interval = max(1.0, float(self._auto_interval))
                self._auto_state["nextCheckAt"] = int(self._now() + interval)
                if self._auto_stop.wait(interval):
                    break
                self._auto_state["nextCheckAt"] = None
                try:
                    self._auto_poll_once()
                except Exception:  # noqa: BLE001 - a poll failure must not kill the loop
                    self.logger.exception("微信自动轮询内部错误")
                    self._auto_state.update(
                        lastCheckAt=int(self._now()),
                        lastError="自动轮询内部错误",
                        lastStatus="error",
                    )
        finally:
            self._auto_state.update(running=False, enabled=False, nextCheckAt=None)

    def _tracked_group_ids(self) -> set[str]:
        ids: set[str] = set()
        for record in self._saved_records():
            messages = record.get("messages") or []
            first = messages[0] if messages and isinstance(messages[0], Mapping) else {}
            group_id = str(
                record.get("groupId") or record.get("groupAlias") or first.get("groupAlias") or ""
            )
            if group_id:
                ids.add(group_id)
        for group_id, meta in self._config.get("groups", {}).items():
            if isinstance(meta, Mapping) and meta.get("lastSyncAt"):
                ids.add(str(group_id))
        return ids

    def _auto_sync_start(self, now: int, tracked: list[str]) -> int:
        """Keep already-synced snapshot windows (capped at 90 days) while polling."""
        default_start = now - AUTO_SYNC_DAYS * 86400
        starts = [default_start]
        saved_by_group: dict[str, Mapping[str, Any]] = {}
        for record in self._saved_records():
            messages = record.get("messages") or []
            first = messages[0] if messages and isinstance(messages[0], Mapping) else {}
            group_id = str(
                record.get("groupId") or record.get("groupAlias") or first.get("groupAlias") or ""
            )
            if group_id:
                saved_by_group[group_id] = record
        for group_id in tracked:
            meta = self._group_meta(group_id)
            candidates = [meta.get("lastRange"), (saved_by_group.get(group_id) or {}).get("range")]
            for candidate in candidates:
                if not isinstance(candidate, Mapping):
                    continue
                try:
                    value = int(candidate.get("start_epoch"))
                except (TypeError, ValueError):
                    continue
                if 1 <= value <= now:
                    starts.append(value)
        return max(now - 90 * 86400, min(starts))

    def _auto_poll_once(self) -> dict[str, Any]:
        """One poll tick: only re-read WeChat when its local DB signature changed."""
        now = int(self._now())
        self._auto_state["lastCheckAt"] = now
        self._auto_state["lastError"] = ""
        if self._config_error:
            self._auto_state.update(lastStatus="error", lastError=self._config_error)
            return self.auto_poll_status()
        tracked_ids = self._tracked_group_ids()
        if not tracked_ids:
            self._auto_state.update(lastStatus="idle", lastNew=0, lastGroups=0)
            return self.auto_poll_status()
        probe = self._probe()
        if not probe.get("available"):
            self._auto_state.update(
                lastStatus="unavailable",
                lastNew=0,
                lastError=str(probe.get("message") or "微信不可用"),
            )
            return self.auto_poll_status()
        try:
            known = self._group_map()
        except PluginError as exc:
            self._auto_state.update(lastStatus="error", lastNew=0, lastError=f"{exc.code}: {exc.message}")
            return self.auto_poll_status()
        tracked = sorted(group_id for group_id in tracked_ids if group_id in known)
        if not tracked:
            self._auto_state.update(lastStatus="idle", lastNew=0, lastGroups=0)
            return self.auto_poll_status()
        self._auto_state["lastGroups"] = len(tracked)
        try:
            signature = self.engine.source_signature()
        except Exception:  # noqa: BLE001 - fake/older engines may not support it
            signature = None
        if signature is not None and self._auto_signature is not None and signature == self._auto_signature:
            self._auto_state.update(lastStatus="unchanged", lastNew=0)
            return self.auto_poll_status()
        try:
            start_epoch = self._auto_sync_start(now, tracked)
            result = self.sync(
                {
                    "groupIds": tracked,
                    "start": wx.epoch_to_iso(start_epoch),
                    "end": wx.epoch_to_iso(now + 1),
                    "media": True,
                    "analyze": True,
                },
                _preserve_selection=True,
            )
        except PluginError as exc:
            self._auto_state.update(
                lastStatus="error",
                lastNew=0,
                lastError=f"{exc.code}: {exc.message}",
            )
            return self.auto_poll_status()
        errors = result.get("errors") or []
        total_new = int(result.get("totalNew") or 0)
        analyze = result.get("analyze")
        status = "success"
        analysis_deferred = isinstance(analyze, Mapping) and analyze.get("ok") is False
        if errors:
            status = "partial"
            self._auto_state["lastError"] = "；".join(
                f"{item.get('groupName', '')}：{item.get('message', '')}" for item in errors
            )[:500]
        if analysis_deferred:
            # Keep the DB signature dirty so the next tick retries analysis when batch is free.
            self._auto_signature = None
            if not errors:
                status = "analysis_deferred"
                self._auto_state["lastError"] = str(
                    analyze.get("message") or analyze.get("code") or "AI 分析稍后重试"
                )[:500]
        self._auto_state.update(
            lastStatus=status,
            lastNew=total_new,
            lastSuccessAt=now if not errors else self._auto_state.get("lastSuccessAt"),
        )
        return self.auto_poll_status()

    # -- public dispatch --------------------------------------------------------

    def handle(self, action: str, body: Mapping[str, Any] | None, method: str) -> dict[str, Any]:
        action = str(action or "").strip("/")
        method = str(method or "").upper()
        if not isinstance(body, Mapping):
            raise PluginError("invalid_request", "请求体必须是 JSON 对象。")
        routes = {
            "status": ("GET", self.status),
            "overview": ("GET", self.overview),
            "groups": ("GET", self.groups),
            "groups/refresh": ("POST", lambda b: self.groups(b, force=True)),
            "selection": ("POST", self.selection),
            "sync": ("POST", self.sync),
            "analyze": ("POST", self.analyze),
        }
        if action not in routes:
            raise PluginError("not_found", "未找到微信插件接口。", http_status=404)
        expected, handler = routes[action]
        if method != expected:
            raise PluginError(
                "method_not_allowed",
                f"该接口仅接受 {expected}。",
                http_status=405,
            )
        return handler(dict(body))

    # -- endpoints --------------------------------------------------------------

    def status(self, body: Mapping[str, Any] | None = None) -> dict[str, Any]:
        del body
        if self._config_error:
            return {
                "ok": True,
                "apiVersion": API_VERSION,
                "plugin": {"name": PLUGIN_NAME, "title": PLUGIN_TITLE, "version": PLUGIN_VERSION},
                "available": False,
                "code": "plugin_config_error",
                "message": self._config_error,
                "hint": "请备份并删除 %LOCALAPPDATA%\\CSUCompanion\\wechat_plugin\\plugin.json 后重启启动器。",
                "busy": self._lock.locked(),
                "accountAlias": self.account_alias,
                "selectedGroupIds": [],
                "selectedGroups": [],
                "syncedGroups": [],
                "defaults": _default_config()["defaults"],
                "ffmpeg": False,
                "autoPoll": self.auto_poll_status(),
            }
        probe = self._probe()
        selected = list(self._config.get("selected_group_ids", []))
        synced = [
            self._public_group(gid, str(meta.get("name") or gid), gid in selected)
            for gid, meta in self._config.get("groups", {}).items()
            if isinstance(meta, Mapping) and meta.get("lastSyncAt")
        ]
        synced.sort(key=lambda item: (
            item.get("lastMessageAt") is None,
            -(int(item.get("lastMessageAt") or 0)),
            str(item.get("name") or item.get("id") or ""),
        ))
        return {
            "ok": True,
            "apiVersion": API_VERSION,
            "plugin": {"name": PLUGIN_NAME, "title": PLUGIN_TITLE, "version": PLUGIN_VERSION},
            "available": bool(probe.get("available")),
            "code": probe.get("code", "unavailable"),
            "message": probe.get("message", ""),
            "hint": probe.get("hint", ""),
            "busy": self._lock.locked(),
            "accountAlias": self.account_alias,
            "selectedGroupIds": selected,
            "selectedGroups": [
                {"id": gid, "name": str(self._group_meta(gid).get("name") or gid)} for gid in selected
            ],
            "syncedGroups": synced,
            "defaults": dict(self._config.get("defaults", {})),
            "ffmpeg": self._ffmpeg_available(),
            "autoPoll": self.auto_poll_status(),
        }

    def groups(self, body: Mapping[str, Any] | None = None, *, force: bool = False) -> dict[str, Any]:
        del body
        self._ensure_config_ok()
        known = self._group_map(force=force)
        activity = self._activity_map()
        selected = set(self._config.get("selected_group_ids", []))
        public = []
        for gid, name in known.items():
            item = self._public_group(gid, name, gid in selected)
            if gid in activity:
                item["lastMessageAt"] = activity[gid]
            public.append(item)
        public.sort(key=self._activity_sort_key)
        return {
            "ok": True,
            "apiVersion": API_VERSION,
            "available": True,
            "groups": public,
            "selectedGroupIds": [gid for gid in self._config.get("selected_group_ids", []) if gid in known],
        }

    def _saved_records(self) -> list[dict[str, Any]]:
        db_path = getattr(self.server, "academic_db_path", None)
        if not db_path or not Path(db_path).is_file():
            return []
        try:
            import wechat_import  # noqa: PLC0415 - desktop-layer module
            with closing(academic._connect(db_path)) as db:
                if not db.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='analysis_state'"
                ).fetchone():
                    return []
                records = wechat_import.saved(db)
                return [record for record in records if isinstance(record, Mapping)]
        except Exception as exc:  # noqa: BLE001 - overview can still use live state
            self.logger.warning("读取已保存微信记录失败：%s", exc)
            return []

    @staticmethod
    def _saved_public(record: Mapping[str, Any]) -> dict[str, Any]:
        messages = record.get("messages") or []
        first = messages[0] if messages and isinstance(messages[0], Mapping) else {}
        group_id = str(record.get("groupId") or record.get("groupAlias")
                       or first.get("groupAlias") or "")
        account = str(record.get("accountAlias") or first.get("accountAlias") or "")
        return {
            "id": str(record.get("id") or group_id),
            "groupId": group_id,
            "groupAlias": group_id,
            "accountAlias": account,
            "name": str(record.get("name") or group_id),
            "messageCount": int(record.get("messageCount") or len(messages)),
            "projectableCount": int(record.get("projectableCount") or len(messages)),
            "lastSyncAt": record.get("lastSyncAt"),
            "lastMessageAt": record.get("lastMessageAt"),
            "range": record.get("range"),
            "source": str(record.get("source") or "saved"),
        }

    def overview(self, body: Mapping[str, Any] | None = None) -> dict[str, Any]:
        """QQ-style live group list + already-saved WeChat records for onboarding/UI."""
        del body
        self._ensure_config_ok()
        probe = self._probe()
        saved = [self._saved_public(record) for record in self._saved_records()]
        saved.sort(key=lambda item: (-(int(item.get("lastSyncAt") or 0)), item["name"]))
        saved_by_group = {item["groupId"]: item for item in saved if item["groupId"]}
        base: dict[str, Any] = {
            "ok": True,
            "apiVersion": API_VERSION,
            "online": False,
            "code": probe.get("code", "unavailable"),
            "message": probe.get("message", ""),
            "hint": probe.get("hint", ""),
            "account": None,
            "groups": [],
            "synced": saved,
            "selectedGroupIds": list(self._config.get("selected_group_ids", [])),
        }
        if not probe.get("available"):
            return base
        try:
            known = self._group_map()
        except PluginError as exc:
            base.update(code=exc.code, message=exc.message, hint=exc.hint)
            return base
        activity = self._activity_map()
        selected = set(self._config.get("selected_group_ids", []))
        groups: list[dict[str, Any]] = []
        for gid, name in known.items():
            meta = self._group_meta(gid)
            record = saved_by_group.get(gid)
            groups.append({
                "groupId": gid,
                "groupName": name,
                "alias": gid,
                "selected": gid in selected,
                "synced": bool(record or meta.get("lastSyncAt")),
                "messageCount": int((record or {}).get("messageCount") or meta.get("messageCount") or 0),
                "projectableCount": int((record or {}).get("projectableCount") or meta.get("projectableCount") or 0),
                "lastSyncAt": (record or {}).get("lastSyncAt") or meta.get("lastSyncAt"),
                "lastMessageAt": activity.get(gid)
                    or (record or {}).get("lastMessageAt")
                    or meta.get("lastMessageAt"),
            })
        groups.sort(key=self._activity_sort_key)
        base.update(
            online=True,
            code="ready",
            message=probe.get("message", ""),
            hint="",
            account={"id": self.account_alias, "alias": self.account_alias, "nickname": "本机微信"},
            groups=groups,
        )
        return base

    def selection(self, body: Mapping[str, Any]) -> dict[str, Any]:
        self._ensure_config_ok()
        unknown = set(body) - _SELECTION_KEYS
        if unknown:
            raise PluginError("invalid_request", "selection 不支持字段：" + "、".join(sorted(unknown)))
        if "groupIds" not in body:
            raise PluginError("invalid_request", "缺少 groupIds。")
        raw = body.get("groupIds")
        if not isinstance(raw, list) or any(not isinstance(item, str) or not item.strip() for item in raw):
            raise PluginError("invalid_request", "groupIds 必须是字符串数组。")
        group_ids = list(dict.fromkeys(item.strip() for item in raw))
        if not self._lock.acquire(blocking=False):
            raise self._locked_error()
        try:
            known = self._group_map()
            missing = [gid for gid in group_ids if gid not in known]
            if missing:
                raise PluginError("group_not_found", "没有找到所选微信群：" + "、".join(missing[:5]))
            self._mark_selected(group_ids, known)
            self._save_config()
            return {
                "ok": True,
                "apiVersion": API_VERSION,
                "selectedGroupIds": group_ids,
                "selectedGroups": [{"id": gid, "name": known[gid]} for gid in group_ids],
            }
        finally:
            self._lock.release()

    def sync(self, body: Mapping[str, Any], *, _preserve_selection: bool = False) -> dict[str, Any]:
        self._ensure_config_ok()
        unknown = set(body) - _SYNC_KEYS
        if unknown:
            raise PluginError("invalid_request", "sync 不支持字段：" + "、".join(sorted(unknown)))
        if not self._lock.acquire(blocking=False):
            raise self._locked_error()
        previous_selected: list[str] | None = None
        try:
            types = self._types_from_body(body)
            media = body.get("media", self._config.get("defaults", {}).get("media", DEFAULT_MEDIA))
            analyze = body.get("analyze", False)
            if type(media) is not bool or type(analyze) is not bool:
                raise PluginError("invalid_request", "media 与 analyze 必须是布尔值。")
            all_history = body.get("all", False)
            if type(all_history) is not bool:
                raise PluginError("invalid_request", "all 必须是布尔值。")
            days = body.get("days")
            if days is None and "start" not in body and not all_history:
                days = self._config.get("defaults", {}).get("days", DEFAULT_DAYS)
            if days is not None and (type(days) is not int or days <= 0):
                raise PluginError("invalid_range", "days 必须是正整数。")
            start_text = body.get("start")
            end_text = body.get("end")
            if start_text is not None and not isinstance(start_text, str):
                raise PluginError("invalid_range", "start 必须是 ISO-8601 字符串。")
            if end_text is not None and not isinstance(end_text, str):
                raise PluginError("invalid_range", "end 必须是 ISO-8601 字符串。")
            now = int(self._now())
            try:
                start, end, _explicit_end = wx.resolve_range(
                    days=days,
                    start=start_text,
                    end=end_text,
                    all_history=all_history,
                    now=now,
                )
            except ValueError as exc:
                raise PluginError("invalid_range", str(exc)) from exc

            group_ids, known = self._require_groups(body.get("groupIds"))
            if _preserve_selection:
                previous_selected = list(self._config.get("selected_group_ids", []))
            self._mark_selected(group_ids, known)
            self._save_config()  # remember the explicit choice even if a group fails
            summaries: list[dict[str, Any]] = []
            errors: list[dict[str, Any]] = []
            for gid in group_ids:
                try:
                    summary = self.engine.sync_group(
                        gid, start=start, end=end, media=media, now=now
                    )
                except EngineError as exc:
                    errors.append({"groupId": gid, "groupName": known[gid], "code": exc.code,
                                   "message": exc.message, "hint": exc.hint})
                    continue
                except Exception as exc:  # noqa: BLE001
                    self.logger.exception("同步微信群失败：%s", gid)
                    errors.append({"groupId": gid, "groupName": known[gid], "code": "internal_error",
                                   "message": "微信同步内部错误。", "hint": str(exc)[:200]})
                    continue
                try:
                    persisted = self._persist_saved_group(gid, summary, now)
                except Exception as exc:  # noqa: BLE001
                    self.logger.exception("保存微信已读取记录失败：%s", gid)
                    errors.append({"groupId": gid, "groupName": known[gid], "code": "storage_error",
                                   "message": "已读取微信，但未能保存到本机微信记录。", "hint": str(exc)[:200]})
                    continue
                by_type = summary.get("byType") or {}
                projectable = sum(int(by_type.get(t, 0)) for t in types)
                ocr_count = int((persisted or {}).get("ocrTextCount") or 0)
                projectable += ocr_count
                last_message_at = None
                if summary.get("latest"):
                    try:
                        last_message_at = wx.parse_epoch(str(summary["latest"]))
                    except ValueError:
                        last_message_at = None
                meta = self._group_meta(gid)
                meta.update({
                    "name": summary.get("groupName") or known.get(gid) or meta.get("name") or gid,
                    "lastSyncAt": now,
                    "messageCount": int(summary.get("exported") or 0),
                    "newCount": int(summary.get("new") or 0),
                    "changedCount": int(summary.get("changed") or 0),
                    "byType": by_type,
                    "projectableCount": projectable,
                    "lastMessageAt": last_message_at,
                    "lastRange": summary.get("range"),
                })
                self._config["groups"][gid] = meta
                summaries.append({
                    "groupId": gid,
                    "groupName": meta["name"],
                    "exported": int(summary.get("exported") or 0),
                    "new": int(summary.get("new") or 0),
                    "changed": int(summary.get("changed") or 0),
                    "appended": int(summary.get("appended") or 0),
                    "byType": by_type,
                    "projectableCount": projectable,
                    "earliest": summary.get("earliest"),
                    "latest": summary.get("latest"),
                    "mediaDecoded": int(summary.get("mediaDecoded") or 0),
                    "ocrTextCount": ocr_count,
                    "lastSyncAt": now,
                    "range": summary.get("range"),
                })
            self._save_config()
            if not summaries:
                first = errors[0] if errors else {"code": "sync_failed", "message": "同步失败。"}
                status = 503 if first.get("code") == "wechat_unavailable" else 502
                raise PluginError(
                    str(first.get("code") or "sync_failed"),
                    str(first.get("message") or "同步失败。"),
                    http_status=status,
                    hint=str(first.get("hint") or "请查看启动器所在机器的微信状态后重试。"),
                )
            if not errors:
                try:
                    signature = self.engine.source_signature()
                    if signature is not None:
                        self._auto_signature = signature
                except Exception:  # noqa: BLE001 - auto poll is best-effort
                    pass
            analyze_result = None
            if analyze:
                try:
                    analyze_result = self._analyze_locked(
                        [item["groupId"] for item in summaries], types
                    )
                except PluginError as exc:
                    analyze_result = {
                        "ok": False,
                        "code": exc.code,
                        "message": exc.message,
                        "hint": exc.hint,
                    }
            return {
                "ok": True,
                "apiVersion": API_VERSION,
                "range": {
                    "start": wx.epoch_to_iso(start),
                    "endExclusive": wx.epoch_to_iso(end),
                    "startEpoch": int(start),
                    "endEpochExclusive": int(end),
                },
                "groups": summaries,
                "errors": errors,
                "totalExported": sum(item["exported"] for item in summaries),
                "totalNew": sum(item["new"] for item in summaries),
                "totalChanged": sum(item["changed"] for item in summaries),
                "selectedGroupIds": group_ids,
                "types": sorted(types),
                "analyze": analyze_result,
            }
        finally:
            if previous_selected is not None:
                self._config["selected_group_ids"] = previous_selected
                try:
                    self._save_config()
                except Exception:  # noqa: BLE001 - preserve original sync outcome
                    pass
            self._lock.release()

    def analyze(self, body: Mapping[str, Any]) -> dict[str, Any]:
        self._ensure_config_ok()
        unknown = set(body) - _ANALYZE_KEYS
        if unknown:
            raise PluginError("invalid_request", "analyze 不支持字段：" + "、".join(sorted(unknown)))
        if not self._lock.acquire(blocking=False):
            raise self._locked_error()
        try:
            types = self._types_from_body(body)
            if body.get("groupIds") is None:
                group_ids = list(self._config.get("selected_group_ids", []))
            else:
                raw = body.get("groupIds")
                if not isinstance(raw, list) or any(not isinstance(item, str) or not item.strip() for item in raw):
                    raise PluginError("invalid_request", "groupIds 必须是字符串数组。")
                group_ids = list(dict.fromkeys(item.strip() for item in raw))
            if not group_ids:
                raise PluginError("no_groups_selected", "还没有选择要分析的微信群。")
            return self._analyze_locked(group_ids, types)
        finally:
            self._lock.release()

    # -- projection -> existing academic/run ------------------------------------

    def _existing_saved_record(self, group_id: str) -> dict[str, Any] | None:
        for record in self._saved_records():
            messages = record.get("messages") or []
            first = messages[0] if messages and isinstance(messages[0], Mapping) else {}
            if str(record.get("groupId") or record.get("groupAlias")
                   or first.get("groupAlias") or "") == group_id:
                return dict(record)
        return None

    def _ocr_image_messages(
        self,
        snapshot: Mapping[str, Any],
        *,
        account_alias: str,
        group_id: str,
        existing: Mapping[str, Any] | None,
    ) -> tuple[list[dict[str, Any]], int]:
        """OCR decoded image attachments into stable ``ocr-...`` projectable rows.

        Only images that were decoded locally (``media:true``) are considered.
        Existing OCR rows are reused by stable source-message id so polling does
        not re-run recognition for unchanged images.  Nothing here sends data
        over the network; model exposure happens only when the resulting text
        is saved into the unified projectable store.
        """
        image_messages = [
            message for message in (snapshot.get("messages") or [])
            if isinstance(message, Mapping) and message.get("message_type") == "image"
        ]
        if not image_messages:
            return [], 0
        existing_ocr: dict[str, str] = {}
        for message in (existing or {}).get("messages") or []:
            if not isinstance(message, Mapping):
                continue
            identifier = str(message.get("id") or "")
            text = str(message.get("text") or "").strip()
            if identifier.startswith("ocr-") and text:
                existing_ocr[identifier] = text
        try:
            import screenshots  # noqa: PLC0415 - backend OCR helper
        except Exception as exc:  # noqa: BLE001 - OCR is optional
            self.logger.warning("OCR 组件不可用：%s", exc)
            return [], 0
        rows: dict[str, dict[str, Any]] = {}
        for index, message in enumerate(image_messages):
            source_id = str(
                message.get("message_id")
                or f"{group_id}:{message.get('local_id') or message.get('server_id') or index}"
            )
            ocr_id = "ocr-" + hashlib.sha256(
                ("wechat-ocr\0" + account_alias + "\0" + group_id + "\0" + source_id).encode("utf-8")
            ).hexdigest()
            try:
                sent_at = wx.parse_epoch(str(message.get("timestamp") or ""))
            except ValueError:
                continue
            if ocr_id in existing_ocr:
                rows[ocr_id] = {
                    "id": ocr_id,
                    "text": existing_ocr[ocr_id],
                    "sentAt": int(sent_at),
                    "groupAlias": group_id,
                    "accountAlias": account_alias,
                }
                continue
            decoded: list[tuple[int, str]] = []
            for attachment in message.get("attachments") or []:
                if not isinstance(attachment, Mapping):
                    continue
                path = str(attachment.get("decoded_path") or "").strip()
                if not path:
                    continue
                priority = 0 if attachment.get("decoded_from") == "full" else 1
                if (priority, path) not in decoded:
                    decoded.append((priority, path))
            decoded.sort(key=lambda item: item[0])
            texts: list[str] = []
            for _priority, path in decoded[:3]:
                try:
                    raw = Path(path).read_bytes()
                    if not raw or len(raw) > 6 * 1024 * 1024:
                        continue
                    result = screenshots.recognize(base64.b64encode(raw).decode("ascii"))
                except Exception:  # noqa: BLE001 - one bad image must not abort sync
                    continue
                if isinstance(result, Mapping) and isinstance(result.get("text"), str):
                    text = result["text"].strip()
                    if text:
                        texts.append(text)
            combined = "\n".join(texts).strip()[:OCR_MAX_CHARS]
            if combined:
                rows[ocr_id] = {
                    "id": ocr_id,
                    "text": combined,
                    "sentAt": int(sent_at),
                    "groupAlias": group_id,
                    "accountAlias": account_alias,
                }
        ordered = sorted(rows.values(), key=lambda item: (int(item["sentAt"]), str(item["id"])))
        return ordered, len(ordered)

    def _persist_saved_group(
        self,
        group_id: str,
        summary: Mapping[str, Any],
        now: int,
    ) -> dict[str, Any] | None:
        """Mirror the readable text/announcements into the shared saved-records store.

        Snapshot selection (``wechat_import``) and real DB reading therefore feed
        the same batch/search/mobile paths.  Full messages, images and raw fields
        remain in the plugin snapshot dir.
        """
        snapshot = self.engine.load_snapshot(group_id)
        if snapshot is None:
            raise EngineError("snapshot_invalid", "同步后未找到快照，无法保存微信记录。")
        conversation = snapshot.get("conversation") or {}
        if str(conversation.get("id") or "") != group_id:
            raise EngineError("snapshot_invalid", "同步快照的群标识不一致，无法保存微信记录。")
        account = str(snapshot.get("account_alias") or self.account_alias)
        try:
            rows, _stats = bridge.project_messages(
                snapshot.get("messages") or [],
                account_alias=account,
                group_alias=group_id,
                include_types=set(DEFAULT_TYPES),
                conversation_id=group_id,
            )
        except bridge.BridgeError as exc:
            raise EngineError("snapshot_invalid", str(exc)) from exc
        existing = self._existing_saved_record(group_id)
        ocr_rows, ocr_count = self._ocr_image_messages(
            snapshot,
            account_alias=account,
            group_id=group_id,
            existing=existing,
        )
        if ocr_rows:
            seen_ids = {str(message.get("id") or "") for message in rows}
            rows.extend(message for message in ocr_rows if str(message.get("id") or "") not in seen_ids)
        if not rows:
            return None
        by_type: dict[str, int] = {}
        for message in snapshot.get("messages") or []:
            kind = str(message.get("message_type") or "other")
            by_type[kind] = by_type.get(kind, 0) + 1
        last_message_at = max(int(message["sentAt"]) for message in rows)
        record = {
            "id": group_id,
            "groupId": group_id,
            "groupAlias": group_id,
            "accountAlias": account,
            "name": str(summary.get("groupName") or conversation.get("name") or group_id),
            "messages": rows,
            "range": snapshot.get("range") or summary.get("range"),
            "byType": by_type,
            "messageCount": int(summary.get("exported") or len(snapshot.get("messages") or [])),
            "projectableCount": len(rows),
            "lastMessageAt": last_message_at,
            "lastSyncAt": int(now),
            "source": "wechat-local",
            "ocrTextCount": int(ocr_count),
        }
        import wechat_import  # noqa: PLC0415 - desktop-layer saved store

        wechat_import.merge_saved(self.server.academic_db_path, [record])
        return record

    def _analyze_locked(self, group_ids: list[str], types: set[str]) -> dict[str, Any]:
        missing: list[str] = []
        projected: list[dict[str, Any]] = []
        group_results: list[dict[str, Any]] = []
        group_records: list[dict[str, str]] = []
        for gid in group_ids:
            try:
                snapshot = self.engine.load_snapshot(gid)
            except EngineError as exc:
                status = 500
                raise PluginError(exc.code, exc.message, http_status=status, hint=exc.hint) from exc
            if snapshot is None:
                missing.append(gid)
                continue
            conversation = snapshot.get("conversation") or {}
            if str(conversation.get("id") or "") != gid:
                raise PluginError("snapshot_invalid", "微信快照的会话与所选群不一致，请重新同步。", http_status=500)
            account_alias = str(snapshot.get("account_alias") or self.account_alias)
            group_name = str(conversation.get("name") or self._group_meta(gid).get("name") or gid)
            try:
                group_projection, _stats = bridge.project_messages(
                    snapshot.get("messages") or [],
                    account_alias=account_alias,
                    group_alias=gid,
                    include_types=types,
                    conversation_id=gid,
                )
            except bridge.BridgeError as exc:
                raise PluginError("snapshot_invalid", str(exc), http_status=500) from exc
            if "text" in types:
                # OCR rows live in the unified saved store (not in the raw snapshot).
                # Include them in the submitted count and payload; batch dedupes
                # against the same saved records it reads on its own.
                existing = self._existing_saved_record(gid)
                seen_ids = {str(message.get("id") or "") for message in group_projection}
                for message in (existing or {}).get("messages") or []:
                    if not isinstance(message, Mapping):
                        continue
                    identifier = str(message.get("id") or "")
                    if identifier.startswith("ocr-") and identifier not in seen_ids:
                        group_projection.append({
                            "id": identifier,
                            "text": str(message.get("text") or ""),
                            "sentAt": int(message.get("sentAt") or 0),
                            "groupAlias": gid,
                            "accountAlias": account_alias,
                        })
            group_records.append({"accountAlias": account_alias, "groupAlias": gid, "groupName": group_name})
            group_results.append({
                "groupId": gid,
                "groupName": group_name,
                "projected": len(group_projection),
            })
            projected.extend(group_projection)
        if missing:
            names = [str(self._group_meta(gid).get("name") or gid) for gid in missing]
            raise PluginError(
                "no_snapshot",
                "以下群还没有同步快照：" + "、".join(names[:5]),
                http_status=409,
                hint="先调用 POST /wechat/sync 完成本地同步，再调用 analyze。",
            )
        if not projected:
            return {
                "ok": True,
                "apiVersion": API_VERSION,
                "started": False,
                "code": "no_projectable",
                "message": "快照里没有可投影的文本或群公告消息。",
                "submitted": 0,
                "groups": group_results,
                "types": sorted(types),
            }
        projected.sort(key=lambda item: (item["sentAt"], item["id"]))
        size = len(json.dumps({"messages": projected}, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
        if size > bridge.MAX_BODY_BYTES:
            raise PluginError(
                "projection_too_large",
                "待分析消息超过 32 MiB 上限。",
                http_status=413,
                hint="请先按较短时间范围重新同步各群后再分析。",
            )
        remember = getattr(self.server.batch, "remember_groups", None)
        if callable(remember):
            try:
                remember(group_records)
            except Exception as exc:  # noqa: BLE001 - context enrichment is optional
                self.logger.warning("登记微信群名称失败：%s", exc)
        try:
            result = self.server.batch.handle("run", {"messages": projected})
        except Exception as exc:  # noqa: BLE001
            self.logger.exception("提交微信消息到 AI 分析失败")
            raise PluginError("internal_error", "提交到 AI 分析失败。", http_status=500, hint=str(exc)[:200]) from exc
        if isinstance(result, Mapping) and result.get("started") is True:
            return {
                "ok": True,
                "apiVersion": API_VERSION,
                "started": True,
                "submitted": len(projected),
                "groups": group_results,
                "types": sorted(types),
                "batch": dict(result),
            }
        code = str((result or {}).get("error") or "batch_rejected") if isinstance(result, Mapping) else "batch_rejected"
        if code in ("batch_busy", "batch_paused"):
            raise PluginError(
                code,
                "现有 AI 分析正忙或已暂停，消息尚未提交。" if code == "batch_busy" else "AI 分析已暂停，消息尚未提交。",
                http_status=409,
                hint="稍后重试，或在侧栏恢复分析后再点「分析微信消息」。",
            )
        if code == "invalid_message":
            raise PluginError("invalid_message", "投影消息格式无效。", http_status=400)
        raise PluginError(code, "AI 分析没有接受本次提交。", http_status=500)

    def close(self) -> None:
        self.stop_auto_poll()
        close = getattr(self.engine, "close", None)
        if callable(close):
            try:
                close()
            except Exception:  # noqa: BLE001
                self.logger.warning("关闭微信插件引擎失败", exc_info=True)


__all__ = [
    "PLUGIN_NAME",
    "PLUGIN_TITLE",
    "PLUGIN_VERSION",
    "WeChatPlugin",
    "default_data_dir",
]
