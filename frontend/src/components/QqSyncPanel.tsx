import { Check, RefreshCw, Search, Users, WifiOff, X } from 'lucide-react';
import type { QqAccountInfo, QqGroupInfo, QqSyncRecord } from '../data/qqSync';
import { cx } from '../lib/cx';
import { formatLocalDateTime } from '../lib/format';

export interface QqSyncPanelProps {
  phase: 'offline' | 'loading' | 'ready' | 'error';
  online: boolean;
  account: QqAccountInfo | null;
  groups: QqGroupInfo[];
  synced: QqSyncRecord[];
  selectedGroupId: string | null;
  query: string;
  syncing: boolean;
  refreshing: boolean;
  error: string | null;
  restoredCount: number;
  onQueryChange: (value: string) => void;
  onSelectGroup: (groupId: string) => void;
  onSync: () => void;
  onRefresh: () => void;
}

function statusLine(
  phase: QqSyncPanelProps['phase'],
  online: boolean,
  account: QqAccountInfo | null,
  error: string | null,
): string {
  if (phase === 'loading') return '正在检查本机 QQ 连接…';
  if (phase === 'offline') return '离线模式';
  if (online && account) return `${account.nickname} · ${account.id}`;
  if (online) return '本机 QQ 已连接';
  return error || '本机 QQ 未连接';
}

export function QqSyncPanel({
  phase,
  online,
  account,
  groups,
  synced,
  selectedGroupId,
  query,
  syncing,
  refreshing,
  error,
  restoredCount,
  onQueryChange,
  onSelectGroup,
  onSync,
  onRefresh,
}: QqSyncPanelProps) {
  const keyword = query.trim().toLowerCase();
  const filteredGroups = groups.filter((group) => {
    if (!keyword) return true;
    return (
      group.groupName.toLowerCase().includes(keyword) ||
      group.groupId.toLowerCase().includes(keyword)
    );
  });
  const selectedGroup = groups.find((group) => group.groupId === selectedGroupId) ?? null;
  const selectedRecord =
    selectedGroupId !== null && account !== null
      ? synced.find(
          (record) => record.accountId === account.id && record.groupId === selectedGroupId,
        ) ?? null
      : null;
  const selectedSynced = selectedGroup?.synced === true || selectedRecord !== null;
  const canSync =
    phase === 'ready' &&
    online &&
    selectedGroup !== null &&
    !syncing &&
    !refreshing;
  const busy = syncing || refreshing;

  return (
    <section className="rounded-xl border border-line bg-white/75 p-2.5 shadow-[0_1px_2px_rgba(20,20,50,.04)]">
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1.5 text-xs font-semibold tracking-[0.08em] text-muted">
          <span
            className={cx(
              'h-1.5 w-1.5 shrink-0 rounded-full',
              online ? 'bg-good' : phase === 'loading' ? 'bg-warn' : 'bg-muted/70',
            )}
            aria-hidden="true"
          />
          QQ 群同步
        </span>
        <button
          type="button"
          onClick={onRefresh}
          disabled={busy || phase === 'loading'}
          aria-label="刷新 QQ 群列表"
          title="刷新 QQ 群列表"
          className="focus-ring rounded-md border border-line bg-white p-1 text-ink-soft transition-colors hover:bg-[#f7f7fc] hover:text-ink disabled:opacity-45"
        >
          <RefreshCw
            className={cx('h-3 w-3', refreshing ? 'animate-spin' : '')}
            aria-hidden="true"
          />
        </button>
      </div>

      <p
        className={cx(
          'mt-1 truncate text-[13px] font-medium',
          online ? 'text-ink' : 'text-ink-soft',
        )}
        title={statusLine(phase, online, account, error)}
      >
        {statusLine(phase, online, account, error)}
      </p>
      {restoredCount > 0 ? (
        <p className="mt-0.5 flex items-center gap-1 text-[10px] text-good">
          <Check className="h-3 w-3 shrink-0" aria-hidden="true" />
          已自动恢复 {restoredCount} 个已同步群
        </p>
      ) : null}

      <label className="relative mt-2 block">
        <span className="sr-only">搜索 QQ 群</span>
        <Search
          className="pointer-events-none absolute left-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-muted"
          aria-hidden="true"
        />
        <input
          type="text"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder="搜索群名或群号…"
          autoComplete="off"
          spellCheck={false}
          disabled={phase === 'offline'}
          className="focus-ring h-8 w-full rounded-lg border border-line bg-[#f8f8fc] pl-7 pr-7 text-[13px] text-ink outline-none transition-colors placeholder:text-muted/80 hover:border-[#d7d9e6] focus:border-accent-line focus:bg-white disabled:opacity-60"
        />
        {query ? (
          <button
            type="button"
            onClick={() => onQueryChange('')}
            aria-label="清空群搜索"
            title="清空群搜索"
            className="focus-ring absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted transition-colors hover:bg-[#eceef6] hover:text-ink"
          >
            <X className="h-3 w-3" aria-hidden="true" />
          </button>
        ) : null}
      </label>

      <div className="scroll-area mt-1.5 max-h-[40dvh] min-h-[44px] overflow-y-auto rounded-lg border border-line-soft bg-white/60">
        {phase === 'loading' ? (
          <p className="px-2.5 py-3 text-xs text-muted">正在加载群列表…</p>
        ) : filteredGroups.length === 0 ? (
          <p className="px-2.5 py-3 text-xs leading-4 text-muted">
            {keyword
              ? '没有匹配的群'
              : online
                ? '当前账号没有可用群'
                : '无法获取群列表；已同步数据仍可查看'}
          </p>
        ) : (
          <div className="space-y-0.5 p-1">
            {filteredGroups.map((group) => {
              const active = group.groupId === selectedGroupId;
              return (
                <button
                  key={group.groupId}
                  type="button"
                  onClick={() => onSelectGroup(group.groupId)}
                  aria-pressed={active}
                  title={`${group.groupName} · 群号 ${group.groupId}`}
                  className={cx(
                    'focus-ring flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors',
                    active
                      ? 'bg-accent-soft text-accent-strong'
                      : 'text-ink-soft hover:bg-white hover:text-ink',
                  )}
                >
                  <span
                    className={cx(
                      'flex h-5 w-5 shrink-0 items-center justify-center rounded border text-[9px]',
                      active
                        ? 'border-accent-line bg-white/80 text-accent'
                        : 'border-line bg-white/70 text-muted',
                    )}
                    aria-hidden="true"
                  >
                    <Users className="h-3 w-3" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium">
                      {group.groupName}
                    </span>
                    <span className="block truncate text-[10px] text-muted">
                      {group.lastMessageAt ? `最近发言 ${formatLocalDateTime(group.lastMessageAt)}` : '暂无发言时间'}
                    </span>
                  </span>
                  {group.synced ? (
                    <span className="shrink-0 rounded border border-[#c6e6d8] bg-good-soft px-1 py-px text-[9px] font-medium text-good tabular-nums">
                      已同步
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {selectedGroup ? (
        <p className="mt-1.5 break-words text-[10px] leading-4 text-muted">
          {selectedSynced && selectedGroup.lastSyncAt !== null
            ? `已同步 ${selectedGroup.messageCount} 条 · 上次 ${formatLocalDateTime(selectedGroup.lastSyncAt)}`
            : '尚未同步，仅拉取所选群最近 30 天消息'}
        </p>
      ) : null}

      <button
        type="button"
        onClick={onSync}
        disabled={!canSync}
        className="primary-button focus-ring mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-[13px] font-medium text-white transition-[filter,transform] duration-150 disabled:opacity-50 disabled:shadow-none"
      >
        {syncing ? (
          <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
        ) : online ? (
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
        ) : (
          <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
        )}
        {syncing
          ? '正在同步所选群…'
          : !online
            ? '本机 QQ 未连接'
            : selectedGroup === null
              ? '请先选择 QQ 群'
              : selectedSynced
                ? selectedGroup.start && selectedGroup.start > Math.floor(Date.now() / 1000) - 30 * 86400
                  ? '补齐近 30 天并更新'
                  : '同步并分析新增消息'
                : '同步近 30 天并分析'}
      </button>

      {error ? (
        <p role="status" className="mt-1.5 break-words text-[10px] leading-4 text-danger">
          {error}
        </p>
      ) : null}
    </section>
  );
}
