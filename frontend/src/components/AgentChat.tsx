import { useEffect, useRef, useState } from 'react';
import type { MessageRecord } from '../domain/types';
import { formatLocalDateTime } from '../lib/format';
import { postAcademic } from './AcademicPanel';

type Preferences={courses:string[];notes:Record<string,string>;stamp:string;background:boolean};
type Turn = { hits?:[string,string][]; memorySaved?:boolean;text:string; reply:string; undo?:string; ticket?:string; confirm?:boolean; trace?:string[]; changed?:boolean };
const labels:Record<string,string>={get_memory:'查记忆',save_memory:'保存记忆',search_messages:'查群历史',get_schedule:'查课表',get_tasks:'查待办',get_course:'查课程',create_event:'新增安排',
  update_event:'调整安排',cancel_event:'取消安排',ask_user:'追问',answer:'答复'};

export function AgentChat({token,rows,group,onSaved}:{
  token:string;rows:MessageRecord[];group:string;onSaved:()=>void;
}) {
  const [turns,setTurns]=useState<Turn[]>([]);
  const [input,setInput]=useState('');
  const [busy,setBusy]=useState(false);
  const [nearby,setNearby]=useState(false);
  const [prefs,setPrefs]=useState<Preferences>();
  const [course,setCourse]=useState('');
  const [note,setNote]=useState('');
  const [feedback,setFeedback]=useState('');
  const [allowed,setAllowed]=useState('');
  const anchor=rows.at(-1);
  const scoped=anchor && anchor.sourceKey===allowed;
  async function preferences(body:object={}) {
    const r=await postAcademic<Preferences & {reply?:string}>(token,'agent',{preferences:'read',...body});
    if (!r.ok || !r.data.courses) {setFeedback(r.ok?r.data.reply||'读取失败':r.error);return;}
    setPrefs(r.data);
    const name=r.data.courses.includes(course)?course:r.data.courses[0]||'';
    setCourse(name);
    setNote(r.data.notes[name]||'');
    setFeedback(Object.keys(body).length?'已保存':'');
  }
  const end=useRef<HTMLDivElement>(null);
  const last=turns.at(-1);
  const selected=nearby?rows:rows.slice(-1);
  useEffect(()=>{end.current?.scrollIntoView({block:'nearest'});},[turns,busy]);
  async function send(text:string,body:object) {
    if (busy || !text.trim()) return;
    setBusy(true);
    const r=await postAcademic<Omit<Turn,'text'>>(token,'agent',scoped && !last?.ticket && !('undo' in body)?
      {...body,scope:[anchor.accountAlias,anchor.groupAlias]}:body);
    setBusy(false);
    if (r.ok) {
      setInput('');
      if (r.data.changed) onSaved();
      if (r.data.memorySaved) void preferences();
    }
    setTurns(old=>[...old.map(t=>r.ok && r.data.changed && t.undo && t.undo===('undo' in body?body.undo:null)?{...t,undo:undefined}:t),
      {text,...(r.ok?r.data:{reply:r.error})}]);
  }
  return <section className="space-y-4 text-sm">
    <p className="text-xs leading-5 text-muted">可查询课表和待办，也可以直接调整一次安排。消息、相关学业资料及查询结果会发送给已配置的模型。明确操作可直接执行并撤销。</p>
    <details className="rounded-xl border border-line p-3" onToggle={e=>{if(e.currentTarget.open) void preferences();}}>
      <summary className="cursor-pointer font-medium">课程记忆与后台分析</summary>
      {prefs && <div className="mt-3 space-y-2">
        <label className="block"><input type="checkbox" checked={prefs.background} disabled={busy}
          onChange={e=>void preferences({background:e.target.checked})}/> 启用后台 Agent（DeepSeek）</label>
        <p className="text-xs text-muted">模型可按需查课表、待办、教师和课程记忆，或查同群本学期近 90 天的前文（最多 4 条）。每批最多查两轮，共 3 次。关闭后沿用原分析流程。</p>
        <select className="w-full rounded-lg border border-line p-2" value={course} onChange={e=>{
          setCourse(e.target.value);setNote(prefs.notes[e.target.value]||'');setFeedback('');
        }}>{prefs.courses.map(n=><option value={n} key={n}>{n}{prefs.notes[n]?' · 已记住':''}</option>)}</select>
        <textarea className="block w-full rounded-lg border border-line p-2" rows={2} maxLength={160}
          value={note} onChange={e=>{setNote(e.target.value);setFeedback('');}} placeholder="如，课程项目由组长提交，我负责实验报告"/>
        <p className="text-xs text-muted">仅本学期有效。相关分析会附带已保存的记忆，请勿填写个人敏感信息。</p>
        <div className="flex gap-4">
          <button className="text-accent" disabled={busy||!note.trim()} onClick={()=>void preferences({preferences:'save',course,note,stamp:prefs.stamp})}>保存记忆</button>
          {prefs.notes[course] && <button disabled={busy} onClick={()=>void preferences({preferences:'save',course,note:'',stamp:prefs.stamp})}>删除记忆</button>}
        </div>
      </div>}
      {feedback && <p role="status" className="mt-2 text-xs text-accent">{feedback}</p>}
    </details>
    {anchor && !last?.ticket && <label className="block text-xs"><input type="checkbox" checked={!!scoped}
      onChange={e=>setAllowed(e.target.checked?anchor.sourceKey:'')}/> 允许助手按需查找「{group}」本学期近 90 天的已导入消息，匹配片段会发送给模型</label>}
    {!turns.length && <div className="flex flex-wrap gap-2">
      {['明天上午有什么课？','这周有哪些待办？'].map(q=><button className="rounded-full bg-accent-soft px-3 py-2 text-accent-strong" key={q} onClick={()=>setInput(q)}>{q}</button>)}
    </div>}
    {!!rows.length && !last?.ticket && <details className="rounded-xl border border-line p-3">
      <summary className="cursor-pointer text-accent">分析选中的群通知 · {group}</summary>
      {rows.length>1 && <label className="mt-3 block"><input type="checkbox" checked={nearby} onChange={e=>setNearby(e.target.checked)}/> 附带同群前 {rows.length-1} 条消息</label>}
      <div className="my-2 max-h-48 overflow-auto text-xs">
        {selected.map(m=><p key={m.key} className="mb-2 whitespace-pre-wrap break-words">{formatLocalDateTime(m.sentAt)} {m.id.startsWith('ocr-')?'图片识别 · ':''}{m.text}</p>)}
      </div>
      <button className="font-medium text-accent" disabled={busy} onClick={()=>void send('分析 '+group+' 的 '+selected.length+' 条消息',{group,rows:selected.map(({id,text,sentAt,groupAlias,accountAlias})=>({id,text,sentAt,groupAlias,accountAlias}))})}>发送以上内容，先看建议</button>
    </details>}
    <div className="max-h-[42vh] space-y-3 overflow-auto" aria-live="polite">
      {turns.map((t,i)=><div className="space-y-2" key={i}>
        <p className="ml-auto w-fit max-w-[88%] whitespace-pre-wrap break-words rounded-xl bg-accent-soft px-3 py-2 text-accent-strong">{t.text}</p>
        <p className="whitespace-pre-wrap break-words leading-6">{t.reply}</p>
        {!!t.hits?.length && <details className="text-xs text-muted">
          <summary>本轮查阅的群消息 · {t.hits.length} 条</summary>
          {t.hits.map(([time,text],i)=><p className="mt-2 whitespace-pre-wrap break-words" key={i}>{time} · {text}</p>)}
        </details>}
        <div className="flex items-center gap-3 text-xs text-muted">
          {t.trace?.map(k=>labels[k]).join(' → ')}
          {t.undo && <button className="text-accent" disabled={busy} onClick={()=>void send('撤销这次操作',{undo:t.undo})}>撤销</button>}
        </div>
      </div>)}
      {busy && <p>正在核对课程和安排…</p>}
      <div ref={end}/>
    </div>
    {last?.ticket && <div className="flex gap-4">
      {last.confirm && <button className="text-accent" disabled={busy} onClick={()=>void send('确认执行',{ticket:last.ticket,confirm:true})}>确认执行</button>}
      <button className="text-muted" disabled={busy} onClick={()=>setTurns(old=>[...old,{text:'结束本次请求',reply:'未执行更改。'}])}>放弃本次请求</button>
    </div>}
    {!last?.confirm && <form className="flex items-end gap-2" onSubmit={e=>{e.preventDefault();void send(input,{text:input,ticket:last?.ticket});}}>
      <textarea className="min-w-0 flex-1 rounded-xl border border-line p-3" rows={2} maxLength={2000} disabled={busy}
        placeholder={last?.ticket?'直接回答上面的问题':'例如，下周一早八有什么课？'} value={input} onChange={e=>setInput(e.target.value)}/>
      <button className="primary-button rounded-xl px-4 py-3 text-white disabled:opacity-50" disabled={busy||!input.trim()}>发送</button>
    </form>}
  </section>;
}
