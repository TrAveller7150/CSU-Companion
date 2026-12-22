"""Daily and on-demand analysis of synced QQ messages."""
import ctypes
import json
import threading
from contextlib import closing
from datetime import datetime, timedelta

import academic
import llama_wrapper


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
CREATE TABLE IF NOT EXISTS analysis (
    account TEXT, grp TEXT, mid TEXT, result TEXT,
    PRIMARY KEY(account, grp, mid));
CREATE TABLE IF NOT EXISTS analysis_state (name TEXT PRIMARY KEY, value BLOB);
'''
UNSAVED = '''NOT EXISTS (SELECT 1 FROM history h WHERE h.account_alias=a.account
    AND h.group_alias=a.grp AND h.message_id=a.mid)'''


def identity(m):
    return m['accountAlias'], m['groupAlias'], m['id']


class Batch:
    def __init__(self, server):
        self.server = server
        self.lock = threading.Lock()
        self.stop = threading.Event()
        self.progress = {}

    def connect(self):
        db = academic._connect(self.server.academic_db_path)
        db.executescript(SCHEMA)
        return db

    def config(self):
        with closing(self.connect()) as db:
            row = db.execute("SELECT value FROM analysis_state WHERE name='config'").fetchone()
            if not row:
                return LOCAL
            try:
                return json.loads(protect(row[0], True))
            except (AttributeError, OSError, ValueError):
                raise academic._ApiError('config_unavailable') from None

    def configure(self, body):
        config = {k: body.get(k, '') for k in LOCAL}
        if not all(isinstance(v, str) for v in config.values()):
            return {'error': 'invalid_config'}
        config = {k: v.strip() for k, v in config.items()}
        if not config['model'] or not config['baseUrl']:
            return {'error': 'invalid_config'}
        academic._model_target(config)
        if config != LOCAL:
            if body.get('consent') is not True:
                return {'error': 'consent_required'}
            if not config['apiKey']:
                current = self.config()
                if config['baseUrl'] != current['baseUrl'] or not current['apiKey']:
                    return {'error': 'invalid_api_key'}
                config['apiKey'] = current['apiKey']
        with closing(self.connect()) as db, db:
            if config == LOCAL:
                db.execute("DELETE FROM analysis_state WHERE name='config'")
            else:
                secret = protect(json.dumps(config).encode())
                db.execute("REPLACE INTO analysis_state VALUES('config',?)", (secret,))
        return {'saved': True}

    def status(self):
        with closing(self.connect()) as db:
            pending = [dict(json.loads(row[1]), key=row[0]) for row in db.execute(
                f'SELECT rowid,result FROM analysis a WHERE result IS NOT NULL AND {UNSAVED} ORDER BY rowid')]
        try:
            config = self.config()
        except academic._ApiError:
            config = dict(baseUrl='', model='', apiKey='')
        return dict(self.progress, running=self.lock.locked(), pending=pending,
                    baseUrl=config['baseUrl'], model=config['model'], hasKey=bool(config['apiKey']))

    def handle(self, action, body):
        try:
            if action == 'status':
                return self.status()
            if action == 'ignore':
                with closing(self.connect()) as db, db:
                    db.execute('UPDATE analysis SET result=NULL WHERE rowid=?', (body['key'],))
                return {'ignored': True}
            if not self.lock.acquire(False):
                return {'error': 'batch_busy'}
            started = False
            try:
                if action == 'configure':
                    return self.configure(body)
                extra = body.get('messages', [])
                if not isinstance(extra, list):
                    return {'error': 'invalid_message'}
                messages = [academic._message_from(m) for m in extra]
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

    def run(self, messages):
        try:
            config = self.config()
            for entry in self.server.qq_service.bootstrap()['packages']:
                pack = entry['package']
                for m in pack['messages']:
                    messages.append(academic._message_from(dict(m, accountAlias=pack['accountAlias'],
                                                                 groupAlias=pack['groupAlias'])))
            with closing(self.connect()) as db:
                seen = set(map(tuple, db.execute('SELECT account,grp,mid FROM analysis UNION '
                                                'SELECT account_alias,group_alias,message_id FROM history')))
                unique = {identity(m): m for m in messages if identity(m) not in seen}
                self.progress['total'] = len(unique)
                if unique and llama_wrapper.is_default_local_config(config):
                    ready, code = self.server.llama_supervisor.ensure_started()
                    if not ready:
                        self.progress.update(problem=code or 'local_model_unavailable', failed=len(unique))
                        return
                for m in sorted(unique.values(), key=lambda x: float(x['sentAt'])):
                    if self.stop.is_set():
                        return
                    result = academic.handle('extract', dict(message=m, config=config), self.server.academic_db_path)
                    if 'error' in result:
                        self.progress['failed'] += 1
                        self.progress['problem'] = result['error']
                        if result['error'] in ('model_http', 'model_auth', 'model_redirect', 'model_network'):
                            self.progress['failed'] = len(unique) - self.progress['done']
                            break
                        continue
                    payload = None
                    if result['draft']['kind'] != 'other':
                        payload = json.dumps(dict(result, message=dict(m, sentAt=int(m['sentAt']))))
                    with db:
                        db.execute('INSERT OR IGNORE INTO analysis VALUES(?,?,?,?)', (*identity(m), payload))
                    self.progress['done'] += 1
        except academic._ApiError as exc:
            self.progress['problem'] = exc.code
        except Exception:
            self.progress['problem'] = 'storage_error'
        finally:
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
                db.execute("REPLACE INTO analysis_state VALUES('day',?)", (day,))
            self.start([])
        except Exception:
            self.progress['problem'] = 'storage_error'
            self.lock.release()

    def schedule(self):
        while not self.stop.is_set():
            self.tick(datetime.now(academic.BEIJING))
            self.stop.wait(60)
