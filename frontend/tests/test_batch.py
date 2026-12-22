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

    def wait(self):
        self.assertTrue(self.b.lock.acquire(timeout=4))
        self.b.lock.release()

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

    def test_busy_and_invalid(self):
        with self.b.lock:
            self.assertEqual(self.b.handle('run', {})['error'], 'batch_busy')
        self.assertEqual(self.b.handle('run', {'messages': [None]})['error'], 'invalid_message')
        self.assertFalse(self.b.lock.locked())

    @unittest.skipUnless(os.name == 'nt', 'Windows DPAPI')
    def test_secret(self):
        cfg = dict(baseUrl='https://example.org', model='demo', apiKey='private-test-key')
        self.assertEqual(self.b.handle('configure', cfg)['error'], 'consent_required')
        self.assertTrue(self.b.handle('configure', dict(cfg, consent=True))['saved'])
        self.assertEqual(batch.Batch(self.server).config(), cfg)
        self.assertNotIn('private-test-key', str(self.b.status()))
        self.assertNotIn(b'private-test-key', self.server.academic_db_path.read_bytes())
        self.assertEqual(self.b.handle('configure', dict(cfg, consent=True, baseUrl='https://another.org', apiKey=''))['error'], 'invalid_api_key')
        self.b.handle('configure', batch.LOCAL)
        self.assertEqual(self.b.config(), batch.LOCAL)
