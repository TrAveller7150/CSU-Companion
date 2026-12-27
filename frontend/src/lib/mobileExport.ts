import {
  addDaysIso,
  beijingTodayIso,
  isMondayIso,
  isScheduledPlacement,
  memoTasksFor,
  mondayOfWeekIso,
  parseBeijingDeadline,
  weekDatesFromMonday,
} from '../domain/calendar';
import type { CalendarTask, TimetableData } from '../domain/calendar';
import { buildWeekGridEntries } from '../domain/weekGrid';
import { cleanNames, type GroupNames, type Snapshot } from '../mobile/store';

import type { StudyContext } from '../components/StudyQuestions';

export function studyNotes(study:StudyContext, monday:string):string {
  if (!study || study.term!==monday) return '';
  const p=study.profile;
  const labels:Record<string,string>={needed:'需单独提交',team:'组员负责',no:'无需单独提交'};
  const lines=[
    ...(p?[p.major+' '+p.year+'级 '+p.number+'班']:[]),
    ...(p?.majorAliases?.length?['专业简称：'+p.majorAliases.join('、')]:[]),
    ...study.aliases.map(a=>a.alias+'='+a.course),
    ...study.answers.filter(a=>labels[a.answer]).map(a=>a.course+'实验报告：'+labels[a.answer]),
  ];
  return lines.filter(line=>line.length<=80 && !/[\r\n]|\d{7,}/.test(line)).slice(0,12).join('\n');
}

export const MOBILE_EXPORT_FORMAT = 'csu-companion';

export type MobileExportLesson = Snapshot['lessons'][number];
export type MobileExportTask = Snapshot['tasks'][number];
export type MobileExportData = Snapshot;
export type MobileLessonKind = MobileExportLesson['kind'];
export type MobileTaskKind = MobileExportTask['kind'];

const MAX_WEEK = 60;

function trimmed(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function mobileExportError(
  timetable: Pick<TimetableData, 'semester' | 'firstMonday'>,
): string | null {
  if (!trimmed(timetable.semester)) {
    return '当前没有有效学期，无法导出到手机。请先导入课表。';
  }
  if (!isMondayIso(trimmed(timetable.firstMonday))) {
    return '第一周周一日期无效，无法导出到手机。请先导入或更新课表。';
  }
  return null;
}

type TimeInput = Date | number | string;

function toDate(now: TimeInput): Date {
  const date = now instanceof Date ? now : new Date(now);
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

function toIsoTimestamp(now: TimeInput): string {
  return toDate(now).toISOString();
}

function sanitizeFilePart(value: string): string {
  return value
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 60)
    .replace(/^[.-]+|[.-]+$/g, '');
}

export function mobileExportFileName(
  timetable: Pick<TimetableData, 'semester' | 'firstMonday'>,
  now: TimeInput = new Date(),
): string {
  const safeSemester = sanitizeFilePart(trimmed(timetable.semester)) || 'semester';
  const datePart = toIsoTimestamp(now).slice(0, 10);
  return `csu-companion-${safeSemester}-${datePart}.json`;
}

function maxCourseWeek(courses: TimetableData['courses']): number {
  let maxWeek = 0;
  for (const course of courses) {
    const weeks = Array.isArray(course.weeks) ? course.weeks : [];
    for (const week of weeks) {
      if (
        Number.isInteger(week) &&
        week >= 1 &&
        week <= MAX_WEEK &&
        week > maxWeek
      ) {
        maxWeek = week;
      }
    }
  }
  return maxWeek;
}

function normalizeTaskKind(kind: unknown): MobileTaskKind {
  return kind === 'homework' ||
    kind === 'exam' ||
    kind === 'lab' ||
    kind === 'change' ||
    kind === 'other'
    ? kind
    : 'other';
}

function normalizeLessonKind(kind: unknown): MobileLessonKind {
  return kind === 'lab' ? 'lab' : kind === 'exam' ? 'exam' : 'course';
}

export function buildMobileExport(
  timetable: TimetableData,
  tasks: CalendarTask[],
  now: TimeInput = new Date(),
  groups?: GroupNames,
  notes?: string,
): MobileExportData {
  const validationError = mobileExportError(timetable);
  if (validationError) throw new Error(validationError);

  const nowDate = toDate(now);
  const today = beijingTodayIso(nowDate.getTime());
  const semester = timetable.semester.trim();
  const firstMonday = timetable.firstMonday.trim();
  const allowedDates = new Set<string>();
  const weekStarts = new Set<string>();

  const maxWeek = maxCourseWeek(timetable.courses);
  for (let week = 1; week <= maxWeek; week += 1) {
    const monday = addDaysIso(firstMonday, (week - 1) * 7);
    const dates = weekDatesFromMonday(monday);
    if (dates.length !== 7) continue;
    weekStarts.add(monday);
    for (const date of dates) allowedDates.add(date);
  }

  for (const task of tasks) {
    if (!isScheduledPlacement(task)) continue;
    const slotDate = task.slot?.date;
    if (!slotDate) continue;
    const monday = mondayOfWeekIso(slotDate);
    if (!monday) continue;
    allowedDates.add(slotDate);
    weekStarts.add(monday);
  }

  const lessons: MobileExportLesson[] = [];
  for (const monday of weekStarts) {
    const dates = weekDatesFromMonday(monday);
    const entries = buildWeekGridEntries(
      dates,
      timetable.courses,
      tasks,
      firstMonday,
    );
    for (const entry of entries) {
      if (!allowedDates.has(entry.date)) continue;
      lessons.push({
        date: entry.date,
        start: entry.start,
        end: entry.end,
        kind: normalizeLessonKind(entry.kind),
        course: entry.course,
        title: entry.title,
        location: entry.location,
      });
    }
  }

  lessons.sort(
    (left, right) =>
      left.date.localeCompare(right.date) ||
      left.start - right.start ||
      left.end - right.end ||
      left.kind.localeCompare(right.kind) ||
      left.course.localeCompare(right.course, 'zh-Hans-CN') ||
      left.title.localeCompare(right.title, 'zh-Hans-CN') ||
      left.location.localeCompare(right.location, 'zh-Hans-CN'),
  );

  const exportedTasks: MobileExportTask[] = memoTasksFor(tasks)
    .filter(
      (task) =>
        !(
          task.kind === 'lab' &&
          task.deadline &&
          task.deadline.slice(0, 10) < today
        ),
    )
    .map((task) => {
      const parsedDeadline = parseBeijingDeadline(task.deadline);
      return {
        id: typeof task.id === 'string' ? task.id : String(task.id ?? ''),
        kind: normalizeTaskKind(task.kind),
        course: typeof task.course === 'string' ? task.course : '',
        title: typeof task.title === 'string' ? task.title : '',
        deadline: parsedDeadline ? parsedDeadline.label : '',
        done: task.done === true,
      };
    });

  return {
    format: MOBILE_EXPORT_FORMAT,
    version: 1,
    semester,
    firstMonday,
    exportedAt: nowDate.toISOString(),
    lessons,
    tasks: exportedTasks,
    ...(notes && {studyNotes:notes}),
    ...(groups && { groups: { wx: cleanNames(groups.wx), qq: cleanNames(groups.qq) } }),
  };
}

export function buildMobileExportJson(
  timetable: TimetableData,
  tasks: CalendarTask[],
  now: TimeInput = new Date(),
  groups?: GroupNames,
  notes?: string,
): string {
  return JSON.stringify(buildMobileExport(timetable, tasks, now, groups, notes));
}

export function downloadMobileExport(
  timetable: TimetableData,
  tasks: CalendarTask[],
  now: TimeInput = new Date(),
  groups?: GroupNames,
  notes?: string,
): string {
  const data = buildMobileExport(timetable, tasks, now, groups, notes);
  const fileName = mobileExportFileName(timetable, now);
  const json = JSON.stringify(data);
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  }
  return fileName;
}
