import re
import time
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import TimeoutError as PlaywrightTimeoutError
from playwright.sync_api import sync_playwright


PORTAL_URL = "https://my.csu.edu.cn/"
PORTAL_HOST = "my.csu.edu.cn"
JWC_HOST = "csujwc.its.csu.edu.cn"

LOGIN_TIMEOUT = 300.0
STEP_TIMEOUT = 30.0
GRADES_WAIT = 5.0

E_CANCELLED = "操作已取消，请重试"
E_TIMEOUT = "操作超时，请重试"
E_CLOSED = "浏览器已关闭，请重试"
E_BROWSER = "未找到可用的浏览器，请安装 Edge 或 Chrome 后重试"
E_TIMETABLE = "导出课表失败，请重试"
E_FAILED = "操作失败，请重试"

_TABLES_JS = """() => Array.from(document.querySelectorAll("table")).map(t =>
  Array.from(t.rows).map(r =>
    Array.from(r.cells).map(c => (c.innerText || c.textContent || "").trim())
  )
)"""


class SchoolError(Exception):
    """仅承载固定的安全错误提示。"""


def fetch(progress, stop):
    _check_stop(stop)
    context = None
    browser = None
    try:
        with sync_playwright() as playwright:
            try:
                progress("正在启动浏览器")
                browser = _launch_browser(playwright, stop)
                context = browser.new_context(accept_downloads=True)
                progress("正在打开学校门户")
                page = context.new_page()
                page.goto(PORTAL_URL, wait_until="domcontentloaded")
                return sync_portal(context, progress, stop)
            finally:
                _close(context, browser)
    except SchoolError:
        raise
    except Exception as exc:
        raise _as_school_error(exc) from None


def _launch_browser(playwright, stop):
    for channel in ("msedge", "chrome"):
        _check_stop(stop)
        try:
            return playwright.chromium.launch(channel=channel, headless=False)
        except Exception:
            continue
    raise SchoolError(E_BROWSER)


def _close(context, browser):
    for item in (context, browser):
        if item is not None:
            try:
                item.close()
            except Exception:
                pass


def _wait(context, stop, find, timeout=STEP_TIMEOUT):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        _check_stop(stop)
        pages = context.pages
        if not pages:
            raise SchoolError(E_CLOSED)
        result = find()
        if result:
            return result
        try:
            pages[0].wait_for_timeout(200)
        except Exception:
            if not context.pages:
                raise SchoolError(E_CLOSED) from None
    raise SchoolError(E_TIMEOUT)


def _frames(context, host):
    for page in context.pages:
        if urlsplit(page.url).hostname == host:
            for frame in reversed(page.frames):
                if urlsplit(frame.url).hostname == host:
                    yield frame


def _menu(context, label, host=JWC_HOST):
    for frame in _frames(context, host):
        link = frame.get_by_text(label, exact=True).filter(visible=True).first
        if link.count():
            return link


def sync_portal(context, progress, stop):
    progress("请在学校统一认证页完成登录。")
    attempted = False
    attempted_at = 0

    def enter():
        nonlocal attempted, attempted_at
        menu = _menu(context, "我的课表")
        if not menu and not attempted:
            entry = _menu(context, "本科生教务", PORTAL_HOST)
            if entry:
                attempted = True
                attempted_at = time.monotonic()
                try:
                    # 门户 iframe 有缩放，屏幕坐标可能落在邻近菜单上。
                    clicked = entry.evaluate("""e => {
                        const r = e.getBoundingClientRect();
                        const hit = document.elementFromPoint(r.x+r.width/2, r.y+r.height/2);
                        if (!hit || !e.contains(hit)) return false;
                        e.click();
                        return true;
                    }""")
                    if not clicked:
                        entry.click(timeout=3000)
                except PlaywrightTimeoutError:
                    progress("请在融合门户点击「本科生教务」，进入后会自动继续。")
        if not menu and attempted_at and time.monotonic() - attempted_at > 8:
            progress("请检查教务窗口是否已打开，必要时在融合门户点击「本科生教务」。")
            attempted_at = 0
        return menu

    schedule = _wait(context, stop, enter, LOGIN_TIMEOUT)
    progress("正在下载本学期课表。")
    schedule.click(timeout=5000)
    raw = _export_timetable(context, stop)
    progress("正在读取有效成绩及学分。")
    try:
        menu = _wait(context, stop, lambda: _menu(context, "我的成绩"), GRADES_WAIT)
        menu.click(timeout=5000)
        grades = _wait(context, stop, lambda: _read_grades(context), GRADES_WAIT)
    except Exception:
        _check_stop(stop)
        grades = None
    return raw, grades


def _export_timetable(context, stop):
    def button():
        for frame in _frames(context, JWC_HOST):
            if urlsplit(frame.url).path == "/jsxsd/xskb/xskb_list.do":
                return frame.get_by_role("button", name=re.compile(r"^打\s*印$")).first

    # 「打 印」会新开临时窗口，下载事件可能来自该窗口。
    downloads = []
    def capture(download):
        url = urlsplit(download.url)
        if url.hostname == JWC_HOST and url.path == "/jsxsd/xskb/xskb_print.do":
            downloads.append(download)

    def watch(page):
        page.on("download", capture)

    for page in context.pages:
        watch(page)
    context.on("page", watch)
    try:
        _wait(context, stop, button).click(timeout=5000)
        download = _wait(context, stop, lambda: downloads)[0]
        path = download.path()
        if not path:
            raise SchoolError(E_TIMETABLE)
        return Path(path).read_bytes()
    finally:
        context.remove_listener("page", watch)
        for page in context.pages:
            page.remove_listener("download", capture)


def _read_grades(context):
    for frame in _frames(context, JWC_HOST):
        if urlsplit(frame.url).path == "/jsxsd/kscj/cjcx_list":
            if frame.get_by_text("下一页", exact=True).filter(visible=True).count():
                return None
            tables = frame.evaluate(_TABLES_JS)
            return _parse_grades_tables(tables)


def _parse_grades_tables(tables):
    for rows in tables:
        if not rows:
            continue
        header = {"".join(cell.split()): i for i, cell in enumerate(rows[0])}
        if not {"课程", "成绩", "学分"} <= header.keys():
            continue
        terms = [key for key in ("获得学期", "初修学期", "学期") if key in header]
        if not terms:
            continue
        grades = []
        for row in rows[1:]:
            if len(row) != len(rows[0]):
                continue
            term = next((row[header[key]] for key in terms if row[header[key]]), "")
            if term and row[header["课程"]] and row[header["成绩"]]:
                grades.append(dict(semester=term, course=row[header["课程"]],
                                   score=row[header["成绩"]], credits=row[header["学分"]]))
        return grades or None


def _check_stop(stop):
    if stop is not None and stop.is_set():
        raise SchoolError(E_CANCELLED)


def _as_school_error(exc, default=E_FAILED):
    if isinstance(exc, SchoolError):
        return exc
    try:
        message = str(exc).lower()
    except Exception:
        message = ""
    text = f"{type(exc).__name__.lower()} {message}"
    if any(word in text for word in ("closed", "disconnected", "not connected", "已关闭")):
        return SchoolError(E_CLOSED)
    if isinstance(exc, (TimeoutError, PlaywrightTimeoutError)):
        return SchoolError(E_TIMEOUT)
    if "timeout" in text or "timed out" in text:
        return SchoolError(E_TIMEOUT)
    return SchoolError(default)
