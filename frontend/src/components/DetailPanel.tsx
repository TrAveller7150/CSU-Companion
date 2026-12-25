import {
  ArrowLeft,
  BookOpen,
  CalendarClock,
  FileText,
  GraduationCap,
  MessageSquareText,
  Plus,
  Sparkles,
  TimerReset,
  X,
} from 'lucide-react';
import type { CandidateDisplayKind, CandidateItem, MessageRecord } from '../domain/types';
import { CANDIDATE_FULL_LABELS } from '../domain/rules';
import { cx } from '../lib/cx';
import { formatLocalDateTime } from '../lib/format';

import { ImageEvidence } from './ImageEvidence';

interface DetailPanelProps {
  token?: string|null;
  message: MessageRecord | null;
  groupName: string;
  candidates: CandidateItem[];
  manualMarked: boolean;
  onToggleManual: () => void;
  onBackToList: () => void;
}

const KIND_BOX: Record<CandidateDisplayKind, string> = {
  homework: 'border-[#d9dcff] bg-[#f4f4ff] text-[#5b55d0]',
  exam: 'border-[#d6e8fa] bg-[#f1f8ff] text-[#2f6ba8]',
  postponement: 'border-[#f1dfc7] bg-[#fff8ee] text-[#996126]',
  manual: 'border-accent-line bg-accent-soft text-accent-strong',
};

function CandidateIcon({ kind }: { kind: CandidateDisplayKind }) {
  if (kind === 'homework') return <BookOpen className="h-4 w-4" aria-hidden="true" />;
  if (kind === 'exam') return <GraduationCap className="h-4 w-4" aria-hidden="true" />;
  if (kind === 'postponement') return <TimerReset className="h-4 w-4" aria-hidden="true" />;
  return <Sparkles className="h-4 w-4" aria-hidden="true" />;
}

export function DetailPanel({
  token,
  message,
  groupName,
  candidates,
  manualMarked,
  onToggleManual,
  onBackToList,
}: DetailPanelProps) {
  return (
    <section className="detail-surface flex h-full min-h-0 w-full min-w-0 flex-col">
      <header className="flex shrink-0 items-center gap-2 border-b border-line bg-white/70 px-4 py-3 lg:px-6">
        <button
          type="button"
          onClick={onBackToList}
          aria-label="返回消息列表"
          title="返回消息列表"
          className="focus-ring inline-flex shrink-0 items-center gap-1 rounded-lg border border-line bg-white px-2 py-1.5 text-[11.5px] font-medium text-ink-soft transition-colors hover:bg-[#f5f5fa] hover:text-ink lg:hidden"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          消息
        </button>
        <div className="min-w-0 flex-1">
          <p className="text-[10.5px] font-semibold tracking-[0.14em] text-muted">消息详情</p>
          {message ? (
            <p className="mt-0.5 truncate text-[12px] text-ink-soft">
              {groupName} · {formatLocalDateTime(message.sentAt, true)}
            </p>
          ) : null}
        </div>
      </header>

      {message === null ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-8 pb-16 text-center">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-line bg-white text-muted shadow-[0_1px_2px_rgba(20,20,50,.04)]">
            <MessageSquareText className="h-5 w-5" aria-hidden="true" />
          </div>
          <p className="mt-3 text-[13px] font-medium text-ink">选择一条消息查看详情</p>
          <p className="mt-1 max-w-[280px] text-[11.5px] leading-5 text-muted">
            查看消息原文和时间提示。
          </p>
        </div>
      ) : (
        <div
          key={message.key}
          className="detail-enter scroll-area min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-5 lg:px-6"
        >
          <div className="mx-auto w-full max-w-[760px] space-y-5">
            <section aria-label="消息原文">
              <div className="mb-2 flex items-center justify-between gap-2">
                <h2 className="flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.1em] text-muted">
                  <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                  原文
                </h2>
                <span className="rounded-md border border-line bg-white px-2 py-0.5 text-[10px] text-muted">
                  {message.platform === 'wechat' ? '微信群消息' : 'QQ 群消息'}
                </span>
              </div>
              {message.platform==='wechat' && <ImageEvidence token={token} id={message.id} key={message.key}/>}
              <div className="quote-surface relative overflow-hidden rounded-xl border border-line p-4 shadow-[0_1px_2px_rgba(20,20,50,.03)] sm:p-5">
                <div className="accent-rail absolute inset-y-0 left-0 w-[3px]" aria-hidden="true" />
                <p className="whitespace-pre-wrap break-words pl-2 text-[15px] leading-[1.85] tracking-[0.005em] text-ink">
                  {message.text}
                </p>
              </div>
            </section>

            <section aria-label="消息提示">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="flex items-center gap-2 text-[12px] font-semibold text-ink">
                    消息提示
                    <span className="rounded-md border border-line bg-white px-1.5 py-0.5 text-[10px] font-medium text-muted tabular-nums">
                      {candidates.length}
                    </span>
                  </h2>
                  <p className="mt-0.5 text-[11px] leading-4 text-muted">
                    临时标记仅方便回看，刷新后清除，不会创建待办。
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onToggleManual}
                  title={
                    manualMarked
                      ? '取消临时标记'
                      : '本次浏览中突出显示这条消息'
                  }
                  className={cx(
                    'focus-ring inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11.5px] font-medium transition-colors',
                    manualMarked
                      ? 'border border-line bg-white text-ink-soft hover:border-[#d8dae8] hover:bg-[#f8f8fc] hover:text-ink'
                      : 'border border-accent-line bg-accent-soft text-accent-strong hover:bg-[#e8e6ff]',
                  )}
                >
                  {manualMarked ? (
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  {manualMarked ? '取消标记' : '临时标记'}
                </button>
              </div>

              {candidates.length > 0 && (
                <ol className="mt-3 space-y-2">
                  {candidates.map((candidate) => (
                    <li
                      key={`${candidate.source}-${candidate.kind}`}
                      className="rounded-xl border border-line bg-white px-3.5 py-3 shadow-[0_1px_2px_rgba(20,20,50,.025)]"
                    >
                      <div className="flex items-start gap-3">
                        <div
                          className={cx(
                            'mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border',
                            KIND_BOX[candidate.kind],
                          )}
                        >
                          <CandidateIcon kind={candidate.kind} />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[12.5px] font-medium text-ink">
                              {CANDIDATE_FULL_LABELS[candidate.kind]}
                            </span>
                            <span
                              className={cx(
                                'rounded-md border px-1.5 py-px text-[10px] font-medium',
                                candidate.source === 'rule'
                                  ? 'border-[#d9dcff] bg-[#f4f4ff] text-[#5b55d0]'
                                  : 'border-accent-line bg-accent-soft text-accent-strong',
                              )}
                            >
                              {candidate.source === 'rule' ? '关键词匹配' : '手动'}
                            </span>
                          </div>
                          <p className="mt-1 break-words text-[11.5px] leading-5 text-ink-soft">
                            {candidate.ruleName}
                          </p>
                          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
                            {candidate.suggestedDeadline !== null ? (
                              <span className="inline-flex flex-wrap items-center gap-1.5 text-ink-soft">
                                <CalendarClock
                                  className="h-3.5 w-3.5 text-accent"
                                  aria-hidden="true"
                                />
                                <span>建议截止</span>
                                <span className="font-medium tabular-nums text-ink">
                                  {formatLocalDateTime(candidate.suggestedDeadline)}
                                </span>
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1.5 text-muted">
                                <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>未识别到截止时间，需人工确认</span>
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </li>
                  ))}
                </ol>
              )}

            </section>
          </div>
        </div>
      )}
    </section>
  );
}
