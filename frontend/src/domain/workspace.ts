/**
 * 会话内多文件补导、去重、原子错误、来源/统计派生、筛选与候选标记。
 * 纯函数实现，不读写浏览器存储，也不发起网络请求。
 */

import { localDayKey } from '../lib/format';
import { parseQqPackageText } from './qq';
import { createManualCandidate, detectCandidates } from './rules';
import type {
  CandidateItem,
  Coverage,
  LoadedPackage,
  MessageRecord,
  QqPackage,
  QqMessage,
  SourceGroup,
  WorkspaceState,
} from './types';

export interface ImportFile {
  fileName: string;
  text: string;
}

export interface ImportIssue {
  fileName: string;
  message: string;
}

export interface ImportSummary {
  files: number;
  added: number;
  duplicates: number;
  newMessageKeys: string[];
  totalPackages: number;
}

export interface ImportOutcome {
  state: WorkspaceState;
  summary: ImportSummary;
}

export type ImportErrorKind = 'validation' | 'conflict';

export class ImportBatchError extends Error {
  readonly kind: ImportErrorKind;
  readonly issues: ImportIssue[];

  constructor(kind: ImportErrorKind, issues: ImportIssue[]) {
    const first = issues[0];
    super(first ? first.message : '导入失败');
    this.name = 'ImportBatchError';
    this.kind = kind;
    this.issues = issues;
  }
}

export interface CoverageSummary {
  packageCount: number;
  start: number | null;
  endExclusive: number | null;
  exportedAt: number | null;
  coverage: Coverage;
}

export interface WorkspaceStats {
  messageCount: number;
  sourceCount: number;
  ruleCandidateCount: number;
  manualCandidateCount: number;
}

export function createEmptyWorkspace(): WorkspaceState {
  return { messages: [], packages: [], manualCandidateKeys: [] };
}

export function buildSourceKey(platform: string, accountAlias: string, groupAlias: string): string {
  return JSON.stringify([platform, accountAlias, groupAlias]);
}

function buildMessageKey(
  platform: string,
  accountAlias: string,
  groupAlias: string,
  id: string,
): string {
  return JSON.stringify([platform, accountAlias, groupAlias, id]);
}

/**
 * 原子导入一批本机文件：
 * 1. 所有文件先严格解析校验；任一失败则整批不写入；
 * 2. 同一来源群、同一消息标识且时间/原文一致则去重并记录补导文件；
 * 3. 同一标识时间或原文不一致则判定冲突，整批不写入。
 */
export function importQQFiles(state: WorkspaceState, files: readonly ImportFile[]): ImportOutcome {
  if (files.length === 0) {
    throw new ImportBatchError('validation', [{ fileName: '', message: '未选择任何文件' }]);
  }

  const parsed: Array<{ fileName: string; package: QqPackage }> = [];
  const validationIssues: ImportIssue[] = [];
  for (const file of files) {
    try {
      parsed.push({ fileName: file.fileName, package: parseQqPackageText(file.text) });
    } catch (error) {
      validationIssues.push({
        fileName: file.fileName,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  if (validationIssues.length > 0) {
    throw new ImportBatchError('validation', validationIssues);
  }

  const working = new Map<string, MessageRecord>();
  for (const message of state.messages) {
    working.set(message.key, message);
  }
  const addedKeys: string[] = [];
  const conflictIssues: ImportIssue[] = [];
  let duplicates = 0;

  for (const file of parsed) {
    const pkg = file.package;
    const sourceKey = buildSourceKey(pkg.platform, pkg.accountAlias, pkg.groupAlias);
    for (const message of pkg.messages) {
      const key = buildMessageKey(pkg.platform, pkg.accountAlias, pkg.groupAlias, message.id);
      const existing = working.get(key);
      if (existing) {
        if (existing.sentAt !== message.sentAt || existing.text !== message.text) {
          conflictIssues.push({
            fileName: file.fileName,
            message: `消息 ${message.id.slice(0, 12)}… 与已载入的同标识消息时间或原文不一致`,
          });
          continue;
        }
        duplicates += 1;
        if (!existing.sourceFiles.includes(file.fileName)) {
          working.set(key, {
            ...existing,
            sourceFiles: [...existing.sourceFiles, file.fileName],
          });
        }
        continue;
      }
      const record: MessageRecord = {
        key,
        platform: pkg.platform,
        accountAlias: pkg.accountAlias,
        groupAlias: pkg.groupAlias,
        sourceKey,
        id: message.id,
        sentAt: message.sentAt,
        text: message.text,
        sourceFiles: [file.fileName],
      };
      working.set(key, record);
      addedKeys.push(key);
    }
  }

  if (conflictIssues.length > 0) {
    throw new ImportBatchError('conflict', conflictIssues);
  }

  const packages: LoadedPackage[] = [
    ...state.packages,
    ...parsed.map((file) => ({ fileName: file.fileName, package: file.package })),
  ];
  const nextState: WorkspaceState = {
    messages: Array.from(working.values()),
    packages,
    manualCandidateKeys: [...state.manualCandidateKeys],
  };

  return {
    state: nextState,
    summary: {
      files: parsed.length,
      added: addedKeys.length,
      duplicates,
      newMessageKeys: addedKeys,
      totalPackages: packages.length,
    },
  };
}

/** 从已载入的包派生来源群；按最近发言降序，时间相同保留首次出现顺序。 */
export interface SavedGroup {
  accountAlias: string;
  groupAlias: string;
  name: string;
  messages: QqMessage[];
}

export function savedMessages(groups: SavedGroup[]): MessageRecord[] {
  return groups.flatMap(({accountAlias, groupAlias, messages}) => {
    const sourceKey = buildSourceKey('wechat', accountAlias, groupAlias);
    return messages.map(m => ({
      ...m, accountAlias, groupAlias, sourceKey, platform: 'wechat' as const,
      key: buildMessageKey('wechat', accountAlias, groupAlias, m.id), sourceFiles: [],
    }));
  });
}

export function deriveSources(state: WorkspaceState, recent?: ReadonlyMap<string, number>): SourceGroup[] {
  const latest = new Map(recent);
  const groups = new Map<string, SourceGroup>();
  for (const loaded of state.packages) {
    const pkg = loaded.package;
    const key = buildSourceKey(pkg.platform, pkg.accountAlias, pkg.groupAlias);
    const existing = groups.get(key);
    if (!existing) {
      groups.set(key, {
        key,
        platform: pkg.platform,
        accountAlias: pkg.accountAlias,
        groupAlias: pkg.groupAlias,
        messageCount: 0,
        start: pkg.start,
        endExclusive: pkg.endExclusive,
      });
    } else {
      existing.start = Math.min(existing.start, pkg.start);
      existing.endExclusive = Math.max(existing.endExclusive, pkg.endExclusive);
    }
  }
  for (const message of state.messages) {
    const { sourceKey, platform, accountAlias, groupAlias, sentAt } = message;
    const group = groups.get(sourceKey) ?? {
      key: sourceKey, platform, accountAlias, groupAlias, messageCount: 0, start: sentAt, endExclusive: sentAt + 1,
    };
    group.messageCount += 1;
    group.start = Math.min(group.start, sentAt);
    group.endExclusive = Math.max(group.endExclusive, sentAt + 1);
    groups.set(sourceKey, group);
    latest.set(sourceKey, Math.max(latest.get(sourceKey) ?? 0, sentAt));
  }
  return Array.from(groups.values()).sort((a, b) => (latest.get(b.key) ?? 0) - (latest.get(a.key) ?? 0));
}

/** 汇总全部已载入文件的覆盖时段与导出时间；覆盖状态始终为 unverified。 */
export function deriveCoverage(state: WorkspaceState): CoverageSummary {
  if (state.packages.length === 0) {
    return {
      packageCount: 0,
      start: null,
      endExclusive: null,
      exportedAt: null,
      coverage: 'unverified',
    };
  }
  let start = Number.POSITIVE_INFINITY;
  let endExclusive = 0;
  let exportedAt = 0;
  for (const loaded of state.packages) {
    const pkg = loaded.package;
    start = Math.min(start, pkg.start);
    endExclusive = Math.max(endExclusive, pkg.endExclusive);
    exportedAt = Math.max(exportedAt, pkg.exportedAt);
  }
  return {
    packageCount: state.packages.length,
    start,
    endExclusive,
    exportedAt,
    coverage: 'unverified',
  };
}

export function deriveStats(
  state: WorkspaceState,
  sources: readonly SourceGroup[] = deriveSources(state),
): WorkspaceStats {
  let ruleCandidateCount = 0;
  for (const message of state.messages) {
    ruleCandidateCount += detectCandidates(message.text, message.sentAt).length;
  }
  const existingKeys = new Set(state.messages.map((message) => message.key));
  const manualCandidateCount = state.manualCandidateKeys.filter((key) => existingKeys.has(key)).length;
  return {
    messageCount: state.messages.length,
    sourceCount: sources.length,
    ruleCandidateCount,
    manualCandidateCount,
  };
}

/** 某条消息当前的规则候选与（若已标记）人工候选。 */
export function getCandidatesForMessage(
  message: MessageRecord,
  manualCandidateKeys: readonly string[],
): CandidateItem[] {
  const list: CandidateItem[] = detectCandidates(message.text, message.sentAt);
  if (manualCandidateKeys.includes(message.key)) {
    list.push(createManualCandidate(message.text, message.sentAt));
  }
  return list;
}

export function setManualCandidate(
  state: WorkspaceState,
  messageKey: string,
  marked: boolean,
): WorkspaceState {
  if (!state.messages.some((message) => message.key === messageKey)) {
    return state;
  }
  const exists = state.manualCandidateKeys.includes(messageKey);
  if (exists === marked) {
    return state;
  }
  const manualCandidateKeys = marked
    ? [...state.manualCandidateKeys, messageKey]
    : state.manualCandidateKeys.filter((key) => key !== messageKey);
  return { ...state, manualCandidateKeys };
}

export function toggleManualCandidate(state: WorkspaceState, messageKey: string): WorkspaceState {
  const exists = state.manualCandidateKeys.includes(messageKey);
  return setManualCandidate(state, messageKey, !exists);
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function compareMessagesDescending(left: MessageRecord, right: MessageRecord): number {
  if (left.sentAt !== right.sentAt) return right.sentAt - left.sentAt;
  const byId = compareText(left.id, right.id);
  if (byId !== 0) return byId;
  return compareText(left.key, right.key);
}

/** 来源群筛选 + 原文子串搜索（忽略大小写），按时间倒序。 */
export function filterAndSortMessages(
  messages: readonly MessageRecord[],
  sourceKey: string,
  query: string,
  names?: ReadonlyMap<string, string>,
): MessageRecord[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const filtered = messages.filter((message) => {
    if (sourceKey !== 'all' && message.sourceKey !== sourceKey) return false;
    if (!terms.length) return true;
    const text = (message.text + ' ' + localDayKey(message.sentAt) + ' ' +
      (message.platform === 'wechat' ? '微信' : 'QQ') + ' ' + (names?.get(message.sourceKey) ?? '')).toLowerCase();
    return terms.every(term => text.includes(term));
  });
  return filtered.sort(compareMessagesDescending);
}
