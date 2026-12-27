"""Local WeChat source adapter used by the built-in WeChat plugin.

The heavy lifting stays in ``sources/wechat_local_export.py`` (already verified
on real WeChat 4.2.1.57).  This module gives the plugin a stable, path-aware
engine boundary so the HTTP/plugin layer never needs to know about source module layouts.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import sys
import time
from pathlib import Path
from typing import Any, Callable, Mapping

_CSU_ROOT = Path(__file__).resolve().parents[3]
_FRONTEND_DIR = Path(__file__).resolve().parents[2]
for _path in (_CSU_ROOT, _FRONTEND_DIR):
    if str(_path) not in sys.path:
        sys.path.insert(0, str(_path))

from sources import wechat_local_export as wx  # noqa: E402
from sources import wechat_media as media  # noqa: E402


class EngineError(RuntimeError):
    """Expected failure in the local WeChat engine (not an HTTP concern)."""

    def __init__(self, code: str, message: str, *, hint: str = "") -> None:
        super().__init__(message)
        self.code = str(code)
        self.message = str(message)
        self.hint = str(hint)


def _decoded_image_count(snapshot: Mapping[str, Any]) -> int:
    count = 0
    for message in snapshot.get("messages") or []:
        if message.get("message_type") != "image":
            continue
        for attachment in message.get("attachments") or []:
            if isinstance(attachment, Mapping) and attachment.get("decoded_path"):
                count += 1
                break
    return count


class LocalWeChatEngine:
    """Read-only access to one local WeChat account, scoped to a plugin data dir."""

    def __init__(
        self,
        data_dir: str | Path,
        *,
        account_alias: str = "wechat-local",
        source_factory: Callable[[], Any] | None = None,
        ffmpeg: str | None = None,
        logger: logging.Logger | None = None,
        now: Callable[[], float] | None = None,
    ) -> None:
        self.data_dir = Path(data_dir)
        self.account_alias = account_alias
        self.ffmpeg = ffmpeg
        self.logger = logger or logging.getLogger("csu.wechat_plugin")
        self._source_factory = source_factory
        self._source: Any | None = None
        self._now = now or time.time

    # -- layout -----------------------------------------------------------------

    @staticmethod
    def group_key(group_id: str) -> str:
        return hashlib.sha256(str(group_id).encode("utf-8")).hexdigest()[:24]

    def group_dir(self, group_id: str) -> Path:
        return self.data_dir / "groups" / self.group_key(group_id)

    def snapshot_path(self, group_id: str) -> Path:
        return self.group_dir(group_id) / "snapshot.json"

    def state_path(self, group_id: str) -> Path:
        return self.group_dir(group_id) / "state.json"

    def new_path(self, group_id: str) -> Path:
        return self.group_dir(group_id) / "new.jsonl"

    # -- availability -----------------------------------------------------------

    def probe(self) -> dict[str, Any]:
        """Cheap availability probe.  Does not scan process memory for keys."""
        try:
            from noticehub.receivers import wechat_receiver as wr  # noqa: PLC0415

            storage = wr.locate_storage()
            if storage is None:
                hint = ""
                try:
                    hint = wr.storage_unavailable_hint()
                except Exception:  # noqa: BLE001
                    pass
                return {
                    "available": False,
                    "code": "storage_not_found",
                    "message": "未找到本机微信数据目录",
                    "hint": hint or "请确认电脑微信已登录；或在微信设置中确认文件存储位置。",
                }
            try:
                pids = wr.find_pids()
            except Exception as exc:  # noqa: BLE001
                return {
                    "available": False,
                    "code": "wechat_not_running",
                    "message": "未检测到运行中的微信 4.x",
                    "hint": str(exc) or "请先登录电脑微信并保持运行。",
                }
            if not pids:
                return {
                    "available": False,
                    "code": "wechat_not_running",
                    "message": "未检测到运行中的微信 4.x",
                    "hint": "请先登录电脑微信并保持运行。",
                }
            return {
                "available": True,
                "code": "ready",
                "message": "微信本地数据可用",
                "hint": "",
            }
        except Exception as exc:  # noqa: BLE001
            self.logger.warning("微信插件探测失败：%s", exc)
            return {
                "available": False,
                "code": "unavailable",
                "message": "微信读取组件暂不可用",
                "hint": str(exc)[:200],
            }

    def ffmpeg_available(self) -> bool:
        return self._resolve_ffmpeg() is not None

    def _resolve_ffmpeg(self) -> str | None:
        """CSU_FFMPEG / PATH first; on this workstation also Oopz's local build."""
        try:
            found = media.find_ffmpeg(self.ffmpeg)
            if found:
                return found
            local = os.environ.get("LOCALAPPDATA")
            if local:
                candidate = Path(local) / "oopz" / "ffmpeg.exe"
                if candidate.is_file():
                    return str(candidate)
            return None
        except Exception:  # noqa: BLE001
            return None

    # -- source -----------------------------------------------------------------

    def _get_source(self, *, force: bool = False) -> Any:
        if force:
            self._source = None
        if self._source is not None:
            return self._source
        try:
            if self._source_factory is not None:
                source = self._source_factory()
            else:
                source = wx.WechatLocalSource(logger=self.logger)
        except wx.WechatLocalError as exc:
            raise EngineError("wechat_unavailable", str(exc)) from exc
        except Exception as exc:  # noqa: BLE001
            raise EngineError("wechat_unavailable", "无法打开微信本地数据库。", hint=str(exc)[:300]) from exc
        self._source = source
        return source

    def list_groups(self, *, force: bool = False) -> list[dict[str, str]]:
        source = self._get_source(force=force)
        try:
            raw = source.list_groups()
        except wx.WechatLocalError as exc:
            raise EngineError("wechat_unavailable", str(exc)) from exc
        except Exception as exc:  # noqa: BLE001
            raise EngineError("wechat_unavailable", "读取微信群列表失败。", hint=str(exc)[:300]) from exc
        groups: list[dict[str, str]] = []
        for item in raw:
            group_id = str(item.get("id") or "").strip()
            name = str(item.get("name") or "").strip()
            if group_id and name:
                groups.append({"id": group_id, "name": name})
        return groups

    def group_activity(self) -> dict[str, int]:
        """Best-effort ``{group_id: latest_message_epoch}`` for activity sorting."""
        source = self._get_source()
        reader = getattr(source, "group_activity", None)
        if not callable(reader):
            return {}
        try:
            raw = reader()
        except Exception as exc:  # noqa: BLE001 - sorting falls back to saved meta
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

    def source_signature(self) -> dict[str, Any] | None:
        """Cheap local-DB change signature for auto polling; never contains content."""
        source = self._get_source()
        reader = getattr(source, "source_signature", None)
        if not callable(reader):
            return None
        try:
            raw = reader()
            return dict(raw) if isinstance(raw, Mapping) else None
        except Exception as exc:  # noqa: BLE001
            self.logger.warning("读取微信数据变化签名失败：%s", exc)
            return None

    # -- sync / read ------------------------------------------------------------

    def sync_group(
        self,
        group_id: str,
        *,
        start: int,
        end: int,
        media: bool = False,
        now: int | None = None,
    ) -> dict[str, Any]:
        """Read one group's [start, end) window and persist plugin-owned outputs."""
        source = self._get_source()
        if media:
            source.media_dir = self.data_dir / "media"
            source.ffmpeg = self._resolve_ffmpeg()
        else:
            source.media_dir = None
        runner = wx.ExportRunner(
            source,
            group=group_id,
            out=self.snapshot_path(group_id),
            state=self.state_path(group_id),
            new_out=self.new_path(group_id),
            account_alias=self.account_alias,
            logger=self.logger,
        )
        try:
            result = runner.scan_and_publish(
                start=start,
                end=end,
                now=int(now if now is not None else self._now()),
            )
        except wx.GroupSelectionError as exc:
            raise EngineError("group_not_found", str(exc)) from exc
        except wx.WechatLocalError as exc:
            raise EngineError("sync_failed", "读取微信群历史失败。", hint=str(exc)[:500]) from exc
        except Exception as exc:  # noqa: BLE001
            self.logger.exception("微信同步内部错误")
            raise EngineError("internal_error", "微信同步内部错误。", hint=str(exc)[:300]) from exc

        snapshot = result["snapshot"]
        stats = result["outcome"]["stats"]
        return {
            "groupId": result["outcome"]["group_id"],
            "groupName": result["outcome"]["group_name"],
            "exported": int(stats["exported"]),
            "new": int(result["new_count"]),
            "changed": int(result["changed_count"]),
            "appended": int(result["appended"]),
            "byType": stats["by_type"],
            "sourceRows": int(stats["source_rows_in_range"]),
            "earliest": stats["earliest"],
            "latest": stats["latest"],
            "range": snapshot["range"],
            "mediaDecoded": _decoded_image_count(snapshot),
            "mediaRequested": bool(media),
        }

    def load_snapshot(self, group_id: str) -> dict[str, Any] | None:
        path = self.snapshot_path(group_id)
        if not path.is_file():
            return None
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            raise EngineError("snapshot_invalid", "微信快照读不出来，请重新同步。", hint=str(exc)[:300]) from exc
        if not isinstance(payload, dict) or payload.get("schema") != wx.SNAPSHOT_SCHEMA:
            raise EngineError("snapshot_invalid", "微信快照格式不正确，请重新同步。")
        if not isinstance(payload.get("messages"), list):
            raise EngineError("snapshot_invalid", "微信快照缺少消息列表，请重新同步。")
        return payload

    def close(self) -> None:
        self._source = None


__all__ = ["EngineError", "LocalWeChatEngine"]
