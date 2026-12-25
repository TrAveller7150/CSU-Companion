import tools from '../../../shared/agent-tools.json';
import { isValidIsoDate } from '../domain/calendar';
import type { Snapshot } from './store';
import { reconcile, type Decision } from './phoneAi';

export type Command={id:string;name:string;args:Record<string,unknown>};

function check(value:unknown): asserts value {
  if (!value) throw new Error('请核对课程、日期和节次后重试。手机仅支持查询和单项新增。');
}

export function execute(call:Command,snapshot:Snapshot,text:string): Decision|string {
  const {name,args,id}=call;
  check(Object.hasOwn(tools,name) && args && typeof args==='object' && !Array.isArray(args));
  const spec=tools[name as keyof typeof tools].function.parameters;
  const fields:Record<string,{type:string}>=spec.properties;
  for (const [k,v] of Object.entries(args)) {
    check(Object.hasOwn(fields,k) && (fields[k].type==='integer' ? Number.isInteger(v) :
      typeof v==='string' && v.length<=200));
  }
  for (const k of spec.required) check(String(args[k]??'').trim());
  if (name==='ask_user') return String(args.question);
  const {course='',date='',until=date,period='',time='',location='',kind='',title=''}=args as Record<string,string>;
  check((!date || isValidIsoDate(date)) && (!until || (isValidIsoDate(until) && until>=date)));
  const inRange=(day:string,c:string)=>(!course || c===course) && (!date || day>=date) && (!until || day<=until);
  if (name==='get_schedule') {
    check(['','morning','afternoon','evening'].includes(period) && ['','course','lab','exam'].includes(kind));
    return snapshot.lessons.filter(l=>inRange(l.date,l.course) && (!kind || l.kind===kind) &&
      (!period || period===(l.start<=4?'morning':l.start<=8?'afternoon':'evening')))
      .sort((a,b)=>a.date.localeCompare(b.date)||a.start-b.start)
      .map(l=>[l.date,'第'+l.start+'–'+l.end+'节',l.course,l.title,l.location].join(' ')).join('\n') || '没有匹配的课程安排';
  }
  if (name==='get_tasks') return snapshot.tasks.filter(t=>!t.done && inRange(t.deadline.slice(0,10),t.course))
    .map(t=>[t.deadline||'未定日期',t.course,t.title].join(' ')).join('\n') || '没有匹配的未完成待办';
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
