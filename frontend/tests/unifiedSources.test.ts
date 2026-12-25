import { expect, it } from 'vitest';
import { createEmptyWorkspace, deriveSources, filterAndSortMessages, savedMessages } from '../src/domain/workspace';

it('群名、消息 ID 相同的 QQ 与微信分别计数，全部来源按时间混排', () => {
  const wx = savedMessages([{ accountAlias:'a', groupAlias:'g', name:'课程群',
    messages:[{id:'1', sentAt:1700000002, text:'实验通知'}] }]);
  const qq = { ...wx[0], platform:'qq' as const, key:'qq1', sourceKey:'["qq","a","g"]', sentAt:1700000001 };
  const state = { ...createEmptyWorkspace(), messages:[qq, ...wx] };
  const sources = deriveSources(state);
  expect(sources.map(s => [s.platform,s.messageCount])).toEqual([['wechat',1],['qq',1]]);
  expect(filterAndSortMessages(state.messages, 'all', '实验').map(m => m.platform)).toEqual(['wechat','qq']);
  expect(filterAndSortMessages(state.messages, sources[0].key, '')).toEqual(wx);
  expect(filterAndSortMessages(state.messages, 'all', '微信 课程群 2023-11-15 实验', new Map([[wx[0].sourceKey,'课程群']]))).toEqual(wx);
  expect(wx[0].key).not.toEqual(qq.key);
});
