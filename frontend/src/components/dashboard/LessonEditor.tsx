import { useState } from 'react';
import { postAcademic } from '../AcademicPanel';
import { beijingTodayIso, type TimetableCourse } from '../../domain/calendar';

interface Lesson {
  date: string;
  start: number;
  end: number;
  location: string;
  cancel: boolean;
}
export interface PlanTable {
  firstMonday: string;
  importedAt: string;
  courses: TimetableCourse[];
  original?: TimetableCourse[];
  changes?: (Lesson & {idx: number; week: number})[];
}

const input = 'mt-1 w-full rounded-lg border border-line bg-white p-2 text-sm text-ink';

export function LessonEditor({ table, token, onSaved }: {
  table: PlanTable; token: string; onSaved: () => void;
}) {
  const today = beijingTodayIso();
  const lessons = (table.original ?? []).flatMap((c, idx) => c.weeks.map(week => {
    const offset = (week - 1) * 7 + (c.dayOfWeek + 6) % 7;
    const date = new Date(Date.parse(table.firstMonday) + offset * 86400000).toISOString().slice(0, 10);
    const change = table.changes?.find(i => i.idx === idx && i.week === week);
    const original = {date, start:c.periodStart, end:c.periodEnd, location:c.location, cancel:false};
    return {idx, week, original, change, course:c.course};
  })).sort((a,b) => a.original.date.localeCompare(b.original.date) || a.original.start - b.original.start);
  const [index, setIndex] = useState(Math.max(0, lessons.findIndex(l => l.original.date >= today)));
  const current = lessons[index];
  const [draft, setDraft] = useState<Lesson>(current.change ?? current.original);
  const [note, setNote] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  async function send(action: string, undo = false) {
    setBusy(true);
    const preview = action === 'suggest-lesson';
    const result = await postAcademic<Lesson>(token, action, preview ? {note, original:draft} :
      {...draft, idx:current.idx, week:current.week, stamp:table.importedAt, undo});
    setBusy(false);
    if (!result.ok) return setMessage(result.error);
    if (!preview) return onSaved();
    setDraft(result.data);
    setMessage('已填入建议，请核对后确认。');
  }
  return <fieldset disabled={busy} className="space-y-4 text-sm text-ink-soft">
    <label className="block">原课次 · 仅修改这一次
      <select className={input} value={index} onChange={e => {
        const i = Number(e.target.value);
        setIndex(i); setDraft(lessons[i].change ?? lessons[i].original); setNote(''); setMessage('');
      }}>
        {lessons.map(({original:o,course,change},i) => <option value={i} key={i}>
          {o.date} · {o.start}–{o.end} 节 · {course}{change ? '（已调整）' : ''}
        </option>)}
      </select>
    </label>
    <textarea className={input} aria-label="调课说明" value={note} placeholder="例如，老师说这次课调到周五下午第三大节"
      onChange={e => setNote(e.target.value)} />
    <button disabled={!note.trim()} className="text-accent-strong disabled:opacity-50" onClick={() => send('suggest-lesson')}>将说明和当前时间地点发给模型，预览调整</button>
    <label className="flex gap-2"><input type="checkbox" checked={draft.cancel} onChange={e=>setDraft({...draft,cancel:e.target.checked})}/>本次停课</label>
    {!draft.cancel && <>
      <label className="block">上课日期<input type="date" className={input} value={draft.date} onChange={e=>setDraft({...draft,date:e.target.value})}/></label>
      <div className="grid grid-cols-2 gap-3">{(['start','end'] as const).map(k=><label key={k}>{k==='start'?'起始':'结束'}节次
        <input className={input} type="number" min={1} max={12} value={draft[k]} onChange={e=>setDraft({...draft,[k]:Number(e.target.value)})}/>
      </label>)}</div>
      <label className="block">地点<input className={input} value={draft.location} onChange={e=>setDraft({...draft,location:e.target.value})}/></label>
    </>}
    <p role="status">{busy ? '处理中…' : message}</p>
    <div className="flex justify-end gap-4">
      {current.change && <button onClick={()=>send('save-lesson',true)}>恢复原课次</button>}
      <button className="primary-button rounded-lg px-4 py-2 text-white" onClick={()=>send('save-lesson')}>确认调整</button>
    </div>
  </fieldset>;
}
