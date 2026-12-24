"""Explicit user-initiated workload review workflow."""
import re

import academic

WORKLOADS = academic.FACTS_ENUMS['workload']
_ALLOWED = {'id', 'quote', 'workload', 'reason'}
_PATTERNS = (
    (re.compile(r'(?<!\d)1[3-9]\d{9}(?!\d)'), '[手机号]'),
    (re.compile(r'(?<!\d)\d{17}[\dXx](?!\d)'), '[证件号]'),
    (re.compile(r'[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}'), '[邮箱]'),
    (re.compile(r'(?i)(?:https?://|www\.)\S+'), '[链接]'),
    (re.compile(r'(?i)(?:密码|验证码|身份证号?|手机号?|微信号?|qq号?|token|api[_-]?key|password)'
                r'\s*[:：=]?\s*[A-Za-z0-9_\-@.]+'), '[敏感]'),
    (re.compile(r'(?<!\d)\d{5,12}(?!\d)'), '[号码]'),
)
PROMPT = ('复核给定任务的工作量档位。只返回JSON：'
          '{"suggestions":[{"id":整数,"quote":"requirements逐字连续片段","workload":"极小|较小|一般|较大|极大","reason":"一句中文理由"}]}。'
          '若发现可能影响本人资格、补救路径或必过风险的条件，可改为输出{"id":整数,"quote":"依据","question":"需要本人核对的问题"}。'
          '只允许建议工作量或提出问题，禁止指定排名或分数。quote必须逐字摘自该任务requirements且至少4字；'
          '每个id最多一条；证据不足或无需修改则不返回该项。')



def _short(text):
    if not isinstance(text, str):
        return ''
    for pattern, repl in _PATTERNS:
        text = pattern.sub(repl, text)
    return text[:300]


def _get_plan(server, planner):
    plan = planner.handle('plan', {}, server)
    if not isinstance(plan, dict) or not isinstance(plan.get('tasks'), list):
        return None, {'error': 'plan_failed'}
    if plan.get('error'):
        return None, {'error': plan['error']}
    return plan, None


def _review_plan(body, server, planner):
    if body.get('consent') is not True:
        return {'error': 'consent_required'}
    plan, error = _get_plan(server, planner)
    if error:
        return error
    visible = [t for t in plan['tasks'] if not t.get('overdue')
               and not (plan.get('strategy')=='graduate' and t.get('fallback'))][:3]
    candidates = [t for t in visible if not t.get('workload') and not t.get('fallback')
                  and len(_short(t.get('requirements')).strip())>=4]
    if not candidates:
        return {'suggestions':[]}
    payload = [dict(id=t.get('id'), kind=t.get('kind', ''), title=_short(t.get('title')),
                    course=_short(t.get('course')), deadline=t.get('deadline', ''),
                    requirements=_short(t.get('requirements')))
               for t in candidates]
    try:
        raw = planner.model(server, PROMPT, {'tasks': payload})
    except Exception as exc:
        return {'error': getattr(exc, 'code', None) or 'model_failed'}
    if not isinstance(raw, dict) or not isinstance(raw.get('suggestions'), list):
        return {'error': 'model_bad_response'}
    by_id = {t.get('id'): t for t in candidates}
    seen, result = set(), []
    for item in raw['suggestions']:
        if not isinstance(item, dict) or set(item) not in (_ALLOWED, {'id','quote','question'}):
            continue
        tid = item.get('id')
        if type(tid) is not int or tid in seen:
            continue
        seen.add(tid)
        task = by_id.get(tid)
        if task is None:
            continue
        quote, workload, reason = item.get('quote'), item.get('workload'), item.get('reason')
        req = task.get('requirements')
        if not isinstance(quote, str) or len(quote.strip()) < 4:
            continue
        quote = quote.strip()
        if not isinstance(req, str) or quote not in req or quote not in _short(req):
            continue
        if 'question' in item:
            question = item['question']
            if isinstance(question,str) and 0 < len(question.strip()) <= 100 and re.search('仅|必|补|限|资格|组长|及格|延期|取消|缺考',quote):
                result.append(dict(id=tid,version=task['version'],title=task['title'],quote=quote,question=question.strip()))
            continue
        if workload not in WORKLOADS or task.get('workloadLabel') == workload:
            continue
        if not isinstance(reason, str) or not reason.strip():
            continue
        result.append(dict(id=tid, version=task.get('version'), title=task.get('title', ''),
                           quote=quote, workload=workload, reason=reason.strip()[:500]))
    return {'suggestions': result}


def _accept_review(body, server, planner):
    tid, version, workload = body.get('id'), body.get('version'), body.get('workload')
    quote = body.get('quote')
    if type(tid) is not int or type(version) is not int or workload not in WORKLOADS or not isinstance(quote, str):
        return {'error': 'invalid_review'}
    quote = quote.strip()
    if len(quote) < 4:
        return {'error': 'invalid_evidence'}
    plan, error = _get_plan(server, planner)
    if error:
        return error
    task = next((t for t in plan['tasks'] if isinstance(t, dict) and t.get('id') == tid), None)
    if task is None or task.get('version') != version:
        return {'error': 'version_conflict'}
    req = task.get('requirements')
    if not isinstance(req, str) or quote not in req or quote not in _short(req):
        return {'error': 'invalid_evidence'}
    if task.get('overdue') or task.get('fallback') or task.get('workload') or task.get('workloadLabel') == workload:
        return {'error': 'invalid_workload'}
    if body not in getattr(server,'review_offers',[]):
        return {'error':'invalid_review'}
    result = planner.handle('save-plan-task', dict(task, workload=workload, minutes=None), server)
    if not isinstance(result, dict):
        return {'error': 'save_failed'}
    return result


def handle(action, body, server):
    import planner
    try:
        if not isinstance(body, dict):
            return {'error': 'invalid_body'}
        if action == 'review-plan':
            result = _review_plan(body, server, planner)
            server.review_offers = [item.copy() for item in result.get('suggestions',[])]
            return result
        if action == 'accept-review':
            return _accept_review(body, server, planner)
        return {'error': 'unknown_action'}
    except Exception as exc:
        return {'error': getattr(exc, 'code', None) or 'review_failed'}
