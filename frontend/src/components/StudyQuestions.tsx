import { useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';

export type StudyContext = {
  profile?: {major:string;year:number;number:number;majorAliases?:string[]};
  courses?: string[];
  groups?: {accountAlias:string;groupAlias:string;kind:string;course:string}[];
  term: string; scope: {id:number;course:string;day:string;label:string}[]; questions: string[]; answers: { course: string; answer: string }[]; aliases: { course: string; alias: string }[]; hints?: Record<string, string> };

const LABELS: Record<string, string> = { needed: '需单独交实验报告', no: '无需单独交实验报告', team: '组员负责', later: '稍后（明天再问）' };

export function ProfileForm({context,submit,label}:{context:StudyContext;submit:(body:Record<string,string>)=>Promise<void>;label:string}) {
  const [busy,setBusy]=useState(false);
  const [feedback,setFeedback]=useState('');
  const p=context.profile;
  const field='focus-ring mt-1 w-full rounded-lg border border-line bg-white px-2 py-2 text-sm text-ink';
  return <form className="space-y-3 text-xs text-ink-soft" onSubmit={async e=>{
    e.preventDefault();
    if (busy) return;
    const data=new FormData(e.currentTarget);
    const value=(k:string)=>String(data.get(k)??'').trim();
    setBusy(true);setFeedback('');
    try {
      await submit({answer:'profile',course:value('major'),year:value('year'),number:value('number'),alias:value('alias')});
      setFeedback('已保存，之后分析的通知将使用这些信息。');
    } catch(err) {setFeedback(err instanceof Error ? err.message : '请核对专业、年级和班号。');}
    finally {setBusy(false);}
  }}>
    <div className="grid grid-cols-2 gap-3">
      <label>专业<input className={field} name="major" required maxLength={50} defaultValue={p?.major}/></label>
      <label>专业简称（可选）<input className={field} name="alias" maxLength={16} placeholder={p?.majorAliases?.join('、')||'群通知里常用的叫法'}/></label>
      <label>入学年份<input className={field} name="year" required pattern="20[0-9]{2}" inputMode="numeric" defaultValue={p?.year}/></label>
      <label>班号<input className={field} name="number" required type="number" min={1} max={99} placeholder="如 03 班填 3" defaultValue={p?.number}/></label>
    </div>
    <p className="leading-5">仅用于本学期。分析群消息时，模型会收到这些信息和课名，用于判断适用班级和考场。修改不会更改教务原表。</p>
    {feedback && <p role="status">{feedback}</p>}
    <button className="primary-button focus-ring w-full rounded-xl px-3 py-2.5 font-medium text-white disabled:opacity-50" disabled={busy}>{busy?'正在保存…':label}</button>
  </form>;
}

export function StudyQuestions({ context, submit, groupName }: { groupName:(g:{accountAlias:string;groupAlias:string})=>string; context: StudyContext; submit: (body: Record<string, string>) => Promise<void> }) {
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const [open, setOpen] = useState(false); const [courseName, setCourseName] = useState('');
  const [aliasName, setAliasName] = useState(''); const lock = useRef(false);
  const course = context.questions[0] ?? '';

  async function send(body: Record<string, string>): Promise<boolean> {
    if (lock.current) return false;
    lock.current = true; setBusy(true); setError('');
    try { await submit(body); return true; } catch (err) { setError(err instanceof Error && err.message ? err.message : '提交失败，请稍后重试'); return false; } finally { lock.current = false; setBusy(false); }
  }

  async function addAlias() {
    const official = courseName.trim(), alias = aliasName.trim();
    if (official && alias && (await send({ course: official, answer: 'alias', alias }))) { setCourseName(''); setAliasName(''); }
  }

  const btn = 'focus-ring rounded-lg border border-line bg-white px-3 py-2.5 text-xs font-medium text-ink-soft hover:bg-canvas disabled:opacity-50';
  const input = 'focus-ring mt-1 w-full rounded-lg border border-line bg-white px-2.5 py-2 text-xs text-ink outline-none focus:border-accent-line';
  const chip = 'focus-ring shrink-0 rounded-md px-2 py-1 text-xs text-accent-strong hover:bg-accent-soft disabled:opacity-50';

  return (
    <section aria-busy={busy} className="space-y-3 text-ink">
      {course && <div className="rounded-xl border border-line bg-white p-3 sm:p-4">
          <p className="text-[11px] font-medium text-accent-strong">本学期 · 仅本门课</p>
          <h3 className="mt-0.5 break-words text-sm font-semibold leading-6">《{course}》需要单独交实验报告吗？</h3>
          <p className="mt-1 text-xs leading-5 text-muted">{context.hints?.[course] || '未找到明确截止时间，确认后将标记为时间待定'}</p>
          <p className="mt-1 text-xs text-muted">剩余 {Math.max(0, context.questions.length - 1)} 个问题</p>
          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
            <button type="button" disabled={busy} onClick={() => void send({ course, answer: 'needed' })} className={btn}>需要交</button>
            <button type="button" disabled={busy} onClick={() => void send({ course, answer: 'no' })} className={btn}>无需单交</button>
            <button type="button" disabled={busy} onClick={() => void send({ course, answer: 'team' })} className={btn}>组员负责</button>
            <button type="button" disabled={busy} onClick={() => void send({ course, answer: 'later' })} className={btn}>稍后</button>
          </div>
          <p className="mt-2 text-[11px] leading-5 text-muted">回答仅适用于本学期这门课。选“稍后”会在明天再问。</p>
      </div>}
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}

      <div className="py-1">
        <button type="button" aria-expanded={open} onClick={() => setOpen(v => !v)} className="focus-ring flex w-full items-center justify-between gap-2 rounded-lg px-2 py-2 text-left text-xs font-semibold text-ink-soft hover:bg-canvas">
          本学期的个人记忆<ChevronDown size={15} className={`shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>
        {open && <div className="mt-2 space-y-3 px-1">
          <ProfileForm key={context.term} context={context} submit={submit} label="保存本学期信息"/>
          {context.profile && <div className="rounded-lg bg-accent-soft p-3 text-xs leading-5 text-accent-strong">
            <p className="font-semibold">{context.profile.major} · {context.profile.year} 级 · {context.profile.number} 班</p>
            {context.profile.majorAliases?.map(alias=><div key={alias} className="mt-2 flex items-center justify-between">
              <span>{alias}</span>
              <button type="button" className={chip} disabled={busy} onClick={()=>void send({answer:'remove-major-alias',course:context.profile!.major,alias})}>移除简称</button>
            </div>)}
          </div>}
          {context.groups?.map(g=><div key={`${g.accountAlias}/${g.groupAlias}`} className="flex justify-between gap-3 text-xs">
            <span className="truncate text-ink-soft">{groupName(g)}</span><select aria-label={`${groupName(g)} 的课程关联`} className="max-w-[55%] rounded border border-line bg-white px-1 py-1" disabled={busy}
              value={g.course || g.kind} onChange={e=>void send({answer:'group',course:e.target.value,account:g.accountAlias,group:g.groupAlias})}>
              {['班群','年级群','其他群',...(context.courses ?? [])].map(c=><option key={c} value={c}>{c}</option>)}
            </select>
          </div>)}
          <div>
            <p className="text-[11px] font-medium text-ink">已记住的答案</p>
            {context.scope.map(s => <div key={s.id} className="flex items-center justify-between py-1 text-xs">
              <span>{s.course} · {s.day ? `${s.day} ${s.label}由组员负责` : s.label}</span>
              <button type="button" disabled={busy} className={chip} onClick={()=>void send({course:s.course, answer:'clear', id:String(s.id)})}>移除</button>
            </div>)}
            {context.answers.length ? <ul className="mt-1.5 space-y-1.5">
              {context.answers.map(a => <li key={`${a.course}-${a.answer}`} className="flex items-start gap-2 rounded-lg border border-line-soft bg-white px-2.5 py-2">
                <div className="min-w-0 flex-1"><p className="break-words text-xs font-medium text-ink">{a.course}</p><p className="mt-0.5 break-words text-[11px] leading-5 text-muted">{LABELS[a.answer] ?? a.answer}</p></div>
                <button type="button" disabled={busy} onClick={() => void send({ course: a.course, answer: 'forget' })} className={chip}>撤销</button>
              </li>)}
            </ul> : null}
            <p className="mt-1.5 text-[11px] leading-5 text-muted">撤销仅移除记忆，不删除已有待办。</p>
          </div>
          <div className="border-t border-line-soft pt-3">
            <p className="text-[11px] font-medium text-ink">课程别名</p>
            {context.aliases.length ? <ul className="mt-1.5 space-y-1.5">
              {context.aliases.map(a => <li key={`${a.course}-${a.alias}`} className="flex items-center gap-2 rounded-lg border border-line-soft bg-white px-2.5 py-2">
                <p className="min-w-0 flex-1 break-words text-xs text-ink"><span className="font-medium">{a.course}</span><span className="text-muted"> → {a.alias}</span></p>
                <button type="button" disabled={busy} onClick={() => void send({ course: a.course, answer: 'remove', alias: a.alias })} className={chip}>删除</button>
              </li>)}
            </ul> : <p className="mt-1.5 text-xs text-muted">暂无课程别名。</p>}
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
              <label className="text-xs text-muted">课程正式名
                <select value={courseName} disabled={busy} onChange={e => setCourseName(e.target.value)} className={input}>
                  <option value="">选择本学期课程</option>
                  {context.courses?.map(c=><option key={c} value={c}>{c}</option>)}
                </select>
              </label>
              <label className="text-xs text-muted">别名
                <input type="text" value={aliasName} disabled={busy} onChange={e => setAliasName(e.target.value)} placeholder="例如：高数" className={input} />
              </label>
              <button type="button" disabled={busy || !courseName.trim() || !aliasName.trim()} onClick={() => void addAlias()} className="primary-button focus-ring rounded-lg px-3 py-2.5 text-xs font-medium text-white disabled:opacity-60 sm:col-span-2">添加课程别名</button>
            </div>
          </div>
        </div>}
      </div>
    </section>
  );
}
