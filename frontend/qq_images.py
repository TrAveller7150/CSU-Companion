"""Keep QQ image recognition outside the model-bound message package."""
import base64
import hashlib
import json
import re
import threading
from contextlib import closing
from datetime import datetime, date
from pathlib import Path

import academic
import qq_sync
import screenshots
import study
import timetable


class ImageClient(qq_sync.OneBotClient):
    ALLOWED_ACTIONS = {'get_image'}


def read(name, service):
    client = ImageClient(service.onebot_port, timeout=8)
    result = client.call('get_image', {'file':name}, service._resolve_token())
    path = Path(result['file'])
    if not path.is_absolute() or str(path).startswith('\\\\') or path.suffix.lower() not in ('.jpg','.jpeg','.png'):
        raise ValueError()
    if not path.is_file() or path.stat().st_size > 6*1024*1024:
        raise ValueError()
    result = screenshots.recognize(base64.b64encode(path.read_bytes()).decode())
    if result.get('error') == 'empty_text':
        return ''
    return result['text']


def review(db, names, key, sent, text):
    compact = re.sub(r'\s+','',text)
    if '实验报告' in compact and re.search('提交|上交|截止|交齐',compact):
        kind, title = 'homework','提交实验报告'
    elif re.search('实验课|上机课|上实验',compact) and re.search(r'周|节|[：:]\d\d',compact):
        kind, title = 'lab','实验课安排'
    else:
        return None
    courses = {v for k,v in names.items() if k and k in compact}
    course = courses.pop() if len(courses)==1 else ''
    deadline = ''
    match = re.search(r'(\d{1,2})月(\d{1,2})日[）)]?(?:前(?:提交|上交|交齐)|截止)',compact)
    if kind=='homework' and match:
        ref = datetime.fromtimestamp(sent,academic.BEIJING).date()
        month,day = map(int,match.groups())
        try:
            due = date(ref.year + (ref.month==12 and month==1),month,day)
            if 0 <= (due-ref).days < 180:
                deadline = due.isoformat()
        except ValueError:
            pass
    if course and deadline and not re.search('更改|延期|取消|调整',compact) and db.execute(
            "SELECT 1 FROM tasks WHERE course=? AND kind='homework' AND title LIKE '%实验报告%' AND deadline=?",
            (course,deadline)).fetchone():
        return None
    draft = academic._normalize_draft(dict(course=course,kind=kind,title=title,deadline=deadline,
        requirements=match.group(0) if match and deadline else ''))
    if course and deadline:
        for row in db.execute("SELECT result FROM analysis WHERE account=? AND grp=? AND mid LIKE 'ocr-%' AND result IS NOT NULL",key[:2]):
            if json.loads(row[0])['draft']==draft:
                return None
    message = dict(accountAlias=key[0],groupAlias=key[1],id=key[2],sentAt=sent,text=text)
    return json.dumps(dict(message=message,draft=draft,matches=[],question='群截图中有学业通知，请核对课程和时间'))


_lock = threading.Lock()


def scan(batch,account,group,images,service):
    with _lock, closing(batch.connect()) as db:
        stats = batch.images = dict(total=len(images),done=0,failed=0)
        table = timetable._timetable(batch.server.academic_db_path)
        names = {c['course']:c['course'] for c in table['courses']}
        names.update(study.aliases(db))
        for name,sent in images.items():
            if batch.stop.is_set():
                return
            key = (account,group,'ocr-'+hashlib.sha256(name.encode()).hexdigest())
            if not db.execute('SELECT 1 FROM analysis WHERE account=? AND grp=? AND mid=?',key).fetchone():
                try:
                    text = read(name,service)
                    payload = review(db,names,key,sent,text)
                    with db:
                        db.execute('INSERT OR IGNORE INTO analysis VALUES(?,?,?,?)',(*key,payload))
                except (qq_sync.SyncError,OSError,KeyError,ValueError,TypeError):
                    stats['failed'] += 1
            stats['done'] += 1


def start(batch, account, group, images):
    def process():
        import questions
        scan(batch,account,group,images,batch.server.qq_service)
        questions.organize(batch)
    threading.Thread(target=process,daemon=True).start()
