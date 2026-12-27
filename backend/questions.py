"""Keep historical context accessible without making it a required decision."""
import json
import re
import sqlite3
from contextlib import closing
from datetime import datetime, timedelta

import academic
from academic_rules import lab_time
import memory
import timetable
import reminders
from academic_rules import schedule
import study


UNSAVED = '''NOT EXISTS (SELECT 1 FROM history h WHERE h.account_alias=a.account
    AND h.group_alias=a.grp AND h.message_id=a.mid)'''


def stale_form(draft, message):
    sent = academic._parse_timestamp(message.get('sentAt'))
    return (draft['kind']=='homework' and not draft.get('deadline') and sent
            and re.search('填写|填报|登记|接龙|问卷',draft['title'])
            and datetime.fromtimestamp(sent,academic.BEIJING).date() <= datetime.now(academic.BEIJING).date()-timedelta(days=7))


def automatic(item, table, db):
    d, m = item['draft'],item['message']
    if item.get('needsReview'):
        return False
    if not d.get('course') or not d.get('title') or d['kind'] not in ('lab','homework'):
        return False
    text = m['text']
    if re.search('延期|更改|调整|取消|如果|部分同学|补交|无需|不用|自愿|不需要|有意|可选|[？?]',re.sub(r'不需要(?:大家)?(?:再)?去?催','',text)):
        return False
    due = reminders.effective_deadline(d)
    if m['id'].startswith('ocr-'):
        return (d['kind']=='homework' and due and due>datetime.now(academic.BEIJING).replace(tzinfo=None)
                and not re.search('仅限|组长|另行',text) and study.report_date(text,int(m['sentAt']))==d['deadline'])
    condition = item.get('condition') or item.get('facts',{}).get('condition','')
    matched = memory.everyone(table.get('profile'),condition)
    if condition and not matched:
        return False
    question = item.get('question','')
    if question and question!='这项任务还需要你处理吗？' and not (matched and re.search('符合|属于|专业|年级',question)):
        return False
    if d['kind']=='homework':
        if stale_form(d,m):
            return False
        if re.search('组长|班委|负责人|委员|代表|代收',d['title']) or re.search('仅限|仅由|仅需组长|只需组长|由组长提交',text):
            if matched:
                item['question'] = '通知中的提交或收集工作由你负责吗？'
                item['roleQuestion'] = True
            return False
        if not matched and (not item.get('high') or re.search('组长|负责人|班委|委员|限于',text)):
            return False
        if not re.search('提交|上交|完成|交齐|交作业|撰写',text):
            return False
        if due:
            if not matched or due <= datetime.now(academic.BEIJING).replace(tzinfo=None):
                return False
            if not re.search(rf'(?<!\d)0?{due.month}月0?{due.day}[日号]',text):
                return False
        elif not matched and not re.search('待定|另行|待通知|稍后|后续|请提交|务必|需要提交|请完成|全班|全体|所有同学|下学期|开学',text):
            return False
        if matched:
            item['facts'].pop('condition',None)
        return True
    if item.get('slot') or re.search('组长|仅限|除外|不参加|可不|分组|无需|补课',text):
        return False
    sent = academic._parse_timestamp(m['sentAt'])
    day = lab_time.evening(text,datetime.fromtimestamp(sent,academic.BEIJING)) if sent else None
    if not day or (d.get('deadline') and d['deadline'] not in (day.isoformat(),day.isoformat()+' 19:00')):
        return False
    week = (day-datetime.fromisoformat(table['firstMonday']).date()).days//7+1 if table.get('firstMonday') else 0
    busy = any(week in c.get('weeks',[]) and c['dayOfWeek']==day.isoweekday()%7 and
               c['periodStart']<=10 and c['periodEnd']>=9 and c['course']!=d['course'] for c in table.get('courses',[]))
    for row in db.execute('SELECT slot FROM placements WHERE slot IS NOT NULL'):
        slot = json.loads(row[0])
        if slot['date']==day.isoformat() and slot['start']<=10 and slot['end']>=9:
            busy=True
    if busy:
        item['question'] = f'{day} 晚上与已有安排冲突，实验课是否替代原安排？请手动修正。'
        item['conflict'] = True
        return False
    existing = db.execute('SELECT kind,deadline FROM tasks WHERE course=? AND title=? AND account_alias=?',
                          (d['course'],d['title'],m['accountAlias'])).fetchall()
    if existing:
        if not all(kind=='lab' and due and due[:10]!=day.isoformat() for kind,due in existing):
            return False
        d['title'] += ' · '+day.isoformat()
    d['deadline'] = day.isoformat()
    d['requirements'] = (d.get('requirements','')+'\n根据消息发送日期和学校唯一晚间大节推断为第9–10节，可修正。').strip()
    item['slot'] = dict(date=day.isoformat(),start=9,end=10,replaces='')
    return True


def review_old_forms(db):
    rows = db.execute('SELECT t.*,f.content FROM tasks t JOIN auto_added a ON t.id=a.task_id '
                      'LEFT JOIN task_facts f ON f.task_id=t.id LEFT JOIN placements p ON p.task_id=t.id '
                      'WHERE t.version=1 AND t.kind="homework" AND t.deadline="" AND p.slot IS NULL AND COALESCE(p.done,0)=0').fetchall()
    for row in rows:
        task = academic._task_dict(row)
        if not stale_form(task,task):
            continue
        msg = dict(id=task['messageId'],accountAlias=task['accountAlias'],groupAlias=task['groupAlias'],
                   sentAt=task['sentAt'],text=row['message_text'])
        item = dict(message=msg,draft=academic._normalize_draft(task),facts=json.loads(row['content'] or '{}'),matches=[])
        with db:
            if db.execute('DELETE FROM tasks WHERE id=? AND version=1 AND NOT EXISTS '
                          '(SELECT 1 FROM placements WHERE task_id=? AND done=1)',(row['id'],row['id'])).rowcount:
                db.execute('INSERT OR REPLACE INTO analysis VALUES(?,?,?,?)',
                           (msg['accountAlias'],msg['groupAlias'],msg['id'],json.dumps(item)))


def organize(batch):
    table = timetable._timetable(batch.server.academic_db_path)
    with closing(batch.connect()) as db:
        table['profile'] = study.profile(db,table)
        review_old_forms(db)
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
            if academic.retest_detail(db,d,message['accountAlias'],message['text']):
                with db:
                    db.execute('UPDATE analysis SET result=NULL WHERE rowid=? AND result=?',(key,raw))
                continue
            if memory.file_only(message['text']):
                continue
            if (d['kind']=='lab' and not item.get('slot') and not item.get('condition')
                    and not item.get('question') and not item.get('matches')
                    and lab_time.weekly(message['text'],table.get('firstMonday',''))):
                import inbox
                if inbox.scheduled_labs(batch,message,table,d['course']):
                    with db:
                        db.execute('UPDATE analysis SET result=NULL WHERE rowid=? AND result=?',(key,raw))
                    continue
            if d['kind']=='change' and d.get('title','').endswith('延期') and not item.get('superseded'):
                identity = (message['accountAlias'], d.get('course'), d['title'][:-2], d.get('deadline'))
                sent = academic._parse_timestamp(message['sentAt'])
                if sent and details.get(identity,0)>sent:
                    with db:
                        db.execute('UPDATE analysis SET result=? WHERE rowid=? AND result=?',
                                   (json.dumps(dict(item,superseded=True)),key,raw))
            if (item.get('matches') and d['kind']!='lab') or not automatic(item,table,db):
                if item.get('conflict') or item.get('roleQuestion'):
                    with db:
                        db.execute('UPDATE analysis SET result=? WHERE rowid=? AND result=?',(json.dumps(item),key,raw))
                continue
            if db.execute('SELECT 1 FROM tasks WHERE course=? AND title=? AND account_alias=?',(d['course'],d['title'],message['accountAlias'])).fetchone():
                continue
            try:
                academic._handle_save(item, batch.server.academic_db_path, automatic=True)
            except academic._ApiError:
                continue
            with db:
                db.execute('UPDATE analysis SET result=NULL WHERE rowid=? AND result=?',(key,raw))


def expired_notice(text, sent, today, first_monday):
    if not sent:
        return False
    day = datetime.fromtimestamp(sent, academic.BEIJING).date()
    stamps = re.findall(r'(\d{4}-\d{2}-\d{2})\s+\d{1,2}:\d{2}', text)
    if stamps and max(stamps)<=day.isoformat():
        text = re.sub(r'\d{4}-\d{2}-\d{2}\s+\d{1,2}:\d{2}', '', text)
    weeks = re.findall(r'第([一二三四五六七八九十\d]+)周',text)
    if first_monday and weeks:
        digits = '零一二三四五六七八九'
        labels = {str(i):i for i in range(1,27)}
        for i in range(1,27):
            tens,units = divmod(i,10)
            labels[('','十','二十')[tens]+(digits[units] if units else '')] = i
        current = (today-datetime.fromisoformat(first_monday).date()).days//7+1
        if not 1<=current<=26 or any(labels.get(w,99)>=current for w in weeks):
            return False
        text = re.sub(r'第[一二三四五六七八九十\d]+周','',text)
    if re.search(r'第[一二三四五六七八九十\d]+周|\d+[月./]\d+|\d{4}-\d+-\d+|\d+-\d+日|下学期|以后|今后|下月|延期|截止|提交|另行|下下周', text):
        return False
    if re.search('本周|这周|下周', text):
        end = day + timedelta(days=6-day.weekday() + (7 if '下周' in text else 0))
        return end < today and not re.search('明天|后天', text)
    if first_monday and weeks and not re.search('明天|后天|下星期|下礼拜',text):
        return True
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


def time_question(item):
    d=item['draft']
    if (d['kind'] not in ('lab','exam') or not d.get('course') or item.get('slot')
            or item.get('matches') or item.get('conflict') or len(d.get('deadline',''))>10):
        return ''
    label='实验' if d['kind']=='lab' else '考试'
    if not d.get('deadline'):
        return f'「{d["course"]}」这次{label}是哪天？知道节次也可以一起说。'
    missing='安排在第几节' if d['kind']=='lab' else '几点开始'
    return f'{d["deadline"]} 的「{d["course"]}」{label}{missing}？'


def classify(rows, first_monday=''):
    now = datetime.now(academic.BEIJING).replace(tzinfo=None)
    pending, reference = [], []
    for item in rows:
        item['draft'] = academic._normalize_draft(item['draft'])
    for item in rows:
        draft, msg = item['draft'], item['message']
        if memory.file_only(msg['text']):
            continue
        title, kind = draft['title'], draft['kind']
        due = reminders.effective_deadline(dict(draft, slot=item.get('slot')))
        sent = academic._parse_timestamp(msg['sentAt'])
        item['delegate'] = bool(item.get('quick') and kind=='homework' and draft['deadline'] and not item.get('matches'))
        item['quick'] = bool(not item.get('conflict') and draft['course'] and title and not item.get('matches') and kind in ('lab','exam','homework'))
        if item.get('replacement'):
            pending.append(item)
            continue
        if stale_form(draft,msg) and not item.get('matches'):
            item['question'] = f'这是 {academic._beijing_reference(sent)[:10]} 的通知，你还需要「{title}」吗？可以回答“已填了”或“需要”。'
        elif kind=='change' and not item.get('matches') and not item.get('question'):
            item['question'] = f'需要单独提醒「{title}」吗？可以回答“明天提醒我”，要改动原课表请点手动修正。'
        elif deadline_change(item):
            item['question'] = f'要将「{title}」的截止时间改为 {draft["deadline"]} 吗？'
            item['updateDeadline'] = True
        elif not item.get('question') or msg['id'].startswith('ocr-'):
            if item.get('matches'):
                item['question'] = '已有同名待办，需要按这条通知更新吗？'
            elif not draft['course']:
                item['question'] = f'「{title}」是哪门课的通知？'
            elif missing_time := time_question(item):
                item['question'] = missing_time
                item['quick'] = False
                item['awaitingTime'] = True
            else:
                item['question'] = f'要把「{title}」加入待办吗？'
        background = (not item.get('matches') and (item.get('superseded') or
            (due and due < now) or
            (not due and (re.search('待通知|等待通知|题型复习',title) or
                          ('知晓' in title and '已完成' in msg['text'] and not re.search('提交|截止|填写|请于|必须',msg['text'])) or
                          (kind in ('change','lab') and expired_notice(msg['text'],sent,now.date(),first_monday))))))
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
        if action=='ignore' or re.fullmatch(r'(我)?(不符合|不需要|不用|不归我管|无关|不参加|与我无关|已(经)?(填|填过|填完|交|提交|完成|做完)(了)?|不是我负责的?)',text):
            db.execute('UPDATE analysis SET result=NULL WHERE rowid=?',(key,))
            return {'ignored':True}
        if item.get('replacement'):
            from academic_rules import replacement
            if action!='reply' or not text:
                return {'error':'answer_unclear'}
            return replacement.apply(db,item['message'],item['replacement']['label'],draft['course'],reply=text)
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
            if re.search('不确定|不知道|不记得|不是|未定|不符合|不参加|不用|不需要|无需|取消|可能|应该|或者|还是|[?？]',text):
                return {'error':'answer_unclear'}
            scheduled=draft['kind'] in ('lab','exam')
            missing_course=not draft['course']
            known_day=draft['deadline'][:10]
            period=scheduled and re.fullmatch(r'(?:上午|下午|晚上)?第?(?:\d{1,2}[-—－~至到、]\d{1,2}|[一二三四五1-5]大)节',text)
            clock=scheduled and re.fullmatch(r'(?:上午|下午|晚上)?\d{1,2}(?:[:：]\d{2}|点半?)',text)
            if scheduled and (re.search(r'或|也许|大概',text) or len(re.findall(r'\d{1,2}(?:[:：]\d{2}|点)',text))>1):
                return {'error':'answer_unclear'}
            if (period or clock) and not known_day:
                return {'error':'answer_unclear'}
            try:
                date = reply_date(known_day+' '+text if period or clock else text)
                if draft['kind']=='other' and not date and not draft['deadline']:
                    return {'error':'answer_unclear'}
            except ValueError:
                return {'error':'invalid_deadline'}
            if missing_course:
                from timetable import _timetable
                courses = {c['course'] for c in _timetable(batch.server.academic_db_path)['courses'] if c['course'] in text}
                courses.update(c for alias,c in study.aliases(db).items() if alias in text)
                if len(courses)!=1:
                    return {'error':'missing_course_or_title'}
                draft['course'] = courses.pop()
            elif not date and not re.fullmatch(r'(我)?(是的?|是我(负责的?)?|符合|要|需要|参加|负责|确认|好|加入待办|需要参加|需要处理|体测不及格|不及格([，,]?准备下学期补考)?)',text):
                return {'error':'answer_unclear'}
            if date:
                draft['deadline'] = date
                if scheduled:
                    item['slot'] = schedule.suggest(text,date,batch.server.academic_db_path)
                    if ('节' in text and not item['slot']) or (item['slot'] and item['slot']['end']>10):
                        return {'error':'answer_unclear'}
            draft['requirements'] = (draft.get('requirements','')+'\n本人补充：'+text).strip()
            missing_time=time_question(item)
            if (date or missing_course) and missing_time:
                item.update(question='',needsReview=True)
                changed=db.execute('UPDATE analysis SET result=? WHERE rowid=? AND result=?',
                                   (json.dumps(item),key,row[0]))
                if not changed.rowcount:
                    return {'error':'version_conflict'}
                return {'question':missing_time}
            if not item.get('question') and missing_time:
                return {'error':'answer_unclear'}
        result = academic._handle_save(item,batch.server.academic_db_path)
        if (action=='reply' and missing_course and scheduled and item.get('slot')
                and hasattr(getattr(batch.server,'qq_service',None),'bootstrap')):
            message = item['message']
            pair = message['accountAlias'],message['groupAlias']
            if not batch.lock.acquire(False):
                result['feedback'] = '课程已保存，后台分析中，请稍后核对课表。'
                return result
            try:
                batch.synced_notices(db,memory.table(db),only=pair)
            except (OSError, ValueError, sqlite3.Error, academic._ApiError):
                result['feedback'] = '课程已保存，未能核对后续通知，请检查课表。'
                return result
            finally:
                batch.lock.release()
            updated = db.execute('SELECT t.*,p.slot FROM tasks t JOIN history h ON h.task_id=t.id '
                                 'JOIN placements p ON p.task_id=t.id WHERE h.account_alias=? AND h.group_alias=? '
                                 'AND h.message_id=? AND p.slot IS NOT NULL LIMIT 1',(*pair,message['id'])).fetchone()
            if updated:
                result['task'] = academic._task_dict(updated)
                when = json.loads(updated['slot'])
                result['feedback'] = f"已核对群通知，{updated['course']}已排在 {when['date']} 第 {when['start']}–{when['end']} 节。"
        return result
