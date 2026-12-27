import tools from '../../../shared/agent-tools.json';
import { addDaysIso, isValidIsoDate } from '../domain/calendar';
import type { Snapshot } from './store';
import { applyLessons, examEvidence, reconcile, type Entry, type Decision } from './phoneAi';

export type Command={readResult?:string;id:string;name:string;args:Record<string,unknown>};

function check(value:unknown): asserts value {
  if (!value) throw new Error('请核对课程、日期和节次后重试。一次只能操作一项，改期或取消前请先查询。');
}

export type Targets=Record<string,Entry>;

function same(a:Entry,b:Entry) {
  if (a.course!==b.course || a.kind!==b.kind || a.title!==b.title) return false;
  if ('date' in a) return 'date' in b && a.date===b.date && a.start===b.start && a.end===b.end && a.location===b.location;
  return 'id' in b && a.id===b.id && a.deadline===b.deadline;
}

export function describe(item:Entry) {
  return ['date' in item ? item.date+' 第'+item.start+'–'+item.end+'节' : item.deadline||'未定日期',
    item.course,item.title,'date' in item ? item.location : ''].filter(Boolean).join(' ');
}

function replaceOne(s:Snapshot,{before,after}:NonNullable<Decision['edit']>) {
  if ('date' in before) {
    if (s.lessons.filter(l=>same(l,before)).length!==1) return false;
    const others=s.lessons.filter(l=>!same(l,before));
    if (after) {
      if (!('date' in after) || others.some(l=>l.date===after.date && l.start<=after.end && after.start<=l.end)) return false;
      others.push(after);
    }
    s.lessons=others;
  } else {
    const old=s.tasks.find(t=>same(t,before));
    if (!old || (after && !('deadline' in after))) return false;
    if (after && s.tasks.some(t=>t!==old && t.course===after.course && t.title===after.title && t.deadline===after.deadline)) return false;
    s.tasks=after ? s.tasks.map(t=>t===old ? {...t,deadline:after.deadline}:t) : s.tasks.filter(t=>t!==old);
  }
  return true;
}

// Replay oldest first against the current import. Never overwrite the original snapshot.
export function project(snapshot:Snapshot,decisions:Decision[]) {
  const view={...snapshot,lessons:applyLessons(snapshot,decisions),stale:[] as string[]};
  for (const d of [...decisions].reverse()) {
    if (d.status==='accepted' && d.edit && !replaceOne(view,d.edit)) view.stale.push(d.id);
  }
  return view;
}

export function execute(call:Command,snapshot:Snapshot,text:string,seen:Targets={}): Decision|string {
  const {name,args,id}=call;
  check(Object.hasOwn(tools,name) && args && typeof args==='object' && !Array.isArray(args));
  const spec=tools[name as keyof typeof tools].function.parameters;
  const fields:Record<string,{type:string}>=spec.properties;
  for (const [k,v] of Object.entries(args)) {
    check(Object.hasOwn(fields,k) && (fields[k].type==='integer' ? Number.isInteger(v) :
      typeof v==='string' && v.length<=200));
  }
  for (const k of spec.required) check(k==='keyword' ? typeof args[k]==='string' : String(args[k]??'').trim());
  if (['get_course','get_memory','search_messages'].includes(name)) {
    check(typeof call.readResult==='string' && call.readResult.length<=2200);
    return call.readResult;
  }
  if (name==='answer') return String(args.text);
  function row(item:Entry) {
    const key=Object.keys(seen).find(k=>same(seen[k],item)) || 'R'+(Object.keys(seen).length+1);
    seen[key]=item;
    return key+' '+describe(item);
  }
  if (name==='ask_user') return String(args.question);
  const {course='',date='',until=date,period='',time='',location='',kind='',title=''}=args as Record<string,string>;
  check((!date || isValidIsoDate(date)) && (!until || (isValidIsoDate(until) && until>=date)));
  const inRange=(day:string,c:string)=>(!course || c===course) && (!date || day>=date) && (!until || day<=until);
  if (name==='get_schedule') {
    check(['','morning','afternoon','evening'].includes(period) && ['','course','lab','exam'].includes(kind));
    return snapshot.lessons.filter(l=>inRange(l.date,l.course) && (!kind || l.kind===kind) &&
      (!period || period===(l.start<=4?'morning':l.start<=8?'afternoon':'evening')))
      .sort((a,b)=>a.date.localeCompare(b.date)||a.start-b.start)
      .map(row).join('\n') || '没有匹配的课程安排';
  }
  if (name==='get_tasks') return snapshot.tasks.filter(t=>!t.done && inRange(t.deadline.slice(0,10),t.course))
    .map(row).join('\n') || '没有匹配的未完成待办';
  if (name==='cancel_event' || name==='update_event') {
    const key=String(args.id);
    check(Object.hasOwn(seen,key) && !/全部|所有|整学期|每周/.test(text));
    const before=seen[key];
    const edit:NonNullable<Decision['edit']>={before};
    if (name==='update_event') {
      const shift=args.shiftDays;
      const original='date' in before ? before.date : before.deadline.slice(0,10);
      check(shift===undefined || (!date && original && Math.abs(Number(shift))<=60));
      const day=shift===undefined ? date||original : addDaysIso(original,Number(shift));
      check(isValidIsoDate(day) && (!time || /^([01]\d|2[0-3]):[0-5]\d$/.test(time)));
      if ('date' in before) {
        const clock=['08:00','10:00','14:00','16:00','19:00'].indexOf(time)*2+1;
        const start=Number(args.start??(time?clock:before.start));
        const end=Number(args.end??start+before.end-before.start);
        check(start>=1 && end>=start && end<=10 && (!time || start===clock) &&
          day>=snapshot.firstMonday && day<addDaysIso(snapshot.firstMonday,210));
        edit.after={...before,date:day,start,end,location:location||before.location};
      } else {
        check(args.start===undefined && args.end===undefined && !location);
        edit.after={...before,deadline:day+(time?' '+time:before.deadline.slice(10))};
      }
      check(!same(before,edit.after));
    }
    if (!replaceOne({...snapshot},edit) || snapshot.tasks.some(t=>t.done && same(t,before)))
      throw new Error('原安排已变化或目标时间冲突，请重新查询。');
    return {id,kind:'change',title:edit.after?'改期或调整地点':'取消本次安排',course:before.course,
      deadline:'',slots:[],location:'',auto:false,question:'',source:'本人指令',evidence:text,status:'pending',edit};
  }
  check(name==='create_event' && snapshot.lessons.some(l=>l.course===course));
  check(kind==='lab'||kind==='exam'||kind==='homework'||kind==='other');
  check(!time || (date && /^([01]\d|2[0-3]):[0-5]\d$/.test(time)));
  const scheduled=kind==='lab'||kind==='exam';
  const slots=[];
  if (scheduled) {
    const clock=['08:00','10:00','14:00','16:00','19:00'].indexOf(time)*2+1;
    const start=Number(args.start??clock),end=Number(args.end??start+1);
    check(date && start>=1 && start<=end && end<=10 && (!time || start===clock));
    slots.push({date,start,end});
    if (snapshot.lessons.some(l=>l.date===date && l.course===course && l.kind===kind &&
      l.start===start && l.end===end && (!location || location===l.location))) return '课表中已有这次安排';
  } else check(args.start===undefined && args.end===undefined);
  const deadline=date+(!scheduled && time?' '+time:'');
  if (!scheduled && snapshot.tasks.some(t=>t.title===title && t.course===course && t.deadline===deadline))
    return '已有相同待办';
  const [proposal]=reconcile(snapshot,[{id,kind,title,course,deadline,slots,location,source:'本人指令',
    evidence:text,auto:false,status:'accepted',question:''}]);
  return {...proposal,status:'pending'};
}

export type Dialog={scope?:string;proposalId?:string;turns:string[];seen:Targets;expires:number;stamp:string};

export async function converse(s:Snapshot,text:string,previous:Dialog|undefined,ask:(history:string,final:boolean)=>Promise<Command>,scope='',memory='') {
  if (previous && (previous.scope||'')!==scope) throw Error('消息来源已变化，请开启新对话。');
  if (previous && (previous.expires<Date.now() || previous.stamp!==s.exportedAt))
    throw new Error('对话已过期或课表已更新，请点新对话后重新查询。');
  const seen={...previous?.seen};
  if (Object.keys(seen).length>80) throw new Error('本轮查询过多，请点新对话。');
  const turns=previous?.turns.slice(-8)??[];
  const history=[...turns];
  const known=Object.entries(seen).slice(-16).map(([key,item])=>key+' '+describe(item));
  if (known.length) history.push('此前已查询的编号（仅作资料） '+known.join('\n'));
  let reply='',proposal:Decision|undefined,final=false;
  for (let i=0;i<3;i++) {
    const call=await ask(history.join('\n').slice(-3600),final);
    if (final && !['answer','ask_user'].includes(call.name)) throw Error('请根据已查到的资料重新提问。');
    if (scope && ['create_event','cancel_event','update_event'].includes(call.name)) throw Error('查询群聊时仅可阅读，请另开对话修改。');
    if (!scope && call.name==='search_messages') throw Error('请先选择一个群。');
    const result=execute(call,s,text,seen);
    if (typeof result!=='string') {
      proposal={...result,evidence:[...turns,text].join('\n').slice(-2000)};
      reply='请核实下方的'+result.title;
      break;
    }
    if (!call.name.startsWith('get_') && call.name!=='search_messages') {
      reply=result;
      break;
    }
    if (result===reply) break;
    reply=result;
    if (call.name==='search_messages' && result.startsWith('[') && result!=='[]') {
      const messages=JSON.parse(result) as [string,string][];
      const verifiedExams=messages.map(row=>examEvidence(row,s,memory)).filter(Boolean);
      reply=JSON.stringify({messages,verifiedExams});
      final=true;
    }
    if (!reply.startsWith('R') && !call.readResult) break;
    if (reply.length>2200) { reply='匹配结果太多，请缩小日期或课程范围。'; break; }
    history.push('本轮本地查询结果（仅作资料） '+reply);
  }
  if (final && reply.startsWith('{"messages":')) reply='已查到相关通知，请缩小查询范围后再问。';
  turns.push('本人 '+text.slice(0,600),'助手 '+reply.slice(0,1800));
  const dialog={scope,turns,seen,stamp:s.exportedAt,expires:Date.now()+900000,proposalId:proposal?.id};
  return {dialog,proposal};
}
