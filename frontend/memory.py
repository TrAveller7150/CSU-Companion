"""Keep group associations local and select only relevant facts for each request."""
import json
import re
import study


def table(db):
    if not db.execute("SELECT 1 FROM sqlite_master WHERE name='timetable'").fetchone():
        return {}
    row = db.execute('SELECT content FROM timetable WHERE id=1').fetchone()
    return json.loads(row[0]) if row else {}


def group(db, pair, name, semester):
    term = semester.get('firstMonday','')
    courses = {c['course'] for c in semester.get('courses',[])}
    names = {c:c for c in courses}
    for c in courses:
        code = re.match('[A-Za-z]{2,}',c)
        if code:
            names[code[0]] = c
    names.update(study.aliases(db))
    matches = {c for label,c in names.items() if label and label.lower() in name.lower()}
    course = matches.pop() if len(matches)==1 else ''
    kind = '课程群' if course else '年级群' if '年级' in name else '班群' if '班群' in name else '其他群'
    with db:
        db.execute('INSERT INTO study_groups VALUES(?,?,?,?,?) ON CONFLICT(term,account,grp) DO UPDATE '
                   'SET kind=excluded.kind,course=excluded.course WHERE kind<>excluded.kind OR course<>excluded.course',
                   (term,*pair,kind,course))
    return kind,course


def blocks(messages):
    block, size = [], 0
    for m in messages:
        text = m['text'].strip()
        if re.fullmatch(r'(收到|好的|谢谢|OK|\+1)[。!！]*',text,re.I):
            continue
        if block and (len(block)>=45 or size+len(text)>4800):
            yield block
            block, size = [], 0
        block.append(m)
        size += len(text)
    if block:
        yield block


def relevant(db, pair, semester, kind, course, messages):
    text = '\n'.join(m['text'] for m in messages)
    info = dict(groupType=kind)
    if re.search(r'班|级|全体|所有|专业|年级',text) and semester.get('profile'):
        info['student'] = semester['profile']
    if re.search('节|上机|实验课|今晚|晚上|明晚',text):
        info['periods'] = '1-2/3-4/5-6/7-8/9-10节分别于8/10/14/16/19点开始，每大节100分钟'
    courses = {c['course'] for c in semester.get('courses',[]) if c['course'] in text}
    if course:
        courses.add(course)
    names = {a:c for a,c in study.aliases(db).items() if a in text or c==course}
    if names:
        info['aliases'] = dict(list(names.items())[:6])
        courses.update(info['aliases'].values())
    if courses:
        info['courses'] = sorted(courses)[:8]
    term = semester.get('firstMonday','')
    if not term:
        return info
    # Only model-safe summaries, never raw history, grades, freeform replies or group identifiers.
    history = []
    for row in db.execute('SELECT course,title,kind,deadline,group_alias FROM tasks WHERE account_alias=? '
                          'AND (deadline>=? OR (deadline="" AND created_at>=?)) ORDER BY id DESC LIMIT 120',
                          (pair[0],term,term)):
        c,title,k,due,g = row
        if (c in courses or (g==pair[1] and (title in text or c in text))) and not re.search(r'\d{7,}|@|https?://',title+c):
            history.append([c[:32],title[:40],k,due])
            if len(history)==4:
                break
    if history:
        info['related'] = history
    answers = {c:a for c,a in db.execute('SELECT course,answer FROM study_answers WHERE term=?',(term,))
               if c in courses and a in ('team','no','needed')}
    if answers and '实验' in text:
        info['reportAnswers'] = dict(list(answers.items())[:4])
    return info


def everyone(profile, condition):
    """Only resolve an exact audience, never a role or personal qualification."""
    if not profile or not condition:
        return False
    major = profile['major']
    names = {major,'软工'} if major=='软件工程' else {major}
    year = str(profile['year'])
    labels = {name+suffix for name in names for suffix in ('',f"{year[-2:]}{profile['number']:02d}班")}
    for name in names:
        for y in (year,year[-2:]):
            labels.update([name+y+'级',y+'级'+name])
    text = re.sub(r'[\s，。]', '', condition)
    return any(re.fullmatch(re.escape(label)+r'(?:专业)?(?:全体|所有|全部)(?:同学|学生)?(?:参加|参与)?',text)
               for label in labels)
