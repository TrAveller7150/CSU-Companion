import { parseSnapshot } from '../src/mobile/store';
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  studyNotes,
  MOBILE_EXPORT_FORMAT,
  buildMobileExport,
  buildMobileExportJson,
  mobileExportError,
  mobileExportFileName,
} from '../src/lib/mobileExport';
import type {
  CalendarTask,
  TimetableCourse,
  TimetableData,
} from '../src/domain/calendar';
import { CalendarView } from '../src/components/CalendarView';

it('仅选择携带时输出本学期最小记忆，保留旧包兼容性', () => {
  const t=makeTimetable();
  const study={term:t.firstMonday,profile:{major:'软件工程',year:2024,number:5,majorAliases:['软工','软件']},answers:[{course:'SOA',answer:'team'}],
    groups:[{accountAlias:'账号',groupAlias:'私有群名',kind:'课程群',course:'SOA'}],questions:[],scope:[],
    aliases:[{alias:'机器学习',course:'科学计算与数学建模'}]};
  const notes=studyNotes(study,t.firstMonday);
  expect(notes).toContain('组员负责');
  expect(notes).toContain('专业简称：软工、软件');
  expect(notes).toContain('机器学习=科学计算与数学建模');
  expect(notes).not.toContain('私有群名');
  expect(studyNotes(study,'2025-01-01')).toBe('');
  expect(parseSnapshot(buildMobileExportJson(t,[],new Date(),undefined,notes)).studyNotes).toEqual(notes);
  expect(parseSnapshot(buildMobileExportJson(t,[])).studyNotes).toBeUndefined();
});

it('transfers only normalized group names and accepts old snapshots', () => {
  const groups = { wx: [' 实验群 ', '实验群'], qq: ['班群', ''] };
  const json = buildMobileExportJson(makeTimetable(), [], new Date(), groups);
  const next = parseSnapshot(json);
  expect(next.groups).toEqual({ wx: ['实验群'], qq: ['班群'] });
  expect(parseSnapshot(buildMobileExportJson(makeTimetable(), [])).groups).toBeUndefined();
  for (const bad of [{ ...groups, id: '123' }, { ...groups, qq: ['a\nb'] }, { wx: ['a'] }]) {
    expect(() => parseSnapshot(JSON.stringify({ ...next, groups: bad }))).toThrow();
  }
});

function makeCourse(overrides: Partial<TimetableCourse> = {}): TimetableCourse {
  return {
    course: '数据库',
    teacher: '李老师',
    teacherTitle: '讲师',
    dayOfWeek: 1,
    weekdayLabel: '星期一',
    periodStart: 1,
    periodEnd: 2,
    periodText: '1-2',
    weeks: [1, 2, 3],
    weekText: '1-3[周]',
    location: '教学楼502',
    rawText: '数据库\n李老师(讲师)\n1-3[周]\n教学楼502',
    ...overrides,
  };
}

function makeTask(overrides: Partial<CalendarTask> = {}): CalendarTask {
  return {
    id: '1',
    version: 1,
    kind: 'homework',
    course: '数据库',
    title: '实验一',
    deadline: '2026-09-10 23:59',
    location: '教学楼502',
    requirements: '提交报告',
    ...overrides,
  };
}

function makeTimetable(overrides: Partial<TimetableData> = {}): TimetableData {
  return {
    semester: '2026-2027-1',
    firstMonday: '2026-08-31',
    importedAt: '2026-08-20T00:00:00Z',
    courses: [makeCourse()],
    remarks: ['实践课备注'],
    ...overrides,
  };
}

const FIXED_NOW = new Date('2026-09-01T02:03:04.000Z');

describe('导出到手机数据契约', () => {
  it('复用实际课表生成整学期课程并包含已排实验、考试与额外日期', () => {
    const courses = [
      makeCourse({ course: '数据库', weeks: [1, 2, 3] }),
      makeCourse({
        course: '操作系统',
        dayOfWeek: 3,
        weekdayLabel: '星期三',
        periodStart: 3,
        periodEnd: 4,
        weeks: [2],
        location: '一教101',
      }),
    ];
    const tasks = [
      makeTask({
        id: '10',
        kind: 'lab',
        course: '数据库',
        title: '数据库实验',
        location: '实验室A',
        slot: {
          date: '2026-08-31',
          start: 1,
          end: 2,
          replaces: '数据库',
        },
      }),
      makeTask({
        id: '11',
        kind: 'exam',
        course: '操作系统',
        title: '操作系统期中',
        location: '一教101',
        deadline: '2026-09-27 09:00',
        slot: {
          date: '2026-09-27',
          start: 5,
          end: 6,
          replaces: '',
        },
      }),
    ];
    const data = buildMobileExport(makeTimetable({ courses }), tasks, FIXED_NOW);

    expect(data.format).toBe('csu-companion');
    expect(data.format).toBe(MOBILE_EXPORT_FORMAT);
    expect(data.version).toBe(1);
    expect(data.semester).toBe('2026-2027-1');
    expect(data.firstMonday).toBe('2026-08-31');
    expect(data.exportedAt).toBe('2026-09-01T02:03:04.000Z');
    expect(data.tasks).toEqual([]);

    expect(data.lessons).toEqual([
      {
        date: '2026-08-31',
        start: 1,
        end: 2,
        kind: 'lab',
        course: '数据库',
        title: '数据库实验',
        location: '实验室A',
      },
      {
        date: '2026-09-07',
        start: 1,
        end: 2,
        kind: 'course',
        course: '数据库',
        title: '数据库',
        location: '教学楼502',
      },
      {
        date: '2026-09-09',
        start: 3,
        end: 4,
        kind: 'course',
        course: '操作系统',
        title: '操作系统',
        location: '一教101',
      },
      {
        date: '2026-09-14',
        start: 1,
        end: 2,
        kind: 'course',
        course: '数据库',
        title: '数据库',
        location: '教学楼502',
      },
      {
        date: '2026-09-27',
        start: 5,
        end: 6,
        kind: 'exam',
        course: '操作系统',
        title: '操作系统期中',
        location: '一教101',
      },
    ]);
  });

  it('只有额外日期带 slot 时也只导出该日期，不额外扩展整周', () => {
    const task = makeTask({
      id: '20',
      kind: 'lab',
      title: '加课实验',
      slot: { date: '2026-10-10', start: 9, end: 10, replaces: '' },
    });
    const data = buildMobileExport(makeTimetable({ courses: [] }), [task], FIXED_NOW);
    expect(data.lessons).toEqual([
      {
        date: '2026-10-10',
        start: 9,
        end: 10,
        kind: 'lab',
        course: '数据库',
        title: '加课实验',
        location: '教学楼502',
      },
    ]);
    expect(data.tasks).toEqual([]);
  });

  it('保留未排待办（含已完成与无日期）并排除已排事件，严格字段白名单', () => {
    const tasks = [
      makeTask({
        id: '101',
        kind: 'homework',
        title: '已完成的作业',
        deadline: '2026-09-10',
        done: true,
      }),
      makeTask({
        id: '102',
        kind: 'exam',
        title: '未完成考试',
        deadline: '2026-09-11T08:05:00',
        done: false,
        slot: { date: '2026-09-11', start: 1, end: 2, replaces: '' },
      }),
      makeTask({
        id: '103',
        kind: 'other',
        course: '',
        title: '无日期事项',
        deadline: '',
        done: false,
      }),
      makeTask({
        id: '104',
        kind: 'change',
        title: '调课通知',
        deadline: '时间待定',
      }),
    ];
    const timetable = makeTimetable();
    const data = buildMobileExport(timetable, tasks, FIXED_NOW);

    expect(data.tasks).toEqual([
      {
        id: '101',
        kind: 'homework',
        course: '数据库',
        title: '已完成的作业',
        deadline: '2026-09-10',
        done: true,
      },
      {
        id: '103',
        kind: 'other',
        course: '',
        title: '无日期事项',
        deadline: '',
        done: false,
      },
      {
        id: '104',
        kind: 'change',
        course: '数据库',
        title: '调课通知',
        deadline: '',
        done: false,
      },
    ]);
    expect(data.lessons).toContainEqual({
      date: '2026-09-11',
      start: 1,
      end: 2,
      kind: 'exam',
      course: '数据库',
      title: '未完成考试',
      location: '教学楼502',
    });
    expect(Object.keys(data)).toEqual([
      'format',
      'version',
      'semester',
      'firstMonday',
      'exportedAt',
      'lessons',
      'tasks',
    ]);
    for (const lesson of data.lessons) {
      expect(Object.keys(lesson)).toEqual([
        'date',
        'start',
        'end',
        'kind',
        'course',
        'title',
        'location',
      ]);
    }
    for (const task of data.tasks) {
      expect(Object.keys(task)).toEqual([
        'id',
        'kind',
        'course',
        'title',
        'deadline',
        'done',
      ]);
    }
  });

  it('保留带 T 秒的未排考试并保持分钟精度', () => {
    const task = makeTask({
      id: '105',
      kind: 'exam',
      title: '未排考试',
      deadline: '2026-09-11T08:05:45',
      done: false,
    });
    const data = buildMobileExport(makeTimetable(), [task], FIXED_NOW);
    expect(data.tasks).toEqual([
      {
        id: '105',
        kind: 'exam',
        course: '数据库',
        title: '未排考试',
        deadline: '2026-09-11 08:05',
        done: false,
      },
    ]);
  });

  it('按传入 now 的北京时间日期排除过期未排实验，保留其余待办', () => {
    const now = new Date('2026-09-10T17:30:00.000Z');
    const tasks = [
      makeTask({
        id: '301',
        kind: 'lab',
        title: '过期未排实验',
        deadline: '2026-09-10 23:59',
      }),
      makeTask({
        id: '302',
        kind: 'lab',
        title: '当天未排实验',
        deadline: '2026-09-11',
      }),
      makeTask({
        id: '303',
        kind: 'lab',
        title: '无日期实验',
        deadline: '',
      }),
      makeTask({
        id: '304',
        kind: 'exam',
        title: '过期未排考试',
        deadline: '2026-09-10 08:00',
      }),
      makeTask({
        id: '305',
        kind: 'homework',
        title: '过期作业',
        deadline: '2026-09-09 23:59',
      }),
      makeTask({
        id: '306',
        kind: 'homework',
        title: '已完成作业',
        deadline: '2026-09-01 08:00',
        done: true,
      }),
    ];
    const data = buildMobileExport(makeTimetable(), tasks, now);
    expect(data.tasks.map((task) => task.id)).toEqual([
      '302',
      '303',
      '304',
      '305',
      '306',
    ]);
    expect(data.exportedAt).toBe('2026-09-10T17:30:00.000Z');
  });

  it('JSON 序列化结果可解析且与对象一致', () => {
    const timetable = makeTimetable();
    const tasks = [makeTask({ id: '200', done: true })];
    const json = buildMobileExportJson(timetable, tasks, FIXED_NOW);
    expect(JSON.parse(json)).toEqual(buildMobileExport(timetable, tasks, FIXED_NOW));
  });
});

describe('有效期校验与安全文件名', () => {
  it('没有有效学期或第一周周一日期时给出提示并拒绝导出', () => {
    expect(mobileExportError(makeTimetable())).toBeNull();
    const noSemester = mobileExportError(makeTimetable({ semester: '   ' }));
    expect(noSemester).toContain('学期');
    expect(() => buildMobileExport(makeTimetable({ semester: '' }), [], FIXED_NOW)).toThrow();
    const badFirstMonday = mobileExportError(makeTimetable({ firstMonday: '2026-09-01' }));
    expect(badFirstMonday).toBeTruthy();
    expect(badFirstMonday).toContain('第一周');
    expect(() =>
      buildMobileExport(makeTimetable({ firstMonday: '2026-09-01' }), [], FIXED_NOW),
    ).toThrow();
    expect(mobileExportError(makeTimetable({ firstMonday: '' }))).toBeTruthy();
  });

  it('文件名只含安全字符并包含日期与 json 后缀', () => {
    const fileName = mobileExportFileName(
      { semester: '../../2026 秋/2027:1*?<>|\\', firstMonday: '2026-08-31' },
      FIXED_NOW,
    );
    expect(fileName.endsWith('.json')).toBe(true);
    expect(fileName.startsWith('csu-companion-')).toBe(true);
    expect(fileName).not.toMatch(/[\\/:*?"<>|]/);
    expect(fileName).not.toContain('..');
    expect(fileName).toContain('2026-09-01');
    const fallback = mobileExportFileName(
      { semester: '...', firstMonday: '2026-08-31' },
      FIXED_NOW,
    );
    expect(fallback.startsWith('csu-companion-semester-')).toBe(true);
  });
});

describe('桌面课表页导出入口', () => {
  it('显示导出到手机按钮和简短使用提示', () => {
    const html = renderToStaticMarkup(
      createElement(CalendarView, {
        token: '',
        onBack: () => {},
        onReview: () => {},
        revision: 0,
      }),
    );
    expect(html).toContain('导出到手机');
    expect(html).toContain('手机端');
    expect(html).toContain('JSON');
  });
});
