import re
from datetime import datetime, timedelta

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
