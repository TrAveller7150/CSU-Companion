import os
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


def fetch(progress, stop, remember=False):
    _check_stop(stop)
    context = None
    browser = None
    try:
        with sync_playwright() as playwright:
            try:
                progress("正在启动浏览器")
                if remember:
                    context = _launch_browser(playwright, stop, True)
                else:
                    browser = _launch_browser(playwright, stop)
                    context = browser.new_context(accept_downloads=True)
                context.on("requestfailed", lambda req: _navigation_failure(req, progress))
                progress("正在打开学校门户")
                page = context.pages[0] if context.pages else context.new_page()
                page.goto(PORTAL_URL, wait_until="domcontentloaded")
                raw, grades = sync_portal(context, progress, stop)
                degree = None
                if grades:
                    try:
                        from degree_progress import build_progress
                        degree = build_progress(**_progress_pages(context, progress, stop))
                    except Exception:
                        # 培养方案或选课页面不可用时，仍允许原有课表及成绩同步。
                        _check_stop(stop)
                return raw, grades, degree
            finally:
                _close(context, browser)
    except SchoolError:
        raise
    except Exception as exc:
        raise _as_school_error(exc) from None


def _navigation_failure(request, progress):
    if (request.is_navigation_request() and urlsplit(request.url).hostname == JWC_HOST
            and "ERR_BLOCKED_BY_CLIENT" in (request.failure or "")):
        progress("教务跳转受阻。请查看浏览器风险提示，核对 csujwc.its.csu.edu.cn 后自行决定是否继续。")


def _launch_browser(playwright, stop, remember=False):
    for channel in ("msedge", "chrome"):
        _check_stop(stop)
        try:
            if remember:
                profile = Path(os.environ['LOCALAPPDATA']) / 'CSUCompanion' / 'school-browser' / channel
                return playwright.chromium.launch_persistent_context(profile, channel=channel, headless=False,
                    accept_downloads=True, ignore_default_args=['--password-store=basic','--use-mock-keychain'])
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
    attempts = 0
    last_click = None
    prompted = False
    initial_pages = set(context.pages)

    def enter():
        nonlocal attempts, last_click, prompted
        menu = _menu(context, "我的课表")
        if menu:
            return menu
        # 已弹出窗口时等待学校跳转，避免重复打开认证窗口。
        pending = any(page not in initial_pages for page in context.pages)
        elapsed = time.monotonic() - last_click if last_click is not None else 0
        if last_click is not None and elapsed < 2:
            return
        if pending:
            return
        if attempts >= 3:
            if elapsed >= 8 and not prompted:
                prompted = True
                progress("未能自动打开教务，请在融合门户点击「本科生教务」。")
            return
        entry = _menu(context, "本科生教务", PORTAL_HOST)
        if entry is None:
            return
        attempts += 1
        last_click = time.monotonic()
        progress(f"已进入融合门户，正在打开本科生教务（第 {attempts} 次）。")
        try:
            clicked = entry.evaluate("""e => {
                const r = e.getBoundingClientRect();
                const hit = document.elementFromPoint(r.x+r.width/2, r.y+r.height/2);
                if (!hit || !e.contains(hit)) return false;
                e.click();
                return true;
            }""", timeout=1500)
            if not clicked:
                entry.click(timeout=1500)
        except PlaywrightTimeoutError:
            progress("门户入口暂时被遮挡，请检查是否有公告需要关闭。")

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


def _progress_pages(context, progress, stop):
    def page(path):
        return next((f for f in _frames(context, JWC_HOST) if urlsplit(f.url).path == "/jsxsd/" + path), None)

    def visit(label, path):
        _check_stop(stop)
        progress(f"正在读取{label}。")
        _wait(context, stop, lambda: _menu(context, label), GRADES_WAIT).click(timeout=15000)
        return _wait(context, stop, lambda: page(path), GRADES_WAIT)

    def tables(frame):
        if frame.get_by_text("下一页", exact=True).filter(visible=True).count():
            raise ValueError("分页数据不完整")
        return frame.evaluate(_TABLES_JS)

    grades = tables(page("kscj/cjcx_list"))
    summary = tables(visit("学业进度完成情况", "xxwcqk/xs_xyjdqk.do"))
    plan = visit("培养管理", "pyfa/pyfazd_query")
    text = plan.locator("body").inner_text()
    curriculum = tables(plan)
    execution = tables(visit("我的执行计划", "pyfa/pyfa_query"))
    visit("我的选课", "xsxk/xklc_list")
    selection = visit("选课结果查询", "xsxk/xkjg_list")
    semester = selection.locator('select[name="xnxq01id"] option:checked').inner_text(timeout=5000).strip()
    return dict(semester=semester, selection=tables(selection), execution=execution,
                curriculum=curriculum, text=text, summary=summary, grades=grades)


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
