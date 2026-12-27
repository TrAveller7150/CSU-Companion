import { useCallback, useEffect, useState } from 'react';
import { BookOpen, ChevronDown, ChevronRight, CircleAlert, Menu } from 'lucide-react';
import { postAcademic } from './AcademicPanel';
import { SchoolSync } from './SchoolSync';

interface CreditGroup { credits: number; pending?: number; target: number | null; items: string[] }
const statusLabel = {earned:'已获', pending:'待获', deferred:'本期不计分', unknown:'待核对'};
interface Degree {
  program: string; semester: string; term: number; updated: string;
  earned: number; minimum: number; taking: number | null; pending?: number | null; suggested: number;
  official: Record<string, number>; categories: Record<string, CreditGroup>;
  courses: { name: string; code: string; kind: string; credits: number | null; note: string; status?: keyof typeof statusLabel; category?: string }[];
  rules: Record<string, string>; graduation: string; warnings: string[]; overdue: string[];
}
interface Result { snapshot: Degree | null; stale: boolean }

const card = 'rounded-2xl border border-line bg-white p-5';
const link = 'focus-ring inline-flex items-center gap-1 text-xs font-medium text-accent-strong hover:underline';
const tabs = ['进度概览', '本学期课程', '培养要求'] as const;
const gap = (a: number, b: number) => Math.max(0, Number((a - b).toFixed(3)));
const pct = (a: number, b: number) => b > 0 ? Math.min(100, 100 * a / b) : 0;
const categoryName = (name: string) => ({思政类:'思政类 · 选择性必修', 外语类:'外语类 · 限定选修'}[name] || name);

function CreditBar({earned,pending,target}: {earned:number; pending:number; target:number}) {
  const done = pct(earned, target);
  return <div className="mt-2 flex h-2 overflow-hidden rounded-full bg-[#e4e5f1]" aria-hidden="true">
    <div className="bg-accent" style={{width:done+'%'}}/>
    <div className="bg-amber-400" style={{width:(pct(earned+pending,target)-done)+'%'}}/>
  </div>;
}

function Breakdown({ data }: { data: Degree }) {
  const official = data.official['专业选修课学分'];
  const professional = data.categories['专业选修课']?.credits;
  return <section className={card}>
    <h2 className="text-base font-semibold">分类学分</h2>
    <p className="mt-1 text-xs leading-5 text-ink-soft">展开查看已获和待获课程。差额按已获学分计算。</p>
    <div className="mt-3 divide-y divide-line-soft">
      {Object.entries(data.categories).map(([name, group]) => {
        const { credits, pending=0, target, items } = group;
        const left = target == null ? null : gap(target, credits);
        return <details key={name} className="group py-3">
          <summary className="focus-ring cursor-pointer list-none">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-medium">{categoryName(name)}</span>
              <span className="tabular-nums text-ink-soft">{credits}{pending>0 && <span className="font-medium text-amber-700"> + {pending} 待获</span>} / {target ?? '待核实'}</span>
              <span className="ml-auto text-xs text-ink-soft">{left === null ? '核对要求' : left ? '差 ' + left + ' 学分' : '达到分值'}</span>
              <ChevronDown className="text-muted group-open:rotate-180" size={15}/>
            </div>
            {target != null && <CreditBar earned={credits} pending={pending} target={target}/>}
          </summary>
          <div className="mt-3 space-y-2 text-xs leading-5 text-ink-soft">
            {pending>0 && <div className="rounded-lg bg-amber-50 p-3 text-amber-800">
              <p className="mb-1 font-medium">本学期待获{target != null && ' · 若全部取得，还差 '+gap(target,credits+pending)+' 学分'}</p>
              <ul className="grid gap-1 sm:grid-cols-2">{data.courses.filter(c=>c.status==='pending' && c.category===name).map(c=><li key={c.code}>{c.name} · {c.credits}</li>)}</ul>
            </div>}
            {items.length ? <><p className="font-medium text-accent-strong">已获学分明细</p><ul className="grid gap-1 sm:grid-cols-2">{items.map((item,i)=><li key={i}>{item}</li>)}</ul></> : <p>尚未找到可计入的明细。</p>}
            <p className="rounded-lg bg-canvas p-3">{data.rules[name] || '必修总量见培养方案第四节的学分分配表。各模块另有要求。'}</p>
          </div>
        </details>;
      })}
    </div>
    {official != null && professional != null && official !== professional &&
      <p className="mt-2 rounded-xl bg-accent-soft p-3 text-xs leading-5 text-accent-strong">
        教务汇总的专业选修为 {official} 分。有效成绩中，课程性质为“专业选修课”的有 {professional} 分。外语和思政选修单独列出，未重复计入。
      </p>}
    <details className="mt-4 text-xs text-ink-soft">
      <summary className="cursor-pointer text-accent-strong">查看教务原始分类</summary>
      <dl className="mt-2 space-y-1">{Object.entries(data.official).map(([name,value])=><div key={name} className="flex justify-between"><dt>{name}</dt><dd>{value} 学分</dd></div>)}</dl>
    </details>
  </section>;
}

function Checks({ data }: { data: Degree }) {
  const checks = [
    ['专业选修课', '专业选修要看课程组', /课程组/, '请对照所选方向核实组内课程。'],
    ['文化素质类', '艺术类有单独要求', /艺术类/, '成绩只标注文化素质类时，艺术类归属仍需核对。'],
    ['课外研学', '研学学分有指定项目', /须修读|创新创业实践/, '请逐项核实实验室安全与实践学分。'],
  ] as const;
  return <section className={card}>
    <h2 className="flex items-center gap-2 text-base font-semibold"><CircleAlert size={17} className="text-warn"/>容易遗漏的要求</h2>
    <p className="mt-1 text-xs leading-5 text-ink-soft">摘自培养方案第四、七节。达到分值后仍需核对这些条件。</p>
    <div className="divide-y divide-line-soft">
      {checks.map(([name,title,test,note])=>{
        const rule=data.rules[name];
        if (!rule || !test.test(rule)) return null;
        return <div key={name} className="space-y-1.5 py-4">
          <h3 className="font-semibold">{title}</h3>
          <p className="text-[13px] leading-6 text-ink-soft">{rule.replace(/（含[^）]+）/g,'')}</p>
          {name !== '专业选修课' && !!data.categories[name]?.items.length &&
            <p className="text-xs leading-5 text-ink-soft">已记录 · {data.categories[name].items.join('、')} 学分</p>}
          <p className="text-xs leading-5 text-warn">{note}</p>
        </div>;
      })}
      <div className="space-y-1.5 pt-4">
        <h3 className="font-semibold">毕业环节</h3>
        {Object.values(data.rules).filter(r=>r.includes('毕业教育')).map(rule=><p key={rule} className="text-[13px] leading-6 text-warn">{rule}</p>)}
        <p className="text-[13px] leading-6 text-ink-soft">{data.graduation}</p>
      </div>
    </div>
  </section>;
}

function Courses({ data }: { data: Degree }) {
  return <section className={card}>
    <h2 className="text-base font-semibold">已选 {data.courses.length} 门 · {data.taking == null ? '学分待核对' : '本学期计 ' + data.taking + ' 学分'}</h2>
    <p className="mt-1 text-xs leading-5 text-ink-soft">培养方案建议本学期最低修读 {data.suggested} 学分。按选课结果匹配执行计划，跨学期课程按教学进程表计分。</p>
    <table className="mt-4 w-full text-left text-[13px]">
      <thead className="bg-canvas text-xs text-ink-soft"><tr>{['课程','属性','本学期学分'].map(name=><th key={name} className="whitespace-nowrap p-3 font-medium last:text-right">{name}</th>)}</tr></thead>
      <tbody>{data.courses.map(c=><tr key={c.code} className="border-b border-line-soft last:border-none">
        <td className="p-3">{c.name} <span className="ml-1 text-xs text-muted">{c.code}</span>
          {c.note && <p className="mt-1 text-xs leading-5 text-warn">{c.note}</p>}</td>
        <td className="whitespace-nowrap p-3 text-ink-soft">{c.kind || '待核对'}</td>
        <td className="p-3 text-right font-semibold tabular-nums">{c.credits ?? '—'}
          {c.status && <span className={'block text-xs font-normal '+(c.status==='pending'?'text-amber-700':c.status==='earned'?'text-accent-strong':'text-muted')}>{statusLabel[c.status]}</span>}</td>
      </tr>)}</tbody>
    </table>
  </section>;
}

export function DegreeProgress({token, onMenu}: {token:string; onMenu:()=>void}) {
  const [result,setResult] = useState<Result>();
  const [error,setError] = useState('');
  const [tab,setTab] = useState<typeof tabs[number]>('进度概览');
  const load = useCallback(async ()=>{
    const response = await postAcademic<Result>(token,'school-progress',{});
    if (response.ok) { setResult(response.data); setError(''); }
    else setError(response.error);
  },[token]);
  useEffect(()=>{void load();},[load]);
  const data = result?.snapshot;
  return <div className="h-full overflow-y-auto bg-[#f8f9fc] text-sm text-ink">
    <div className="mx-auto max-w-[1180px] space-y-5 p-4 sm:p-7 xl:p-9">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <button aria-label="打开菜单" className="lg:hidden" onClick={onMenu}><Menu size={20}/></button>
          <div><h1 className="text-[23px] font-semibold tracking-tight">学业进度</h1>
            {data && <p className="mt-1 text-xs text-ink-soft">{data.program} · 第 {data.term} 学期</p>}
          </div>
        </div>
        <SchoolSync compact token={token} onSaved={load}/>
      </header>
      {error && <p role="alert" className="text-danger">{error} <button className={link} onClick={load}>重新读取</button></p>}
      {result?.stale && <p role="status" className="rounded-xl bg-warn-soft p-3 text-warn">上次未能完整读取学业进度。{data ? '以下保留上一次成功同步的记录。' : '请重新同步教务。'}</p>}
      {!error && !data && <div className={card + ' py-14 text-center'}>
        <BookOpen size={28} className="mx-auto mb-3 text-accent"/>
        <h2 className="font-semibold">{result ? '同步教务后查看学业进度' : '正在读取学业进度…'}</h2>
        {result && <p className="mt-2 text-ink-soft">点击上方“同步教务 / 查看成绩”，登录后会自动读取培养方案、实际选课与已修学分。</p>}
      </div>}
      {data && <>
        <section className="grid gap-6 rounded-2xl border border-accent-line bg-gradient-to-r from-accent-soft to-white p-6 sm:grid-cols-[1.4fr_1fr] sm:items-center">
          <div>
            <div className="flex items-baseline justify-between text-accent-strong">
              <span className="font-medium">已获学分</span><span className="font-semibold tabular-nums">{pct(data.earned,data.minimum).toFixed(1)}%</span>
            </div>
            <div className="my-1 flex flex-wrap items-baseline gap-2 tabular-nums text-ink-soft">
              <strong className="text-[32px] font-semibold text-accent-strong">{data.earned}</strong>
              {data.pending != null && data.pending>0 && <span className="font-medium text-amber-700">+ <strong className="text-xl">{data.pending}</strong> 待获</span>}
              <span>/ {data.minimum}</span>
            </div>
            <CreditBar earned={data.earned} pending={data.pending ?? 0} target={data.minimum}/>
            <p className="mt-2 text-xs leading-5 text-ink-soft">距最低总量还差 {gap(data.minimum,data.earned)} 学分
              {data.pending != null && data.pending>0 && <> · 若全部取得，将达到 {Number((data.earned+data.pending).toFixed(3))} 学分，还差 {gap(data.minimum,data.earned+data.pending)} 学分</>}
              {data.pending === undefined && ' · 重新同步教务可查看待获学分'}
              {data.pending === null && ' · 部分记录待核对，暂不估算待获总量'}
            </p>
          </div>
          <div className="sm:border-l sm:border-accent-line sm:pl-7">
            <p className="text-xs text-ink-soft">{data.semester} 学期 · 已选 {data.courses.length} 门</p>
            <p className="my-1 font-medium"><strong className="text-2xl font-semibold">{data.taking ?? '待核对'}</strong> 学分</p>
            <button className={link} onClick={()=>setTab('本学期课程')}>查看课程与计分依据 <ChevronRight size={14}/></button>
          </div>
        </section>
        {(data.warnings.length > 0 || data.overdue.length > 0) && <div className="space-y-1 rounded-xl bg-warn-soft p-3 text-[13px] leading-6 text-warn">
          {data.overdue.length > 0 && <p>截至本学期，这些计划必修课未匹配到有效成绩或本期选课，请核对免修或替代记录。{data.overdue.join('、')}</p>}
          {data.warnings.map((w,i)=><p key={i}>{w}</p>)}
        </div>}
        <nav className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-line" aria-label="学业进度分区">
          {tabs.map(t=><button key={t} aria-pressed={tab===t} className={'focus-ring border-b-2 pb-2.5 font-medium '+(tab===t?'border-accent text-accent-strong':'border-transparent text-ink-soft')} onClick={()=>setTab(t)}>{t}</button>)}
          <span className="ml-auto pb-2 text-xs text-muted">更新于 {new Date(data.updated).toLocaleString('zh-CN',{hour12:false})}</span>
        </nav>
        {tab==='进度概览' ? <div className="grid items-start gap-5 xl:grid-cols-[1.25fr_1fr]"><Breakdown data={data}/><Checks data={data}/></div>
          : tab==='本学期课程' ? <Courses data={data}/>
          : <section className={card}>
            <h2 className="text-base font-semibold">{data.program}</h2>
            <p className="my-3 text-[13px] leading-6 text-ink-soft">{data.graduation}</p>
            <dl className="divide-y divide-line-soft">{Object.entries(data.rules).map(([name,rule])=><div key={name} className="grid gap-2 py-3 sm:grid-cols-[190px_1fr]">
              <dt className="font-medium">{name}</dt><dd className="leading-6 text-ink-soft">{rule}</dd>
            </div>)}</dl>
          </section>}
        <footer className="space-y-1 pb-4 text-xs leading-5 text-ink-soft">
          <p><a href="https://my.csu.edu.cn/" target="_blank" rel="noreferrer" className={link}>中南大学融合门户 ↗</a> · 本科生教务</p>
          <p>已修总量取自「我的成绩 → 学业进度完成情况」，分类明细来自有效成绩与课外研学记录。</p>
          <p>在修范围取自「我的选课 → 选课结果查询」。计分和毕业要求见「培养管理 → 我的执行计划 / 我的培养方案」第四、七、八节。</p>
          <p>分类差额仅供规划，毕业资格以学校最终审核为准。</p>
        </footer>
      </>}
    </div>
  </div>;
}
