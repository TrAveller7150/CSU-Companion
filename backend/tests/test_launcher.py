"""启动器纯函数测试：只使用临时目录与合成文件，不启动服务器、不打开浏览器。"""

from __future__ import annotations

import importlib.util
import json
import sys
import tempfile
import unittest
from pathlib import Path

FRONTEND_DIR = Path(__file__).resolve().parents[2] / "frontend"
SPEC = importlib.util.spec_from_file_location("csu_launcher", FRONTEND_DIR / "launcher.py")
assert SPEC is not None and SPEC.loader is not None
launcher = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = launcher
SPEC.loader.exec_module(launcher)


class SnapshotPayloadTests(unittest.TestCase):
    def setUp(self) -> None:
        self._temp = tempfile.TemporaryDirectory()
        self.addCleanup(self._temp.cleanup)
        self.exports = Path(self._temp.name) / "exports"
        self.exports.mkdir()

    def write(self, name: str, data: bytes | str) -> None:
        path = self.exports / name
        if isinstance(data, str):
            path.write_text(data, encoding="utf-8")
        else:
            path.write_bytes(data)

    def test_primary_loaded_without_touching_fallback(self) -> None:
        self.write(launcher.PRIMARY_SNAPSHOT_NAME, '{"version":1,"groupAlias":"SOA"}')
        self.write(launcher.FALLBACK_SNAPSHOT_NAME, '{"version":1,"groupAlias":"OTHER"}')
        payload = launcher.build_snapshot_payload(self.exports)
        self.assertTrue(payload["available"])
        self.assertEqual(payload["source"], launcher.PRIMARY_SNAPSHOT_NAME)
        self.assertFalse(payload["fallback"])
        self.assertEqual(payload["content"], '{"version":1,"groupAlias":"SOA"}')
        self.assertEqual(payload["kind"], launcher.SNAPSHOT_KIND)
        self.assertEqual(payload["apiVersion"], 1)

    def test_primary_missing_falls_back_and_reports_actual_source(self) -> None:
        self.write(launcher.FALLBACK_SNAPSHOT_NAME, '{"version":1,"groupAlias":"SUKI"}')
        payload = launcher.build_snapshot_payload(self.exports)
        self.assertTrue(payload["available"])
        self.assertEqual(payload["source"], launcher.FALLBACK_SNAPSHOT_NAME)
        self.assertTrue(payload["fallback"])
        self.assertEqual(payload["content"], '{"version":1,"groupAlias":"SUKI"}')

    def test_both_missing_returns_empty_state_metadata(self) -> None:
        payload = launcher.build_snapshot_payload(self.exports)
        self.assertFalse(payload["available"])
        self.assertIsNone(payload["source"])
        self.assertEqual(payload["reason"], "missing")
        self.assertEqual(
            payload["checked"],
            [launcher.PRIMARY_SNAPSHOT_NAME, launcher.FALLBACK_SNAPSHOT_NAME],
        )
        self.assertNotIn("content", payload)
        self.assertIn("空态", launcher.describe_snapshot(payload))

    def test_primary_unreadable_does_not_silently_fallback(self) -> None:
        self.write(launcher.PRIMARY_SNAPSHOT_NAME, b"\xff\xfe\x00")
        self.write(launcher.FALLBACK_SNAPSHOT_NAME, '{"version":1}')
        payload = launcher.build_snapshot_payload(self.exports)
        self.assertFalse(payload["available"])
        self.assertEqual(payload["source"], launcher.PRIMARY_SNAPSHOT_NAME)
        self.assertEqual(payload["reason"], "unreadable")
        self.assertFalse(payload["fallback"])

    def test_too_large_candidate_is_rejected(self) -> None:
        self.write(launcher.PRIMARY_SNAPSHOT_NAME, "x" * 20)
        payload = launcher.build_snapshot_payload(self.exports, max_bytes=10)
        self.assertFalse(payload["available"])
        self.assertEqual(payload["source"], launcher.PRIMARY_SNAPSHOT_NAME)
        self.assertEqual(payload["reason"], "too_large")
        self.assertIn("too_large", launcher.describe_snapshot(payload))

    def test_raw_text_preserved_for_frontend_strict_validation(self) -> None:
        raw = '\ufeff{"version":1,"version":1,"groupAlias":"SOA"}'
        self.write(launcher.PRIMARY_SNAPSHOT_NAME, raw.encode("utf-8"))
        payload = launcher.build_snapshot_payload(self.exports)
        self.assertTrue(payload["available"])
        self.assertIn('"version":1,"version":1', payload["content"])
        self.assertFalse(payload["content"].startswith("\ufeff"))

        encoded = launcher.encode_snapshot_payload(payload)
        decoded = json.loads(encoded.decode("utf-8"))
        self.assertEqual(decoded["source"], launcher.PRIMARY_SNAPSHOT_NAME)
        self.assertIn('"version":1,"version":1', decoded["content"])

    def test_other_files_in_directory_are_ignored(self) -> None:
        self.write("unrelated.json", '{"version":1}')
        payload = launcher.build_snapshot_payload(self.exports)
        self.assertFalse(payload["available"])
        self.assertEqual(payload["reason"], "missing")

    def test_default_exports_dir_uses_localappdata(self) -> None:
        path = launcher.default_exports_dir({"LOCALAPPDATA": r"C:\Users\Example\AppData\Local"})
        self.assertEqual(
            path,
            Path(r"C:\Users\Example\AppData\Local") / "CSUCompanion" / "exports",
        )

    def test_default_academic_db_path_uses_localappdata(self) -> None:
        path = launcher.default_academic_db_path(
            {"LOCALAPPDATA": r"C:\Users\Example\AppData\Local"}
        )
        self.assertEqual(
            path,
            Path(r"C:\Users\Example\AppData\Local")
            / "CSUCompanion"
            / "academic.sqlite3",
        )


class RequestBoundaryTests(unittest.TestCase):
    def test_host_must_be_exact_loopback_with_port(self) -> None:
        self.assertTrue(launcher.is_allowed_host("127.0.0.1:54321", 54321))
        self.assertFalse(launcher.is_allowed_host("localhost:54321", 54321))
        self.assertFalse(launcher.is_allowed_host("127.0.0.1:1", 54321))
        self.assertFalse(launcher.is_allowed_host("evil.example:54321", 54321))
        self.assertFalse(launcher.is_allowed_host(None, 54321))

    def test_origin_is_limited_to_same_origin_or_absent(self) -> None:
        self.assertTrue(launcher.is_allowed_origin(None, 54321))
        self.assertTrue(launcher.is_allowed_origin("http://127.0.0.1:54321", 54321))
        self.assertFalse(launcher.is_allowed_origin("http://localhost:54321", 54321))
        self.assertFalse(launcher.is_allowed_origin("https://evil.example", 54321))
        self.assertFalse(launcher.is_allowed_origin("null", 54321))

    def test_browser_url_uses_loopback_and_put_token_in_fragment(self) -> None:
        url = launcher.browser_url(5000, "token-value")
        self.assertEqual(url, "http://127.0.0.1:5000/#snapshot=token-value")
        self.assertNotIn("token-value", url.split("#", 1)[0])


class StaticPathTests(unittest.TestCase):
    def setUp(self) -> None:
        self._temp = tempfile.TemporaryDirectory()
        self.addCleanup(self._temp.cleanup)
        base = Path(self._temp.name)
        self.root = base / "dist"
        (self.root / "assets").mkdir(parents=True)
        (self.root / "index.html").write_text("<html></html>", encoding="utf-8")
        (self.root / "assets" / "app.js").write_text("console.log(1)", encoding="utf-8")
        (self.root / "assets" / "a b.txt").write_text("space", encoding="utf-8")
        (self.root / ".hidden").write_text("hidden", encoding="utf-8")
        (base / "secret.txt").write_text("outside", encoding="utf-8")

    def resolve(self, request_path: str) -> Path | None:
        return launcher.resolve_static_path(self.root, request_path)

    def test_serves_root_and_dist_assets(self) -> None:
        self.assertEqual(self.resolve("/"), (self.root / "index.html").resolve())
        self.assertEqual(self.resolve("/index.html"), (self.root / "index.html").resolve())
        self.assertEqual(self.resolve("/assets/app.js"), (self.root / "assets" / "app.js").resolve())
        self.assertEqual(
            self.resolve("/assets/a%20b.txt"),
            (self.root / "assets" / "a b.txt").resolve(),
        )

    def test_rejects_traversal_and_malformed_paths(self) -> None:
        attempts = [
            "/../secret.txt",
            "/assets/../../secret.txt",
            "/%2e%2e/secret.txt",
            "/assets/%2e%2e/%2e%2e/secret.txt",
            "/..%2fsecret.txt",
            "/%2e%2e%2fsecret.txt",
            "/assets%2f..%2f..%2fsecret.txt",
            "/..\\secret.txt",
            "/..%5csecret.txt",
            "/%00index.html",
            "index.html",
            "//assets/app.js",
            "/assets//app.js",
            "/assets/./app.js",
            "/.hidden",
            "/missing.txt",
            "/assets",
            "/assets/",
            "/C:/Windows/win.ini",
            "/%ff",
        ]
        for attempt in attempts:
            with self.subTest(attempt=attempt):
                self.assertIsNone(self.resolve(attempt))

    def test_symlink_escape_rejected_when_supported(self) -> None:
        link = self.root / "escape.txt"
        try:
            link.symlink_to(self.root.parent / "secret.txt")
        except (OSError, NotImplementedError):
            self.skipTest("当前环境不支持创建符号链接")
        self.assertIsNone(self.resolve("/escape.txt"))

    def test_content_types_for_built_assets(self) -> None:
        self.assertEqual(launcher.content_type_for(Path("index.html")), "text/html; charset=utf-8")
        self.assertEqual(launcher.content_type_for(Path("app.js")), "text/javascript; charset=utf-8")
        self.assertEqual(launcher.content_type_for(Path("style.css")), "text/css; charset=utf-8")
        self.assertEqual(launcher.content_type_for(Path("favicon.svg")), "image/svg+xml; charset=utf-8")


if __name__ == "__main__":
    unittest.main()
