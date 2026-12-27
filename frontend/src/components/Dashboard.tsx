import { SchoolSync } from './SchoolSync';
import { ReviewPlan } from './dashboard/ReviewPlan';
import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, CalendarDays, Check, ChevronRight, ListChecks, Menu, SlidersHorizontal, X } from 'lucide-react';
import { postAcademic } from './AcademicPanel';
import { AssessmentEditor } from './dashboard/AssessmentEditor';
import { TaskEditor, type Task } from './dashboard/TaskEditor';
import { LessonEditor, type PlanTable } from './dashboard/LessonEditor';
import { addDaysIso, beforeDate, beijingTodayIso, deadlineDisplay, formatDeadlineLabel, mondayOfWeekIso, normalizeAcademicTasks, weekDatesFromMonday } from '../domain/calendar';
import type { DeadlineUrgency } from '../domain/calendar';
import { BLOCK_TIMES, buildWeekGridEntries } from '../domain/weekGrid';
import { cx } from '../lib/cx';

const goals = {balanced:'均衡', research:'保研', graduate:'毕业'};
interface Plan {
  strategy: keyof typeof goals;
  weights: Record<string, {name:string; weight:number; count?:number; equal?:true}[]>;
  courses: string[];
  courseCredits: Record<string,number>;
  tasks: Task[];
  scheduled: Task[];
  table: PlanTable;
}
interface Props {
  token: string;
  revision: number;
  pending: number;
  onCalendar: () => void;
  onReview: () => void;
  onMenu: () => void;
}

const card = 'rounded-2xl border border-line bg-white p-5 shadow-[0_2px_5px_#25205004]';
const link = 'focus-ring inline-flex items-center gap-1 text-xs font-medium text-accent-strong hover:underline';
const heading = 'flex items-center justify-between gap-2 font-semibold text-[15px]';
function dateOf(t:Task) {
  if (!t.slot || t.deadline.startsWith(t.slot.date + " ")) return t.deadline;
  const clock = t.slot.start % 2 ? BLOCK_TIMES[(t.slot.start-1)/2]?.slice(0,5) : '';
  return t.slot.date + (clock ? ' '+clock : '');
}
function taskDeadline(t:Task, today:string) {
  const date = dateOf(t);
  return deadlineDisplay(date, today, beforeDate(t) && date.slice(0,10) === t.deadline.slice(0,10));
}
const deadlineTextClass: Record<DeadlineUrgency,string> = {
  overdue: 'text-danger',
  today: 'text-[#914417]',
  soon: 'text-[#914417]',
  upcoming: 'text-ink-soft',
  undated: 'text-muted',
};
const deadlineBadgeClass: Record<DeadlineUrgency,string> = {
  overdue: 'bg-danger-soft text-danger',
  today: 'bg-[#fff1df] text-[#914417]',
  soon: 'bg-[#fff8ec] text-[#914417]',
  upcoming: 'bg-canvas text-ink-soft',
  undated: 'bg-[#f1f2f7] text-ink-soft',
};
type WeightItem = Plan['weights'][string][number];
function sortReason(t:Task, item:WeightItem | undefined, today:string): string {
  const days = taskDeadline(t, today).days;
  const weight = item?.count && item.equal ? item.weight / item.count : null;
  const workload = t.workloadLabel || t.workload;
  const reason = t.mandatory ? '这项必须通过，建议先准备'
    : weight ? `这项约占总评 ${Number(weight.toFixed(2))}%`
    : ['较大','极大'].includes(workload || '') ? '预计比较费时，建议提前开始'
    : item ? `这类任务合计占总评 ${item.weight}%`
    : days !== null && days >= 0 && days <= 1 ? '记得留出检查时间' : '';
  return reason || (days === null ? '尚未确定时间，可先核对要求' : '');
}

function QqLogin({token}:{token:string}) {
  const [state,setState] = useState('checking');
  const [detail,setDetail] = useState('');
  async function check(launch=false) {
    const install=launch && state==='missing';
    setState(install?'installing':'checking');
    const r = await postAcademic<{online:boolean;started?:boolean;installed?:boolean;detail?:string}>(token,'qq-login',{launch,install});
    setDetail(r.ok ? r.data.detail || '' : r.error);
    setState(!r.ok ? 'error' : r.data.online ? 'online' : r.data.started ? 'started' : !r.data.installed ? 'missing' : launch ? 'error' : 'offline');
  }
  useEffect(()=>{ void check(); },[token]);
  if (state==='online'||state==='skip'||state==='checking') return null;
  if (state==='installing') return <div role="status">正在安装并配置 NapCat…</div>;
  return <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-white px-4 py-3 text-xs">
    <span className="min-w-0 flex-1 leading-5">{detail || (state==='started' ? '请在 NapCat 窗口登录 QQ，完成后检查连接。' : state==='missing' ? '需要 Windows 版 QQ。点击后会安装第三方组件 NapCat，并配置仅本机可用的接口。' : state==='error' ? '连接失败，请检查本机 NapCat。' : '登录 QQ 后可同步群消息。同一账号已在普通 QQ 登录时，请先退出电脑端账号。')}</span>
    {(state==='offline'||state==='missing') && <button className="primary-button rounded-lg px-3 py-2 text-white" onClick={()=>void check(true)}>{state==='missing'?'安装 NapCat 并登录 QQ':'启动 NapCat 登录'}</button>}
    <button className={link} onClick={()=>void check()}>检查连接</button>
    <button onClick={()=>setState('skip')}>暂时离线</button>
  </div>;
}

export function Dashboard({token,revision,pending,onCalendar,onReview,onMenu}: Props) {
  const [plan,setPlan] = useState<Plan>();
  const [error,setError] = useState('');
  const [refresh,setRefresh] = useState(0);
  const [editor,setEditor] = useState<Task|'weights'|'lesson'|null>(null);
  const [all,setAll] = useState(false);
  const [confirmId,setConfirmId] = useState<number|null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const reload = () => setRefresh(n=>n+1);
  const close = () => setEditor(null);
  useEffect(()=>{
    if (editor) dialog.current?.showModal();
    else dialog.current?.close();
  },[editor]);
  useEffect(()=>{
    const timer = window.setInterval(reload, 60000);
    return () => window.clearInterval(timer);
  },[]);
  useEffect(()=>{
    const controller = new AbortController();
    void postAcademic<Plan>(token,'plan',{},controller.signal).then(result=>{
      if (controller.signal.aborted) return;
      if (result.ok) { setPlan(result.data); setError(''); }
      else setError(result.error);
    });
    return ()=>controller.abort();
  },[token,revision,refresh]);
  async function update(action:string,body:unknown) {
    const result = await postAcademic(token,action,body);
    if (result.ok) reload(); else setError(result.error);
  }
  async function completeTask(id:number) {
    setConfirmId(null);
    await update('complete',{taskId:id,done:true});
  }

  if (!plan) return <div className="p-8 text-sm">{error || '正在读取学业安排…'} {error && <button onClick={reload}>重试</button>}</div>;
  const {table,tasks:ranked,scheduled,weights,strategy} = plan;
  const today = beijingTodayIso();
  const dates = weekDatesFromMonday(mondayOfWeekIso(today));
  const lessons = buildWeekGridEntries(dates,table.courses,normalizeAcademicTasks(scheduled),table.firstMonday)
    .filter(e=>e.date===today).sort((a,b)=>a.start-b.start);
  const tasks = ranked.filter(t=>!t.overdue && (t.mandatory || t.facts?.risk!=='optional') && !(strategy==='graduate' && t.fallback && dateOf(t)));
  const events = [...ranked.filter(t=>!t.slot), ...scheduled].filter(t=>dateOf(t))
    .sort((a,b)=>dateOf(a).localeCompare(dateOf(b)));
  const overdue = events.filter(t=>t.overdue && !t.slot);
  const upcoming = events.filter(t=>!t.overdue);
  const exams = upcoming.filter(t=>t.kind==='exam');
  const week = table.firstMonday ? 1 + Math.floor((Date.parse(today)-Date.parse(table.firstMonday))/604800000) : 0;
  const controls = {token, onSaved:reload, onClose:close};
  const weekEnd = addDaysIso(today,7);
  const stressTasks = tasks.filter(t=>{
    const date = dateOf(t).slice(0,10);
    return date >= today && date < weekEnd && ['较大','极大'].includes(t.workloadLabel || '');
  });

  return <div className="h-full overflow-y-auto bg-[#f8f9fc] text-sm text-ink">
    <div className="mx-auto max-w-[1180px] space-y-5 p-4 sm:p-7 xl:p-9">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <button aria-label="打开菜单" className="lg:hidden" onClick={onMenu}><Menu size={20}/></button>
          <div><h1 className="text-[23px] font-semibold tracking-tight">学业首页</h1>
            <p className="mt-1 text-xs text-ink-soft">{Number(today.slice(5,7))} 月 {Number(today.slice(8))} 日 · 星期{'一二三四五六日'[dates.indexOf(today)]}{week>0 && week<=53 ? ' · 第 '+week+' 周' : ''}</p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <button className="inline-flex items-center gap-2 rounded-lg border border-line bg-white px-3 py-2 text-xs" onClick={()=>setEditor('weights')}><SlidersHorizontal size={15}/>课程考核</button>
          <button className="primary-button inline-flex items-center gap-2 rounded-lg px-3 py-2 text-xs text-white" onClick={onCalendar}><CalendarDays size={15}/>查看课表</button>
        </div>
      </header>
      {error && <p role="alert" className="text-danger">{error}</p>}
      <SchoolSync token={token} onSaved={reload}/>
      <QqLogin token={token}/>
      {pending>0 && <button onClick={onReview} className="flex w-full items-center gap-3 rounded-xl border border-accent-line bg-accent-soft px-4 py-3 text-left text-[13px] text-accent-strong">
        <ListChecks size={18}/>{pending} 个问题需要你判断，其他事项已整理<ChevronRight className="ml-auto" size={16}/></button>}
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.5fr)_minmax(290px,1fr)]">
        <div className="min-w-0 space-y-5">
          <section className="rounded-2xl border border-line bg-white px-4 py-3 shadow-[0_2px_5px_#25205004]">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-2">
              <h2 className="shrink-0 font-semibold text-[15px]">近期考试</h2>
              <span className="text-[11px] text-muted">北京时间</span>
              {!exams.length && <p className="text-xs text-muted">暂无已确认的考试安排</p>}
              {exams.map(t=>{
                const deadline = taskDeadline(t, today);
                const dateLabel = formatDeadlineLabel(deadline, t.kind) || deadline.dateTimeLabel || '时间待定';
                return <button key={t.id} type="button"
                  className={cx('min-w-0 max-w-full rounded-lg border px-2.5 py-1.5 text-left text-xs leading-5 hover:text-accent-strong',
                    deadline.urgency==='overdue' ? 'border-[#e79aa6] bg-[#fff8f9]'
                      : deadline.urgency==='today'||deadline.urgency==='soon' ? 'border-[#e8a25b] bg-[#fffdf8]'
                      : 'border-line-soft bg-canvas')}
                  onClick={()=>setEditor(t)}>
                  <span className="min-w-0 break-words font-medium">{t.course} · {t.title}</span>
                  <span className="ml-1.5 inline-flex min-w-0 flex-wrap items-center gap-1 text-[11px] text-ink-soft">
                    <span className={cx('break-words tabular-nums font-medium', deadlineTextClass[deadline.urgency])}>{dateLabel}</span>
                    {deadline.relativeLabel && <span className={cx('rounded px-1.5 py-0.5 text-[10.5px] font-medium', deadlineBadgeClass[deadline.urgency])}>{deadline.relativeLabel}</span>}
                    {t.location && <span className="break-words">· {t.location}</span>}
                  </span>
                </button>;
              })}
            </div>
          </section>
          <section className={card}>
            <div className={cx(heading,'flex-wrap')}>现在先做
              <div className="flex rounded-lg bg-canvas p-1 text-xs font-medium">
                {Object.entries(goals).map(([key,label])=><button key={key} aria-pressed={strategy===key}
                  onClick={()=>update('save-strategy',{strategy:key})}
                  className={cx('rounded-md px-3 py-1.5',strategy===key?'bg-white text-accent-strong shadow-sm':'text-ink-soft')}>{label}</button>)}
              </div>
            </div>
            <p className="mb-3 mt-2 text-xs leading-5 text-ink-soft">{strategy==='research'?'侧重单项成绩影响':strategy==='graduate'?'优先降低未通过风险':'兼顾考核占比和必过要求'}，同时考虑截止时间和剩余工作量。{tasks.some(t=>t.credits!=null) && '课程学分占排序权重的 '+(strategy==='graduate'?5:10)+'%。'}</p>
            {stressTasks.length>=2 && <p className="mb-3 rounded-lg bg-warn-soft px-3 py-2 text-xs leading-5 text-warn">未来 7 天有 {stressTasks.length} 项工作量较大或极大的任务，建议提前安排。</p>}
            {!tasks.length && <div className="rounded-xl bg-canvas p-6 text-center text-ink-soft">
              <p className="mb-2">暂无需要优先处理的任务</p><button className={link} onClick={onReview}>查看分析结果 <ArrowUpRight size={14}/></button>
            </div>}
            {tasks.slice(0,all?undefined:3).map((t,i)=>{
              const item = weights[t.course]?.find(w=>w.name===t.category);
              const reason = sortReason(t,item,today);
              const deadline = taskDeadline(t, today);
              const dateLabel = formatDeadlineLabel(deadline, t.kind) || deadline.dateTimeLabel || '时间待定';
              const requirements = t.requirements?.trim();
              const note = t.note?.trim();
              const confirming = confirmId === t.id;
              return <article key={t.id} className="border-t border-line-soft py-3">
                <div className="flex items-start gap-3">
                  <span className="mt-0.5 w-4 shrink-0 select-none text-center text-xs font-medium tabular-nums text-muted">{i+1}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <button type="button" title="点击编辑" className="focus-ring min-w-0 break-words rounded text-left text-[13px] font-semibold leading-5 hover:text-accent-strong" onClick={()=>setEditor(t)}>{t.title}</button>
                      {confirming ? <span className="flex shrink-0 items-center gap-1.5">
                        <button type="button" title="再次确认完成" className="focus-ring rounded-md border border-accent-line bg-accent-soft px-2 py-1 text-[11px] font-medium text-accent-strong" onClick={()=>void completeTask(t.id)}>确认完成</button>
                        <button type="button" className="focus-ring rounded-md px-1.5 py-1 text-[11px] text-muted hover:text-ink-soft" onClick={()=>setConfirmId(null)}>取消</button>
                      </span> : <button type="button" title="标记为完成" className="focus-ring inline-flex shrink-0 items-center gap-1 rounded-md border border-accent-line bg-white px-2 py-1 text-[11px] font-medium text-accent-strong hover:bg-accent-soft" onClick={()=>setConfirmId(t.id)}><Check size={12} aria-hidden="true"/>完成</button>}
                    </div>
                    <div className="mt-1 flex flex-wrap items-start gap-x-2.5 gap-y-1 text-xs leading-5 text-ink-soft">
                      <span className="min-w-0 break-words">
                        {t.course ? t.course+' · ' : ''}
                        {t.credits != null && <span className="text-accent-strong" title="来自本学期教务选课和培养方案">{t.credits} 学分 · </span>}
                        <span className={cx('tabular-nums font-medium', deadlineTextClass[deadline.urgency])}>{dateLabel}</span>
                        {deadline.relativeLabel && <span className={cx('ml-1.5 inline-block rounded px-1.5 py-0.5 align-middle text-[10.5px] font-medium', deadlineBadgeClass[deadline.urgency])}>{deadline.relativeLabel}</span>}
                      </span>
                      {reason && <span className="min-w-0 break-words">{reason}</span>}
                      {(requirements || note) && <details className="min-w-0 max-w-full text-xs text-muted [&[open]]:basis-full">
                        <summary className="cursor-pointer select-none whitespace-nowrap hover:text-ink-soft">查看要求</summary>
                        <div className="mt-1.5 max-w-full space-y-1.5 rounded-lg bg-canvas p-2.5 leading-5">
                          {requirements && <div><p className="font-medium text-ink-soft">详细要求</p><p className="whitespace-pre-wrap break-words">{requirements}</p></div>}
                          {note && <div><p className="font-medium text-ink-soft">备注</p><p className="whitespace-pre-wrap break-words">{note}</p></div>}
                        </div>
                      </details>}
                    </div>
                  </div>
                </div>
              </article>;
            })}
            {tasks.length>3 && <button className={link} onClick={()=>setAll(!all)}>{all?'收起':'全部 '+tasks.length+' 项'}</button>}
            <ReviewPlan key={strategy} token={token} onSaved={reload} onCheck={id=>setEditor(tasks.find(t=>t.id===id) ?? null)}/>
          </section>
        </div>
        <div className="min-w-0 space-y-5">
          <section className={card}><h2 className={heading}>今日课程
            {table.original?.length?<button className={link} onClick={()=>setEditor('lesson')}>调整单次课程</button>:<button className={link} onClick={onCalendar}>导入课表</button>}</h2>
            {!lessons.length && <p className="mt-4 text-xs text-muted">{table.importedAt?'今天没有排课':'导入教务课表后在这里查看课程'}</p>}
            {lessons.map(l=><div className={cx('mt-4 border-l-[3px] pl-3',l.kind==='course'?'border-accent-line':'border-emerald-400')} key={l.key}>
              <p className="text-xs text-ink-soft">{l.task?.deadline.startsWith(l.date+" ") ? l.task.deadline.slice(11,16)+" 开始" : l.start%2 && l.end===l.start+1 && l.end<=10?BLOCK_TIMES[(l.start-1)/2]:'第 '+l.start+'–'+l.end+' 节'}</p>
              <p className="my-1 font-medium">{l.title}</p><p className="text-xs text-muted">{l.location}</p>
            </div>)}
          </section>
          <section className={card}><h2 className={heading}>截止与安排<span className="text-[11px] font-normal text-muted">北京时间</span></h2>
            {upcoming.some(t=>t.dueSoon) && <p className="mt-3 text-xs text-warn">24 小时内有 {upcoming.filter(t=>t.dueSoon).length} 项截止或开始</p>}
            {!events.length && <p className="mt-4 text-xs text-muted">暂无已确定日期的事项</p>}
            {overdue.length>0 && <p className="mt-3 text-xs text-danger">{overdue.length} 项已过期，请核对或更新</p>}
            {[...upcoming,...overdue.reverse()].map(t=>{
              const deadline = taskDeadline(t, today);
              const dateLabel = formatDeadlineLabel(deadline, t.kind) || deadline.dateTimeLabel || '时间待定';
              return <button key={t.id} className="mt-4 flex w-full flex-wrap items-baseline gap-x-3 gap-y-1 text-left text-[13px] hover:text-accent-strong" onClick={()=>setEditor(t)}>
                <span className={cx('shrink-0 tabular-nums font-medium',deadlineTextClass[deadline.urgency])}>{dateLabel}{deadline.relativeLabel && <span className={cx('ml-1 rounded px-1 py-0.5 text-[10.5px] font-medium', deadlineBadgeClass[deadline.urgency])}>{deadline.relativeLabel}</span>}</span>
                <span className="min-w-[6em] flex-1 break-words">{t.course ? t.course+' · ' : ''}{t.title}{strategy==='graduate' && t.fallback && <span className="ml-2 text-xs text-muted">有替代方案 · 仅提醒</span>}</span><ChevronRight size={12}/>
              </button>;
            })}
          </section>
        </div>
      </div>
    </div>
    <dialog ref={dialog} onCancel={close} className="m-auto max-h-[90dvh] w-[min(540px,94vw)] rounded-2xl border border-line bg-white p-5 text-ink shadow-xl backdrop:bg-slate-900/25">
      <div className="mb-4 flex items-center justify-between"><h2 className="font-semibold">{editor==='weights'?'课程考核占比':editor==='lesson'?'调整单次课程':editor?.course+' · 补充与修正'}</h2>
        <button onClick={close} aria-label="关闭"><X size={18}/></button></div>
      {editor==='weights'?<AssessmentEditor {...controls} courses={plan.courses} credits={plan.courseCredits} weights={weights}/>:
        editor==='lesson'?<LessonEditor token={token} table={table} onSaved={()=>{close();reload();}}/>:
        editor && <TaskEditor {...controls} task={editor} items={weights[editor.course]??[]}/>}
    </dialog>
  </div>;
}
