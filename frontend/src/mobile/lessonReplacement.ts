import policy from '../../../shared/lesson-replacement.json';
import { addDaysIso, isValidIsoDate, mondayOfWeekIso } from '../domain/calendar';
import type { Analysis, Decision } from './phoneAi';
import type { Snapshot } from './store';

type Slot=Decision['slots'][number];
type Event=Analysis['events'][number];
type Lesson=Snapshot['lessons'][number];
const range=new RegExp(policy.range);
const uncertain=new RegExp(policy.uncertain);
const compact=(s:string)=>s.replace(/[\s·《》()（）_-]/g,'').toLowerCase();
const overlaps=(a:Slot,b:Slot)=>a.date===b.date && a.start<=b.end && b.start<=a.end;
const lessonKey=(l:Lesson)=>JSON.stringify([l.date,l.start,l.end,l.course,l.location,l.title]);
const weekdays='一二三四五六日';
function when(first:string,month:number,day:number,year?:string) {
  const y=year||String(+first.slice(0,4)+Number(month<+first.slice(5,7)));
  const date=y+'-'+String(month).padStart(2,'0')+'-'+String(day).padStart(2,'0');
  return isValidIsoDate(date)?date:'';
}

export function courseIn(text:string,names:string[],aliases:Record<string,string>) {
  const label=compact(text);
  const hits=new Set([...names,...Object.keys(aliases)].filter(n=>compact(n) && label.includes(compact(n))).map(n=>aliases[n]||n));
  return hits.size===1?[...hits][0]:hits.size?'?':'';
}

export function groupFromDates(batch:Analysis,s:Snapshot) {
  if(!/课程群|教学群|课群/.test(batch.group) || /班群|年级群/.test(batch.group)) return '';
  const dates=new Set<string>(),names=new Set<string>();
  for(const [,text] of [...batch.nearby??[],...batch.rows]) {
    if(uncertain.test(text)) continue;
    for(const m of text.matchAll(/^\s*(\d{1,2})月(\d{1,2})日\s*第?\s*(\d{1,2})\s*[-–—~～至到]\s*(\d{1,2})\s*节\s*(?:上机|实验)课?地点[是为：: ]+[^\n]+$/gm)) {
      const date=when(s.firstMonday,+m[1],+m[2]);
      const hits=s.lessons.filter(l=>l.kind==='course' && l.date===date && l.start===+m[3] && l.end===+m[4]);
      if(hits.length!==1) return '';
      dates.add(date);names.add(hits[0].course);
    }
  }
  return dates.size>=2 && names.size===1?[...names][0]:'';
}

function readSlots(raw:string,first:string):Slot[] {
  const text=raw.replace(/\s/g,'');
  const dated=[...text.matchAll(new RegExp(policy.dated,'g'))];
  if(dated.length) return dated.map(([,year,m,d,a,b])=>({date:when(first,+m,+d,year),start:+a,end:+b}));
  const timing=text.replace(range,'');
  const weeks=new Set([...timing.matchAll(/第(\d{1,2})周/g)].map(m=>+m[1]));
  const days=new Set([...timing.matchAll(/(?:星期|周|礼拜)([一二三四五六日天])/g)].map(m=>weekdays.indexOf(m[1].replace('天','日'))));
  const spans=new Set([...timing.matchAll(/(\d{1,2})[-–—~～至到](\d{1,2})节/g)].map(m=>m[1]+'-'+m[2]));
  if(days.size!==1 || spans.size!==1) return [];
  const [start,end]=[...spans][0].split('-').map(Number);
  return [...weeks].map(w=>({date:addDaysIso(first,7*(w-1)+[...days][0]),start,end}));
}

function alreadyScheduled(s:Snapshot,course:string,location:string,slots:Slot[]) {
  return slots.length>0 && slots.every(slot=>s.lessons.some(l=>l.kind==='lab' && l.course===course &&
    l.date===slot.date && l.start===slot.start && l.end===slot.end && (!location||l.location===location)));
}

export function replacementFits(s:Snapshot,d:Decision) {
  const keys=d.replacement?.originals;
  if(!keys) return !d.replacement;
  const current=s.lessons.filter(l=>l.course===d.course && l.kind==='course' && d.replacedWeeks?.includes(mondayOfWeekIso(l.date)));
  if(!current.length) return alreadyScheduled(s,d.course,d.location,d.slots);
  return current.length===keys.length && current.every(l=>keys.includes(lessonKey(l))) &&
    !s.lessons.some(l=>!current.includes(l) && d.slots.some(slot=>overlaps(l,slot)));
}

export function checkReplacement(d:Decision,s:Snapshot,proposal?:Event,reply=''):Decision {
  const state={...d.replacement!};
  delete state.originals;
  const raw=state.text.replace(/\s/g,'');
  const answer=reply.replace(/\s/g,'');
  const evidence=reply?d.evidence+'\n本人补充 '+reply:d.evidence;
  const base:Decision={...d,auto:false,slots:[],replacedWeeks:undefined,replacement:state,evidence};
  const ask=(question:string)=>({...base,question});
  if(!d.course || !s.lessons.some(l=>l.course===d.course)) return ask('请补充课表中的课程全名。');
  if(uncertain.test(raw+answer) || !new RegExp(policy.topic).test(raw) || /…$/.test(raw))
    return ask('通知可能不完整或仅适用于部分人，请核实原文，暂时保留原课。');
  const original=raw.match(range),given=answer.match(range);
  const span=given||original;
  if(given && original && (given[1]!==original[1] || given[2]!==original[2])) return ask('原周次和通知不一致，请核对。');
  if(span) state.weeks=[+span[1],+span[2]];
  if(!state.weeks) return ask('原课是第几周到第几周？请同时补充新日期和节次。');
  const [a,b]=state.weeks;
  if(a<1||a>=b||b>26||state.day<s.firstMonday||state.day>=addDaysIso(s.firstMonday,7*b))
    return ask('原课周次与本学期不符，请核对。');
  const weeks=Array.from({length:b-a+1},(_,i)=>addDaysIso(s.firstMonday,7*(a+i-1)));
  const slots=readSlots(answer.includes('节')?answer:raw,s.firstMonday);
  if(!slots.length || slots.some(t=>!t.date||t.start<1||t.end<t.start||t.end>10||!weeks.includes(mondayOfWeekIso(t.date))) ||
    new Set(slots.map(t=>t.date)).size!==slots.length) return ask('改在哪几天、第几节？请逐次写明日期和节次。');
  if(proposal?.kind==='replace_lessons') {
    const claimed=String(proposal.slots||'').split(',').map(v=>v.trim()).sort();
    if(proposal.firstWeek!==a || proposal.lastWeek!==b ||
      claimed.join()!==slots.map(t=>t.date+' '+t.start+'-'+t.end).sort().join())
      return ask('AI 提取的周次或节次与原文不符，请补充完整安排。');
  }
  const current=s.lessons.filter(l=>l.course===d.course && l.kind==='course' && weeks.includes(mondayOfWeekIso(l.date)));
  if(!reply && !current.length && alreadyScheduled(s,d.course,d.location,slots))
    return {...base,status:'ignored',question:'课表已有相同安排。'};
  const originals:Lesson[]=[];
  for(const [i,w] of weeks.entries()) {
    const entries=current.filter(l=>mondayOfWeekIso(l.date)===w);
    if(entries.length!==1) return ask('第'+(a+i)+'周无法唯一确定原课，请核对课表。');
    originals.push(entries[0]);
  }
  const hours=(items:Slot[])=>items.reduce((n,l)=>n+l.end-l.start+1,0);
  const total=hours(originals);
  if(slots.length>=weeks.length || total!==hours(slots) ||
    [...raw.matchAll(/共(\d+)课时/g)].some(m=>+m[1]!==total) ||
    [...raw.matchAll(/每周(\d+)课时/g)].some(m=>originals.some(l=>l.end-l.start+1!==+m[1])) ||
    [...raw.matchAll(/安排(\d+)次/g)].some(m=>+m[1]!==slots.length))
    return ask('原课共'+total+'课时，新安排对不上，请核对日期和节次。');
  const conflict=s.lessons.find(l=>!originals.includes(l) && slots.some(slot=>overlaps(slot,l)));
  if(conflict) return ask(conflict.date+' 与「'+conflict.course+'」冲突，原课保留。请核对新安排。');
  state.originals=originals.map(lessonKey);
  return {...base,slots,replacedWeeks:weeks,auto:!!proposal && !state.review,
    question:'将第'+a+'–'+b+'周的'+weeks.length+'次原课合为'+slots.length+'次实验，共'+total+'课时。'};
}

// Only the student's own recurring period can disambiguate parallel class sections.
export function parallelLabs(text:string,s:Snapshot,course:string) {
  if(!course || !text.includes('实验') || /取消|延期|暂停|另行|改期|推迟|任选|合并|连续|暂定|分组|[?？]|提交|报告|补课|[班组]|如果|可能/.test(text)) return [];
  const out:{slot:Slot;location:string}[]=[];
  for(const line of text.split('\n').filter(v=>/\d+节|\d+月\d+日/.test(v))) {
    const day=line.match(/(?:本?周|星期)([一二三四五六日天])[（(](\d{1,2})月(\d{1,2})日[）)]/);
    const room=line.match(/实验地点[：:]\s*([^。；\n]{1,60})[。；]?\s*$/);
    if(!day || !room || line.match(/\d+月\d+日/g)?.length!==1) return [];
    const date=when(s.firstMonday,+day[2],+day[3]);
    if(!date || date!==addDaysIso(mondayOfWeekIso(date),weekdays.indexOf(day[1].replace('天','日')))) return [];
    const own=s.lessons.filter(l=>l.date===date && l.course===course && l.kind==='course');
    if(own.length!==1) return [];
    const {start,end}=own[0];
    if(![...line.matchAll(/(\d{1,2})[-–—至](\d{1,2})节/g)].some(m=>+m[1]===start && +m[2]===end) ||
       s.lessons.some(l=>l!==own[0] && overlaps(l,own[0]))) return [];
    out.push({slot:{date,start,end},location:room[1]});
  }
  return out.length>=2 && new Set(out.map(x=>x.slot.date)).size===out.length?out:[];
}
