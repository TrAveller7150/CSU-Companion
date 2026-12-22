import { useMemo } from 'react';
import {
  ArrowLeft,
  Database,
  Inbox,
  Search,
  ShieldAlert,
  Upload,
  X,
} from 'lucide-react';
import type { Notice } from './NoticeBanner';
import { NoticeBanner } from './NoticeBanner';
import type { CandidateKind, MessageRecord } from '../domain/types';
import { CANDIDATE_KIND_LABELS, detectCandidates } from '../domain/rules';
import { cx } from '../lib/cx';
import {
  formatDayLabel,
  formatLocalTime,
  localDayKey,
} from '../lib/format';

interface MessageListProps {
  visibleMessages: MessageRecord[];
  totalMessages: number;
  packageCount: number;
  query: string;
  onQueryChange: (value: string) => void;
  activeSourceLabel: string;
  showSourceLabels: boolean;
  selectedKey: string | null;
  onSelectMessage: (key: string) => void;
  manualCandidateKeys: readonly string[];
  notice: Notice | null;
  systemNotice: Notice | null;
  onDismissNotice: () => void;
  onClearFilters: () => void;
  onImport: () => void;
  onBackToSources: () => void;
  busy: boolean;
  sourceDisplay: string;
  emptySourceNote: string;
  syncAvailable: boolean;
}

const RULE_CHIP_TONES: Record<CandidateKind, string> = {
  homework: 'border-[#d9dcff] bg-[#f4f4ff] text-[#5b55d0]',
  exam: 'border-[#d6e8fa] bg-[#f1f8ff] text-[#2f6ba8]',
  postponement: 'border-[#f1dfc7] bg-[#fff8ee] text-[#996126]',
};

interface DayGroup {
  dayKey: string;
  label: string;
  messages: MessageRecord[];
}

export function MessageList({
  visibleMessages,
  totalMessages,
  packageCount,
  query,
  onQueryChange,
  activeSourceLabel,
  showSourceLabels,
  selectedKey,
  onSelectMessage,
  manualCandidateKeys,
  notice,
  systemNotice,
  onDismissNotice,
  onClearFilters,
  onImport,
  onBackToSources,
  busy,
  sourceDisplay,
  emptySourceNote,
  syncAvailable,
}: MessageListProps) {
  const manualSet = useMemo(() => new Set(manualCandidateKeys), [manualCandidateKeys]);

  const dayGroups = useMemo<DayGroup[]>(() => {
    const groups: DayGroup[] = [];
    for (const message of visibleMessages) {
      const key = localDayKey(message.sentAt);
      const last = groups.length > 0 ? groups[groups.length - 1] : null;
      if (last && last.dayKey === key) {
        last.messages.push(message);
      } else {
        groups.push({
          dayKey: key,
          label: formatDayLabel(message.sentAt),
          messages: [message],
        });
      }
    }
    return groups;
  }, [visibleMessages]);

  const showEmpty = totalMessages === 0;
  const showNoResults = totalMessages > 0 && visibleMessages.length === 0;

  const trimmedQuery = query.trim();
  const conditions: string[] = [];
  if (activeSourceLabel !== '全部来源') {
    conditions.push(`来源群「${activeSourceLabel}」`);
  }
  if (trimmedQuery) {
    conditions.push(`关键词“${trimmedQuery}”`);
  }
  const noResultDescription =
    conditions.length > 0
      ? `当前条件为${conditions.join('、')}。可以调整条件，或清除筛选与搜索后重试。`
      : '当前筛选条件下没有消息，清除筛选后即可查看全部消息。';

  const banners =
    systemNotice || notice ? (
      <div className="space-y-2 px-3 pb-2 pt-3">
        {systemNotice ? <NoticeBanner notice={systemNotice} /> : null}
        {notice ? <NoticeBanner notice={notice} onDismiss={onDismissNotice} /> : null}
      </div>
    ) : null;

  return (
    <section className="flex h-full min-h-0 w-full min-w-0 flex-col border-r border-line bg-panel">
      <header className="shrink-0 border-b border-line bg-white/90 px-4 pb-3 pt-3.5">
        <div className="flex items-start gap-2">
          <button
            type="button"
            onClick={onBackToSources}
            aria-label="返回来源与统计"
            title="返回来源与统计"
            className="focus-ring mt-0.5 rounded-lg border border-line bg-white p-1.5 text-ink-soft transition-colors hover:bg-[#f5f5fa] hover:text-ink lg:hidden"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          </button>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h1 className="truncate text-[15px] font-semibold tracking-[-0.015em] text-ink">
                {activeSourceLabel}
              </h1>
              <span className="shrink-0 rounded-md border border-line bg-[#fafafd] px-1.5 py-0.5 text-[10px] font-medium text-ink-soft tabular-nums">
                {visibleMessages.length} 条
              </span>
            </div>
            <p
              className="mt-1 flex items-center gap-1 text-[10.5px] text-muted"
              title={sourceDisplay}
            >
              <Database className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span className="truncate">{sourceDisplay}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onImport}
            disabled={busy}
            aria-label="导入或补导本机 JSON"
            title="导入 / 补导本机 JSON"
            className="focus-ring mt-0.5 shrink-0 rounded-lg border border-line bg-white p-2 text-ink-soft transition-colors hover:bg-[#f7f7fc] hover:text-ink disabled:opacity-50 lg:hidden"
          >
            <Upload className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="mt-3 flex items-center gap-2">
          <label className="relative block min-w-0 flex-1">
            <span className="sr-only">搜索消息原文</span>
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted"
              aria-hidden="true"
            />
            <input
              type="text"
              value={query}
              onChange={(event) => onQueryChange(event.target.value)}
              placeholder="搜索消息原文…"
              autoComplete="off"
              spellCheck={false}
              className="focus-ring h-9 w-full rounded-lg border border-line bg-[#f8f8fc] pl-8 pr-8 text-[12.5px] text-ink outline-none transition-colors placeholder:text-muted/80 hover:border-[#d7d9e6] focus:border-accent-line focus:bg-white"
            />
            {query ? (
              <button
                type="button"
                onClick={() => onQueryChange('')}
                aria-label="清空搜索"
                title="清空搜索"
                className="focus-ring absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-muted transition-colors hover:bg-[#eceef6] hover:text-ink"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            ) : null}
          </label>
          <span
            className="flex shrink-0 items-center gap-1 rounded-lg border border-[#f0dfc4] bg-warn-soft px-2 py-1.5 text-[10px] font-medium text-warn"
            title="导出包 coverage 始终视为 unverified，不做已核实覆盖"
          >
            <ShieldAlert className="h-3 w-3" aria-hidden="true" />
            覆盖未核实
          </span>
        </div>
      </header>

      <div className="scroll-area min-h-0 flex-1 overflow-y-auto">
        {showEmpty ? (
          <div className="flex min-h-full flex-col">
            {banners}
            <div className="flex flex-1 flex-col items-center justify-center px-8 pb-16 pt-10 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-line bg-white text-muted shadow-[0_1px_2px_rgba(20,20,50,.04)]">
                <Inbox className="h-5 w-5" aria-hidden="true" />
              </div>
              <h2 className="mt-3.5 text-[14px] font-semibold tracking-[-0.01em] text-ink">
                {packageCount > 0 ? '导出包里没有消息' : '还没有消息'}
              </h2>
              <p className="mt-1.5 max-w-[310px] text-[11.5px] leading-5 text-muted">
                {packageCount > 0
                  ? `已载入 ${packageCount} 个文件，但其中没有可显示的消息。可继续补导其他本机 QQ v1 JSON。`
                  : emptySourceNote}
              </p>
              <button
                type="button"
                onClick={onImport}
                disabled={busy}
                className="primary-button focus-ring mt-4 inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-[12px] font-medium text-white transition-[filter,transform] duration-150 disabled:opacity-60 disabled:shadow-none"
              >
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                {busy
                  ? '正在处理…'
                  : packageCount > 0
                    ? '补导本机 JSON'
                    : syncAvailable
                      ? '备用：选择本机 JSON 文件'
                      : '选择本机 JSON 文件'}
              </button>
              <p className="mt-2.5 text-[10.5px] leading-4 text-muted">
                {syncAvailable
                  ? 'QQ 同步写入本机 SQLite · 文件导入仅当前会话'
                  : '仅在本机读取 · 不写入磁盘 · 不发起外部请求'}
              </p>
            </div>
          </div>
        ) : showNoResults ? (
          <div className="flex min-h-full flex-col">
            {banners}
            <div className="flex flex-1 flex-col items-center justify-center px-8 pb-16 pt-10 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-line bg-white text-muted shadow-[0_1px_2px_rgba(20,20,50,.04)]">
                <Search className="h-5 w-5" aria-hidden="true" />
              </div>
              <h2 className="mt-3.5 text-[14px] font-semibold tracking-[-0.01em] text-ink">
                没有符合条件的消息
              </h2>
              <p className="mt-1.5 max-w-[310px] break-words text-[11.5px] leading-5 text-muted">
                {noResultDescription}
              </p>
              <button
                type="button"
                onClick={onClearFilters}
                className="focus-ring mt-4 inline-flex items-center gap-1.5 rounded-lg border border-line bg-white px-3 py-1.5 text-[12px] font-medium text-ink-soft transition-colors hover:border-[#d8dae8] hover:bg-[#f8f8fc] hover:text-ink"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
                清除筛选与搜索
              </button>
            </div>
          </div>
        ) : (
          <>
            {banners}
            {dayGroups.map((group) => (
              <section key={group.dayKey} aria-label={group.label}>
                <div className="sticky top-0 z-10 flex items-center justify-between border-b border-line-soft bg-white/90 px-4 py-1.5 backdrop-blur-sm">
                  <span className="text-[10.5px] font-medium text-ink-soft">{group.label}</span>
                  <span className="text-[10px] tabular-nums text-muted">
                    {group.messages.length} 条
                  </span>
                </div>
                <div>
                  {group.messages.map((message) => {
                    const selected = selectedKey === message.key;
                    const ruleCandidates = detectCandidates(message.text, message.sentAt);
                    const manual = manualSet.has(message.key);
                    const hasBadges = ruleCandidates.length > 0 || manual;
                    return (
                      <button
                        key={message.key}
                        type="button"
                        onClick={() => onSelectMessage(message.key)}
                        aria-current={selected ? 'true' : undefined}
                        title={`${message.groupAlias} · 账号 ${message.accountAlias}`}
                        className={cx(
                          'focus-ring-inset block w-full border-b border-line-soft px-4 py-2.5 text-left transition-colors',
                          selected ? 'row-selected' : 'hover:bg-[#f8f8fc]',
                        )}
                      >
                        <div className="flex items-center gap-2">
                          {showSourceLabels ? (
                            <span className="min-w-0 truncate text-[10.5px] font-medium text-accent-strong/85">
                              {message.groupAlias}
                            </span>
                          ) : (
                            <span className="min-w-0 truncate text-[10.5px] text-muted">
                              账号 {message.accountAlias}
                            </span>
                          )}
                          <span className="ml-auto shrink-0 font-mono text-[10.5px] tabular-nums text-muted">
                            {formatLocalTime(message.sentAt)}
                          </span>
                        </div>
                        <p className="mt-1 line-clamp-2 whitespace-pre-wrap break-words text-[12.5px] leading-[1.55] text-ink">
                          {message.text}
                        </p>
                        {hasBadges ? (
                          <div className="mt-1.5 flex flex-wrap items-center gap-1">
                            {ruleCandidates.map((candidate) => (
                              <span
                                key={candidate.kind}
                                className={cx(
                                  'rounded-md border px-1.5 py-px text-[10px] font-medium leading-4',
                                  RULE_CHIP_TONES[candidate.kind],
                                )}
                              >
                                {CANDIDATE_KIND_LABELS[candidate.kind]}
                              </span>
                            ))}
                            {manual ? (
                              <span className="rounded-md border border-accent-line bg-accent-soft px-1.5 py-px text-[10px] font-medium leading-4 text-accent-strong">
                                人工
                              </span>
                            ) : null}
                          </div>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </section>
            ))}
            <div className="h-5" aria-hidden="true" />
          </>
        )}
      </div>
    </section>
  );
}
