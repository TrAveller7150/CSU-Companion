"""Keep group associations local and select only relevant facts for each request."""
import re
from datetime import date
from academic_rules import lab_time
import academic
import study


def table(db):
    data = study.current_table(db)
    student = study.profile(db,data)
    if student:
        data['profile'] = student
    return data


def group(db, pair, name, semester, messages=()):
    term = semester.get('firstMonday','')
    saved = db.execute("SELECT kind,course FROM study_groups WHERE term=? AND account=? AND grp=? AND kind LIKE '指定%'",
                       (term,*pair)).fetchone()
    if saved:
        return saved[0][2:],saved[1]
    courses = {c['course'] for c in semester.get('courses',[])}
    names = {c:c for c in courses}
    for c in courses:
        code = re.match('[A-Za-z]{2,}',c)
        if code and sum(n.startswith(code[0]) for n in courses)==1:
            names[code[0]] = c
    names.update(study.aliases(db))
    def compact(value):
        return re.sub(r'[\s·《》()（）_-]', '', value).casefold()
    title = compact(name)
    matches = {c for label,c in names.items() if compact(label) and compact(label) in title}
    course = next(iter(matches)) if len(matches)==1 else ''
    if not matches and term and re.search('课程群|教学群|课群',title) and not re.search('班群|年级群',title):
        course = lab_time.course_by_sessions(messages,date.fromisoformat(term),semester.get('courses',[]))
    kind = '课程群' if course else '年级群' if '年级' in name else '班群' if '班群' in name else '其他群'
    with db:
        db.execute('INSERT INTO study_groups VALUES(?,?,?,?,?) ON CONFLICT(term,account,grp) DO UPDATE '
                   'SET kind=excluded.kind,course=excluded.course WHERE kind<>excluded.kind OR course<>excluded.course',
                   (term,*pair,kind,course))
    return kind,course


def file_only(text):
    return all(line.lstrip().startswith('[文件]') for line in text.splitlines() if line.strip())


def neighbors(messages):
    days = {}
    for m in messages:
        day = academic._beijing_reference(m['sentAt'])[:10]
        days.setdefault((m['accountAlias'],m['groupAlias'],day),[]).append(m)
    result = {}
    for rows in days.values():
        rows.sort(key=lambda m:float(m['sentAt']))
        for i,m in enumerate(rows):
            nearby = []
            for other in rows[max(0,i-3):i+3]:
                if other is m or abs(float(other['sentAt'])-float(m['sentAt']))>3600:
                    continue
                text = other['text']
                if file_only(text):
                    text = '实验资料附件' if re.search('实验|上机',text) else '附件'
                text = re.sub(r'https?://\S+|[\w.+-]+@[\w.-]+|\d{7,}', '[隐去]',text)
                nearby.append((other['id'],academic._beijing_reference(other['sentAt'])[11:],text[:140]))
            result[m['accountAlias'],m['groupAlias'],m['id']] = nearby
    return result


def add_nearby(context, nearby, block):
    included = {m['id'] for m in block}
    extra = []
    for m in (block[0],block[-1]):
        for mid,when,text in nearby[m['accountAlias'],m['groupAlias'],m['id']]:
            if mid not in included:
                extra.append([when,text])
                included.add(mid)
    if extra:
        context['nearby'] = extra


def skip_message(text):
    return file_only(text) or re.fullmatch(r'(收到|好的|谢谢|OK|\+1)[。!！]*',text,re.I)


def agent_window(rows, block):
    """Keep the same stable order as blocks, including messages sent in the same second."""
    first,last=block[0],block[-1]
    start,end=float(first['sentAt']),float(last['sentAt'])
    day=academic._beijing_reference(first['sentAt'])[:10]
    scoped=sorted((m for m in rows if m['accountAlias']==first['accountAlias']
                   and m['groupAlias']==first['groupAlias']
                   and start-3600<=float(m['sentAt'])<=end+3600
                   and academic._beijing_reference(m['sentAt'])[:10]==day
                   and not skip_message(m['text'].strip())),key=lambda m:float(m['sentAt']))
    positions={m['id']:i for i,m in enumerate(scoped)}
    if first['id'] not in positions or last['id'] not in positions:
        return {}
    left,right=positions[first['id']],positions[last['id']]+1
    result={}
    for side,items in [('before',scoped[max(0,left-3):left]),('after',scoped[right:right+2])]:
        for m in items:
            text=re.sub(r'https?://\S+|[\w.+-]+@[\w.-]+|\d{7,}', '[隐去]',m['text'])
            result.setdefault(side,[]).append([academic._beijing_reference(m['sentAt'])[11:],text[:140]])
    return result


def blocks(messages):
    block, size = [], 0
    for m in messages:
        text = m['text'].strip()
        if skip_message(text):
            continue
        current = academic._beijing_reference(m['sentAt'])[:10]
        if block and (len(block)>=45 or size+len(text)>4800 or current!=day):
            yield block
            block, size = [], 0
        day = current
        block.append(m)
        size += len(text)
    if block:
        yield block


def relevant(db, pair, semester, kind, course, messages):
    text = '\n'.join(m['text'] for m in messages)
    info = dict(groupType=kind)
    if semester.get('profile'):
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
    info['semesterCourses'] = sorted({c['course'] for c in semester.get('courses',[])})
    if courses:
        info['courses'] = sorted(courses)[:8]
    term = semester.get('firstMonday','')
    if not term:
        return info
    # Only model-safe summaries, never raw history, grades, freeform replies or group identifiers.
    history = []
    changes = set()
    if re.search('改到|原定|改为|变更|不变|调整|延期|取消',text):
        changes = {k for k,pattern in [('lab','实验|上机'),('exam','考试|补考'),('homework','提交|作业|报告')] if re.search(pattern,text)}
    for row in db.execute('SELECT course,title,kind,deadline,group_alias FROM tasks WHERE account_alias=? '
                          'AND (deadline>=? OR (deadline="" AND created_at>=?)) ORDER BY id DESC LIMIT 120',
                          (pair[0],term,term)):
        c,title,k,due,g = row
        if (c in courses or (g==pair[1] and (title in text or c in text or k in changes))) and not re.search(r'\d{7,}|@|https?://',title+c):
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


def audience(profile):
    if not all(profile.get(k) for k in ('major','year','number')):
        return '(?!)'
    major = '(?:'+'|'.join(re.escape(n) for n in [profile['major'],*profile.get('majorAliases',[])])+')'
    year = str(profile['year'])
    grade = f'(?:{year}|{year[-2:]})级'
    number = f"{year[-2:]}{profile['number']:02d}班"
    label = rf'(?:{grade}{major}|{major}(?:{grade}|{number})?)(?:专业)?'
    return rf'(?:{label}(?:全体|所有|全部)(?:同学|学生)?|(?:所有|全体){label}(?:同学|学生)|{label}(?:同学|学生)全部)(?:参加|参与)?'


def everyone(profile, condition):
    return bool(profile and isinstance(condition,str) and re.fullmatch(audience(profile),re.sub(r'[\s，。]', '', condition)))


def separate_submissions(text, events, index, profile):
    """Recover a named deliverable with its own non-calendar submission window."""
    if not profile or not re.search('提交|上交',text):
        return
    scope = re.search(r'(?<![级\d])'+audience(profile),text)
    if not scope:
        return
    tasks = [e for e in events if index in e['ids'] and e.get('kind')=='homework']
    courses = {e.get('course') for e in tasks if e.get('course')}
    if len(courses)!=1:
        return
    for match in re.finditer(r'(?:^|[，。；\n])([\u4e00-\u9fff]{2,14}(?:报告|计划书|方案|论文|清单|表格))于((?:下学期|开学|假期|寒假|暑假).{0,4}?(?:提交|上交))',text):
        name,when = match.groups()
        if re.search('组长|委员|负责人|无需|不必|取消|延期|如果|仅限|自愿',name+when):
            continue
        for e in tasks:
            title = str(e.get('title',''))
            if e.get('deadline') and re.search(r'[与及和、]'+re.escape(name),title):
                e['title'] = re.sub(r'[与及和、]'+re.escape(name),'',title)
        matching = [e for e in tasks if name in str(e.get('title',''))]
        if matching:
            for e in matching:
                if len(e['ids'])==1 and text.count(name)==1:
                    e['deadline'] = ''
                if when not in str(e.get('requirements','')):
                    e['requirements'] = str(e.get('requirements') or '')+' '+when
        else:
            events.append(dict(ids=[index],kind='homework',title=name+'提交',course=next(iter(courses)),
                               deadline='',requirements=name+'于'+when,high=True,facts=dict(condition=scope[0])))
