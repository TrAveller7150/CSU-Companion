import threading
import unittest
from unittest.mock import patch

import school_browser as sb


class BrowserTest(unittest.TestCase):
    def test_valid_grade_table(self):
        tables = [[["序号", "初修学期", "获得学期", "课程", "成绩", "学分", "课程性质"],
                   ["1", "2024-2025-1", "2024-2025-2", "高数", "合格", "3", "选修"],
                   ["成绩明细"], ["2", "2025-2026-1", "", "英语", "0", "2", "必修"]]]
        grades = sb._parse_grades_tables(tables)
        self.assertEqual([g["semester"] for g in grades], ["2024-2025-2", "2025-2026-1"])
        self.assertEqual(grades[1]["score"], "0")
        self.assertEqual(set(grades[0]), {"semester", "course", "score", "credits"})

    def test_malformed_header(self):
        self.assertIsNone(sb._parse_grades_tables([[["课程性质", "成绩", "学分", "学期"]]]))

    def test_remember_uses_dedicated_profile(self):
        from unittest.mock import MagicMock
        pw = MagicMock()
        with patch.dict('os.environ',LOCALAPPDATA='local'):
            sb._launch_browser(pw,threading.Event(),True)
        call = pw.chromium.launch_persistent_context.call_args
        self.assertIn('CSUCompanion',str(call.args[0]))
        self.assertIn('msedge',str(call.args[0]))
        pw.chromium.launch.assert_not_called()

    def test_stop_before_launch(self):
        stop = threading.Event()
        stop.set()
        with patch.object(sb, "sync_playwright") as launch, self.assertRaises(sb.SchoolError):
            sb.fetch(lambda _: None, stop)
        launch.assert_not_called()

    def test_blocked_navigation_prompts_user_only_for_school(self):
        from unittest.mock import Mock
        prompt = Mock()
        request = Mock(url="https://other.invalid", failure="net::ERR_BLOCKED_BY_CLIENT")
        sb._navigation_failure(request, prompt)
        prompt.assert_not_called()
        request.url = f"http://{sb.JWC_HOST}/?ticket=private"
        sb._navigation_failure(request, prompt)
        prompt.assert_called_once()
        self.assertIn("风险", prompt.call_args.args[0])
        self.assertNotIn("private", prompt.call_args.args[0])
        request.failure = "net::ERR_ABORTED"
        sb._navigation_failure(request, prompt)
        prompt.assert_called_once()

    def test_offline_portal_print_popup_and_grades(self):
        pages = {
            sb.PORTAL_URL: '<iframe src="/student"></iframe>',
            sb.PORTAL_URL + 'student': f'''<a target="_blank" href="https://{sb.JWC_HOST}/home"
                onclick="if (!this.dataset.ready) {{ this.dataset.ready=1; return false }}">本科生教务</a>''',
            '/home': '<a href="/jsxsd/xskb/xskb_list.do">我的课表</a>',
            '/jsxsd/xskb/xskb_list.do': '''<a href="/jsxsd/kscj/cjcx_list">我的成绩</a>
                <input type="button" value="打 印" onclick="window.open('/jsxsd/xskb/xskb_print.do')">''',
            '/jsxsd/kscj/cjcx_list': '''<table><tr><th>学期</th><th>课程</th><th>学分</th><th>成绩</th></tr>
                <tr><td>2025-2026-1</td><td>数学</td><td>3</td><td>优秀</td></tr></table>''',
        }

        def serve(route):
            url = route.request.url.removeprefix('https://' + sb.JWC_HOST)
            if url == '/jsxsd/xskb/xskb_print.do':
                route.fulfill(body=b'xls', headers={'Content-Disposition': 'attachment; filename=demo.xls'})
            elif url in pages:
                route.fulfill(body=pages[url], content_type='text/html; charset=utf-8')
            else:
                route.abort()

        with sb.sync_playwright() as pw:
            for channel in ('msedge', 'chrome'):
                try:
                    browser = pw.chromium.launch(channel=channel)
                    break
                except Exception:
                    continue
            else:
                self.skipTest('需要安装 Edge 或 Chrome')
            with browser:
                ctx = browser.new_context(accept_downloads=True)
                ctx.route('**/*', serve)
                ctx.new_page().goto(sb.PORTAL_URL)
                with patch.object(sb, 'LOGIN_TIMEOUT', 5):
                    raw, grades = sb.sync_portal(ctx, lambda _: None, threading.Event())
                self.assertEqual(raw, b'xls')
                self.assertEqual(grades[0]['score'], '优秀')
