import { addDaysIso, mondayOfWeekIso, parseBeijingDeadline } from '../domain/calendar';
import type { Snapshot } from './store';

type Row = [string, string];
type Event = {
  ids: number[]; kind: string; title: string; course: string; deadline: string;
  high?: boolean; location?: string; question?: string; requirements?: string;
  facts?: {risk?: string; condition?: string};
};
export type Analysis = {
  id: string; group: string; platform: string; localOnly?:boolean; rows: Row[]; nearby?: Row[]; events: Event[];
};
export type Entry = Snapshot['lessons'][number] | Snapshot['tasks'][number];
type Slot = { date:string; start:number; end:number };
export type Decision = {
  id:string; title:string; course:string; kind:Snapshot['tasks'][number]['kind'];
  deadline:string; location:string; slots:Slot[]; auto:boolean; question:string;
  edit?: {before:Entry; after?:Entry};
  replacedWeeks?:string[];
  evidence:string; source:string; status:'pending'|'accepted'|'ignored';
};

export function contextFor(snapshot:Snapshot, memory:string) {
  memory=[snapshot.studyNotes,memory].filter(Boolean).join('\n');
  const semesterCourses = [...new Set(snapshot.lessons.map(l=>l.course).filter(Boolean))];
  const aliases:Record<string,string> = {};
  for (const name of semesterCourses) {
    const prefix = name.match(/^[a-z]{2,}/i)?.[0];
    if (prefix && prefix!==name && semesterCourses.filter(n=>n.startsWith(prefix)).length===1) aliases[prefix]=name;
  }
  for (const line of memory.split('\n')) {
    const [alias, course] = line.split('=').map(v=>v.trim());
    if (alias && course && semesterCourses.includes(course) && !semesterCourses.includes(alias)) aliases[alias]=course;
  }
  const history = snapshot.tasks.filter(t=>!t.done).slice(0,40)
    .map(t=>[t.course,t.title.slice(0,60),t.kind,t.deadline]);
  return {semester:snapshot.semester,firstMonday:snapshot.firstMonday,semesterCourses,aliases,memory,history};
}

function datesFor(text:string, day:string, monday:string) {
  const weekday = text.match(/(?:星期|周|礼拜)([一二三四五六日天])/);
  if (weekday) {
    const d = '一二三四五六日天'.indexOf(weekday[1]) % 7;
    const weeks = text.match(/第(\d{1,2})周(?:[和、及与]第?(\d{1,2})周)?的?(?:星期|周|礼拜)/);
    if (weeks) return weeks.slice(1).filter(Boolean).map(Number).filter(w=>w>=1 && w<=30)
      .map(w=>addDaysIso(monday,(w-1)*7+d));
    const relative = text.match(/(本|这|下)(?:周|星期|礼拜)[一二三四五六日天]/);
    if (relative) return [addDaysIso(mondayOfWeekIso(day),d+(relative[1]==='下'?7:0))];
  }
  const md = text.match(/(?:^|[^\d])(?:(\d{4})[年./-])?(\d{1,2})[月./-](\d{1,2})(?:[日号]|(?![\d节周课]))/);
  if (md) {
    const year = md[1] || String(Number(day.slice(0,4))+(day.slice(5,7)==='12' && +md[2]===1?1:0));
    const date = year+'-'+md[2].padStart(2,'0')+'-'+md[3].padStart(2,'0');
    return parseBeijingDeadline(date) ? [date] : [];
  }
  const relative = text.match(/今天|今日|今晚|明天|明早|明晚|后天/);
  return relative ? [addDaysIso(day,relative[0].startsWith('今')?0:relative[0]==='后天'?2:1)] : [];
}

const earlyTime = /(?:(?:上午|早上)?早[八8]点?|(?:上午|早上)(?:[八8]点(?:整)?|0?8[:：]00)|08[:：]00)(?![点半分刻\d:：])/;

function periods(text:string) {
  const ranges = [...text.matchAll(/第?(\d{1,2})\s*[-—~至–]\s*(\d{1,2})\s*节/g)]
    .map(m=>[Number(m[1]),Number(m[2])]);
  if (ranges.length) return ranges.filter(([a,b])=>a>0 && a<=b && b<=12);
  if (earlyTime.test(text)) return [[1,2]];
  const block = text.match(/(上午|下午)第?([一二12])大?节/);
  if (block) {
    const start = (block[1]==='上午'?1:5)+(/[二2]/.test(block[2])?2:0);
    return [[start,start+1]];
  }
  return /今晚|明晚|晚上/.test(text) ? [[9,10]] : [];
}

function overlaps(a:Slot,b:Slot) {
  return a.date===b.date && a.start<=b.end && b.start<=a.end;
}

const safe = (s:unknown) => typeof s==='string'?s.trim().slice(0,200):'';

// Explicit short replies can be missing from a model result, or attached to a later report.
function separateActions(batch:Analysis, snapshot:Snapshot, memory:string) {
  if (batch.platform==='manual' && batch.rows.length===1) {
    const text=batch.rows[0][1].replace(/\s/g,'');
    const match=text.match(/^(?:今天|明天|后天|[下本这](?:周|星期|礼拜)[一二三四五六日天])(.+?)(?:上机课?|实验课?)[。！!]?$/);
    if (match) {
      const time=match[1].match(earlyTime);
      if (time?.index===0) {
        const name=match[1].slice(time[0].length);
        const {semesterCourses,aliases}=contextFor(snapshot,memory);
        const course=[name,name.replace(/^上/,'')].map(n=>semesterCourses.includes(n)?n:aliases[n]).find(Boolean);
        if (course && semesterCourses.includes(course))
          return [{ids:[0],kind:'lab',title:'实验课',course,deadline:'',high:true} as Event];
      }
    }
  }
  const events = batch.events.filter(e=>e && Array.isArray(e.ids) && e.ids.length &&
    e.ids.every(n=>Number.isInteger(n) && batch.rows[n])).map(e=>{
    if (e.kind!=='lab' || !/报告/.test(safe(e.title))) return {...e};
    const ids=e.ids.filter(i=>/报告/.test(batch.rows[i][1]) && /交|提交|上传|截止/.test(batch.rows[i][1]));
    return ids.length ? {...e,ids,kind:'homework'} : e;
  });
  const target=batch.platform==='manual'?batch.rows.map(r=>r[1]).join('\n'):batch.group;
  const courses=[...new Set(snapshot.lessons.map(l=>l.course).filter(c=>c && target.includes(c)))];
  for(let i=1;i<batch.rows.length;i++) {
    const q=batch.rows[i-1][1], answer=batch.rows[i][1];
    if(!/[?？]$/.test(q) || !/实验课|上机/.test(q) ||
      !/^(?:今天|今日|明天)?(?:下午|上午|晚上|今晚|明晚)(?:上|是)?(?:实验课|上机)[。！!]*$/.test(answer) ||
      !periods(q).length || batch.rows.slice(i+1).some(([,t])=>/取消|改期|不上|推迟/.test(t))) continue;
    const lab=events.find(e=>e.kind==='lab' && e.ids.includes(i));
    if (lab) lab.ids=[...new Set([...lab.ids,i-1])];
    else if (courses.length===1) events.push({ids:[i-1,i],kind:'lab',title:'实验课',course:courses[0],high:true,deadline:''});
  }
  batch.rows.forEach(([,text],i)=>{
    const short=text.trim().match(/^(?:[^：:\n]{1,25}[：:]\s*)?(今天|明天|后天)(上午|早上|下午|晚上)(?:上|是)?(?:实验课|上机课)[。！!]*$/);
    if (!short || batch.rows.slice(i+1).some(([,s])=>/取消|不上|改期|推迟/.test(s))) return;
    const existing=events.find(e=>e.ids.includes(i) && e.kind==='lab');
    if (existing && existing.ids.length>1) return;
    const title=(short[2]==='早上'?'上午':short[2])+'实验课';
    if (existing) existing.title=title;
    else events.push({ids:[i],kind:'lab',title,course:courses.length===1?courses[0]:'',deadline:'',high:false});
  });
  return events;
}

export function interpret(batch:Analysis, snapshot:Snapshot, memory=''):Decision[] {
  const decisions:Decision[]=[];
  const {aliases}=contextFor(snapshot,memory);
  for (const [i,e] of separateActions(batch,snapshot,memory).entries()) {
    if (!e || !Array.isArray(e.ids) || !e.ids.length || e.ids.some(n=>!Number.isInteger(n)||!batch.rows[n])) continue;
    const kind = e.kind==='lab' && e.ids.some(n=>/取消|停课|不上|改期/.test(batch.rows[n][1])) ? 'change' : e.kind;
    if (kind!=='homework' && kind!=='lab' && kind!=='exam' && kind!=='change') continue;
    const rows = [...new Set(e.ids)].sort((a,b)=>a-b).map(n=>batch.rows[n])
      .filter(([,s])=>!/^(\[文件\]|.*\.(pdf|docx?|xlsx?|pptx?|zip)$)/i.test(s.trim()));
    const last = rows.filter(([,s])=>!/[?？]\s*$/.test(s)).at(-1);
    if (!last || !safe(e.title) || /^(?:收到|谢谢|好的|OK|\+1)[!！。]*$/i.test(last[1].trim())) continue;
    const source = (batch.platform==='wx'?'微信 · ':batch.platform==='qq'?'QQ · ':'')+batch.group+(batch.localOnly?' · 仅本机识别':'');
    const nearby = (batch.nearby??[]).filter(([,s])=>/[?？]$/.test(s)).slice(0,1);
    const prior = rows.length===1 && /实验课|上机/.test(last[1]) ? nearby : [];
    const evidence = [...prior,...rows].map(([t,s])=>t+' '+s).join('\n');
    const text = [...prior,...rows].map(r=>r[1]).join('\n');
    const rawCourse = safe(e.course);
    const course = Object.hasOwn(aliases,rawCourse) ? aliases[rawCourse] : rawCourse;
    const parsed = parseBeijingDeadline(safe(e.deadline));
    const day = last[0].slice(0,10);
    const dates = datesFor(last[1],day,snapshot.firstMonday);
    if (!dates.length && rows.length>1) dates.push(...datesFor(text,day,snapshot.firstMonday));
    const ranges = periods(last[1]);
    if (!ranges.length) ranges.push(...periods(text));
    const scheduled = kind==='exam'||kind==='lab';
    const slots = scheduled ? dates.flatMap(date=>ranges.map(([start,end])=>({date,start,end}))) : [];
    const deadline = scheduled && !parsed && dates.length===1 ? dates[0] : parsed && dates.includes(parsed.date) ? parsed.date + (parsed.time && text.replace(/：/g,':').includes(parsed.time) ? ' '+parsed.time : '') : '';
    const block = kind==='lab' && text.includes('集中') && text.replace(/\s/g,'').match(/(\d{1,2})周[-—至~]第?(\d{1,2})周每周2课时/);
    let replacedWeeks:string[]|undefined;
    if (block && +block[1]>=1 && +block[2]<=30 && +block[2]>=+block[1]) {
      const weeks=Array.from({length:+block[2]-+block[1]+1},(_,n)=>addDaysIso(snapshot.firstMonday,(+block[1]-1+n)*7));
      if (slots.length>=2 && slots.every(s=>weeks.includes(mondayOfWeekIso(s.date))) &&
        slots.reduce((n,s)=>n+s.end-s.start+1,0)===weeks.length*2) replacedWeeks=weeks;
    }
    const conflict = slots.some(s=>snapshot.lessons.some(l=>overlaps(s,l) && (l.course!==course || l.kind!=='course')));
    const unclear = batch.localOnly || e.high!==true || /取消|改期|停课|不上|改到|延期|无需|不必/.test(text)
      || (kind==='lab' && !/实验课|上机|做实验|实验[。！!]*$/.test(text))
      || (kind==='exam' && !/考试|测验|期末|补考/.test(text)) || !!safe(e.question) || !!safe(e.facts?.condition)
      || e.facts?.risk==='optional' || (!scheduled && !course) || /(?:自愿|按需参加|有意向|有需要|可选)/.test(text) || kind==='change' || /[…]$/.test(last[1])
      || (!!e.deadline && (!parsed || !dates.includes(parsed.date))) || (scheduled && !slots.length)
      || (scheduled && !snapshot.lessons.some(l=>l.course===course)) || conflict
      || snapshot.tasks.some(t=>t.title===safe(e.title) && t.course===course && t.deadline!==deadline);
    decisions.push({id:batch.id+':'+i, kind,course,title:safe(e.title),deadline,slots,replacedWeeks,
      auto:!unclear,location:safe(e.location),source,evidence,status:'pending',
      question: scheduled && !slots.length && deadline ? '已确定日期，具体节次待核实。可先加入待办。' : conflict?'与现有课表冲突，请核对原文。':safe(e.question)||safe(e.requirements)});
  }
  return decisions;
}

export function recoverEarlyLab(d:Decision,snapshot:Snapshot,memory:string) {
  if (d.source!=='手动补充' || d.slots.length || d.status==='ignored') return;
  const source=d.evidence.match(/^(\d{4}-\d\d-\d\d)(?: \d\d:\d\d)? (.+)$/);
  if (!source || !earlyTime.test(source[2])) return;
  const tasks=snapshot.tasks.filter(t=>t.id!=='phone:ai:'+d.id);
  const [lab]=interpret({id:d.id,platform:'manual',group:d.source,rows:[[source[1],source[2]]],events:[]},{...snapshot,tasks},memory);
  if (lab?.kind==='lab' && lab.auto && lab.slots.length===1)
    return {...lab,id:d.id,location:d.location,status:'accepted' as const};
}

// Keep phone evidence when a later desktop snapshot introduces a conflict.
export function reconcile(snapshot:Snapshot, decisions:Decision[]) {
  return decisions.map(d=>{
    if (d.status!=='accepted' || !d.slots.length) return d;
    const conflict=d.slots.some(s=>snapshot.lessons.some(l=>overlaps(s,l) &&
      !(l.course===d.course && ((l.kind==='course' && s.start<=l.start && s.end>=l.end) ||
        (l.kind===d.kind && s.start===l.start && s.end===l.end &&
          (!l.location || !d.location || l.location===d.location))))));
    return conflict ? {...d,status:'pending' as const,auto:false,question:'电脑同步的课表与此安排冲突，请核对时间和地点。'} : d;
  });
}

export function applyLessons(snapshot:Snapshot, decisions:Decision[]) {
  let lessons = snapshot.lessons;
  for (const d of decisions) {
    if (d.status!=='accepted' || (d.kind!=='lab' && d.kind!=='exam')) continue;
    if (d.replacedWeeks?.length) {
      const originals=d.replacedWeeks.map(week=>lessons.filter(l=>l.course===d.course &&
        l.kind==='course' && mondayOfWeekIso(l.date)===week));
      if (originals.every(group=>group.length===1 && group[0].end-group[0].start===1)) {
        const replaced=new Set(originals.flat());
        lessons=lessons.filter(l=>!replaced.has(l));
      }
    }
    for (const slot of d.slots) {
      if (lessons.some(l=>overlaps(slot,l) && l.kind===d.kind && l.course===d.course)) continue;
      lessons = lessons.filter(l=> !(l.course===d.course && l.kind==='course' && slot.date===l.date &&
        slot.start<=l.start && slot.end>=l.end));
      lessons.push({...slot,course:d.course,kind:d.kind,title:d.title,location:d.location});
    }
  }
  return lessons;
}
