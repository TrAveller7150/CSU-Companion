"""Course facts for the local student's imported semester. Never included in model prompts."""
import json
import time
from contextlib import closing
from datetime import date, datetime, timedelta

import academic

SCHEMA = '''
CREATE TABLE IF NOT EXISTS study_scope(term TEXT, account TEXT, grp TEXT, course TEXT, day TEXT, label TEXT,
    PRIMARY KEY(term,account,grp,course,day,label));
CREATE TABLE IF NOT EXISTS study_answers(term TEXT, course TEXT, answer TEXT, day TEXT, PRIMARY KEY(term,course));
CREATE TABLE IF NOT EXISTS study_aliases(term TEXT, alias TEXT, course TEXT, PRIMARY KEY(term,alias));
'''


def term(db):
    if db.execute("SELECT 1 FROM sqlite_master WHERE name='timetable'").fetchone():
        row = db.execute('SELECT content FROM timetable WHERE id=1').fetchone()
        if row:
            return json.loads(row[0]).get('firstMonday','')
    return ''


def aliases(db):
    return dict(db.execute('SELECT alias,course FROM study_aliases WHERE term=?', (term(db),)))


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
    return dict(term=start,scope=scope,questions=questions,answers=answers,aliases=[dict(alias=a,course=c) for a,c in names.items()])


def answer(batch, body):
    course, choice, alias = (body.get(k,'') for k in ('course','answer','alias'))
    if not all(isinstance(v,str) and len(v)<=100 and v.strip()==v for v in (course,choice,alias)) or not course:
        return {'error':'invalid_request'}
    with closing(batch.connect()) as db, db:
        state = context(db)
        if not state or body.get('term',state['term'])!=state['term']:
            return {'error':'version_conflict'}
        start = state['term']
        if choice=='clear':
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
        elif choice=='alias' and alias and alias!=course:
            names = aliases(db)
            if course in names or alias in names.values() or names.get(alias,course)!=course:
                return {'error':'version_conflict'}
            db.execute('INSERT OR IGNORE INTO study_aliases VALUES(?,?,?)',(start,alias,course))
        elif choice=='remove':
            db.execute('DELETE FROM study_aliases WHERE term=? AND course=? AND alias=?',(start,course,alias))
        elif choice=='forget':
            db.execute('DELETE FROM study_answers WHERE term=? AND course=?',(start,course))
        elif choice in ('needed','team','no','later') and course in state['questions']:
            if choice=='needed':
                draft = dict(course=course,title='提交实验报告',kind='homework',deadline=body.get('deadline',''))
                msg = dict(id='report-'+start+'-'+course, text='本人确认本学期需要单独交实验报告',
                           accountAlias='personal',groupAlias='个人补充',sentAt=int(time.time()))
                academic._handle_save(dict(message=msg,draft=draft),batch.server.academic_db_path)
            db.execute('REPLACE INTO study_answers VALUES(?,?,?,?)',(start,course,choice,datetime.now(academic.BEIJING).date().isoformat()))
        else:
            return {'error':'invalid_request'}
    return {'ok':True}
