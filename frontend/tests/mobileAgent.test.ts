import { expect, it } from 'vitest';
import { converse, execute, project, type Targets } from '../src/mobile/mobileAgent';
import type { Snapshot } from '../src/mobile/store';

const lab={kind:'lab',course:'数学',date:'2026-12-28',title:'实验',start:1,end:2} as const;
const snapshot:Snapshot={semester:'秋',firstMonday:'2026-09-07',exportedAt:'',version:1,format:'csu-companion',
  lessons:[{...lab,kind:'course',location:'302'}],tasks:[]};
const run=(name:string,args:Record<string,unknown>)=>execute({name,args,id:'1'},snapshot,'下周一早八数学实验');

it('只允许修改查过的单次课，冲突、旧快照和无效节次不写入',()=>{
  const seen:Targets={};
  const change=(args:object)=>execute({id:'x',name:'update_event',args:{id:'R1',...args}},snapshot,'改期',seen);
  expect(()=>change({shiftDays:1})).toThrow();
  execute({id:'q',name:'get_schedule',args:{date:lab.date}},snapshot,'查询',seen);
  const d=change({shiftDays:1,location:'503'});
  if(typeof d==='string') throw Error(d);
  expect(project(snapshot,[d]).lessons).toEqual(snapshot.lessons);
  const edits=[{...d,status:'accepted' as const}];
  const moved=project(snapshot,edits);
  expect(moved.lessons[0]).toMatchObject({date:'2026-12-29',start:1,end:2,location:'503'});
  expect(project({...snapshot,lessons:[...snapshot.lessons,{...moved.lessons[0],course:'英语'}]},edits).stale).toEqual(['x']);
  expect(project({...snapshot,lessons:[]},edits).stale).toEqual(['x']);
  expect(project(snapshot,[]).lessons).toEqual(snapshot.lessons);
  for(const bad of [{shiftDays:61},{date:'2026-12-29',shiftDays:1},{start:10},{time:'08:01'},{start:2,time:'08:00'}])
    expect(()=>change(bad)).toThrow();
});
it('待办改期保留时刻，取消可撤销，重复目标禁止修改',()=>{
  const task={id:'t1',kind:'homework' as const,title:'报告',course:'数学',deadline:'2026-12-28 17:00',done:false};
  const s={...snapshot,tasks:[task]};
  const seen:Targets={};
  execute({id:'q',name:'get_tasks',args:{}},s,'查询',seen);
  const command=(name:string,args:object)=>execute({id:'d',name,args:{id:'R1',...args}},s,'操作',seen);
  const moved=command('update_event',{shiftDays:2});
  const cancel=command('cancel_event',{});
  if(typeof moved==='string'||typeof cancel==='string') throw Error();
  expect(project(s,[{...moved,status:'accepted'}]).tasks[0].deadline).toBe('2026-12-30 17:00');
  expect(project(s,[{...cancel,status:'accepted'}]).tasks).toHaveLength(0);
  expect(project(s,[{...cancel,status:'ignored'}]).tasks).toEqual([task]);
  expect(()=>command('cancel_event',{id:'R9'})).toThrow();
  expect(()=>command('update_event',{start:1})).toThrow();
  expect(()=>execute({id:'d',name:'cancel_event',args:{id:'R1'}},{...s,tasks:[]},'取消',seen)).toThrow();
});
it('同名课连续追问只改第二节，过期后原编号不可用',async()=>{
  const s={...snapshot,lessons:[...snapshot.lessons,{...snapshot.lessons[0],start:5,end:6}]};
  const calls=[
    {name:'get_schedule',args:{date:lab.date}},
    {name:'ask_user',args:{question:'上午还是下午？'}},
    {name:'update_event',args:{id:'R2',shiftDays:2}},
  ];
  const ask=async (history:string)=>{
    const command=calls.shift()!;
    if(command.name==='update_event') {
      expect(history).toContain('上午还是下午');
      expect(history).toContain('R2 2026-12-28 第5–6节');
    }
    return {id:'x',...command};
  };
  const first=await converse(s,'数学推迟两天',undefined,ask);
  const next=await converse(s,'下午那个',first.dialog,ask);
  expect(next.proposal?.edit?.after).toMatchObject({date:'2026-12-30',start:5});
  await expect(converse(s,'下午那个',{...first.dialog,expires:0},ask)).rejects.toThrow();
});
it('本机查询后只生成一次待确认的新增建议',()=>{
  expect(execute({name:'get_tasks',id:'2',args:{}},{...snapshot,tasks:[
    {id:'1',kind:'other',course:'体育',deadline:'',title:'下学期体测补考',done:false}]},'有哪些待办？')).toContain('补考');
  expect(run('get_schedule',{date:lab.date,period:'morning'})).toContain('302');
  expect(run('get_schedule',{date:lab.date,period:'evening'})).not.toContain('302');
  expect(run('create_event',lab)).toMatchObject({status:'pending',slots:[{date:lab.date,start:1,end:2}]});
  expect(snapshot.lessons[0].kind).toBe('course');
  expect(run('ask_user',{question:'哪一天？'})).toContain('哪一天');
});
it('拒绝越权、错误节次、日期和伪造字段',()=>{
  expect(()=>run('cancel_event',{id:'1'})).toThrow();
  for(const patch of [{start:0},{end:11},{date:'2026-02-30'},{course:'未知'},{auto:true},{time:'10:00'}])
    expect(()=>run('create_event',{...lab,...patch})).toThrow();
});

it('检索资料后继续作答，手动查群时禁止修改和切换来源',async()=>{
  let n=0;
  const query=await converse(snapshot,'查通知',undefined,async h=>{
    if(++n===1) return {id:'1',name:'search_messages',args:{keyword:'数学'},readResult:'数学通知'};
    expect(h).toContain('数学通知');
    return {id:'2',name:'answer',args:{text:'已找到原文'}};
  },'qq:班群');
  expect(query.dialog.turns.at(-1)).toContain('已找到原文');
  await expect(converse(snapshot,'继续',query.dialog,async()=>({id:'3',name:'answer',args:{text:'ok'}}),'wx:班群')).rejects.toThrow();
  await expect(converse(snapshot,'新建',undefined,async()=>({id:'4',name:'create_event',args:lab}),'qq:班群')).rejects.toThrow();
});

it('查群命中后交给模型的是已核实的考场，下一轮只允许回答或追问',async()=>{
  const s={...snapshot,studyNotes:'生物工程 2025级 5班'};
  const query=await converse(s,'查考试',undefined,async(h,final)=>{
    if(!final) return {id:'a',name:'search_messages',args:{keyword:'数学'},readResult:JSON.stringify([
      ['2026-12-14 09:00','数学期末考试本周五3-4节，生物工程4-6班在302']])};
    expect(h).toContain('verifiedExams');
    expect(h).toContain('2026-12-18');
    return {id:'b',name:'answer',args:{text:'12月18日第3-4节在302'}};
  },'qq:班群');
  expect(query.dialog.turns.at(-1)).toContain('12月18日');
});
