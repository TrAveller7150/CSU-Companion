import { WeChatHistory } from './WeChatHistory';
import { LabIndex } from './LabIndex';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  Calendar,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Clock,
  QrCode,
  Loader2,
  MapPin,
  RefreshCw,
  Upload,
  X,
} from 'lucide-react';
import { postAcademic } from './AcademicPanel';
import { cx } from '../lib/cx';
import { formatLocalDateTime } from '../lib/format';
import { downloadMobileExport, mobileExportError } from '../lib/mobileExport';
import { cleanNames, type GroupNames } from '../mobile/store';
import { TransferQr } from './TransferQr';
import {
  MAX_PERIOD_COUNT,
  buildWeekGridEntries,
  findWeekGridConflicts,
  WeekGrid,
  isScheduledPlacement,
} from './WeekGrid';

export const MAX_TIMETABLE_FILE_BYTES = 44 * 1024;

const DAY_MS = 86_400_000;
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const DEADLINE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/;

export const WEEKDAY_LABELS = [
  '星期日',
  '星期一',
  '星期二',
  '星期三',
  '星期四',
  '星期五',
  '星期六',
] as const;

export type AcademicTaskKind = 'homework' | 'exam' | 'lab' | 'change' | 'other';

export const TASK_KIND_LABELS: Record<AcademicTaskKind, string> = {
  homework: '作业',
  exam: '考试',
  lab: '实验',
  change: '变动',
  other: '其他',
};

export interface TimetableCourse {
  course: string;
  teacher: string;
  teacherTitle: string;
  /** 0=星期日, 1=星期一, ..., 6=星期六。 */
  dayOfWeek: number;
  weekdayLabel: string;
  periodStart: number;
  periodEnd: number;
  periodText: string;
  weeks: number[];
  weekText: string;
  location: string;
  rawText: string;
}

export interface TimetableData {
  semester: string;
  firstMonday: string;
  importedAt: string;
  courses: TimetableCourse[];
  remarks: string[];
  changes?: TimetableChange[];
}

export interface TaskSource {
  group: string;
  sentAt: number;
  text: string;
}

export interface TimetableChange {
  course: string;
  date: string;
  start: number;
  end: number;
  cancel: boolean;
  sources?: TaskSource[];
}

export interface CalendarTask {
  id: string;
  version: number;
  kind: AcademicTaskKind;
  course: string;
  title: string;
  /** 后端确认的北京时间字符串 YYYY-MM-DD HH:MM，或空串。 */
  deadline: string;
  location: string;
  requirements: string;
  done?: boolean;
  slot?: TaskSlot;
  sources?: TaskSource[];
}

export interface TaskSlot {
  date: string;
  start: number;
  end: number;
  replaces: string;
}

export interface ParsedIsoDate {
  year: number;
  month: number;
  day: number;
}

export interface ParsedDeadline {
  date: string;
  time: string;
  label: string;
}

export interface DatedTaskEntry {
  task: CalendarTask;
  deadline: ParsedDeadline;
}

export interface GroupedTasks {
  byDate: Record<string, DatedTaskEntry[]>;
  undated: CalendarTask[];
}

const EMPTY_TIMETABLE: TimetableData = {
  semester: '',
  firstMonday: '',
  importedAt: '',
  courses: [],
  remarks: [],
};

const TIMETABLE_ERROR_MESSAGES: Record<string, string> = {
  invalid_request: '请求格式无效。',
  invalid_body: '请求格式无效。',
  invalid_db_path: '本机课表存储路径无效。',
  invalid_first_monday: '第一周周一日期无效，请选择星期一。',
  invalid_base64: '课表文件内容编码无效，请重新选择 XLS 文件。',
  invalid_xls: '无法读取该文件，请确认是教务系统导出的 XLS 课表。',
  xls_reader_unavailable: '当前环境缺少 XLS 解析组件，无法导入课表。',
  payload_too_large: `课表文件过大（上限 ${Math.floor(MAX_TIMETABLE_FILE_BYTES / 1024)} KB），请选择较小的 XLS 文件。`,
  invalid_timetable_format: '课表格式与预期不符，请确认文件完整且未被修改。',
  invalid_semester: '未能从课表中识别学期信息。',
  invalid_period: '未能识别课表节次。',
  invalid_week_spec: '课表周次格式无法解析。',
  invalid_course_cell: '课表单元格内容无法解析。',
  storage_error: '本机课表数据库读写失败，已保留原有课表。',
  internal_error: '服务内部错误，请稍后重试。',
  method_not_allowed: '接口请求方式无效。',
  not_found: '接口不存在。',
  invalid_content_type: '请求内容必须为 JSON。',
  invalid_json: '请求内容不是有效的 JSON 对象。',
  length_required: '请求缺少内容长度。',
  '当前消息过长，无法提交提取。': `课表文件过大（上限 ${Math.floor(MAX_TIMETABLE_FILE_BYTES / 1024)} KB），请选择较小的 XLS 文件。`,
  '本机事务数据库读写失败。': '本机课表数据库读写失败，已保留原有课表。',
  '请求内容不是有效的 JSON 对象。': '请求内容不是有效的 JSON 对象。',
  '请求内容必须为 JSON。': '请求内容必须为 JSON。',
  '接口请求方式无效。': '接口请求方式无效。',
  '服务内部错误，请稍后重试。': '服务内部错误，请稍后重试。',
};

export function timetableErrorMessage(code: string): string {
  return TIMETABLE_ERROR_MESSAGES[code] ?? code;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function normalizeSources(value: unknown): TaskSource[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const sources: TaskSource[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const group = asText(item.group).trim();
    const sentAt = typeof item.sentAt === 'number' ? item.sentAt : NaN;
    const text = asText(item.text);
    if (!group || !Number.isFinite(sentAt) || !text.trim()) continue;
    sources.push({ group, sentAt, text });
  }
  return sources;
}

function parseInteger(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value)) {
    return value;
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    if (Number.isSafeInteger(parsed)) return parsed;
  }
  return null;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function parseIsoDate(value: string): ParsedIsoDate | null {
  if (typeof value !== 'string') return null;
  const match = ISO_DATE_PATTERN.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return null;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > daysInMonth) return null;
  return { year, month, day };
}

export function isValidIsoDate(value: string): boolean {
  return parseIsoDate(value) !== null;
}

function dateUtcMs(value: string): number | null {
  const parsed = parseIsoDate(value);
  if (!parsed) return null;
  return Date.UTC(parsed.year, parsed.month - 1, parsed.day);
}

export function isMondayIso(value: string): boolean {
  const ms = dateUtcMs(value);
  if (ms === null) return false;
  return new Date(ms).getUTCDay() === 1;
}

export function addDaysIso(value: string, days: number): string {
  const ms = dateUtcMs(value);
  if (ms === null || !Number.isFinite(days)) return '';
  const result = new Date(ms + Math.trunc(days) * DAY_MS);
  return `${result.getUTCFullYear()}-${pad2(result.getUTCMonth() + 1)}-${pad2(
    result.getUTCDate(),
  )}`;
}

export function mondayOfWeekIso(value: string): string {
  const ms = dateUtcMs(value);
  if (ms === null) return '';
  const day = new Date(ms).getUTCDay();
  const offset = (day + 6) % 7;
  return addDaysIso(value, -offset);
}

export function weekDatesFromMonday(mondayIso: string): string[] {
  if (!isMondayIso(mondayIso)) return [];
  return Array.from({ length: 7 }, (_, index) => addDaysIso(mondayIso, index));
}

export function beijingTodayIso(nowMs: number = Date.now()): string {
  const date = new Date(nowMs + BEIJING_OFFSET_MS);
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(
    date.getUTCDate(),
  )}`;
}

export function isWeekendIso(value: string): boolean {
  const ms = dateUtcMs(value);
  if (ms === null) return false;
  const day = new Date(ms).getUTCDay();
  return day === 0 || day === 6;
}

export function weekdayLabelForIso(value: string): string {
  const ms = dateUtcMs(value);
  if (ms === null) return '';
  return WEEKDAY_LABELS[new Date(ms).getUTCDay()];
}

export function weekNumberForDate(value: string, firstMonday: string): number | null {
  const targetMs = dateUtcMs(value);
  const startMs = dateUtcMs(firstMonday);
  if (targetMs === null || startMs === null || !isMondayIso(firstMonday)) return null;
  const diffDays = Math.round((targetMs - startMs) / DAY_MS);
  if (diffDays < 0) return null;
  return Math.floor(diffDays / 7) + 1;
}

export function formatWeekRange(mondayIso: string): string {
  const dates = weekDatesFromMonday(mondayIso);
  if (dates.length !== 7) return '';
  const start = parseIsoDate(dates[0]);
  const end = parseIsoDate(dates[6]);
  if (!start || !end) return '';
  if (start.year === end.year) {
    if (start.month === end.month) {
      return `${start.year}年${start.month}月${start.day}日 – ${end.day}日`;
    }
    return `${start.year}年${start.month}月${start.day}日 – ${end.month}月${end.day}日`;
  }
  return `${start.year}年${start.month}月${start.day}日 – ${end.year}年${end.month}月${end.day}日`;
}

export function formatWeekList(weeks: number[]): string {
  const unique = Array.from(
    new Set(weeks.filter((week) => Number.isInteger(week) && week >= 1)),
  ).sort((left, right) => left - right);
  if (unique.length === 0) return '';
  const ranges: string[] = [];
  let start = unique[0];
  let previous = unique[0];
  for (let index = 1; index < unique.length; index += 1) {
    const current = unique[index];
    if (current === previous + 1) {
      previous = current;
      continue;
    }
    ranges.push(start === previous ? String(start) : `${start}-${previous}`);
    start = current;
    previous = current;
  }
  ranges.push(start === previous ? String(start) : `${start}-${previous}`);
  return `第 ${ranges.join('、')} 周`;
}

export function parseBeijingDeadline(deadline: string): ParsedDeadline | null {
  if (typeof deadline !== 'string') return null;
  const raw = deadline.trim();
  if (!raw) return null;
  if (isValidIsoDate(raw)) return { date: raw, time: '', label: raw };
  const match = DEADLINE_PATTERN.exec(raw);
  if (!match) return null;
  const date = `${match[1]}-${match[2]}-${match[3]}`;
  if (!isValidIsoDate(date)) return null;
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] ? Number(match[6]) : 0;
  if (hour > 23 || minute > 59 || second > 59) return null;
  const time = `${match[4]}:${match[5]}`;
  return { date, time, label: `${date} ${time}` };
}

export function normalizeTimetable(value: unknown): TimetableData {
  const source = isRecord(value) ? value : {};
  const semester = asText(source.semester).trim();
  const firstMondayRaw = asText(source.firstMonday).trim();
  const firstMonday = isMondayIso(firstMondayRaw) ? firstMondayRaw : '';
  const importedAt = asText(source.importedAt).trim();

  const courses: TimetableCourse[] = [];
  const rawCourses = Array.isArray(source.courses) ? source.courses : [];
  for (const raw of rawCourses) {
    if (!isRecord(raw)) continue;
    const course = asText(raw.course).trim();
    if (!course) continue;
    const dayOfWeek = parseInteger(raw.dayOfWeek);
    if (dayOfWeek === null || dayOfWeek < 0 || dayOfWeek > 6) continue;
    const periodStart = parseInteger(raw.periodStart);
    const periodEnd = parseInteger(raw.periodEnd);
    if (
      periodStart === null ||
      periodEnd === null ||
      periodStart < 1 ||
      periodEnd < periodStart ||
      periodEnd > 24
    ) {
      continue;
    }
    const weekSet = new Set<number>();
    const rawWeeks = Array.isArray(raw.weeks) ? raw.weeks : [];
    for (const item of rawWeeks) {
      const week = parseInteger(item);
      if (week !== null && week >= 1 && week <= 60) weekSet.add(week);
    }
    if (weekSet.size === 0) continue;
    const weeks = Array.from(weekSet).sort((left, right) => left - right);
    courses.push({
      course,
      teacher: asText(raw.teacher).trim(),
      teacherTitle: asText(raw.teacherTitle).trim(),
      dayOfWeek,
      weekdayLabel: asText(raw.weekdayLabel).trim() || WEEKDAY_LABELS[dayOfWeek],
      periodStart,
      periodEnd,
      periodText: asText(raw.periodText).trim() || `${periodStart}-${periodEnd}`,
      weeks,
      weekText: asText(raw.weekText).trim(),
      location: asText(raw.location).trim(),
      rawText: asText(raw.rawText),
    });
  }

  const remarks: string[] = [];
  const rawRemarks = Array.isArray(source.remarks) ? source.remarks : [];
  for (const item of rawRemarks) {
    const text =
      typeof item === 'string'
        ? item.trim()
        : isRecord(item)
          ? asText(item.content).trim()
          : '';
    if (text) remarks.push(text);
  }

  let changes: TimetableChange[] | undefined;
  if (Array.isArray(source.changes)) {
    changes = [];
    for (const raw of source.changes) {
      if (!isRecord(raw)) continue;
      const course = asText(raw.course).trim();
      const date = asText(raw.date).trim();
      const start = parseInteger(raw.start);
      const end = parseInteger(raw.end);
      if (
        !course ||
        !isValidIsoDate(date) ||
        start === null ||
        end === null ||
        start < 1 ||
        end > MAX_PERIOD_COUNT ||
        start > end ||
        typeof raw.cancel !== 'boolean'
      ) {
        continue;
      }
      const change: TimetableChange = {
        course,
        date,
        start,
        end,
        cancel: raw.cancel,
      };
      const sources = normalizeSources(raw.sources);
      if (sources !== undefined) change.sources = sources;
      changes.push(change);
    }
  }

  return {
    semester,
    firstMonday,
    importedAt,
    courses,
    remarks,
    ...(changes !== undefined ? { changes } : {}),
  };
}

export function normalizeAcademicTasks(value: unknown): CalendarTask[] {
  const list = Array.isArray(value)
    ? value
    : isRecord(value) && Array.isArray(value.tasks)
      ? value.tasks
      : [];
  const tasks: CalendarTask[] = [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    const id = asText(item.id).trim();
    const version = parseInteger(item.version);
    if (!id || version === null || version < 1) continue;
    const kindValue = asText(item.kind).trim();
    const kind: AcademicTaskKind =
      kindValue === 'homework' ||
      kindValue === 'exam' ||
      kindValue === 'lab' ||
      kindValue === 'change' ||
      kindValue === 'other'
        ? kindValue
        : 'other';
    const title = asText(item.title).trim();
    const course = asText(item.course).trim();
    if (!title && !course) continue;
    const task: CalendarTask = {
      id,
      version,
      kind,
      course,
      title,
      deadline: asText(item.deadline).trim(),
      location: asText(item.location).trim(),
      requirements: asText(item.requirements).trim(),
    };
    if (typeof item.done === 'boolean') task.done = item.done;
    const sources = normalizeSources(item.sources);
    if (sources !== undefined) task.sources = sources;
    if (isRecord(item.slot)) {
      const slotDate = asText(item.slot.date).trim();
      const slotStart = parseInteger(item.slot.start);
      const slotEnd = parseInteger(item.slot.end);
      if (
        isValidIsoDate(slotDate) &&
        slotStart !== null &&
        slotEnd !== null &&
        slotStart >= 1 &&
        slotEnd <= MAX_PERIOD_COUNT &&
        slotStart <= slotEnd
      ) {
        task.slot = {
          date: slotDate,
          start: slotStart,
          end: slotEnd,
          replaces: asText(item.slot.replaces).trim(),
        };
      }
    }
    tasks.push(task);
  }
  return tasks;
}

export function changesForWeek(
  changes: TimetableChange[] | undefined,
  dates: string[],
): TimetableChange[] {
  if (!changes || changes.length === 0 || dates.length === 0) return [];
  const dateSet = new Set(dates);
  return changes
    .filter(
      (change) => dateSet.has(change.date) && (change.sources?.length ?? 0) > 0,
    )
    .sort(
      (left, right) =>
        left.date.localeCompare(right.date) ||
        left.start - right.start ||
        left.end - right.end ||
        left.course.localeCompare(right.course, 'zh-Hans-CN'),
    );
}

export function groupTasksByDate(tasks: CalendarTask[]): GroupedTasks {
  const byDate: Record<string, DatedTaskEntry[]> = {};
  const undated: CalendarTask[] = [];
  for (const task of tasks) {
    const deadline = parseBeijingDeadline(task.deadline);
    if (!deadline) {
      undated.push(task);
      continue;
    }
    if (!byDate[deadline.date]) byDate[deadline.date] = [];
    byDate[deadline.date].push({ task, deadline });
  }
  for (const date of Object.keys(byDate)) {
    byDate[date].sort((left, right) => {
      const timeCompare = left.deadline.time.localeCompare(right.deadline.time);
      if (timeCompare !== 0) return timeCompare;
      const leftTitle = left.task.title || left.task.course;
      const rightTitle = right.task.title || right.task.course;
      return (
        leftTitle.localeCompare(rightTitle, 'zh-Hans-CN') ||
        left.task.id.localeCompare(right.task.id)
      );
    });
  }
  undated.sort((left, right) => {
    const leftDeadline = left.deadline || '';
    const rightDeadline = right.deadline || '';
    return (
      leftDeadline.localeCompare(rightDeadline) ||
      left.id.localeCompare(right.id)
    );
  });
  return { byDate, undated };
}

export function isScheduledTask(task: CalendarTask): boolean {
  return isScheduledPlacement(task);
}

export function memoTasksFor(tasks: CalendarTask[]): CalendarTask[] {
  return tasks.filter((task) => !isScheduledPlacement(task));
}

export type MemoDeadlineStatus = 'overdue' | 'today' | 'upcoming' | 'undated';

export function beforeDate(task: Pick<CalendarTask, 'deadline' | 'requirements'>): boolean {
  const day = parseIsoDate(task.deadline);
  return Boolean(day && new RegExp(`(?:^|[^0-9])0?${day.month}月0?${day.day}日[）)]?前提交`).test(task.requirements));
}

export function memoDeadlineStatus(
  deadline: string,
  todayIso: string,
  before = false,
): MemoDeadlineStatus {
  const parsed = parseBeijingDeadline(deadline);
  if (!parsed) return 'undated';
  if (parsed.date < todayIso) return 'overdue';
  if (parsed.date === todayIso) return before ? 'overdue' : 'today';
  return 'upcoming';
}

export type DeadlineUrgency = 'overdue' | 'today' | 'soon' | 'upcoming' | 'undated';

export interface DeadlineDisplay {
  status: MemoDeadlineStatus;
  urgency: DeadlineUrgency;
  days: number | null;
  hasTime: boolean;
  dateTimeLabel: string;
  relativeLabel: string;
  before: boolean;
}

export const DEADLINE_SOON_DAYS = 3;

export function deadlineDisplay(
  deadline: string,
  todayIso: string,
  before = false,
  nowMs = Date.now(),
): DeadlineDisplay {
  const raw = typeof deadline === 'string' ? deadline.trim() : '';
  const parsed = parseBeijingDeadline(raw);
  if (!parsed) {
    return {
      status: 'undated',
      urgency: 'undated',
      days: null,
      hasTime: false,
      dateTimeLabel: raw,
      relativeLabel: '',
      before: false,
    };
  }
  const passed = parsed.time && parsed.date === todayIso && todayIso === beijingTodayIso(nowMs)
    && Date.parse(todayIso + 'T' + parsed.time + ':00+08:00') <= nowMs;
  const status = passed ? 'overdue' : memoDeadlineStatus(raw, todayIso, before);
  const targetMs = dateUtcMs(parsed.date);
  const todayMs = dateUtcMs(todayIso);
  const days =
    targetMs !== null && todayMs !== null
      ? Math.round((targetMs - todayMs) / DAY_MS)
      : null;
  const urgency: DeadlineUrgency =
    status === 'overdue'
      ? 'overdue'
      : status === 'today'
        ? 'today'
        : days !== null && days >= 1 && days <= DEADLINE_SOON_DAYS
          ? 'soon'
          : 'upcoming';
  const relativeLabel =
    status === 'overdue'
      ? days !== null && days < 0
        ? `已逾期 ${-days} 天`
        : '已逾期'
      : status === 'today'
        ? '今天'
        : days === 1
          ? '明天'
          : days !== null && days > 1
            ? `还剩 ${days} 天`
            : '';
  return {
    status,
    urgency,
    days,
    hasTime: Boolean(parsed.time),
    dateTimeLabel: parsed.label,
    relativeLabel,
    before,
  };
}

export function formatDeadlineLabel(
  display: DeadlineDisplay,
  kind: string = 'other',
): string {
  if (!display.dateTimeLabel) return '';
  if (display.status === 'undated') return display.dateTimeLabel;
  if (display.before) return `${display.dateTimeLabel} 前提交`;
  if (kind === 'exam' || kind === 'lab') return display.dateTimeLabel;
  return `${display.dateTimeLabel} ${display.hasTime ? '截止' : '当日截止'}`;
}

export function sortMemoTasks(tasks: CalendarTask[]): CalendarTask[] {
  return tasks.slice().sort((left, right) => {
    const leftDeadline = parseBeijingDeadline(left.deadline);
    const rightDeadline = parseBeijingDeadline(right.deadline);
    if (leftDeadline && rightDeadline) {
      const leftKey = `${leftDeadline.date} ${leftDeadline.time}`;
      const rightKey = `${rightDeadline.date} ${rightDeadline.time}`;
      if (leftKey !== rightKey) return leftKey.localeCompare(rightKey);
    } else if (leftDeadline) {
      return -1;
    } else if (rightDeadline) {
      return 1;
    } else {
      const leftRaw = left.deadline || '';
      const rightRaw = right.deadline || '';
      if (leftRaw !== rightRaw) return leftRaw.localeCompare(rightRaw);
    }
    const leftTitle = left.title || left.course;
    const rightTitle = right.title || right.course;
    return (
      leftTitle.localeCompare(rightTitle, 'zh-Hans-CN') ||
      left.id.localeCompare(right.id)
    );
  });
}

export function coursesForDate(
  courses: TimetableCourse[],
  dateIso: string,
  firstMonday: string,
): TimetableCourse[] {
  const ms = dateUtcMs(dateIso);
  if (ms === null) return [];
  const weekday = new Date(ms).getUTCDay();
  const weekNumber = weekNumberForDate(dateIso, firstMonday);
  if (weekNumber === null) return [];
  return courses
    .filter(
      (course) => course.dayOfWeek === weekday && course.weeks.includes(weekNumber),
    )
    .slice()
    .sort(
      (left, right) =>
        left.periodStart - right.periodStart ||
        left.periodEnd - right.periodEnd ||
        left.course.localeCompare(right.course, 'zh-Hans-CN'),
    );
}

export function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x1000;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

type DetailItem =
  | { kind: 'course'; course: TimetableCourse }
  | { kind: 'task'; task: CalendarTask }
  | { kind: 'remark'; content: string };

function SourceList({ sources }: { sources?: TaskSource[] }) {
  if (!sources || sources.length === 0) return null;
  return (
    <ul className="space-y-1.5">
      {sources.map((source, index) => (
        <li
          key={`${source.group}-${source.sentAt}-${index}`}
          className="rounded-lg border border-line-soft bg-[#f8f8fc] px-2.5 py-2"
        >
          <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-medium text-ink-soft">
            <span className="break-words">{source.group}</span>
            <span className="tabular-nums font-normal text-muted">
              {formatLocalDateTime(source.sentAt, true)}
            </span>
          </p>
          <details className="mt-1 text-[11.5px] text-ink-soft">
            <summary className="cursor-pointer select-none text-accent-strong">
              查看原文
            </summary>
            <p className="mt-1 whitespace-pre-wrap break-words leading-5">
              {source.text}
            </p>
          </details>
        </li>
      ))}
    </ul>
  );
}

export interface CalendarViewProps {
  qqNames?: string[];
  token: string;
  onBack: () => void;
  onReview: () => void;
  revision: number;
}

export function CalendarView({
  qqNames = [],
  token,
  onBack,
  onReview,
  revision,
}: CalendarViewProps) {
  const [timetable, setTimetable] = useState<TimetableData>(EMPTY_TIMETABLE);
  const [tasks, setTasks] = useState<CalendarTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [transfer, setTransfer] = useState<GroupNames>();
  const [preparing, setPreparing] = useState(false);

  async function prepareTransfer() {
    setPreparing(true);
    let wx: string[] = [];
    try {
      const response = await fetch(`/api/${encodeURIComponent(token)}/wechat/status`, {
        signal: AbortSignal.timeout(3500),
      });
      const status = response.ok && await response.json();
      if (status.ok && Array.isArray(status.syncedGroups)) {
        wx = cleanNames(status.syncedGroups.flatMap((g: { name?: string; id?: string }) =>
          g?.name && g.name !== g.id ? [g.name] : []));
      }
    } catch { /* The optional WeChat plugin may be offline. */ }
    const saved = await postAcademic<{imported: string[]}>(token, 'wechat-sources', { importedOnly: true });
    if (saved.ok) wx = cleanNames([...wx, ...saved.data.imported]);
    setTransfer({ wx, qq: cleanNames(qqNames) });
    setPreparing(false);
  }
  const [monday, setMonday] = useState<string>(() =>
    mondayOfWeekIso(beijingTodayIso()),
  );
  const [jumpDate, setJumpDate] = useState('');
  const [firstMondayInput, setFirstMondayInput] = useState('');
  const [showImport, setShowImport] = useState(false);
  const [importing, setImporting] = useState(false);
  const [detail, setDetail] = useState<DetailItem | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [completingId, setCompletingId] = useState<string | null>(null);
  const [unschedulingId, setUnschedulingId] = useState<string | null>(null);
  const [showCompleted, setShowCompleted] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const today = beijingTodayIso();
  useEffect(() => {
    if (!detail) return;
    const dismiss = (event: KeyboardEvent) => { if (event.key === 'Escape') setDetail(null); };
    window.addEventListener('keydown', dismiss);
    return () => window.removeEventListener('keydown', dismiss);
  }, [detail]);

  useEffect(() => {
    if (!token) {
      setTimetable(EMPTY_TIMETABLE);
      setTasks([]);
      setLoading(false);
      setLoadError('缺少本机访问令牌，无法读取课表与待办。');
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    setLoading(true);
    setLoadError(null);
    void (async () => {
      const [timetableResult, taskResult] = await Promise.all([
        postAcademic<unknown>(token, 'timetable', {}, controller.signal),
        postAcademic<{ tasks?: unknown }>(token, 'list', {}, controller.signal),
      ]);
      if (cancelled) return;
      const messages: string[] = [];
      if (timetableResult.ok) {
        const next = normalizeTimetable(timetableResult.data);
        setTimetable(next);
        setFirstMondayInput((current) =>
          current.trim() || next.firstMonday || '2026-09-07',
        );
      } else if (timetableResult.error !== '请求已取消') {
        messages.push(timetableErrorMessage(timetableResult.error));
      }
      if (taskResult.ok) {
        setTasks(normalizeAcademicTasks(taskResult.data));
      } else if (taskResult.error !== '请求已取消') {
        messages.push(timetableErrorMessage(taskResult.error));
      }
      setLoadError(
        messages.length > 0 ? Array.from(new Set(messages)).join('；') : null,
      );
      setLoading(false);
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [token, revision, reloadNonce]);

  const dates = useMemo(() => weekDatesFromMonday(monday), [monday]);
  const conflictDates = useMemo(() => {
    const weeks = new Set(timetable.courses.flatMap(c => c.weeks.map(w =>
      addDaysIso(timetable.firstMonday, (w - 1) * 7))));
    for (const task of tasks) {
      if (task.slot) weeks.add(mondayOfWeekIso(task.slot.date));
    }
    return [...weeks].filter(Boolean).sort().flatMap(week => {
      const entries = buildWeekGridEntries(weekDatesFromMonday(week), timetable.courses, tasks, timetable.firstMonday);
      return [...new Set(findWeekGridConflicts(entries).map(c => c.date))];
    });
  }, [timetable, tasks]);
  const otherConflicts = conflictDates.filter(date => date >= today && !dates.includes(date));
  const weekChanges = useMemo(
    () => changesForWeek(timetable.changes, dates),
    [timetable.changes, dates],
  );
  const memoTasks = useMemo(() => sortMemoTasks(memoTasksFor(tasks).filter(t => !(t.kind === 'lab' && t.deadline && t.deadline.slice(0,10) < today))), [tasks,today]);
  const visibleMemoTasks = useMemo(
    () => memoTasks.filter((task) => showCompleted || !task.done),
    [memoTasks, showCompleted],
  );
  const completedMemoCount = memoTasks.filter((task) => task.done).length;
  const overdueMemoCount = memoTasks.filter(
    (task) => !task.done && deadlineDisplay(task.deadline, today, beforeDate(task)).status === 'overdue',
  ).length;

  const weekNumber = weekNumberForDate(monday, timetable.firstMonday);
  const firstMondayInvalid =
    firstMondayInput.trim() !== '' && !isMondayIso(firstMondayInput.trim());
  const hasTimetable =
    timetable.courses.length > 0 ||
    Boolean(timetable.semester) ||
    Boolean(timetable.firstMonday);
  const detailTask = detail?.kind === 'task' ? detail.task : null;
  const detailDeadline = detailTask
    ? deadlineDisplay(detailTask.deadline, today, beforeDate(detailTask))
    : null;

  function goToday(): void {
    setMonday(mondayOfWeekIso(beijingTodayIso()));
    setJumpDate('');
    setActionError(null);
  }

  function shiftWeek(delta: number): void {
    setJumpDate('');
    setMonday((current) => addDaysIso(current, delta * 7) || current);
    setActionError(null);
  }

  function handleJumpDate(value: string): void {
    setJumpDate(value);
    if (!value) return;
    if (!isValidIsoDate(value)) {
      setActionError('请输入有效的日期。');
      return;
    }
    setMonday(mondayOfWeekIso(value));
    setActionError(null);
  }

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const input = event.currentTarget;
    const file = input.files?.[0] ?? null;
    input.value = '';
    setActionError(null);
    setNotice(null);
    if (!file) return;
    if (!/\.xls$/i.test(file.name)) {
      setActionError('请选择教务系统导出的 XLS（.xls）课表文件。');
      return;
    }
    if (file.size <= 0) {
      setActionError('所选课表文件为空。');
      return;
    }
    if (file.size > MAX_TIMETABLE_FILE_BYTES) {
      setActionError(
        `课表文件过大（上限 ${Math.floor(MAX_TIMETABLE_FILE_BYTES / 1024)} KB），请选择较小的 XLS 文件。`,
      );
      return;
    }
    const mondayValue = firstMondayInput.trim();
    if (!mondayValue) {
      setActionError('请先选择第一周周一日期。');
      return;
    }
    if (!isMondayIso(mondayValue)) {
      setActionError('第一周日期必须是星期一，请重新选择。');
      return;
    }
    if (!token) {
      setActionError('缺少本机访问令牌，无法导入课表。');
      return;
    }
    setImporting(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const xlsBase64 = bytesToBase64(bytes);
      const result = await postAcademic<TimetableData>(
        token,
        'import-timetable',
        {
          xlsBase64,
          firstMonday: mondayValue,
        },
      );
      if (!result.ok) {
        setActionError(timetableErrorMessage(result.error));
        return;
      }
      const next = normalizeTimetable(result.data);
      setTimetable(next);
      setFirstMondayInput(next.firstMonday || mondayValue);
      setShowImport(false);
      setNotice(
        `已导入 ${next.semester || '课表'}，共 ${next.courses.length} 条排课记录${
          next.remarks.length > 0 ? `、${next.remarks.length} 条备注` : ''
        }。`,
      );
    } catch {
      setActionError('读取课表文件失败，请重新选择文件。');
    } finally {
      setImporting(false);
    }
  }

  async function handleToggleDone(task: CalendarTask, done: boolean): Promise<void> {
    if (!token) {
      setActionError('缺少本机访问令牌，无法更新待办。');
      return;
    }
    const taskId = Number(task.id);
    if (!Number.isFinite(taskId)) {
      setActionError('待办编号无效，无法更新完成状态。');
      return;
    }
    setActionError(null);
    setNotice(null);
    if (done && !window.confirm(`确定将「${task.title}」标为已完成吗？`)) return;
    setCompletingId(task.id);
    try {
      const result = await postAcademic<{ done?: unknown }>(token, 'complete', {
        taskId,
        done,
      });
      if (!result.ok) {
        setActionError(timetableErrorMessage(result.error));
        return;
      }
      const nextDone =
        isRecord(result.data) && typeof result.data.done === 'boolean'
          ? result.data.done
          : done;
      setTasks((current) =>
        current.map((item) =>
          item.id === task.id ? { ...item, done: nextDone } : item,
        ),
      );
      setDetail((current) =>
        current?.kind === 'task' && current.task.id === task.id
          ? { kind: 'task', task: { ...current.task, done: nextDone } }
          : current,
      );
    } finally {
      setCompletingId((current) => (current === task.id ? null : current));
    }
  }

  async function handleUnschedule(task: CalendarTask): Promise<void> {
    if (!task.slot) return;
    if (!token) {
      setActionError('缺少本机访问令牌，无法取消安排。');
      return;
    }
    const taskId = Number(task.id);
    if (!Number.isFinite(taskId)) {
      setActionError('待办编号无效，无法取消安排。');
      return;
    }
    const confirmed = window.confirm(
      `确认取消「${task.title || task.course || '该安排'}」的本次课表安排？原课程将恢复。`,
    );
    if (!confirmed) return;
    setActionError(null);
    setNotice(null);
    setUnschedulingId(task.id);
    try {
      const result = await postAcademic<Record<string, unknown>>(
        token,
        'unschedule',
        { taskId },
      );
      if (!result.ok) {
        setActionError(timetableErrorMessage(result.error));
        return;
      }
      setNotice('已取消本次安排，事务已移回备忘录。');
      setDetail(null);
      setReloadNonce((value) => value + 1);
    } finally {
      setUnschedulingId((current) => (current === task.id ? null : current));
    }
  }

  function handleExportMobile(): void {
    setActionError(null);
    setNotice(null);
    const error = mobileExportError(timetable);
    if (error) {
      setActionError(error);
      return;
    }
    try {
      const fileName = downloadMobileExport(timetable, tasks, new Date(), transfer);
      setNotice(`已导出 ${fileName}，请在手机端导入该 JSON 文件查看。`);
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : '导出到手机失败，请重试。',
      );
    }
  }

  return (
    <div className="scroll-area h-full min-h-0 min-w-0 overflow-y-auto bg-canvas">
      <header className="shrink-0 border-b border-line bg-panel/95 px-4 py-3 backdrop-blur">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-2">
            <button
              type="button"
              onClick={onBack}
              className="focus-ring mt-0.5 inline-flex items-center gap-1 rounded-lg border border-line bg-white px-2 py-1.5 text-xs font-medium text-ink-soft hover:bg-[#f5f5fa] lg:hidden"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              返回
            </button>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="flex items-center gap-1.5 text-[15px] font-semibold tracking-tight text-ink">
                  <Calendar className="h-4 w-4 text-accent" aria-hidden="true" />
                  课表与待办
                </h1>
                {loading ? (
                  <span className="inline-flex items-center gap-1 text-[11.5px] text-muted">
                    <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                    加载中…
                  </span>
                ) : null}
              </div>
              <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                <span>{formatWeekRange(monday)}</span>
                <span className="text-line">·</span>
                <span>
                  {timetable.semester
                    ? `${timetable.semester} 学期`
                    : '尚未导入课表'}
                </span>
                {weekNumber !== null ? (
                  <>
                    <span className="text-line">·</span>
                    <span className="font-medium text-accent-strong">
                      第 {weekNumber} 周
                    </span>
                  </>
                ) : timetable.firstMonday ? (
                  <>
                    <span className="text-line">·</span>
                    <span>所选日期不在学期周次内</span>
                  </>
                ) : null}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center rounded-lg border border-line bg-white p-0.5">
              <button
                type="button"
                aria-label="上一周"
                onClick={() => shiftWeek(-1)}
                className="focus-ring rounded-md p-1.5 text-ink-soft hover:bg-[#f5f5fa]"
              >
                <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={goToday}
                className="focus-ring rounded-md px-2.5 py-1 text-xs font-medium text-ink-soft hover:bg-[#f5f5fa]"
              >
                今天
              </button>
              <button
                type="button"
                aria-label="下一周"
                onClick={() => shiftWeek(1)}
                className="focus-ring rounded-md p-1.5 text-ink-soft hover:bg-[#f5f5fa]"
              >
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
            <label className="flex items-center gap-1.5 text-[11.5px] text-muted">
              <span>日期跳转</span>
              <input
                type="date"
                value={jumpDate}
                onChange={(event) => handleJumpDate(event.target.value)}
                aria-label="日期跳转"
                className="focus-ring rounded-lg border border-line bg-white px-2 py-1 text-xs text-ink outline-none"
              />
            </label>
            <button
              type="button"
              onClick={onReview}
              className="focus-ring inline-flex items-center gap-1 rounded-lg border border-line bg-white px-2.5 py-1.5 text-xs font-medium text-ink-soft hover:bg-[#f5f5fa]"
            >
              <ClipboardList className="h-3.5 w-3.5" aria-hidden="true" />
              分析结果
            </button>
            <WeChatHistory token={token} />
            <button
              type="button"
              onClick={prepareTransfer}
              disabled={preparing || loading || Boolean(loadError)}
              className="focus-ring inline-flex items-center gap-1 rounded-lg border border-accent-line bg-accent-soft px-2.5 py-1.5 text-xs font-medium text-accent-strong hover:bg-accent-soft/70 disabled:opacity-50"
            >
              <QrCode className="h-3.5 w-3.5" aria-hidden="true" />
              {preparing ? '整理群名…' : '导出到手机'}
            </button>
            {hasTimetable && <button type="button" className="focus-ring rounded-lg border border-line px-3 py-1.5 text-xs hover:bg-canvas"
              onClick={() => {setShowImport(!showImport); setActionError(null); setNotice(null);}}>
              {showImport ? '收起' : '更新课表'}
            </button>}
          </div>
        </div>
        <p className="mt-2 text-[11px] text-muted">
          在手机端扫码即可离线导入课表与待办，也可下载 JSON 文件。
        </p>
        {transfer && (
          <TransferQr groups={transfer} timetable={timetable} tasks={tasks} onClose={() => setTransfer(undefined)}
            onDownload={() => { setTransfer(undefined); handleExportMobile(); }} />
        )}

        {(!hasTimetable || showImport) && <div className="mt-3 flex flex-wrap items-end gap-2 rounded-xl bg-canvas px-3 py-2">
          <label className="block text-[11.5px] text-muted">
            <span className="mb-1 flex items-center gap-1">第一周周一日期</span>
            <input
              type="date"
              value={firstMondayInput}
              onChange={(event) => {
                setFirstMondayInput(event.target.value);
                setActionError(null);
              }}
              aria-label="第一周周一日期"
              className={cx(
                'focus-ring rounded-lg border bg-white px-2 py-1 text-xs text-ink outline-none',
                firstMondayInvalid ? 'border-danger' : 'border-line',
              )}
            />
          </label>
          <input
            ref={fileInputRef}
            type="file"
            accept=".xls,application/vnd.ms-excel"
            className="hidden"
            onChange={(event) => {
              void handleFileChange(event);
            }}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={importing || loading}
            className="primary-button focus-ring inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
          >
            {importing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {importing ? '导入中…' : '导入 XLS 课表'}
          </button>
          {firstMondayInvalid && <p className="text-xs text-danger">请选择星期一。</p>}
          {hasTimetable && <p className="py-1 text-xs text-muted">导入成功后替换现有课表，待办保留。</p>}
        </div>}

        {loadError ? (
          <div
            role="alert"
            className="mt-3 flex items-start justify-between gap-2 rounded-lg border border-[#f3d6dc] bg-danger-soft px-3 py-2 text-xs leading-5 text-danger"
          >
            <span className="flex items-start gap-1.5">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="break-words">{loadError}</span>
            </span>
            <button
              type="button"
              onClick={() => setReloadNonce((value) => value + 1)}
              className="focus-ring inline-flex shrink-0 items-center gap-1 rounded-md border border-[#f3d6dc] bg-white/70 px-2 py-1 text-[11.5px] font-medium text-danger hover:bg-white"
            >
              <RefreshCw className="h-3 w-3" aria-hidden="true" />
              重试
            </button>
          </div>
        ) : null}
        {actionError ? (
          <div
            role="alert"
            className="mt-3 flex items-start gap-1.5 rounded-lg border border-[#f3d6dc] bg-danger-soft px-3 py-2 text-xs leading-5 text-danger"
          >
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="break-words">{actionError}</span>
          </div>
        ) : null}
        {notice ? (
          <div
            role="status"
            className="mt-3 flex items-start gap-1.5 rounded-lg border border-[#cfe8dc] bg-good-soft px-3 py-2 text-xs leading-5 text-good"
          >
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="break-words">{notice}</span>
          </div>
        ) : null}
      </header>

      <div className="px-3 py-4">
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_260px]">
          <section aria-label="周课表" className="min-w-0">
            <LabIndex tasks={tasks} firstMonday={timetable.firstMonday} onJump={handleJumpDate} />
            <div className="mb-3 flex flex-wrap gap-4 px-1 text-xs font-medium">
              <span className="text-blue-700">● 课程</span>
              <span className="text-teal-700">● 实验课</span>
              <span className="text-violet-700">● 考试</span>
            </div>
            {otherConflicts.length > 0 && (
              <div className="mb-3 flex flex-wrap gap-2 rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger">
                其他周有时间冲突，点击核对
                {otherConflicts.map(date => <button key={date} type="button" className="underline"
                  onClick={() => handleJumpDate(date)}>{date}</button>)}
              </div>
            )}
            {weekChanges.length > 0 ? (
              <details className="mb-3 rounded-lg border border-line bg-panel px-3 py-2 text-xs">
                <summary className="cursor-pointer select-none font-medium text-ink-soft">
                  本周调课记录（{weekChanges.length}）
                </summary>
                <ul className="mt-2 space-y-2">
                  {weekChanges.map((change, index) => (
                    <li
                      key={`${change.date}-${change.start}-${change.course}-${index}`}
                      className="rounded-lg border border-line-soft bg-[#fafafc] px-2.5 py-2"
                    >
                      <p className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
                        <span
                          className={cx(
                            'rounded px-1.5 py-0.5 font-medium',
                            change.cancel
                              ? 'bg-danger-soft text-danger'
                              : 'bg-accent-soft text-accent-strong',
                          )}
                        >
                          {change.cancel ? '取消' : '调课'}
                        </span>
                        <span className="break-words font-semibold text-ink">
                          {change.course}
                        </span>
                        <span className="tabular-nums text-ink-soft">
                          {change.date} 第 {change.start}-{change.end} 节
                        </span>
                      </p>
                      <div className="mt-1.5">
                        <SourceList sources={change.sources} />
                      </div>
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
            <WeekGrid
              dates={dates}
              courses={timetable.courses}
              tasks={tasks}
              firstMonday={timetable.firstMonday}
              today={today}
              onCourseSelect={(course) => setDetail({ kind: 'course', course })}
              onTaskSelect={(task) => setDetail({ kind: 'task', task })}
            />
          </section>

          <aside aria-label="待办备忘录" className="min-w-0">
            <div className="rounded-xl border-2 border-[#e8c88f] bg-[#fffaf1] p-3 shadow-sm">
              <div className="mb-2 flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[#7d4a0d]">
                    <ClipboardList className="h-3.5 w-3.5" aria-hidden="true" />
                    待办备忘录
                  </h2>
                  <p className="mt-0.5 text-[11px] text-muted">
                    按截止时间升序排列，共 {memoTasks.length} 项 · 北京时间
                    {overdueMemoCount > 0 ? ` · 逾期 ${overdueMemoCount} 项` : ''}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowCompleted((value) => !value)}
                  className="focus-ring rounded-md border border-[#e8c88f] bg-white/80 px-2 py-1 text-[10.5px] font-medium text-[#7d4a0d] hover:bg-white"
                >
                  {showCompleted
                    ? '隐藏已完成'
                    : `查看已完成（${completedMemoCount}）`}
                </button>
              </div>

              {tasks.length === 0 && !loading ? (
                <button
                  type="button"
                  onClick={onReview}
                  className="focus-ring w-full rounded-lg border border-dashed border-[#e8c88f] bg-white/60 px-3 py-4 text-left text-xs text-[#7d4a0d] hover:bg-white"
                >
                  暂无待办，前往「待确认事务」确认后显示在这里 →
                </button>
              ) : visibleMemoTasks.length === 0 ? (
                <p className="rounded-lg border border-dashed border-[#e8c88f] bg-white/60 px-3 py-4 text-center text-[11.5px] text-muted">
                  {memoTasks.length === 0
                    ? '暂无未排课作业或待办'
                    : '全部待办已完成，可点击上方查看已完成'}
                </p>
              ) : (
                <ul className="space-y-2">
                  {visibleMemoTasks.map((task) => {
                    const deadline = deadlineDisplay(
                      task.deadline,
                      today,
                      beforeDate(task),
                    );
                    const status = deadline.status;
                    const urgency = deadline.urgency;
                    const deadlineLabel = formatDeadlineLabel(deadline, task.kind);
                    const relativeLabel =
                      status === 'undated' ? '无日期' : deadline.relativeLabel;
                    const kindStyle =
                      task.kind === 'lab'
                        ? 'bg-[#e4f8f2] text-[#0d6354]'
                        : task.kind === 'exam'
                          ? 'bg-[#f1eaff] text-[#512a9c]'
                          : 'bg-[#fff1df] text-[#914417]';
                    return (
                      <li
                        key={task.id}
                        className={cx(
                          'rounded-lg border bg-white/90 p-2 transition-colors',
                          urgency === 'overdue'
                            ? 'border-[#e79aa6] bg-[#fff8f9]'
                            : urgency === 'today'
                              ? 'border-[#e8a25b] bg-[#fffdf8]'
                              : urgency === 'soon'
                                ? 'border-[#f0c78f]'
                              : 'border-[#f1dfc7]',
                          task.done && 'opacity-70',
                        )}
                      >
                        <div className="flex items-start gap-2">
                          <input
                            type="checkbox"
                            checked={Boolean(task.done)}
                            disabled={completingId === task.id}
                            onChange={(event) => {
                              void handleToggleDone(task, event.target.checked);
                            }}
                            aria-label={`标记${task.title || task.course || '待办'}${
                              task.done ? '未完成' : '已完成'
                            }`}
                            className="mt-0.5 h-3.5 w-3.5 shrink-0 cursor-pointer accent-[#177d5b] disabled:cursor-not-allowed"
                          />
                          <button
                            type="button"
                            onClick={() => setDetail({ kind: 'task', task })}
                            className="focus-ring min-w-0 flex-1 text-left"
                          >
                            <p
                              className={cx(
                                'break-words text-xs font-semibold text-ink',
                                task.done && 'line-through',
                              )}
                            >
                              {task.title || task.course || '未命名待办'}
                            </p>
                            <p className="mt-1 flex flex-wrap items-center gap-1.5 text-[10.5px]">
                              <span
                                className={cx(
                                  'rounded px-1.5 py-0.5 font-medium',
                                  kindStyle,
                                )}
                              >
                                {TASK_KIND_LABELS[task.kind]}
                              </span>
                              {relativeLabel ? (
                                <span
                                  className={cx(
                                    'rounded px-1.5 py-0.5 font-medium',
                                    urgency === 'overdue'
                                      ? 'bg-danger-soft text-danger'
                                      : urgency === 'today' || urgency === 'soon'
                                        ? 'bg-[#fff1df] text-[#914417]'
                                        : 'bg-[#f1f2f7] text-ink-soft',
                                  )}
                                >
                                  {relativeLabel}
                                </span>
                              ) : null}
                              <span
                                className={cx(
                                  'text-xs font-semibold tabular-nums',
                                  urgency === 'overdue'
                                    ? 'text-danger'
                                    : urgency === 'today' || urgency === 'soon'
                                      ? 'text-[#914417]'
                                      : 'text-muted',
                                )}
                              >
                                {deadlineLabel ||
                                  task.deadline ||
                                  (task.kind === 'exam' ? '考试时间未设置' : '截止：未设置')}
                              </span>
                            </p>
                            {task.course ? (
                              <p className="mt-1 break-words text-[10.5px] text-ink-soft">
                                {task.course}
                              </p>
                            ) : null}
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </aside>
        </div>

        {timetable.remarks.length > 0 ? (
          <section
            aria-label="无节次实践课与备注"
            className="mt-5 rounded-xl border border-line bg-panel p-3"
          >
            <div className="mb-2">
              <h2 className="flex items-center gap-1.5 text-[12px] font-semibold text-ink">
                <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                实践课与备注
              </h2>
              <p className="mt-0.5 text-[11.5px] text-muted">
                教务表中未注明节次。
              </p>
            </div>
            <ul className="grid gap-2 sm:grid-cols-2">
              {timetable.remarks.map((remark, index) => (
                <li key={`${index}-${remark.slice(0, 12)}`}>
                  <button
                    type="button"
                    onClick={() => setDetail({ kind: 'remark', content: remark })}
                    className="focus-ring block w-full whitespace-pre-wrap break-words rounded-lg border border-line-soft bg-[#f8f8fc] px-3 py-2 text-left text-xs leading-5 text-ink-soft hover:border-accent-line hover:bg-accent-soft/40"
                  >
                    {remark}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>

      {detail ? (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-ink/20 backdrop-blur-[1px]"
          role="presentation"
          onClick={() => setDetail(null)}
        >
          <aside
            role="dialog"
            aria-modal="true"
            aria-label="详情"
            className="detail-enter flex h-full w-full max-w-sm flex-col border-l border-line bg-panel shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
              <h2 className="flex items-center gap-1.5 text-[12.5px] font-semibold text-ink">
                {detail.kind === 'course' ? (
                  <BookOpen className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                ) : detail.kind === 'task' ? (
                  <ClipboardList className="h-3.5 w-3.5 text-warn" aria-hidden="true" />
                ) : (
                  <Calendar className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                )}
                {detail.kind === 'course'
                  ? '课程详情'
                  : detail.kind === 'task'
                    ? '已确认待办详情'
                    : '备注详情'}
              </h2>
              <button
                type="button"
                onClick={() => setDetail(null)}
                aria-label="关闭详情"
                className="focus-ring rounded-lg border border-line bg-white p-1 text-ink-soft hover:bg-[#f5f5fa]"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </header>
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto scroll-area px-4 py-4">
              {detail.kind === 'course' ? (
                <>
                  <div>
                    <p className="text-[11.5px] text-muted">课程</p>
                    <p className="mt-0.5 text-[14px] font-semibold text-ink">
                      {detail.course.course}
                    </p>
                    <p className="mt-1 text-xs text-ink-soft">
                      {detail.course.weekdayLabel} · {detail.course.periodText} 节
                    </p>
                  </div>
                  <dl className="space-y-2 text-xs">
                    <div>
                      <dt className="text-[11.5px] text-muted">教师</dt>
                      <dd className="mt-0.5 text-ink-soft">
                        {detail.course.teacher
                          ? `${detail.course.teacher}${
                              detail.course.teacherTitle
                                ? `（${detail.course.teacherTitle}）`
                                : ''
                            }`
                          : '未填写'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11.5px] text-muted">地点</dt>
                      <dd className="mt-0.5 flex items-center gap-1 text-ink-soft">
                        <MapPin className="h-3 w-3 text-muted" aria-hidden="true" />
                        {detail.course.location || '未填写'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11.5px] text-muted">周次</dt>
                      <dd className="mt-0.5 text-ink-soft">
                        {formatWeekList(detail.course.weeks)}
                        {detail.course.weekText
                          ? `（${detail.course.weekText}）`
                          : ''}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11.5px] text-muted">上课时间</dt>
                      <dd className="mt-0.5 flex items-center gap-1 text-ink-soft">
                        <Clock className="h-3 w-3 text-muted" aria-hidden="true" />
                        {detail.course.weekdayLabel} 第 {detail.course.periodStart}-
                        {detail.course.periodEnd} 节
                      </dd>
                    </div>
                  </dl>
                </>
              ) : null}
              {detailTask ? (
                <>
                  <div>
                    <p className="text-[11.5px] text-muted">
                      已确认待办 · {TASK_KIND_LABELS[detailTask.kind]}
                    </p>
                    <p className="mt-0.5 text-[14px] font-semibold text-ink">
                      {detailTask.title || '未命名待办'}
                    </p>
                    {detailTask.course ? (
                      <p className="mt-1 text-xs text-ink-soft">
                        {detailTask.course}
                      </p>
                    ) : null}
                  </div>
                  <dl className="space-y-2 text-xs">
                    <div>
                      <dt className="text-[11.5px] text-muted">
                        {detailTask.slot ? '上课或考试时间（北京时间）' : '截止时间（北京时间）'}
                      </dt>
                      <dd className="mt-0.5 flex items-center gap-1 text-ink-soft">
                        <Clock className="h-3 w-3 text-muted" aria-hidden="true" />
                        {detailDeadline
                          ? formatDeadlineLabel(detailDeadline, detailTask.kind) ||
                            detailDeadline.dateTimeLabel ||
                            '未定日期'
                          : detailTask.deadline || '未定日期'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11.5px] text-muted">地点</dt>
                      <dd className="mt-0.5 flex items-center gap-1 text-ink-soft">
                        <MapPin className="h-3 w-3 text-muted" aria-hidden="true" />
                        {detailTask.location || '未填写'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11.5px] text-muted">要求</dt>
                      <dd className="mt-0.5 whitespace-pre-wrap break-words text-ink-soft">
                        {detailTask.requirements || '未填写'}
                      </dd>
                    </div>
                    {detailTask.slot ? (
                      <div>
                        <dt className="text-[11.5px] text-muted">课表安排</dt>
                        <dd className="mt-0.5 text-ink-soft">
                          {detailTask.slot.date} 第 {detailTask.slot.start}-
                          {detailTask.slot.end} 节
                          {detailTask.slot.replaces
                            ? `（替换 ${detailTask.slot.replaces}）`
                            : ''}
                        </dd>
                      </div>
                    ) : null}
                    {detailTask.sources && detailTask.sources.length > 0 ? (
                      <div>
                        <dt className="text-[11.5px] text-muted">来源</dt>
                        <dd className="mt-1">
                          <SourceList sources={detailTask.sources} />
                        </dd>
                      </div>
                    ) : null}
                  </dl>
                  <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-line-soft bg-[#fafafc] px-3 py-2 text-xs font-medium text-ink">
                    <input
                      type="checkbox"
                      checked={Boolean(detailTask.done)}
                      disabled={completingId === detailTask.id}
                      onChange={(event) => {
                        void handleToggleDone(detailTask, event.target.checked);
                      }}
                      className="h-3.5 w-3.5 accent-[#177d5b] disabled:cursor-not-allowed"
                    />
                    {detailTask.done ? '已完成' : '标记为已完成'}
                  </label>
                  {(detailTask.kind === 'lab' || detailTask.kind === 'exam') &&
                  detailTask.slot ? (
                    <button
                      type="button"
                      onClick={() => {
                        void handleUnschedule(detailTask);
                      }}
                      disabled={unschedulingId === detailTask.id}
                      className="focus-ring inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-[#f3d6dc] bg-danger-soft px-3 py-2 text-xs font-medium text-danger hover:bg-[#fbe4e8] disabled:opacity-50"
                    >
                      {unschedulingId === detailTask.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      取消本次安排
                    </button>
                  ) : null}
                </>
              ) : null}
              {detail.kind === 'remark' ? (
                <>
                  <p className="text-[11.5px] text-muted">
                    实践课与备注
                  </p>
                  <p className="whitespace-pre-wrap break-words rounded-lg border border-line-soft bg-[#f8f8fc] p-3 text-[11.5px] leading-6 text-ink-soft">
                    {detail.content}
                  </p>
                </>
              ) : null}
            </div>
          </aside>
        </div>
      ) : null}
    </div>
  );
}
