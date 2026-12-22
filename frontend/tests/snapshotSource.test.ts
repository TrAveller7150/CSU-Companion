import { describe, expect, it } from 'vitest';
import {
  FALLBACK_SNAPSHOT_NAME,
  PRIMARY_SNAPSHOT_NAME,
  SNAPSHOT_KIND,
  buildSnapshotEndpoint,
  describeActiveSource,
  loadLauncherSnapshot,
  parseSnapshotEnvelope,
  readSnapshotTokenFromHash,
} from '../src/data/snapshotSource';

function fakeFetch(status: number, body: string): typeof fetch {
  return (async () => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => body,
  })) as unknown as typeof fetch;
}

const TOKEN = 'a'.repeat(32);

describe('启动器快照令牌与响应解析', () => {
  it('从 URL 片段中读取合法随机令牌', () => {
    expect(readSnapshotTokenFromHash(`#snapshot=${TOKEN}`)).toBe(TOKEN);
    expect(readSnapshotTokenFromHash(`#foo=1&snapshot=${TOKEN}`)).toBe(TOKEN);
    expect(buildSnapshotEndpoint(TOKEN)).toBe(`/__snapshot/${TOKEN}.json`);
  });

  it('拒绝缺失、过短或含非法字符的令牌', () => {
    expect(readSnapshotTokenFromHash('')).toBeNull();
    expect(readSnapshotTokenFromHash('#other=1')).toBeNull();
    expect(readSnapshotTokenFromHash('#snapshot=short')).toBeNull();
    expect(readSnapshotTokenFromHash('#snapshot=bad/token')).toBeNull();
    expect(readSnapshotTokenFromHash('#snapshot=bad.token')).toBeNull();
  });

  it('解析可用快照并原样保留文件文本（含重复字段）', () => {
    const content = '{"version":1,"version":1,"messages":[]}';
    const envelope = parseSnapshotEnvelope(
      JSON.stringify({
        kind: SNAPSHOT_KIND,
        apiVersion: 1,
        available: true,
        source: PRIMARY_SNAPSHOT_NAME,
        fallback: false,
        content,
      }),
    );
    expect(envelope).toEqual({
      kind: SNAPSHOT_KIND,
      apiVersion: 1,
      available: true,
      source: PRIMARY_SNAPSHOT_NAME,
      fallback: false,
      content,
    });
  });

  it('解析缺失与不可用快照响应', () => {
    const missing = parseSnapshotEnvelope(
      JSON.stringify({
        kind: SNAPSHOT_KIND,
        apiVersion: 1,
        available: false,
        source: null,
        fallback: false,
        reason: 'missing',
        checked: [PRIMARY_SNAPSHOT_NAME, FALLBACK_SNAPSHOT_NAME],
      }),
    );
    expect(missing).toMatchObject({
      available: false,
      reason: 'missing',
      source: null,
      checked: [PRIMARY_SNAPSHOT_NAME, FALLBACK_SNAPSHOT_NAME],
    });

    const unreadable = parseSnapshotEnvelope(
      JSON.stringify({
        kind: SNAPSHOT_KIND,
        apiVersion: 1,
        available: false,
        source: PRIMARY_SNAPSHOT_NAME,
        fallback: false,
        reason: 'unreadable',
        checked: [],
      }),
    );
    expect(unreadable).toMatchObject({
      available: false,
      source: PRIMARY_SNAPSHOT_NAME,
      reason: 'unreadable',
    });
  });

  it('拒绝格式错误的接口响应', () => {
    expect(() => parseSnapshotEnvelope('not json')).toThrowError(/无效的 JSON/);
    expect(() => parseSnapshotEnvelope('{"kind":"other"}')).toThrowError(/格式无效/);
    expect(() =>
      parseSnapshotEnvelope(
        JSON.stringify({
          kind: SNAPSHOT_KIND,
          apiVersion: 1,
          available: true,
          source: PRIMARY_SNAPSHOT_NAME,
          fallback: false,
        }),
      ),
    ).toThrowError(/格式无效/);
    expect(() =>
      parseSnapshotEnvelope(
        JSON.stringify({
          kind: SNAPSHOT_KIND,
          apiVersion: 1,
          available: false,
          source: null,
          fallback: false,
          reason: 'other',
          checked: [],
        }),
      ),
    ).toThrowError(/格式无效/);
  });
});

describe('启动器快照加载结果', () => {
  it('可用时返回实际来源与原文文本', async () => {
    const result = await loadLauncherSnapshot(
      TOKEN,
      fakeFetch(
        200,
        JSON.stringify({
          kind: SNAPSHOT_KIND,
          apiVersion: 1,
          available: true,
          source: FALLBACK_SNAPSHOT_NAME,
          fallback: true,
          content: '{"version":1}',
        }),
      ),
    );
    expect(result).toEqual({
      status: 'ready',
      source: FALLBACK_SNAPSHOT_NAME,
      fallback: true,
      text: '{"version":1}',
    });
  });

  it('缺失时返回空态信息', async () => {
    const result = await loadLauncherSnapshot(
      TOKEN,
      fakeFetch(
        200,
        JSON.stringify({
          kind: SNAPSHOT_KIND,
          apiVersion: 1,
          available: false,
          source: null,
          fallback: false,
          reason: 'missing',
          checked: [PRIMARY_SNAPSHOT_NAME, FALLBACK_SNAPSHOT_NAME],
        }),
      ),
    );
    expect(result).toEqual({
      status: 'unavailable',
      checked: [PRIMARY_SNAPSHOT_NAME, FALLBACK_SNAPSHOT_NAME],
    });
  });

  it('文件不可读或过大时返回错误与真实来源', async () => {
    const tooLarge = await loadLauncherSnapshot(
      TOKEN,
      fakeFetch(
        200,
        JSON.stringify({
          kind: SNAPSHOT_KIND,
          apiVersion: 1,
          available: false,
          source: PRIMARY_SNAPSHOT_NAME,
          fallback: false,
          reason: 'too_large',
          checked: [PRIMARY_SNAPSHOT_NAME],
        }),
      ),
    );
    expect(tooLarge).toMatchObject({
      status: 'error',
      source: PRIMARY_SNAPSHOT_NAME,
    });
    if (tooLarge.status === 'error') {
      expect(tooLarge.message).toMatch(/32 MB/);
    }
  });

  it('接口错误或网络不可用时安全降级', async () => {
    const httpError = await loadLauncherSnapshot(TOKEN, fakeFetch(404, 'Not Found'));
    expect(httpError.status).toBe('error');
    if (httpError.status === 'error') {
      expect(httpError.message).toMatch(/HTTP 404/);
    }

    const networkError = await loadLauncherSnapshot(
      TOKEN,
      (async () => {
        throw new Error('offline');
      }) as unknown as typeof fetch,
    );
    expect(networkError.status).toBe('error');
    if (networkError.status === 'error') {
      expect(networkError.source).toBeNull();
      expect(networkError.message).toMatch(/无法连接/);
    }
  });
});

describe('实际来源提示', () => {
  it('明确区分本机快照、回退与空态', () => {
    expect(
      describeActiveSource(
        { phase: 'loaded', source: PRIMARY_SNAPSHOT_NAME, fallback: false },
        [],
        false,
      ),
    ).toBe(`本机快照 · ${PRIMARY_SNAPSHOT_NAME}`);

    expect(
      describeActiveSource(
        { phase: 'loaded', source: FALLBACK_SNAPSHOT_NAME, fallback: true },
        [],
        false,
      ),
    ).toBe(`本机快照 · ${FALLBACK_SNAPSHOT_NAME}（回退）`);

    expect(
      describeActiveSource(
        { phase: 'missing', checked: [PRIMARY_SNAPSHOT_NAME, FALLBACK_SNAPSHOT_NAME] },
        [],
        false,
      ),
    ).toBe('未找到默认快照 · 当前为空态');

    expect(describeActiveSource({ phase: 'none' }, ['a.json'], false)).toBe(
      '手动导入 · a.json',
    );
    expect(describeActiveSource({ phase: 'none' }, [], true)).toMatch(/Tauri/);
  });

  it('同时列出本机快照与手动补导文件', () => {
    expect(
      describeActiveSource(
        { phase: 'loaded', source: PRIMARY_SNAPSHOT_NAME, fallback: false },
        ['extra.json'],
        false,
      ),
    ).toBe(`本机快照 · ${PRIMARY_SNAPSHOT_NAME}；另补导 1 个文件`);
  });
});
