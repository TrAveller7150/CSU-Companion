import json
import sys
import types
import unittest
from unittest import mock

import review


class ReviewTests(unittest.TestCase):
    def setUp(self):
        self.calls = []
        self.saved = []
        self.model_error = None
        self.model_result = {'suggestions': []}
        self.tasks = []

        def handle(action, body, server):
            if action == 'plan':
                return {'tasks': [dict(t) for t in self.tasks], 'strategy':'graduate'}
            if action == 'save-plan-task':
                self.saved.append(body)
                for task in self.tasks:
                    if task['id'] == body['id']:
                        task['version'] += 1
                        task['workload'] = body['workload']
                return {'ok': True}
            return {'error': 'unknown_action'}

        def model(server, prompt, data):
            self.calls.append((prompt, data))
            if self.model_error:
                raise self.model_error
            return self.model_result

        fake = types.ModuleType('planner')
        fake.handle, fake.model = handle, model
        patcher = mock.patch.dict(sys.modules, {'planner': fake})
        patcher.start()
        self.addCleanup(patcher.stop)
        self.server = types.SimpleNamespace()

    def task(self, tid, requirements, version=1, **extra):
        value = dict(id=tid, kind='homework', title=f'任务{tid}', course='数据库',
                     deadline='2025-01-01', requirements=requirements, version=version,
                     overdue=False, fallback=False, recommend=True, note='私密备注', message_text='原聊天内容')
        value.update(extra)
        self.tasks.append(value)
        return value

    def test_review_plan_consent_payload_filter_and_validation(self):
        self.assertIn('error', review.handle('review-plan', {}, self.server))
        self.task(1, '逾期内容', overdue=True, recommend=False)
        self.task(2, '兜底内容', fallback=True, recommend=False)
        self.task(7, '仅提醒内容', recommend=False)
        self.task(3, '提交报告 联系13800138000 不少于3000字', version=2)
        self.task(4, '准备演示 需包含数据 来源可靠', workloadLabel='一般')
        self.task(5, '复习第三章 整理错题')
        self.task(6, '不应发送的任务')
        self.model_result = {'suggestions': [
            dict(id=3, quote='不少于3000字', workload='较大', reason='要求较多'),
            dict(id=4, quote='来源可靠', workload='一般', reason='与当前相同'),
            dict(id=5, quote='整理错题', workload='较小', reason='越权', minutes=10),
            dict(id=6, quote='不应发送', workload='较小', reason='不在前三项'),
            dict(id=3, quote='提交报告', workload='较小', reason='重复'),
            dict(id=6, quote='伪造证据', workload='较小', reason='非法'),
        ]}
        result = review.handle('review-plan', {'consent': True}, self.server)
        self.assertEqual(len(self.calls), 1)
        sent = json.dumps(self.calls[0][1], ensure_ascii=False)
        self.assertNotIn('私密备注', sent)
        self.assertNotIn('原聊天内容', sent)
        self.assertNotIn('13800138000', sent)
        items = self.calls[0][1]['tasks']
        self.assertEqual([i['id'] for i in items], [3, 4, 5])
        self.assertTrue(all(set(i) == {'id', 'kind', 'title', 'course', 'deadline', 'requirements'}
                            for i in items))
        self.assertEqual(result, {'suggestions': [dict(
            id=3, version=2, title='任务3', quote='不少于3000字', workload='较大', reason='要求较多')]})

    def test_review_plan_skips_manual_and_handles_model_failure(self):
        self.task(3, '已有人工工作量', workload='较小')
        self.task(4, '准备演示 需包含数据', workloadLabel='一般')
        self.task(5, '复习第三章 整理错题')
        self.task(6, '完成实验报告')
        self.model_result = {'suggestions': [
            dict(id=3, quote='已有人工', workload='较大', reason='不应询问'),
            dict(id=4, quote='需包含数据', workload='较大', reason='可改'),
            dict(id=5, quote='伪造证据内容', workload='较小', reason='伪造'),
            dict(id=6, quote='完成实验报告', workload='极小', reason='合理'),
        ]}
        result = review.handle('review-plan', {'consent': True}, self.server)
        self.assertEqual([i['id'] for i in self.calls[0][1]['tasks']], [4, 5])
        self.assertEqual([i['id'] for i in result['suggestions']], [4])

        class ModelError(Exception):
            code = 'model_http'

        self.model_error = ModelError()
        self.assertEqual(review.handle('review-plan', {'consent': True}, self.server),
                         {'error': 'model_http'})
        self.assertEqual(self.saved, [])

    def test_condition_is_only_a_question(self):
        self.task(7, '仅项目组长提交材料')
        self.model_result = {'suggestions': [dict(id=7,quote='仅项目组长',question='你是本次组长吗？')]}
        item, = review.handle('review-plan',{'consent':True},self.server)['suggestions']
        self.assertIn('组长',item['question'])
        self.assertIn('error',review.handle('accept-review',item,self.server))
        self.assertFalse(self.saved)

    def test_accept_review_saves_and_is_not_asked_again(self):
        self.task(3, '提交报告 不少于3000字', version=2)
        self.task(4, '准备演示 需包含数据')
        self.model_result = {'suggestions': [
            dict(id=3, quote='不少于3000字', workload='较大', reason='要求较多')]}
        suggestion = review.handle('review-plan', {'consent': True}, self.server)['suggestions'][0]
        self.assertIn('error',review.handle('accept-review',dict(suggestion,workload='极大'),self.server))
        accepted = review.handle('accept-review', suggestion, self.server)
        self.assertEqual(accepted, {'ok': True})
        self.assertEqual(len(self.saved), 1)
        self.assertEqual(self.saved[0]['workload'], '较大')
        self.assertIsNone(self.saved[0]['minutes'])
        self.assertEqual(self.saved[0]['version'], 2)
        self.assertEqual(self.tasks[0]['version'], 3)

        self.model_result = {'suggestions': [
            dict(id=3, quote='不少于3000字', workload='较大', reason='重复')]}
        review.handle('review-plan', {'consent': True}, self.server)
        self.assertEqual([i['id'] for i in self.calls[-1][1]['tasks']], [4])
        self.assertNotIn(3, [i['id'] for i in self.calls[-1][1]['tasks']])

    def test_accept_review_rejects_stale_or_invalid_selection(self):
        self.task(3, '提交报告 不少于3000字', version=2)
        base = dict(id=3, version=2, quote='不少于3000字', workload='较大')
        self.assertIn('error', review.handle('accept-review', dict(base, version=1), self.server))
        self.assertIn('error', review.handle('accept-review', dict(base, quote='伪造证据'), self.server))
        self.assertIn('error', review.handle('accept-review', dict(base, workload='超重'), self.server))
        self.assertEqual(self.saved, [])


if __name__ == '__main__':
    unittest.main()
