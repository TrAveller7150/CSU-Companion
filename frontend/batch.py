"""Daily and on-demand analysis of synced QQ messages."""
import ctypes
import json
import threading
from contextlib import closing
from datetime import datetime, timedelta

import academic
import adjustments
from academic_rules import replacement
import llama_wrapper
import inbox
import questions
import memory
import study


class Blob(ctypes.Structure):
    _fields_ = [('size', ctypes.c_uint32), ('data', ctypes.c_void_p)]


def protect(data, decrypt=False):
    # Windows DPAPI binds the saved configuration to the current Windows user.
    crypt = ctypes.windll.crypt32
    fn = crypt.CryptUnprotectData if decrypt else crypt.CryptProtectData
    src = Blob(len(data), ctypes.cast(ctypes.c_char_p(data), ctypes.c_void_p))
    dest = Blob()
    if not fn(ctypes.byref(src), None, None, None, None, 1, ctypes.byref(dest)):
        raise OSError('DPAPI')
    try:
        return ctypes.string_at(dest.data, dest.size)
    finally:
        ctypes.windll.kernel32.LocalFree(ctypes.c_void_p(dest.data))


LOCAL = dict(baseUrl=academic.DEFAULT_BASE_URL, model=academic.DEFAULT_MODEL, apiKey='')
SCHEMA = '''
CREATE TABLE IF NOT EXISTS auto_added(task_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS analysis (
    account TEXT, grp TEXT, mid TEXT, result TEXT,
    PRIMARY KEY(account, grp, mid));
CREATE TABLE IF NOT EXISTS analysis_state (name TEXT PRIMARY KEY, value BLOB);
'''


def identity(m):
    return m['accountAlias'], m['groupAlias'], m['id']


class Batch:
    def __init__(self, server):
        self.server = server
        self.lock = threading.Lock()
        self.stop = threading.Event()
        self.progress = {}
        self.images = {}
        self.agent_lock = threading.Lock()
        self.agent_pending = None

    def paused(self, db):
        return db.execute("SELECT 1 FROM analysis_state WHERE name='paused'").fetchone() is not None

    def connect(self):
        db = academic._connect(self.server.academic_db_path)
        db.executescript(SCHEMA + study.SCHEMA)
        return db

    def remember_groups(self, records):
        with closing(self.connect()) as db:
            table = memory.table(db)
            for r in records:
                if r.get('accountAlias') and r.get('groupAlias'):
                    memory.group(db,(r['accountAlias'],r['groupAlias']),r.get('groupName',''),table)

    def group_metadata(self, db, table, pair):
        """Resolve a previously registered group's (kind, course) for extra messages.

        QQ-synced groups are already in ``groups`` from ``synced_notices``.  A
        plugin such as WeChat registers its group name through
        ``remember_groups`` first; this lets ``run`` give those messages the
        same course/grade context without changing the QQ flow.
        """
        term = table.get('firstMonday','')
        try:
            row = db.execute('SELECT kind,course FROM study_groups '
                             'WHERE term=? AND account=? AND grp=?',
                             (term,*pair)).fetchone()
        except Exception:
            return '其他群',''
        if not row:
            return '其他群',''
        kind = str(row['kind'] or '')
        if kind.startswith('指定'):
            kind = kind[2:]
        return kind, str(row['course'] or '')

    def config(self):
        with closing(self.connect()) as db:
            row = db.execute("SELECT value FROM analysis_state WHERE name='config'").fetchone()
            if not row:
                return LOCAL
            try:
                return json.loads(protect(row[0], True))
            except (AttributeError, OSError, ValueError):
                raise academic._ApiError('config_unavailable') from None

    def model_selected(self):
        with closing(self.connect()) as db:
            row = db.execute("SELECT value FROM analysis_state WHERE name='setup_model'").fetchone()
        if not row:
            return False
        try:
            return row[0]=='remote' and bool(self.config()['apiKey'])
        except academic._ApiError:
            return False

    def configure(self, body, setup=False):
        config = {k: body.get(k, '') for k in LOCAL}
        if not all(isinstance(v, str) for v in config.values()):
            return {'error': 'invalid_config'}
        config = {k: v.strip() for k, v in config.items()}
        if not config['model'] or not config['baseUrl']:
            return {'error': 'invalid_config'}
        academic._model_target(config)
        if llama_wrapper.is_default_local_config(config) and (setup or self.server.llama_supervisor is None):
            return {'error':'model_required'}
        if config != LOCAL:
            if body.get('consent') is not True:
                return {'error': 'consent_required'}
            if not config['apiKey']:
                current = self.config()
                if config['baseUrl'] != current['baseUrl'] or not current['apiKey']:
                    return {'error': 'invalid_api_key'}
                config['apiKey'] = current['apiKey']
            url,model,key = academic._model_target(config)
            payload = dict(model=model,stream=False,response_format={'type':'json_object'},
                           messages=[dict(role='user',content='仅返回 JSON 对象 {"ok":true}')])
            if url.startswith('https://api.deepseek.com/'):
                payload['thinking'] = {'type':'disabled'}
            reply = academic._parse_model_content(academic._post_json(url,payload,key))
            if reply.get('ok') is not True:
                return {'error':'model_bad_response'}
        with closing(self.connect()) as db, db:
            if setup:
                db.execute("REPLACE INTO analysis_state VALUES('setup_model',?)",
                           ('remote',))
            if config == LOCAL:
                db.execute("DELETE FROM analysis_state WHERE name='config'")
            else:
                secret = protect(json.dumps(config).encode())
                db.execute("REPLACE INTO analysis_state VALUES('config',?)", (secret,))
        return {'saved': True}

    def status(self):
        with closing(self.connect()) as db:
            pause = db.execute("SELECT value FROM analysis_state WHERE name='paused'").fetchone()
            progress = json.loads(pause[0]) if pause and not self.lock.locked() else self.progress
            added = [dict(r) for r in db.execute(
                "SELECT t.id,t.title,t.course,t.deadline,t.requirements FROM tasks t JOIN auto_added a ON a.task_id=t.id "
                "LEFT JOIN placements p ON p.task_id=t.id WHERE version=1 AND COALESCE(p.done,0)=0 ORDER BY t.id DESC")]
            pending = [dict(json.loads(row[1]), key=row[0]) for row in db.execute(
                f'SELECT rowid,result FROM analysis a WHERE result IS NOT NULL AND {questions.UNSAVED} ORDER BY rowid')]
            pending, reference = questions.classify(pending,study.term(db))
            context = study.context(db)
            if context:
                reports = {p["draft"].get("course") for p in pending if "实验报告" in p["draft"].get("title","")}
                context["questions"] = [c for c in context["questions"] if c not in reports]
                hints = study.report_hints(db,getattr(self.server,'qq_service',None),context['questions'],context['term'])
                today = datetime.now(academic.BEIJING).date().isoformat()
                context['hints'] = {course:detail+('，已过期，确认后仅归档' if due[:10]<today else '，确认后自动填入') if due else detail
                                    for course,(_,due,detail) in hints.items()}
        try:
            config = self.config()
        except academic._ApiError:
            config = dict(baseUrl='', model='', apiKey='')
        return dict(progress, running=self.lock.locked(), paused=bool(pause), pending=pending, reference=reference, added=added, study=context, images=self.images,
                    baseUrl=config['baseUrl'], model=config['model'], hasKey=bool(config['apiKey']))

    def handle(self, action, body):
        try:
            if action == 'status':
                return self.status()
            if action == 'answer':
                return questions.answer(self, body)
            if action == 'undo-auto':
                with closing(self.connect()) as db, db:
                    removed = db.execute('DELETE FROM tasks WHERE id=? AND version=1 '
                        'AND id IN (SELECT task_id FROM auto_added) '
                        'AND NOT EXISTS (SELECT 1 FROM placements WHERE task_id=tasks.id AND done=1)', (body['id'],))
                    return {'ok': True} if removed.rowcount else {'error': 'version_conflict'}
            if action == 'ignore':
                with closing(self.connect()) as db, db:
                    db.execute('UPDATE analysis SET result=NULL WHERE rowid=?', (body['key'],))
                return {'ignored': True}
            if action == 'pause':
                with closing(self.connect()) as db, db:
                    db.execute("INSERT OR IGNORE INTO analysis_state VALUES('paused',?)", (json.dumps(self.progress),))
                return {'paused': True}
            if not self.lock.acquire(False):
                return {'error': 'batch_busy'}
            started = False
            try:
                if action == 'study':
                    return study.answer(self,body)
                if action in ('configure','setup-model'):
                    return self.configure(body,setup=action=='setup-model')
                extra = body.get('messages', [])
                if not isinstance(extra, list):
                    return {'error': 'invalid_message'}
                messages = [academic._message_from(m) for m in extra]
                with closing(self.connect()) as db, db:
                    if action == 'resume':
                        db.execute("DELETE FROM analysis_state WHERE name='paused'")
                    elif self.paused(db):
                        return {'error': 'batch_paused'}
                self.start(messages)
                started = True
                return {'started': True}
            finally:
                if not started:
                    self.lock.release()
        except academic._ApiError as exc:
            return {'error': exc.code}
        except Exception:
            return {'error': 'storage_error'}

    def start(self, messages):
        self.progress = dict(done=0, failed=0, total=0)
        threading.Thread(target=self.run, args=(messages,), daemon=True).start()

    def synced_notices(self,db,table,only=None):
        labels, messages = {}, []
        for entry in self.server.qq_service.bootstrap()['packages']:
            pack = entry['package']
            pair = pack['accountAlias'],pack['groupAlias']
            labels[pair] = entry.get('record',{}).get('groupName','')
            messages.extend(academic._message_from(dict(m,accountAlias=pair[0],groupAlias=pair[1]))
                            for m in pack['messages'])
        import wechat_import
        for record in wechat_import.saved(db):
            first = record['messages'][0]
            labels[(first['accountAlias'],first['groupAlias'])] = record['name']
            messages.extend(academic._message_from(m) for m in record['messages'])
        if only:
            labels = {p:name for p,name in labels.items() if p==only}
            messages = [m for m in messages if identity(m)[:2]==only]
        if not only:
            self.group_labels = labels
        by_group = {p:[] for p in labels}
        for m in messages:
            by_group[identity(m)[:2]].append(m)
        groups = {pair:memory.group(db,pair,name,table,by_group[pair]) for pair,name in labels.items()}
        adjustments.reconcile(self,db,table,groups,labels,messages)
        return groups,messages

    def extract_block(self,db,rows,block,config,course,table,kind,nearby=None):
        import agent
        import agent_context
        stop=lambda: self.stop.is_set() or self.paused(db)
        term=table.get('firstMonday','')
        pair=identity(block[0])[:2]
        session=None
        if not term or nearby is not None:
            context=memory.relevant(db,pair,table,kind,course,block)
            memory.add_nearby(context,nearby or {},block)
        else:
            ref=academic._beijing_reference(block[-1]['sentAt'])[:10]
            session=agent.Session(db,'',ref)
            session.check_replacement=any(replacement.candidate(m['text']) for m in block)
            context=dict(groupType=kind,semesterCourses=session.names,aliases=session.aliases,
                         student=session.table.get('profile') or {})
            window=memory.agent_window(rows,block)
            if window:
                context['window']=window
            before=min(float(m['sentAt']) for m in block)
            earlier=list(agent_context.prior(rows,pair,before,term))
            session.history_course=course if kind=='课程群' else ''
            def lookup(keyword):
                self.progress['searches']=self.progress.get('searches',0)+1
                return agent_context.search(earlier,pair,before,term,keyword,session.aliases,session.history_course)
            if earlier:
                session.lookup=lookup
            if course and len(block)<=6:
                evidence=block
                if len(block)==1 and earlier:
                    recent=sorted((m for m in earlier if before-float(m['sentAt'])<=1800),
                                  key=lambda m:float(m['sentAt']))
                    if recent:
                        # Verify against full local evidence independently of the clipped window.
                        images=[m for m in recent[:-1] if m['id'].startswith('ocr-')]
                        evidence=images[-4:]+recent[-1:]+block
                source=agent.notice_context(session,evidence,course)
                if source.get('condition') or source.get('verifiedSlot'):
                    context['verified']=source.get('condition') or source['verifiedSlot']
                    course=source['course']
        events=inbox.extract(block,config,course,term,context,stopped=stop,session=session)
        verified=context.get('verified',{})
        if verified.get('start'):
            slot={k:verified[k] for k in ('date','start','end')}
            if not any(len(block)-1 in event['ids'] for event in events):
                events.append(dict(ids=[len(block)-1],kind='lab',course=course,title='实验课 · '+slot['date'],
                                   requirements=f"已核对原通知与课表，第{slot['start']}–{slot['end']}节。",high=True))
            for event in events:
                if event.get('kind')=='lab' and len(block)-1 in event['ids'] and event.get('course')==course:
                    event.update(deadline=slot['date'],location=verified['location'],verifiedSlot=slot)
        if session and session.check_replacement and not stop():
            events=replacement.process(db,block,events,session.names,course,getattr(self,'group_labels',{}).get(pair,''))
        return events

    def run(self, messages):
        try:
            if self.stop.is_set():
                return
            config = self.config()
            with closing(self.connect()) as db:
                table = memory.table(db)
                groups,synced = self.synced_notices(db,table)
                messages.extend(synced)
                for message in messages:
                    pair = identity(message)[:2]
                    if pair not in groups:
                        groups[pair] = self.group_metadata(db, table, pair)
                seen = set(map(tuple, db.execute('SELECT account,grp,mid FROM analysis UNION '
                                                'SELECT account_alias,group_alias,message_id FROM history')))
                source = {identity(m): m for m in messages}
                unique = {key:m for key,m in source.items() if key not in seen}
                self.progress.update(total=len(unique),done=0,failed=0)
                for key,m in list(unique.items()):
                    if self.stop.is_set() or self.paused(db):
                        return
                    if memory.file_only(m['text']):
                        with db:
                            db.execute('INSERT OR IGNORE INTO analysis VALUES(?,?,?,NULL)',key)
                    elif inbox.scheduled_labs(self,m,table,groups.get(key[:2],('',''))[1]):
                        questions.organize(self)
                    else:
                        continue
                    del unique[key]
                    self.progress['done'] += 1
                if unique and llama_wrapper.is_default_local_config(config):
                    if self.server.llama_supervisor is None:
                        self.progress.update(problem='model_required',failed=len(unique))
                        return
                    ready, code = self.server.llama_supervisor.ensure_started()
                    if not ready:
                        self.progress.update(problem=code or 'local_model_unavailable', failed=len(unique))
                        return
                if unique and config['baseUrl'].rstrip('/') == 'https://api.deepseek.com':
                    legacy = not table.get('firstMonday') or db.execute("SELECT 1 FROM analysis_state WHERE name='legacy_extract'").fetchone()
                    nearby = memory.neighbors(source.values()) if legacy else None
                    grouped = {}
                    for key, msg in sorted(unique.items(), key=lambda pair:float(pair[1]['sentAt'])):
                        grouped.setdefault(key[:2], []).append(msg)
                    for pair, group in grouped.items():
                        if self.stop.is_set() or self.paused(db):
                            return
                        kind,course = groups.get(pair,('其他群',''))
                        blocks = list(memory.blocks(group))
                        kept = {identity(m) for block in blocks for m in block}
                        skipped = [identity(m) for m in group if identity(m) not in kept]
                        with db:
                            db.executemany('INSERT OR IGNORE INTO analysis VALUES(?,?,?,NULL)', skipped)
                        self.progress['done'] += len(skipped)
                        for block in blocks:
                            if self.stop.is_set() or self.paused(db):
                                return
                            try:
                                events = self.extract_block(db,source.values(),block,config,course,table,kind,nearby)
                                inbox.apply(self,block,events)
                                questions.organize(self)
                                self.progress['done'] += len(block)
                            except academic._ApiError as exc:
                                self.progress.update(problem=exc.code, failed=self.progress['failed']+len(block))
                                if exc.code == 'model_auth':
                                    return
                    return
                nearby = memory.neighbors(source.values()) if unique else {}
                for m in sorted(unique.values(), key=lambda x: float(x['sentAt'])):
                    if self.stop.is_set() or self.paused(db):
                        return
                    pair = identity(m)[:2]
                    kind,course = groups.get(pair,('其他群',''))
                    context = memory.relevant(db,pair,table,kind,course,[m])
                    memory.add_nearby(context,nearby,[m])
                    if table.get('firstMonday'):
                        context['firstMonday'] = table['firstMonday']
                    result = academic.handle('extract', dict(message=m, config=config,context=context), self.server.academic_db_path)
                    if 'error' in result:
                        self.progress['failed'] += 1
                        self.progress['problem'] = result['error']
                        if result['error'] in ('model_http', 'model_auth', 'model_redirect', 'model_network'):
                            self.progress['failed'] = self.progress['total'] - self.progress['done']
                            break
                        continue
                    payload = None
                    if result['draft']['kind'] != 'other':
                        payload = json.dumps(dict(result, message=dict(m, sentAt=int(m['sentAt']))))
                    with db:
                        db.execute('INSERT OR IGNORE INTO analysis VALUES(?,?,?,?)', (*identity(m), payload))
                    if payload:
                        questions.organize(self)
                    self.progress['done'] += 1
        except academic._ApiError as exc:
            self.progress['problem'] = exc.code
        except Exception:
            self.progress['problem'] = 'storage_error'
        finally:
            try:
                with closing(self.connect()) as db, db:
                    db.execute("UPDATE analysis_state SET value=? WHERE name='paused'",(json.dumps(self.progress),))
            except Exception:
                self.progress['problem'] = 'storage_error'
            self.lock.release()

    def tick(self, now):
        if not self.lock.acquire(False):
            return
        try:
            day = (now - timedelta(hours=20)).date().isoformat()
            with closing(self.connect()) as db, db:
                row = db.execute("SELECT value FROM analysis_state WHERE name='day'").fetchone()
                if row and row[0] >= day:
                    self.lock.release()
                    return
                if self.paused(db):
                    self.lock.release()
                    return
                db.execute("REPLACE INTO analysis_state VALUES('day',?)", (day,))
            self.start([])
        except Exception:
            self.progress['problem'] = 'storage_error'
            self.lock.release()

    def schedule(self):
        try:
            questions.organize(self)
            with closing(self.connect()) as db:
                self.synced_notices(db,memory.table(db))
        except Exception:
            self.progress['problem'] = 'storage_error'
        while not self.stop.is_set():
            self.tick(datetime.now(academic.BEIJING))
            self.stop.wait(60)
