import { expect, it } from 'vitest';
import { reconcile, applyLessons, interpret, contextFor, recoverEarlyLab, type Analysis } from '../src/mobile/phoneAi';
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
  expect(applyLessons({...s,lessons:s.lessons.slice(1)},[accepted])).toHaveLength(6);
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
