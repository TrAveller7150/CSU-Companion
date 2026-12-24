import { SchoolSync } from './SchoolSync';
import { ReviewPlan } from './ReviewPlan';
import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, CalendarDays, Check, ChevronRight, ListChecks, Menu, SlidersHorizontal, X } from 'lucide-react';
import { postAcademic } from './AcademicPanel';
import { AssessmentEditor } from './AssessmentEditor';
import { TaskEditor, type Task } from './TaskEditor';
import { LessonEditor, type PlanTable } from './LessonEditor';
import { addDaysIso, beforeDate, beijingTodayIso, mondayOfWeekIso, normalizeAcademicTasks, weekDatesFromMonday } from './CalendarView';
import { BLOCK_TIMES, buildWeekGridEntries } from './WeekGrid';
import { cx } from '../lib/cx';

const goals = {balanced:'均衡', research:'保研', graduate:'毕业'};
interface Plan {
  strategy: keyof typeof goals;
  weights: Record<string, {name:string; weight:number; count?:number; equal?:true}[]>;
  courses: string[];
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

function QqLogin({token}:{token:string}) {
  const [state,setState] = useState('checking');
  async function check(launch=false) {
    setState('checking');
    const r = await postAcademic<{online:boolean;started?:boolean;installed?:boolean}>(token,'qq-login',{launch});
    setState(!r.ok ? 'error' : r.data.online ? 'online' : r.data.started ? 'started' : !r.data.installed ? 'missing' : launch ? 'error' : 'offline');
  }
  useEffect(()=>{ void check(); },[token]);
  if (state==='online'||state==='skip'||state==='checking') return null;
  return <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-white px-4 py-3 text-xs">
    <span className="min-w-0 flex-1 leading-5">{state==='started' ? '请在 NapCat 窗口登录 QQ，完成后检查连接。' : state==='missing' ? '未找到 NapCat。安装并登录后可同步群消息。' : state==='error' ? '连接失败，请检查本机 NapCat。' : '登录 QQ 后可同步群消息。同一账号已在普通 QQ 登录时，请先退出电脑端账号。'}</span>
    {state==='offline' && <button className="primary-button rounded-lg px-3 py-2 text-white" onClick={()=>void check(true)}>启动 NapCat 登录</button>}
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

  if (!plan) return <div className="p-8 text-sm">{error || '正在读取学业安排…'} {error && <button onClick={reload}>重试</button>}</div>;
  const {table,tasks:ranked,scheduled,weights,strategy} = plan;
  const today = beijingTodayIso();
  const dates = weekDatesFromMonday(mondayOfWeekIso(today));
  const lessons = buildWeekGridEntries(dates,table.courses,normalizeAcademicTasks(scheduled),table.firstMonday)
    .filter(e=>e.date===today).sort((a,b)=>a.start-b.start);
  const tasks = ranked.filter(t=>!t.overdue && !(strategy==='graduate' && t.fallback && dateOf(t)));
  const events = [...ranked.filter(t=>!t.slot), ...scheduled].filter(t=>dateOf(t))
    .sort((a,b)=>dateOf(a).localeCompare(dateOf(b)));
  const overdue = events.filter(t=>t.overdue);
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
          <section className={card}>
            <div className={heading}>现在先做
              <div className="flex rounded-lg bg-canvas p-1 text-xs font-medium">
                {Object.entries(goals).map(([key,label])=><button key={key} aria-pressed={strategy===key}
                  onClick={()=>update('save-strategy',{strategy:key})}
                  className={cx('rounded-md px-3 py-1.5',strategy===key?'bg-white text-accent-strong shadow-sm':'text-ink-soft')}>{label}</button>)}
              </div>
            </div>
            <p className="mb-3 mt-2 text-xs leading-5 text-ink-soft">{strategy==='research'?'侧重单项成绩影响':strategy==='graduate'?'优先降低未通过风险':'兼顾考核占比和必过要求'}，同时考虑截止时间和剩余工作量。</p>
            {stressTasks.length>=2 && <p className="mb-3 rounded-lg bg-warn-soft px-3 py-2 text-xs leading-5 text-warn">未来 7 天有 {stressTasks.length} 项工作量较大或极大的任务，建议提前安排。</p>}
            {!tasks.length && <div className="rounded-xl bg-canvas p-6 text-center text-ink-soft">
              <p className="mb-2">暂无需要优先处理的任务</p><button className={link} onClick={onReview}>查看分析结果 <ArrowUpRight size={14}/></button>
            </div>}
            {tasks.slice(0,all?undefined:3).map((t,i)=>{
              const item = weights[t.course]?.find(w=>w.name===t.category);
              const tier = t.workloadLabel || t.workload || '';
              const facts = t.facts;
              const brief = facts?.condition || (t.workload ? '已按你的修正计算工作量' :
                facts?.reason || t.reasons.find(r=>r.includes('暂估')) || (t.mandatory?'这项任务必须通过':''));

              const seen = new Set<string>();
              const details: {label:string;value:string}[] = [];
              const pushDetail = (label:string,value?:string) => {
                const v = value?.trim();
                if (!v || v===brief || seen.has(v)) return;
                seen.add(v);
                details.push({label,value:v});
              };
              pushDetail('AI 初始估计', facts?.reason);
              pushDetail('条件', facts?.condition);
              pushDetail('替代方案', facts?.alternative);
              pushDetail('AI 置信度', ({high:'高',medium:'中',low:'低'} as Record<string,string>)[facts?.confidence || '']);
              t.reasons.forEach(r=>pushDetail('', r));
              const factorItems: [string,number][] = t.factors ? [
                ['时间',t.factors.time],['工作量',t.factors.workload],['考核',t.factors.grade],['风险',t.factors.risk],['学分',t.factors.credits],
              ] : [];
              return <article key={t.id} className="flex items-start gap-3 border-t border-line-soft py-4">
                <button aria-label={'完成'+t.title} title="标记完成" onClick={()=>update('complete',{taskId:t.id,done:true})}
                  className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border border-accent-line text-transparent hover:bg-accent hover:text-white"><Check size={13}/></button>
                <div className="min-w-0 flex-1 break-words">
                  <button className="block w-full text-left font-semibold hover:text-accent-strong" onClick={()=>setEditor(t)}>{t.title}</button>
                  <p className="mt-1 text-xs leading-5 text-ink-soft">{t.course} · <span className={dateOf(t) && dateOf(t).slice(0,10)<=today?'text-danger':''}>{dateOf(t) || '时间待定'}{beforeDate(t) && ' 前提交'}</span></p>
                  <div className="mt-2 flex flex-wrap gap-1.5 text-[11px]">
                    {t.mandatory && <span className="rounded bg-warn-soft px-2 py-1 text-warn">必过</span>}
                    {item && <span className="rounded bg-accent-soft px-2 py-1 text-accent-strong">{item.name}{item.count && item.equal ? ' · 单项约 '+Number((item.weight/item.count).toFixed(2))+'%' : ' · 类别共 '+item.weight+'%'}</span>}
                    <span className="rounded bg-canvas px-2 py-1 text-ink-soft">工作量 · {tier || '待估'}</span>
                  </div>
                  {brief && <p className="mt-2 break-words text-xs leading-5 text-ink-soft">{brief}</p>}
                  {t.note && <p className="mt-2 whitespace-pre-wrap text-xs text-ink-soft">{t.note}</p>}
                  <details className="mt-2 text-xs leading-5 text-ink-soft">
                    <summary className="cursor-pointer text-muted">为什么排第 {i+1} 位</summary>
                    <div className="mt-1.5 space-y-2">
                      {t.requirements && <div className="break-words"><p className="font-medium text-ink-soft">任务要求</p><p className="whitespace-pre-wrap">{t.requirements}</p></div>}
                      {details.length>0 && <div><p className="font-medium text-ink-soft">排序依据</p>{details.map((d,idx)=><p key={idx} className="break-words">{d.label && d.label+' · '}{d.value}</p>)}</div>}
                      {factorItems.length>0 && <div>
                        <p className="font-medium text-ink-soft">五维得分</p>
                        <div className="mt-1 grid grid-cols-2 gap-1.5 sm:grid-cols-5">
                          {factorItems.map(([label,value])=><div key={label} className="rounded bg-canvas px-2 py-1.5">
                            <span className="block text-[11px] text-muted">{label}</span><span className="tabular-nums text-ink">{Math.round(value)}</span>
                          </div>)}
                        </div>
                      </div>}
                    </div>
                  </details>
                </div>
                <button className={cx(link,'shrink-0')} onClick={()=>setEditor(t)}>补充 / 修正</button>
              </article>;
            })}
            {tasks.length>3 && <button className={link} onClick={()=>setAll(!all)}>{all?'收起':'全部 '+tasks.length+' 项'}</button>}
            <ReviewPlan key={strategy} token={token} onSaved={reload} onCheck={id=>setEditor(tasks.find(t=>t.id===id) ?? null)}/>
          </section>
          <section className={card}><h2 className={heading}>近期考试</h2>
            {!exams.length && <p className="mt-4 text-xs text-muted">暂无已确认的考试安排</p>}
            {exams.map(t=><button key={t.id} className="mt-3 block text-left hover:text-accent-strong" onClick={()=>setEditor(t)}>{t.course} · {t.title}<span className="mt-1 block text-xs text-ink-soft">{dateOf(t)} {t.location}</span></button>)}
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
          <section className={card}><h2 className={heading}>截止与安排</h2>
            {upcoming.some(t=>t.dueSoon) && <p className="mt-3 text-xs text-warn">24 小时内有 {upcoming.filter(t=>t.dueSoon).length} 项截止或开始</p>}
            {!events.length && <p className="mt-4 text-xs text-muted">暂无已确定日期的事项</p>}
            {overdue.length>0 && <p className="mt-3 text-xs text-danger">{overdue.length} 项已过期，请核对或更新</p>}
            {[...upcoming,...overdue.reverse()].map(t=><button key={t.id} className="mt-4 flex w-full items-baseline gap-3 text-left text-[13px] hover:text-accent-strong" onClick={()=>setEditor(t)}>
              <span className={cx('shrink-0 tabular-nums',t.overdue?'text-danger':'text-ink-soft')}>{dateOf(t).slice(5,16)}{beforeDate(t) && ' 前'}</span>
              <span className="min-w-0 flex-1 break-words">{t.title}{strategy==='graduate' && t.fallback && <span className="ml-2 text-xs text-muted">有替代方案 · 仅提醒</span>}</span><ChevronRight size={12}/>
            </button>)}
          </section>
        </div>
      </div>
    </div>
    <dialog ref={dialog} onCancel={close} className="m-auto max-h-[90dvh] w-[min(540px,94vw)] rounded-2xl border border-line bg-white p-5 text-ink shadow-xl backdrop:bg-slate-900/25">
      <div className="mb-4 flex items-center justify-between"><h2 className="font-semibold">{editor==='weights'?'课程考核占比':editor==='lesson'?'调整单次课程':editor?.course+' · 补充与修正'}</h2>
        <button onClick={close} aria-label="关闭"><X size={18}/></button></div>
      {editor==='weights'?<AssessmentEditor {...controls} courses={plan.courses} weights={weights}/>:
        editor==='lesson'?<LessonEditor token={token} table={table} onSaved={()=>{close();reload();}}/>:
        editor && <TaskEditor {...controls} task={editor} items={weights[editor.course]??[]}/>}
    </dialog>
  </div>;
}
