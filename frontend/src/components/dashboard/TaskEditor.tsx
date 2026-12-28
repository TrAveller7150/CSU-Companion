import { useState, type FormEvent } from 'react';
import { Loader2, Sparkles } from 'lucide-react';
import { postAcademic } from '../AcademicPanel';

export interface Task {
  id: number;
  version: number;
  title: string;
  course: string;
  credits?: number;
  deadline: string;
  requirements: string;
  location: string;
  kind: string;
  category: string;
  mandatory: boolean;
  fallback?: boolean;
  overdue: boolean;
  dueSoon: boolean;
  minutes: number | null;
  workload?: string;
  workloadLabel?: string;
  facts?: { risk?: string; riskEvidence?: string; reason?: string; condition?: string; alternative?: string; confidence?: string };
  recommend?: boolean;
  priorityReason?: string;
  assessmentLabel?: string;
  riskLabel?: string;
  leadDays?: number;
  prepareOn?: string;
  note: string;
  slot?: { date: string; start: number; end: number; replaces: string } | null;
}

interface Props {
  token: string;
  task: Task;
  items: { name: string; weight: number }[];
  onSaved: () => void;
  onClose: () => void;
}

const INPUT =
  'focus-ring w-full rounded-lg border border-line bg-white px-2.5 py-1.5 text-xs text-ink outline-none transition-colors placeholder:text-muted/70 focus:border-accent-line disabled:opacity-60';

const WORKLOAD_OPTIONS = [
  { value: '', label: '自动估算' },
  { value: '极小', label: '极小' },
  { value: '较小', label: '较小' },
  { value: '一般', label: '一般' },
  { value: '较大', label: '较大' },
  { value: '极大', label: '极大' },
];

function validDate(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

function validDeadline(value: string): boolean {
  if (!value) return true;
  const m = /^(\d{4}-\d{2}-\d{2})(?: (\d{2}):(\d{2}))?$/.exec(value);
  return Boolean(m && validDate(m[1]) && (m[2] === undefined || (Number(m[2]) <= 23 && Number(m[3]) <= 59)));
}

function intIn(value: string, min: number, max: number): number | null {
  if (!/^\d+$/.test(value.trim())) return null;
  const n = Number(value.trim());
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
}

export function TaskEditor({ token, task, items, onSaved, onClose }: Props) {
  const [title, setTitle] = useState(task.title);
  const [deadline, setDeadline] = useState(task.deadline);
  const [location, setLocation] = useState(task.location);
  const [category, setCategory] = useState(items.some(i=>i.name===task.category) ? task.category : '');
  const [fallback, setFallback] = useState(Boolean(task.fallback));
  const [mandatory, setMandatory] = useState(task.mandatory);
  const [workload, setWorkload] = useState(task.workload ?? '');
  const [note, setNote] = useState(task.note);
  const [slot, setSlot] = useState(task.slot ? { date: task.slot.date, start: String(task.slot.start), end: String(task.slot.end), replaces: task.slot.replaces } : null);
  const [slotEdited, setSlotEdited] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'ai' | 'save' | null>(null);
  const names = items.map((item) => item.name);
  const options = names;

  function editSlot(patch: Partial<{ date: string; start: string; end: string }>) {
    setSlot((current) => (current ? { ...current, ...patch, replaces: '' } : current));
    setSlotEdited(true);
  }

  async function suggest() {
    setError('');
    const dl = deadline.trim();
    if (!validDeadline(dl)) {
      setError('截止时间需为空、YYYY-MM-DD 或 YYYY-MM-DD HH:MM。');
      return;
    }
    setBusy('ai');
    const result = await postAcademic<{ workload: string; deadline: string; location: string; reason: string; slot?:Task['slot'] }>(
      token, 'suggest-task', { id: task.id, version: task.version, note: note.trim(), deadline: dl, location: location.trim(),
        slot:slot && {date:slot.date,start:Number(slot.start),end:Number(slot.end)} },
    );
    if (result.ok) {
      setWorkload(result.data.workload || '');
      const next = result.data.slot;
      if (slot && next && (next.date !== slot.date || String(next.start) !== slot.start || String(next.end) !== slot.end)) {
        editSlot({date:next.date,start:String(next.start),end:String(next.end)});
      }
      if (!slot) setDeadline(result.data.deadline);
      setLocation(result.data.location);
      setReason(result.data.reason);
    } else setError(result.error);
    setBusy(null);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError('');
    const dl = deadline.trim();
    if (!title.trim()) return setError('标题不能为空。');
    if (!validDeadline(dl)) return setError('截止时间需为空、YYYY-MM-DD 或 YYYY-MM-DD HH:MM。');
    let payloadSlot: Task['slot'] = null;
    if (slot) {
      const start = intIn(slot.start, 1, 12);
      const end = intIn(slot.end, 1, 12);
      if (!validDate(slot.date.trim())) return setError('排课日期需为有效的 YYYY-MM-DD。');
      if (start === null || end === null || start > end) return setError('起止节次需为 1–12 的整数，且开始不晚于结束。');
      payloadSlot = { date: slot.date.trim(), start, end, replaces: slot.replaces };
    }
    setBusy('save');
    const result = await postAcademic(token, 'save-plan-task', {
      id: task.id, version: task.version, title: title.trim(), deadline: dl, location: location.trim(),
      category, mandatory, fallback, workload, minutes: workload ? null : task.minutes, note: note.trim(), slot: payloadSlot,
    });
    if (!result.ok) {
      setError(result.error);
      setBusy(null);
      return;
    }
    onSaved();
    onClose();
  }

  return (
    <form onSubmit={submit} noValidate className="space-y-3 text-xs">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label className="block text-xs text-muted sm:col-span-2">
          标题
          <input className={INPUT} value={title} onChange={(e) => setTitle(e.target.value)} disabled={busy !== null} />
        </label>
        {!slot && <label className="block text-xs text-muted">
          截止时间
          <input className={INPUT} value={deadline} onChange={(e) => setDeadline(e.target.value)} placeholder="YYYY-MM-DD 或 YYYY-MM-DD HH:MM" disabled={busy !== null} />
        </label>}
        <label className="block text-xs text-muted">
          地点
          <input className={INPUT} value={location} onChange={(e) => setLocation(e.target.value)} disabled={busy !== null} />
        </label>
        <label className="block text-xs text-muted">
          考核类别
          <select className={INPUT} value={category} onChange={(e) => setCategory(e.target.value)} disabled={busy !== null}>
            <option value="">未选择</option>
            {options.map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
        </label>
        <label className="block text-xs text-muted">
          剩余工作量
          <select className={INPUT} value={workload} onChange={(e) => setWorkload(e.target.value)} disabled={busy !== null}>
            {WORKLOAD_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <label className="block text-xs text-muted sm:col-span-2">
          补充说明
          <textarea className={`${INPUT} min-h-16 resize-y`} rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="例如：老师说开卷" disabled={busy !== null} />
        </label>
      </div>

      <label className="flex cursor-pointer items-center gap-2 text-[11.5px] text-ink">
        <input type="checkbox" checked={mandatory} onChange={(e) => {setMandatory(e.target.checked); if(e.target.checked) setFallback(false);}} disabled={busy !== null} className="h-3.5 w-3.5 accent-[#6258e8]" />
        必须通过此项才能结课
      </label>
      <label className="flex items-center gap-2 text-xs">
        <input type="checkbox" checked={fallback} disabled={mandatory || busy !== null} onChange={e=>setFallback(e.target.checked)}/>
        本次有可接受的替代方案，毕业策略下仅提醒
      </label>

      {slot ? (
        <fieldset className="space-y-2 rounded-lg border border-line-soft bg-[#fafafc] p-2.5">
          <legend className="px-1 text-xs font-medium text-ink-soft">排课安排</legend>
          <div className="grid grid-cols-3 gap-2">
            <label className="block text-xs text-muted">
              日期
              <input className={INPUT} type="date" value={slot.date} onChange={(e) => editSlot({ date: e.target.value })} disabled={busy !== null} />
            </label>
            <label className="block text-xs text-muted">
              起始节次
              <input className={INPUT} type="number" min={1} max={12} step={1} value={slot.start} onChange={(e) => editSlot({ start: e.target.value })} disabled={busy !== null} />
            </label>
            <label className="block text-xs text-muted">
              结束节次
              <input className={INPUT} type="number" min={1} max={12} step={1} value={slot.end} onChange={(e) => editSlot({ end: e.target.value })} disabled={busy !== null} />
            </label>
          </div>
          {slotEdited ? (
            <p role="status" className="text-xs leading-4 text-warn">已修改排课信息，原先被替换的课程将恢复，请核对。</p>
          ) : slot.replaces ? (
            <p className="text-xs leading-4 text-muted">当前替换：{slot.replaces}。修改日期或节次后，原课程将恢复。</p>
          ) : null}
        </fieldset>
      ) : null}

      <div className="rounded-lg border border-accent-line bg-accent-soft/60 p-2.5">
        <button type="button" onClick={() => void suggest()} disabled={busy !== null} className="focus-ring inline-flex items-center gap-1.5 rounded-lg border border-accent-line bg-white px-2.5 py-1.5 text-[11.5px] font-medium text-accent-strong hover:bg-accent-soft disabled:opacity-50">
          {busy === 'ai' ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
          AI 估算与修正
        </button>
        <p className="mt-1.5 text-xs leading-4 text-muted">点击此按钮会将当前任务信息与说明发送至已配置模型，用于估算工作量和修正安排。</p>
        {reason ? <p className="mt-1.5 whitespace-pre-wrap text-xs leading-4 text-ink-soft">模型原因：{reason}（已预填工作量档位、截止时间和地点，请检查修改后再保存。）</p> : null}
      </div>

      {error ? <p role="alert" className="rounded-lg bg-danger-soft px-2.5 py-2 text-[11.5px] text-danger">{error}</p> : null}

      <button type="submit" disabled={busy !== null} className="primary-button focus-ring w-full rounded-lg px-3 py-2 text-xs font-medium text-white disabled:opacity-50">
        {busy === 'save' ? '保存中…' : '保存修改'}
      </button>
    </form>
  );
}
