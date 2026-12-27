import { isValidIsoDate, addDaysIso, mondayOfWeekIso, parseBeijingDeadline } from '../domain/calendar';
import type { Snapshot } from './store';
import { checkReplacement, courseIn, groupFromDates, parallelLabs, replacementFits } from './lessonReplacement';
import policy from '../../../shared/lesson-replacement.json';

type Row = [string, string];
type Event = {
  firstWeek?:number; lastWeek?:number; slots?:string;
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
  replacement?: {text:string; day:string; weeks?:[number,number]; originals?:string[]; review:boolean};
  evidence:string; source:string; status:'pending'|'accepted'|'ignored';
};

export function contextFor(snapshot:Snapshot, memory:string) {
  const semesterCourses = [...new Set(snapshot.lessons.map(l=>l.course).filter(Boolean))];
  const aliases:Record<string,string> = Object.create(null);
  const teachers:Record<string,string[]> = Object.create(null);
  const bindings:Record<string,string> = Object.create(null);
  const notes:Record<string,string[]> = Object.create(null);
  const candidates = new Map<string,Set<string>>();
  const identity:string[]=[];
  function add(alias:string,course:string) {
    if (!alias || !semesterCourses.includes(course) || semesterCourses.includes(alias)) return;
    if (!candidates.has(alias)) candidates.set(alias,new Set());
    candidates.get(alias)!.add(course);
  }
  for (const name of semesterCourses) add(name.match(/^[a-z]{2,}/i)?.[0]||'',name);
  const names=[...semesterCourses].sort((a,b)=>b.length-a.length);
  for (const block of [snapshot.studyNotes||'',memory]) {
    const local=new Set<string>();
    for (const raw of block.split('\n')) {
      const line=raw.trim();
      if (!line || /https?:\/\/|密码|密钥|sk-|\d{7,}|@/i.test(line)) continue;
      const binding=line.match(/^群课：(qq|wx)\/([^=]+)=(.+)$/);
      if(binding) {
        const key=binding[1]+':'+binding[2];
        if(semesterCourses.includes(binding[3])) bindings[key]=key in bindings && bindings[key]!==binding[3]?'':binding[3];
        continue;
      }
      const teacher=line.match(/^教师：(.+?)=(.+)$/);
      if (teacher) {
        if (names.includes(teacher[1])) (teachers[teacher[1]]??=[]).push(teacher[2]);
        continue;
      }
      const name=names.find(n=>line.startsWith(n+'：') || line.startsWith(n+':') || line.startsWith(n+'实验报告：'));
      if (name) (notes[name]??=[]).push(line.slice(name.length).replace(/^[:：]/,'').slice(0,160));
      else if (line.includes('=')) {
        const [alias,course]=line.split('=').map(v=>v.trim());
        if (semesterCourses.includes(course) && !local.has(alias)) {
          local.add(alias);
          candidates.delete(alias);
        }
        add(alias,course);
      } else identity.push(line);
    }
  }
  for (const [alias,values] of candidates) if (values.size===1) aliases[alias]=[...values][0];
  const schedule=snapshot.lessons.map(l=>[l.date,l.start,l.end,l.course,l.kind,l.location]);
  const history = snapshot.tasks.filter(t=>!t.done)
    .map(t=>[t.course,t.title.slice(0,60),t.kind,t.deadline]);
  return {semester:snapshot.semester,firstMonday:snapshot.firstMonday,semesterCourses,aliases,memory:identity.join("\n").slice(0,400),history,schedule,notes,teachers,bindings};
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

// Match desktop confirmed_notices.exam only when the text fixes one course, date and period.
export function examEvidence([stamp,raw]:Row, snapshot:Snapshot, memory:string) {
  const text=raw.replace(/\s/g,'');
  if (!text.includes('期末考试') || /取消|改期|延期|暂定|如果|[?？…]|\[文件\]|补考|可能/.test(text)) return;
  const {semesterCourses,aliases,memory:student}=contextFor(snapshot,memory);
  const names=new Set([...semesterCourses,...Object.keys(aliases)].filter(n=>text.includes(n)).map(n=>aliases[n]||n));
  const day=text.match(/^【转发[^】]*?(\d{4}-\d\d-\d\d)/)?.[1]||stamp.slice(0,10);
  if (names.size!==1 || !parseBeijingDeadline(day)) return;
  const when=text.match(/(?:第?\d{1,2}周的?星期|[本这下]周)[一二三四五六日]|(?:\d{4}年)?\d{1,2}月\d{1,2}日/g)??[];
  const days=new Set(when.flatMap(t=>datesFor(t.replace(/^(\d+周)/,'第$1'),day,snapshot.firstMonday)));
  const [date]=days;
  const ranges=periods(text);
  if(days.size!==1 || date<day || date>=addDaysIso(snapshot.firstMonday,182) || ranges.length!==1 ||
    !/\d+[-–至]\d+节/.test(text)) return;
  const [start,end]=ranges[0];
  const profile=student.match(/^(.+?) (\d{4})级 (\d+)班$/m);
  const majors=[profile?.[1],...(student.match(/^专业简称：(.+)$/m)?.[1].split('、')??[])];
  const rooms=new Set<string>();
  for (const [,major,a,b,room] of text.matchAll(/(?:^|[，,。；;:：、])([^\d，,。；;:：、]*)(\d+)[-–—至](\d+)班在(\d+)/g)) {
    if(!profile || (major && !majors.includes(major))) continue;
    if([a,b].some(n=>n.length>2 && (n.length!==4 || !n.startsWith(profile[2].slice(-2))))) continue;
    if(+a.slice(-2)<=+profile[3] && +profile[3]<=+b.slice(-2)) rooms.add(room);
  }
  const room=rooms.size===1?[...rooms][0]:'';
  return {course:[...names][0],date,start,end,room,needsClass:text.includes('班') && !room};
}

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
  const {semesterCourses,aliases}=contextFor(snapshot,memory);
  const target=batch.platform==='manual'?batch.rows.map(r=>r[1]).join('\n'):batch.group;
  const courses=[...new Set([...semesterCourses,...Object.keys(aliases)].filter(c=>target.includes(c)).map(c=>aliases[c]||c))];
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
    const exam=examEvidence(batch.rows[i],snapshot,memory);
    if (exam) {
      const existing=events.find(e=>e.ids.includes(i) && e.kind==='exam');
      const checked={ids:[i],kind:'exam',title:'期末考试',course:exam.course,deadline:exam.date,
        high:!exam.needsClass,location:exam.room||(!exam.needsClass && existing?.location)||'',
        question:exam.needsClass?'请核对通知中的专业、班号和考场。':''};
      if (existing) Object.assign(existing,checked);
      else events.push(checked);
    }
    if (/体测|体质测试/.test(text) && /不及格|没及格|未及格/.test(text) && /下学期/.test(text) && /补考/.test(text)
        && !/取消|暂定|[?？]/.test(text) && !events.some(e=>e.ids.includes(i) && /补考/.test(e.title)))
      events.push({ids:[i],kind:'other',course:'体育',title:'下学期体测补考（未及格者）',deadline:'',
        high:false,question:'你是否需要参加下学期补考？具体时间待通知。'});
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
  const {aliases,notes,semesterCourses,bindings}=contextFor(snapshot,memory);
  const source = (batch.platform==='wx'?'微信 · ':batch.platform==='qq'?'QQ · ':'')+batch.group+(batch.localOnly?' · 仅本机识别':'');
  const group=bindings[batch.platform+':'+batch.group]||courseIn(batch.group,semesterCourses,aliases)||groupFromDates(batch,snapshot);
  const events=separateActions(batch,snapshot,memory);
  const handled=new Set<number>();
  const pasted=batch.platform==='manual' && batch.rows.length>1;
  const combined=pasted?batch.rows.map(r=>r[1]).join('\n'):'';
  const oneNotice=pasted && (new RegExp(policy.range).test(combined) || /实验地点/.test(combined));
  batch.rows.forEach(([stamp,line],i)=>{
    if(oneNotice && i) return;
    const text=oneNotice?combined:line;
    const day=stamp.slice(0,10);
    if(!isValidIsoDate(day)) return;
    const named=courseIn(text,semesterCourses,aliases);
    const course=named||group;
    const evidence=stamp+' '+text;
    const base={source,evidence,course:course==='?'?'':course,kind:'lab' as const,status:'pending' as const,deadline:''};
    const proposal=events.find(e=>e.kind==='replace_lessons' && (oneNotice || e.ids[0]===i));
    const compact=text.replace(/\s+/g,'');
    const explicit=new RegExp(policy.range).test(compact) && /集中|合并|压缩|一次性/.test(compact);
    if((proposal||explicit) && new RegExp(policy.topic).test(text) && new RegExp(policy.hint).test(text)) {
      const mismatch=proposal?.course && (aliases[proposal.course]||proposal.course)!==course;
      const review=!!(mismatch||batch.localOnly||proposal?.facts?.condition||proposal?.question);
      const d=checkReplacement({...base,id:batch.id+':merge:'+i,title:'集中实验',auto:false,slots:[],question:'',
        location:text.match(/地点[：:]?\s*([^，。；\n]{1,50})/)?.[1]??'',replacement:{day,text,review}},
        snapshot,proposal??{kind:'lab',ids:[i],title:'',deadline:'',course:base.course});
      if(d.status!=='ignored') decisions.push(d);
      handled.add(i);
      return;
    }
    const parallel=parallelLabs(text,snapshot,base.course);
    if(parallel.length) {
      handled.add(i);
      for(const {slot,location} of parallel) decisions.push({...base,id:batch.id+':section:'+i+':'+slot.date,
        title:'实验课',location,slots:[slot],deadline:slot.date,auto:!batch.localOnly,question:'按本人原课节次匹配。'});
    }
  });
  if(oneNotice && handled.size) batch.rows.forEach((_,i)=>handled.add(i));
  for (const [i,e] of events.entries()) {
    if((e.kind==='lab'||e.kind==='change') && e.ids.some(n=>handled.has(n))) continue;
    if (!e || !Array.isArray(e.ids) || !e.ids.length || e.ids.some(n=>!Number.isInteger(n)||!batch.rows[n])) continue;
    const kind = e.kind==='lab' && e.ids.some(n=>/取消|停课|不上|改期/.test(batch.rows[n][1])) ? 'change' : e.kind;
    if (kind!=='homework' && kind!=='lab' && kind!=='exam' && kind!=='change' && kind!=='other') continue;
    const rows = [...new Set(e.ids)].sort((a,b)=>a-b).map(n=>batch.rows[n])
      .filter(([,s])=>!/^(\[文件\]|.*\.(pdf|docx?|xlsx?|pptx?|zip)$)/i.test(s.trim()));
    const last = rows.filter(([,s])=>!/[?？]\s*$/.test(s)).at(-1);
    if (!last || !safe(e.title) || /^(?:收到|谢谢|好的|OK|\+1)[!！。]*$/i.test(last[1].trim())) continue;
    const prior:Row[]=[];
    if (rows.length===1 && kind==='lab' && !periods(last[1]).length && /实验课|上机/.test(last[1])) {
      const [when,q]=batch.nearby?.[0]??['',''];
      const date=last[0].slice(0,10);
      const gap=Date.parse(last[0].replace(' ','T')+'+08:00')-Date.parse(when.replace(' ','T')+'+08:00');
      const part=last[1].match(/上午|下午|晚上/)?.[0];
      const course=aliases[e.course]||e.course;
      const other=[...snapshot.lessons.map(l=>l.course),...Object.keys(aliases)]
        .some(n=>n && q.includes(n) && (aliases[n]||n)!==course);
      if (!other && gap>=0 && gap<=600000 && when.startsWith(date) && part && q.includes(part)
        && /实验课|上机/.test(q) && /[?？]$/.test(q) && periods(q).length===1
        && datesFor(q,date,snapshot.firstMonday)[0]===datesFor(last[1],date,snapshot.firstMonday)[0]
        && datesFor(q,date,snapshot.firstMonday).length===1) {
        prior.push([when,q]);
        const [start,end]=periods(q)[0];
        e.high=!!course && batch.group.includes(course) && !e.question &&
          snapshot.lessons.filter(l=>l.course===course && l.kind==='course' && l.date===date &&
            l.start===start && l.end===end).length===1;
      }
    }
    const evidence = [...prior,...rows].map(([t,s])=>t+' '+s).join('\n');
    const text = [...prior,...rows].map(r=>r[1]).join('\n');
    const rawCourse = safe(e.course);
    const course = aliases[rawCourse] || rawCourse || (kind==='lab' && group!=='?'?group:'');
    const parsed = parseBeijingDeadline(safe(e.deadline));
    const day = last[1].match(/^【转发[^】]*?(\d{4}-\d\d-\d\d)/)?.[1]||last[0].slice(0,10);
    if (!parseBeijingDeadline(day)) continue;
    const dates = datesFor(last[1],day,snapshot.firstMonday);
    if (!dates.length && rows.length>1) dates.push(...datesFor(text,day,snapshot.firstMonday));
    const ranges = periods(last[1]);
    if (!ranges.length) ranges.push(...periods(text));
    const scheduled = kind==='exam'||kind==='lab';
    const slots = scheduled ? dates.flatMap(date=>ranges.map(([start,end])=>({date,start,end}))) : [];
    const deadline = scheduled && !parsed && dates.length===1 ? dates[0] : parsed && dates.includes(parsed.date) ? parsed.date + (parsed.time && text.replace(/：/g,':').includes(parsed.time) ? ' '+parsed.time : '') : '';
    const conflict = slots.some(s=>snapshot.lessons.some(l=>overlaps(s,l) && (l.course!==course || l.kind!=='course')));
    const delegated = kind==='homework' && /实验报告/.test(text) &&
      notes[course]?.some(note=>/^实验报告：(?:组员负责|无需单独提交)/.test(note));
    const unclear = delegated || batch.localOnly || e.high!==true || /取消|改期|停课|不上|改到|延期|无需|不必/.test(text)
      || (kind==='lab' && !/实验课|上机|做实验|实验[。！!]*$/.test(text))
      || (kind==='exam' && !/考试|测验|期末|补考/.test(text)) || !!safe(e.question) || !!safe(e.facts?.condition)
      || e.facts?.risk==='optional' || (!scheduled && !course) || /(?:自愿|按需参加|有意向|有需要|可选)/.test(text) || kind==='change' || /[…]$/.test(last[1])
      || (!!e.deadline && (!parsed || !dates.includes(parsed.date))) || (scheduled && !slots.length)
      || (scheduled && !snapshot.lessons.some(l=>l.course===course)) || conflict
      || snapshot.tasks.some(t=>t.title===safe(e.title) && t.course===course && t.deadline!==deadline);
    const missing=scheduled && !course ? '这是哪门课？' : scheduled && !slots.length ?
      (!deadline?'这次安排在哪一天？':'已确定日期，具体是第几节？可先加入待办。') : '';
    decisions.push({id:batch.id+':'+i, kind,course,title:safe(e.title),deadline,slots,
      auto:!unclear,location:safe(e.location),source,evidence,status:'pending',
      question: delegated?'之前记录为无需你单独提交，这次有变化吗？':missing || (conflict?'与现有课表冲突，请核对原文。':safe(e.question)||safe(e.requirements))});
  }
  return decisions;
}

export function clarify(d:Decision,answer:string,snapshot:Snapshot,memory:string,today:string):Decision {
  const {aliases,semesterCourses}=contextFor(snapshot,memory);
  const text=answer.trim();
  const names=[...new Set([...semesterCourses,...Object.keys(aliases)]
    .filter(n=>text.includes(n)).map(n=>aliases[n]||n))];
  if(d.replacement) {
    if(!text || names.length>1 || /不清楚|不记得|不知道|不确定|没有|不改|保持|取消|[?？]/.test(text) ||
        (names.length===0 && !/\d+周|\d+节/.test(text))) throw Error('请补充课程、原课周次或实验日期和节次。');
    return checkReplacement({...d,course:names[0]||d.course},snapshot,undefined,text);
  }
  const days=datesFor(text,today,snapshot.firstMonday);
  const ranges=periods(text);
  if (!text || names.length>1 || days.length>1 || ranges.length>1 || /取消|改期|不去|[?？]/.test(text)
      || (!names.length && !days.length && !ranges.length)) throw Error('请补充一门课程、日期或一段节次，例如第 3–4 节。');
  const course=names[0]||d.course;
  const date=days[0]||d.deadline.slice(0,10);
  const [start,end]=ranges[0]??[d.slots[0]?.start,d.slots[0]?.end];
  if (start && !date) throw Error('请先补充日期，或将日期和节次一起输入。');
  const slots=date && start ? [{date,start,end}] : [];
  return {...d,course,deadline:date,slots,auto:false,status:'pending',evidence:d.evidence+'\n本人补充 '+text,
    question:!course?'这是哪门课？':!date?'这次安排在哪一天？':!slots.length?'具体是第几节？':'请核对补充后的安排。'};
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
    if(!replacementFits(snapshot,d)) return {...d,status:'pending' as const,auto:false,question:'原课已变动，请重新核对调课范围。'};
    const conflict=d.slots.some(s=>snapshot.lessons.some(l=>overlaps(s,l) &&
      !(l.course===d.course && ((l.kind==='course' && s.start<=l.start && s.end>=l.end) ||
        (l.kind===d.kind && s.start===l.start && s.end===l.end &&
          (!l.location || !d.location || l.location===d.location))))));
    return conflict ? {...d,status:'pending' as const,auto:false,question:'电脑同步的课表与此安排冲突，请核对时间和地点。'} : d;
  });
}

export function applyLessons(snapshot:Snapshot, decisions:Decision[]) {
  let lessons = [...snapshot.lessons];
  for (const d of decisions) {
    if (d.status!=='accepted' || (d.kind!=='lab' && d.kind!=='exam')) continue;
    if(!replacementFits({...snapshot,lessons},d)) continue;
    if (d.replacedWeeks?.length) {
      const originals=d.replacedWeeks.map(week=>lessons.filter(l=>l.course===d.course &&
        l.kind==='course' && mondayOfWeekIso(l.date)===week));
      if (originals.every(group=>group.length===1 && (d.replacement || group[0].end-group[0].start===1))) {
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
