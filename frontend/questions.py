"""Keep historical context accessible without making it a required decision."""
import json
import re
from contextlib import closing
from datetime import datetime, timedelta

import academic
import reminders
import schedule
import study


UNSAVED = '''NOT EXISTS (SELECT 1 FROM history h WHERE h.account_alias=a.account
    AND h.group_alias=a.grp AND h.message_id=a.mid)'''


def organize(batch):
    """Fold superseded notices and promote explicit OCR report deadlines."""
    with closing(batch.connect()) as db:
        rows = [(key,raw,json.loads(raw)) for key,raw in db.execute(
            f'SELECT rowid,result FROM analysis a WHERE result IS NOT NULL AND {UNSAVED}')]
        # Keep the earlier notice available even after the user answers the detailed one.
        details = {}
        for _,_,item in rows:
            d, m = item['draft'], item['message']
            if d['kind']=='exam' and len(d.get('deadline',''))==16 and d.get('course'):
                identity = (m['accountAlias'], d['course'], d['title'], d['deadline'][:10])
                details[identity] = max(details.get(identity,0), academic._parse_timestamp(m['sentAt']) or 0)
        for key,raw,item in rows:
            d, message = item['draft'], item['message']
            if d['kind']=='change' and d.get('title','').endswith('延期') and not item.get('superseded'):
                identity = (message['accountAlias'], d.get('course'), d['title'][:-2], d.get('deadline'))
                sent = academic._parse_timestamp(message['sentAt'])
                if sent and details.get(identity,0)>sent:
                    with db:
                        db.execute('UPDATE analysis SET result=? WHERE rowid=? AND result=?',
                                   (json.dumps(dict(item,superseded=True)),key,raw))
            if not message['id'].startswith('ocr-'):
                continue
            if d['kind'] != 'homework' or not d['course'] or not d['deadline']:
                continue
            due = reminders.effective_deadline(d)
            if not due or due <= datetime.now(academic.BEIJING).replace(tzinfo=None):
                continue
            text = message['text']
            if re.search('延期|更改|调整|取消|仅限|如果|部分|组长|补交|无需|不用|自愿|另行',text):
                continue
            if study.report_date(text,int(message['sentAt'])) != d['deadline']:
                continue
            if db.execute('SELECT 1 FROM tasks WHERE course=? AND title=?',(d['course'],d['title'])).fetchone():
                continue
            try:
                academic._handle_save(item, batch.server.academic_db_path, automatic=True)
            except academic._ApiError:
                continue
            with db:
                db.execute('UPDATE analysis SET result=NULL WHERE rowid=? AND result=?',(key,raw))


def expired_notice(text, sent, today):
    if not sent:
        return False
    day = datetime.fromtimestamp(sent, academic.BEIJING).date()
    text = text.replace(day.isoformat(), '')
    if re.search(r'第[一二三四五六七八九十\d]+周|\d+[月./]\d+|\d{4}-\d+-\d+|\d+-\d+日|下学期|以后|今后|下月|延期|截止|提交|另行|下下周', text):
        return False
    if re.search('本周|这周|下周', text):
        end = day + timedelta(days=6-day.weekday() + (7 if '下周' in text else 0))
        return end < today and not re.search('明天|后天', text)
    if '一会' in text and day + timedelta(days=7) < today and not re.search('下周|每周|下星期|下礼拜|明年',text):
        return True
    if re.search('周|星期|礼拜',text):
        return False
    offsets = [i for i,word in enumerate(('今天','明天','后天')) if word in text]
    return bool(offsets and day + timedelta(days=max(offsets)) < today)


def deadline_change(item):
    matches = item.get('matches',[])
    date = item['draft']['deadline']
    return (len(matches)==1 and matches[0]['kind']=='homework' and date and date!=matches[0]['deadline']
            and not item.get('question') and not item.get('condition') and not re.search('取消|作废',item['message']['text']))


def classify(rows):
    now = datetime.now(academic.BEIJING).replace(tzinfo=None)
    pending, reference = [], []
    for item in rows:
        item['draft'] = academic._normalize_draft(item['draft'])
    for item in rows:
        draft, msg = item['draft'], item['message']
        title, kind = draft['title'], draft['kind']
        due = reminders.effective_deadline(dict(draft, slot=item.get('slot')))
        sent = academic._parse_timestamp(msg['sentAt'])
        item['delegate'] = bool(item.get('quick') and kind=='homework' and draft['deadline'] and not item.get('matches'))
        item['quick'] = bool(draft['course'] and title and not item.get('matches') and kind in ('lab','exam','homework'))
        if kind=='change' and not item.get('matches') and not item.get('question'):
            item['question'] = f'需要单独提醒「{title}」吗？可以回答“明天提醒我”，要改动原课表请点手动修正。'
        elif deadline_change(item):
            item['question'] = f'要将「{title}」的截止时间改为 {draft["deadline"]} 吗？'
            item['updateDeadline'] = True
        elif not item.get('question') or msg['id'].startswith('ocr-'):
            if item.get('matches'):
                item['question'] = '已有同名待办，需要按这条通知更新吗？'
            elif not draft['course']:
                item['question'] = f'「{title}」是哪门课的通知？'
            elif kind == 'lab' and not item.get('slot'):
                item['question'] = f'「{draft["course"]}」这次实验是哪天、第几节？'
            else:
                item['question'] = f'要把「{title}」加入待办吗？'
        background = (not item.get('matches') and (item.get('superseded') or
            (due and due < now) or
            (not due and (re.search('待通知|等待通知|题型复习',title) or
                          ('知晓' in title and '已完成' in msg['text'] and not re.search('提交|截止|填写|请于|必须',msg['text'])) or
                          (kind in ('change','lab') and expired_notice(msg['text'],sent,now.date()))))))
        (reference if background else pending).append(item)
    pending.sort(key=lambda item: item['draft']['deadline'] or '9999')
    return pending, reference


def reply_date(text):
    today = datetime.now(academic.BEIJING).date()
    dates = list(re.finditer(r'(?:(\d{4})[年./-])?(\d{1,2})[月./](\d{1,2})[号日]?|\d{4}-\d{2}-\d{2}|今天|明天|后天',text))
    if len(dates)>1:
        raise academic._ApiError('answer_unclear')
    if not dates:
        return ''
    match = dates[0]
    if match[2]:
        month = int(match[2])
        year = int(match[1]) if match[1] else today.year + (today.month == 12 and month == 1)
        day = today.replace(year=year, month=month, day=int(match[3]))
    elif '-' in match[0]:
        day = datetime.strptime(match[0], '%Y-%m-%d').date()
    else:
        day = today + timedelta(days=['今天','明天','后天'].index(match[0]))
    clock = re.search(r'(上午|下午|晚上)?(\d{1,2})(?:[:：](\d{2})|点(半)?)',text[match.end():])
    if not clock:
        return day.isoformat()
    hour = int(clock[2])
    if clock[1] in ('下午','晚上') and hour < 12:
        hour += 12
    return academic._normalize_deadline(f'{day} {hour:02d}:{clock[3] or ("30" if clock[4] else "00")}')


def answer(batch, body):
    key, action, text = (body.get(k) for k in ('key','action','answer'))
    if type(key) is not int or action not in ('accept','ignore','reply') or not isinstance(text,str) or len(text)>300:
        return {'error':'invalid_request'}
    with closing(batch.connect()) as db, db:
        row = db.execute(f'SELECT result FROM analysis a WHERE rowid=? AND result IS NOT NULL AND {UNSAVED}',(key,)).fetchone()
        if not row:
            return {'error':'version_conflict'}
        item = json.loads(row[0])
        draft = item['draft']
        text = text.strip().rstrip('。！!')
        if action=='ignore' or re.fullmatch(r'(我)?(不符合|不需要|不用|不归我管|无关|不参加|与我无关|已(经)?(交|提交|完成|做完)(了)?|不是我负责的?)',text):
            db.execute('UPDATE analysis SET result=NULL WHERE rowid=?',(key,))
            return {'ignored':True}
        if action=='reply' and re.fullmatch('组员负责|队友负责|组员交|这次由组员负责|交给组员了',text) and item.get('quick') and draft['deadline']:
            return study.answer(batch,dict(answer='delegate',key=key,course=draft['course']))
        matches = item.get('matches',[])
        if not matches and draft['kind']=='change' and action=='reply' and ('提醒' in text or text in ('我符合','符合','是的','需要') and draft['deadline']):
            draft['kind'] = 'other'
            draft['course'] = draft['course'] or '班级事务'
        if matches or draft['kind']=='change':
            if deadline_change(item) and text in ('确认更新截止时间','更新截止时间','确认','是','是的'):
                return academic._handle_save(dict(message=item['message'],draft=draft,taskId=matches[0]['id'],
                    version=matches[0]['version'],fields=['deadline']),batch.server.academic_db_path)
            return {'error':'review_conflict'}
        if action=='reply':
            if re.search('不确定|不知道|不记得|不是|未定|不符合|不参加|不用|不需要|无需|取消|可能|或者|还是|[?？]',text):
                return {'error':'answer_unclear'}
            try:
                date = reply_date(text)
                if draft['kind']=='other' and not date and not draft['deadline']:
                    return {'error':'answer_unclear'}
            except ValueError:
                return {'error':'invalid_deadline'}
            if not draft['course']:
                from timetable import _timetable
                courses = {c['course'] for c in _timetable(batch.server.academic_db_path)['courses'] if c['course'] in text}
                if len(courses)!=1:
                    return {'error':'missing_course_or_title'}
                draft['course'] = courses.pop()
            elif not date and not re.fullmatch(r'(我)?(是的?|是我(负责的?)?|符合|要|需要|参加|负责|确认|好|加入待办|需要参加|需要处理|体测不及格|不及格([，,]?准备下学期补考)?)',text):
                return {'error':'answer_unclear'}
            if date:
                draft['deadline'] = date
                if draft['kind'] in ('lab','exam'):
                    item['slot'] = schedule.suggest(text,date,batch.server.academic_db_path)
            draft['requirements'] = (draft.get('requirements','')+'\n本人补充：'+text).strip()
        return academic._handle_save(item,batch.server.academic_db_path)
