/**
 * 内置微信本地消息插件（/api/<token>/wechat/*）的同源客户端。
 * 不读取/保存 token 到持久化存储；所有请求都走当前页面的随机令牌路径。
 */

export const WECHAT_API_VERSION = 1;
export const WECHAT_DEFAULT_DAYS = 30;
export const WECHAT_DEFAULT_TYPES = ['text', 'announcement'] as const;

export type WeChatFetch = typeof fetch;

export interface WeChatPluginInfo {
  name: string;
  title: string;
  version: string;
}

export interface WeChatSnapshotRange {
  start: string;
  end_exclusive: string;
  start_epoch: number;
  end_epoch_exclusive: number;
}

export interface WeChatApiRange {
  start: string;
  endExclusive: string;
  startEpoch: number;
  endEpochExclusive: number;
}

export interface WeChatGroup {
  id: string;
  name: string;
  selected: boolean;
  lastSyncAt: number | null;
  messageCount: number;
  newCount: number;
  changedCount: number;
  byType: Record<string, number>;
  projectableCount: number;
  lastMessageAt: number | null;
  lastRange: WeChatSnapshotRange | null;
}

export interface WeChatStatus {
  ok: true;
  apiVersion: 1;
  plugin: WeChatPluginInfo;
  available: boolean;
  code: string;
  message: string;
  hint: string;
  busy: boolean;
  accountAlias: string;
  selectedGroupIds: string[];
  selectedGroups: Array<{ id: string; name: string }>;
  syncedGroups: WeChatGroup[];
  defaults: { days: number; media: boolean; types: string[] };
  ffmpeg: boolean;
  autoPoll?: WeChatAutoPoll;
}

export interface WeChatAutoPoll {
  enabled: boolean;
  intervalSeconds: number;
  running: boolean;
  lastCheckAt: number | null;
  lastSuccessAt: number | null;
  lastError: string;
  lastStatus: string;
  lastNew: number;
  lastGroups?: number;
  nextCheckAt: number | null;
}

export interface WeChatSyncedRecord {
  id: string;
  groupId: string;
  groupAlias: string;
  accountAlias: string;
  name: string;
  messageCount: number;
  projectableCount: number;
  lastSyncAt: number | null;
  lastMessageAt: number | null;
  range: WeChatSnapshotRange | null;
  source: string;
}

export interface WeChatOverviewGroup {
  groupId: string;
  groupName: string;
  alias: string;
  selected: boolean;
  synced: boolean;
  messageCount: number;
  projectableCount: number;
  lastSyncAt: number | null;
  lastMessageAt: number | null;
}

/** QQ-style live overview: WeChat groups + already-saved projectable records. */
export interface WeChatOverviewResponse {
  ok: true;
  apiVersion: 1;
  online: boolean;
  code?: string;
  message?: string;
  hint?: string;
  account: { id: string; alias: string; nickname: string } | null;
  groups: WeChatOverviewGroup[];
  synced: WeChatSyncedRecord[];
  selectedGroupIds: string[];
}

export interface WeChatGroupsResponse {
  ok: true;
  apiVersion: 1;
  available: boolean;
  groups: WeChatGroup[];
  selectedGroupIds: string[];
}

export interface WeChatSelectionResponse {
  ok: true;
  apiVersion: 1;
  selectedGroupIds: string[];
  selectedGroups: Array<{ id: string; name: string }>;
}

export interface WeChatSyncRequest {
  groupIds?: string[];
  days?: number;
  start?: string;
  end?: string;
  all?: boolean;
  media?: boolean;
  analyze?: boolean;
  types?: string[];
}

export interface WeChatAnalyzeRequest {
  groupIds?: string[];
  types?: string[];
}

export interface WeChatSyncGroupResult {
  groupId: string;
  groupName: string;
  exported: number;
  new: number;
  changed: number;
  appended: number;
  byType: Record<string, number>;
  projectableCount: number;
  earliest: string | null;
  latest: string | null;
  mediaDecoded: number;
  ocrTextCount: number;
  lastSyncAt: number;
  range: WeChatSnapshotRange;
}

export interface WeChatSyncGroupError {
  groupId: string;
  groupName: string;
  code: string;
  message: string;
  hint?: string;
}

export interface WeChatAnalyzeGroupResult {
  groupId: string;
  groupName: string;
  projected: number;
}

export interface WeChatAnalyzeSuccess {
  ok: true;
  apiVersion: 1;
  started: boolean;
  submitted: number;
  groups: WeChatAnalyzeGroupResult[];
  types: string[];
  code?: string;
  message?: string;
  batch?: { started?: boolean };
}

export interface WeChatAnalyzeFailure {
  ok: false;
  code: string;
  message: string;
  hint?: string;
}

export interface WeChatSyncResponse {
  ok: true;
  apiVersion: 1;
  range: WeChatApiRange;
  groups: WeChatSyncGroupResult[];
  errors: WeChatSyncGroupError[];
  totalExported: number;
  totalNew: number;
  totalChanged: number;
  selectedGroupIds: string[];
  types: string[];
  analyze: WeChatAnalyzeSuccess | WeChatAnalyzeFailure | null;
}

export interface WeChatApiFailure {
  ok: false;
  code: string;
  error: string;
  hint?: string;
}

export type WeChatApiResult<T> =
  | { ok: true; data: T }
  | WeChatApiFailure;

class ShapeError extends Error {}

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ShapeError(`${label} 格式无效`);
  }
  return value as Record<string, unknown>;
}

function str(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new ShapeError(`${label} 格式无效`);
  return value;
}

function optionalStr(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  return str(value, label);
}

function num(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ShapeError(`${label} 格式无效`);
  }
  return value;
}

function optionalNum(value: unknown, label: string): number | null {
  if (value === undefined || value === null) return null;
  return num(value, label);
}

function bool(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw new ShapeError(`${label} 格式无效`);
  return value;
}

function strArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new ShapeError(`${label} 格式无效`);
  }
  return value as string[];
}

function byType(value: unknown, label: string): Record<string, number> {
  const raw = record(value, label);
  const out: Record<string, number> = {};
  for (const [key, item] of Object.entries(raw)) {
    out[key] = num(item, `${label}.${key}`);
  }
  return out;
}

function snapshotRange(value: unknown, label: string): WeChatSnapshotRange | null {
  if (value === null || value === undefined) return null;
  const raw = record(value, label);
  return {
    start: str(raw.start, `${label}.start`),
    end_exclusive: str(raw.end_exclusive, `${label}.end_exclusive`),
    start_epoch: num(raw.start_epoch, `${label}.start_epoch`),
    end_epoch_exclusive: num(raw.end_epoch_exclusive, `${label}.end_epoch_exclusive`),
  };
}

function requiredSnapshotRange(value: unknown, label: string): WeChatSnapshotRange {
  const parsed = snapshotRange(value, label);
  if (parsed === null) throw new ShapeError(`${label} 格式无效`);
  return parsed;
}

function apiRange(value: unknown, label: string): WeChatApiRange {
  const raw = record(value, label);
  return {
    start: str(raw.start, `${label}.start`),
    endExclusive: str(raw.endExclusive, `${label}.endExclusive`),
    startEpoch: num(raw.startEpoch, `${label}.startEpoch`),
    endEpochExclusive: num(raw.endEpochExclusive, `${label}.endEpochExclusive`),
  };
}

function group(value: unknown, label: string): WeChatGroup {
  const raw = record(value, label);
  return {
    id: str(raw.id, `${label}.id`),
    name: str(raw.name, `${label}.name`),
    selected: bool(raw.selected, `${label}.selected`),
    lastSyncAt: optionalNum(raw.lastSyncAt, `${label}.lastSyncAt`),
    messageCount: num(raw.messageCount, `${label}.messageCount`),
    newCount: num(raw.newCount, `${label}.newCount`),
    changedCount: num(raw.changedCount, `${label}.changedCount`),
    byType: byType(raw.byType ?? {}, `${label}.byType`),
    projectableCount: num(raw.projectableCount, `${label}.projectableCount`),
    lastMessageAt: optionalNum(raw.lastMessageAt, `${label}.lastMessageAt`),
    lastRange: snapshotRange(raw.lastRange, `${label}.lastRange`),
  };
}

function pluginInfo(value: unknown): WeChatPluginInfo {
  const raw = record(value, 'plugin');
  return {
    name: str(raw.name, 'plugin.name'),
    title: str(raw.title, 'plugin.title'),
    version: str(raw.version, 'plugin.version'),
  };
}

function parseStatus(payload: Record<string, unknown>): WeChatStatus {
  const selectedGroups = Array.isArray(payload.selectedGroups)
    ? payload.selectedGroups.map((item, index) => {
        const raw = record(item, `selectedGroups[${index}]`);
        return {
          id: str(raw.id, `selectedGroups[${index}].id`),
          name: str(raw.name, `selectedGroups[${index}].name`),
        };
      })
    : [];
  const syncedGroups = Array.isArray(payload.syncedGroups)
    ? payload.syncedGroups.map((item, index) => group(item, `syncedGroups[${index}]`))
    : [];
  const defaults = record(payload.defaults, 'defaults');
  let autoPoll: WeChatAutoPoll | undefined;
  if (payload.autoPoll !== undefined && payload.autoPoll !== null) {
    const raw = record(payload.autoPoll, 'autoPoll');
    autoPoll = {
      enabled: bool(raw.enabled, 'autoPoll.enabled'),
      intervalSeconds: num(raw.intervalSeconds, 'autoPoll.intervalSeconds'),
      running: bool(raw.running, 'autoPoll.running'),
      lastCheckAt: optionalNum(raw.lastCheckAt, 'autoPoll.lastCheckAt'),
      lastSuccessAt: optionalNum(raw.lastSuccessAt, 'autoPoll.lastSuccessAt'),
      lastError: optionalStr(raw.lastError, 'autoPoll.lastError') ?? '',
      lastStatus: optionalStr(raw.lastStatus, 'autoPoll.lastStatus') ?? '',
      lastNew: optionalNum(raw.lastNew, 'autoPoll.lastNew') ?? 0,
      lastGroups: optionalNum(raw.lastGroups, 'autoPoll.lastGroups') ?? undefined,
      nextCheckAt: optionalNum(raw.nextCheckAt, 'autoPoll.nextCheckAt'),
    };
  }
  const status: WeChatStatus = {
    ok: true,
    apiVersion: 1,
    plugin: pluginInfo(payload.plugin),
    available: bool(payload.available, 'available'),
    code: str(payload.code, 'code'),
    message: str(payload.message, 'message'),
    hint: str(payload.hint, 'hint'),
    busy: bool(payload.busy, 'busy'),
    accountAlias: str(payload.accountAlias, 'accountAlias'),
    selectedGroupIds: strArray(payload.selectedGroupIds, 'selectedGroupIds'),
    selectedGroups,
    syncedGroups,
    defaults: {
      days: num(defaults.days, 'defaults.days'),
      media: bool(defaults.media, 'defaults.media'),
      types: strArray(defaults.types, 'defaults.types'),
    },
    ffmpeg: bool(payload.ffmpeg, 'ffmpeg'),
  };
  if (autoPoll) status.autoPoll = autoPoll;
  return status;
}

function parseSyncedRecord(value: unknown, label: string): WeChatSyncedRecord {
  const raw = record(value, label);
  return {
    id: str(raw.id, `${label}.id`),
    groupId: str(raw.groupId, `${label}.groupId`),
    groupAlias: str(raw.groupAlias, `${label}.groupAlias`),
    accountAlias: str(raw.accountAlias, `${label}.accountAlias`),
    name: str(raw.name, `${label}.name`),
    messageCount: num(raw.messageCount, `${label}.messageCount`),
    projectableCount: num(raw.projectableCount, `${label}.projectableCount`),
    lastSyncAt: optionalNum(raw.lastSyncAt, `${label}.lastSyncAt`),
    lastMessageAt: optionalNum(raw.lastMessageAt, `${label}.lastMessageAt`),
    range: snapshotRange(raw.range, `${label}.range`),
    source: str(raw.source ?? 'saved', `${label}.source`),
  };
}

function parseOverview(payload: Record<string, unknown>): WeChatOverviewResponse {
  if (!Array.isArray(payload.groups) || !Array.isArray(payload.synced)) {
    throw new ShapeError('overview.groups/synced 格式无效');
  }
  let account: WeChatOverviewResponse['account'] = null;
  if (payload.account !== null && payload.account !== undefined) {
    const raw = record(payload.account, 'overview.account');
    account = {
      id: str(raw.id, 'overview.account.id'),
      alias: str(raw.alias, 'overview.account.alias'),
      nickname: str(raw.nickname, 'overview.account.nickname'),
    };
  }
  return {
    ok: true,
    apiVersion: 1,
    online: bool(payload.online, 'overview.online'),
    code: optionalStr(payload.code, 'overview.code'),
    message: optionalStr(payload.message, 'overview.message'),
    hint: optionalStr(payload.hint, 'overview.hint'),
    account,
    groups: payload.groups.map((item, index) => {
      const raw = record(item, `overview.groups[${index}]`);
      return {
        groupId: str(raw.groupId, `overview.groups[${index}].groupId`),
        groupName: str(raw.groupName, `overview.groups[${index}].groupName`),
        alias: str(raw.alias, `overview.groups[${index}].alias`),
        selected: bool(raw.selected, `overview.groups[${index}].selected`),
        synced: bool(raw.synced, `overview.groups[${index}].synced`),
        messageCount: num(raw.messageCount, `overview.groups[${index}].messageCount`),
        projectableCount: num(raw.projectableCount, `overview.groups[${index}].projectableCount`),
        lastSyncAt: optionalNum(raw.lastSyncAt, `overview.groups[${index}].lastSyncAt`),
        lastMessageAt: optionalNum(raw.lastMessageAt, `overview.groups[${index}].lastMessageAt`),
      };
    }),
    synced: payload.synced.map((item, index) => parseSyncedRecord(item, `overview.synced[${index}]`)),
    selectedGroupIds: strArray(payload.selectedGroupIds, 'overview.selectedGroupIds'),
  };
}

function parseGroups(payload: Record<string, unknown>): WeChatGroupsResponse {
  if (!Array.isArray(payload.groups)) throw new ShapeError('groups 格式无效');
  return {
    ok: true,
    apiVersion: 1,
    available: bool(payload.available, 'available'),
    groups: payload.groups.map((item, index) => group(item, `groups[${index}]`)),
    selectedGroupIds: strArray(payload.selectedGroupIds, 'selectedGroupIds'),
  };
}

function parseSelection(payload: Record<string, unknown>): WeChatSelectionResponse {
  if (!Array.isArray(payload.selectedGroups)) throw new ShapeError('selectedGroups 格式无效');
  return {
    ok: true,
    apiVersion: 1,
    selectedGroupIds: strArray(payload.selectedGroupIds, 'selectedGroupIds'),
    selectedGroups: payload.selectedGroups.map((item, index) => {
      const raw = record(item, `selectedGroups[${index}]`);
      return {
        id: str(raw.id, `selectedGroups[${index}].id`),
        name: str(raw.name, `selectedGroups[${index}].name`),
      };
    }),
  };
}

function parseAnalyze(payload: Record<string, unknown>): WeChatAnalyzeSuccess {
  if (!Array.isArray(payload.groups)) throw new ShapeError('analyze.groups 格式无效');
  const rawBatch = payload.batch === undefined ? undefined : record(payload.batch, 'analyze.batch');
  return {
    ok: true,
    apiVersion: 1,
    started: bool(payload.started, 'analyze.started'),
    submitted: num(payload.submitted, 'analyze.submitted'),
    groups: payload.groups.map((item, index) => {
      const raw = record(item, `analyze.groups[${index}]`);
      return {
        groupId: str(raw.groupId, `analyze.groups[${index}].groupId`),
        groupName: str(raw.groupName, `analyze.groups[${index}].groupName`),
        projected: num(raw.projected, `analyze.groups[${index}].projected`),
      };
    }),
    types: strArray(payload.types, 'analyze.types'),
    code: optionalStr(payload.code, 'analyze.code'),
    message: optionalStr(payload.message, 'analyze.message'),
    batch: rawBatch === undefined
      ? undefined
      : { started: rawBatch.started === undefined ? undefined : bool(rawBatch.started, 'analyze.batch.started') },
  };
}

function parseNestedAnalyze(value: unknown): WeChatAnalyzeSuccess | WeChatAnalyzeFailure | null {
  if (value === null || value === undefined) return null;
  const raw = record(value, 'analyze');
  if (raw.ok === true) return parseAnalyze(raw);
  return {
    ok: false,
    code: str(raw.code, 'analyze.code'),
    message: str(raw.message, 'analyze.message'),
    hint: optionalStr(raw.hint, 'analyze.hint'),
  };
}

function parseSync(payload: Record<string, unknown>): WeChatSyncResponse {
  if (!Array.isArray(payload.groups)) throw new ShapeError('sync.groups 格式无效');
  if (!Array.isArray(payload.errors)) throw new ShapeError('sync.errors 格式无效');
  const groups = payload.groups.map((item, index) => {
    const raw = record(item, `sync.groups[${index}]`);
    return {
      groupId: str(raw.groupId, `sync.groups[${index}].groupId`),
      groupName: str(raw.groupName, `sync.groups[${index}].groupName`),
      exported: num(raw.exported, `sync.groups[${index}].exported`),
      new: num(raw.new, `sync.groups[${index}].new`),
      changed: num(raw.changed, `sync.groups[${index}].changed`),
      appended: num(raw.appended, `sync.groups[${index}].appended`),
      byType: byType(raw.byType ?? {}, `sync.groups[${index}].byType`),
      projectableCount: num(raw.projectableCount, `sync.groups[${index}].projectableCount`),
      earliest: raw.earliest === null ? null : str(raw.earliest, `sync.groups[${index}].earliest`),
      latest: raw.latest === null ? null : str(raw.latest, `sync.groups[${index}].latest`),
      mediaDecoded: num(raw.mediaDecoded, `sync.groups[${index}].mediaDecoded`),
      ocrTextCount: optionalNum(raw.ocrTextCount, `sync.groups[${index}].ocrTextCount`) ?? 0,
      lastSyncAt: num(raw.lastSyncAt, `sync.groups[${index}].lastSyncAt`),
      range: requiredSnapshotRange(raw.range, `sync.groups[${index}].range`),
    };
  });
  const errors = payload.errors.map((item, index) => {
    const raw = record(item, `sync.errors[${index}]`);
    return {
      groupId: str(raw.groupId, `sync.errors[${index}].groupId`),
      groupName: str(raw.groupName, `sync.errors[${index}].groupName`),
      code: str(raw.code, `sync.errors[${index}].code`),
      message: str(raw.message, `sync.errors[${index}].message`),
      hint: optionalStr(raw.hint, `sync.errors[${index}].hint`),
    };
  });
  return {
    ok: true,
    apiVersion: 1,
    range: apiRange(payload.range, 'sync.range'),
    groups,
    errors,
    totalExported: num(payload.totalExported, 'sync.totalExported'),
    totalNew: num(payload.totalNew, 'sync.totalNew'),
    totalChanged: num(payload.totalChanged, 'sync.totalChanged'),
    selectedGroupIds: strArray(payload.selectedGroupIds, 'sync.selectedGroupIds'),
    types: strArray(payload.types, 'sync.types'),
    analyze: parseNestedAnalyze(payload.analyze),
  };
}

function endpoint(token: string, action: string): string {
  return `/api/${encodeURIComponent(token)}/wechat/${action}`;
}

function failure(code: string, message: string, hint?: string): WeChatApiFailure {
  return hint ? { ok: false, code, error: message, hint } : { ok: false, code, error: message };
}

async function call<T>(
  token: string,
  action: string,
  init: RequestInit,
  parser: (payload: Record<string, unknown>) => T,
  fetchImpl: WeChatFetch,
): Promise<WeChatApiResult<T>> {
  let response: Response;
  try {
    response = await fetchImpl(endpoint(token, action), init);
  } catch {
    return failure('network', '无法连接本地微信同步服务，启动器可能已关闭。');
  }
  let text: string;
  try {
    text = await response.text();
  } catch {
    return failure('invalid_response', '微信插件响应读取失败。');
  }
  let payload: unknown;
  try {
    payload = JSON.parse(text) as unknown;
  } catch {
    return failure('invalid_response', `微信插件返回了非 JSON 响应（HTTP ${response.status}）。`);
  }
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return failure('invalid_response', '微信插件响应格式无效。');
  }
  const body = payload as Record<string, unknown>;
  if (response.ok !== true || body.ok !== true) {
    const code = typeof body.code === 'string' ? body.code : `http_${response.status}`;
    const message = typeof body.message === 'string' ? body.message : `微信插件请求失败（HTTP ${response.status}）。`;
    return failure(code, message, typeof body.hint === 'string' ? body.hint : undefined);
  }
  if (body.apiVersion !== WECHAT_API_VERSION) {
    return failure('invalid_response', '微信插件版本不兼容，请更新或重启 CSU Companion。');
  }
  try {
    return { ok: true, data: parser(body) };
  } catch (error) {
    return failure('invalid_response', error instanceof Error ? error.message : '微信插件响应格式无效。');
  }
}

function postInit(body: unknown): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}

export function loadWeChatStatus(
  token: string,
  fetchImpl: WeChatFetch = fetch,
): Promise<WeChatApiResult<WeChatStatus>> {
  return call(token, 'status', { method: 'GET' }, parseStatus, fetchImpl);
}

export function loadWeChatGroups(
  token: string,
  fetchImpl: WeChatFetch = fetch,
): Promise<WeChatApiResult<WeChatGroupsResponse>> {
  return call(token, 'groups', { method: 'GET' }, parseGroups, fetchImpl);
}

export function loadWeChatOverview(
  token: string,
  fetchImpl: WeChatFetch = fetch,
): Promise<WeChatApiResult<WeChatOverviewResponse>> {
  return call(token, 'overview', { method: 'GET' }, parseOverview, fetchImpl);
}

export function refreshWeChatGroups(
  token: string,
  fetchImpl: WeChatFetch = fetch,
): Promise<WeChatApiResult<WeChatGroupsResponse>> {
  return call(token, 'groups/refresh', postInit({}), parseGroups, fetchImpl);
}

export function saveWeChatSelection(
  token: string,
  groupIds: string[],
  fetchImpl: WeChatFetch = fetch,
): Promise<WeChatApiResult<WeChatSelectionResponse>> {
  return call(token, 'selection', postInit({ groupIds }), parseSelection, fetchImpl);
}

export function syncWeChat(
  token: string,
  request: WeChatSyncRequest,
  fetchImpl: WeChatFetch = fetch,
): Promise<WeChatApiResult<WeChatSyncResponse>> {
  return call(token, 'sync', postInit(request), parseSync, fetchImpl);
}

export function analyzeWeChat(
  token: string,
  request: WeChatAnalyzeRequest = {},
  fetchImpl: WeChatFetch = fetch,
): Promise<WeChatApiResult<WeChatAnalyzeSuccess>> {
  return call(token, 'analyze', postInit(request), parseAnalyze, fetchImpl);
}

/** 将两个本地日期（北京时间，含结束当天）转成接口使用的左闭右开 ISO 区间。 */
export function makeCustomDateRange(startDate: string, endDate: string): { start: string; end: string } {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
    throw new Error('请选择有效的开始日期和结束日期。');
  }
  const startMs = Date.parse(`${startDate}T00:00:00+08:00`);
  const endStartMs = Date.parse(`${endDate}T00:00:00+08:00`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endStartMs)) {
    throw new Error('日期无效，请重新选择。');
  }
  const endMs = endStartMs + 24 * 3600 * 1000;
  if (endMs <= startMs) throw new Error('结束日期不能早于开始日期。');
  return {
    start: `${startDate}T00:00:00+08:00`,
    end: new Date(endMs).toISOString(),
  };
}

export function weChatErrorText(result: WeChatApiFailure): string {
  return result.hint ? `${result.error}（${result.hint}）` : result.error;
}
