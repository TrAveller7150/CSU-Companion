"""One notice can propose multiple lessons. Only the local timetable may authorize replacement."""
import json
import re
from datetime import date, timedelta

import academic
from academic_rules import lab_time


PROMPT = ('如果多周的实验改为几天做完，即便只说“后几周一次上完”且没有时间也要提议替换，必须'
          '在events内输出一项 {"ids":[原通知序号],"kind":"replace_lessons","course":"课程名",'
          '"firstWeek":原开始周,"lastWeek":原结束周,"slots":"YYYY-MM-DD 5-8,YYYY-MM-DD 5-8"}，'
          '原周次不清填0，日期或节次不清slots留空，不能漏掉或另列lab。普通实验和仅调一次除外。')

RANGE = re.compile(r'第?(\d{1,2})周?[-–—~～至到]第?(\d{1,2})周')
UNCERTAIN = re.compile(r'另加|加课|正常上|照常|不变|不影响|仍需|额外|另有|取消|暂定|可能|另行|拟定|是否|建议|任选|部分|仅限|如果|自愿|报名|[班组？?]|转发|不再集中|不合并|不集中|不确定')
DATED = re.compile(r'(?<!\d)(?:(\d{4})[-./年])?(\d{1,2})[月./-](\d{1,2})[日号]?[，,]?(?:上午|下午|晚上)?第?(\d{1,2})[-–—~～至到](\d{1,2})节')


def candidate(text):
    return bool(re.search('实验|上机',text) and re.search('周|集中|合并|一次性|两天|分两次',text))


def explicit(text):
    """Unambiguous notices with a stated lesson budget can also run offline."""
    compact = re.sub(r'\s+','',text)
    return (candidate(text) and RANGE.search(compact) and not UNCERTAIN.search(compact)
            and re.search(r'共\d+课时',compact) and re.search(r'每周\d+课时',compact)
            and re.search('集中|合并|压缩|一次性',compact) and not re.search('提交|作业|报告',compact))


def process(db,block,events,names,course,label):
    handled = set()
    for event in events:
        if event.get('kind')!='replace_lessons':
            continue
        i = event['ids'][0]
        m = block[i]
        if not candidate(m['text']) or i in handled:
            continue
        named = {c for c in names if c in m['text']}
        name = next(iter(named)) if len(named)==1 else course
        apply(db,m,label,name,event)
        handled.add(i)
    return [e for e in events if e.get('kind')!='replace_lessons'
            and not (e.get('kind') in ('lab','change') and handled.intersection(e['ids']))]


def slots_from(text,first):
    """Verify each date-period pair together. Never combine independent date and time lists."""
    slots = []
    for year,month,num,start,end in DATED.findall(text):
        month,num,start,end = map(int,(month,num,start,end))
        try:
            when = date(int(year) if year else first.year+int(month<first.month),month,num)
        except ValueError:
            return []
        if not 1<=start<=end<=10:
            return []
        slots.append(dict(date=str(when),start=start,end=end,replaces=''))
    if slots:
        return slots
    timing = RANGE.sub('',text)
    weeks = re.search(r'第\d{1,2}周',timing)
    return lab_time.weekly(timing[weeks.start():],str(first)) if weeks else []


def validate(session,m,course,proposal,reply):
    text = re.sub(r'\s+','',m['text'])
    answer = re.sub(r'\s+','',reply)
    table,first = session.table,session.first
    names = {c for c in session.names if c in text}
    if (not course or course not in session.names or names and names!={course}
            or proposal and proposal.get('course') not in ('',course)):
        return '课程归属不明确，请核对群聊关联的课程。'
    if UNCERTAIN.search(text+answer) or not candidate(text):
        return '通知的适用范围或变更意图不明确，请核实后手动调整。'
    spans = set(RANGE.findall(text)+RANGE.findall(answer))
    if len(spans)!=1:
        return '要替换原课的第几周到第几周？请一起写明新的日期和节次，例如「第3至6周，3月19日5-8节、4月2日5-8节」。'
    start,end = map(int,spans.pop())
    sent = date.fromisoformat(academic._beijing_reference(m['sentAt'])[:10])
    if not (1<=start<end<=26 and first<=sent<first+timedelta(weeks=end)):
        return '原课周次与本学期不符，请核对通知。'
    if proposal and not reply and (type(proposal.get('firstWeek')) is not int or type(proposal.get('lastWeek')) is not int
                                   or (proposal['firstWeek'],proposal['lastWeek'])!=(start,end)):
        return '提取的原课周次与通知不符，请补充原周次和新安排。'
    slots = slots_from(answer,first) if '节' in answer else slots_from(text,first)
    if not slots or len({s['date'] for s in slots})!=len(slots):
        return '集中上机改在哪几天、第几节？请按「3月19日5-8节、4月2日5-8节」补充。'
    if proposal and not reply:
        claimed = sorted(v.strip() for v in str(proposal.get('slots','')).split(','))
        if claimed!=sorted(f"{s['date']} {s['start']}-{s['end']}" for s in slots):
            return '提取的日期或节次和原文对不上，请核实后补充完整的日期和节次。'
    if any(not start<=(date.fromisoformat(s['date'])-first).days//7+1<=end for s in slots):
        return '新安排超出原周次范围，请核对日期。'
    originals = []
    for week in range(start,end+1):
        rows = [(i,c) for i,c in enumerate(table['courses']) if c['course']==course and week in c.get('weeks',[])]
        if len(rows)!=1:
            return f'第{week}周无法唯一确定要替换的原课，请手动核对。'
        i,c = rows[0]
        if session.db.execute('SELECT 1 FROM lesson_changes WHERE stamp=? AND idx=? AND week=?',
                              (session.stamp,i,week)).fetchone():
            return f'第{week}周已有调课或手动恢复记录，已保留原调整。'
        originals.append((i,week,c))
    hours = [c['periodEnd']-c['periodStart']+1 for _,_,c in originals]
    if (len(slots)>=len(originals) or sum(hours)!=sum(s['end']-s['start']+1 for s in slots)
            or any(int(n)!=sum(hours) for n in re.findall(r'共(\d+)课时',text))
            or any(set(hours)!={int(n)} for n in re.findall(r'每周(\d+)课时',text))
            or any(int(n)!=len(slots) for n in re.findall(r'安排(\d+)次',text))):
        return f'原课有{sum(hours)}课时，新安排的课时或次数对不上，请补充完整日期和节次。'
    old = {f'C{session.stamp}/{i}/{w}' for i,w,_ in originals}
    for entry in session.entries():
        if entry['id'] in old or 'start' not in entry:
            continue
        if any(entry['date']==s['date'] and entry['start']<=s['end'] and entry['end']>=s['start'] for s in slots):
            return f"{entry['date']} 与「{entry['course']}」冲突，请核实后补充正确的日期和节次。"
    return originals,slots


def apply(db,m,label,course,proposal=None,reply=''):
    import agent
    key = (m['accountAlias'],m['groupAlias'],m['id'])
    with db:
        db.execute('BEGIN IMMEDIATE')
        row = db.execute('SELECT result FROM analysis WHERE account=? AND grp=? AND mid=?',key).fetchone()
        if row and not reply:
            return
        if reply:
            if not re.search(r'\d+周|\d+节',reply) or re.search('不清楚|不记得|不知道|不确定|没有|不改|保持',reply):
                return {'error':'answer_unclear'}
            prior = json.loads(row[0]) if row and row[0] else {}
            if not prior.get('replacement'):
                return {'error':'version_conflict'}
            if not RANGE.search(reply) and prior['replacement'].get('weeks'):
                reply = prior['replacement']['weeks']+'，'+reply
        session = agent.Session(db,'',academic._beijing_reference(m['sentAt'])[:10])
        result = validate(session,m,course,proposal,reply)
        if isinstance(result,str):
            if reply:
                prior['question'] = result
                weeks = RANGE.search(reply)
                if weeks and not RANGE.search(m['text']):
                    prior['replacement']['weeks'] = weeks[0]
                db.execute('UPDATE analysis SET result=? WHERE account=? AND grp=? AND mid=?',
                           (json.dumps(prior),*key))
                return {'question':result}
            item = dict(message=m,draft=dict(kind='change',title='集中实验调课',course=course,deadline='',
                        requirements='',location=''),question=result,matches=[],replacement=dict(label=label))
            db.execute('INSERT INTO analysis VALUES(?,?,?,?)',(*key,json.dumps(item)))
            return
        originals,slots = result
        ids = []
        location = re.search(r'地点[：:]?\s*([^，。；\n]{1,50})',m['text'])
        evidence = dict(m,text=m['text']+('\n本人补充：'+reply if reply else ''))
        for s in slots:
            draft = dict(kind='lab',course=course,title='实验课 · '+s['date'],deadline=s['date'],
                         location=location[1] if location else '',requirements=f"第{s['start']}–{s['end']}节")
            task = academic._handle_save(dict(message=evidence,draft=draft,slot=s),None,automatic=True,transaction=db)
            ids.append(task['task']['id'])
        source = dict(group=label,sentAt=int(float(m['sentAt'])),text=evidence['text'])
        for idx,week,c in originals:
            when = session.first+timedelta(weeks=week-1,days=(c['dayOfWeek']-1)%7)
            change = dict(date=str(when),start=c['periodStart'],end=c['periodEnd'],location=c.get('location',''),
                          cancel=True,sources=[source],taskIds=ids)
            db.execute('INSERT INTO lesson_changes VALUES(?,?,?,?)',(session.stamp,idx,week,json.dumps(change)))
        db.execute('INSERT OR REPLACE INTO analysis VALUES(?,?,?,NULL)',key)
        return {'feedback':f'已将{len(originals)}次原课替换为{len(ids)}次实验。'}
