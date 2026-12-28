import { expect, it } from 'vitest';
import { reconcile, applyLessons, interpret, clarify, contextFor, recoverEarlyLab, type Analysis } from '../src/mobile/phoneAi';
import type { Snapshot } from '../src/mobile/store';

const snapshot: Snapshot = {
  semester:'2026秋', firstMonday:'2026-09-07', format:'csu-companion', version:1, exportedAt:'2026-12-25T00:00:00Z',
  lessons:['分布式与云计算','可视化技术','计算机视觉'].map(course=>({course,date:'2026-12-22', start:1,end:2,kind:'course',title:'',location:''})),
  tasks:[],
};
it('同步遇到跨课程冲突时保留手机证据并要求核对',()=>{
  const [d]=interpret({...batch,rows:[['2026-12-21 10:00','明天早八计算机视觉实验课']],events:[{...event,ids:[0],course:'计算机视觉'}]},snapshot);
  const changed=reconcile(snapshot,[{...d,status:'accepted'}]);
  expect(changed[0].status).toBe('pending');
  expect(changed[0].evidence).toBe(d.evidence);
});
it('集中实验仅抵消能逐周对齐的原课时，保留其他课程和源课表',()=>{
  const original=['2026-12-18','2026-12-25','2027-01-01','2027-01-08'].map(date=>({...snapshot.lessons[2],date}));
  const s={...snapshot,lessons:[...original,snapshot.lessons[1]]};
  const [d]=interpret({...batch,rows:[['2026-12-14 10:00','计算机视觉实验课共8课时（15周-18周每周2课时），集中安排2次上，分别是第15周和第17周的星期四下午5-8节']],events:[{...event,ids:[0],course:'计算机视觉'}]},s);
  const accepted={...d,status:'accepted' as const};
  expect(applyLessons(s,[accepted]).map(l=>l.course)).toEqual(['可视化技术','计算机视觉','计算机视觉']);
  expect(s.lessons).toHaveLength(5);
  // A new snapshot with one original missing must not receive a partial replacement.
  expect(applyLessons({...s,lessons:s.lessons.slice(1)},[accepted])).toEqual(s.lessons.slice(1));
});
it('识别明确年月日和点分日期，不能把时钟当日期',()=>{
  for(const date of ['2026-12-31','12.31','12月31日']){
    const [d]=interpret({...batch,rows:[['2026-12-22 08:00',date+'交报告']],events:[{...event,kind:'homework',ids:[0],deadline:'2026-12-31'}]},snapshot);
    expect(d.deadline).toBe('2026-12-31');
  }
});
it('测试群明早实验不因缺课程或模型空结果消失，不猜节次',()=>{
  const b:Analysis={id:'m',platform:'qq',group:'测试群',rows:[['2026-12-22 22:20','明天早上上实验课']],events:[]};
  const [d]=interpret(b,snapshot);
  expect(d).toMatchObject({deadline:'2026-12-23',slots:[],auto:false,kind:'lab'});
  expect(d.title).toContain('上午');
  for(const s of ['明天早上不上实验课','明天早上上实验课吗？','[文件]明天早上上实验课.pdf'])
    expect(interpret({...b,rows:[[b.rows[0][0],s]]},snapshot)).toEqual([]);
});
const ml={...snapshot,studyNotes:'机器学习=科学计算与数学建模',lessons:[...snapshot.lessons,{...snapshot.lessons[0],course:'科学计算与数学建模'}]};
it('专业和课程简称只从本人记忆获取，正式课名优先',()=>{
  expect(contextFor({...ml,studyNotes:''},'').aliases).toEqual({});
  expect(contextFor({...ml,lessons:[...ml.lessons,{...ml.lessons[0],course:'机器学习'}]},'').aliases).not.toHaveProperty('机器学习');
  expect(contextFor(snapshot,'影像=不存在的课').aliases).toEqual({});
  const notice:Analysis={...early,platform:'qq',events:[{ids:[0],kind:'lab',course:'机器学习',title:'实验课',deadline:''}]};
  expect(interpret(notice,ml)[0].course).toBe('科学计算与数学建模');
});
const early:Analysis={id:'early',platform:'manual',group:'手动补充',rows:[['2026-12-25','下周一上午早八机器学习实验']],events:[]};
it('明确补录早八实验直接入课表，模型误判作业或漏提也能恢复',()=>{
  for(const time of ['上午早八','早8','上午八点','上午8:00','08:00']){
    const b:Analysis={...early,rows:[['2026-12-25','下周一'+time+'机器学习实验']]};
    for(const events of [[],[{...event,ids:[0],kind:'homework',title:'机器学习实验',course:'机器学习'}]]){
      const ds=interpret({...b,events},ml);
      expect(ds).toHaveLength(1);
      expect(ds[0]).toMatchObject({kind:'lab',auto:true,course:'科学计算与数学建模',slots:[{date:'2026-12-28',start:1,end:2}]});
      expect(applyLessons(ml,[{...ds[0],status:'accepted'}]).at(-1)?.kind).toBe('lab');
    }
  }
});
it('早八实验不覆盖其他课，报告、否定和问句不生成课表',()=>{
  const collision={...ml,lessons:[...ml.lessons,{...ml.lessons[0],date:'2026-12-28'}]};
  expect(interpret(early,collision)[0].auto).toBe(false);
  for(const text of ['下周一上午早八机器学习实验报告','下周一早八不去机器学习实验','下周一早八机器学习实验？','下周一早八点半机器学习实验']){
    expect(interpret({...early,rows:[['2026-12-25',text]]},ml)).toEqual([]);
  }
  expect(interpret(early,{...ml,lessons:[...ml.lessons,{...ml.lessons[0],course:'机器学习'}]})[0].course).toBe('机器学习');
});
it('旧待办按原消息日期转课表，忽略后不恢复，也不用今天重新推算',()=>{
  const [parsed]=interpret(early,ml);
  const old={...parsed,id:'existing',slots:[],status:'accepted' as const,deadline:''};
  const current={...ml,tasks:[{id:'phone:ai:existing',kind:old.kind,title:old.title,course:old.course,deadline:'',done:false}]};
  expect(recoverEarlyLab(old,current,'')).toMatchObject({id:'existing',slots:[{date:'2026-12-28',start:1,end:2}]});
  expect(recoverEarlyLab({...old,status:'ignored'},current,'')).toBeUndefined();
  expect(interpret(early,ml,'机器学习=计算机视觉')[0].course).toBe('计算机视觉');
});
const event = {ids:[0,1],kind:'lab',course:'分布式与云计算',title:'上机',deadline:'',high:true};
const batch: Analysis = {id:'1',group:'分布式与云计算2026',platform:'wx',rows:[
  ['2026-12-22 09:00','今天下午第一节是实验课还是正常上课？'],['2026-12-22 09:01','今天下午实验课']],events:[event]};
it('跨批问答仅从答复生成一次实验，窗口不能占用当前批次的证据编号',()=>{
  const s={...snapshot,lessons:[{...snapshot.lessons[0],date:'2026-12-21',start:5,end:6}]};
  const q:Analysis={...batch,rows:[['2026-12-21 09:25','老师，今天下午第一节是实验课还是正常上课？']],events:[]};
  const a:Analysis={...batch,id:'2',nearby:q.rows,rows:[['2026-12-21 09:27','今天下午实验课']],
    events:[{...event,ids:[0],deadline:'2026-12-21'}]};
  const decisions=[...interpret(q,s),...interpret(a,s)];
  expect(decisions).toHaveLength(1);
  expect(decisions[0].slots).toEqual([{date:'2026-12-21',start:5,end:6}]);
  expect(interpret({...q,nearby:a.rows,events:[{...event,ids:[1]}]},s)).toEqual([]);
});
it('同群回答继承提问节次，按发送日定时，不能凭提问或文件创建实验',()=>{
  const manual:Analysis={...batch,platform:'manual',group:'手动补充',events:[],
    rows:[['2026-12-22','分布式与云计算今天下午第一节是实验课还是正常上课？'],batch.rows[1]]};
  expect(interpret(manual,snapshot)[0].course).toBe('分布式与云计算');
  expect(interpret(batch,snapshot)[0].slots).toEqual([{date:'2026-12-22',start:5,end:6}]);
  for(const text of ['[文件]实验指导书.docx','[文件]考试签到表.xlsx','今天下午第一节是实验课吗？']){
    expect(interpret({...batch,rows:[['2026-12-22 09:00',text]],events:[{...event,ids:[0]}]},snapshot)).toEqual([]);
  }
});
it('集中实验展开两周，跨课程冲突不能自动加入',()=>{
  const b: Analysis = {...batch,rows:[['2026-12-14 10:00','计算机视觉实验课集中在第15周和第17周的星期四下午5-8节']],events:[{...event,ids:[0],course:'计算机视觉'}]};
  expect(interpret(b,snapshot)[0].slots.map(s=>s.date)).toEqual(['2026-12-17','2026-12-31']);
  expect(interpret(batch,{...snapshot,lessons:[{...snapshot.lessons[1],start:5,end:6}]})[0].auto).toBe(false);
});
it('拒绝无效证据、虚构日期，按原文保留截止精度，保护既有任务',()=>{
  const b: Analysis={...batch, rows:[['2026-12-22 09:00','明天交实验报告']],events:[{...event,ids:[0],kind:'homework',deadline:'2026-12-23 23:59'}]};
  expect(interpret(b,snapshot)[0].deadline).toBe('2026-12-23');
  expect(interpret({...b,events:[event]},snapshot)).toEqual([]);
  expect(interpret({...b,events:[{...b.events[0],deadline:'2026-02-30'}]},snapshot)[0].auto).toBe(false);
  expect(interpret({...b,events:[{...b.events[0],kind:'change'}]},snapshot)[0].auto).toBe(false);
  expect(interpret({...b,events:[{...b.events[0],question:'你是组长吗？'}]},snapshot)[0].auto).toBe(false);
});
it('模型把上课和提交报告混成一件时，分开证据与日期',()=>{
  const mixed: Analysis={...batch,rows:[...batch.rows,['2026-12-22 09:02','明天交个人实验报告']],
    events:[{...event,ids:[1,2],title:'个人实验报告提交',deadline:'2026-12-23'}]};
  const items=interpret(mixed,snapshot);
  expect(items.map(d=>d.kind).sort()).toEqual(['homework','lab']);
  expect(items.find(d=>d.kind==='homework')?.deadline).toBe('2026-12-23');
  const lab=items.find(d=>d.kind==='lab')!;
  expect(lab.slots).toEqual([{date:'2026-12-22',start:5,end:6}]);
  const table={...snapshot,lessons:[{...snapshot.lessons[0],start:5,end:6}]};
  expect(applyLessons(table,[{...lab,status:'accepted'}]).map(l=>l.kind)).toEqual(['lab']);
  expect(table.lessons[0].kind).toBe('course');
  expect(interpret({...batch,events:[]},snapshot)[0].slots).toEqual(lab.slots);
});
it('已取消、可选或被截断的通知不会自动排课',()=>{
  for(const text of ['今天下午第一节实验课取消','有需要的同学今天下午第一节上实验课','今天下午第一节实验课…']){
    expect(interpret({...batch,rows:[['2026-12-22 09:01',text]],events:[{...event,ids:[0]}]},snapshot).some(d=>d.auto)).toBe(false);
  }
});
it('复用学期课表与 VIS 别名，不导出原始课表、群列表或密钥',()=>{
  const c = contextFor({...snapshot,studyNotes:'VIS=可视化技术'},'软件工程 2405班');
  expect(c.aliases.VIS).toBe('可视化技术');
  expect(c.semesterCourses).toContain('计算机视觉');
  expect(c).not.toHaveProperty('lessons');
  expect(c).not.toHaveProperty('groups');
});

it('本学期身份和分工分开保存，按课检索，别名冲突时不猜',()=>{
  const c=contextFor({...snapshot,studyNotes:'生物技术 2025级 2班\n专业简称：生技\n图像=计算机视觉\n计算机视觉实验报告：组员负责\n教师：计算机视觉=王老师'},'图像=计算机视觉\n图像=可视化技术');
  expect(c.aliases).not.toHaveProperty('图像');
  expect(c.memory).toContain('生技');
  expect(c.memory).not.toContain('组员负责');
  expect(c.notes['计算机视觉']).toEqual(['实验报告：组员负责']);
  expect(c.teachers['计算机视觉']).toEqual(['王老师']);
  expect(c.schedule).toHaveLength(3);
});
it('仅同日紧邻且相符的问答补足节次，不能借用另一门课或不同时段',()=>{
  const b:Analysis={id:'q',group:'计算机视觉',platform:'qq',events:[],rows:[['2026-12-21 10:10','今天下午实验课']]};
  const s={...snapshot,lessons:[...snapshot.lessons,{...snapshot.lessons[2],date:'2026-12-21',start:5,end:6}]};
  const reply=(q:string,t='10:08')=>interpret({...b,nearby:[['2026-12-21 '+t,q]]},s)[0];
  expect(interpret({...b,nearby:[['2026-12-21 10:08','今天下午第一节实验课吗？']]},snapshot)[0].auto).toBe(false);
  expect(reply('今天下午第一节实验课吗？')).toMatchObject({auto:true,slots:[{date:'2026-12-21',start:5,end:6}]});
  for(const q of ['今天上午第一节实验课吗？','今天下午第一节可视化技术实验课吗？','今天下午第一节开会吗？','明天下午第一节实验课吗？'])
    expect(reply(q).slots).toEqual([]);
  expect(reply('今天下午第一节实验课吗？','09:00').slots).toEqual([]);
});
it('补充课程和节次可逐步进行，保留原始证据且不擅自确认',()=>{
  const [d]=interpret({id:'q',group:'班群',platform:'qq',events:[],rows:[['2026-12-21 10:10','明天早上上实验课']]},ml);
  const named=clarify(d,'机器学习',ml,'','2026-12-22');
  expect(named.question).toContain('节');
  expect(()=>clarify(named,'第11-17节',ml,'','2026-12-22')).toThrow();
  const filled=clarify(named,'第3-4节',ml,'','2026-12-22');
  expect(filled).toMatchObject({course:'科学计算与数学建模',auto:false,status:'pending',slots:[{date:'2026-12-22',start:3,end:4}]});
  expect(filled.evidence).toContain('明天早上上实验课');
});

it('按学期专业、年级和班号核实分班考场，考试漏提也能找回，未知分班不猜',()=>{
  const s={...snapshot,studyNotes:'生物工程 2025级 5班\n专业简称：生工'};
  const text='计算机视觉期末考试本周五3-4节，生工2501-2503班在301，生工2504-2506班在302';
  const b:Analysis={...batch,rows:[['2026-12-14 09:00',text]],events:[]};
  expect(interpret(b,s)[0]).toMatchObject({auto:true,location:'302',slots:[{date:'2026-12-18',start:3,end:4}]});
  expect(interpret(b,{...s,studyNotes:'化学 2025级 5班'})[0]).toMatchObject({auto:false,location:''});
  expect(interpret(b,{...s,studyNotes:'生工 2024级 5班'})[0].auto).toBe(false);
  expect(interpret({...b,rows:[[b.rows[0][0],text+'，暂定']]},s)).toEqual([]);
});
it('只有课程记忆能证实分工，已由组员负责的报告不能自动加入',()=>{
  const b:Analysis={...batch,rows:[['2026-12-21 08:20','明天提交实验报告']],events:[
    {...event,ids:[0],kind:'homework',title:'提交实验报告',deadline:'2026-12-22',high:true}]};
  expect(interpret(b,{...snapshot,studyNotes:'分布式与云计算实验报告：组员负责'})[0].auto).toBe(false);
});
it('补考与复测分开处理，不编造日期',()=>{
  const b:Analysis={...batch,rows:[['2026-12-21 08:20','体测已经测完但没及格的同学，补考在下学期，只测长跑']],events:[]};
  expect(interpret(b,snapshot)[0]).toMatchObject({kind:'other',course:'体育',auto:false,deadline:''});
});

const weeks = ['2026-12-18','2026-12-25','2027-01-01','2027-01-08'];
const original:Snapshot={...snapshot,lessons:weeks.map(date=>({...snapshot.lessons[2],date,start:3,end:4}))};
const combined='第15到18周的实验我们放到两天下午做完，12月17日5-8节、12月31日5-8节，地点：信息楼403。';
function propose(text=combined,s=original,slots='2026-12-17 5-8,2026-12-31 5-8') {
  return interpret({...batch,group:'计算机视觉课程群',rows:[['2026-12-14 09:00',text]],
    events:[{ids:[0],kind:'replace_lessons',title:'',deadline:'',course:'计算机视觉',firstWeek:15,lastWeek:18,slots},
      {...event,course:'计算机视觉',ids:[0]}]},s);
}
it('多周调课按日期或教学周校验，合并模型重复事件，保留原通知',()=>{
  for(const text of [combined,'第15到18周的实验压缩成两次上完，分别定在第15周和第17周的周四下午5-8节。']) {
    const ds=propose(text);
    expect(ds).toHaveLength(1);
    const d=ds[0];
    expect(d.auto).toBe(true);
    expect(d.evidence).toContain(text);
    expect(d.replacedWeeks).toHaveLength(4);
    const accepted={...d,status:'accepted' as const};
    const lessons=applyLessons(original,[accepted]);
    expect(lessons.map(l=>l.date)).toEqual(['2026-12-17','2026-12-31']);
    expect(applyLessons({...original,lessons},[accepted])).toEqual(lessons);
    expect(original.lessons).toHaveLength(4);
  }
});
it('扫码课表已有完整集中安排时不再追问，地点变化或缺一次仍需核对',()=>{
  const lessons=applyLessons(original,[{...propose()[0],status:'accepted'}]);
  const synced={...original,lessons};
  expect(propose(combined,synced)).toEqual([]);
  expect(propose(combined.replace('403','404'),synced)[0].auto).toBe(false);
  expect(propose(combined,{...synced,lessons:lessons.slice(1)})[0].auto).toBe(false);
});
it('证据不足时连续补充周次与时间，确认前不改动课表',()=>{
  const [d]=propose('后四周的实验我们就放到两天下午一次性做完。');
  expect(d.auto).toBe(false);
  expect(d.question).toContain('周');
  const next=clarify(d,'第15至18周',original,'','2026-12-14');
  expect(next.question).toContain('哪几天');
  const final=clarify(next,'12月17日5-8节，12月31日5-8节',original,'','2026-12-14');
  expect(final.slots).toHaveLength(2);
  expect(applyLessons(original,[final])).toEqual(original.lessons);
  expect(applyLessons(original,[{...final,status:'accepted'}])).toHaveLength(2);
});
it('拒绝模型猜日期、课时不符、加课、跨课冲突、重新扫码时原课发生变化',()=>{
  const busy={...original,lessons:[...original.lessons,{...snapshot.lessons[1],date:'2026-12-17',start:6,end:7}]};
  for(const decisions of [propose(combined,busy),propose(combined+'另加的，原课照常。'),
    propose(combined,original,'2026-12-16 5-8,2026-12-31 5-8'),propose(combined.replace('5-8','5-7'),original,'2026-12-17 5-7,2026-12-31 5-8')]) {
    expect(decisions[0].auto).toBe(false);
    expect(decisions[0].slots).toHaveLength(0);
  }
  const changed={...original,lessons:original.lessons.map((l,i)=>i?l:{...l,location:'新教室'})};
  const accepted={...propose()[0],status:'accepted' as const};
  expect(reconcile(changed,[accepted])[0].status).toBe('pending');
  expect(applyLessons(changed,[accepted])).toEqual(changed.lessons);
});
it('同日两组实验只排个人课表对应的时段',()=>{
  const s={...snapshot,lessons:['2026-12-21','2026-12-28'].map(date=>({...snapshot.lessons[2],date,start:9,end:10}))};
  const text='《计算机视觉》实验安排\n周一（12月21日）5-6节、9-10节为实验课，实验地点：信息楼405。\n周一（12月28日）5-6节、9-10节为实验课，实验地点：信息楼407。';
  const ds=interpret({...batch,group:'班群',rows:[['2026-12-18 10:00',text]],events:[]},s);
  expect(ds.map(d=>[d.auto,d.slots[0].date,d.slots[0].start,d.location])).toEqual([
    [true,'2026-12-21',9,'信息楼405'],[true,'2026-12-28',9,'信息楼407']]);
});

it('分平台的课程群映射只在本机使用，缩写群不向其他群泄漏',()=>{
  const s={...original,studyNotes:'群课：qq/GFX课程群=计算机视觉'};
  const row:Analysis={...batch,group:'GFX课程群',platform:'qq',rows:[['2026-12-15','明天早八实验课']],events:[{...event,course:'',ids:[0]}]};
  expect(interpret(row,s)[0].course).toBe('计算机视觉');
  expect(interpret({...row,platform:'wx'},s)[0].course).toBe('');
  expect(contextFor(s,'').memory).not.toContain('GFX');
});
it('手动粘贴的多行实验通知可整体核对',()=>{
  const rows:Analysis['rows']=['计算机视觉第15到18周的实验分两次集中上完','12月17日5-8节','12月31日5-8节'].map(text=>['2026-12-14',text]);
  const [d]=interpret({...batch,group:'手动补充',platform:'manual',rows,events:[]},original);
  expect(d.slots).toHaveLength(2);
  expect(d.evidence).toContain('12月31日');
});
it('两条不同日期与同门课唯一吻合才推断缩写群',()=>{
  const s={...snapshot,lessons:['2026-12-22','2026-12-29'].map(date=>({...snapshot.lessons[1],date}))};
  const rows:Analysis['rows']=[['2026-12-15','12月22日 1-2节 上机地点是 信息楼404\n12月29日 1-2节 上机地点是 信息楼404']];
  const b:Analysis={...batch,group:'VIS课程群',rows,events:[{...event,ids:[0],course:''}]};
  expect(interpret(b,s)[0].course).toBe('可视化技术');
  expect(interpret({...b,group:'班群'},s)[0].course).toBe('');
});
