import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


@unittest.skipUnless(os.name=='nt','Windows launcher')
class InstanceTest(unittest.TestCase):
    def test_tray_opens_three_times_with_working_apis(self):
        import base64
        import io
        import json
        import queue
        import threading
        import urllib.request
        from urllib.parse import urlsplit
        from PIL import Image, ImageDraw

        with tempfile.TemporaryDirectory() as root:
            opts = dict(cwd=Path(__file__).resolve().parents[2] / 'frontend',
                        env=dict(os.environ, LOCALAPPDATA=root, PYTHONUTF8='1',
                                 CSU_WECHAT_AUTO_POLL='0', CSU_TRAY_PIPE='1'),
                        stdout=subprocess.PIPE, encoding='utf8')
            script = """import launcher, sys
launcher.webbrowser.open = lambda *a, **kw: print('unexpected browser')
sys.exit(launcher.main(['--tray']))"""
            with subprocess.Popen([sys.executable, '-u', '-c', script],
                                  stdin=subprocess.PIPE, **opts) as service:
                try:
                    lines = queue.Queue()
                    def read():
                        for line in service.stdout:
                            if line.startswith('CSU_OPEN ') or 'unexpected browser' in line:
                                lines.put(line.strip())
                    threading.Thread(target=read, daemon=True).start()
                    client = urllib.request.build_opener(urllib.request.ProxyHandler({}))
                    for i in range(3):
                        if i:
                            repeat = subprocess.run([sys.executable, '../backend/desktop.py', '--tray'],
                                                    timeout=10, **opts)
                            self.assertEqual(repeat.returncode, 0)
                            self.assertNotIn('#snapshot=', repeat.stdout)
                        line = lines.get(timeout=5)
                        self.assertTrue(line.startswith('CSU_OPEN '))
                        url = urlsplit(line.split(' ', 1)[1])
                        if not i:
                            initial = url
                        self.assertTrue(initial == url)
                        base = 'http://' + url.netloc + '/'
                        with client.open(base, timeout=3) as response:
                            self.assertEqual(response.status, 200)
                        api = base + 'api/' + url.fragment.split('=')[1] + '/academic/'
                        if i == 1:
                            image = Image.new('RGB', (520, 110), 'white')
                            ImageDraw.Draw(image).text((25, 22), 'CSU 2026', fill='black', font_size=56)
                            buf = io.BytesIO()
                            image.save(buf, format='PNG')
                            payload = json.dumps(dict(imageBase64=base64.b64encode(buf.getvalue()).decode()))
                            req = urllib.request.Request(api + 'ocr', payload.encode(), {'Content-Type': 'application/json'})
                            with client.open(req, timeout=15) as response:
                                self.assertIn('2026', json.load(response).get('text', ''))
                        for action in ('timetable', 'list'):
                            endpoint = api + action
                            req = urllib.request.Request(endpoint, b'{}', {'Content-Type': 'application/json'})
                            with client.open(req, timeout=3) as response:
                                self.assertNotIn('error', json.load(response))
                finally:
                    service.stdin.close()
                    try:
                        service.wait(timeout=4)
                    except subprocess.TimeoutExpired:
                        service.kill()
                        raise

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
