import { describe, expect, it } from 'vitest';
import {
  createEmptyWorkspace,
  deriveCoverage,
  deriveSources,
  deriveStats,
  filterAndSortMessages,
  getCandidatesForMessage,
  importQQFiles,
  ImportBatchError,
  setManualCandidate,
  toggleManualCandidate,
} from '../src/domain/workspace';
import type { WorkspaceState } from '../src/domain/types';
import { BASE_END, BASE_EXPORTED_AT, BASE_START, idFor, makeTestPackage } from './fixtures';

function packageFile(
  fileName: string,
  packageValue: Record<string, unknown>,
): { fileName: string; text: string } {
  return { fileName, text: JSON.stringify(packageValue) };
}

function stateWithDemo(): WorkspaceState {
  const outcome = importQQFiles(createEmptyWorkspace(), [
    packageFile('demo.json', makeTestPackage()),
  ]);
  return outcome.state;
}

describe('多文件原子导入与会话状态', () => {
  it('导入合法文件并派生基础信息', () => {
    const outcome = importQQFiles(createEmptyWorkspace(), [
      packageFile('demo.json', makeTestPackage()),
    ]);
    expect(outcome.summary).toEqual({
      files: 1,
      added: 1,
      duplicates: 0,
      newMessageKeys: [outcome.state.messages[0].key],
      totalPackages: 1,
    });
    expect(outcome.state.messages).toHaveLength(1);
    expect(outcome.state.messages[0]).toMatchObject({
      platform: 'qq',
      accountAlias: 'demo',
      groupAlias: 'SOA',
      id: idFor(1),
      sentAt: BASE_START,
      text: '第三次实验周四提交📚',
      sourceFiles: ['demo.json'],
    });
    expect(deriveCoverage(outcome.state)).toEqual({
      packageCount: 1,
      start: BASE_START,
      endExclusive: BASE_END,
      exportedAt: BASE_EXPORTED_AT,
      coverage: 'unverified',
    });
  });

  it('重复导入相同内容去重，不重复生成消息', () => {
    const first = importQQFiles(createEmptyWorkspace(), [
      packageFile('demo.json', makeTestPackage()),
    ]);
    const second = importQQFiles(first.state, [packageFile('demo.json', makeTestPackage())]);
    expect(second.summary.added).toBe(0);
    expect(second.summary.duplicates).toBe(1);
    expect(second.state.messages).toHaveLength(1);
    expect(second.state.packages).toHaveLength(2);
    expect(second.state.messages[0].sourceFiles).toEqual(['demo.json']);
  });

  it('支持同来源群重叠范围补导并合并补导文件记录', () => {
    const first = importQQFiles(createEmptyWorkspace(), [
      packageFile(
        'a.json',
        makeTestPackage({
          messages: [{ id: idFor(1), sentAt: BASE_START, text: '第三次实验周四提交📚' }],
        }),
      ),
    ]);
    const second = importQQFiles(first.state, [
      packageFile(
        'b.json',
        makeTestPackage({
          start: BASE_START,
          endExclusive: BASE_START + 120,
          messages: [
            { id: idFor(1), sentAt: BASE_START, text: '第三次实验周四提交📚' },
            { id: idFor(2), sentAt: BASE_START + 90, text: '新增补导消息' },
          ],
        }),
      ),
    ]);
    expect(second.summary.added).toBe(1);
    expect(second.summary.duplicates).toBe(1);
    expect(second.state.messages).toHaveLength(2);
    const duplicate = second.state.messages.find((message) => message.id === idFor(1));
    expect(duplicate?.sourceFiles).toEqual(['a.json', 'b.json']);
    const newMessage = second.state.messages.find((message) => message.id === idFor(2));
    expect(newMessage?.sourceFiles).toEqual(['b.json']);
    expect(deriveSources(second.state)).toEqual([
      {
        key: deriveSources(second.state)[0].key,
        platform: 'qq',
        accountAlias: 'demo',
        groupAlias: 'SOA',
        messageCount: 2,
        start: BASE_START,
        endExclusive: BASE_START + 120,
      },
    ]);
  });

  it('同标识时间或原文不一致时整批冲突回滚', () => {
    const initial = stateWithDemo();
    const conflictFile = packageFile(
      'conflict.json',
      makeTestPackage({
        start: BASE_START,
        endExclusive: BASE_START + 120,
        messages: [
          { id: idFor(1), sentAt: BASE_START, text: '被篡改的原文' },
          { id: idFor(2), sentAt: BASE_START + 60, text: '冲突批次中的新消息' },
        ],
      }),
    );
    let error: unknown;
    try {
      importQQFiles(initial, [conflictFile]);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ImportBatchError);
    expect((error as ImportBatchError).kind).toBe('conflict');
    expect((error as ImportBatchError).issues[0].fileName).toBe('conflict.json');
    expect((error as ImportBatchError).issues[0].message).toMatch(/不一致/);
    expect(initial.messages).toHaveLength(1);
    expect(initial.messages[0].text).toBe('第三次实验周四提交📚');
    expect(initial.packages).toHaveLength(1);
  });

  it('同一批内两个新文件冲突同样整批回滚', () => {
    const first = packageFile(
      'one.json',
      makeTestPackage({
        messages: [{ id: idFor(7), sentAt: BASE_START, text: '同标识一' }],
      }),
    );
    const second = packageFile(
      'two.json',
      makeTestPackage({
        messages: [{ id: idFor(7), sentAt: BASE_START, text: '同标识二' }],
      }),
    );
    const initial = createEmptyWorkspace();
    expect(() => importQQFiles(initial, [first, second])).toThrowError(ImportBatchError);
    expect(initial.messages).toEqual([]);
    expect(initial.packages).toEqual([]);
  });

  it('批量中任一文件校验失败则全部不导入，并返回逐文件错误', () => {
    const initial = createEmptyWorkspace();
    const good = packageFile(
      'good.json',
      makeTestPackage({
        messages: [{ id: idFor(9), sentAt: BASE_START, text: '合法文件' }],
      }),
    );
    const badSyntax = { fileName: 'bad-syntax.json', text: '{not json' };
    const badProtocol = packageFile('bad-protocol.json', makeTestPackage({ coverage: 'verified' }));
    let error: unknown;
    try {
      importQQFiles(initial, [good, badSyntax, badProtocol]);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ImportBatchError);
    expect((error as ImportBatchError).kind).toBe('validation');
    expect((error as ImportBatchError).issues.map((issue) => issue.fileName)).toEqual([
      'bad-syntax.json',
      'bad-protocol.json',
    ]);
    expect((error as ImportBatchError).issues[1].message).toMatch(/coverage=unverified/);
    expect(initial.messages).toEqual([]);
    expect(initial.packages).toEqual([]);
  });

  it('同标识在不同来源群中互不冲突', () => {
    const outcome = importQQFiles(createEmptyWorkspace(), [
      packageFile('a.json', makeTestPackage({ accountAlias: 'acc-a', groupAlias: 'SOA' })),
      packageFile('b.json', makeTestPackage({ accountAlias: 'acc-b', groupAlias: 'SOA' })),
    ]);
    expect(outcome.summary.added).toBe(2);
    expect(outcome.state.messages).toHaveLength(2);
    expect(outcome.state.messages[0].key).not.toBe(outcome.state.messages[1].key);
    expect(deriveSources(outcome.state)).toHaveLength(2);
  });

  it('空消息包仍计为来源群并保留空态数据范围', () => {
    const outcome = importQQFiles(createEmptyWorkspace(), [
      packageFile('empty.json', makeTestPackage({ messages: [] })),
    ]);
    expect(outcome.state.messages).toHaveLength(0);
    expect(outcome.summary.added).toBe(0);
    expect(deriveSources(outcome.state)).toHaveLength(1);
    expect(deriveSources(outcome.state)[0].messageCount).toBe(0);
    expect(deriveCoverage(outcome.state).packageCount).toBe(1);
  });

  it('覆盖时间范围与最近导出时间取全部文件并集', () => {
    const first = importQQFiles(createEmptyWorkspace(), [
      packageFile('a.json', makeTestPackage()),
    ]);
    const second = importQQFiles(first.state, [
      packageFile(
        'b.json',
        makeTestPackage({
          accountAlias: 'another',
          start: BASE_START - 100,
          endExclusive: BASE_START + 300,
          exportedAt: BASE_EXPORTED_AT + 100,
          messages: [],
        }),
      ),
    ]);
    expect(deriveCoverage(second.state)).toEqual({
      packageCount: 2,
      start: BASE_START - 100,
      endExclusive: BASE_START + 300,
      exportedAt: BASE_EXPORTED_AT + 100,
      coverage: 'unverified',
    });
  });
});

describe('统计、候选与筛选', () => {
  it('统计规则候选与人工候选，并支持手工标记/取消', () => {
    const state = stateWithDemo();
    const messageKey = state.messages[0].key;
    expect(deriveStats(state)).toEqual({
      messageCount: 1,
      sourceCount: 1,
      ruleCandidateCount: 1,
      manualCandidateCount: 0,
    });
    expect(getCandidatesForMessage(state.messages[0], state.manualCandidateKeys)).toHaveLength(1);

    const marked = toggleManualCandidate(state, messageKey);
    expect(marked).not.toBe(state);
    expect(marked.manualCandidateKeys).toEqual([messageKey]);
    expect(deriveStats(marked).manualCandidateCount).toBe(1);
    const candidates = getCandidatesForMessage(marked.messages[0], marked.manualCandidateKeys);
    expect(candidates.map((candidate) => `${candidate.source}:${candidate.kind}`)).toEqual([
      'rule:homework',
      'manual:manual',
    ]);

    const unmarked = toggleManualCandidate(marked, messageKey);
    expect(unmarked.manualCandidateKeys).toEqual([]);
    expect(deriveStats(unmarked).manualCandidateCount).toBe(0);

    expect(setManualCandidate(state, messageKey, false)).toBe(state);
    expect(setManualCandidate(state, 'missing-key', true)).toBe(state);
  });

  it('补导后保留已有手工候选标记', () => {
    const initial = stateWithDemo();
    const marked = toggleManualCandidate(initial, initial.messages[0].key);
    const outcome = importQQFiles(marked, [
      packageFile(
        'more.json',
        makeTestPackage({
          messages: [{ id: idFor(5), sentAt: BASE_START + 30, text: '新消息' }],
        }),
      ),
    ]);
    expect(outcome.state.manualCandidateKeys).toEqual([initial.messages[0].key]);
    expect(deriveStats(outcome.state)).toMatchObject({
      messageCount: 2,
      ruleCandidateCount: 1,
      manualCandidateCount: 1,
    });
  });

  it('同时命中作业与考试规则时统计两条候选', () => {
    const outcome = importQQFiles(createEmptyWorkspace(), [
      packageFile(
        'rules.json',
        makeTestPackage({
          messages: [
            { id: idFor(1), sentAt: BASE_START, text: '明天考试，记得提交报告' },
            { id: idFor(2), sentAt: BASE_START + 1, text: '改到下周' },
          ],
        }),
      ),
    ]);
    const stats = deriveStats(outcome.state);
    expect(stats.ruleCandidateCount).toBe(3);
  });

  it('按来源群筛选、忽略大小写搜索并倒序排序', () => {
    const outcome = importQQFiles(createEmptyWorkspace(), [
      packageFile(
        'a.json',
        makeTestPackage({
          start: 100,
          endExclusive: 500,
          exportedAt: 600,
          messages: [
            { id: idFor(1), sentAt: 300, text: 'Alpha 实验报告' },
            { id: idFor(4), sentAt: 200, text: 'alpha 通知' },
            { id: idFor(2), sentAt: 200, text: 'Beta 报告' },
            { id: idFor(3), sentAt: 100, text: 'Gamma 消息' },
          ],
        }),
      ),
      packageFile(
        'b.json',
        makeTestPackage({
          accountAlias: 'other',
          groupAlias: 'OTHER',
          start: 100,
          endExclusive: 500,
          exportedAt: 600,
          messages: [{ id: idFor(9), sentAt: 250, text: 'Other 报告' }],
        }),
      ),
    ]);
    const all = filterAndSortMessages(outcome.state.messages, 'all', '');
    expect(all.map((message) => message.sentAt)).toEqual([300, 250, 200, 200, 100]);
    expect(all.slice(2, 4).map((message) => message.id)).toEqual([idFor(2), idFor(4)]);

    const searched = filterAndSortMessages(outcome.state.messages, 'all', '  ALPHA  ');
    expect(searched.map((message) => message.id)).toEqual([idFor(1), idFor(4)]);

    const report = filterAndSortMessages(outcome.state.messages, 'all', '报告');
    expect(report.map((message) => message.id)).toEqual([idFor(1), idFor(9), idFor(2)]);

    const otherSource = deriveSources(outcome.state).find((source) => source.groupAlias === 'OTHER');
    expect(otherSource).toBeDefined();
    const scoped = filterAndSortMessages(
      outcome.state.messages,
      otherSource?.key ?? '',
      '报告',
    );
    expect(scoped.map((message) => message.id)).toEqual([idFor(9)]);

    expect(filterAndSortMessages(outcome.state.messages, 'all', '不存在')).toEqual([]);
    expect(filterAndSortMessages(outcome.state.messages, 'unknown-source', '')).toEqual([]);
  });
});

it('按最新发言排序，合并在线时间与本地消息，空群排末尾', () => {
  const {state} = importQQFiles(createEmptyWorkspace(), [
    packageFile('empty', makeTestPackage({groupAlias:'empty',messages:[]})),
    packageFile('older', makeTestPackage()),
    packageFile('newer', makeTestPackage({groupAlias:'newer', messages:[{id:idFor(2),sentAt:BASE_START+2,text:'hi'}]})),
  ]);
  expect(deriveSources(state).map(s => s.groupAlias)).toEqual(['newer', 'SOA', 'empty']);
  const times = new Map([[state.messages[0].sourceKey, BASE_START+10]]);
  expect(deriveSources(state, times)[0].groupAlias).toBe('SOA');
});
