import re
from datetime import datetime, timedelta, timezone

_TARGET = re.compile(r"今天晚上|今晚|明天晚上|明晚")
_LAB = re.compile(r"(?:实验课|上机课)(?!件|代表|表|教案|大纲|教材|课本|考试|测验|作业|报告|竞赛|比赛|论文)")
_BAD = re.compile(
    r'[?？]|取消|停课|暂停|停开|放假|作废|没|未安排|未定|不上|不开|不安排|不(?:用|需|必)(?:上|来|到)|无需上|'
    r'调整|变更|更改|变动|变了|改到|改为|改期|调至|调课|换教室|补课|推迟|延后|延期|提前上课|'
    r'报告(?!厅)|汇报|总结|作业|考试|测验|上完|上过|结束|提交|已完成|我(?!们|校|院|系|班)|'
    r'可能|暂定|待定|不确定|另行|转发|转告|转自|repost|forward|fw|【转】|转[:：]|^转\s|'
    r'吗|呢|是否|有没有|什么|怎么|请问|哪|几[点时节]|[不么]$|讲座|会议|开会|班会|社团|比赛|活动',re.I)
_OTHER_TIME = re.compile(
    r'昨天|前天|后天|昨晚|后晚|今早|明早|今天|明天|早上|上午|中午|下午|凌晨|下个月|周|星期|礼拜|'
    r'[一二三四五六七八九十两\d](?:月|日|号(?!楼|实验楼|教室|机房)|时|点|节)|\d[:：]\d|(?<!\d)\d{1,2}[-/.]\d{1,2}(?!\d)')


def reply(question, answer, course, courses, first):
    if not question or not course or not re.fullmatch(r'今天(上午|下午)(?:是|上)?(?:实验课|上机课)[。！! ]*', answer['text'].strip()):
        return None
    match = re.search(r'今天(上午|下午)第([一二12])(?:大)?节是?(?:实验课|上机课)还是(?:正常上课|理论课|普通课)[?？]?$', question['text'].strip())
    if not match or not answer['text'].strip().startswith('今天' + match[1]):
        return None
    zone = timezone(timedelta(hours=8))
    sent, confirmed = [datetime.fromtimestamp(float(m['sentAt']), zone) for m in (question, answer)]
    if sent.date() != confirmed.date() or not 0 < (confirmed - sent).total_seconds() <= 600:
        return None
    start = (5 if match[1] == '下午' else 1) + (2 if match[2] in '二2' else 0)
    week = (sent.date() - first).days // 7 + 1
    matches = [c for c in courses if c['course'] == course and c['dayOfWeek'] == sent.isoweekday()
               and week in c['weeks'] and (c['periodStart'], c['periodEnd']) == (start, start + 1)]
    if len(matches) == 1:
        return dict(date=sent.date().isoformat(), start=start, end=start + 1)


def evening(text, sent):
    if not isinstance(text, str) or not isinstance(sent, datetime):
        return None
    s = text.strip()
    if not _LAB.search(s) or _BAD.search(s):
        return None
    targets = _TARGET.findall(s)
    if len({t[0] for t in targets}) > 1 or _OTHER_TIME.search(_TARGET.sub(' ',s)):
        return None
    if targets:
        return sent.date() + timedelta(days=1) if targets[0][0] == "明" else sent.date()
    if 16 <= sent.hour < 19 and "晚上" in s:
        return sent.date()
    return None


_DAY = {c: i for i, c in enumerate("一二三四五六日")}
_DAY["天"] = 6
_WEEKDAY = re.compile(r"(?:星期|周|礼拜)([一二三四五六日天])")
_WEEK = re.compile(r"第\s*(\d{1,2})\s*周")
_WEEK_RANGE = re.compile(r"第\s*\d{1,2}\s*周?\s*[-~～—至到]\s*第?\s*\d{1,2}\s*周")
_PERIOD = re.compile(
    r"(?:第\s*)?(\d{1,2})\s*[-~～—至到]\s*(\d{1,2})\s*节|"
    r"(?:第|下午|上午|中午|晚上|早上|(?:星期|周|礼拜)[一二三四五六日天])\s*(\d{1,2})\s*节"
)


def listed_sessions(text, first):
    """Only dated lines that explicitly state a lab period and venue, not nearby submission dates."""
    if not first or re.search(r'取消|暂定|待定|延期|任选|改期|推迟|[？?]|转发',text):
        return []
    result = []
    for line in text.splitlines():
        m = re.fullmatch(r'(\d{1,2})月(\d{1,2})日\s*第?\s*(\d{1,2})\s*[-–—~～至到]\s*(\d{1,2})\s*节\s*'
                         r'(?:上机|实验)(?:课)?地点[是为：: ]+([^。；\n]{1,60})[。；]?',line.strip())
        if not m:
            continue
        month,num,start,end = map(int,m.groups()[:4])
        try:
            when = first.replace(year=first.year+int(month<first.month),month=month,day=num)
        except ValueError:
            return []
        if not (first<=when<first+timedelta(weeks=26) and 1<=start<=end<=10):
            return []
        result.append((when,start,end))
    return result


def course_by_sessions(messages, first, courses):
    if not first:
        return ''
    dates = set()
    matches = None
    for m in messages:
        for when,start,end in listed_sessions(m['text'],first):
            week = (when-first).days//7+1
            found = {c['course'] for c in courses if c.get('dayOfWeek')==when.isoweekday()%7
                     and week in c.get('weeks',[]) and (c['periodStart'],c['periodEnd'])==(start,end)}
            if len(found)!=1:
                return ''
            dates.add(when)
            matches = found if matches is None else matches & found
    return next(iter(matches)) if len(dates)>=2 and matches else ''


def dated(text, first, courses):
    """Resolve parallel sections only against an exact, unique regular lesson on each date."""
    if '实验' not in text or re.search(r'取消|暂停|另行|改期|推迟|任选|合并|连续|暂定|分组|[?？]|提交|报告|补课|[班组]|如果|可能',text):
        return []
    names = {c['course'] for c in courses if c['course'] and c['course'] in text}
    if len(names)!=1:
        return []
    course = names.pop()
    result = []
    for line in text.splitlines():
        if not re.search(r'\d+月\d+日',line):
            if re.search(r'\d+节',line):
                return []
            continue
        pattern = r'(?:本?周|星期)([一二三四五六日天])[（(](\d{1,2})月(\d{1,2})日[）)]'
        match = re.search(pattern,line)
        spans = [(int(a),int(b)) for a,b in re.findall(r'(\d{1,2})[-–—至](\d{1,2})节',line)]
        room = re.search(r'实验地点[：:]\s*([^。；\n]{1,60})[。；]?\s*$',line)
        if not match or not spans or not room or len(re.findall(r'\d+月\d+日',line))!=1:
            return []
        try:
            day = first.replace(year=first.year+int(int(match[2])<first.month),month=int(match[2]),day=int(match[3]))
        except ValueError:
            return []
        week = (day-first).days//7+1
        if not 1<=week<=26 or day.weekday()!='一二三四五六日'.index(match[1].replace('天','日')):
            return []
        lessons = [c for c in courses if c.get('dayOfWeek')==day.isoweekday()%7 and week in c.get('weeks',[])]
        own = [(c['periodStart'],c['periodEnd']) for c in lessons if c['course']==course]
        if len(own)!=1 or own[0] not in spans or any(not 1<=a<=b<=10 for a,b in spans):
            return []
        start,end = own[0]
        if any(c['course']!=course and c['periodStart']<=end and c['periodEnd']>=start for c in lessons):
            return []
        result.append(dict(date=day.isoformat(),start=start,end=end,course=course,location=room[1].strip()))
    return result if len(result)>=2 and len({s['date'] for s in result})==len(result) else []


def weekly(text, first_monday):
    if not isinstance(text, str) or not isinstance(first_monday, str):
        return []
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", first_monday) or _BAD.search(text) or _WEEK_RANGE.search(text):
        return []
    try:
        monday = datetime.strptime(first_monday, "%Y-%m-%d").date()
    except ValueError:
        return []
    if monday.weekday() or re.search(r'分组|分班|仅限|如果|部分|除外|自愿|报名|[班组]|(?:不用|无需)参加',text):
        return []
    weeks = [int(w) for w in _WEEK.findall(text)]
    if not weeks or any(not 1 <= w <= 26 for w in weeks):
        return []
    days = {_DAY[c] for c in _WEEKDAY.findall(text)}
    if len(days) != 1:
        return []
    periods = set()
    for a, b, c in _PERIOD.findall(text):
        start, end = (int(a), int(b)) if a else (int(c), int(c))
        if not (1 <= start <= end <= 10):
            return []
        periods.add((start, end))
    if len(periods) != 1:
        return []
    start, end = periods.pop()
    day = days.pop()
    return [
        dict(
            date=(monday + timedelta(days=(w - 1) * 7 + day)).isoformat(),
            start=start,
            end=end,
            replaces="",
        )
        for w in sorted(set(weeks))
    ]
