import { expect, it } from 'vitest';
import { noticeBatches } from '../src/mobile/noticeBatches';

it('紧急通知带同群上文优先，普通消息两分钟合批，不跨群或北京时间日期', () => {
  const t = Date.parse('2026-12-25T00:01:00+08:00');
  const q = { group:'一班', text:'今天上什么课？', time:t };
  const a = { ...q, text:'今天下午实验课', time:t+1000 };
  const batches = noticeBatches([{...q,time:t-90000},q,a,a,{...q,group:'二班'}], t+30000);
  expect(batches.map(b => b.status)).toEqual(['urgent','ready','waiting']);
  expect(batches[0].messages).toEqual([q,a]);
  expect(noticeBatches([q],t+120000)[0].status).toBe('ready');
});
