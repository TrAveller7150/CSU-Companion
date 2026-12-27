"""Local semester facts. Only selected course facts enter extraction prompts."""
import json
import re
import qq_sync
import time
from contextlib import closing
from datetime import date, datetime, timedelta

import academic

SCHEMA = '''
CREATE TABLE IF NOT EXISTS study_profile(term TEXT PRIMARY KEY, major TEXT, year INTEGER, number INTEGER);
CREATE TABLE IF NOT EXISTS study_groups(term TEXT, account TEXT, grp TEXT, kind TEXT, course TEXT,
    PRIMARY KEY(term,account,grp));
CREATE TABLE IF NOT EXISTS study_scope(term TEXT, account TEXT, grp TEXT, course TEXT, day TEXT, label TEXT,
    PRIMARY KEY(term,account,grp,course,day,label));
CREATE TABLE IF NOT EXISTS study_answers(term TEXT, course TEXT, answer TEXT, day TEXT, PRIMARY KEY(term,course));
CREATE TABLE IF NOT EXISTS study_aliases(term TEXT, alias TEXT, course TEXT, PRIMARY KEY(term,alias));
CREATE TABLE IF NOT EXISTS study_major_aliases(term TEXT, major TEXT, alias TEXT, PRIMARY KEY(term,major,alias));
'''


def current_table(db):
    if db.execute("SELECT 1 FROM sqlite_master WHERE name='timetable'").fetchone():
        row = db.execute('SELECT content FROM timetable WHERE id=1').fetchone()
        if row:
            return json.loads(row[0])
    return {}


def term(db):
    return current_table(db).get('firstMonday','')


def aliases(db):
    table = current_table(db)
    start = table.get('firstMonday','')
    if not start:
        return {}
    courses = {c['course'] for c in table.get('courses',[])}
    return {a:c for a,c in db.execute('SELECT alias,course FROM study_aliases WHERE term=?',(start,))
            if a not in courses and (not courses or c in courses)}


def profile(db, table):
    term = table.get('firstMonday','')
    saved = db.execute('SELECT major,year,number FROM study_profile WHERE term=?',(term,)).fetchone()
    student = dict(major=saved[0],year=saved[1],number=saved[2]) if saved else table.get('profile')
    if not student or not all(student.get(k) for k in ('major','year','number')):
        return student
    names = [r[0] for r in db.execute('SELECT alias FROM study_major_aliases WHERE term=? AND major=? ORDER BY alias',
                                      (table.get('firstMonday',''),student['major']))]
    return dict(major=student['major'],year=student['year'],number=student['number'],majorAliases=names)


def matches_class(student, major, first, last):
    if not student.get('number'):
        return False
    if major and major not in (student.get('major'),*student.get('majorAliases',[])):
        return False
    for value in (first,last):
        if len(value)>2 and (len(value)!=4 or value[:2]!=str(student.get('year',''))[-2:]):
            return False
    return int(first[-2:]) <= student['number'] <= int(last[-2:])


def report_date(text, sent):
    text = re.sub(r'\s+', '', text)
    if not re.search(r'实验(?:报告|作业|提交|[0-9一二三四五六七八九、&~-]+.{0,8}提交)',text):
        return ''
    if re.search('取消|另行通知|待通知|待定|[？?]',text):
        return ''
    ref = datetime.fromtimestamp(sent,academic.BEIJING).date()
    matches = list(re.finditer(r'(?:(\d{1,2})月)?(\d{1,2})[日号]|明晚|明天|今晚|今天',text))
    if len(matches)!=1:
        return ''
    m = matches[0]
    if not (re.search(r'(?:截止|提交|上交|延迟|延期)(?:时间)?[为是到至:：]?$',text[:m.start()])
            or re.match(r'[^，。；]{0,14}(?:截止|提交|上交|交齐)',text[m.end():])):
        return ''
    try:
        if m[2]:
            month = int(m[1] or ref.month)
            due = date(ref.year + (ref.month==12 and month==1),month,int(m[2]))
        else:
            due = ref + timedelta(days=int(m[0].startswith('明')))
        if not 0 <= (due-ref).days <= 180:
            return ''
        clock = re.match(r'(?:下午|晚上|上午)?(\d{1,2})[:：](\d{2})',text[m.end():])
        suffix = ''
        if clock:
            hour = int(clock[1])
            if hour<12 and ('晚' in m[0]+clock[0] or '下午' in clock[0]):
                hour += 12
            suffix = f' {hour:02d}:{clock[2]}'
        return academic._normalize_deadline(due.isoformat()+suffix)
    except (ValueError,OverflowError):
        return ''


def report_hints(db, service, courses, start):
    if not service or not courses:
        return {}
    sources = {}
    for course,account,group in db.execute("SELECT DISTINCT course,account_alias,group_alias FROM tasks WHERE kind='lab' AND deadline>=?",(start,)):
        if course in courses:
            sources.setdefault((account,group),set()).add(course)
    names = aliases(db)
    found = {}
    try:
        packages = service.bootstrap()['packages']
    except qq_sync.SyncError:
        return {}
    for entry in packages:
        pack = entry['package']
        group = entry.get('record',{}).get('groupName','')
        for course in sources.get((pack['accountAlias'],pack['groupAlias']),()):
            labels = [course]+[a for a,c in names.items() if c==course]
            code = re.match('[A-Za-z]{2,}',course)
            dedicated = course in group or (code and group.startswith(code[0]+'-'))
            for msg in pack['messages']:
                text,sent = msg['text'],int(msg['sentAt'])
                if not dedicated and not any(label in text for label in labels):
                    continue
                day = datetime.fromtimestamp(sent,academic.BEIJING).date().isoformat()
                if day < start or text.startswith(('[文件]','【转发')):
                    continue
                deadline = report_date(text,sent)
                if not deadline and re.search('实验(?:报告|提交|作业|[0-9一二三四五六七八九、&~-]+)',text) and re.search('取消|另行通知|延期|延迟|更改',text):
                    if course not in found or sent>found[course][0]:
                        found[course] = (sent,'',day+' 群通知提到变更，截止待核实')
                if deadline and (course not in found or sent>found[course][0]):
                    period = ' 晚上' if len(deadline)==10 and '晚上' in text else ''
                    if len(deadline)==10 and re.search(r'日[）)]?前提交',text):
                        period = f'（{int(deadline[5:7])}月{int(deadline[8:])}日前提交）'
                    found[course] = (sent,deadline,day+' 群通知，实验提交截止 '+deadline+period)
    return found


def context(db):
    start = term(db)
    if not start:
        return None
    today = datetime.now(academic.BEIJING).date().isoformat()
    end = (date.fromisoformat(start)+timedelta(weeks=26)).isoformat()
    answers = [dict(r) for r in db.execute("SELECT course,answer FROM study_answers WHERE term=? AND (answer!='later' OR day=?)", (start,today))]
    skip = {r['course'] for r in answers}
    labs = {}
    names = aliases(db)
    for course,kind,title,due,created in db.execute("SELECT course,kind,title,deadline,created_at FROM tasks WHERE kind IN ('lab','homework')"):
        course = names.get(course,course)
        day = (due or created)[:10]
        if start <= day < end:
            if kind=='lab' and day <= today:
                labs[course] = max(day,labs.get(course,''))
            elif kind=='homework' and ('实验报告' in title or '实验作业' in title):
                skip.add(course)
    questions = sorted(labs.keys()-skip,key=lambda c:(labs[c],c),reverse=True) if today < end else []
    scope = [dict(r) for r in db.execute('SELECT rowid AS id,course,day,label FROM study_scope WHERE term=?',(start,))]
    table = json.loads(db.execute('SELECT content FROM timetable WHERE id=1').fetchone()[0])
    courses = sorted({c['course'] for c in table['courses']})
    groups = [dict(r) for r in db.execute("SELECT account AS accountAlias,grp AS groupAlias,replace(kind,'指定','') AS kind,course FROM study_groups WHERE term=?",(start,))]
    return dict(term=start,profile=profile(db,table),courses=courses,groups=groups,scope=scope,questions=questions,answers=answers,aliases=[dict(alias=a,course=c) for a,c in names.items()])


def valid_major_alias(course,alias):
    return (re.fullmatch(r'[\u4e00-\u9fffA-Za-z]{2,16}',alias)
            and alias not in (course,'全体','所有','全部','同学','学生','专业','年级','班级','组长','班委','大家'))


def answer(batch, body):
    course, choice, alias = (body.get(k,'') for k in ('course','answer','alias'))
    if not all(isinstance(v,str) and len(v)<=100 and v.strip()==v for v in (course,choice,alias)) or not course:
        return {'error':'invalid_request'}
    with closing(batch.connect()) as db, db:
        state = context(db)
        if not state or body.get('term',state['term'])!=state['term']:
            return {'error':'version_conflict'}
        start = state['term']
        if choice=='profile':
            year,number = body.get('year'),body.get('number')
            if (body.get('term')!=start or not isinstance(year,str) or not isinstance(number,str)
                    or not re.fullmatch(r'20[0-9]{2}',year) or not re.fullmatch(r'[0-9]{1,2}',number) or not int(number)
                    or not re.fullmatch(r'[\u4e00-\u9fffA-Za-z][\u4e00-\u9fffA-Za-z0-9（）()·\- ]{1,49}',course)
                    or re.search(r'\d{7,}',course) or (alias and not valid_major_alias(course,alias))):
                return {'error':'invalid_request'}
            db.execute('REPLACE INTO study_profile VALUES(?,?,?,?)',(start,course,int(year),int(number)))
            if alias:
                db.execute('INSERT OR IGNORE INTO study_major_aliases VALUES(?,?,?)',(start,course,alias))
        elif choice=='group' and course in state['courses']+['班群','年级群','其他群']:
            kind, name = ('指定课程群',course) if course in state['courses'] else ('指定'+course,'')
            changed = db.execute('UPDATE study_groups SET kind=?,course=? WHERE term=? AND account=? AND grp=?',
                                 (kind,name,start,body.get('account'),body.get('group')))
            if not changed.rowcount:
                return {'error':'version_conflict'}
        elif choice=='clear':
            db.execute('DELETE FROM study_scope WHERE rowid=? AND term=? AND course=?',(body['id'],start,course))
        elif choice=='delegate':
            row = db.execute('SELECT account,grp,result FROM analysis WHERE rowid=?',(body['key'],)).fetchone()
            if not row or not row[2]:
                return {'error':'version_conflict'}
            item = json.loads(row[2])
            draft = item['draft']
            if not item.get('quick') or draft['course']!=course or not draft['deadline']:
                return {'error':'invalid_request'}
            db.execute('INSERT OR IGNORE INTO study_scope VALUES(?,?,?,?,?,?)',
                       (start,row[0],row[1],course,draft['deadline'][:10],draft['title']))
            db.execute('UPDATE analysis SET result=NULL WHERE rowid=?',(body['key'],))
        elif choice in ('major-alias','remove-major-alias'):
            student = state['profile']
            if not student or course!=student.get('major') or body.get('term')!=start:
                return {'error':'version_conflict'}
            if choice=='remove-major-alias':
                db.execute('DELETE FROM study_major_aliases WHERE term=? AND major=? AND alias=?',(start,course,alias))
            elif not valid_major_alias(course,alias):
                return {'error':'invalid_request'}
            else:
                db.execute('INSERT OR IGNORE INTO study_major_aliases VALUES(?,?,?)',(start,course,alias))
        elif choice=='alias' and alias and alias!=course:
            if alias in state['courses'] or (state['courses'] and course not in state['courses']):
                return {'error':'invalid_request'}
            names = aliases(db)
            if course in names or alias in names.values() or names.get(alias,course)!=course:
                return {'error':'version_conflict'}
            db.execute('INSERT OR IGNORE INTO study_aliases VALUES(?,?,?)',(start,alias,course))
            if aliases(db).get(alias)!=course:
                return {'error':'version_conflict'}
        elif choice=='remove':
            db.execute('DELETE FROM study_aliases WHERE term=? AND course=? AND alias=?',(start,course,alias))
        elif choice=='forget':
            db.execute('DELETE FROM study_answers WHERE term=? AND course=?',(start,course))
        elif choice in ('needed','team','no','later') and course in state['questions']:
            if choice=='needed':
                if 'deadline' in body:
                    return {'error':'invalid_request'}
                evidence = report_hints(db,getattr(batch.server,'qq_service',None),[course],start).get(course)
                deadline, detail = evidence[1:] if evidence else ('','未找到明确截止时间')
                draft = dict(course=course,title='提交实验报告',kind='homework',deadline=deadline,requirements=detail)
                msg = dict(id='report-'+start+'-'+course, text='本人确认本学期需要单独交实验报告',
                           accountAlias='personal',groupAlias='个人补充',sentAt=int(time.time()))
                if deadline and deadline[:10] < datetime.now(academic.BEIJING).date().isoformat():
                    choice = '历史提交 · '+detail
                else:
                    msg['text'] += '。'+detail
                    academic._handle_save(dict(message=msg,draft=draft),batch.server.academic_db_path)
            db.execute('REPLACE INTO study_answers VALUES(?,?,?,?)',(start,course,choice,datetime.now(academic.BEIJING).date().isoformat()))
        else:
            return {'error':'invalid_request'}
    return {'ok':True}
