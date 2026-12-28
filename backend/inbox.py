"""Extract actions from a chronological group window, retaining local evidence indices."""
import json
import re
import hashlib
from pathlib import Path
from contextlib import closing

import study
import memory
from academic_rules import lab_time, replacement
from academic_rules import schedule
import reminders
from datetime import datetime, timedelta

import academic

PROMPT = (Path(__file__).resolve().parents[1] / "shared" / "academic-prompt.txt").read_text(encoding="utf8")


def _condition_question(condition):
    condition = (condition or '').strip()
    if not condition:
        return ''
    head, tail = '本次要求', '，你符合吗？'
    room = 100 - len(head) - len(tail)
    if len(condition) > room:
        condition = condition[:room - 1] + '…'
    return f'{head}{condition}{tail}'


def _pending_question_key(data):
    draft = data.get('draft') if isinstance(data.get('draft'), dict) else {}
    facts = data.get('facts') if isinstance(data.get('facts'), dict) else {}
    condition = data.get('condition')
    if not isinstance(condition, str):
        condition = facts.get('condition') if isinstance(facts.get('condition'), str) else ''
    return (draft.get('course', ''), draft.get('title', ''),
            draft.get('deadline', ''), condition.strip())


def _seen_pending_questions(db, account, group):
    seen = set()
    for raw, in db.execute('SELECT result FROM analysis WHERE account=? AND grp=? AND result IS NOT NULL',
                           (account, group)):
        try:
            data = json.loads(raw)
        except (TypeError, ValueError):
            continue
        if isinstance(data, dict) and data.get('question'):
            seen.add(_pending_question_key(data))
    return seen


def extract(messages, config, course, first_monday, context=None, *, retry=True, stopped=None, session=None):
    endpoint, model, key = academic._model_target(config)
    rows = []
    for i, m in enumerate(messages):
        text = re.sub(r'https?://\S+|[\w.+-]+@[\w.-]+|\d{7,}', '[隐去]', m['text'])
        if text.startswith('[文件]') and '\n' not in text:
            text = '[文件]'
        rows.append([i, academic._beijing_reference(m['sentAt']), text])
    visible = {k:v for k,v in context.items() if k!='semesterCourses' and v} if session and context else context
    content = dict(context=visible or {},course=course, firstMonday=first_monday, messages=rows,
                   today=datetime.now(academic.BEIJING).date().isoformat())
    payload = dict(model=model, temperature=0, stream=False, response_format={'type':'json_object'},
                   messages=[dict(role='system',content=PROMPT),
                             dict(role='user',content=json.dumps(content,ensure_ascii=False,separators=(',',':')))])
    if 'api.deepseek.com/' in endpoint:
        payload['thinking'] = {'type':'disabled'}
    if session and retry:
        import agent_context
        raw = agent_context.extract(endpoint,payload,key,session,stopped,window='window' in content['context'])
    else:
        raw = academic._parse_model_content(academic._post_json(endpoint, payload, key))
    events = raw.get('events')
    if not isinstance(events, list):
        raise academic._ApiError('model_invalid')
    for event in events:
        ids = event.get('ids') if isinstance(event, dict) else None
        if not isinstance(ids, list) or not ids or not all(type(i) is int and 0 <= i < len(rows) for i in ids):
            raise academic._ApiError('model_invalid')
    if context:
        for i,m in enumerate(messages):
            memory.separate_submissions(m['text'],events,i,context.get('student'))
    for event in events:
        event.pop('verifiedSlot',None)
        event.pop('unverifiedCourse',None)
        evidence = '\n'.join(messages[i]['text'] for i in event['ids'])
        due = event.get('deadline')
        name = event.get('course')
        if (event.get('kind')=='lab' and isinstance(due,str) and len(due)==16
                and due[11:] not in evidence.replace('：',':')):
            if session and session.conflicting_time(name,due):
                event.update(deadline=due[:10],high=False)
            elif any(rows[i][1][:16]==due for i in event['ids']):
                event['deadline'] = due[:10]
        if (context and context.get('groupType') in ('班群','年级群','其他群')
                and name and name in context.get('semesterCourses',[]) and name not in evidence
                and not any(a in evidence and c==name for a,c in context.get('aliases',{}).items())):
            event['unverifiedCourse'] = True
    # A short evening reminder can be omitted by the model as historical chatter.
    covered = {i for e in events for i in e['ids']}
    for i,m in enumerate(messages):
        if i in covered or not context:
            continue
        text = m['text']
        sent = academic._parse_timestamp(m['sentAt'])
        if not sent or not lab_time.evening(text,datetime.fromtimestamp(sent,academic.BEIJING)):
            continue
        names = {c for c in context.get('semesterCourses',context.get('courses',[])) if c in text}
        names.update(c for a,c in context.get('aliases',{}).items() if a in text)
        if not names and course:
            names.add(course)
        if len(names)==1 and not re.search('仅限|组长|班级|\\d班|有意|部分|如果|报名',text):
            name = names.pop()
            events.append(dict(ids=[i],course=name,kind='lab',title=name+'实验课',high=False))
    if retry:
        covered = {i for e in events for i in e['ids']}
        missing = [i for i,m in enumerate(messages) if i not in covered
                   and re.search('组长|负责人|委员|班委',m['text']) and re.search('提交|上交',m['text'])
                   and (len(messages)>1 or (session and re.search('全体|全部|所有',m['text'])))
                   and re.search(r'\d+月\d+日',m['text']) and not re.search('无需|不必|不用|取消|[?？]',m['text'])]
        if missing and (not stopped or not stopped()):
            try:
                extra = extract([messages[i] for i in missing],config,course,first_monday,context,retry=False,session=session)
            except academic._ApiError:
                return events
            for event in extra:
                if event.get('kind')=='homework':
                    event['ids'] = [missing[i] for i in event['ids']]
                    condition = event['facts'].get('condition') if isinstance(event.get('facts'),dict) else ''
                    if not memory.everyone((context or {}).get('student'),condition):
                        event['question'] = event.get('question') or '这项提交由你负责吗？'
                    events.append(event)
    return events

def scheduled_labs(batch, message, table, course):
    text = message['text']
    if not re.search('实验课|上机课',text) or re.search(r'\[文件\]|仅限|组长|部分|如果|有意|自愿|限于|报名|分组|班|除外|不参加|可不',text):
        return False
    names = {c['course'] for c in table.get('courses',[]) if c['course'] in text}
    sent = academic._parse_timestamp(message['sentAt'])
    if len(names)==1 and sent and lab_time.evening(text,datetime.fromtimestamp(sent,academic.BEIJING)):
        name = names.pop()
        apply(batch,[message],[dict(ids=[0],kind='lab',course=name,title=name+'实验课')])
        return True
    if (replacement.RANGE.search(text) or re.search('两天|一次性|合并|集中',text)) and any(
            c.get('weeks') for c in table.get('courses',[]) if c['course'] in names or c['course']==course):
        return False
    slots = lab_time.weekly(text,table.get('firstMonday',''))
    if not names and course:
        names.add(course)
    if not slots or len(names)!=1:
        return False
    name = names.pop()
    location = re.search(r'地点[：:]?([^，。；\n]{1,50})',text)
    events = [dict(ids=[0],kind='lab',course=name,title='实验课 · '+s['date'],
                   deadline=s['date'],slot=s,high=True,location=location[1] if location else '',
                   requirements=f"第{s['start']}–{s['end']}节") for s in slots]
    apply(batch,[message],events,audited=True)
    return True


def check_homework(draft,text,facts):
    """Return ignore, review, or normal after checking the cited text."""
    body = re.sub(r'【转发[^】\n]*】', '', text).replace('：',':')
    compact = re.sub(r'\s+', '',body)
    negative = r'(?:无需|不需要|不用|不必)(?:再|单独)?(?:提交|上交|填写|填报)'
    if re.search(negative,compact):
        rest = re.sub(negative,'',compact)
        if not re.search('提交|上交|填写|填报|改为|改交|需要|完成|补交|取消|改成|上传|[?？]',rest):
            return 'ignore'
        return 'review'
    due = draft['deadline']
    if due:
        day = datetime.fromisoformat(due)
        before = re.search(rf'(?<!\d)0?{day.month}月0?{day.day}日[）)]?前提交',compact)
        if before and before[0] not in draft['requirements']:
            draft['requirements'] = (draft['requirements']+'\n'+before[0]).strip()
        if len(due)==16:
            clocks = re.findall(r'(?<!\d)(\d{1,2}):(\d{2})(?!\d)',body)
            if not clocks and not re.search(r'[\d一二三四五六七八九十两]+[点时]|中午|午夜|凌晨',compact):
                draft['deadline'] = due[:10]
            elif clocks and not any(int(h)==day.hour and int(m)==day.minute for h,m in clocks):
                return 'review'
    if facts.get('confidence')=='low' or facts.get('risk')=='optional':
        return 'review'
    return 'normal'


def apply(batch, messages, events, *, audited=False):
    """Allow an explicit deadline to complete an untouched automatic task."""
    path = batch.server.academic_db_path
    now = datetime.now(academic.BEIJING).replace(tzinfo=None)
    pending = []
    seen_by_group = {}
    with closing(batch.connect()) as db:
        aliases = study.aliases(db)
        scope = db.execute('SELECT account,grp,course,day,label FROM study_scope WHERE term=?',(study.term(db),)).fetchall()
        known = {(r[0], r[1]): r[2] for r in db.execute('SELECT course,title,deadline FROM tasks')}
        for event in events:
            ids = list(dict.fromkeys(event['ids']))
            rows = [messages[i] for i in ids]
            if all(memory.file_only(r['text']) for r in rows):
                continue
            try:
                draft = academic._normalize_draft(event)
            except academic._ApiError as exc:
                if exc.code != 'invalid_deadline':
                    raise
                draft = academic._normalize_draft(dict(event, deadline=''))
            if not draft['title'] or draft['kind'] == 'other':
                continue
            draft['course'] = aliases.get(draft['course'],draft['course'])
            if draft['kind']=='lab':
                replaced = {r.get('mergedLabDates',{}).get(draft['deadline'][:10]) for r in rows} - {None}
                if replaced and (not draft['course'] or draft['course'] in replaced):
                    continue
            identity = (draft['course'], draft['title'])
            message = dict(max(rows, key=lambda m: int(m['sentAt'])))
            text = '\n'.join(r['text'] for r in rows)
            digest = json.dumps([sorted(m['id'] for m in rows), identity], ensure_ascii=False)
            mid = 'event-' + hashlib.sha256(digest.encode()).hexdigest()
            message.update(id=mid, text=text)
            key = (message['accountAlias'], message['groupAlias'], mid)
            if db.execute('SELECT 1 FROM analysis WHERE account=? AND grp=? AND mid=?', key).fetchone():
                continue
            raw_facts = event.get('facts') if isinstance(event.get('facts'), dict) else {}
            raw_condition = raw_facts.get('condition')
            condition = raw_condition.strip()[:300] if isinstance(raw_condition, str) else ''
            facts = academic._clean_facts(raw_facts)
            decision = check_homework(draft,text,facts) if draft['kind']=='homework' and not audited else 'normal'
            if decision=='ignore':
                if identity not in known:
                    continue
                decision = 'review'
            risk = facts.get('risk')
            conditional = bool(condition)
            restricted_or_risk = conditional or risk in ('critical', 'serious')
            slot = event.get('slot') if audited else event.get('verifiedSlot')
            if draft['kind'] in ('exam', 'lab') and not slot and not audited and draft['deadline']:
                slot = schedule.suggest(text, draft['deadline'], path)
                if slot and draft['deadline'] and slot['date'] != draft['deadline'][:10]:
                    slot = None
            due = reminders.effective_deadline(dict(draft, slot=slot))
            historical_lab = draft['kind'] == 'lab' and due and due <= now
            same_existing = bool(draft['deadline']) and identity in known and known[identity] == draft['deadline']
            if due and due <= now and not historical_lab and (draft['kind'] != 'change' or identity not in known):
                continue
            question = str(event.get('question') or '')[:100]
            if event.get('unverifiedCourse'):
                decision = 'review'
                question = question or f"原文没有明确课程，这项安排属于《{draft['course']}》吗？"
            if not question:
                if conditional:
                    question = _condition_question(condition)
                elif same_existing and restricted_or_risk:
                    question = '新通知可能影响通过条件，请核对已有任务。'
                elif draft['kind']=='homework' and not draft['deadline'] and not audited:
                    question = '这项任务还需要你处理吗？'
            change = draft['kind'] == 'change'
            if same_existing and not change and not restricted_or_risk:
                continue
            date = draft['deadline'][:10]
            delegated = False
            for account,group,course,day,label in scope:
                if (account,group,course) != (*key[:2],draft['course']):
                    continue
                if day and date == day and label == draft['title'] and draft['kind']=='homework' and not re.search('更改|延期|调整|取消',text):
                    delegated = True
                    break
                if not day and draft['kind']=='lab':
                    classes = re.findall(r'(?<!\d)(\d{1,2})[-–—至~](\d{1,2})班',text)
                    if classes and any(f'{a}–{b}班'!=label for a,b in classes):
                        question = f'你属于{label}，这次实验也适用于你吗？'
            if delegated:
                continue
            explicit = False
            if date:
                month, day = map(int, date.split('-')[1:])
                explicit = bool(re.search(rf'(?<!\d)0?{month}[月./-]0?{day}(?!\d|班|节|组|人|分|页|次|周)', text))
                if not explicit:
                    relative = [(datetime.fromtimestamp(int(row['sentAt']),academic.BEIJING).date()
                                 + timedelta(days={'今天':0,'明天':1,'后天':2}[word])).isoformat()
                                for row in rows for word in re.findall('今天|明天|后天',row['text'])]
                    explicit = relative == [date] and not re.search(r'\d+[月./-]\d+', text)
            safe = decision=='normal' and (audited or (event.get('high') is True and explicit and due and (due > now or historical_lab)
                    and not re.search('延期|取消|更改|改为|调整|仅限|自愿|部分同学|有意|组长|如果|待定', text)
                    and (draft['kind'] == 'homework' or slot or (draft['kind']=='exam' and len(draft['deadline'])==16 and draft['deadline'][11:] in text))))
            if historical_lab and not safe and not (not slot and len(rows)==1 and
                    lab_time.evening(text,datetime.fromtimestamp(int(message['sentAt']),academic.BEIJING))):
                continue
            data = dict(message=message, draft=draft, slot=slot, facts=facts, high=event.get('high') is True)
            if decision=='review':
                data['needsReview'] = True
            added = False
            if (safe and not question and not conditional and draft['kind']=='homework' and known.get(identity)==''
                    and re.search('提交|上交|截止',text) and not re.search('开学|下学期|另行|以后|延期|原定|补交',text)
                    and len(re.findall(r'\d+[月./-]\d+|今天|明天|后天',text))==1):
                matches = academic._find_matches(path,key[1],key[0],draft)
                if len(matches)==1 and db.execute('SELECT 1 FROM auto_added a LEFT JOIN placements p ON p.task_id=a.task_id '
                        'WHERE a.task_id=? AND COALESCE(p.done,0)=0',(matches[0]['id'],)).fetchone() and matches[0]['version']==1:
                    try:
                        academic._handle_save(dict(data,taskId=matches[0]['id'],version=1,fields=['deadline']),path)
                        known[identity] = draft['deadline']
                        added = True
                    except academic._ApiError:
                        pass
            if safe and not question and not change and identity not in known and draft['course'] and not conditional:
                try:
                    academic._handle_save(data, path, automatic=True)
                    known[identity] = draft['deadline']
                    added = True
                except academic._ApiError as exc:
                    if exc.code != 'duplicate_task':
                        raise
            if not added:
                group_key = key[:2]
                group_questions = seen_by_group.get(group_key)
                if group_questions is None:
                    group_questions = _seen_pending_questions(db, *group_key)
                    seen_by_group[group_key] = group_questions
                question_key = (draft['course'], draft['title'], draft['deadline'], condition)
                if question and question_key in group_questions:
                    continue
                data.update(matches=academic._find_matches(path, key[1], key[0], draft),
                            question=question, quick=bool(question and not change and draft['course']
                            and identity not in known and draft['kind']=='homework'),
                            condition=condition)
                if question:
                    group_questions.add(question_key)
            pending.append((*key, None if added else json.dumps(data)))
        with db:
            db.executemany('INSERT OR IGNORE INTO analysis VALUES(?,?,?,?)', pending)
            db.executemany('INSERT OR IGNORE INTO analysis VALUES(?,?,?,NULL)',
                           [(m['accountAlias'],m['groupAlias'],m['id']) for m in messages])
