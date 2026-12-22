"""本地 llama-server 轻量包装器（仅标准库）。

启动器仅在首次本地提取需要时以隐藏窗口启动本脚本；本脚本再以隐藏窗口
启动 ``..\\tools\\llama\\llama-server.exe``，并在启动器关闭时清理自己
启动的进程。若 18081 已被占用则视为已有服务，既不启动也不结束它。
"""

from __future__ import annotations

import argparse
import ipaddress
import os
import signal
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Mapping
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

LLAMA_HOST = "127.0.0.1"
LLAMA_PORT = 18081
LLAMA_DIR_NAME = "llama"
LLAMA_EXE_NAME = "llama-server.exe"
LLAMA_MODEL_NAME = "qwen.gguf"
DEFAULT_BASE_URL = f"http://{LLAMA_HOST}:{LLAMA_PORT}/v1"
HEALTH_PATH = "/health"
START_TIMEOUT = 60.0


def default_llama_dir() -> Path:
    """frontend/ 的上级仓库目录下的 ..\\tools\\llama。"""
    return Path(__file__).resolve().parents[2] / "tools" / LLAMA_DIR_NAME


def llama_available(llama_dir: str | Path | None = None) -> bool:
    directory = Path(llama_dir) if llama_dir is not None else default_llama_dir()
    try:
        return (
            (directory / LLAMA_EXE_NAME).is_file()
            and (directory / LLAMA_MODEL_NAME).is_file()
        )
    except OSError:
        return False


def is_port_open(
    host: str = LLAMA_HOST,
    port: int = LLAMA_PORT,
    *,
    timeout: float = 0.25,
) -> bool:
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def _health_status(
    host: str = LLAMA_HOST,
    port: int = LLAMA_PORT,
    *,
    timeout: float = 0.5,
) -> int | None:
    url = f"http://{host}:{port}{HEALTH_PATH}"
    request = urllib.request.Request(url, method="GET")
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(request, timeout=timeout) as response:
            status = getattr(response, "status", None)
            if status is None:
                status = response.getcode()
            return int(status) if status is not None else None
    except urllib.error.HTTPError as exc:
        code = getattr(exc, "code", None)
        try:
            exc.close()
        except Exception:
            pass
        return int(code) if isinstance(code, int) else None
    except Exception:
        return None


def is_health_ready(
    host: str = LLAMA_HOST,
    port: int = LLAMA_PORT,
    *,
    timeout: float = 0.5,
) -> bool:
    status = _health_status(host, port, timeout=timeout)
    return status is not None and 200 <= status < 300


def wait_for_port(
    host: str = LLAMA_HOST,
    port: int = LLAMA_PORT,
    timeout: float = START_TIMEOUT,
    *,
    process: subprocess.Popen[Any] | None = None,
    interval: float = 0.15,
) -> bool:
    deadline = time.monotonic() + max(0.0, timeout)
    while True:
        if is_port_open(host, port):
            return True
        if process is not None and process.poll() is not None:
            return False
        if time.monotonic() >= deadline:
            return False
        time.sleep(interval)


def wait_for_health(
    host: str = LLAMA_HOST,
    port: int = LLAMA_PORT,
    timeout: float = START_TIMEOUT,
    *,
    process: subprocess.Popen[Any] | None = None,
    interval: float = 0.15,
) -> bool:
    """等待自己启动的模型进程通过 HTTP /health 就绪。"""
    deadline = time.monotonic() + max(0.0, timeout)
    while True:
        if process is not None and process.poll() is not None:
            return False
        if is_health_ready(host, port):
            return True
        if time.monotonic() >= deadline:
            return False
        time.sleep(interval)


def is_default_local_config(config: Any) -> bool:
    """是否为默认本地模型目标（http 回环 + 18081 + /v1）。"""
    if config is None:
        raw: Any = DEFAULT_BASE_URL
    elif isinstance(config, Mapping):
        value = config.get("baseUrl")
        raw = DEFAULT_BASE_URL if value in (None, "") else value
    else:
        return False
    if not isinstance(raw, str):
        return False
    try:
        parts = urlsplit(raw.strip())
        port = parts.port or (443 if parts.scheme.lower() == "https" else 80)
    except ValueError:
        return False
    if parts.scheme.lower() != "http" or port != LLAMA_PORT:
        return False
    if parts.username is not None or parts.password is not None:
        return False
    host = (parts.hostname or "").lower()
    if host == "localhost":
        loopback = True
    else:
        try:
            loopback = ipaddress.ip_address(host).is_loopback
        except ValueError:
            loopback = False
    if not loopback:
        return False
    path = parts.path.rstrip("/").lower()
    return path in ("", "/v1", "/v1/chat/completions")


def build_llama_args(llama_dir: str | Path | None = None) -> list[str]:
    directory = Path(llama_dir) if llama_dir is not None else default_llama_dir()
    return [
        str(directory / LLAMA_EXE_NAME),
        "-m",
        LLAMA_MODEL_NAME,
        "-a",
        "qwen",
        "--host",
        LLAMA_HOST,
        "--port",
        str(LLAMA_PORT),
        "-c",
        "4096",
        "-t",
        "6",
        "--no-webui",
        "--log-disable",
    ]


def _hidden_kwargs(*, stdin: Any = subprocess.DEVNULL) -> dict[str, Any]:
    kwargs: dict[str, Any] = {
        "stdin": stdin,
        "stdout": subprocess.DEVNULL,
        "stderr": subprocess.DEVNULL,
        "close_fds": True,
    }
    if os.name == "nt":
        kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        startupinfo = subprocess.STARTUPINFO()
        startupinfo.dwFlags |= subprocess.STARTF_USESHOWWINDOW
        startupinfo.wShowWindow = subprocess.SW_HIDE
        kwargs["startupinfo"] = startupinfo
    return kwargs


def start_llama_server(llama_dir: str | Path | None = None) -> subprocess.Popen[Any]:
    directory = Path(llama_dir) if llama_dir is not None else default_llama_dir()
    return subprocess.Popen(
        build_llama_args(directory),
        cwd=str(directory),
        **_hidden_kwargs(),
    )


def terminate_owned(process: subprocess.Popen[Any] | None, timeout: float = 5.0) -> None:
    if process is None or process.poll() is not None:
        return
    try:
        process.terminate()
    except OSError:
        return
    try:
        process.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        try:
            process.kill()
        except OSError:
            pass
        try:
            process.wait(timeout=2.0)
        except (OSError, subprocess.TimeoutExpired):
            pass


def _run_wrapper(llama_dir: Path) -> int:
    if is_port_open(LLAMA_HOST, LLAMA_PORT):
        return 0
    if not llama_available(llama_dir):
        return 2
    try:
        child = start_llama_server(llama_dir)
    except OSError:
        return 1

    stop = threading.Event()

    def watch_stdin() -> None:
        try:
            while sys.stdin.buffer.read(1):
                pass
        except Exception:
            pass
        stop.set()

    def stop_handler(signum: int, frame: Any) -> None:
        stop.set()

    try:
        threading.Thread(target=watch_stdin, daemon=True).start()
        for name in ("SIGTERM", "SIGINT"):
            sig = getattr(signal, name, None)
            if sig is not None:
                try:
                    signal.signal(sig, stop_handler)
                except (OSError, ValueError):
                    pass
        while not stop.wait(0.2):
            if child.poll() is not None:
                return 0 if child.returncode == 0 else 1
        return 0
    finally:
        terminate_owned(child)


class LocalLlamaSupervisor:
    """启动器维护的本地模型生命周期：仅管理自己启动的包装器/模型进程。"""

    def __init__(
        self,
        llama_dir: str | Path | None = None,
        *,
        wrapper_path: str | Path | None = None,
        start_timeout: float = START_TIMEOUT,
    ) -> None:
        self.llama_dir = (
            Path(llama_dir) if llama_dir is not None else default_llama_dir()
        )
        self.wrapper_path = (
            Path(wrapper_path)
            if wrapper_path is not None
            else Path(__file__).resolve()
        )
        self.start_timeout = start_timeout
        self._lock = threading.Lock()
        self._process: subprocess.Popen[Any] | None = None
        self._owned = False

    @property
    def owned(self) -> bool:
        return self._owned

    def ensure_started(self) -> tuple[bool, str | None]:
        with self._lock:
            if is_port_open(LLAMA_HOST, LLAMA_PORT):
                return True, None
            if not llama_available(self.llama_dir):
                return False, "local_model_unavailable"
            if self._process is None or self._process.poll() is not None:
                self._process = None
                self._owned = False
                try:
                    command = [
                        sys.executable,
                        str(self.wrapper_path),
                        "--serve",
                        "--llama-dir",
                        str(self.llama_dir),
                    ]
                    self._process = subprocess.Popen(
                        command,
                        **_hidden_kwargs(stdin=subprocess.PIPE),
                    )
                    self._owned = True
                except OSError:
                    return False, "local_model_unavailable"
            if not wait_for_health(
                LLAMA_HOST,
                LLAMA_PORT,
                self.start_timeout,
                process=self._process,
            ):
                self._shutdown_locked()
                return False, "local_model_unavailable"
            return True, None

    def _shutdown_locked(self) -> None:
        process = self._process
        owned = self._owned
        self._process = None
        self._owned = False
        if process is None or not owned:
            return
        if process.stdin is not None:
            try:
                process.stdin.close()
            except (OSError, ValueError):
                pass
        try:
            process.wait(timeout=8.0)
        except subprocess.TimeoutExpired:
            terminate_owned(process)

    def shutdown(self) -> None:
        with self._lock:
            self._shutdown_locked()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="CSU Companion 本地模型包装器")
    parser.add_argument("--serve", action="store_true", help="启动并守护本地模型")
    parser.add_argument("--llama-dir", default=None, help=argparse.SUPPRESS)
    args = parser.parse_args(argv)
    directory = (
        Path(args.llama_dir) if args.llama_dir else default_llama_dir()
    )
    return _run_wrapper(directory)


if __name__ == "__main__":
    raise SystemExit(main())
