import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


@unittest.skipUnless(os.name=='nt','Windows launcher')
class InstanceTest(unittest.TestCase):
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
