/**
 * 可迁移的数据入口：
 * - 本地启动器通过随机临时路径提供只读快照；
 * - 浏览器与 Tauri 共用纯前端文件选择与 File.text() 读取。
 * 不写本地存储、不发起任何第三方请求。
 */

import type { ImportFile } from '../domain/workspace';

export const PRIMARY_SNAPSHOT_NAME = 'CSU-class-7d.json';
export const FALLBACK_SNAPSHOT_NAME = 'Suki-24h-history.json';
export const SNAPSHOT_KIND = 'csu-companion-snapshot';
export const SNAPSHOT_ROUTE_PREFIX = '/__snapshot/';
export const MAX_IMPORT_BYTES = 32 * 1024 * 1024;

export type SnapshotReason = 'missing' | 'unreadable' | 'too_large';

export interface SnapshotEnvelopeAvailable {
  kind: typeof SNAPSHOT_KIND;
  apiVersion: 1;
  available: true;
  source: string;
  fallback: boolean;
  content: string;
}

export interface SnapshotEnvelopeUnavailable {
  kind: typeof SNAPSHOT_KIND;
  apiVersion: 1;
  available: false;
  source: string | null;
  fallback: boolean;
  reason: SnapshotReason;
  checked: string[];
}

export type SnapshotEnvelope = SnapshotEnvelopeAvailable | SnapshotEnvelopeUnavailable;

export type SnapshotLoadResult =
  | { status: 'ready'; source: string; fallback: boolean; text: string }
  | { status: 'unavailable'; checked: string[] }
  | { status: 'error'; source: string | null; message: string };

export type SnapshotState =
  | { phase: 'none' }
  | { phase: 'loading' }
  | { phase: 'loaded'; source: string; fallback: boolean }
  | { phase: 'missing'; checked: string[] }
  | { phase: 'error'; source: string | null; message: string };

export function readSnapshotTokenFromHash(hash: string): string | null {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!raw) return null;
  const token = new URLSearchParams(raw).get('snapshot');
  if (!token || !/^[A-Za-z0-9_-]{16,128}$/.test(token)) return null;
  return token;
}

export function buildSnapshotEndpoint(token: string): string {
  return `${SNAPSHOT_ROUTE_PREFIX}${encodeURIComponent(token)}.json`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseSnapshotEnvelope(raw: string): SnapshotEnvelope {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error('本地快照接口返回了无效的 JSON');
  }
  if (!isRecord(value) || value.kind !== SNAPSHOT_KIND || value.apiVersion !== 1) {
    throw new Error('本地快照接口响应格式无效');
  }
  if (typeof value.available !== 'boolean') {
    throw new Error('本地快照接口响应格式无效');
  }
  const fallback = value.fallback === true;
  if (value.available) {
    if (
      typeof value.source !== 'string' ||
      !value.source ||
      typeof value.content !== 'string'
    ) {
      throw new Error('本地快照接口响应格式无效');
    }
    return {
      kind: SNAPSHOT_KIND,
      apiVersion: 1,
      available: true,
      source: value.source,
      fallback,
      content: value.content,
    };
  }
  const reason = value.reason;
  if (reason !== 'missing' && reason !== 'unreadable' && reason !== 'too_large') {
    throw new Error('本地快照接口响应格式无效');
  }
  const checked = Array.isArray(value.checked)
    ? value.checked.filter((item: unknown): item is string => typeof item === 'string')
    : [];
  return {
    kind: SNAPSHOT_KIND,
    apiVersion: 1,
    available: false,
    source: typeof value.source === 'string' && value.source ? value.source : null,
    fallback,
    reason,
    checked,
  };
}

function snapshotReasonMessage(reason: Exclude<SnapshotReason, 'missing'>): string {
  if (reason === 'too_large') {
    return `本机快照文件超过 ${MAX_IMPORT_BYTES / 1024 / 1024} MB 上限。`;
  }
  return '本机快照文件无法按 UTF-8 文本读取。';
}

export async function loadLauncherSnapshot(
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SnapshotLoadResult> {
  let response: Response;
  try {
    response = await fetchImpl(buildSnapshotEndpoint(token), {
      method: 'GET',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      referrerPolicy: 'no-referrer',
    });
  } catch {
    return {
      status: 'error',
      source: null,
      message: '无法连接本地快照服务，启动器可能已关闭。',
    };
  }
  if (!response.ok) {
    return {
      status: 'error',
      source: null,
      message: `本地快照接口返回 HTTP ${response.status}。`,
    };
  }
  let envelope: SnapshotEnvelope;
  try {
    envelope = parseSnapshotEnvelope(await response.text());
  } catch (error) {
    return {
      status: 'error',
      source: null,
      message: error instanceof Error ? error.message : '本地快照接口响应无效。',
    };
  }
  if (!envelope.available) {
    if (envelope.reason === 'missing') {
      return { status: 'unavailable', checked: envelope.checked };
    }
    return {
      status: 'error',
      source: envelope.source,
      message: snapshotReasonMessage(envelope.reason),
    };
  }
  return {
    status: 'ready',
    source: envelope.source,
    fallback: envelope.fallback,
    text: envelope.content,
  };
}

/** 浏览器与 Tauri 共用的纯前端本机文件读取。 */
export async function readLocalImportFile(file: File): Promise<ImportFile> {
  if (file.size > MAX_IMPORT_BYTES) {
    throw new Error(`文件超过 ${MAX_IMPORT_BYTES / 1024 / 1024} MB 上限`);
  }
  const text = await file.text();
  return { fileName: file.name || '未命名文件', text };
}

/** Tauri v2 在窗口对象上注入 __TAURI_INTERNALS__。 */
export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export function formatImportedFileNames(names: readonly string[]): string {
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]}、${names[1]}`;
  return `${names[0]} 等 ${names.length} 个文件`;
}

/** 消息列表顶部展示的“当前实际数据来源”。 */
export function describeActiveSource(
  snapshot: SnapshotState,
  importedFiles: readonly string[],
  isTauri: boolean,
): string {
  const manualPart =
    importedFiles.length > 0 ? `手动导入 · ${formatImportedFileNames(importedFiles)}` : null;

  if (snapshot.phase === 'loaded') {
    const snapshotPart = `本机快照 · ${snapshot.source}${snapshot.fallback ? '（回退）' : ''}`;
    return manualPart ? `${snapshotPart}；另补导 ${importedFiles.length} 个文件` : snapshotPart;
  }
  if (snapshot.phase === 'loading') {
    return '正在载入本机快照…';
  }
  if (snapshot.phase === 'error') {
    const failedPart = snapshot.source
      ? `本机快照 · ${snapshot.source} 读取失败`
      : '本机快照读取失败';
    return manualPart ? `${manualPart}；${failedPart}` : failedPart;
  }
  if (manualPart) {
    return manualPart;
  }
  if (snapshot.phase === 'missing') {
    return '未找到默认快照 · 当前为空态';
  }
  return isTauri ? 'Tauri 桌面 · 使用文件选择载入' : '尚未载入本机文件';
}
