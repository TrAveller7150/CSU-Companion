import { useEffect, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import { formatLocalDateTime } from '../lib/format';
import { postAcademic } from './AcademicPanel';

type Results = { total: number; items: { group: string; sentAt: number; text: string }[] };

export function WeChatHistory({ token }: { token: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [result, setResult] = useState<Results>();
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setResult(undefined);
    setError('');
    const timer = window.setTimeout(async () => {
      const r = await postAcademic<Results>(token, 'wechat-search', { query, offset }, controller.signal);
      if (controller.signal.aborted) return;
      if (r.ok) setResult(r.data);
      else setError(r.error);
    }, 180);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [open, token, query, offset]);

  return <>
    <button type="button" className="focus-ring inline-flex items-center gap-1 rounded-lg border border-line bg-white px-3 py-2 text-xs text-ink-soft"
      onClick={() => { setOpen(true); dialog.current?.showModal(); }}>
      <Search size={14} />查微信记录
    </button>
    <dialog ref={dialog} aria-label="查找微信记录" className="m-auto w-[min(94vw,600px)] rounded-2xl bg-white p-5 text-left text-sm text-ink shadow-xl backdrop:bg-slate-950/40"
      onClose={() => { setOpen(false); setResult(undefined); setOffset(0); setQuery(''); }}>
      <header className="flex items-center justify-between">
        <strong>已导入的微信文字、公告和图片 OCR</strong>
        <button type="button" aria-label="关闭查找" onClick={() => dialog.current?.close()}><X size={18} /></button>
      </header>
      <input type="search" className="my-3 w-full rounded-xl border border-line p-3" value={query} maxLength={150}
        placeholder="群名、关键词或日期，如 2026-12-21 实验课" aria-label="搜索已导入微信消息"
        onChange={e => { setQuery(e.target.value); setOffset(0); }} />
      <p className="text-xs text-muted" role="status">{error || (!result ? '查找中…' : result.total ?
        '找到 ' + result.total + ' 条 · 北京时间 · 最新在前' : query ? '没有匹配的记录' : '尚未导入微信消息')}</p>
      <div className="mt-2 max-h-[55vh] overflow-y-auto" key={offset + query}>
        {result?.items.map((row, i) => <article key={i} className="border-t border-line py-3">
          <div className="text-xs text-ink-soft">{row.group} · {formatLocalDateTime(row.sentAt, true)}</div>
          <p className="mt-1 whitespace-pre-wrap break-words leading-6">{row.text}</p>
        </article>)}
      </div>
      {result && result.total > 30 && <div className="mt-3 flex justify-between text-accent-strong">
        <button disabled={!offset} onClick={() => setOffset(offset - 30)}>上一页</button>
        <button disabled={offset + 30 >= result.total} onClick={() => setOffset(offset + 30)}>下一页</button>
      </div>}
    </dialog>
  </>;
}
