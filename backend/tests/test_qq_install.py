import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import launcher
import qq_install
import qq_sync


class QqInstallTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name) / "NapCat"
        self.path = self.root / "config" / "onebot11.json"
        self.admin = Mock()
        self.admin.install.side_effect = self.install_stub
        self.admin.bundled_package.return_value = Path(tmp.name) / "shell.zip"
        self.admin.bundled_package.return_value.touch()

    def install_stub(self, settings, *, archive_path):
        directory = settings.data_dir / "NapCat"
        directory.mkdir()
        (directory / "launcher-user.bat").touch()
        return {"ok": True, "installed": True}

    def test_fresh_install_and_reuse(self):
        self.assertIsNone(qq_install.prepare(self.root, self.admin))
        token = qq_sync.load_local_onebot_token(self.path)
        self.assertGreaterEqual(len(token), 32)
        network = json.loads(self.path.read_text())["network"]
        self.assertEqual(network["httpClients"], [])
        self.assertEqual(network["httpServers"][0]["host"], "127.0.0.1")
        self.assertFalse(network["httpServers"][0]["enableCors"])
        ui = json.loads((self.path.parent / "webui.json").read_text())
        self.assertEqual(ui["host"], "127.0.0.1")
        self.assertNotEqual(token, ui["token"])
        self.assertIsNone(qq_install.prepare(self.root, self.admin))
        self.assertEqual(token, qq_sync.load_local_onebot_token(self.path))
        self.admin.install.assert_called_once()

    def test_incomplete_existing_install_is_untouched(self):
        self.path.parent.mkdir(parents=True)
        self.path.write_text("existing")
        self.assertTrue(qq_install.prepare(self.root, self.admin))
        self.admin.install.assert_not_called()
        self.assertEqual(self.path.read_text(), "existing")

    def test_missing_qq_or_archive_and_failed_install_leave_no_partial_engine(self):
        self.admin.find_qq_exe.return_value = None
        self.assertIn("电脑 QQ", qq_install.prepare(self.root, self.admin))
        self.admin.find_qq_exe.return_value = Path("QQ.exe")
        self.admin.bundled_package.return_value.unlink()
        self.assertTrue(qq_install.prepare(self.root, self.admin))
        self.admin.install.assert_not_called()
        self.admin.bundled_package.return_value.touch()
        self.admin.install.side_effect = lambda *a, **k: {"ok": False, "error": "secret"}
        self.assertNotIn("secret", qq_install.prepare(self.root, self.admin))
        self.assertFalse(self.root.exists())

    def test_only_explicit_install_can_write(self):
        service = Mock(onebot_port=13001)
        with patch("qq_sync.default_config_path", return_value=self.path), \
                patch("qq_sync.OneBotClient") as client, patch("os.startfile") as start, \
                patch("qq_install.install", return_value="请先安装电脑 QQ") as install:
            client.return_value.get_login_info.side_effect = OSError()
            for launch in (False, True):
                self.assertFalse(launcher.qq_login(service, launch)["installed"])
            install.assert_not_called()
            result = launcher.qq_login(service, True, install=True)
            install.assert_called_once_with(self.root)
            self.assertIn("电脑 QQ", result["detail"])
            start.assert_not_called()
