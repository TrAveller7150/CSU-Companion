import {
  ArrowLeft,
  BookOpen,
  CalendarClock,
  FileText,
  GraduationCap,
  MessageSquareText,
  Plus,
  ShieldAlert,
  Sparkles,
  TimerReset,
  X,
} from 'lucide-react';
import type { CandidateDisplayKind, CandidateItem, MessageRecord } from '../domain/types';
import { CANDIDATE_FULL_LABELS } from '../domain/rules';
import { cx } from '../lib/cx';
import { formatLocalDateTime } from '../lib/format';
import { AcademicPanel } from './AcademicPanel';

interface DetailPanelProps {
  message: MessageRecord | null;
  launcherToken: string | null;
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
  message,
  launcherToken,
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
              {message.groupAlias} · 账号 {message.accountAlias}
            </p>
          ) : null}
        </div>
        {message ? (
          <span className="hidden shrink-0 rounded-md border border-line bg-white px-2 py-1 font-mono text-[10px] text-muted sm:inline-flex">
            #{message.id.slice(0, 8)}
          </span>
        ) : null}
      </header>

      {message === null ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-8 pb-16 text-center">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-line bg-white text-muted shadow-[0_1px_2px_rgba(20,20,50,.04)]">
            <MessageSquareText className="h-5 w-5" aria-hidden="true" />
          </div>
          <p className="mt-3 text-[13px] font-medium text-ink">选择一条消息查看详情</p>
          <p className="mt-1 max-w-[280px] text-[11.5px] leading-5 text-muted">
            原文、规则候选与手工标记会显示在这里。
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
                  QQ 群消息
                </span>
              </div>
              <div className="quote-surface relative overflow-hidden rounded-xl border border-line p-4 shadow-[0_1px_2px_rgba(20,20,50,.03)] sm:p-5">
                <div className="accent-rail absolute inset-y-0 left-0 w-[3px]" aria-hidden="true" />
                <p className="whitespace-pre-wrap break-words pl-2 text-[15px] leading-[1.85] tracking-[0.005em] text-ink">
                  {message.text}
                </p>
              </div>
            </section>

            <AcademicPanel message={message} token={launcherToken} />

            <section aria-label="消息信息">
              <dl className="grid grid-cols-1 gap-x-6 gap-y-2.5 rounded-xl border border-line bg-white/75 px-4 py-3.5 sm:grid-cols-2">
                <div>
                  <dt className="text-[10.5px] text-muted">发送时间</dt>
                  <dd className="mt-0.5 text-[12px] tabular-nums text-ink-soft">
                    {formatLocalDateTime(message.sentAt, true)}
                  </dd>
                </div>
                <div>
                  <dt className="text-[10.5px] text-muted">来源群</dt>
                  <dd className="mt-0.5 break-words text-[12px] text-ink-soft">
                    {message.groupAlias}
                  </dd>
                </div>
                <div>
                  <dt className="text-[10.5px] text-muted">账号</dt>
                  <dd className="mt-0.5 break-words text-[12px] text-ink-soft">
                    {message.accountAlias}
                  </dd>
                </div>
                <div>
                  <dt className="text-[10.5px] text-muted">平台</dt>
                  <dd className="mt-0.5 text-[12px] text-ink-soft">QQ（platform=qq）</dd>
                </div>
                <div className="sm:col-span-2">
                  <dt className="text-[10.5px] text-muted">导出文件</dt>
                  <dd className="mt-0.5 break-words text-[12px] text-ink-soft">
                    {message.sourceFiles.join('、')}
                  </dd>
                </div>
                <div className="sm:col-span-2">
                  <dt className="text-[10.5px] text-muted">消息标识</dt>
                  <dd className="mt-1 break-all rounded-lg border border-line-soft bg-[#f8f8fc] px-2.5 py-1.5 font-mono text-[10.5px] leading-4 text-ink-soft">
                    {message.id}
                  </dd>
                </div>
              </dl>
            </section>

            <section aria-label="候选标记">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="flex items-center gap-2 text-[12px] font-semibold text-ink">
                    候选
                    <span className="rounded-md border border-line bg-white px-1.5 py-0.5 text-[10px] font-medium text-muted tabular-nums">
                      {candidates.length}
                    </span>
                  </h2>
                  <p className="mt-0.5 text-[11px] leading-4 text-muted">
                    规则仅做确定性关键词标记，不会自动创建任务。
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onToggleManual}
                  title={
                    manualMarked
                      ? '取消手工标记（规则候选仍保留）'
                      : '把这条消息手工标为候选'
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
                  {manualMarked ? '取消候选' : '标为候选'}
                </button>
              </div>

              {candidates.length === 0 ? (
                <div className="mt-3 rounded-xl border border-dashed border-[#d7d9e6] bg-white/55 px-4 py-5 text-center">
                  <Sparkles className="mx-auto h-4 w-4 text-muted" aria-hidden="true" />
                  <p className="mt-2 text-[12px] font-medium text-ink-soft">未命中规则候选</p>
                  <p className="mt-0.5 text-[11px] leading-5 text-muted">
                    如这条消息值得跟进，可点击右上角“标为候选”。
                  </p>
                </div>
              ) : (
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
                              {candidate.source === 'rule' ? '规则候选' : '手工标记'}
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

              <p className="mt-3 flex items-start gap-1.5 text-[10.5px] leading-4 text-muted">
                <ShieldAlert className="mt-px h-3 w-3 shrink-0" aria-hidden="true" />
                <span>
                  候选为会话内标记，仅作整理参考；覆盖状态保持未核实，规则结果不替代人工确认。
                </span>
              </p>
            </section>
          </div>
        </div>
      )}
    </section>
  );
}
