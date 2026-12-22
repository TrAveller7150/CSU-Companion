"""本地模型包装器纯函数与生命周期测试：不启动真实 llama-server。"""

from __future__ import annotations

import importlib.util
import io
import sys
import tempfile
import unittest
import urllib.error
from pathlib import Path
from unittest import mock

FRONTEND_DIR = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location(
    "csu_llama_wrapper", FRONTEND_DIR / "llama_wrapper.py"
)
assert SPEC is not None and SPEC.loader is not None
wrapper = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = wrapper
SPEC.loader.exec_module(wrapper)


class FakeHealthResponse:
    def __init__(self, status: int) -> None:
        self.status = status

    def __enter__(self) -> "FakeHealthResponse":
        return self

    def __exit__(self, *args: object) -> bool:
        return False


class FakeHealthOpener:
    def __init__(self, outcomes: list[object]) -> None:
        self.outcomes = list(outcomes)
        self.calls = 0

    def open(self, request: object, timeout: float | None = None) -> FakeHealthResponse:
        self.calls += 1
        outcome = self.outcomes.pop(0)
        if isinstance(outcome, Exception):
            raise outcome
        return FakeHealthResponse(int(outcome))


class FakeProcess:
    def __init__(self) -> None:
        self.stdin = io.BytesIO()
        self.returncode = None

    def poll(self) -> None:
        return None

    def wait(self, timeout: float | None = None) -> int:
        self.returncode = 0
        return 0


class LlamaWrapperTests(unittest.TestCase):
    def setUp(self) -> None:
        self._temp = tempfile.TemporaryDirectory()
        self.addCleanup(self._temp.cleanup)
        self.llama_dir = Path(self._temp.name) / "llama"
        self.llama_dir.mkdir()

    def test_available_requires_both_exe_and_model(self) -> None:
        self.assertFalse(wrapper.llama_available(self.llama_dir))
        (self.llama_dir / "llama-server.exe").write_bytes(b"")
        self.assertFalse(wrapper.llama_available(self.llama_dir))
        (self.llama_dir / "qwen.gguf").write_bytes(b"")
        self.assertTrue(wrapper.llama_available(self.llama_dir))

    def test_build_args_matches_local_model_contract(self) -> None:
        args = wrapper.build_llama_args(self.llama_dir)
        self.assertEqual(args[0], str(self.llama_dir / "llama-server.exe"))
        self.assertEqual(
            args[1:],
            [
                "-m",
                "qwen.gguf",
                "-a",
                "qwen",
                "--host",
                "127.0.0.1",
                "--port",
                "18081",
                "-c",
                "4096",
                "-t",
                "6",
                "--no-webui",
                "--log-disable",
            ],
        )

    def test_default_local_config_detection(self) -> None:
        self.assertTrue(wrapper.is_default_local_config(None))
        self.assertTrue(
            wrapper.is_default_local_config(
                {"baseUrl": "http://127.0.0.1:18081/v1"}
            )
        )
        self.assertTrue(
            wrapper.is_default_local_config(
                {"baseUrl": "http://localhost:18081"}
            )
        )
        self.assertFalse(
            wrapper.is_default_local_config(
                {"baseUrl": "http://127.0.0.1:18082/v1"}
            )
        )
        self.assertFalse(
            wrapper.is_default_local_config(
                {"baseUrl": "https://api.example.invalid/v1"}
            )
        )
        self.assertFalse(
            wrapper.is_default_local_config(
                {"baseUrl": "http://example.invalid:18081/v1"}
            )
        )

    def test_existing_service_is_never_started_over_or_killed(self) -> None:
        supervisor = wrapper.LocalLlamaSupervisor(llama_dir=self.llama_dir)
        (self.llama_dir / "llama-server.exe").write_bytes(b"")
        (self.llama_dir / "qwen.gguf").write_bytes(b"")
        with mock.patch.object(
            wrapper, "is_port_open", return_value=True
        ), mock.patch.object(wrapper.subprocess, "Popen") as popen:
            self.assertEqual(supervisor.ensure_started(), (True, None))
            self.assertFalse(supervisor.owned)
            supervisor.shutdown()
            popen.assert_not_called()

    def test_missing_install_returns_clear_error_without_spawning(self) -> None:
        supervisor = wrapper.LocalLlamaSupervisor(llama_dir=self.llama_dir)
        with mock.patch.object(
            wrapper, "is_port_open", return_value=False
        ), mock.patch.object(wrapper.subprocess, "Popen") as popen:
            self.assertEqual(
                supervisor.ensure_started(),
                (False, "local_model_unavailable"),
            )
            supervisor.shutdown()
            popen.assert_not_called()

    def test_wait_for_health_retries_after_503_until_200(self) -> None:
        error_503 = urllib.error.HTTPError(
            "http://127.0.0.1:18081/health",
            503,
            "Service Unavailable",
            {},
            io.BytesIO(b""),
        )
        opener = FakeHealthOpener([error_503, 200])
        with mock.patch.object(
            wrapper.urllib.request, "build_opener", return_value=opener
        ), mock.patch.object(wrapper.time, "sleep") as sleep:
            self.assertTrue(wrapper.wait_for_health(timeout=1.0, interval=0.01))
        self.assertEqual(opener.calls, 2)
        sleep.assert_called_once_with(0.01)

    def test_owned_process_waits_for_health_before_returning(self) -> None:
        (self.llama_dir / "llama-server.exe").write_bytes(b"")
        (self.llama_dir / "qwen.gguf").write_bytes(b"")
        supervisor = wrapper.LocalLlamaSupervisor(
            llama_dir=self.llama_dir, start_timeout=1.0
        )
        process = FakeProcess()
        with mock.patch.object(
            wrapper, "is_port_open", return_value=False
        ), mock.patch.object(
            wrapper.subprocess, "Popen", return_value=process
        ) as popen, mock.patch.object(
            wrapper, "is_health_ready", side_effect=[False, False, True]
        ) as ready, mock.patch.object(wrapper.time, "sleep"):
            self.assertEqual(supervisor.ensure_started(), (True, None))
            self.assertTrue(supervisor.owned)
            self.assertEqual(ready.call_count, 3)
            popen.assert_called_once()
            supervisor.shutdown()

    def test_owned_process_fails_when_health_never_becomes_ready(self) -> None:
        (self.llama_dir / "llama-server.exe").write_bytes(b"")
        (self.llama_dir / "qwen.gguf").write_bytes(b"")
        supervisor = wrapper.LocalLlamaSupervisor(
            llama_dir=self.llama_dir, start_timeout=0.0
        )
        process = FakeProcess()
        with mock.patch.object(
            wrapper, "is_port_open", return_value=False
        ), mock.patch.object(
            wrapper.subprocess, "Popen", return_value=process
        ), mock.patch.object(
            wrapper, "is_health_ready", return_value=False
        ):
            self.assertEqual(
                supervisor.ensure_started(),
                (False, "local_model_unavailable"),
            )
            self.assertFalse(supervisor.owned)


if __name__ == "__main__":
    unittest.main()
