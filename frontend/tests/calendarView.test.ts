import { describe, expect, it } from 'vitest';
import {
  addDaysIso,
  beforeDate,
  deadlineDisplay,
  formatDeadlineLabel,
  memoDeadlineStatus,
  beijingTodayIso,
  bytesToBase64,
  coursesForDate,
  formatWeekList,
  formatWeekRange,
  groupTasksByDate,
  isMondayIso,
  isWeekendIso,
  mondayOfWeekIso,
  normalizeAcademicTasks,
  normalizeTimetable,
  parseBeijingDeadline,
  parseIsoDate,
  timetableErrorMessage,
  weekDatesFromMonday,
  weekNumberForDate,
  weekdayLabelForIso,
} from '../src/components/CalendarView';
import type { CalendarTask, TimetableCourse } from '../src/components/CalendarView';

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
    weeks: [7, 11],
    weekText: '7,11[周]',
    location: '教学楼502',
    rawText: '数据库\n李老师(讲师)\n7,11[周]\n教学楼502',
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

describe('日期与北京时间纯函数', () => {
  it('解析并校验 ISO 日期', () => {
    expect(parseIsoDate('2024-02-29')).toEqual({ year: 2024, month: 2, day: 29 });
    expect(parseIsoDate('2023-02-29')).toBeNull();
    expect(parseIsoDate('2026-13-01')).toBeNull();
    expect(parseIsoDate('2026-8-31')).toBeNull();
    expect(parseIsoDate('')).toBeNull();
  });

  it('计算周一、周日期范围与跨月跨年', () => {
    expect(isMondayIso('2026-08-31')).toBe(true);
    expect(isMondayIso('2026-09-06')).toBe(false);
    expect(mondayOfWeekIso('2026-09-06')).toBe('2026-08-31');
    expect(mondayOfWeekIso('2026-09-02')).toBe('2026-08-31');
    expect(mondayOfWeekIso('2026-08-31')).toBe('2026-08-31');
    expect(addDaysIso('2026-12-28', 7)).toBe('2027-01-04');
    expect(weekDatesFromMonday('2026-08-31')).toEqual([
      '2026-08-31',
      '2026-09-01',
      '2026-09-02',
      '2026-09-03',
      '2026-09-04',
      '2026-09-05',
      '2026-09-06',
    ]);
    expect(weekDatesFromMonday('2026-09-06')).toEqual([]);
    expect(weekdayLabelForIso('2026-08-31')).toBe('星期一');
    expect(weekdayLabelForIso('2026-09-06')).toBe('星期日');
  });

  it('星期日与星期六为周末', () => {
    expect(isWeekendIso('2026-09-06')).toBe(true);
    expect(isWeekendIso('2026-09-05')).toBe(true);
    expect(isWeekendIso('2026-08-31')).toBe(false);
    expect(isWeekendIso('2026-09-04')).toBe(false);
    expect(isWeekendIso('bad')).toBe(false);
  });

  it('按北京时间计算今天（UTC+8 边界）', () => {
    expect(beijingTodayIso(Date.UTC(2026, 7, 30, 15, 59, 0))).toBe('2026-08-30');
    expect(beijingTodayIso(Date.UTC(2026, 7, 30, 16, 0, 0))).toBe('2026-08-31');
  });

  it('计算教学周次并支持前后周负数与未开学', () => {
    expect(weekNumberForDate('2026-08-31', '2026-08-31')).toBe(1);
    expect(weekNumberForDate('2026-09-06', '2026-08-31')).toBe(1);
    expect(weekNumberForDate('2026-09-07', '2026-08-31')).toBe(2);
    expect(weekNumberForDate('2026-08-30', '2026-08-31')).toBeNull();
    expect(weekNumberForDate('2026-09-07', '2026-09-06')).toBeNull();
    expect(weekNumberForDate('bad', '2026-08-31')).toBeNull();
  });

  it('格式化周范围与周次列表', () => {
    expect(formatWeekRange('2026-08-31')).toBe('2026年8月31日 – 9月6日');
    expect(formatWeekRange('2026-09-07')).toBe('2026年9月7日 – 13日');
    expect(formatWeekRange('2026-09-06')).toBe('');
    expect(formatWeekList([11, 7])).toBe('第 7、11 周');
    expect(formatWeekList([1, 2, 3, 5, 7, 8])).toBe('第 1-3、5、7-8 周');
    expect(formatWeekList([])).toBe('');
  });
});

describe('确认待办与截止时间', () => {
  it('只把合法北京时间截止字符串解析为日期时间', () => {
    expect(parseBeijingDeadline('2026-09-10 23:59')).toEqual({
      date: '2026-09-10',
      time: '23:59',
      label: '2026-09-10 23:59',
    });
    expect(parseBeijingDeadline('2026-09-10T08:05:00')).toEqual({
      date: '2026-09-10',
      time: '08:05',
      label: '2026-09-10 08:05',
    });
    expect(parseBeijingDeadline('')).toBeNull();
    expect(parseBeijingDeadline('2026-09-10')).toEqual({date:'2026-09-10', time:'', label:'2026-09-10'});
    expect(parseBeijingDeadline('2026-02-30 10:00')).toBeNull();
    expect(parseBeijingDeadline('2026-09-10 24:00')).toBeNull();
    expect(parseBeijingDeadline('明天')).toBeNull();
  });

  it('规范化已确认任务并排除草稿或缺少版本的记录', () => {
    const result = normalizeAcademicTasks({
      tasks: [
        {
          id: 12,
          version: 2,
          kind: 'exam',
          course: '操作系统',
          title: '期末考试',
          deadline: '2026-09-20 09:00',
          location: '一教101',
          requirements: '闭卷',
        },
        {
          kind: 'homework',
          course: '数据库',
          title: '草稿不应出现',
          deadline: '2026-09-21 10:00',
          location: '',
          requirements: '',
        },
        {
          id: '13',
          version: 0,
          kind: 'homework',
          course: '数据库',
          title: '旧版本草稿',
        },
        {
          id: '14',
          version: 1,
          kind: 'unknown',
          course: '',
          title: '其他事项',
          deadline: '',
          location: '',
          requirements: '',
        },
      ],
    });
    expect(result).toEqual([
      {
        id: '12',
        version: 2,
        kind: 'exam',
        course: '操作系统',
        title: '期末考试',
        deadline: '2026-09-20 09:00',
        location: '一教101',
        requirements: '闭卷',
      },
      {
        id: '14',
        version: 1,
        kind: 'other',
        course: '',
        title: '其他事项',
        deadline: '',
        location: '',
        requirements: '',
      },
    ]);
    expect(normalizeAcademicTasks({ tasks: 'bad' })).toEqual([]);
  });

  it('按日期分组待办，未定日期单独列出并排序', () => {
    const tasks: CalendarTask[] = [
      makeTask({ id: '1', title: '晚一点', deadline: '2026-09-10 23:59' }),
      makeTask({ id: '2', title: '早一点', deadline: '2026-09-10 08:00' }),
      makeTask({ id: '3', title: '第二天', deadline: '2026-09-11 09:00' }),
      makeTask({ id: '4', title: '未填截止', deadline: '' }),
      makeTask({ id: '5', title: '只有日期', deadline: '2026-09-10' }),
      makeTask({ id: '6', title: '非法日期', deadline: '2026-02-30 10:00' }),
    ];
    const grouped = groupTasksByDate(tasks);
    expect(grouped.byDate['2026-09-10'].map((entry) => entry.task.id)).toEqual(['5', '2', '1']);
    expect(grouped.byDate['2026-09-11'].map((entry) => entry.task.id)).toEqual(['3']);
    expect(grouped.byDate['2026-09-10'][1].deadline).toEqual({
      date: '2026-09-10',
      time: '08:00',
      label: '2026-09-10 08:00',
    });
    expect(grouped.undated.map((task) => task.id)).toEqual(['4', '6']);
  });
});

describe('课表规范化与按周展示', () => {
  it('规范化课表响应并丢弃无效课程，保留备注与星期映射', () => {
    const normalized = normalizeTimetable({
      semester: '2026-2027-1',
      firstMonday: '2026-08-31',
      importedAt: '2026-08-20T00:00:00Z',
      courses: [
        {
          course: '数据库',
          teacher: '李老师',
          teacherTitle: '讲师',
          dayOfWeek: 1,
          weekdayLabel: '星期一',
          periodStart: 1,
          periodEnd: 2,
          periodText: '1-2',
          weeks: [11, 7, '11'],
          weekText: '7,11[周]',
          location: '教学楼502',
          rawText: '原始',
        },
        {
          course: '',
          dayOfWeek: 1,
          periodStart: 1,
          periodEnd: 2,
          weeks: [1],
        },
        {
          course: '星期错误',
          dayOfWeek: 7,
          periodStart: 1,
          periodEnd: 2,
          weeks: [1],
        },
        {
          course: '没有周次',
          dayOfWeek: 0,
          periodStart: 3,
          periodEnd: 4,
          weeks: [],
        },
      ],
      remarks: ['数据库实践课（无节次）', { content: '  请查看群通知  ' }, ''],
    });
    expect(normalized.semester).toBe('2026-2027-1');
    expect(normalized.firstMonday).toBe('2026-08-31');
    expect(normalized.courses).toHaveLength(1);
    expect(normalized.courses[0].weeks).toEqual([7, 11]);
    expect(normalized.remarks).toEqual(['数据库实践课（无节次）', '请查看群通知']);
    expect(normalizeTimetable({ firstMonday: '2026-09-06' }).firstMonday).toBe('');
    expect(normalizeTimetable(null)).toEqual({
      semester: '',
      firstMonday: '',
      importedAt: '',
      courses: [],
      remarks: [],
    });
  });

  it('按日期筛选课程并正确处理单双周、周末与排序', () => {
    const courses = [
      makeCourse({
        course: '数据库',
        dayOfWeek: 1,
        periodStart: 1,
        periodEnd: 2,
        weeks: [7, 11],
        periodText: '1-2',
      }),
      makeCourse({
        course: '操作系统',
        dayOfWeek: 1,
        periodStart: 3,
        periodEnd: 4,
        weeks: [6],
        periodText: '3-4',
      }),
      makeCourse({
        course: '周日晚课',
        dayOfWeek: 0,
        periodStart: 3,
        periodEnd: 4,
        weeks: [3, 4, 5, 6, 8, 9, 10, 11, 12, 13, 15, 16, 17, 18],
        periodText: '3-4',
      }),
    ];
    // 2026-10-12 为第 7 周星期一；2026-10-05 为第 6 周星期一；2026-09-20 为第 3 周星期日。
    expect(coursesForDate(courses, '2026-10-12', '2026-08-31').map((c) => c.course)).toEqual([
      '数据库',
    ]);
    expect(coursesForDate(courses, '2026-10-05', '2026-08-31').map((c) => c.course)).toEqual([
      '操作系统',
    ]);
    expect(coursesForDate(courses, '2026-09-20', '2026-08-31').map((c) => c.course)).toEqual([
      '周日晚课',
    ]);
    expect(coursesForDate(courses, '2026-08-30', '2026-08-31')).toEqual([]);
    expect(coursesForDate(courses, '2026-10-12', '')).toEqual([]);
  });
});

describe('导入与错误辅助', () => {
  it('把字节编码为 base64 并映射友好错误', () => {
    expect(bytesToBase64(new Uint8Array([0x4d, 0x61, 0x6e]))).toBe('TWFu');
    expect(bytesToBase64(new Uint8Array([]))).toBe('');
    expect(timetableErrorMessage('invalid_xls')).toContain('XLS');
    expect(timetableErrorMessage('当前消息过长，无法提交提取。')).toContain('课表文件过大');
    expect(timetableErrorMessage('request_failed')).toBe('request_failed');
  });
});

it('区分指定日期前提交与当天截止', () => {
  const task = {deadline:'2026-12-31', requirements:'下周四（12月31日）前提交实验报告'};
  expect(beforeDate(task)).toBe(true);
  expect(memoDeadlineStatus(task.deadline,task.deadline,true)).toBe('overdue');
  expect(beforeDate({...task, deadline:'2027-01-02'})).toBe(false);
  expect(beforeDate({...task, deadline:'2026-12-31 18:00'})).toBe(false);
});

describe('截止日期展示', () => {
  const today = '2026-12-30';

  it('当天过了具体时刻才标为逾期', () => {
    const now = Date.parse('2026-12-30T06:00:00Z');
    expect(deadlineDisplay('2026-12-30 13:59', today, false, now).status).toBe('overdue');
    expect(deadlineDisplay('2026-12-30 14:01', today, false, now).status).toBe('today');
  });

  it('明确今天、明天、剩余天数与逾期', () => {
    expect(deadlineDisplay('2026-12-30 23:59', today)).toMatchObject({
      status: 'today',
      urgency: 'today',
      days: 0,
      relativeLabel: '今天',
      hasTime: true,
      dateTimeLabel: '2026-12-30 23:59',
    });
    expect(deadlineDisplay('2026-12-31 09:00', today)).toMatchObject({
      status: 'upcoming',
      urgency: 'soon',
      days: 1,
      relativeLabel: '明天',
      hasTime: true,
    });
    expect(deadlineDisplay('2027-01-02 09:00', today)).toMatchObject({
      urgency: 'soon',
      days: 3,
      relativeLabel: '还剩 3 天',
    });
    expect(deadlineDisplay('2027-01-03 09:00', today)).toMatchObject({
      urgency: 'upcoming',
      days: 4,
      relativeLabel: '还剩 4 天',
    });
    expect(deadlineDisplay('2026-12-29 23:59', today)).toMatchObject({
      status: 'overdue',
      urgency: 'overdue',
      relativeLabel: '已逾期 1 天',
    });
  });

  it('不补造缺失时间，并区分前提交与当日截止', () => {
    const dateOnly = deadlineDisplay('2026-12-31', today);
    expect(dateOnly.hasTime).toBe(false);
    expect(dateOnly.dateTimeLabel).toBe('2026-12-31');
    expect(dateOnly.relativeLabel).toBe('明天');
    expect(formatDeadlineLabel(dateOnly, 'homework')).toBe('2026-12-31 当日截止');

    const before = deadlineDisplay('2026-12-31', today, true);
    expect(before.before).toBe(true);
    expect(before.hasTime).toBe(false);
    expect(before.status).toBe('upcoming');
    expect(formatDeadlineLabel(before, 'homework')).toBe('2026-12-31 前提交');

    const beforeToday = deadlineDisplay('2026-12-30', today, true);
    expect(beforeToday.status).toBe('overdue');
    expect(beforeToday.urgency).toBe('overdue');
    expect(beforeToday.relativeLabel).toBe('已逾期');
    expect(formatDeadlineLabel(beforeToday, 'homework')).toBe('2026-12-30 前提交');

    expect(
      formatDeadlineLabel(deadlineDisplay('2026-12-31 09:00', today), 'homework'),
    ).toBe('2026-12-31 09:00 截止');
    expect(
      formatDeadlineLabel(deadlineDisplay('2026-12-31 09:00', today), 'exam'),
    ).toBe('2026-12-31 09:00');
  });

  it('未设置或无法解析的日期不捏造时间', () => {
    expect(deadlineDisplay('', today)).toMatchObject({
      status: 'undated',
      urgency: 'undated',
      days: null,
      hasTime: false,
      dateTimeLabel: '',
      relativeLabel: '',
    });
    expect(formatDeadlineLabel(deadlineDisplay('', today), 'homework')).toBe('');
    expect(deadlineDisplay('时间待定', today)).toMatchObject({
      status: 'undated',
      urgency: 'undated',
      dateTimeLabel: '时间待定',
      hasTime: false,
    });
  });
});
