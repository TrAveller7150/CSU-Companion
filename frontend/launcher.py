"""CSU Companion QQ 消息中心本地启动器（仅标准库）。

在 127.0.0.1 的随机端口上提供 frontend/dist 静态资源，以及单个受随机临时
路径保护的只读快照接口；不记录请求、不输出令牌、不启用 CORS、不接受任意
文件路径。默认打开浏览器并自动载入本机默认快照；关闭窗口或按 Ctrl+C 停止。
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
import webbrowser
from collections.abc import Mapping
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlsplit

PRIMARY_SNAPSHOT_NAME = "CSU-class-7d.json"
FALLBACK_SNAPSHOT_NAME = "Suki-24h-history.json"
SNAPSHOT_KIND = "csu-companion-snapshot"
SNAPSHOT_ROUTE_PREFIX = "/__snapshot/"
MAX_SNAPSHOT_BYTES = 32 * 1024 * 1024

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

    def do_POST(self) -> None:
        self._handle_request(include_body=False)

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
        if self.command not in ("GET", "HEAD"):
            self._send_bytes(
                405,
                b"Method Not Allowed",
                "text/plain; charset=utf-8",
                include_body=False,
                extra_headers={"Allow": "GET, HEAD"},
            )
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
    ) -> None:
        self.dist_root = dist_root
        self.snapshot_route = snapshot_route
        self.snapshot_body = snapshot_body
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


def create_server(
    dist_dir: str | Path,
    exports_dir: str | Path,
    *,
    snapshot_payload: Mapping[str, Any] | None = None,
) -> tuple[MessageCenterServer, str]:
    """绑定 127.0.0.1 随机端口；返回 (server, 快照路径令牌)。"""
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
    server = MessageCenterServer(
        ("127.0.0.1", 0),
        root,
        snapshot_route,
        encode_snapshot_payload(payload),
    )
    return server, token


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="CSU Companion QQ 消息中心本地启动器")
    parser.add_argument("--no-browser", action="store_true", help="不自动打开默认浏览器")
    args = parser.parse_args(argv)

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
        payload = build_snapshot_payload(exports_dir)
        server, token = create_server(dist_dir, exports_dir, snapshot_payload=payload)
    except Exception:  # 启动失败只给出简短提示，不输出路径或令牌。
        print("启动失败：请检查本机端口占用与快照目录权限后重试。", file=sys.stderr)
        return 1

    port = server.port
    print("CSU Companion QQ 消息中心已启动。")
    print(f"本机地址：http://127.0.0.1:{port}/")
    print(f"实际来源：{describe_snapshot(payload)}")
    print("保持此窗口打开；关闭窗口或按 Ctrl+C 可停止服务。")
    sys.stdout.flush()

    if not args.no_browser:
        try:
            opened = bool(webbrowser.open(browser_url(port, token), new=2))
        except Exception:
            opened = False
        if not opened:
            print(
                "无法自动打开默认浏览器，请检查系统默认浏览器设置后重新启动。",
                file=sys.stderr,
            )

    try:
        server.serve_forever(poll_interval=0.25)
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
