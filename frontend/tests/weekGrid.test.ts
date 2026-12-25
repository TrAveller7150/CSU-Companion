import { WeekGrid } from '../src/components/calendar/WeekGrid';
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  BLOCK_TIMES,
  findWeekGridConflicts,
  layoutDayEntries,
  periodRows,
  buildWeekGridEntries,
} from '../src/domain/weekGrid';
import {
  changesForWeek,
  isScheduledPlacement,
  memoDeadlineStatus,
  memoTasksFor,
  normalizeAcademicTasks,
  normalizeTimetable,
  sortMemoTasks,
} from '../src/domain/calendar';
import type { CalendarTask, TimetableCourse } from '../src/domain/calendar';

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
    weeks: [7],
    weekText: '7[周]',
    location: '教学楼502',
    rawText: '',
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
    deadline: '2026-10-12 23:59',
    location: '教学楼502',
    requirements: '提交报告',
    ...overrides,
  };
}

const WEEK_DATES = [
  '2026-10-12',
  '2026-10-13',
  '2026-10-14',
  '2026-10-15',
  '2026-10-16',
  '2026-10-17',
  '2026-10-18',
];
const FIRST_MONDAY = '2026-08-31';

it('五大节显示完整时段', () => {
  expect(BLOCK_TIMES).toEqual(['08:00–09:40', '10:00–11:40', '14:00–15:40', '16:00–17:40', '19:00–20:40']);
});

describe('课表行模型与排课规则', () => {
  it('默认显示 1-10 节，11-12 有课或已排安排时才增加', () => {
    expect(periodRows([], [])).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(
      periodRows([makeCourse({ periodStart: 11, periodEnd: 12 })], []),
    ).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    const lateLab = makeTask({
      id: '10',
      kind: 'lab',
      slot: { date: '2026-10-12', start: 11, end: 12, replaces: '' },
    });
    expect(periodRows([], [lateLab])).toHaveLength(12);
    const homeworkWithSlot = makeTask({
      id: '11',
      kind: 'homework',
      slot: { date: '2026-10-12', start: 11, end: 12, replaces: '' },
    });
    expect(isScheduledPlacement(homeworkWithSlot)).toBe(false);
    expect(periodRows([], [homeworkWithSlot])).toHaveLength(10);
  });

  it('只把带 slot 的实验与考试放入网格，跨大节保留起止范围', () => {
    const lab = makeTask({
      id: '10',
      kind: 'lab',
      title: '跨大节实验',
      slot: { date: '2026-10-12', start: 3, end: 6, replaces: '' },
    });
    const exam = makeTask({
      id: '11',
      kind: 'exam',
      title: '期中考试',
      slot: { date: '2026-10-13', start: 7, end: 8, replaces: '' },
    });
    const unscheduledLab = makeTask({ id: '12', kind: 'lab', title: '未排实验' });
    const entries = buildWeekGridEntries(
      WEEK_DATES,
      [],
      [lab, exam, unscheduledLab],
      FIRST_MONDAY,
    );
    expect(entries.map((entry) => entry.kind)).toEqual(['lab', 'exam']);
    expect(entries[0]).toMatchObject({
      dayIndex: 0,
      start: 3,
      end: 6,
      title: '跨大节实验',
    });
    expect(entries[1]).toMatchObject({ dayIndex: 1, start: 7, end: 8 });
    expect(entries.some((entry) => entry.title === '未排实验')).toBe(false);
  });

  it('只精确隐藏同一日期同节次同名的被替换课程', () => {
    const courses = [
      makeCourse({ course: '数据库', periodStart: 1, periodEnd: 2 }),
      makeCourse({ course: '操作系统', periodStart: 1, periodEnd: 2 }),
      makeCourse({ course: '数据库', periodStart: 3, periodEnd: 4 }),
    ];
    const replacement = makeTask({
      id: '20',
      kind: 'lab',
      title: '数据库实验',
      slot: {
        date: '2026-10-12',
        start: 1,
        end: 2,
        replaces: '数据库',
      },
    });
    const entries = buildWeekGridEntries(
      WEEK_DATES,
      courses,
      [replacement],
      FIRST_MONDAY,
    );
    const courseEntries = entries.filter((entry) => entry.kind === 'course');
    expect(
      courseEntries.map((entry) => `${entry.title}:${entry.start}-${entry.end}`),
    ).toEqual(['操作系统:1-2', '数据库:3-4']);
    expect(entries.some((entry) => entry.kind === 'lab')).toBe(true);
  });

  it('同名实验或考试同日期覆盖节次时自动隐藏普通课，不依赖 replaces', () => {
    const courses = [
      makeCourse({ course: '数据库', periodStart: 1, periodEnd: 2 }),
      makeCourse({ course: '操作系统', periodStart: 1, periodEnd: 2 }),
      makeCourse({
        course: '数据库',
        dayOfWeek: 2,
        weekdayLabel: '星期二',
        periodStart: 3,
        periodEnd: 4,
      }),
    ];
    const lab = makeTask({
      id: '23',
      kind: 'lab',
      course: '数据库',
      title: '数据库实验',
      slot: { date: '2026-10-12', start: 1, end: 2, replaces: '' },
    });
    const exam = makeTask({
      id: '24',
      kind: 'exam',
      course: '数据库',
      title: '数据库期中考试',
      slot: { date: '2026-10-13', start: 3, end: 4, replaces: '' },
    });
    const entries = buildWeekGridEntries(
      WEEK_DATES,
      courses,
      [lab, exam],
      FIRST_MONDAY,
    );
    expect(
      entries
        .filter((entry) => entry.kind === 'course')
        .map((entry) => `${entry.title}:${entry.start}-${entry.end}`),
    ).toEqual(['操作系统:1-2']);
    expect(entries.filter((entry) => entry.kind === 'lab')).toHaveLength(1);
    expect(entries.filter((entry) => entry.kind === 'exam')).toHaveLength(1);
  });

  it('不同课程保留冲突，显式 replaces 仍可替换不同名课程', () => {
    const courses = [
      makeCourse({ course: '数据库', periodStart: 1, periodEnd: 2 }),
      makeCourse({ course: '操作系统', periodStart: 5, periodEnd: 6 }),
    ];
    const conflict = makeTask({
      id: '25',
      kind: 'lab',
      course: '计算机网络',
      title: '网络实验',
      slot: { date: '2026-10-12', start: 1, end: 2, replaces: '' },
    });
    const explicit = makeTask({
      id: '26',
      kind: 'lab',
      course: '计算机网络',
      title: '操作系统实验',
      slot: { date: '2026-10-12', start: 5, end: 6, replaces: '操作系统' },
    });
    const entries = buildWeekGridEntries(
      WEEK_DATES,
      courses,
      [conflict, explicit],
      FIRST_MONDAY,
    );
    const courseEntries = entries.filter((entry) => entry.kind === 'course');
    expect(courseEntries.map((entry) => entry.title)).toEqual(['数据库']);
    expect(entries.filter((entry) => entry.kind === 'lab')).toHaveLength(2);
  });

  it('同日同节次但不同名或不同日期不隐藏原课程', () => {
    const courses = [
      makeCourse({ course: '数据库', periodStart: 1, periodEnd: 2 }),
    ];
    const otherName = makeTask({
      id: '21',
      kind: 'lab',
      course: '操作系统',
      slot: {
        date: '2026-10-12',
        start: 1,
        end: 2,
        replaces: '操作系统',
      },
    });
    const otherDate = makeTask({
      id: '22',
      kind: 'exam',
      slot: {
        date: '2026-10-13',
        start: 1,
        end: 2,
        replaces: '数据库',
      },
    });
    const entries = buildWeekGridEntries(
      WEEK_DATES,
      courses,
      [otherName, otherDate],
      FIRST_MONDAY,
    );
    expect(entries.filter((entry) => entry.kind === 'course')).toHaveLength(1);
  });

  it('同格多课使用并列车道布局', () => {
    const entries = buildWeekGridEntries(
      WEEK_DATES,
      [
        makeCourse({ course: '数据库', periodStart: 1, periodEnd: 2 }),
        makeCourse({ course: '操作系统', periodStart: 2, periodEnd: 3 }),
        makeCourse({ course: '网络', periodStart: 5, periodEnd: 6 }),
      ],
      [],
      FIRST_MONDAY,
    );
    const positioned = layoutDayEntries(entries);
    expect(positioned).toHaveLength(3);
    expect(
      positioned
        .filter((item) => item.entry.start <= 2)
        .map((item) => item.laneCount),
    ).toEqual([2, 2]);
    expect(
      positioned.find((item) => item.entry.title === '网络'),
    ).toMatchObject({ lane: 0, laneCount: 1 });
  });

  it('冲突自检检测同日节次相交并包含部分交叠，忽略不同日期', () => {
    const entries = buildWeekGridEntries(
      WEEK_DATES,
      [
        makeCourse({ course: '数据库', periodStart: 1, periodEnd: 2 }),
        makeCourse({ course: '操作系统', periodStart: 2, periodEnd: 3 }),
        makeCourse({
          course: '计算机网络',
          dayOfWeek: 2,
          weekdayLabel: '星期二',
          periodStart: 1,
          periodEnd: 2,
        }),
      ],
      [],
      FIRST_MONDAY,
    );
    const conflicts = findWeekGridConflicts(entries);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({
      date: '2026-10-12',
      overlapStart: 2,
      overlapEnd: 2,
      left: { title: '数据库', kind: 'course' },
      right: { title: '操作系统', kind: 'course' },
    });
  });

  it('冲突自检基于返回结果，不把已替换隐藏的课程算作冲突', () => {
    const entries = buildWeekGridEntries(
      WEEK_DATES,
      [makeCourse({ course: '数据库', periodStart: 1, periodEnd: 2 })],
      [
        makeTask({
          id: '50',
          kind: 'lab',
          course: '数据库',
          title: '数据库实验',
          slot: { date: '2026-10-12', start: 1, end: 2, replaces: '' },
        }),
      ],
      FIRST_MONDAY,
    );
    expect(findWeekGridConflicts(entries)).toEqual([]);
  });

  it('周课表展示紧凑冲突提示，列出日期、交叠节次、双方名称与类型', () => {
    const html = renderToStaticMarkup(
      createElement(WeekGrid, {
        dates: WEEK_DATES,
        courses: [
          makeCourse({ course: '数据库', periodStart: 1, periodEnd: 2 }),
          makeCourse({ course: '操作系统', periodStart: 2, periodEnd: 3 }),
        ],
        tasks: [
          makeTask({
            id: '51',
            kind: 'exam',
            course: '操作系统',
            title: '操作系统期中',
            slot: { date: '2026-10-13', start: 1, end: 2, replaces: '' },
          }),
        ],
        firstMonday: FIRST_MONDAY,
        today: '2026-10-12',
        onCourseSelect: () => {},
        onTaskSelect: () => {},
      }),
    );
    expect(html).toContain('冲突自检');
    expect(html).toContain('2026-10-12');
    expect(html).toContain('第 2 节');
    expect(html).toContain('数据库');
    expect(html).toContain('操作系统');
    expect(html).toContain('课程');
  });

  it('周课表无冲突时不显示冲突提示', () => {
    const html = renderToStaticMarkup(
      createElement(WeekGrid, {
        dates: WEEK_DATES,
        courses: [makeCourse({ course: '数据库', periodStart: 1, periodEnd: 2 })],
        tasks: [],
        firstMonday: FIRST_MONDAY,
        today: '2026-10-12',
        onCourseSelect: () => {},
        onTaskSelect: () => {},
      }),
    );
    expect(html).not.toContain('冲突自检');
  });
});

describe('待办新字段与备忘录', () => {
  it('保留 done、slot 与 lab 类型，兼容旧字段且丢弃非法 slot', () => {
    const tasks = normalizeAcademicTasks({
      tasks: [
        {
          id: 1,
          version: 2,
          kind: 'lab',
          course: '数据库',
          title: '实验一',
          deadline: '2026-10-12 23:59',
          location: '实验室',
          requirements: '报告',
          done: true,
          slot: {
            date: '2026-10-12',
            start: 3,
            end: 6,
            replaces: '数据库',
          },
        },
        {
          id: '2',
          version: 1,
          kind: 'exam',
          course: '操作系统',
          title: '期中',
          deadline: '',
          location: '',
          requirements: '',
          slot: { date: 'bad', start: 1, end: 2, replaces: '' },
        },
      ],
    });
    expect(tasks[0]).toMatchObject({
      id: '1',
      kind: 'lab',
      done: true,
      slot: { date: '2026-10-12', start: 3, end: 6, replaces: '数据库' },
    });
    expect(tasks[1].slot).toBeUndefined();
    expect('done' in tasks[1]).toBe(false);
  });

  it('规范化任务 sources 并兼容无 sources 字段', () => {
    const tasks = normalizeAcademicTasks({
      tasks: [
        {
          id: '40',
          version: 1,
          kind: 'lab',
          course: '数据库',
          title: '数据库实验',
          sources: [
            {
              group: 'SOA课程群',
              sentAt: 1797552000,
              text: '第一行\n第二行',
            },
            { group: '', sentAt: 1797552001, text: '缺少来源名' },
            { group: '无效时间', sentAt: 'bad', text: '无效时间' },
          ],
        },
        {
          id: '41',
          version: 1,
          kind: 'exam',
          course: '操作系统',
          title: '期中考试',
          sources: [],
        },
        {
          id: '42',
          version: 1,
          kind: 'homework',
          course: '数据库',
          title: '旧任务',
        },
      ],
    });
    expect(tasks[0].sources).toEqual([
      { group: 'SOA课程群', sentAt: 1797552000, text: '第一行\n第二行' },
    ]);
    expect(tasks[1].sources).toEqual([]);
    expect('sources' in tasks[2]).toBe(false);
  });

  it('规范化课表 changes 并筛选当前周有来源的记录', () => {
    const normalized = normalizeTimetable({
      firstMonday: '2026-08-31',
      courses: [],
      changes: [
        {
          course: '数据库',
          date: '2026-10-12',
          start: 1,
          end: 2,
          cancel: true,
          sources: [
            {
              group: 'SOA课程群',
              sentAt: 1797552000,
              text: '本周停课\n请相互转告',
            },
          ],
        },
        {
          course: '操作系统',
          date: '2026-10-14',
          start: 3,
          end: 4,
          cancel: false,
        },
        {
          course: '无来源记录',
          date: '2026-10-15',
          start: 5,
          end: 6,
          cancel: false,
          sources: [],
        },
        {
          course: '下周记录',
          date: '2026-10-19',
          start: 1,
          end: 2,
          cancel: true,
          sources: [{ group: 'SOA课程群', sentAt: 1797552000, text: '下周停课' }],
        },
        {
          course: '无效日期',
          date: 'bad',
          start: 1,
          end: 2,
          cancel: true,
          sources: [{ group: 'SOA课程群', sentAt: 1797552000, text: '无效' }],
        },
      ],
    });
    expect(normalized.changes).toHaveLength(4);
    expect(normalized.changes?.[0]).toEqual({
      course: '数据库',
      date: '2026-10-12',
      start: 1,
      end: 2,
      cancel: true,
      sources: [
        { group: 'SOA课程群', sentAt: 1797552000, text: '本周停课\n请相互转告' },
      ],
    });
    expect(normalized.changes?.[1]).not.toHaveProperty('sources');
    expect(changesForWeek(normalized.changes, WEEK_DATES)).toEqual([
      normalized.changes?.[0],
    ]);
    expect('changes' in normalizeTimetable(null)).toBe(false);
  });

  it('已排实验考试不进备忘录，其余任务按截止日升序并可区分逾期今天无日期', () => {
    const scheduled = makeTask({
      id: '30',
      kind: 'lab',
      title: '已排实验',
      slot: { date: '2026-10-12', start: 1, end: 2, replaces: '' },
    });
    const unscheduled = makeTask({
      id: '31',
      kind: 'exam',
      title: '未排考试',
      deadline: '2026-10-11 23:59',
    });
    const todayTask = makeTask({
      id: '32',
      title: '今天截止',
      deadline: '2026-10-12 09:00',
    });
    const futureTask = makeTask({
      id: '33',
      title: '以后截止',
      deadline: '2026-10-13 08:00',
    });
    const undatedTask = makeTask({
      id: '34',
      title: '无日期',
      deadline: '',
    });
    const memo = memoTasksFor([
      futureTask,
      scheduled,
      undatedTask,
      todayTask,
      unscheduled,
    ]);
    expect(memo.map((task) => task.id)).not.toContain('30');
    expect(memo).toHaveLength(4);
    expect(sortMemoTasks(memo).map((task) => task.id)).toEqual([
      '31',
      '32',
      '33',
      '34',
    ]);
    expect(memoDeadlineStatus(unscheduled.deadline, '2026-10-12')).toBe(
      'overdue',
    );
    expect(memoDeadlineStatus(todayTask.deadline, '2026-10-12')).toBe('today');
    expect(memoDeadlineStatus(futureTask.deadline, '2026-10-12')).toBe(
      'upcoming',
    );
    expect(memoDeadlineStatus(undatedTask.deadline, '2026-10-12')).toBe(
      'undated',
    );
  });
});
