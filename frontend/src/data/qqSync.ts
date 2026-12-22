/**
 * 阶段 4：通过本机启动器的随机令牌 API 选群同步本机 QQ。
 * 所有请求均为同源相对路径；不访问外部地址、不把令牌写入存储或日志。
 */

export const QQ_API_VERSION = 1;
export const QQ_API_ROUTE_PREFIX = '/api/';

export interface QqSyncRecord {
  accountId: string;
  groupId: string;
  accountAlias: string;
  groupAlias: string;
  accountNickname: string;
  groupName: string;
  start: number;
  endExclusive: number;
  lastFetchedStart: number;
  lastFetchedEndExclusive: number;
  lastSyncAt: number;
  messageCount: number;
}

export interface QqSyncedPackageEntry {
  fileName: string;
  package: unknown;
  record: QqSyncRecord;
}

export interface QqAccountInfo {
  id: string;
  nickname: string;
  alias: string;
}

export interface QqGroupInfo {
  groupId: string;
  groupName: string;
  memberCount: number | null;
  maxMemberCount: number | null;
  alias: string;
  synced: boolean;
  messageCount: number;
  lastSyncAt: number | null;
  lastMessageAt: number | null;
  start: number | null;
  endExclusive: number | null;
}

export interface QqOverviewResponse {
  ok: boolean;
  apiVersion: 1;
  online: boolean;
  code?: string;
  message?: string;
  account: QqAccountInfo | null;
  groups: QqGroupInfo[];
  synced: QqSyncRecord[];
}

export interface QqSyncSummary {
  added: number;
  duplicates: number;
  totalMessages: number;
  fetchStart: number;
  fetchEndExclusive: number;
}

export interface QqSyncSuccess {
  ok: true;
  apiVersion: 1;
  fileName: string;
  package: unknown;
  summary: QqSyncSummary;
  record: QqSyncRecord;
}

export type QqBootstrapLoadResult =
  | { status: 'ready'; packages: QqSyncedPackageEntry[]; synced: QqSyncRecord[] }
  | { status: 'error'; code: string; message: string };

export type QqOverviewLoadResult =
  | { status: 'ready'; overview: QqOverviewResponse }
  | { status: 'error'; code: string; message: string };

export type QqSyncLoadResult =
  | { status: 'success'; result: QqSyncSuccess }
  | { status: 'error'; code: string; message: string };

export function buildQqApiEndpoint(
  token: string,
  action: 'bootstrap' | 'qq/overview' | 'qq/sync',
): string {
  return `${QQ_API_ROUTE_PREFIX}${encodeURIComponent(token)}/${action}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${label} 格式无效`);
  }
  return value;
}

function optionalString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function requireNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${label} 格式无效`);
  }
  return value;
}

function optionalNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function parseSyncRecord(value: unknown): QqSyncRecord {
  if (!isRecord(value)) {
    throw new Error('同步记录格式无效');
  }
  return {
    accountId: requireString(value.accountId, 'accountId'),
    groupId: requireString(value.groupId, 'groupId'),
    accountAlias: requireString(value.accountAlias, 'accountAlias'),
    groupAlias: requireString(value.groupAlias, 'groupAlias'),
    accountNickname: optionalString(value.accountNickname),
    groupName: optionalString(value.groupName),
    start: requireNumber(value.start, 'start'),
    endExclusive: requireNumber(value.endExclusive, 'endExclusive'),
    lastFetchedStart: requireNumber(value.lastFetchedStart, 'lastFetchedStart'),
    lastFetchedEndExclusive: requireNumber(
      value.lastFetchedEndExclusive,
      'lastFetchedEndExclusive',
    ),
    lastSyncAt: requireNumber(value.lastSyncAt, 'lastSyncAt'),
    messageCount: requireNumber(value.messageCount, 'messageCount'),
  };
}

function parseSyncRecords(value: unknown): QqSyncRecord[] {
  if (!Array.isArray(value)) {
    throw new Error('同步记录列表格式无效');
  }
  return value.map(parseSyncRecord);
}

function parseBootstrapResponse(value: unknown): {
  packages: QqSyncedPackageEntry[];
  synced: QqSyncRecord[];
} {
  if (
    !isRecord(value) ||
    value.ok !== true ||
    value.apiVersion !== QQ_API_VERSION ||
    !Array.isArray(value.packages)
  ) {
    throw new Error('本机同步恢复响应格式无效');
  }
  const packages = value.packages.map((entry: unknown): QqSyncedPackageEntry => {
    if (!isRecord(entry) || !isRecord(entry.package)) {
      throw new Error('已同步导出包格式无效');
    }
    return {
      fileName: requireString(entry.fileName, 'fileName'),
      package: entry.package,
      record: parseSyncRecord(entry.record),
    };
  });
  return { packages, synced: parseSyncRecords(value.synced) };
}

function parseOverviewResponse(value: unknown): QqOverviewResponse {
  if (
    !isRecord(value) ||
    typeof value.ok !== 'boolean' ||
    value.apiVersion !== QQ_API_VERSION ||
    typeof value.online !== 'boolean' ||
    !Array.isArray(value.groups)
  ) {
    throw new Error('QQ 群列表响应格式无效');
  }
  let account: QqAccountInfo | null = null;
  if (value.account !== null && value.account !== undefined) {
    if (!isRecord(value.account)) {
      throw new Error('QQ 账号信息格式无效');
    }
    account = {
      id: requireString(value.account.id, 'account.id'),
      nickname: optionalString(value.account.nickname),
      alias: requireString(value.account.alias, 'account.alias'),
    };
  }
  const groups = value.groups.map((item: unknown): QqGroupInfo => {
    if (!isRecord(item)) {
      throw new Error('QQ 群信息格式无效');
    }
    return {
      groupId: requireString(item.groupId, 'groupId'),
      groupName: optionalString(item.groupName) || `群 ${String(item.groupId)}`,
      memberCount: optionalNumber(item.memberCount),
      maxMemberCount: optionalNumber(item.maxMemberCount),
      alias: requireString(item.alias, 'alias'),
      synced: item.synced === true,
      messageCount: optionalNumber(item.messageCount) ?? 0,
      lastSyncAt: optionalNumber(item.lastSyncAt),
      lastMessageAt: optionalNumber(item.lastMessageAt),
      start: optionalNumber(item.start),
      endExclusive: optionalNumber(item.endExclusive),
    };
  });
  const response: QqOverviewResponse = {
    ok: value.ok,
    apiVersion: QQ_API_VERSION,
    online: value.online,
    account,
    groups,
    synced: parseSyncRecords(value.synced),
  };
  if (typeof value.code === 'string') response.code = value.code;
  if (typeof value.message === 'string') response.message = value.message;
  return response;
}

function parseSyncSuccess(value: unknown): QqSyncSuccess {
  if (
    !isRecord(value) ||
    value.ok !== true ||
    value.apiVersion !== QQ_API_VERSION ||
    !isRecord(value.package) ||
    !isRecord(value.summary)
  ) {
    throw new Error('QQ 群同步响应格式无效');
  }
  return {
    ok: true,
    apiVersion: QQ_API_VERSION,
    fileName: requireString(value.fileName, 'fileName'),
    package: value.package,
    summary: {
      added: requireNumber(value.summary.added, 'summary.added'),
      duplicates: requireNumber(value.summary.duplicates, 'summary.duplicates'),
      totalMessages: requireNumber(value.summary.totalMessages, 'summary.totalMessages'),
      fetchStart: requireNumber(value.summary.fetchStart, 'summary.fetchStart'),
      fetchEndExclusive: requireNumber(
        value.summary.fetchEndExclusive,
        'summary.fetchEndExclusive',
      ),
    },
    record: parseSyncRecord(value.record),
  };
}

interface ApiTextResponse {
  status: number;
  ok: boolean;
  text: string;
}

async function requestApiText(
  token: string,
  action: 'bootstrap' | 'qq/overview' | 'qq/sync',
  init: { method: 'GET' | 'POST'; body?: string },
  fetchImpl: typeof fetch,
): Promise<ApiTextResponse | null> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (init.method === 'POST') {
    headers['Content-Type'] = 'application/json';
  }
  try {
    const response = await fetchImpl(buildQqApiEndpoint(token, action), {
      method: init.method,
      cache: 'no-store',
      credentials: 'same-origin',
      headers,
      body: init.body,
      referrerPolicy: 'no-referrer',
    });
    const text = await response.text();
    return { status: response.status, ok: response.ok, text };
  } catch {
    return null;
  }
}

function parseJsonLoose(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function failureMessage(value: unknown, fallback: string): string {
  if (isRecord(value) && typeof value.message === 'string' && value.message.trim()) {
    return value.message;
  }
  return fallback;
}

function failureCode(value: unknown, fallback: string): string {
  if (isRecord(value) && typeof value.code === 'string' && value.code.trim()) {
    return value.code;
  }
  return fallback;
}

export async function loadQqBootstrap(
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<QqBootstrapLoadResult> {
  const response = await requestApiText(token, 'bootstrap', { method: 'GET' }, fetchImpl);
  if (response === null) {
    return { status: 'error', code: 'network', message: '无法连接本地同步服务，启动器可能已关闭。' };
  }
  const parsed = parseJsonLoose(response.text);
  if (!response.ok) {
    return {
      status: 'error',
      code: failureCode(parsed, `http_${response.status}`),
      message: failureMessage(parsed, `本地同步接口返回 HTTP ${response.status}。`),
    };
  }
  try {
    const result = parseBootstrapResponse(parsed);
    return { status: 'ready', packages: result.packages, synced: result.synced };
  } catch (error) {
    return {
      status: 'error',
      code: 'invalid_response',
      message: error instanceof Error ? error.message : '本机同步恢复响应格式无效。',
    };
  }
}

export async function loadQqOverview(
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<QqOverviewLoadResult> {
  const response = await requestApiText(token, 'qq/overview', { method: 'GET' }, fetchImpl);
  if (response === null) {
    return { status: 'error', code: 'network', message: '无法连接本地同步服务，启动器可能已关闭。' };
  }
  const parsed = parseJsonLoose(response.text);
  if (!response.ok) {
    return {
      status: 'error',
      code: failureCode(parsed, `http_${response.status}`),
      message: failureMessage(parsed, `本机群列表接口返回 HTTP ${response.status}。`),
    };
  }
  try {
    return { status: 'ready', overview: parseOverviewResponse(parsed) };
  } catch (error) {
    return {
      status: 'error',
      code: 'invalid_response',
      message: error instanceof Error ? error.message : 'QQ 群列表响应格式无效。',
    };
  }
}

export async function syncQqGroup(
  token: string,
  groupId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<QqSyncLoadResult> {
  const response = await requestApiText(
    token,
    'qq/sync',
    { method: 'POST', body: JSON.stringify({ groupId }) },
    fetchImpl,
  );
  if (response === null) {
    return { status: 'error', code: 'network', message: '无法连接本地同步服务，启动器可能已关闭。' };
  }
  const parsed = parseJsonLoose(response.text);
  if (!response.ok) {
    return {
      status: 'error',
      code: failureCode(parsed, `http_${response.status}`),
      message: failureMessage(parsed, `QQ 群同步接口返回 HTTP ${response.status}。`),
    };
  }
  try {
    return { status: 'success', result: parseSyncSuccess(parsed) };
  } catch (error) {
    if (isRecord(parsed) && parsed.ok === false) {
      return {
        status: 'error',
        code: failureCode(parsed, 'sync_failed'),
        message: failureMessage(parsed, 'QQ 群同步失败，已保留上次同步数据。'),
      };
    }
    return {
      status: 'error',
      code: 'invalid_response',
      message: error instanceof Error ? error.message : 'QQ 群同步响应格式无效。',
    };
  }
}

export function upsertQqSyncRecord(
  records: readonly QqSyncRecord[],
  record: QqSyncRecord,
): QqSyncRecord[] {
  const rest = records.filter(
    (item) => !(item.accountId === record.accountId && item.groupId === record.groupId),
  );
  return [record, ...rest];
}

export function describeQqSyncSource(records: readonly QqSyncRecord[]): string | null {
  if (records.length === 0) return null;
  const total = records.reduce((sum, record) => sum + record.messageCount, 0);
  return `QQ 同步 · ${records.length} 个群 · ${total} 条`;
}
