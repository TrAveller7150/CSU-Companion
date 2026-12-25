"""Apply explicit one-off course notices without changing the imported semester."""
import json
import re
from contextlib import closing
from datetime import date, timedelta

import academic
from academic_rules import confirmed_notices
import inbox
from academic_rules import lab_time
import qq_sync
from academic_rules import schedule


def day(m):
    return date.fromisoformat(academic._beijing_reference(m['sentAt'])[:10])


def key(m):
    return m['accountAlias'],m['groupAlias'],m['id']


def reconcile(batch,db,table,groups,labels,messages):
    if not table.get('firstMonday') or not messages:
        return
    first = date.fromisoformat(table['firstMonday'])
    stamp = db.execute('SELECT imported_at FROM timetable WHERE id=1').fetchone()[0]
    rows = sorted((m for m in messages if key(m)[:2] in labels),key=lambda m:float(m['sentAt']))
    courses = table['courses']
    handled = set()
    confirmed_notices.recover(batch,db,rows,table,first,handled)

    previous = {}
    for m in rows:
        pair = key(m)[:2]
        q = previous.get(pair)
        previous[pair] = m
        kind, course = groups[pair]
        if kind != '课程群':
            continue
        slot = lab_time.reply(q, m, course, courses, first)
        if not slot:
            continue
        marker = (*pair, 'lab-reply-' + m['id'])
        if db.execute('SELECT 1 FROM analysis WHERE account=? AND grp=? AND mid=?', marker).fetchone():
            continue
        if db.execute("SELECT 1 FROM tasks WHERE course=? AND kind='lab' AND substr(deadline,1,10)=?",
                      (course, slot['date'])).fetchone():
            continue
        draft = dict(course=course, kind='lab', title='实验课 · '+slot['date'], deadline=slot['date'],
                     location='', requirements=f"群内问答与课表一致，第{slot['start']}–{slot['end']}节，地点未说明。")
        task = academic._handle_save(dict(message=m, draft=draft, slot=slot), batch.server.academic_db_path, automatic=True)['task']
        with db:
            academic._insert_history(db, task_id=task['id'], version=1, action='update', changes=[('notice','','节次依据')],
                                     message=q, created_at=academic._now_iso())
            db.execute('INSERT OR IGNORE INTO analysis VALUES(?,?,?,NULL)', marker)
        handled.update([key(q), key(m)])

    def cancel(idx,week,evidence,task=None):
        c = courses[idx]
        when = first+timedelta(days=(week-1)*7+(c['dayOfWeek']+6)%7)
        sources = [dict(group=labels[key(m)[:2]],sentAt=int(m['sentAt']),text=m['text']) for m in evidence]
        change = dict(date=when.isoformat(),start=c['periodStart'],end=c['periodEnd'],location=c.get('location',''),
                      cancel=True,sources=sources,taskId=task)
        if isinstance(task,list):
            change['taskIds'] = change.pop('taskId')
        db.execute('INSERT OR IGNORE INTO lesson_changes VALUES(?,?,?,?)',(stamp,idx,week,json.dumps(change)))

    for m in rows:
        text = m['text']
        if '集中安排' in text:
            concentrated(batch,db,table,m,groups[key(m)[:2]][1],cancel)
        if not re.search('不用上课|停课|不上课|上机合并',text) or re.search('可能|是否|[？?]|暂定|如果|仅限|不确定',text):
            continue
        sent = day(m)
        if not first<=sent<first+timedelta(weeks=26):
            continue
        pair = key(m)[:2]
        course = groups[pair][1]
        off = re.search(r'(这|本|下)周([一二三四五六日])([^，。\n]{0,24}?)(?:不用上课|停课|不上课)',text)
        if off:
            weekday = '一二三四五六日'.index(off[2])
            week = (sent-first).days//7+1+int(off[1]=='下')
            matches = [i for i,c in enumerate(courses) if week in c['weeks'] and c['dayOfWeek']==(weekday+1)%7
                       and (c['course'] in off[3] or (not off[3].strip() and c['course']==course))]
            if len(matches)==1 and not re.search(r'班|组|部分|除外|恢复|改为|改到|第?\d+节',off[3]):
                with db:
                    cancel(matches[0],week,[m])
                handled.add(key(m))
            continue
        if not course or '上机合并' not in text or '转发' in text:
            continue
        old = re.search(r'接下来两周的两次(\d+)-(\d+)节',text)
        dates = set(re.findall(r'(\d{1,2})月(\d{1,2})日',text))
        if not old or len(dates)!=1:
            continue
        month,num = map(int,dates.pop())
        try:
            target = date(sent.year+int(sent.month==12 and month==1),month,num)
        except ValueError:
            continue
        if not sent<=target<=sent+timedelta(days=21):
            continue
        slot = schedule.suggest(text,target.isoformat(),batch.server.academic_db_path)
        if not slot:
            continue
        originals = [(i,w) for i,c in enumerate(courses) if c['course']==course and
                     (c['periodStart'],c['periodEnd'])==tuple(map(int,old.groups()))
                     for w in c['weeks'] if (sent-first).days//7+2<=w<=(sent-first).days//7+3]
        if len(originals)!=2 or len({w for _,w in originals})!=2:
            continue
        evidence = [m]
        for later in rows:
            t = later['text']
            if (key(later)[:2]==pair and float(later['sentAt'])>float(m['sentAt']) and '上机地点调整' in t
                    and re.search(fr'{month}月{num}日',t) and schedule.suggest(t,target.isoformat(),None)==slot):
                evidence.append(later)
        # The original course notice also occurs inside forwarded class announcements.
        def compact(t):
            return re.sub(r'\s+', '', t.replace('：',':'))
        copies = [r for r in rows if r['accountAlias']==pair[0] and '转发' in r['text'] and
                  (text.strip() in r['text'] or ('上机时间地点安排' in r['text'] and
                  f'{month}月{num}日' in r['text'] and compact(r['text'].split('上机时间地点安排')[-1])[:35] in compact(text)))]
        if len(evidence)>1:
            line = compact(evidence[-1]['text'].splitlines()[-1])
            if len(line)>=20:
                copies.extend(r for r in rows if key(r)[:2]==pair and r not in evidence and compact(r['text'])==line)
        task = merged_task(batch,db,course,slot,evidence)
        if task:
            with db:
                for row in db.execute('SELECT t.id,t.message_text,t.group_alias,p.slot FROM tasks t JOIN auto_added a ON a.task_id=t.id '
                                      'JOIN placements p ON p.task_id=t.id WHERE t.account_alias=? AND t.kind="lab" '
                                      'AND t.version=1 AND p.done=0 AND t.id<>? AND p.slot IS NOT NULL',(pair[0],task)).fetchall():
                    if json.loads(row['slot'])!=slot:
                        continue
                    if any(r['groupAlias']==row['group_alias'] and compact(r['text']) in compact(row['message_text'])
                           for r in evidence+copies):
                        db.execute('UPDATE history SET task_id=? WHERE task_id=?',(task,row['id']))
                        db.execute('DELETE FROM tasks WHERE id=?',(row['id'],))
                for idx,week in originals:
                    cancel(idx,week,[m],task)
                for account,grp,mid,raw in db.execute('SELECT account,grp,mid,result FROM analysis WHERE result IS NOT NULL AND account=?',(pair[0],)):
                    item = json.loads(raw)
                    if item['draft']['kind'] in ('lab','change') and text.strip() in item['message']['text']:
                        db.execute('UPDATE analysis SET result=NULL WHERE account=? AND grp=? AND mid=?',(account,grp,mid))
        handled.update(map(key,evidence+copies))
    with db:
        db.executemany('INSERT OR IGNORE INTO analysis VALUES(?,?,?,NULL)',handled)


def concentrated(batch,db,table,m,group_course,cancel):
    text = m['text']
    match = re.search(r'共(\d+)课时[（(]第?(\d+)周?[-—至~]第?(\d+)周每周(\d+)课时[）)]，?集中安排(\d+)次',re.sub(r'\s+', '', text))
    if not match or not re.search('实验课|上机课',text) or re.search('另加|照常|仍需|额外|另有',text):
        return
    total,start,end,per_week,count = map(int,match.groups())
    first = date.fromisoformat(table['firstMonday'])
    if not 1<=start<=end<=26 or not first<=day(m)<first+timedelta(weeks=end) or total!=(end-start+1)*per_week:
        return
    slots = lab_time.weekly(text,table['firstMonday'])
    if not slots or len(slots)!=count or sum(s['end']-s['start']+1 for s in slots)!=total:
        return
    if any(not start<=(date.fromisoformat(s['date'])-first).days//7+1<=end for s in slots):
        return
    names = {c['course'] for c in table['courses'] if c['course'] in text}
    if not names and group_course:
        names.add(group_course)
    if len(names)!=1:
        return
    course = names.pop()
    originals = []
    for week in range(start,end+1):
        matches = [i for i,c in enumerate(table['courses']) if c['course']==course and week in c['weeks']]
        if len(matches)!=1:
            return
        c = table['courses'][matches[0]]
        if c['periodEnd']-c['periodStart']+1!=per_week:
            return
        originals.append((matches[0],week))
    if not db.execute('SELECT 1 FROM analysis WHERE account=? AND grp=? AND mid=?',key(m)).fetchone():
        inbox.scheduled_labs(batch,m,table,course)
    rows = db.execute('SELECT t.id,p.slot FROM tasks t JOIN placements p ON p.task_id=t.id '
                      'WHERE t.account_alias=? AND t.group_alias=? AND t.course=? AND t.kind="lab" '
                      'AND t.message_text=? AND p.slot IS NOT NULL',(*key(m)[:2],course,text)).fetchall()
    if len(rows)!=count or not all(any(json.loads(raw)==s for _,raw in rows) for s in slots):
        return
    with db:
        for idx,week in originals:
            cancel(idx,week,[m],[task for task,_ in rows])


def merged_task(batch,db,course,slot,evidence):
    m,latest = evidence[0],evidence[-1]
    hour = {1:'08',3:'10',5:'14',7:'16',9:'19'}.get(slot['start'])
    deadline = slot['date']+(' '+hour+':00' if hour else '')
    location = re.search(r'(?:）|\))\s*([^\n]+)',latest['text'].split('上机时间地点安排')[-1])
    draft = dict(course=course,kind='lab',title='合并上机 · '+slot['date'],deadline=deadline,
                 location=location[1] if location else '',requirements=f"第{slot['start']}–{slot['end']}节连续上机，分组地点见原通知。")
    row = db.execute('SELECT t.*,p.slot,p.done,a.task_id FROM tasks t LEFT JOIN placements p ON t.id=p.task_id '
                     'LEFT JOIN auto_added a ON t.id=a.task_id WHERE t.account_alias=? AND kind="lab" '
                     'AND instr(message_text,?)>0',(m['accountAlias'],m['text'].strip())).fetchone()
    if not row:
        if db.execute('SELECT 1 FROM analysis WHERE account=? AND grp=? AND mid=?',(*key(m)[:2],'merge-'+m['id'])).fetchone():
            return None
        task = academic._handle_save(dict(message=m,slot=slot,draft=draft),batch.server.academic_db_path,automatic=True)['task']
        with db:
            db.execute('INSERT OR IGNORE INTO analysis VALUES(?,?,?,NULL)',(*key(m)[:2],'merge-'+m['id']))
        task_id = task['id']
    else:
        if not row['task_id'] or not row['slot'] or row['done'] or row['version']!=1:
            return None
        task_id = row['id']
    with db:
        if row and (row['course']!=course or json.loads(row['slot'])!=slot or row['location']!=draft['location']):
            db.execute('UPDATE tasks SET course=?,title=?,deadline=?,requirements=?,location=?,message_id=?,message_text=?,sent_at=?,group_alias=?,latest_evidence_ts=?,updated_at=? WHERE id=?',
                       (course,draft['title'],deadline,draft['requirements'],draft['location'],m['id'],m['text'],m['sentAt'],m['groupAlias'],latest['sentAt'],academic._now_iso(),task_id))
            db.execute('UPDATE placements SET slot=? WHERE task_id=?',(json.dumps(slot),task_id))
        for source in evidence:
            if not db.execute('SELECT 1 FROM history WHERE task_id=? AND group_alias=? AND message_id=?',(task_id,source['groupAlias'],source['id'])).fetchone():
                academic._insert_history(db,task_id=task_id,version=1,action='update',changes=[('notice','',course)],message=source,created_at=academic._now_iso())
    return task_id


def sources(server,tasks):
    names = {}
    if hasattr(server.qq_service,'_load_synced_records'):
        try:
            names = {(g['accountAlias'],g['groupAlias']):g['groupName'] for g in server.qq_service._load_synced_records()}
        except qq_sync.SyncError:
            pass
    by_id = {t['id']:t for t in tasks}
    with closing(academic._connect(server.academic_db_path)) as db:
        if db.execute("SELECT 1 FROM sqlite_master WHERE name='analysis_state'").fetchone():
            import wechat_import
            for record in wechat_import.saved(db):
                names[key(record['messages'][0])[:2]] = record['name']
        for row in db.execute('SELECT task_id,account_alias,group_alias,message_id,message_text,sent_at FROM history '
                              'GROUP BY task_id,account_alias,group_alias,message_id,message_text,sent_at ORDER BY min(id) DESC'):
            task,account,group,mid,text,sent = row
            if task not in by_id:
                continue
            label = '手动修正' if mid.startswith('manual-') else names.get((account,group)) or group or '手动录入'
            if mid.startswith('ocr-'):
                label += ' · 截图识别'
            by_id[task].setdefault('sources',[]).append(dict(group=label,sentAt=academic._parse_timestamp(sent),text=text))
