"""Recover unambiguous exam and retest notices even after a model skipped them."""
import re
from datetime import date, timedelta

import academic
from academic_rules import schedule
import study


def exam(text, sent, first, courses, profile):
    if '期末考试' not in text or re.search(r'取消|改期|延期|暂定|如果|[?？]|\[文件\]|补考|可能',text):
        return
    matches = {course for name,course in courses.items() if name in text}
    periods = re.findall(r'\d+[-–至]\d+节',text)
    if len(matches)!=1 or len(periods)!=1:
        return
    forwarded = re.match(r'【转发[^】]*?(\d{4}-\d\d-\d\d)',text)
    if forwarded:
        sent = date.fromisoformat(forwarded[1])
    dates = set()
    for week,weekday in re.findall(r'(本|这|下|\d{1,2})周的?(?:星期|周)?([一二三四五六日])',text):
        monday = first+timedelta(weeks=int(week)-1) if week.isdigit() else sent-timedelta(days=sent.weekday())+timedelta(weeks=int(week=='下'))
        dates.add(monday+timedelta(days='一二三四五六日'.index(weekday)))
    for year,month,num in re.findall(r'(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日',text):
        dates.add(date(int(year or sent.year+int(sent.month>=9 and int(month)<=2)),int(month),int(num)))
    if len(dates)!=1:
        return
    target = dates.pop()
    if not sent<=target<first+timedelta(weeks=26):
        return
    slot = schedule.suggest(periods[0].replace('–','-'),target.isoformat(),None)
    if not slot:
        return
    rooms = re.findall(r'(?:^|[，,。；;:：、])([^\d，,。；;:：、]*)(\d+)[-–—至](\d+)班在(\d+)',text)
    assigned = {r for major,a,b,r in rooms if study.matches_class(profile,major,a,b)}
    room = assigned.pop() if len(assigned)==1 else ''
    if '班' in text and not room:
        return
    draft = dict(kind='exam',course=matches.pop(),title='期末考试',deadline=target.isoformat(),
                 location=room,requirements='闭卷考试' if '闭卷' in text else '考试安排见原通知')
    return dict(draft=draft,slot=slot,facts=dict(risk='exam'))


def recover(batch, db, rows, table, first, handled):
    names = {c['course']:c['course'] for c in table['courses']}
    names.update(study.aliases(db))
    makeup = {}
    for m in rows:
        pair = m['accountAlias'],m['groupAlias']
        sent = date.fromisoformat(academic._beijing_reference(m['sentAt'])[:10])
        if not first<=sent<first+timedelta(weeks=26):
            continue
        text = re.sub(r'\s+', '', m['text']).replace('：',':')
        if (re.search(r'体测不及格的?补考将?在下学期',text)
                and not re.search('取消|暂定|[？?]',text)):
            makeup[pair] = m
            handled.add((*pair,m['id']))
            marker = (*pair,'notice-'+m['id'])
            if (not db.execute('SELECT 1 FROM analysis WHERE account=? AND grp=? AND mid=?',marker).fetchone()
                    and not db.execute("SELECT 1 FROM tasks WHERE account_alias=? AND course='体育' AND title LIKE '%补考%'",(pair[0],)).fetchone()):
                draft = dict(course='体育',kind='other',title='下学期体测补考（未及格者）',deadline='',
                             requirements='已参加体测但未及格者留意下学期补考安排，具体日期待通知。')
                academic._handle_save(dict(message=m,draft=draft,facts=dict(risk='optional')),
                                      batch.server.academic_db_path,automatic=True)
                with db:
                    db.execute('INSERT OR IGNORE INTO analysis VALUES(?,?,?,NULL)',marker)
            continue
        retest = re.search(r'体测的?复测时间:(\d+)月(\d+)日(?:（明天）)?的?(\d{1,2}:\d\d-\d{1,2}:\d\d)[，,、](\d{1,2}:\d\d-(\d\d:\d\d))',text)
        try:
            if retest and not re.search('取消|延期|暂定|[？?]',text):
                target = date(sent.year,int(retest[1]),int(retest[2]))
                if not sent<=target<=sent+timedelta(days=60) or not re.fullmatch(r'(?:[01]\d|2[0-3]):[0-5]\d',retest[5]):
                    continue
                note = f'复测时段 {retest[3]}、{retest[4]}。'
                if pair in makeup:
                    note += '已测完但未及格可等下学期补考，具体时间待通知。'
                item = dict(draft=dict(course='体育',kind='other',title='体测复测（按需参加）',
                            deadline=f'{target} {retest[5]}',requirements=note),facts=dict(risk='optional'))
            else:
                item = exam(text,sent,first,names,table.get('profile',{}))
        except ValueError:
            continue
        if not item:
            continue
        if retest and pair in makeup:
            handled.add((*pair,makeup[pair]['id']))
        handled.add((*pair,m['id']))
        marker = (*pair,'notice-'+m['id'])
        if db.execute('SELECT 1 FROM analysis WHERE account=? AND grp=? AND mid=?',marker).fetchone():
            continue
        d = item['draft']
        if db.execute('SELECT 1 FROM tasks WHERE account_alias=? AND ((course=? AND kind=? AND substr(deadline,1,10)=?) '
                      'OR (group_alias=? AND title=? AND course=?))',(pair[0],d['course'],d['kind'],d['deadline'][:10],pair[1],d['title'],d['course'])).fetchone():
            continue
        task = academic._handle_save(dict(item,message=m),batch.server.academic_db_path,automatic=True)['task']
        with db:
            db.execute('INSERT OR IGNORE INTO analysis VALUES(?,?,?,NULL)',marker)
            if retest and pair in makeup:
                academic._insert_history(db,task_id=task['id'],version=1,action='update',changes=[('notice','','补考')],
                                         message=makeup[pair],created_at=academic._now_iso())
