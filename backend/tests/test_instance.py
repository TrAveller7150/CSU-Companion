import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


@unittest.skipUnless(os.name=='nt','Windows launcher')
class InstanceTest(unittest.TestCase):
    def test_browser_can_load_page_before_open_returns(self):
        with tempfile.TemporaryDirectory() as root:
            cmd = [sys._base_executable, '-u', '-c', """
import launcher, urllib.request, sys
def open_page(url, **kw):
    try:
        client = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with client.open(url.split('#')[0], timeout=2) as page:
            print('loaded', page.status)
    except OSError:
        print('timeout')
    return True
launcher.webbrowser.open = open_page
sys.exit(launcher.main(['--tray']))
"""]
            with subprocess.Popen(cmd, cwd=Path(__file__).resolve().parents[2] / 'frontend',
                                  env=dict(os.environ, LOCALAPPDATA=root, PYTHONUTF8='1', CSU_WECHAT_AUTO_POLL='0'),
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE, encoding='utf8') as service:
                try:
                    import time
                    time.sleep(3.5)
                    output = service.communicate('exit\n', timeout=6)[0]
                    self.assertIn('loaded 200', output)
                finally:
                    service.terminate()

    def test_tray_reopens_and_stops_on_pipe_close(self):
        with tempfile.TemporaryDirectory() as root:
            cmd = [sys._base_executable, '-u', '-c',
                   "import launcher; launcher.webbrowser.open=lambda *a,**kw:print('opened'); "
                   "raise SystemExit(launcher.main(['--tray', '--no-browser']))"]
            with subprocess.Popen(cmd, cwd=Path(__file__).resolve().parents[2] / 'frontend',
                                  env=dict(os.environ, LOCALAPPDATA=root, PYTHONUTF8='1', CSU_WECHAT_AUTO_POLL='0'),
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE, encoding='utf8') as service:
                try:
                    output = service.communicate('open\n', timeout=10)[0]
                    self.assertEqual(service.returncode, 0)
                    self.assertEqual(output.count('opened'), 1)
                finally:
                    service.terminate()

    def test_reopen_and_release(self):
        with tempfile.TemporaryDirectory() as root:
            # Terminate the Python process directly, not the Windows venv redirector.
            cmd=[sys._base_executable,'-u','-c',
                 "import launcher; launcher.webbrowser.open=lambda *a,**kw:print('opened'); "
                 "raise SystemExit(launcher.main(['--no-browser']))"]
            opts=dict(cwd=Path(__file__).resolve().parents[2] / "frontend",env=dict(os.environ,LOCALAPPDATA=root,PYTHONUTF8='1',CSU_WECHAT_AUTO_POLL='0'),stdout=subprocess.PIPE,encoding='utf8')
            for i in range(2):
                with subprocess.Popen(cmd,**opts) as first:
                    try:
                        self.assertIn('CSU Companion',first.stdout.readline())
                        if i==0:
                            second=subprocess.run([sys.executable,'../backend/desktop.py'],timeout=4,**opts)
                            self.assertEqual(second.returncode,0)
                            self.assertNotIn('127.0.0.1',second.stdout)
                            self.assertIsNone(first.poll())
                            import time
                            time.sleep(0.7)
                            first.terminate()
                            self.assertIn('opened',first.communicate(timeout=4)[0])
                    finally:
                        first.terminate()
                        first.wait(timeout=4)
