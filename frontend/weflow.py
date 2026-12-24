"""Read one explicitly granted conversation via WeFlow Lite's local integration API."""
import hashlib
import json
from contextlib import closing
from http.client import HTTPConnection


def query(port, token, params):
    if type(port) is not int or not 1<=port<=65535 or not token:
        raise ValueError('缺少本机端口或 WeFlow 授权')
    with closing(HTTPConnection('127.0.0.1',port,timeout=20)) as client:
        body = json.dumps(dict(operation='messages.list',input=params))
        client.request('POST','/v1/query',body,{'Authorization':'Bearer '+token,'Content-Type':'application/json'})
        response = client.getresponse()
        if response.status!=200:
            raise ValueError(f'WeFlow 请求未成功（HTTP {response.status}）')
        result = json.loads(response.read(1024*1024+1))
        if result.get('schema')!='weflow-lite.integration.result.v1' or result.get('operation')!='messages.list':
            raise ValueError('无法识别 WeFlow 接口响应')
        return result['data']


def read(port, token, conversation, start_ms, end_ms):
    if not conversation or not 0<start_ms<=end_ms:
        raise ValueError('需要指定群和时间范围')
    params = dict(conversationId=conversation,startTimeUnixMs=start_ms,endTimeUnixMs=end_ms,limit=100)
    group = 'wx-'+hashlib.sha256(conversation.encode()).hexdigest()[:20]
    rows, cursors = {}, set()
    while True:
        data = query(port,token,params)
        for item in data['items']:
            stamp = int(item['sentAtUnixMs'])
            if item['conversationId']!=conversation or not start_ms<=stamp<=end_ms:
                raise ValueError('微信消息超出请求范围')
            text = item.get('text','').strip()
            if text and item.get('id'):
                mid = hashlib.sha256(str(item['id']).encode()).hexdigest()
                rows[mid] = dict(id=mid,groupAlias=group,accountAlias='wechat',sentAt=stamp//1000,text=text)
        cursor = data.get('nextCursor')
        if not cursor:
            return sorted(rows.values(),key=lambda m:m['sentAt'])
        if cursor in cursors or len(cursors)>=100:
            raise ValueError('微信消息分页异常，请缩小时间范围')
        cursors.add(cursor)
        params['cursor'] = cursor


def main():
    import argparse
    import getpass
    import time

    parser = argparse.ArgumentParser(description='用 WeFlow 的单群授权检查最近七天的微信消息')
    parser.add_argument('port',type=int)
    parser.add_argument('--analyze',action='store_true',help='将最近一个消息批次的正文和时间交给已配置的 DeepSeek 分析，不写入待办')
    args = parser.parse_args()
    conversation = input('WeFlow 已授权的群会话 ID ').strip()
    token = getpass.getpass('WeFlow 应用授权令牌（不保存） ')
    end = int(time.time()*1000)
    rows = read(args.port,token,conversation,end-7*86400000,end)
    print(f'近七天读取到 {len(rows)} 条含正文的消息。')
    if not args.analyze or not rows:
        return

    from types import SimpleNamespace
    import batch
    import inbox
    import launcher
    import memory

    service = batch.Batch(SimpleNamespace(academic_db_path=launcher.default_academic_db_path()))
    config = service.config()
    if config['baseUrl'].rstrip('/')!='https://api.deepseek.com' or not config.get('apiKey'):
        raise ValueError('请先在助手配置 DeepSeek API')
    block = next(reversed(list(memory.blocks(rows))),None)
    if not block:
        return
    with closing(service.connect()) as db:
        table = memory.table(db)
    context = dict(groupType='课程群',semesterCourses=sorted({c['course'] for c in table.get('courses',[])}))
    events = inbox.extract(block,config,'',table.get('firstMonday',''),context)
    print(f'最近一批共 {len(block)} 条消息，识别到 {len(events)} 项。')
    for event in events:
        print(event.get('kind',''),event.get('course',''),event.get('title',''),event.get('deadline',''))


if __name__ == '__main__':
    main()
