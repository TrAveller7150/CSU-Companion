"""CSU Companion QQ 消息中心本地启动器（仅标准库）。

在 127.0.0.1 的随机端口上提供 frontend/dist 静态资源、受随机临时令牌保护的
只读快照接口、同一令牌前缀下的本机 QQ 选群同步 API 与学业提取接口；不记录请求、
不输出令牌、不启用 CORS、不接受任意文件路径。默认打开浏览器并自动载入本机默认
快照；关闭窗口或按 Ctrl+C 停止，并清理自己启动的本地模型进程。
"""

from __future__ import annotations

import argparse
import hmac
import json
import mimetypes
import os
import secrets
import socketserver
import sys
import threading
import webbrowser
from collections.abc import Mapping
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlsplit

_FRONTEND_DIR = Path(__file__).resolve().parent
if str(_FRONTEND_DIR) not in sys.path:
    sys.path.insert(0, str(_FRONTEND_DIR))
import batch
import reminders
import academic  # noqa: E402
import timetable  # noqa: E402
import llama_wrapper  # noqa: E402
import qq_sync  # noqa: E402
from plugins import PluginError, load_builtin_plugins  # noqa: E402

PRIMARY_SNAPSHOT_NAME = "CSU-class-7d.json"
FALLBACK_SNAPSHOT_NAME = "group-history.json"
SNAPSHOT_KIND = "csu-companion-snapshot"
SNAPSHOT_ROUTE_PREFIX = "/__snapshot/"
MAX_SNAPSHOT_BYTES = 32 * 1024 * 1024
API_ROUTE_PREFIX = "/api/"
MAX_API_BODY_BYTES = 8192
MAX_PLUGIN_BODY_BYTES = 64 * 1024
MAX_ACADEMIC_BODY_BYTES = 64 * 1024
BATCH_ACTIONS = ("answer", "status", "run", "pause", "resume", "configure", "setup-model", "ignore", "undo-auto", "study")
import planner

ACADEMIC_ACTIONS = (
    *planner.ACTIONS,
    "extract",
    "save",
    "list",
    "history",
    "complete", "unschedule", "ocr", "screenshot",
    "timetable",
    "import-timetable",
    "setup-status", "setup-finish", "wechat-sources", "wechat-search", "saved-messages", "image-source", "agent",
    "school-status", "school-start", "school-skip", "school-apply", "school-progress",
    *BATCH_ACTIONS, "qq-login", "review-plan", "accept-review",
)

STATIC_CSP = (
    "default-src 'self'; "
    "script-src 'self'; "
    "style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data:; "
    "font-src 'self'; "
    "connect-src 'self'; "
    "object-src 'none'; "
    "base-uri 'none'; "
    "form-action 'none'; "
    "frame-ancestors 'none'"
)

_MIME_OVERRIDES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml; charset=utf-8",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".webp": "image/webp",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".txt": "text/plain; charset=utf-8",
}


def default_exports_dir(env: Mapping[str, str] | None = None) -> Path:
    """返回 %LOCALAPPDATA%/CSUCompanion/exports；仅在启动时使用。"""
    values = os.environ if env is None else env
    base = values.get("LOCALAPPDATA")
    root = Path(base) if base else Path.home() / "AppData" / "Local"
    return root / "CSUCompanion" / "exports"


def default_academic_db_path(env: Mapping[str, str] | None = None) -> Path:
    """返回 %LOCALAPPDATA%/CSUCompanion/academic.sqlite3。"""
    values = os.environ if env is None else env
    base = values.get("LOCALAPPDATA")
    root = Path(base) if base else Path.home() / "AppData" / "Local"
    return root / "CSUCompanion" / "academic.sqlite3"


def _snapshot_envelope(
    *,
    available: bool,
    source: str | None,
    fallback: bool,
    content: str | None = None,
    reason: str | None = None,
    checked: list[str] | None = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "kind": SNAPSHOT_KIND,
        "apiVersion": 1,
        "available": available,
        "source": source,
        "fallback": fallback,
    }
    if available:
        payload["content"] = content if content is not None else ""
    else:
        payload["reason"] = reason
        payload["checked"] = checked if checked is not None else []
    return payload


def _load_snapshot_candidate(
    directory: Path,
    name: str,
    *,
    fallback: bool,
    max_bytes: int,
) -> tuple[dict[str, Any] | None, bool]:
    """只读取 directory/name 这一个固定文件；返回 (响应, 是否已命中候选文件)。"""
    path = directory / name
    try:
        present = path.is_file()
    except OSError:
        return (
            _snapshot_envelope(
                available=False,
                source=name,
                fallback=fallback,
                reason="unreadable",
                checked=[name],
            ),
            True,
        )
    if not present:
        return None, False

    try:
        with path.open("rb") as handle:
            raw = handle.read(max_bytes + 1)
    except FileNotFoundError:
        return None, False
    except OSError:
        return (
            _snapshot_envelope(
                available=False,
                source=name,
                fallback=fallback,
                reason="unreadable",
                checked=[name],
            ),
            True,
        )

    if len(raw) > max_bytes:
        return (
            _snapshot_envelope(
                available=False,
                source=name,
                fallback=fallback,
                reason="too_large",
                checked=[name],
            ),
            True,
        )

    try:
        content = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        return (
            _snapshot_envelope(
                available=False,
                source=name,
                fallback=fallback,
                reason="unreadable",
                checked=[name],
            ),
            True,
        )

    return (
        _snapshot_envelope(
            available=True,
            source=name,
            fallback=fallback,
            content=content,
        ),
        True,
    )


def build_snapshot_payload(
    exports_dir: str | Path,
    *,
    max_bytes: int = MAX_SNAPSHOT_BYTES,
) -> dict[str, Any]:
    """只读载入默认快照：主文件缺失时才回退；读取或校验失败不静默回退。"""
    directory = Path(exports_dir)
    checked: list[str] = []

    primary_payload, primary_present = _load_snapshot_candidate(
        directory,
        PRIMARY_SNAPSHOT_NAME,
        fallback=False,
        max_bytes=max_bytes,
    )
    checked.append(PRIMARY_SNAPSHOT_NAME)
    if primary_present and primary_payload is not None:
        return primary_payload

    fallback_payload, fallback_present = _load_snapshot_candidate(
        directory,
        FALLBACK_SNAPSHOT_NAME,
        fallback=True,
        max_bytes=max_bytes,
    )
    checked.append(FALLBACK_SNAPSHOT_NAME)
    if fallback_present and fallback_payload is not None:
        return fallback_payload

    return _snapshot_envelope(
        available=False,
        source=None,
        fallback=False,
        reason="missing",
        checked=checked,
    )


def encode_snapshot_payload(payload: Mapping[str, Any]) -> bytes:
    return json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def describe_snapshot(payload: Mapping[str, Any]) -> str:
    """启动提示用的来源摘要，不包含用户目录或令牌。"""
    if payload.get("available"):
        source = str(payload.get("source") or "本机快照")
        return f"{source}（回退载入）" if payload.get("fallback") else source
    if payload.get("reason") == "missing":
        return "未找到默认快照（空态）"
    source = payload.get("source")
    reason = payload.get("reason") or "unavailable"
    return f"{source or '本机快照'} 不可用（{reason}）"


def expected_host(port: int) -> str:
    return f"127.0.0.1:{port}"


def is_allowed_host(value: str | None, port: int) -> bool:
    return value is not None and value == expected_host(port)


def is_allowed_origin(value: str | None, port: int) -> bool:
    return value is None or value == f"http://{expected_host(port)}"


def constant_time_equals(left: str, right: str) -> bool:
    return hmac.compare_digest(left.encode("utf-8"), right.encode("utf-8"))


def _unique_json_object(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate field")
        result[key] = value
    return result


def _reject_json_constant(value: str) -> Any:
    raise ValueError(f"invalid constant: {value}")


def parse_api_json_body(raw: bytes) -> dict[str, Any]:
    """解析限长 JSON POST 请求体；拒绝重复字段、非有限数值与非对象顶层。"""
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise ValueError("invalid utf-8") from exc
    parsed = json.loads(
        text,
        object_pairs_hook=_unique_json_object,
        parse_constant=_reject_json_constant,
    )
    if not isinstance(parsed, dict):
        raise ValueError("body must be object")
    return parsed


def content_type_for(path: Path) -> str:
    suffix = path.suffix.lower()
    override = _MIME_OVERRIDES.get(suffix)
    if override is not None:
        return override
    guessed, _ = mimetypes.guess_type(path.name)
    return guessed or "application/octet-stream"


def resolve_static_path(dist_root: Path, request_path: str) -> Path | None:
    """把 URL 路径安全映射到 dist 内文件；拒绝穿越、目录与 dist 外路径。"""
    if not isinstance(request_path, str) or not request_path.startswith("/"):
        return None
    if "\x00" in request_path or "\\" in request_path:
        return None
    try:
        decoded = unquote(request_path, errors="strict")
    except (UnicodeDecodeError, ValueError):
        return None
    if "\x00" in decoded or "\\" in decoded or not decoded.startswith("/"):
        return None

    relative = decoded[1:]
    if relative == "":
        relative = "index.html"
    parts = relative.split("/")
    for part in parts:
        if part in ("", ".", "..") or part.startswith(".") or ":" in part:
            return None

    try:
        root = dist_root.resolve(strict=True)
    except (OSError, RuntimeError):
        return None
    try:
        candidate = root.joinpath(*parts).resolve(strict=True)
    except (OSError, RuntimeError):
        return None
    try:
        if not candidate.is_relative_to(root) or not candidate.is_file():
            return None
    except OSError:
        return None
    return candidate


def browser_url(port: int, token: str) -> str:
    return f"http://127.0.0.1:{port}/#snapshot={token}"


class MessageCenterHandler(BaseHTTPRequestHandler):
    server_version = "CSUCompanionLocal"
    sys_version = ""

    def version_string(self) -> str:
        return "CSUCompanionLocal"

    # 不记录请求行、路径、令牌或错误细节。
    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        return

    def log_error(self, format: str, *args: Any) -> None:  # noqa: A002
        return

    def do_GET(self) -> None:
        self._handle_request(include_body=True)

    def do_HEAD(self) -> None:
        self._handle_request(include_body=False)

    def _read_body(self, length: int) -> bytes:
        self._body_read = True
        return self.rfile.read(length)

    def do_POST(self) -> None:
        self._body_read = False
        self._handle_request(include_body=True)
        # On Windows, closing with an unread POST can reset the connection
        # before the client receives an early rejection (e.g. 404 or 415).
        if not self._body_read and self.close_connection and os.name == "nt":
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if 0 < length <= MAX_API_BODY_BYTES:
                    self.connection.settimeout(0.1)
                    self.rfile.read1(length)
            except (OSError, ValueError):
                pass

    def do_PUT(self) -> None:
        self._handle_request(include_body=False)

    def do_PATCH(self) -> None:
        self._handle_request(include_body=False)

    def do_DELETE(self) -> None:
        self._handle_request(include_body=False)

    def do_OPTIONS(self) -> None:
        self._handle_request(include_body=False)

    def _handle_request(self, include_body: bool) -> None:
        try:
            self._dispatch(include_body)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError):
            return
        except Exception:
            try:
                self._send_bytes(
                    500,
                    b"Internal Server Error",
                    "text/plain; charset=utf-8",
                    include_body=False,
                )
            except OSError:
                pass

    def _dispatch(self, include_body: bool) -> None:
        server = self.server
        port = int(server.port)

        if not is_allowed_host(self.headers.get("Host"), port):
            self._send_bytes(403, b"Forbidden", "text/plain; charset=utf-8", include_body)
            return
        if not is_allowed_origin(self.headers.get("Origin"), port):
            self._send_bytes(403, b"Forbidden", "text/plain; charset=utf-8", include_body)
            return

        try:
            split = urlsplit(self.path)
        except ValueError:
            self._send_bytes(400, b"Bad Request", "text/plain; charset=utf-8", include_body)
            return
        if split.scheme or split.netloc or split.fragment:
            self._send_bytes(400, b"Bad Request", "text/plain; charset=utf-8", include_body)
            return

        path = split.path
        if constant_time_equals(path, server.snapshot_route):
            if self.command not in ("GET", "HEAD"):
                self._send_bytes(
                    405,
                    b"Method Not Allowed",
                    "text/plain; charset=utf-8",
                    include_body=False,
                    extra_headers={"Allow": "GET, HEAD"},
                )
                return
            if split.query:
                self._send_bytes(400, b"Bad Request", "text/plain; charset=utf-8", include_body)
                return
            self._send_bytes(
                200,
                server.snapshot_body,
                "application/json; charset=utf-8",
                include_body,
            )
            return
        if path.startswith(SNAPSHOT_ROUTE_PREFIX):
            self._send_bytes(404, b"Not Found", "text/plain; charset=utf-8", include_body)
            return
        if path.startswith(API_ROUTE_PREFIX):
            self._dispatch_api(split, include_body)
            return
        if self.command not in ("GET", "HEAD"):
            self._send_bytes(
                405,
                b"Method Not Allowed",
                "text/plain; charset=utf-8",
                include_body=False,
                extra_headers={"Allow": "GET, HEAD"},
            )
            return

        resolved = resolve_static_path(server.dist_root, path)
        if resolved is None:
            self._send_bytes(404, b"Not Found", "text/plain; charset=utf-8", include_body)
            return
        try:
            body = resolved.read_bytes()
        except OSError:
            self._send_bytes(404, b"Not Found", "text/plain; charset=utf-8", include_body)
            return
        self._send_bytes(200, body, content_type_for(resolved), include_body)

    def _send_json(
        self,
        status: int,
        payload: Mapping[str, Any],
        *,
        include_body: bool = True,
        extra_headers: Mapping[str, str] | None = None,
    ) -> None:
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self._send_bytes(
            status,
            body,
            "application/json; charset=utf-8",
            include_body,
            extra_headers=extra_headers,
        )

    def _api_error(
        self,
        status: int,
        code: str,
        message: str,
        *,
        extra_headers: Mapping[str, str] | None = None,
        hint: str = "",
    ) -> None:
        payload: dict[str, Any] = {"ok": False, "apiVersion": 1, "code": code, "message": message}
        if hint:
            payload["hint"] = hint
        self._send_json(
            status,
            payload,
            include_body=True,
            extra_headers=extra_headers,
        )

    def _dispatch_api(self, split: Any, include_body: bool) -> None:
        server = self.server
        path = split.path
        prefix = server.api_prefix
        if (
            not prefix
            or not path.startswith(prefix)
            or not constant_time_equals(path[: len(prefix)], prefix)
        ):
            self._send_bytes(404, b"Not Found", "text/plain; charset=utf-8", include_body)
            return
        if split.query:
            self._api_error(400, "invalid_request", "接口不接受查询参数。")
            return
        action = path[len(prefix) :]
        plugin_name, separator, plugin_action = action.partition("/")
        plugin = server.plugins.get(plugin_name) if separator or action in server.plugins else None
        if plugin is not None:
            self._dispatch_plugin(plugin, plugin_action, include_body)
            return
        if action not in (
            "bootstrap",
            "qq/overview",
            "qq/sync",
            *(f"academic/{name}" for name in ACADEMIC_ACTIONS),
        ):
            self._api_error(404, "not_found", "未找到本机同步接口。")
            return

        if action.startswith("academic/"):
            self._dispatch_academic(action[len("academic/") :])
            return

        if action == "qq/sync":
            if self.command != "POST":
                self._api_error(
                    405,
                    "method_not_allowed",
                    "该接口仅接受 POST。",
                    extra_headers={"Allow": "POST"},
                )
                return
            content_type = self.headers.get("Content-Type") or ""
            media_type = content_type.split(";", 1)[0].strip().lower()
            if media_type != "application/json":
                self.close_connection = True
                self._api_error(415, "invalid_content_type", "请求内容必须为 JSON。")
                return
            length_header = self.headers.get("Content-Length")
            if length_header is None:
                self._api_error(411, "length_required", "请求缺少内容长度。")
                return
            try:
                length = int(length_header)
            except (TypeError, ValueError):
                self._api_error(400, "invalid_request", "请求内容长度无效。")
                return
            if length < 0:
                self._api_error(400, "invalid_request", "请求内容长度无效。")
                return
            if length > MAX_API_BODY_BYTES:
                self.close_connection = True
                self._api_error(413, "payload_too_large", "请求内容超过长度上限。")
                return
            try:
                raw = self._read_body(length)
            except OSError:
                self._api_error(400, "invalid_request", "无法读取请求内容。")
                return
            if len(raw) != length:
                self._api_error(400, "invalid_request", "请求内容不完整。")
                return
            try:
                body = parse_api_json_body(raw)
            except (ValueError, json.JSONDecodeError):
                self._api_error(400, "invalid_json", "请求内容不是有效的 JSON 对象。")
                return
            if "groupId" not in body:
                self._api_error(400, "invalid_request", "请求缺少 groupId。")
                return
            group_id = body.get("groupId")
            if type(group_id) is bool or not isinstance(group_id, (str, int)):
                self._api_error(400, "invalid_request", "groupId 格式无效。")
                return
            try:
                result = server.qq_service.sync_group(group_id)
                if result.get('record'):
                    server.batch.remember_groups([result['record']])
            except qq_sync.SyncError as exc:
                self._api_error(exc.http_status, exc.code, exc.message)
                return
            except Exception:
                self._api_error(500, "internal_error", "本机同步服务内部错误。")
                return
            self._send_json(200, result, include_body=True)
            return

        if self.command != "GET":
            self._api_error(
                405,
                "method_not_allowed",
                "该接口仅接受 GET。",
                extra_headers={"Allow": "GET"},
            )
            return
        try:
            if action == "bootstrap":
                result = server.qq_service.bootstrap()
            else:
                result = server.qq_service.overview()
        except qq_sync.SyncError as exc:
            self._api_error(exc.http_status, exc.code, exc.message)
            return
        except Exception:
            self._api_error(500, "internal_error", "本机同步服务内部错误。")
            return
        self._send_json(200, result, include_body=include_body)

    def _dispatch_plugin(self, plugin: Any, action: str, include_body: bool) -> None:
        """Dispatch ``/api/<token>/<plugin>/<action>`` to an isolated feature module."""
        if self.command not in ("GET", "POST"):
            self._api_error(
                405,
                "method_not_allowed",
                "插件接口仅接受 GET 或 POST。",
                extra_headers={"Allow": "GET, POST"},
            )
            return
        body: dict[str, Any] = {}
        if self.command == "POST":
            content_type = self.headers.get("Content-Type") or ""
            media_type = content_type.split(";", 1)[0].strip().lower()
            if media_type != "application/json":
                self.close_connection = True
                self._api_error(415, "invalid_content_type", "请求内容必须为 JSON。")
                return
            length_header = self.headers.get("Content-Length")
            if length_header is None:
                self._api_error(411, "length_required", "请求缺少内容长度。")
                return
            try:
                length = int(length_header)
            except (TypeError, ValueError):
                self._api_error(400, "invalid_request", "请求内容长度无效。")
                return
            if length < 0:
                self._api_error(400, "invalid_request", "请求内容长度无效。")
                return
            if length > MAX_PLUGIN_BODY_BYTES:
                self.close_connection = True
                self._api_error(413, "payload_too_large", "插件请求内容超过长度上限。")
                return
            try:
                raw = self._read_body(length)
            except OSError:
                self._api_error(400, "invalid_request", "无法读取请求内容。")
                return
            if len(raw) != length:
                self._api_error(400, "invalid_request", "请求内容不完整。")
                return
            try:
                body = parse_api_json_body(raw)
            except (ValueError, json.JSONDecodeError):
                self._api_error(400, "invalid_json", "请求内容不是有效的 JSON 对象。")
                return
            if not isinstance(body, dict):
                self._api_error(400, "invalid_json", "请求内容必须是 JSON 对象。")
                return
        try:
            result = plugin.handle(action, body, self.command)
        except PluginError as exc:
            extra = {"Allow": "GET, POST"} if exc.http_status == 405 else None
            self._api_error(
                exc.http_status,
                exc.code,
                exc.message,
                extra_headers=extra,
                hint=getattr(exc, "hint", ""),
            )
            return
        except Exception:  # noqa: BLE001 - never leak stack traces/tokens
            self._api_error(500, "internal_error", "插件内部错误。")
            return
        if not isinstance(result, Mapping):
            self._api_error(500, "internal_error", "插件返回格式无效。")
            return
        self._send_json(200, result, include_body=include_body)

    def _dispatch_academic(self, action: str) -> None:
        server = self.server
        if action not in ACADEMIC_ACTIONS:
            self._send_json(404, {"error": "not_found"})
            return
        if self.command != "POST":
            self._send_json(
                405,
                {"error": "method_not_allowed"},
                extra_headers={"Allow": "POST"},
            )
            return
        content_type = self.headers.get("Content-Type") or ""
        media_type = content_type.split(";", 1)[0].strip().lower()
        if media_type != "application/json":
            self.close_connection = True
            self._send_json(415, {"error": "invalid_content_type"})
            return
        length_header = self.headers.get("Content-Length")
        if length_header is None:
            self._send_json(411, {"error": "length_required"})
            return
        try:
            length = int(length_header)
        except (TypeError, ValueError):
            self._send_json(400, {"error": "invalid_request"})
            return
        if length < 0:
            self._send_json(400, {"error": "invalid_request"})
            return
        if length > {"run": MAX_SNAPSHOT_BYTES, "resume": MAX_SNAPSHOT_BYTES, "ocr": 9 * 1024 * 1024}.get(action, MAX_ACADEMIC_BODY_BYTES):
            self.close_connection = True
            self._send_json(413, {"error": "payload_too_large"})
            return
        try:
            raw = self._read_body(length)
        except OSError:
            self._send_json(400, {"error": "invalid_request"})
            return
        if len(raw) != length:
            self._send_json(400, {"error": "invalid_request"})
            return
        try:
            body = parse_api_json_body(raw)
        except (ValueError, json.JSONDecodeError):
            self._send_json(400, {"error": "invalid_json"})
            return

        if (
            action == "extract"
            and isinstance(body.get("message"), Mapping)
            and llama_wrapper.is_default_local_config(body.get("config"))
        ):
            if server.llama_supervisor is None:
                self._send_json(200, {"error": "model_required"})
                return
            try:
                ready, code = server.llama_supervisor.ensure_started()
            except Exception:
                ready, code = False, "local_model_unavailable"
            if not ready:
                self._send_json(
                    200,
                    {"error": code or "local_model_unavailable"},
                )
                return

        if action in ("ocr", "screenshot"):
            import screenshots
            result = screenshots.handle(action, body, server)
        elif action == 'agent':
            import agent
            result = agent.handle(server.batch,body)
        elif action == 'image-source':
            from message_feed import image_source
            result = image_source(server.batch, body.get("id"))
        elif action == 'saved-messages':
            from message_feed import saved_messages
            result = saved_messages(server.batch, body.get("version"))
        elif action == 'wechat-search':
            import wechat_import
            result = wechat_import.search(server.batch, body)
        elif action == 'wechat-sources':
            import wechat_import
            result = wechat_import.preview(server.batch, body.get('importedOnly') is True)
        elif action in ('setup-status', 'setup-finish'):
            result = server.school.setup()
            if action == 'setup-finish' and not result['ready']:
                if not server.batch.model_selected():
                    self._send_json(200, {'error':'model_required'})
                    return
                try:
                    overview = server.qq_service.overview()
                    account = (overview.get('account') or {}).get('id')
                    imported = any(r['accountId'] == account and r['messageCount'] > 0
                                   for r in overview['synced'])
                    import wechat_import
                    try:
                        records = wechat_import.selection(server.academic_db_path, body.get('wechatIds', []))
                    except (ValueError, academic._ApiError):
                        self._send_json(200, {'code':'snapshot_changed','message':'微信记录已变化，请重新查找并选择。'})
                        return
                    result = server.school.setup(overview['online'], imported, records)
                except qq_sync.SyncError:
                    result = dict(ready=False, online=False)
        elif action.startswith('school-'):
            result = server.school.handle(action, body)
        elif action in ('review-plan','accept-review'):
            import review
            result = review.handle(action,body,server)
        elif action == 'qq-login':
            result = qq_login(server.qq_service, body.get('launch') is True, body.get('install') is True)
        elif action in planner.ACTIONS:
            result = planner.handle(action, body, server)
        elif action in BATCH_ACTIONS:
            result = server.batch.handle(action, body)
        elif action in ("timetable", "import-timetable"):
            result = timetable.handle(action, body, server.academic_db_path)
        elif action == 'list':
            result = academic.handle(action, body, server.academic_db_path)
            if result.get('tasks'):
                import adjustments
                adjustments.sources(server,result['tasks'])
        else:
            result = academic.handle(action, body, server.academic_db_path)
        self._send_json(200, result)

    def _send_bytes(
        self,
        status: int,
        body: bytes,
        content_type: str,
        include_body: bool,
        extra_headers: Mapping[str, str] | None = None,
    ) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Content-Security-Policy", STATIC_CSP)
        if extra_headers:
            for name, value in extra_headers.items():
                self.send_header(name, value)
        # 不设置任何 Access-Control-Allow-* 响应头，禁止跨源读取。
        self.end_headers()
        if include_body and self.command != "HEAD":
            self.wfile.write(body)


class MessageCenterServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = False

    def __init__(
        self,
        server_address: tuple[str, int],
        dist_root: Path,
        snapshot_route: str,
        snapshot_body: bytes,
        *,
        api_prefix: str = "",
        qq_service: Any | None = None,
        academic_db_path: str | Path | None = None,
        llama_supervisor: Any | None = None,
        plugins: Mapping[str, Any] | None = None,
    ) -> None:
        self.dist_root = dist_root
        self.snapshot_route = snapshot_route
        self.snapshot_body = snapshot_body
        self.api_prefix = api_prefix
        self.qq_service = qq_service if qq_service is not None else qq_sync.QqSyncService()
        self.academic_db_path = (
            academic_db_path
            if academic_db_path is not None
            else default_academic_db_path()
        )
        self.llama_supervisor = llama_supervisor
        import school
        self.school = school.School(self.academic_db_path)
        self.batch = batch.Batch(self)
        if isinstance(self.qq_service, qq_sync.QqSyncService):
            import qq_images
            self.qq_service.image_handler = lambda *args: qq_images.start(self.batch, *args)
        self.plugins = dict(plugins) if plugins is not None else load_builtin_plugins(self)
        super().__init__(server_address, MessageCenterHandler)
        self.port = int(self.server_address[1])

    def server_bind(self) -> None:
        # 跳过 HTTPServer.server_bind 的 socket.getfqdn，避免额外的主机名解析。
        socketserver.TCPServer.server_bind(self)
        host, port = self.server_address[:2]
        self.server_name = str(host)
        self.server_port = int(port)

    def handle_error(self, request: Any, client_address: Any) -> None:
        # 线程内异常不输出堆栈或请求信息，避免泄露临时路径令牌。
        return

    def server_close(self) -> None:
        try:
            for plugin in getattr(self, "plugins", {}).values():
                close = getattr(plugin, "close", None)
                if callable(close):
                    try:
                        close()
                    except Exception:  # noqa: BLE001 - shutdown must continue
                        pass
            self.school.close()
            self.batch.stop.set()
            supervisor = getattr(self, "llama_supervisor", None)
            if supervisor is not None:
                supervisor.shutdown()
        finally:
            super().server_close()


def create_server(
    dist_dir: str | Path,
    exports_dir: str | Path,
    *,
    snapshot_payload: Mapping[str, Any] | None = None,
    qq_service: Any | None = None,
    academic_db_path: str | Path | None = None,
    llama_supervisor: Any | None = None,
    plugins: Mapping[str, Any] | None = None,
) -> tuple[MessageCenterServer, str]:
    """绑定 127.0.0.1 随机端口；返回 (server, 快照/API 共用的随机令牌)。"""
    root = Path(dist_dir).resolve(strict=True)
    if not root.is_dir() or not (root / "index.html").is_file():
        raise FileNotFoundError("dist/index.html 不存在")

    payload: Mapping[str, Any]
    if snapshot_payload is None:
        payload = build_snapshot_payload(exports_dir)
    else:
        payload = snapshot_payload

    token = secrets.token_urlsafe(24)
    snapshot_route = f"{SNAPSHOT_ROUTE_PREFIX}{token}.json"
    api_prefix = f"{API_ROUTE_PREFIX}{token}/"
    server = MessageCenterServer(
        ("127.0.0.1", 0),
        root,
        snapshot_route,
        encode_snapshot_payload(payload),
        api_prefix=api_prefix,
        qq_service=qq_service,
        academic_db_path=academic_db_path,
        llama_supervisor=llama_supervisor,
        plugins=plugins,
    )
    return server, token


def qq_login(service, launch, install=False):
    try:
        qq_sync.OneBotClient(service.onebot_port,timeout=2).get_login_info(service._resolve_token())
        return dict(online=True)
    except (qq_sync.SyncError, OSError):
        pass
    path = qq_sync.default_config_path().parent.parent / 'launcher-user.bat'
    if launch and install and not path.is_file():
        import qq_install
        detail = qq_install.install(path.parent)
        if detail:
            return dict(online=False, installed=False, detail=detail)
    if launch and path.is_file():
        try:
            os.startfile(str(path))
            return dict(online=False,started=True)
        except OSError:
            pass
    return dict(online=False,installed=path.is_file())


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="CSU Companion 学业助手")
    parser.add_argument("--tray", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--no-browser", action="store_true", help="不自动打开默认浏览器")
    args = parser.parse_args(argv)

    if os.name != 'nt':
        return serve(args)
    import _winapi
    import hashlib
    name = hashlib.sha256(os.fsencode(str(default_academic_db_path()).casefold())).hexdigest()
    event_name = 'Local\\CSUCompanion-' + name
    event = _winapi.CreateEventW(0, False, False, event_name)
    exists = _winapi.GetLastError() == 183  # ERROR_ALREADY_EXISTS
    acknowledged = _winapi.CreateEventW(0, True, False, event_name + '-opened')
    try:
        if exists:
            if not args.no_browser:
                _winapi.ResetEvent(acknowledged)
                _winapi.SetEvent(event)
                if _winapi.WaitForSingleObject(acknowledged, 6000) != 0:
                    return 2
            print("CSU Companion 已在运行，沿用已有服务。")
            return 0
        return serve(args, event, acknowledged)
    finally:
        _winapi.CloseHandle(acknowledged)
        _winapi.CloseHandle(event)


def _tray_commands(stop):
    if os.name != 'nt':
        yield from sys.stdin
        return

    import _winapi
    import msvcrt

    # A pending synchronous stdin read can block native library initialization
    # on Windows. Only read bytes already queued by the tray, including partial lines.
    pipe = msvcrt.get_osfhandle(sys.stdin.fileno())
    pending = b''
    while not stop.is_set():
        try:
            available, _ = _winapi.PeekNamedPipe(pipe, 0)
            if not available:
                stop.wait(0.15)
                continue
            chunk, _ = _winapi.ReadFile(pipe, min(available, 1024))
        except BrokenPipeError:
            return
        if not chunk:
            return
        lines = (pending + chunk).split(b'\n')
        pending = lines.pop()
        for line in lines:
            yield line.decode('ascii')


def serve(args, event=None, acknowledged=None):
    frontend_dir = Path(__file__).resolve().parent
    dist_dir = frontend_dir / "dist"
    if not (dist_dir / "index.html").is_file():
        print(
            "未找到 frontend/dist/index.html，请先在 frontend 目录执行 npm install 和 npm run build。",
            file=sys.stderr,
        )
        return 1

    exports_dir = default_exports_dir()
    try:
        payload = {"available": False, "reason": "missing", "checked": []}
        server, token = create_server(dist_dir, exports_dir, snapshot_payload=payload)
    except Exception:  # 启动失败只给出简短提示，不输出路径或令牌。
        print("启动失败：请检查本机端口占用与快照目录权限后重试。", file=sys.stderr)
        return 1

    port = server.port
    print("CSU Companion 学业助手已启动。")
    print(f"本机地址：http://127.0.0.1:{port}/")
    print("仅恢复已同步群。保持此窗口运行，截止前 24 小时和 2 小时将显示桌面提醒。")
    print("保持此窗口打开；关闭窗口或按 Ctrl+C 可停止服务。")
    sys.stdout.flush()

    def open_page():
        try:
            opened = bool(webbrowser.open(browser_url(port, token), new=2))
        except Exception:
            opened = False
        if not opened:
            print(
                "无法自动打开默认浏览器，请检查系统默认浏览器设置后重新启动。",
                file=sys.stderr,
            )

    tray_pipe = getattr(args, 'tray', False) and os.environ.pop('CSU_TRAY_PIPE', '') == '1'

    def request_open():
        if tray_pipe:
            # Private redirected pipe to the tray. Never invoke ShellExecute in the HTTP process.
            print('CSU_OPEN ' + browser_url(port, token), flush=True)
        else:
            threading.Thread(target=open_page, daemon=True).start()

    try:
        for plugin in getattr(server, "plugins", {}).values():
            starter = getattr(plugin, "start_auto_poll", None)
            if callable(starter):
                try:
                    starter()
                except Exception:
                    pass
        threading.Thread(target=server.batch.schedule, daemon=True).start()
        threading.Thread(target=reminders.run, args=(server.academic_db_path, server.batch.stop,
                         request_open), daemon=True).start()
        if event is not None:
            import _winapi
            def reopen():
                if _winapi.WaitForSingleObject(event, 0) == 0:
                    request_open()
                    _winapi.SetEvent(acknowledged)
            server.service_actions = reopen
        if getattr(args, 'tray', False):
            def tray_commands():
                try:
                    for line in _tray_commands(server.batch.stop):
                        if line.strip() == 'open':
                            request_open()
                        elif line.strip() == 'exit':
                            break
                finally:
                    server.shutdown()
            threading.Thread(target=tray_commands, daemon=True).start()
        if not args.no_browser:
            request_open()
        server.serve_forever(poll_interval=0.25)
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
