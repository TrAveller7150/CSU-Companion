import { describe, expect, it } from 'vitest';
import {
  analyzeWeChat,
  loadWeChatGroups,
  loadWeChatOverview,
  loadWeChatStatus,
  makeCustomDateRange,
  refreshWeChatGroups,
  saveWeChatSelection,
  syncWeChat,
  weChatErrorText,
  WECHAT_API_VERSION,
  type WeChatFetch,
} from '../src/data/wechatSync';

function groupPayload(overrides: Record<string, unknown> = {}) {
  return {
    id: 'g1@chatroom',
    name: '合成课程群',
    selected: true,
    lastSyncAt: 1798167847,
    messageCount: 119,
    newCount: 119,
    changedCount: 0,
    byType: { text: 27, announcement: 2, image: 6 },
    projectableCount: 29,
    lastMessageAt: 1797818929,
    lastRange: {
      start: '2026-09-26T10:19:25+08:00',
      end_exclusive: '2026-12-25T10:19:25+08:00',
      start_epoch: 1790389165,
      end_epoch_exclusive: 1798165165,
    },
    ...overrides,
  };
}

function statusPayload() {
  return {
    ok: true,
    apiVersion: WECHAT_API_VERSION,
    plugin: { name: 'wechat', title: '微信本地消息', version: '1.0.0' },
    available: true,
    code: 'ready',
    message: '微信本地数据可用',
    hint: '',
    busy: false,
    accountAlias: 'wechat-local',
    selectedGroupIds: ['g1@chatroom'],
    selectedGroups: [{ id: 'g1@chatroom', name: '合成课程群' }],
    syncedGroups: [groupPayload()],
    defaults: { days: 30, media: false, types: ['text', 'announcement'] },
    ffmpeg: true,
    autoPoll: {
      enabled: true, intervalSeconds: 60, running: true,
      lastCheckAt: 1798167847, lastSuccessAt: 1798167847, lastError: '',
      lastStatus: 'unchanged', lastNew: 0, lastGroups: 1, nextCheckAt: 1798167907,
    },
  };
}

function syncPayload() {
  return {
    ok: true,
    apiVersion: WECHAT_API_VERSION,
    range: {
      start: '2026-09-26T10:19:25+08:00',
      endExclusive: '2026-12-25T10:19:25+08:00',
      startEpoch: 1790389165,
      endEpochExclusive: 1798165165,
    },
    groups: [{
      groupId: 'g1@chatroom',
      groupName: '合成课程群',
      exported: 119,
      new: 119,
      changed: 0,
      appended: 119,
      byType: { text: 27, announcement: 2, image: 6 },
      projectableCount: 29,
      earliest: '2026-09-28T13:59:43+08:00',
      latest: '2026-12-21T10:08:49+08:00',
      mediaDecoded: 6,
      ocrTextCount: 1,
      lastSyncAt: 1798167847,
      range: {
        start: '2026-09-26T10:19:25+08:00',
        end_exclusive: '2026-12-25T10:19:25+08:00',
        start_epoch: 1790389165,
        end_epoch_exclusive: 1798165165,
      },
    }],
    errors: [],
    totalExported: 119,
    totalNew: 119,
    totalChanged: 0,
    selectedGroupIds: ['g1@chatroom'],
    types: ['announcement', 'text'],
    analyze: {
      ok: true,
      apiVersion: WECHAT_API_VERSION,
      started: true,
      submitted: 29,
      groups: [{ groupId: 'g1@chatroom', groupName: '合成课程群', projected: 29 }],
      types: ['announcement', 'text'],
      batch: { started: true },
    },
  };
}

function overviewPayload(online = true) {
  return {
    ok: true,
    apiVersion: WECHAT_API_VERSION,
    online,
    code: online ? 'ready' : 'wechat_not_running',
    message: online ? '微信本地数据可用' : '未检测到运行中的微信 4.x',
    hint: online ? '' : '请先登录电脑微信并保持运行。',
    account: online ? { id: 'wechat-local', alias: 'wechat-local', nickname: '本机微信' } : null,
    groups: online ? [{
      groupId: 'g1@chatroom', groupName: '合成课程群', alias: 'g1@chatroom',
      selected: true, synced: true, messageCount: 119, projectableCount: 29,
      lastSyncAt: 1798167847, lastMessageAt: 1797818929,
    }] : [],
    synced: [{
      id: 'g1@chatroom', groupId: 'g1@chatroom', groupAlias: 'g1@chatroom',
      accountAlias: 'wechat-local', name: '合成课程群', messageCount: 119,
      projectableCount: 29, lastSyncAt: 1798167847, lastMessageAt: 1797818929,
      range: {
        start: '2026-09-26T10:19:25+08:00', end_exclusive: '2026-12-25T10:19:25+08:00',
        start_epoch: 1790389165, end_epoch_exclusive: 1798165165,
      },
      source: 'wechat-local',
    }],
    selectedGroupIds: online ? ['g1@chatroom'] : [],
  };
}

function fakeFetch(
  payload: unknown,
  status = 200,
  capture?: (url: string, init: RequestInit | undefined) => void,
): WeChatFetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    capture?.(String(input), init);
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => (typeof payload === 'string' ? payload : JSON.stringify(payload)),
    } as Response;
  }) as unknown as WeChatFetch;
}

describe('微信插件 API 客户端', () => {
  it('读取 status 并解析完整结构', async () => {
    let url = '';
    let init: RequestInit | undefined;
    const result = await loadWeChatStatus(
      'tok_1',
      fakeFetch(statusPayload(), 200, (input, options) => {
        url = input;
        init = options;
      }),
    );
    expect(url).toBe('/api/tok_1/wechat/status');
    expect(init?.method).toBe('GET');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.plugin.name).toBe('wechat');
    expect(result.data.available).toBe(true);
    expect(result.data.selectedGroupIds).toEqual(['g1@chatroom']);
    expect(result.data.syncedGroups[0].projectableCount).toBe(29);
    expect(result.data.syncedGroups[0].byType.text).toBe(27);
    expect(result.data.ffmpeg).toBe(true);
    expect(result.data.autoPoll).toMatchObject({
      enabled: true, intervalSeconds: 60, lastStatus: 'unchanged', lastGroups: 1,
    });
  });

  it('读取 groups，并正确编码令牌', async () => {
    let url = '';
    const groups = {
      ok: true,
      apiVersion: 1,
      available: true,
      groups: [groupPayload(), groupPayload({ id: 'g2@chatroom', name: '合成第二群', selected: false, lastSyncAt: null, messageCount: 0, newCount: 0, projectableCount: 0, lastMessageAt: null, lastRange: null })],
      selectedGroupIds: ['g1@chatroom'],
    };
    const result = await loadWeChatGroups('a/b', fakeFetch(groups, 200, (input) => { url = input; }));
    expect(url).toBe('/api/a%2Fb/wechat/groups');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.groups).toHaveLength(2);
      expect(result.data.groups[1].lastSyncAt).toBeNull();
    }
  });

  it('读取 QQ 风格 overview：在线群列表、已保存记录与离线回退', async () => {
    let url = '';
    const result = await loadWeChatOverview('tok', fakeFetch(overviewPayload(), 200, (input) => { url = input; }));
    expect(url).toBe('/api/tok/wechat/overview');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.online).toBe(true);
    expect(result.data.account?.id).toBe('wechat-local');
    expect(result.data.groups[0]).toMatchObject({ groupId: 'g1@chatroom', synced: true, projectableCount: 29 });
    expect(result.data.synced[0].name).toBe('合成课程群');
    expect(result.data.synced[0].source).toBe('wechat-local');

    const offline = await loadWeChatOverview('tok', fakeFetch(overviewPayload(false)));
    expect(offline.ok).toBe(true);
    if (offline.ok) {
      expect(offline.data.online).toBe(false);
      expect(offline.data.account).toBeNull();
      expect(offline.data.groups).toEqual([]);
      expect(offline.data.synced).toHaveLength(1); // saved records survive WeChat being closed
      expect(offline.data.hint).toContain('先登录');
    }
  });

  it('刷新与保存选择使用 POST JSON', async () => {
    let refreshUrl = '';
    let refreshInit: RequestInit | undefined;
    const refreshed = await refreshWeChatGroups(
      'tok',
      fakeFetch(
        { ok: true, apiVersion: 1, available: true, groups: [groupPayload()], selectedGroupIds: ['g1@chatroom'] },
        200,
        (url, init) => { refreshUrl = url; refreshInit = init; },
      ),
    );
    expect(refreshed.ok).toBe(true);
    expect(refreshUrl).toBe('/api/tok/wechat/groups/refresh');
    expect(refreshInit?.method).toBe('POST');
    expect(refreshInit?.body).toBe('{}');

    let selectBody = '';
    let selectUrl = '';
    const selected = await saveWeChatSelection(
      'tok',
      ['g1@chatroom'],
      fakeFetch(
        { ok: true, apiVersion: 1, selectedGroupIds: ['g1@chatroom'], selectedGroups: [{ id: 'g1@chatroom', name: '合成课程群' }] },
        200,
        (url, init) => { selectUrl = url; selectBody = String(init?.body); },
      ),
    );
    expect(selected.ok).toBe(true);
    expect(selectUrl).toBe('/api/tok/wechat/selection');
    expect(JSON.parse(selectBody)).toEqual({ groupIds: ['g1@chatroom'] });
  });

  it('同步请求体、返回与嵌套分析结果', async () => {
    let url = '';
    let init: RequestInit | undefined;
    const result = await syncWeChat(
      'tok',
      { groupIds: ['g1@chatroom'], days: 90, media: true, analyze: true, types: ['text', 'announcement'] },
      fakeFetch(syncPayload(), 200, (input, options) => { url = input; init = options; }),
    );
    expect(url).toBe('/api/tok/wechat/sync');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(String(init?.body))).toEqual({
      groupIds: ['g1@chatroom'], days: 90, media: true, analyze: true,
      types: ['text', 'announcement'],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.totalNew).toBe(119);
    expect(result.data.groups[0].mediaDecoded).toBe(6);
    expect(result.data.groups[0].ocrTextCount).toBe(1);
    expect(result.data.analyze?.ok).toBe(true);
    if (result.data.analyze?.ok) {
      expect(result.data.analyze.submitted).toBe(29);
    }
  });

  it('解析嵌套分析失败而不丢失同步结果', async () => {
    const payload = syncPayload();
    payload.analyze = { ok: false, code: 'batch_busy', message: '现有 AI 分析正忙。', hint: '稍后重试。' } as never;
    const result = await syncWeChat('tok', { groupIds: ['g1@chatroom'], analyze: true }, fakeFetch(payload));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.totalNew).toBe(119);
    expect(result.data.analyze).toMatchObject({ ok: false, code: 'batch_busy' });
  });

  it('分析接口返回 no_projectable 时仍是成功响应', async () => {
    const payload = {
      ok: true, apiVersion: 1, started: false, submitted: 0,
      code: 'no_projectable', message: '快照里没有可投影的文本或群公告消息。',
      groups: [{ groupId: 'g1@chatroom', groupName: '合成课程群', projected: 0 }],
      types: ['announcement', 'text'],
    };
    const result = await analyzeWeChat('tok', {}, fakeFetch(payload));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.started).toBe(false);
      expect(result.data.code).toBe('no_projectable');
      expect(result.data.submitted).toBe(0);
    }
  });

  it('错误响应保留 code/message/hint，网络失败有独立错误', async () => {
    const failure = await loadWeChatStatus(
      'tok',
      fakeFetch({ ok: false, apiVersion: 1, code: 'wechat_unavailable', message: '未检测到微信', hint: '请先登录微信。' }, 503),
    );
    expect(failure).toEqual({
      ok: false, code: 'wechat_unavailable', error: '未检测到微信', hint: '请先登录微信。',
    });
    if (!failure.ok) expect(weChatErrorText(failure)).toContain('请先登录微信');

    const network = await loadWeChatStatus(
      'tok',
      (async () => { throw new Error('offline'); }) as unknown as WeChatFetch,
    );
    expect(network).toMatchObject({ ok: false, code: 'network' });
  });

  it('拒绝非 JSON、错误版本和错误字段结构', async () => {
    const notJson = await loadWeChatStatus('tok', fakeFetch('not json'));
    expect(notJson).toMatchObject({ ok: false, code: 'invalid_response' });

    const oldVersion = await loadWeChatStatus('tok', fakeFetch({ ...statusPayload(), apiVersion: 0 }));
    expect(oldVersion).toMatchObject({ ok: false, code: 'invalid_response' });

    const broken = await loadWeChatStatus('tok', fakeFetch({ ...statusPayload(), selectedGroupIds: 'nope' }));
    expect(broken).toMatchObject({ ok: false, code: 'invalid_response' });
  });
});

describe('自定义日期范围', () => {
  it('按北京时间左闭右开转换，并含结束当天', () => {
    const range = makeCustomDateRange('2026-12-01', '2026-12-07');
    expect(range.start).toBe('2026-12-01T00:00:00+08:00');
    expect(range.end).toBe('2026-12-07T16:00:00.000Z');
    expect(Date.parse(range.end)).toBe(Date.parse('2026-12-08T00:00:00+08:00'));
  });

  it('拒绝结束早于开始和非法格式', () => {
    expect(() => makeCustomDateRange('2026-12-07', '2026-12-01')).toThrow(/结束日期/);
    expect(() => makeCustomDateRange('2026/12/01', '2026-12-07')).toThrow(/有效/);
  });
});
