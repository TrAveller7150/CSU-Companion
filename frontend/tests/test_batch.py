import json
import os
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import Mock, patch

import batch


class BatchTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.server = Mock(academic_db_path=Path(folder.name) / 'test.db')
        self.server.llama_supervisor.ensure_started.return_value = True, None
        message = dict(id='a', sentAt=1700000000, text='test')
        self.server.qq_service.bootstrap.return_value = {'packages': [
            {'package': dict(accountAlias='a', groupAlias=group, messages=[message, message])}
            for group in ('g1', 'g2')]}
        self.b = batch.Batch(self.server)

    def wait(self, target=None):
        target = target or self.b
        self.assertTrue(target.lock.acquire(timeout=4))
        target.lock.release()

    @patch('academic.handle')
    def test_retry_and_ignore(self, model):
        model.side_effect = [{'draft': {'kind': 'other'}}, {'error': 'model_invalid'},
                             {'draft': {'kind': 'exam'}}]
        for expected in [2, 1, 0]:
            self.b.handle('run', {})
            self.wait()
            self.assertEqual(self.b.progress['total'], expected)
        self.assertEqual(model.call_count, 3)
        restored = batch.Batch(self.server)
        item, = restored.status()['pending']
        restored.handle('ignore', {'key': item['key']})
        self.assertEqual(restored.status()['pending'], [])

    @patch('academic.handle', return_value={'draft': {'kind': 'other'}})
    def test_daily(self, model):
        for hour in (11, 12, 20, 21):
            self.b.tick(datetime(2026, 12, 22, hour))
            self.wait()
        self.assertEqual(self.server.qq_service.bootstrap.call_count, 2)
        self.assertEqual(model.call_count, 2)

    @patch('academic.handle')
    def test_pause_resume_persistent(self, model):
        calls = []

        def effect(action, body, path):
            calls.append(body['message']['groupAlias'])
            if len(calls) == 1:
                self.assertTrue(self.b.handle('pause', {})['paused'])
                state = self.b.status()
                self.assertTrue(state['paused'])
                self.assertTrue(state['running'])
                self.assertEqual(self.b.handle('resume', {})['error'], 'batch_busy')
                self.assertTrue(self.b.status()['paused'])
            return {'draft': {'kind': 'other'}}

        model.side_effect = effect
        self.assertTrue(self.b.handle('run', {})['started'])
        self.wait()
        self.assertEqual(model.call_count, 1)
        state = self.b.status()
        self.assertTrue(state['paused'])
        self.assertFalse(state['running'])
        self.assertEqual((state['done'], state['total']), (1, 2))
        restored = batch.Batch(self.server)
        state = restored.status()
        self.assertTrue(state['paused'])
        self.assertEqual((state['done'], state['total']), (1, 2))
        self.assertEqual(restored.handle('run', {})['error'], 'batch_paused')
        bootstraps = self.server.qq_service.bootstrap.call_count
        restored.tick(datetime(2026, 12, 22, 20))
        self.assertEqual(self.server.qq_service.bootstrap.call_count, bootstraps)
        self.assertFalse(restored.lock.locked())
        self.assertTrue(restored.handle('resume', {})['started'])
        self.wait(restored)
        self.assertEqual(model.call_count, 2)
        state = restored.status()
        self.assertFalse(state['paused'])
        self.assertEqual((state['done'], state['total']), (1, 1))
        self.assertFalse(batch.Batch(self.server).status()['paused'])

    @patch('inbox.extract')
    def test_pause_between_chunks(self, extract):
        paused = []

        def effect(*args, **kwargs):
            if not paused:
                paused.append(True)
                self.assertTrue(self.b.handle('pause', {})['paused'])
            return []

        extract.side_effect = effect
        with patch.object(self.b, 'config', return_value=dict(batch.LOCAL, baseUrl='https://api.deepseek.com')):
            self.assertTrue(self.b.handle('run', {})['started'])
            self.wait()
            self.assertEqual(extract.call_count, 1)
            state = self.b.status()
            self.assertTrue(state['paused'])
            self.assertEqual((state['done'], state['total']), (1, 2))
            self.assertTrue(self.b.handle('resume', {})['started'])
            self.wait()
            self.assertEqual(extract.call_count, 2)
            state = self.b.status()
            self.assertFalse(state['paused'])
            self.assertEqual((state['done'], state['total']), (1, 1))

    def test_pause_without_run_persists(self):
        self.assertTrue(self.b.handle('pause', {})['paused'])
        restored = batch.Batch(self.server)
        self.assertTrue(restored.status()['paused'])
        self.assertEqual(restored.handle('run', {})['error'], 'batch_paused')

    def test_busy_and_invalid(self):
        with self.b.lock:
            self.assertEqual(self.b.handle('run', {})['error'], 'batch_busy')
        self.assertEqual(self.b.handle('run', {'messages': [None]})['error'], 'invalid_message')
        self.assertFalse(self.b.lock.locked())

    def test_configure_validates_and_keeps_old_config(self):
        old = dict(baseUrl='https://api.deepseek.com', model='old-model', apiKey='old-key')
        reply = {'choices': [{'message': {'content': '{"ok":true}'}}]}
        with patch('batch.protect', side_effect=lambda data, *_: data), \
                patch('academic._post_json', return_value=reply) as post:
            self.assertTrue(self.b.handle('configure', dict(old, consent=True))['saved'])
            url, payload, key = post.call_args.args
            self.assertEqual((url, key), (old['baseUrl'] + '/chat/completions', old['apiKey']))
            self.assertEqual(payload['model'], old['model'])
            self.assertFalse(payload['stream'])
            self.assertEqual(payload['response_format'], {'type': 'json_object'})
            self.assertEqual(payload['thinking'], {'type': 'disabled'})
            self.assertNotIn(old['apiKey'], json.dumps(payload))

            post.side_effect = batch.academic._ApiError('model_auth')
            result = self.b.handle('configure', dict(old, model='new-model', consent=True))
            self.assertEqual(result['error'], 'model_auth')
            self.assertEqual(post.call_args.args[2], old['apiKey'])
            self.assertEqual(self.b.config(), old)

            result = self.b.handle('configure', dict(old, apiKey='new-key', consent=True))
            self.assertEqual(result['error'], 'model_auth')
            self.assertEqual(self.b.config(), old)

            calls = post.call_count
            self.assertTrue(self.b.handle('configure', batch.LOCAL)['saved'])
            self.assertEqual(post.call_count, calls)

    @unittest.skipUnless(os.name == 'nt', 'Windows DPAPI')
    @patch('academic._post_json', return_value={'choices': [{'message': {'content': '{"ok":true}'}}]})
    def test_secret(self, post):
        cfg = dict(baseUrl='https://example.org', model='demo', apiKey='private-test-key')
        self.assertEqual(self.b.handle('configure', cfg)['error'], 'consent_required')
        self.assertTrue(self.b.handle('configure', dict(cfg, consent=True))['saved'])
        self.assertEqual(batch.Batch(self.server).config(), cfg)
        self.assertNotIn('private-test-key', str(self.b.status()))
        self.assertNotIn(b'private-test-key', self.server.academic_db_path.read_bytes())
        self.assertEqual(self.b.handle('configure', dict(cfg, consent=True, baseUrl='https://another.org', apiKey=''))['error'], 'invalid_api_key')
        self.b.handle('configure', batch.LOCAL)
        self.assertEqual(post.call_count, 1)
        self.assertEqual(self.b.config(), batch.LOCAL)
