"""从中南大学公开校历核对教学第 1 周周一。"""

from datetime import date, timedelta
from io import BytesIO
import re
from urllib.request import urlopen


def _read(path):
    url = "https://www.csu.edu.cn" + path
    with urlopen(url, timeout=4) as response:
        data = response.read(2_000_001)
        if response.url != url or len(data) > 2_000_000:
            raise ValueError("校历链接或大小异常")
        return data


def parse(semester, text):
    # 校历从星期日开始。核对表头和第 1 周的实际日期，避免取到报到日或新生开课日。
    header = re.search(
        r"中南大学(\d{4})[-—–](\d{4})学?年校历第([一二])学期[（(](\d{4})\.(\d{1,2})\.(\d{1,2})[-—–]",
        re.sub(r"\s+", "", text),
    )
    if not header:
        return None
    first, last, term, year, month, day = header.groups()
    number = "1" if term == "一" else "2"
    if (semester != f"{first}-{last}-{number}" or int(last) != int(first) + 1
            or year != (first if number == "1" else last)):
        return None
    try:
        start = date(int(year), int(month), int(day))
    except ValueError:
        return None
    month_name = "一 二 三 四 五 六 七 八 九 十 十一 十二".split()[start.month - 1]
    row = re.search(r"日\s*一\s*二\s*三\s*四\s*五\s*六\s+1\s+" + month_name +
                    r"\s*月\s+(\d+)\s+(\d+)\s+(\d+)\b", text)
    if start.weekday() != 6 or not row or any(
        int(value) != (start + timedelta(days=i)).day for i, value in enumerate(row.groups())
    ):
        return None
    return (start + timedelta(days=1)).isoformat()


def lookup(semester):
    if not re.fullmatch(r"\d{4}-\d{4}-[12]", semester):
        return None
    try:
        from pypdf import PdfReader

        year, term = semester.rsplit("-", 1)
        label = year + ("学年第一学期校历" if term == "1" else "学年第二学期校历")
        index = _read("/cyxx.htm").decode()
        link = re.search(r"""href=["']/?(info/1050/\d+\.htm)["'][^>]*>\s*""" + label + r"\s*</a>", index)
        if not link:
            return None
        page = _read("/" + link[1]).decode()
        pdf = re.search(r"""showVsbpdfIframe\(\s*["'](/__local/[\w/.-]+\.pdf)["']""", page)
        if not pdf:
            return None
        data = _read(pdf[1])
        if data.startswith(b"%PDF-"):
            return parse(semester, PdfReader(BytesIO(data)).pages[0].extract_text())
    except Exception:
        # 网络、PDF 依赖或版式异常不应阻止导入课表和成绩。
        return None
    return None
