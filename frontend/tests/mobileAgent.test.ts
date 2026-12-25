import { expect, it } from 'vitest';
import { execute } from '../src/mobile/mobileAgent';
import type { Snapshot } from '../src/mobile/store';

const lab={kind:'lab',course:'数学',date:'2026-12-28',title:'实验',start:1,end:2} as const;
const snapshot:Snapshot={semester:'秋',firstMonday:'2026-09-07',exportedAt:'',version:1,format:'csu-companion',
  lessons:[{...lab,kind:'course',location:'302'}],tasks:[]};
const run=(name:string,args:Record<string,unknown>)=>execute({name,args,id:'1'},snapshot,'下周一早八数学实验');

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
