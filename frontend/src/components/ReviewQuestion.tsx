import { useState } from 'react';
import type { Review } from './AcademicPanel';

import { ImageEvidence } from './ImageEvidence';

export function ReviewQuestion({item,source,onAnswer,onEdit,token}:{token?:string|null;item:Review;source:string;onAnswer:(answer:string,action:'accept'|'ignore'|'reply')=>Promise<void>;onEdit:()=>void}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const question = item.question?.trim() || `这条来自${source}的消息，需要怎么处理？`;
  const mainLabel = question.includes('符合吗') ? '符合，加入待办' : '确认加入';

  async function act(answer: string, action: 'accept' | 'ignore' | 'reply') {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await onAnswer(answer, action);
      if (action === 'reply') setText('');
    } catch (e) {
      setError(typeof e === 'string' ? e : e instanceof Error ? e.message : '操作未完成，请稍后再试');
    } finally {
      setBusy(false);
    }
  }

  function send() {
    const value = text.trim();
    if (value) void act(value, 'reply');
  }

  return (
    <div className="rounded-xl border border-line bg-canvas p-4 shadow-sm">
      <div className="text-xs text-ink-soft">来源 · {source}</div>
      {item.message.groupAlias.endsWith('@chatroom') && <ImageEvidence token={token} id={item.message.id} key={item.message.id}/>}
      <div className="mt-2 max-h-36 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-line bg-canvas p-3 text-sm leading-6 text-ink">
        {item.message.text}
      </div>
      <p className="mt-3 text-sm font-medium text-ink">{question}</p>
      <p className="mt-1 text-xs text-ink-soft">{item.draft.title}{item.replacement ? ' · 核对前保留原课表' : item.draft.deadline ? ` · ${item.draft.deadline}` : ' · 未给出确切时间，不设置提醒'}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {item.updateDeadline && <button type="button" className="primary-button rounded-lg px-3 py-2 text-sm text-white" disabled={busy} onClick={()=>void act('确认更新截止时间','reply')}>更新截止时间</button>}
        {item.awaitingTime && <button type="button" className="rounded-lg border border-line px-3 py-2 text-sm text-ink-soft" disabled={busy} onClick={()=>void act('先记为待办','accept')}>先记为待办</button>}
        {item.delegate && <button type="button" className="rounded-lg border border-line px-3 py-2 text-sm text-ink-soft" disabled={busy} onClick={()=>void act('这次由组员负责','reply')}>这次由组员负责</button>}
        {item.quick && (
          <button type="button" className="primary-button rounded-lg px-3 py-2 text-sm text-white disabled:opacity-50" disabled={busy} onClick={() => void act(mainLabel, 'accept')}>
            {busy ? '处理中…' : mainLabel}
          </button>
        )}
        <button type="button" className="rounded-lg border border-line px-3 py-2 text-sm text-ink-soft disabled:opacity-50" disabled={busy} onClick={() => void act('与我无关', 'ignore')}>与我无关</button>
        <button type="button" className="rounded-lg border border-line px-3 py-2 text-sm text-ink-soft disabled:opacity-50" disabled={busy} onClick={onEdit}>手动修正</button>
      </div>
      <div className="mt-3 flex gap-2">
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) send(); }}
          maxLength={300} placeholder={item.replacement ? '补充原课周次、实验日期和节次' : item.awaitingTime ? (item.draft.deadline ? '例如第5-6节、下午2:30' : '例如明天、12月30日第5-6节') : '直接回答，如我符合、已交了、明天第5-6节'}
          aria-label="回答助手"
          disabled={busy}
          className="min-w-0 flex-1 rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink outline-none focus:border-accent-strong disabled:opacity-50"
        />
        <button type="button" className="rounded-lg border border-line px-3 py-2 text-sm text-accent-strong disabled:opacity-50" disabled={busy || !text.trim()} onClick={send}>回答</button>
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-accent-strong">{error}</p>}
    </div>
  );
}
