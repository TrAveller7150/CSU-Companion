import { useState } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import { postAcademic } from '../AcademicPanel';
interface Suggestion { id: number; version: number; title: string; quote: string; workload: string; reason: string; question?: string; }
function isSuggestion(value: unknown): value is Suggestion {
  if (typeof value !== 'object' || value === null) return false;
  const item = value as Record<string, unknown>;
  return ['id', 'version'].every((key) => typeof item[key] === 'number') && ['title', 'quote'].every((key) => typeof item[key] === 'string') && (typeof item.question === 'string' || (typeof item.workload === 'string' && typeof item.reason === 'string'));
}
export function ReviewPlan({ token, onSaved, onCheck }: { token: string; onSaved: () => void; onCheck:(id:number)=>void }) {
  const [open, setOpen] = useState(false); const [consent, setConsent] = useState(false);
  const [loading, setLoading] = useState(false); const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null); const [suggestions, setSuggestions] = useState<Suggestion[] | null>(null);
  async function load(): Promise<void> {
    if (!consent || loading) return;
    setLoading(true); setError(null);
    try {
      const result = await postAcademic<{ suggestions?: unknown }>(token, 'review-plan', { consent: true });
      if (!result.ok) { setError(result.error); return; }
      if (!Array.isArray(result.data.suggestions)) { setError('复核结果格式无效'); return; }
      setSuggestions(result.data.suggestions.filter(isSuggestion));
    } finally { setLoading(false); }
  }
  async function accept(suggestion: Suggestion): Promise<void> {
    setBusyId(suggestion.id); setError(null);
    try {
      const result = await postAcademic<unknown>(token, 'accept-review', suggestion);
      if (!result.ok) { setError(result.error); return; }
      setSuggestions((current) => (current ?? []).filter((item) => item.id !== suggestion.id));
      onSaved();
    } finally { setBusyId(null); }
  }
  function skip(id: number): void { setSuggestions((current) => (current ?? []).filter((item) => item.id !== id)); }
  const btn = 'focus-ring inline-flex items-center gap-1 rounded-md border border-line bg-white px-2 py-1 text-[10.5px] font-medium text-ink-soft hover:bg-[#f5f5fa] disabled:opacity-50';
  return (
    <div className="border-t border-line-soft px-4 py-2.5 text-[11px]">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-ink">工作量与适用条件</span>
        <button type="button" onClick={() => setOpen((value) => !value)} aria-expanded={open} className="focus-ring rounded-lg border border-line bg-white px-2.5 py-1 text-[11px] font-medium text-ink-soft hover:bg-[#f5f5fa]">AI 复核前三项</button>
      </div>
      {open ? (
        <div className="mt-2 space-y-2">
          {error ? (
            <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-[#f3d6dc] bg-danger-soft px-2.5 py-1.5 text-[10.5px] text-danger">
              <span className="break-words">{error}</span>
              {suggestions === null && !loading && consent ? <button type="button" onClick={() => void load()} className={btn}><RefreshCw className="h-3 w-3" aria-hidden="true" />重试</button> : null}
            </div>
          ) : null}
          {suggestions === null ? (
            <div className="space-y-1.5 rounded-lg border border-[#f1dfc7] bg-[#fffaf1] px-2.5 py-2 text-[10.5px] leading-5 text-ink-soft">
              <p>将向已配置的模型发送前三项任务的名称、课程、截止时间及要求摘要，可能包含私人信息。</p>
              <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} className="h-3.5 w-3.5 accent-[#6258e8]" />我已知情并同意发送</label>
              <button type="button" disabled={!consent || loading} onClick={() => void load()} className={btn}>{loading ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> : null}{loading ? '正在复核前三项…' : '确认并发送'}</button>
            </div>
          ) : loading ? <p className="text-[10.5px] text-muted">正在复核前三项…</p> : suggestions.length === 0 ? <p className="text-[10.5px] text-muted">暂无复核建议。</p> : (
            suggestions.map((item) => (
              <div key={`${item.id}-${item.version}`} className="rounded-lg border border-line-soft bg-white px-2.5 py-2">
                <div className="flex flex-wrap items-center justify-between gap-1.5"><span className="font-medium text-ink">{item.title || '未命名任务'}</span><span className="rounded-md border border-line bg-[#fbfbff] px-1.5 py-0.5 text-[10px] text-ink-soft">{item.question ? '适用条件' : '建议档位 · '+item.workload}</span></div>
                <p className="mt-1 break-words text-[10.5px] leading-5 text-muted">引用依据：{item.quote || '（无）'}</p>
                <p className="break-words text-[10.5px] leading-5 text-ink-soft">{item.question || item.reason}</p>
                <div className="mt-1.5 flex items-center gap-2">
                  <button type="button" disabled={busyId !== null} onClick={() => item.question ? onCheck(item.id) : void accept(item)} className={btn}>{busyId === item.id ? '采纳中…' : item.question ? '核对任务' : '采纳'}</button>
                  <button type="button" disabled={busyId !== null} onClick={() => skip(item.id)} className={btn}>略过</button>
                </div>
              </div>
            )))}
        </div>
      ) : null}
    </div>
  );
}
