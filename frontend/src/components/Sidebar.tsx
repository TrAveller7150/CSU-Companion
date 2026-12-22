import {
  CalendarClock,
  Database,
  Layers,
  Lock,
  MessageSquareText,
  ShieldAlert,
  Upload,
  Users,
} from 'lucide-react';
import type { SnapshotState } from '../data/snapshotSource';
import {
  FALLBACK_SNAPSHOT_NAME,
  PRIMARY_SNAPSHOT_NAME,
  formatImportedFileNames,
} from '../data/snapshotSource';
import { QqSyncPanel } from './QqSyncPanel';
import type { QqSyncPanelProps } from './QqSyncPanel';
import type { CoverageSummary, WorkspaceStats } from '../domain/workspace';
import type { SourceGroup } from '../domain/types';
import { cx } from '../lib/cx';
import { formatLocalDateTime } from '../lib/format';

interface SidebarProps {
  stats: WorkspaceStats;
  sources: SourceGroup[];
  coverage: CoverageSummary;
  activeSourceKey: string;
  onSelectSource: (key: string) => void;
  onImport: () => void;
  busy: boolean;
  snapshot: SnapshotState;
  importedFiles: string[];
  isTauri: boolean;
  sync: QqSyncPanelProps | null;
  syncSourceLabel: string | null;
}

const AVATAR_TONES = [
  'border-[#dfe2ff] bg-[#f0f1ff] text-[#5753c9]',
  'border-[#d6e9fa] bg-[#eff7ff] text-[#2f6ba8]',
  'border-[#d5ebdf] bg-[#eff9f4] text-[#2c7a5c]',
  'border-[#f0dfc7] bg-[#fff8ee] text-[#956126]',
  'border-[#e8dbf8] bg-[#f7f1ff] text-[#7450bd]',
];

function avatarTone(key: string): string {
  let hash = 0;
  for (let index = 0; index < key.length; index += 1) {
    hash = (hash * 31 + key.charCodeAt(index)) >>> 0;
  }
  return AVATAR_TONES[hash % AVATAR_TONES.length];
}

function sourceInitial(alias: string): string {
  const trimmed = alias.trim();
  const first = Array.from(trimmed)[0];
  return first ? first.toUpperCase() : '群';
}

function describeSnapshot(
  snapshot: SnapshotState,
  importedFiles: readonly string[],
  isTauri: boolean,
): { headline: string | null; details: string[] } {
  const details: string[] = [];
  let headline: string | null;

  if (snapshot.phase === 'loaded') {
    headline = `本机快照 · ${snapshot.source}${snapshot.fallback ? '（回退）' : ''}`;
    if (snapshot.fallback) {
      details.push(`未找到 ${PRIMARY_SNAPSHOT_NAME}，已回退载入实际来源 ${FALLBACK_SNAPSHOT_NAME}`);
    }
  } else if (snapshot.phase === 'loading') {
    headline = '正在载入本机快照…';
  } else if (snapshot.phase === 'error') {
    headline = snapshot.source ? `${snapshot.source} · 读取或校验失败` : '本机快照读取或校验失败';
    details.push(snapshot.message);
  } else if (snapshot.phase === 'missing') {
    headline = '未找到默认快照';
    const checked = snapshot.checked.length > 0 ? snapshot.checked.join('、') : '默认快照文件';
    details.push(`已检查：${checked}`);
  } else {
    headline =
      importedFiles.length > 0
        ? null
        : isTauri
          ? 'Tauri 文件选择'
          : '尚未载入本机文件';
    if (importedFiles.length === 0) {
      details.push(isTauri ? '点击导入直接选择本机 JSON' : '导入文件或通过本机启动器载入');
    }
  }

  if (importedFiles.length > 0) {
    details.push(`手动补导：${formatImportedFileNames(importedFiles)}`);
  }

  return { headline, details };
}

export function Sidebar({
  stats,
  sources,
  coverage,
  activeSourceKey,
  onSelectSource,
  onImport,
  busy,
  snapshot,
  importedFiles,
  isTauri,
  sync,
  syncSourceLabel,
}: SidebarProps) {
  const sourceInfo = syncSourceLabel
    ? {
        headline: '本机 QQ 同步',
        details: [
          syncSourceLabel,
          ...(snapshot.phase === 'loaded'
            ? [`离线快照备份可用：${snapshot.source}${snapshot.fallback ? '（回退）' : ''}`]
            : []),
          ...(importedFiles.length > 0
            ? [`手动补导：${formatImportedFileNames(importedFiles)}`]
            : []),
        ],
      }
    : describeSnapshot(snapshot, importedFiles, isTauri);
  const syncFallbackNote = sync
    ? snapshot.phase === 'error'
      ? '离线快照读取失败，可继续使用本机 QQ 群同步或备用文件导入。'
      : snapshot.phase === 'missing'
        ? '未找到离线快照；本机 QQ 群同步与文件导入仍可使用。'
        : null
    : null;

  return (
    <aside className="sidebar-surface flex h-full min-h-0 w-full flex-col border-r border-line">
      <div className="flex shrink-0 items-center gap-2.5 px-4 pb-3 pt-4">
        <div className="brand-gradient brand-glow flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] text-white">
          <MessageSquareText className="h-[17px] w-[17px]" aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13.5px] font-semibold tracking-[-0.015em] text-ink">
            CSU Companion
          </p>
          <p className="mt-0.5 text-[11px] text-muted">QQ 消息中心</p>
        </div>
        <span className="shrink-0 rounded-md border border-line bg-white/70 px-1.5 py-0.5 text-[10px] font-medium text-ink-soft">
          本地
        </span>
      </div>

      {sync ? (
        <div className="shrink-0 px-4 pb-2.5 pt-1">
          <QqSyncPanel {...sync} />
        </div>
      ) : null}

      <div className="shrink-0 px-4 pb-4 pt-1">
        <button
          type="button"
          onClick={onImport}
          disabled={busy}
          className={
            sync
              ? 'focus-ring flex w-full items-center justify-center gap-2 rounded-lg border border-line bg-white px-3 py-1.5 text-[11.5px] font-medium text-ink-soft transition-colors hover:border-[#d8dae8] hover:bg-[#f8f8fc] hover:text-ink disabled:opacity-60'
              : 'primary-button focus-ring flex w-full items-center justify-center gap-2 rounded-lg px-3 py-2 text-[12.5px] font-medium text-white transition-[filter,transform] duration-150 disabled:opacity-60 disabled:shadow-none'
          }
        >
          <Upload className="h-3.5 w-3.5" aria-hidden="true" />
          {busy ? '正在校验与导入…' : sync ? '备用：导入本机 JSON' : '导入本机 JSON'}
        </button>
        <p className="mt-1.5 flex items-center gap-1 text-[10.5px] leading-4 text-muted">
          <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
          {sync ? '文件导入降级备用；仅当前会话' : '本机读取、不上传；支持多文件补导'}
        </p>
      </div>

      <div className="grid shrink-0 grid-cols-2 gap-1.5 px-4 pb-4">
        <div
          className="rounded-lg border border-line bg-white/70 px-2.5 py-2"
          title="已载入的去重后消息条数"
        >
          <p className="text-[16px] font-semibold leading-5 tracking-[-0.02em] text-ink tabular-nums">
            {stats.messageCount}
          </p>
          <p className="mt-0.5 text-[10.5px] text-muted">消息</p>
        </div>
        <div
          className="rounded-lg border border-line bg-white/70 px-2.5 py-2"
          title="已载入导出包涉及的来源群数量"
        >
          <p className="text-[16px] font-semibold leading-5 tracking-[-0.02em] text-ink tabular-nums">
            {stats.sourceCount}
          </p>
          <p className="mt-0.5 text-[10.5px] text-muted">来源群</p>
        </div>
        <div
          className="rounded-lg border border-line bg-white/70 px-2.5 py-2"
          title="消息命中的确定性关键词规则候选条数"
        >
          <p className="text-[16px] font-semibold leading-5 tracking-[-0.02em] text-ink tabular-nums">
            {stats.ruleCandidateCount}
          </p>
          <p className="mt-0.5 text-[10.5px] text-muted">规则候选</p>
        </div>
        <div
          className="rounded-lg border border-line bg-white/70 px-2.5 py-2"
          title="在当前会话中手工标为候选的消息数"
        >
          <p className="text-[16px] font-semibold leading-5 tracking-[-0.02em] text-ink tabular-nums">
            {stats.manualCandidateCount}
          </p>
          <p className="mt-0.5 text-[10.5px] text-muted">人工候选</p>
        </div>
      </div>

      <div className="scroll-area min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        <div className="flex items-center justify-between px-1 pb-2">
          <span className="flex items-center gap-1.5 text-[10.5px] font-semibold tracking-[0.08em] text-muted">
            <Users className="h-3 w-3" aria-hidden="true" />
            来源群
          </span>
          <span className="text-[10.5px] tabular-nums text-muted">{sources.length}</span>
        </div>

        <button
          type="button"
          onClick={() => onSelectSource('all')}
          aria-pressed={activeSourceKey === 'all'}
          className={cx(
            'focus-ring flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors',
            activeSourceKey === 'all'
              ? 'bg-accent-soft text-accent-strong'
              : 'text-ink-soft hover:bg-white/75 hover:text-ink',
          )}
        >
          <span
            className={cx(
              'flex h-6 w-6 shrink-0 items-center justify-center rounded-md border',
              activeSourceKey === 'all'
                ? 'border-accent-line bg-white/80 text-accent'
                : 'border-line bg-white/70 text-muted',
            )}
          >
            <Layers className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
          <span className="min-w-0 flex-1 truncate text-[12px] font-medium">全部来源</span>
          <span
            className={cx(
              'shrink-0 rounded-md px-1.5 py-0.5 text-[10.5px] tabular-nums',
              activeSourceKey === 'all'
                ? 'bg-white/80 text-accent-strong'
                : 'bg-white/60 text-muted',
            )}
          >
            {stats.messageCount}
          </span>
        </button>

        <div className="mt-0.5 space-y-0.5">
          {sources.map((source) => {
            const active = activeSourceKey === source.key;
            return (
              <button
                key={source.key}
                type="button"
                onClick={() => onSelectSource(source.key)}
                aria-pressed={active}
                title={`${source.groupAlias} · 账号 ${source.accountAlias}`}
                className={cx(
                  'focus-ring flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors',
                  active
                    ? 'bg-accent-soft text-accent-strong'
                    : 'text-ink-soft hover:bg-white/75 hover:text-ink',
                )}
              >
                <span
                  className={cx(
                    'flex h-6 w-6 shrink-0 items-center justify-center rounded-md border text-[11px] font-semibold',
                    avatarTone(source.key),
                  )}
                  aria-hidden="true"
                >
                  {sourceInitial(source.groupAlias)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12px] font-medium text-ink">
                    {source.groupAlias}
                  </span>
                  <span className="mt-0.5 block truncate text-[10.5px] text-muted">
                    账号 {source.accountAlias}
                  </span>
                </span>
                <span
                  className={cx(
                    'shrink-0 rounded-md px-1.5 py-0.5 text-[10.5px] tabular-nums',
                    active ? 'bg-white/80 text-accent-strong' : 'bg-white/60 text-muted',
                  )}
                >
                  {source.messageCount}
                </span>
              </button>
            );
          })}
        </div>

        {sources.length === 0 ? (
          <p className="mt-2 rounded-lg border border-dashed border-line px-2.5 py-2.5 text-[10.5px] leading-4 text-muted">
            尚未来源群。导入 QQ v1 导出包后，可在这里按来源群筛选。
          </p>
        ) : null}
      </div>

      <div className="shrink-0 border-t border-line bg-white/45 px-4 py-3">
        <div className="space-y-2.5">
          <div>
            <p className="flex items-center gap-1.5 text-[10.5px] font-semibold tracking-[0.08em] text-muted">
              <Database className="h-3 w-3" aria-hidden="true" />
              数据来源
            </p>
            {sourceInfo.headline ? (
              <p className="mt-1 break-words text-[11.5px] font-medium leading-4 text-ink">
                {sourceInfo.headline}
              </p>
            ) : null}
            {sourceInfo.details.length > 0 ? (
              <div className="mt-0.5 space-y-0.5">
                {sourceInfo.details.map((line, index) => (
                  <p
                    key={`${index}-${line.slice(0, 10)}`}
                    className="break-words text-[10.5px] leading-4 text-muted"
                  >
                    {line}
                  </p>
                ))}
              </div>
            ) : null}
          </div>

          <div>
            <p className="flex items-center gap-1.5 text-[10.5px] font-semibold tracking-[0.08em] text-muted">
              <CalendarClock className="h-3 w-3" aria-hidden="true" />
              时间范围
            </p>
            {coverage.packageCount > 0 &&
            coverage.start !== null &&
            coverage.endExclusive !== null ? (
              <div className="mt-1 space-y-0.5 text-[11px] tabular-nums leading-4 text-ink-soft">
                <p>{formatLocalDateTime(coverage.start)}</p>
                <p className="flex items-center gap-1.5 text-muted">
                  <span className="inline-block h-px w-2.5 bg-[#c7cad9]" aria-hidden="true" />
                  至 {formatLocalDateTime(coverage.endExclusive)}（不含）
                </p>
              </div>
            ) : (
              <p className="mt-1 text-[11px] text-muted">尚未载入</p>
            )}
            {coverage.exportedAt !== null ? (
              <p className="mt-1 text-[10.5px] tabular-nums text-muted">
                最近导出 {formatLocalDateTime(coverage.exportedAt)}
              </p>
            ) : null}
          </div>

          <div className="flex items-center justify-between gap-2 rounded-lg border border-[#f0dfc4] bg-warn-soft px-2.5 py-1.5">
            <span className="flex items-center gap-1.5 text-[11px] font-medium text-warn">
              <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              覆盖未核实
            </span>
            <code className="font-mono text-[10px] text-warn/80">unverified</code>
          </div>

          <p className="flex items-center gap-1 text-[10px] leading-4 text-muted">
            <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
            {sync
              ? 'QQ 同步保存在本机 SQLite · 文件导入仅本次会话'
              : '会话内状态 · 刷新即清空 · 不写入磁盘'}
          </p>
          {syncFallbackNote ? (
            <p className="break-words text-[10px] leading-4 text-muted">{syncFallbackNote}</p>
          ) : null}
        </div>
      </div>
    </aside>
  );
}
