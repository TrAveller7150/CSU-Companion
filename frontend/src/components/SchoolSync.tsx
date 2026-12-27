import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Loader2, X } from 'lucide-react';
import { postAcademic } from './AcademicPanel';
interface Grade { semester: string; course: string; score: string; credits: string }
interface Status { verified: boolean; running: boolean; phase: string; message: string; semester: string; courseCount: number; updated: string; grades: Grade[]; needsMonday?: boolean; needsConfirm?: boolean }
const BTN = 'focus-ring inline-flex items-center justify-center gap-1.5 rounded-lg border border-line bg-white px-2.5 py-1.5 text-[11px] font-medium text-ink-soft hover:bg-[#f5f5fa] disabled:opacity-50';
const PRIMARY = 'primary-button focus-ring inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs text-white disabled:opacity-50';
const INPUT = 'focus-ring w-full rounded-lg border border-line bg-white px-2.5 py-1.5 text-xs text-ink outline-none';
const CELL = 'px-2 py-1.5';
export function SchoolSync({ token, onSaved, required = false, compact = false }: { token: string; required?: boolean; compact?: boolean; onSaved: () => void }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [open, setOpen] = useState(false);
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [firstMonday, setFirstMonday] = useState('');
  const [gradesOpen, setGradesOpen] = useState(false);
  const [term, setTerm] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const refreshNeeded = useRef(false);
  useEffect(() => {
    let alive = true;
    void postAcademic<Status>(token, 'school-status', {}).then(result => {
      if (!alive) return;
      if (!result.ok) { setError(result.error); return; }
      setStatus(result.data);
      if (result.data.running) refreshNeeded.current = true;
      if (required && result.data.verified) refreshNeeded.current = true;
    });
    return () => { alive = false; };
  }, [token, required]);
  useEffect(() => {
    const el = dialog.current;
    if (open && el && !el.open) el.showModal?.();
    else if (!open) el?.close?.();
  }, [open]);
  useEffect(() => {
    if (!status?.running || status.needsMonday || status.needsConfirm) return;
    let alive = true;
    const timer = window.setInterval(() => {
      void postAcademic<Status>(token, 'school-status', {}).then(result => {
        if (!alive) return;
        if (result.ok) { setStatus(result.data); setError(''); }
        else setError(result.error);
      });
    }, 2000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [token, status?.running, status?.needsMonday, status?.needsConfirm]);
  useEffect(() => {
    if (!status || !refreshNeeded.current) return;
    if (!status.running && !status.needsMonday && !status.needsConfirm) {
      refreshNeeded.current = false;
      if (!required || status.verified) onSaved();
    }
  }, [status, onSaved, required]);
  async function start() {
    if (busy || status?.running) return;
    setBusy(true); setError('');
    const result = await postAcademic<Status>(token, 'school-start', {remember});
    setBusy(false); if (!result.ok) { refreshNeeded.current = false; setError(result.error); return; }
    refreshNeeded.current = true;
    setStatus(result.data);
  }
  async function apply() {
    if (busy) return;
    if (status?.needsMonday && !firstMonday) { setError('请选择第 1 周周一'); return; }
    setBusy(true); setError(''); refreshNeeded.current = true;
    const result = await postAcademic<Status>(token, 'school-apply', { firstMonday });
    setBusy(false); if (!result.ok) { refreshNeeded.current = false; setError(result.error); return; }
    setStatus(result.data);
    if (!result.data.needsMonday && !result.data.needsConfirm) setFirstMonday('');
  }
  function skip() {
    setOpen(false); setError(''); setGradesOpen(false); setFirstMonday('');
    if (status?.running || !status?.needsConfirm && !status?.needsMonday) return;
    refreshNeeded.current = false;
    void postAcademic<Status>(token, 'school-skip', {}).then(result => {
      if (result.ok) setStatus(result.data);
      else setError(result.error);
    });
  }
  const grades = status?.grades ?? [];
  const semesters = Array.from(new Set(grades.map(grade => grade.semester).filter(Boolean)));
  const selectedTerm = semesters.includes(term) ? term : '';
  const shownGrades = selectedTerm ? grades.filter(grade => grade.semester === selectedTerm) : grades;
  const summary = !status ? '正在读取导入记录…' : status.updated
    ? `上次导入 ${status.updated} · ${status.semester || '学期未定'} · ${status.courseCount} 门课`
    : status.courseCount > 0 ? `已导入 ${status.semester || '课表'} · ${status.courseCount} 门课` : '尚未导入教务课表';
  const content = <>
        {status?.message ? (
          <div role="status" className="mb-3 flex items-start gap-2 rounded-lg bg-canvas px-3 py-2 text-xs leading-5 text-ink-soft">
            {status.running ? <Loader2 size={14} className="mt-0.5 shrink-0 animate-spin" /> : null}
            <span className="break-words">{status.message}</span>
          </div>
        ) : null}
        {!status ? <p className="text-xs leading-5 text-ink-soft">{error || '正在读取教务导入记录…'}{error && <button className={BTN} onClick={()=>window.location.reload()}>重试</button>}</p> : status.needsMonday || status.needsConfirm ? (
          <>
            {status.needsMonday ? <label className="mb-3 block text-xs text-ink-soft"><span className="mb-1 block">第 1 周周一 · <a href="https://www.csu.edu.cn/cyxx.htm" target="_blank" rel="noreferrer" className="underline">查看中南大学校历</a></span><input type="date" value={firstMonday} onChange={event => { setFirstMonday(event.target.value); setError(''); }} disabled={busy} className={INPUT} /></label> : null}
            {status.needsConfirm ? <p className="mb-3 rounded-lg border border-[#f1dfc7] bg-[#fffaf1] px-3 py-2 text-xs leading-5 text-warn">学校课表有变化。替换后，原来的单次调课和停课将不再生效。</p> : null}
            {error ? <p role="alert" className="mb-3 rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger">{error}</p> : null}
            <div className="flex flex-wrap items-center justify-end gap-2">
              {!required && <button type="button" className={BTN} onClick={skip}>稍后</button>}
              <button type="button" className={PRIMARY} onClick={() => void apply()} disabled={busy || (status.needsMonday && !firstMonday)}>{status.needsConfirm ? '替换现有课表' : '应用课表'}</button>
            </div>
          </>
        ) : (
          <>
            <p className="text-xs leading-5 text-ink-soft">仅在学校统一认证页输入密码和验证码。若浏览器提示访问风险，请核对教务域名 csujwc.its.csu.edu.cn，自行决定是否继续。</p>
            <p className="mt-2 text-xs leading-5 text-ink-soft">同步课表、成绩、选课结果、培养方案和学业进度后，登录窗口会关闭。成绩与学分明细仅保存在本机，不发送给模型。</p>
            <label className="mt-3 flex items-start gap-2 text-xs leading-5 text-ink-soft">
              <input type="checkbox" className="mt-1" checked={remember} disabled={busy || status.running} onChange={e=>setRemember(e.target.checked)}/>
              <span>在此电脑复用教务浏览器。登录过期需重新认证，是否保存密码由浏览器询问。共用电脑请取消勾选，使用临时窗口。</span>
            </label>
            {error ? <p role="alert" className="mt-3 rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger">{error}</p> : null}
            <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
              {!required && <button type="button" className={BTN} onClick={skip}>稍后</button>}
              <button type="button" className={PRIMARY + (required ? ' w-full min-h-11 text-sm' : '')} onClick={() => void start()} disabled={busy || status.running}>{status.running ? <Loader2 size={14} className="animate-spin" /> : null}{status.running ? '正在同步教务…' : '登录中南大学教务'}</button>
            </div>
          </>
        )}
        {grades.length > 0 ? (
          <div className="mt-4 border-t border-line-soft pt-3">
            <button type="button" aria-expanded={gradesOpen} onClick={() => setGradesOpen(value => !value)} className="focus-ring inline-flex items-center gap-1 text-xs font-medium text-accent-strong hover:underline">{gradesOpen ? '收起成绩' : `展开成绩（${grades.length}）`}{gradesOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}</button>
            {gradesOpen ? (
              <div className="mt-2 space-y-2">
                <label className="flex items-center justify-between gap-2 text-[11px] text-muted"><span>按学期筛选</span><select aria-label="按学期过滤成绩" value={selectedTerm} onChange={event => setTerm(event.target.value)} className="focus-ring rounded-lg border border-line bg-white px-2 py-1 text-[11px] text-ink outline-none"><option value="">全部学期</option>{semesters.map(semester => <option key={semester} value={semester}>{semester}</option>)}</select></label>
                <div className="max-h-64 overflow-auto rounded-lg border border-line-soft">
                  <table className="w-full border-collapse text-left text-[11px]">
                    <thead className="sticky top-0 bg-canvas text-muted"><tr>{['学期', '课程', '成绩', '学分'].map(title => <th key={title} className={CELL}>{title}</th>)}</tr></thead>
                    <tbody>
                      {shownGrades.map((grade, index) => <tr key={`${grade.semester}-${grade.course}-${index}`} className="border-t border-line-soft text-ink-soft">
                        <td className={`${CELL} whitespace-nowrap`}>{grade.semester || '—'}</td>
                        <td className={`${CELL} break-words`}>{grade.course}</td>
                        <td className={`${CELL} whitespace-nowrap tabular-nums`}>{grade.score || '—'}</td>
                        <td className={`${CELL} whitespace-nowrap tabular-nums`}>{grade.credits || '—'}</td>
                      </tr>)}
                      {shownGrades.length === 0 ? <tr><td colSpan={4} className="px-2 py-3 text-center text-muted">该学期暂无成绩</td></tr> : null}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
  </>;
  if (required && status?.verified && !status.running && !status.needsMonday && !status.needsConfirm) {
    return <p className="text-sm text-good">已导入 {status.courseCount} 门课程，读取 {grades.length} 条成绩。</p>;
  }
  if (required) return content;
  return (
    <>
      <div className={compact ? 'flex items-center gap-2 text-xs text-ink-soft' : 'flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-white px-4 py-3 text-xs text-ink-soft'}>
        {error && !open ? <span role="alert" className="text-danger">{error}</span> : null}
        <span className="min-w-0 text-right">{status?.running ? '教务同步中…' : status?.needsConfirm || status?.needsMonday ? '课表等待确认' : compact ? '' : summary}</span>
        <button type="button" className={PRIMARY} onClick={() => { setOpen(true); setError(''); setGradesOpen(false); }}>{compact ? '同步教务 / 查看成绩' : '登录教务 / 查看成绩'}</button>
      </div>
      <dialog aria-label="教务同步" ref={dialog} onCancel={event => { event.preventDefault(); skip(); }} onClick={event => { if (event.target === dialog.current) skip(); }} className="m-auto max-h-[90dvh] w-[min(520px,94vw)] overflow-y-auto rounded-2xl border border-line bg-white p-5 text-sm text-ink shadow-xl backdrop:bg-slate-900/25">
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 className="text-[15px] font-semibold">教务同步</h2>
          <button type="button" aria-label="关闭" onClick={skip} className="focus-ring rounded-md p-1 text-muted hover:text-ink"><X size={18} /></button>
        </div>
        {content}
      </dialog>
    </>
  );
}
