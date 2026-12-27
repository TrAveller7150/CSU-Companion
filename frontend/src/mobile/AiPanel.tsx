import { useCallback, useEffect, useRef, useState } from 'react';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { Sparkles, Settings2 } from 'lucide-react';
import { formatLocalDateTime, localDayKey } from '../lib/format';
import { reconcile, contextFor, interpret, clarify, recoverEarlyLab, type Analysis, type Decision } from './phoneAi';
import { includeAiTask, loadSnapshot, removePhoneTask, type Snapshot } from './store';
import { converse, describe, project, type Dialog, type Command } from './mobileAgent';
import './ai.css';

type Status = {
  configured:boolean; enabled:boolean; listening:boolean; model:string; running:boolean;
  scopes?:string[]; pending:number; last:number; overflow:boolean; error:string; results:Analysis[];
};
type Action = 'enable'|'pause'|'retry'|'forget'|'ack';
const native = registerPlugin<{
  context(data:{info:ReturnType<typeof contextFor>}):Promise<void>;
  status():Promise<Status>;
  control(data:{action:Action;id?:string}):Promise<void>;
  configure(data:{key:string;model:string}):Promise<void>;
  analyze(data:{text:string;time:number;command:true;history:string;scope:string;final:boolean}):Promise<Command>;
  analyze(data:{text:string;time:number}):Promise<Analysis>;
}>('PhoneAnalysis');

function failure(e:unknown) {
  return e instanceof Error ? e.message : '操作未完成，请重试';
}

function taskId(d:Decision) { return 'phone:ai:'+d.id; }

export function AiPanel({snapshot,onSave,visible,onDecisions}:{
  snapshot:Snapshot; onSave:(s:Snapshot)=>void; visible:boolean; onDecisions:(d:Decision[])=>void;
}) {
  const term = 'csu:ai:'+snapshot.semester+':'+snapshot.firstMonday;
  const [status,setStatus]=useState<Status>();
  const [memory,setMemory]=useState(()=>localStorage.getItem(term+':notes')??'');
  const [draft,setDraft]=useState(memory);
  const [items,setItems]=useState<Decision[]>(()=>{
    try { return JSON.parse(localStorage.getItem(term)??'[]'); } catch { return []; }
  });
  const latest=useRef(items);
  const [busy,setBusy]=useState('');
  const [feedback,setFeedback]=useState('');
  const [error,setError]=useState('');
  const [scope,setScope]=useState('');
  const [dialog,setDialog]=useState<Dialog>();
  const [text,setText]=useState('');
  const [date,setDate]=useState(()=>localDayKey(Date.now()/1000));
  const [config,setConfig]=useState(false);
  const [key,setKey]=useState('');
  const [model,setModel]=useState('');
  const [consent,setConsent]=useState(false);
  const active=useRef(true);

  const commit=useCallback((next:Decision[])=>{
    localStorage.setItem(term,JSON.stringify(next));
    latest.current=next;
    setItems(next);
    onDecisions(next);
  },[term,onDecisions]);

  const saveTask=useCallback((d:Decision)=>{
    if (d.edit || d.slots.length) return;
    const saved=includeAiTask({id:taskId(d),kind:d.kind,course:d.course,title:d.title,deadline:d.deadline,done:false});
    onSave(saved);
  },[onSave]);

  const receive=useCallback((batch:Analysis)=>{
    const current=loadSnapshot();
    if (!current || !active.current || term!=='csu:ai:'+current.semester+':'+current.firstMonday) return;
    const next=[...latest.current];
    let count=0;
    for (const d of interpret(batch,project(current,next),memory)) {
      if (next.some(old=>old.id===d.id || (old.course===d.course && old.title===d.title &&
        old.deadline===d.deadline && old.kind===d.kind && JSON.stringify(old.slots)===JSON.stringify(d.slots) &&
        (old.status==='accepted'||old.evidence===d.evidence)))) continue;
      if (d.slots.some(slot=>next.some(old=>old.status==='accepted' && old.slots.some(s=>
        s.date===slot.date && s.start<=slot.end && slot.start<=s.end)))) d.auto=false;
      if (d.auto) {
        saveTask(d);
        d.status='accepted';
      }
      next.unshift(d);
      count++;
    }
    if (count) commit(next);
    return count;
  },[commit,saveTask,term,memory]);

  const refresh=useCallback(async()=>{
    const data=await native.status();
    if (!active.current) return;
    setStatus(data);
    for(const batch of data.results) {
      if(receive(batch)===undefined) return;
      await native.control({action:'ack',id:batch.id});
    }
  },[receive]);

  useEffect(()=>{
    active.current=true;
    const checked=reconcile(snapshot,latest.current);
    if (checked.some((d,i)=>d!==latest.current[i])) commit(checked);
    else onDecisions(latest.current);
    return ()=>{active.current=false;};
  },[onDecisions,commit,snapshot.exportedAt]);
  useEffect(()=>{
    if(!Capacitor.isNativePlatform()) return;
    let cancelled=false;
    const check=()=>{ if (!document.hidden && !cancelled) void refresh().catch(e=>setError(failure(e))); };
    void native.context({info:contextFor(project(snapshot,items),memory)}).then(check).catch(e=>setError(failure(e)));
    const interval=window.setInterval(check,visible?4000:15000);
    document.addEventListener('visibilitychange',check);
    return ()=>{cancelled=true;clearInterval(interval);document.removeEventListener('visibilitychange',check);};
  },[snapshot,items,memory,refresh,visible]);

  async function run(label:string, action:()=>Promise<string>) {
    if(busy) return;
    setError(''); setFeedback(''); setBusy(label);
    try {
      const message=await action();
      if (!active.current) return;
      setFeedback(message);
      await refresh();
    } catch(e) {setError(failure(e));}
    finally {setBusy('');}
  }

  function control(action:Action) {
    if(action==='enable' && !window.confirm('将后续选中且系统确认是群聊的通知正文、时间与学业上下文发往 DeepSeek，可能产生费用。确定开启？')) return;
    if(action==='pause' && !window.confirm('关闭将清除排队中的通知，已经发出的请求无法撤回。继续？')) return;
    if(action==='forget' && !window.confirm('删除本机密钥并关闭自动分析？已保存的学业记录不受影响。')) return;
    void run('正在更新设置',async()=>{
      await native.control({action});
      if(action==='forget') {setKey('');setConsent(false);}
      return '已更新';
    });
  }

  function decide(d:Decision,accept:boolean) {
    try {
      if(d.edit) {
        const next=latest.current.map(v=>v.id===d.id?{...v,status:accept?'accepted' as const:'ignored' as const}:v);
        const view=project(snapshot,next);
        const before=d.edit.before;
        const completed='id' in before && current.tasks.some(t=>t.id===before.id && t.done);
        if(accept && (view.stale.includes(d.id) || completed)) throw new Error('原安排已变化或时间冲突，请重新查询。');
        if(!accept && view.stale.some(id=>!current.stale.includes(id))) throw new Error('请先撤销对此安排的后续调整。');
        commit(next);
        setError('');
        setFeedback(accept?'已在手机更新，可在下方撤销。':'已撤回本次操作。');
        const after=d.edit.after;
        if (accept && after && dialog?.proposalId===d.id) {
          setDialog({...dialog,proposalId:undefined,seen:{R1:after},
            turns:['本人 已确认改期','助手 当前目标 R1 '+describe(after)]});
        } else setDialog(undefined);
        return;
      }
      if (accept && d.replacement && !d.slots.length) throw Error('请先补充完整的实验安排。');
      if (accept && d.slots.length && reconcile(current,[{...d,status:'accepted'}])[0].status==='pending')
        throw Error('与已有安排冲突，请先核对日期和节次。');
      if(accept) saveTask(d);
      else if(snapshot.tasks.some(t=>t.id===taskId(d))) onSave(removePhoneTask(taskId(d)));
      commit(latest.current.map(v=>v.id===d.id?{...v,status:accept?'accepted':'ignored'}:v));
    } catch(e) {setError(failure(e));}
  }

  if (!visible) return null;
  const configured=status?.configured;
  const pending=items.filter(d=>d.status==='pending');
  const current=project(snapshot,items);
  const accepted=items.filter(d=>d.status==='accepted');
  return <main className="notice-test ai-view">
    <header><Sparkles size={21}/><h1>学业助手</h1>
      <button onClick={()=>setConfig(!config)}><Settings2 size={17}/> 模型设置</button></header>
    {!Capacitor.isNativePlatform() && <p>请在 Android 安装包中使用手机模型。</p>}
    {(config || !configured) && <section className="probe-card">
      <h2>DeepSeek · 手机独立配置</h2>
      <p>密钥加密保存在这台手机中，不通过扫码同步。验证会发送一条合成消息，可能产生少量费用。</p>
      <input aria-label="模型" placeholder="模型名称" value={model||status?.model||'deepseek-flash'}
        onChange={e=>setModel(e.target.value)}/>
      <input type="password" autoComplete="off" placeholder="输入 API Key" aria-label="API Key" value={key} onChange={e=>setKey(e.target.value)}/>
      <label><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/>同意连接 api.deepseek.com 验证</label>
      <div className="probe-actions">
        <button className="probe-start" disabled={!key.trim()||!consent||!!busy} onClick={()=>void run('正在验证密钥',async()=>{
          await native.configure({key,model:model||status?.model||'deepseek-flash'});
          setKey('');setConsent(false);setConfig(false);
          return '连接成功，自动分析默认关闭';
        })}>验证并保存</button>
        {configured && <button disabled={!!busy} onClick={()=>control('forget')}>删除密钥</button>}
      </div>
    </section>}
    {busy && <p role="status">{busy}…</p>}
    {(error||feedback) && <p className="ai-evidence" role={error?'alert':'status'}>{error||feedback}</p>}
    {configured && <section className="probe-card">
      <h2>日程对话</h2>
      {dialog && <>
        <div className="ai-thread">{dialog.turns.map((line,i)=><p className="ai-evidence" key={i}>{line}</p>)}</div>
        <button disabled={!!busy} onClick={()=>{setDialog(undefined);setFeedback('');setError('');setText('');}}>新对话</button>
      </>}
      <label>群消息检索
        <select disabled={!!dialog||!!busy} value={scope} onChange={e=>setScope(e.target.value)}>
          <option value="">不查群聊</option>
          {status?.scopes?.map(s=><option key={s} value={s}>{s.startsWith('wx:')?'微信':'QQ'} · {s.slice(3)}</option>)}
        </select>
      </label>
      {scope && <p>当前对话只读，可检索这台手机已处理的该群通知。切换来源或修改日程请开启新对话。</p>}
      <textarea rows={4} maxLength={4000} value={text} disabled={!!busy} placeholder={dialog?"继续回答，或补充时间、地点":"例如，明早的数学实验推迟两天"} onChange={e=>setText(e.target.value)}/>
      <label>原消息日期<input type="date" disabled={!!busy||!!dialog} value={date} onChange={e=>setDate(e.target.value)}/></label>
      <p>会将这段文字、北京时间日期、课表课程名、个人记忆、近期对话和相关查询结果发给 DeepSeek。对话保留 15 分钟。修改仅在手机生效。</p>
      <button disabled={!!busy||!date||!text.trim()} onClick={()=>void run('正在理解指令',async()=>{
        const result=await converse(current,text,dialog,(history,final)=>native.analyze({
          text,time:Date.parse(date+'T12:00:00+08:00'),command:true,history,scope,final}),scope,memory);
        if(!active.current || loadSnapshot()?.exportedAt!==snapshot.exportedAt) return '课表已更新，请重新查询';
        if(result.proposal) commit([result.proposal,...latest.current]);
        setDialog(result.dialog);
        setText('');
        return '';
      })}>{dialog?'继续对话':'发送指令'}</button>
      <button className="probe-start" disabled={!!busy||!!scope||!date||!text.trim()} onClick={()=>void run('正在分析通知',async()=>{
        const batch=await native.analyze({text,time:Date.parse(date+'T12:00:00+08:00')});
        const count=receive(batch);
        if(count) setText('');
        return count?'已整理 '+count+' 项，请查看下方结果':'没有新的明确事务，原文已保留在输入框';
      })}>单独分析通知</button>
    </section>}
    <section className="probe-card">
      <h2>群通知自动分析 · {status?.enabled?'已开启':'已关闭'}</h2>
      <p>{status?.listening?'监听已连接':'请在「群通知」选择群并开始监听'}。仅发送开启后系统明确标识的目标群通知及相关学业资料，可按需查询同群已处理通知。只有群名时，实验课短通知仅在本机识别，结果列在下方。紧急通知优先，普通消息等两分钟合并。系统可能延迟执行。</p>
      {items.some(d=>d.source.endsWith("仅本机识别")) && <p>本机已识别实验通知，未发送给模型。请在下方核实。</p>}
      <small>{status?.running?'AI 正在分析':(status?.pending??0)+' 条排队中'}{status?.last?' · 上次处理 '+formatLocalDateTime(status.last):''}</small>
      {status?.overflow && <p>通知队列已满，可能漏收，请扫码补充。</p>}
      {status?.error && <p role="alert">{status.error}，已暂停重试。</p>}
      <div className="probe-actions">
        <button disabled={!!busy||(!status?.enabled && (!configured||!status?.listening))} onClick={()=>control(status?.enabled?'pause':'enable')}>
          {status?.enabled?'关闭自动分析':'开启自动分析'}</button>
        {status?.error && <button disabled={!!busy} onClick={()=>control('retry')}>重试</button>}
      </div>
    </section>
    <details className="probe-card"><summary>个人记忆 · {snapshot.semester}</summary>
      {snapshot.studyNotes && <p className="ai-evidence">电脑导入 · {snapshot.studyNotes}</p>}
      <p>保存专业、班级、分工和课程别名。课程分工按需查询，每行写「正式课名：分工」。其他个人说明会附在请求中，请勿填写密码、姓名或学号。课程别名每行写一条，格式为「简称=课表正式名」。</p>
      <textarea rows={4} maxLength={500} value={draft} onChange={e=>setDraft(e.target.value)} placeholder="例如：本学期课程项目由组长提交"/>
      <button disabled={!!busy} onClick={()=>{try{localStorage.setItem(term+':notes',draft);setMemory(draft);setFeedback('个人记忆已更新');}catch(e){setError(failure(e));}}}>保存记忆</button>
    </details>
    <h2>需要核实 · {pending.length}</h2>
    {[...pending,...accepted].map((d,i)=>{
      const task=snapshot.tasks.find(t=>t.id===taskId(d));
      const lab=(d.status==='pending'|| (task && !task.done)) && recoverEarlyLab(d,current,memory);
      return <div key={d.id}>
      {i===pending.length && <h2>已加入 · {accepted.length}</h2>}
      <section className="probe-card">
        <small>{d.source} · {d.course}</small><h2>{d.title}</h2>
        {d.edit ? <>
          <p>原安排 · {describe(d.edit.before)}</p>
          <strong>{d.edit.after?'调整为 · '+describe(d.edit.after):'仅取消这一次'}</strong>
          {current.stale.includes(d.id) && <p role="alert">原安排已变化或冲突，修改未应用。</p>}
        </> : <strong>{d.slots.length?d.slots.map(s=>s.date+' 第'+s.start+'–'+s.end+'节').join('、'):d.deadline||'未设时间'} {d.location}</strong>}
        {d.question && <p>{d.question}</p>}
        {d.status==='pending' && !lab && !d.edit && ['lab','exam'].includes(d.kind) && (d.replacement || d.slots.length<=1) &&
          <form onSubmit={e=>{
            e.preventDefault();
            const field=e.currentTarget.elements.namedItem('reply') as HTMLInputElement;
            try {
              const updated=clarify(d,field.value,current,memory,localDayKey(Date.now()/1000));
              commit(latest.current.map(v=>v.id===d.id?updated:v));
              field.value='';
              setError('');
            } catch(err) {setError(failure(err));}
          }}>
            <input name="reply" aria-label="补充课程或时间" placeholder={d.replacement?'补充原课周次、新日期和节次':'补充课程、日期或节次，如第3-4节'} maxLength={100} required/>
            <button>补充安排</button>
          </form>}
        <details><summary>查看原文</summary><p className="ai-evidence">{d.evidence}</p></details>
        <div className="probe-actions">
          {lab && <button onClick={()=>{
            try {
              commit(latest.current.map(v=>v.id===d.id?lab:v));
              if (task) onSave(removePhoneTask(task.id));
              setFeedback('已加入 '+lab.slots[0].date+' 第 1–2 节');
            } catch(e) {setError(failure(e));}
          }}>转入课表 · {lab.slots[0].date} 第 1–2 节</button>}
          {!lab && d.status==='pending' && (!d.replacement || d.slots.length>0) && <button onClick={()=>decide(d,true)}>{d.edit?'确认'+(d.edit.after?'调整':'取消本次安排'):d.replacement?'确认替换原课':d.slots.length?'加入课表':d.kind==='change'?'记为变更提醒':d.kind==='lab'||d.kind==='exam'?'先记为待办':'加入待办'}</button>}
          <button onClick={()=>decide(d,false)}>{d.status==='pending'?'忽略':d.edit?'撤销修改':'撤销加入'}</button>
        </div>
      </section>
    </div>;})}
  </main>;
}
