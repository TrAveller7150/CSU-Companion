import { useMemo, useState } from 'react';
import type { CalendarTask } from './CalendarView';
import { weekNumberForDate, beijingTodayIso } from './CalendarView';
import { isScheduledPlacement } from './WeekGrid';

export function LabIndex({ tasks, firstMonday, onJump }: { tasks: CalendarTask[]; firstMonday: string; onJump: (date: string) => void }) {
  const [open, setOpen] = useState(false);
  const [course, setCourse] = useState('all');

  const labs = useMemo(
    () =>
      tasks
        .flatMap((task) => {
          const slot = task.slot;
          return task.kind === 'lab' && slot && isScheduledPlacement(task) ? [{ task, slot }] : [];
        })
        .sort((a, b) => a.slot.date.localeCompare(b.slot.date) || a.slot.start - b.slot.start || a.task.id.localeCompare(b.task.id)),
    [tasks],
  );
  const courses = useMemo(
    () => Array.from(new Set(labs.map(({ task }) => task.course.trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'zh-Hans-CN')),
    [labs],
  );
  const today = beijingTodayIso();
  const unclear = tasks.filter(t => t.kind === 'lab' && !t.slot && t.deadline && t.deadline.slice(0,10) < today);
  const visible = course === 'all' ? labs : labs.filter(({ task }) => task.course.trim() === course);

  return (
    <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)} className="mb-3 rounded-xl border border-line bg-panel">
      <summary className="flex cursor-pointer flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2.5 text-xs font-semibold text-[#0d6354]">
        <span>实验课索引</span>
        <span className="font-normal text-muted">已排 {labs.length} 次 · {courses.length} 门课程{unclear.length ? " · "+unclear.length+" 条待核实" : ""} · {open ? '点击收起' : '点击展开'}</span>
      </summary>
      <div className="border-t border-line px-3 py-2.5">
        {unclear.filter(t=>course==='all'||course===t.course).map(t =>
          <p key={t.id} className="mb-2 rounded-lg bg-warn-soft p-2 text-xs leading-5 text-warn">
            {t.deadline.slice(0,10)} · {t.course} · 待核实，未排入课表<br/>{t.requirements}
          </p>)}
        {labs.length === 0 ? (
          <p className="py-2 text-center text-[11.5px] text-muted">暂无已安排节次的实验课</p>
        ) : (
          <>
            <label className="mb-2 flex items-center gap-2 text-[11.5px] text-muted">
              按课程筛选
              <select value={course} onChange={(event) => setCourse(event.target.value)} className="focus-ring rounded-lg border border-line bg-white px-2 py-1 text-xs text-ink outline-none">
                <option value="all">全部课程（{labs.length}）</option>
                {courses.map((name) => <option key={name} value={name}>{name}</option>)}
              </select>
            </label>
            <ul className="max-h-72 space-y-2 overflow-y-auto pr-1">
              {visible.map(({ task, slot }) => {
                const week = weekNumberForDate(slot.date, firstMonday);
                return (
                  <li key={task.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line-soft bg-[#f8fdfb] px-2.5 py-2 text-xs">
                    <div className="min-w-0 flex-1">
                      <p className="break-words font-semibold text-ink">{task.title || '未命名实验'}{task.done ? '（已完成）' : ''}</p>
                      <p className="mt-1 break-words text-[11px] text-ink-soft">
                        <span className="font-medium text-[#0d6354]">{week !== null ? `第 ${week} 周` : '学期外'}</span>
                        {' · '}{slot.date}{' · '}{task.course || '未注明课程'}{' · '}第 {slot.start}–{slot.end} 节{' · '}{task.location || '地点未填'}
                      </p>
                      {task.requirements && <p className="mt-1 break-words text-[11px] text-muted">{task.requirements}</p>}
                    </div>
                    <button type="button" onClick={() => { onJump(slot.date); setOpen(false); }} className="focus-ring shrink-0 rounded-lg border border-[#8fd7c6] bg-white px-2.5 py-1 text-[11.5px] font-medium text-[#0d6354] hover:bg-[#e4f8f2]">跳转</button>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </details>
  );
}
