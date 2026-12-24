import unittest
from unittest.mock import patch

import weflow


class WeFlowTest(unittest.TestCase):
    def test_local_api(self):
        import json
        import threading
        from http.server import BaseHTTPRequestHandler, HTTPServer
        seen = []
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                seen.append((self.path,self.headers.get('Authorization'),body['operation'],body['input']['conversationId']))
                self.send_response(200)
                self.end_headers()
                self.wfile.write(json.dumps(dict(schema='weflow-lite.integration.result.v1',operation='messages.list',
                    data=dict(items=[dict(id='m',conversationId='course',sentAtUnixMs='1798100000000',text='实验')]))).encode())
            def log_message(self,*args):
                pass
        with HTTPServer(('127.0.0.1',0),Handler) as server:
            worker = threading.Thread(target=server.handle_request,daemon=True)
            worker.start()
            rows=weflow.read(server.server_port,'test','course',1798090000000,1798110000000)
            worker.join(2)
        self.assertEqual(seen,[('/v1/query','Bearer test','messages.list','course')])
        self.assertEqual(rows[0]['text'],'实验')

    @patch('weflow.query')
    def test_pages(self,query):
        msg = dict(id='1',conversationId='course',sentAtUnixMs='1798100000000',text='实验课',senderId='private')
        query.side_effect = [dict(items=[msg],nextCursor='page2'),dict(items=[msg,dict(msg,id='2')])]
        rows = weflow.read(1234,'test','course',1798090000000,1798110000000)
        self.assertEqual(len(rows),2)
        self.assertEqual(rows[0]['sentAt'],1798100000)
        self.assertNotIn('private',str(rows))
        self.assertEqual(query.call_args.args[2]['cursor'],'page2')

    @patch('weflow.query')
    def test_scope(self,query):
        for change in [dict(conversationId='another'),dict(sentAtUnixMs='1798120000000')]:
            msg = dict(id='1',conversationId='course',sentAtUnixMs='1798100000000',text='实验课')
            query.return_value=dict(items=[dict(msg,**change)])
            with self.assertRaises(ValueError):
                weflow.read(1234,'test','course',1798090000000,1798110000000)

    @patch('weflow.query',return_value=dict(items=[],nextCursor='same'))
    def test_repeated_cursor(self,query):
        with self.assertRaises(ValueError):
            weflow.read(1234,'test','course',1798090000000,1798110000000)
