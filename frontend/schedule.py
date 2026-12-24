"""Confirmed, date-specific overrides of a recurring timetable."""
import json
import re
from contextlib import closing
from datetime import date, timedelta

import academic
import timetable


def suggest(text, deadline, path):
    text = re.sub(r"\s+", "", text)
    pattern = r"第?(\d{1,2})[-—－~至到、](\d{1,2})节"
    periods = re.search(pattern, text)
    ranges = sorted(set(re.findall(pattern,text)))
    if len(ranges)>1:
        if re.search('任选|二选一|或者|或|分别选',text):
            return None
        if deadline:
            day = date.fromisoformat(deadline[:10])
            selected = re.findall(rf'(?<!\d)0?{day.month}月0?{day.day}[日号](?:下午|上午|晚上)?'+pattern,text)
            if selected:
                ranges = sorted(set(selected))
        spans = sorted((int(a),int(b)) for a,b in ranges)
        if len(spans)>1 and ('合并' not in text and len(set(re.findall(r'\d+月\d+日',text)))!=1
                            or any(a!=prev+1 for (_,prev),(a,_) in zip(spans,spans[1:]))):
            return None
        if deadline and all(1<=a<=b<=12 for a,b in spans):
            return dict(date=deadline[:10],start=spans[0][0],end=spans[-1][1],replaces='')
        return None
    major = re.search(r"第?([一二三四五1-5])大节", text)
    clocks = re.search(r"(\d{1,2})[:：](\d{2})[-—－~～至到](\d{1,2})[:：](\d{2})", text)
    if periods:
        start, end = map(int, periods.groups())
    elif major:
        end = 2 * ("一二三四五12345".index(major[1]) % 5 + 1)
        start = end - 1
    elif clocks:
        h, m, h2, m2 = map(int, clocks.groups())
        starts = [8, 10, 14, 16, 19]
        if m != 0 or m2 != 40 or h not in starts or h2 - 1 not in starts:
            return None
        start, end = starts.index(h) * 2 + 1, starts.index(h2 - 1) * 2 + 2
    else:
        return None
    if not 1 <= start <= end <= 12:
        return None
    when = deadline[:10]
    week = re.search(r"第?(\d{1,2})周[，,]?(?:星期|周)([一二三四五六日天])", text)
    if week:
        first = timetable.handle("timetable", {}, path).get("firstMonday")
        number = int(week[1])
        if not first or not 1 <= number <= 60:
            return None
        offset = "一二三四五六日".index(week[2].replace("天", "日"))
        when = (date.fromisoformat(first) + timedelta(days=(number - 1)*7 + offset)).isoformat()
    if when:
        return dict(date=when, start=start, end=end, replaces="")
    return None


def place(db, task_id, kind, slot):
    if not isinstance(slot, dict) or kind not in ("lab", "exam"):
        raise academic._ApiError("invalid_slot")
    start, end = slot.get("start"), slot.get("end")
    replaces = slot.get("replaces", "")
    try:
        day = date.fromisoformat(slot["date"])
    except (ValueError, TypeError, KeyError):
        raise academic._ApiError("invalid_slot") from None
    if (day.isoformat() != slot["date"] or type(start) is not int or type(end) is not int
            or not 1 <= start <= end <= 12 or not isinstance(replaces, str)):
        raise academic._ApiError("invalid_slot")
    if replaces:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='timetable'").fetchone():
            raise academic._ApiError("invalid_replacement")
        row = db.execute("SELECT content, imported_at FROM timetable WHERE id=1").fetchone()
        if not row:
            raise academic._ApiError("invalid_replacement")
        table = timetable.apply_lessons(db, dict(json.loads(row[0]), importedAt=row[1]))
        week = (day - date.fromisoformat(table["firstMonday"])).days // 7 + 1
        if not any(c["course"] == replaces and c["dayOfWeek"] == day.isoweekday() % 7
                   and start <= c["periodStart"] <= c["periodEnd"] <= end and week in c["weeks"]
                   for c in table["courses"]):
            raise academic._ApiError("invalid_replacement")
    db.execute("INSERT INTO placements(task_id,slot) VALUES(?,?)",
               (task_id, json.dumps(dict(date=day.isoformat(), start=start, end=end, replaces=replaces))))


def update(action, body, path):
    task_id = academic._parse_int(body.get("taskId"))
    with closing(academic._connect(path)) as db, db:
        if not db.execute("SELECT id FROM tasks WHERE id=?", (task_id,)).fetchone():
            raise academic._ApiError("task_not_found")
        if action == "unschedule":
            db.execute("UPDATE placements SET slot=NULL WHERE task_id=?", (task_id,))
            return {"ok": True}
        done = body.get("done")
        if type(done) is not bool:
            raise academic._ApiError("invalid_request")
        db.execute("INSERT INTO placements(task_id,done) VALUES (?,?) "
                   "ON CONFLICT(task_id) DO UPDATE SET done=excluded.done", (task_id, done))
        return {"done": done}
