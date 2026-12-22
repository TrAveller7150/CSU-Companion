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
  Loader2,
  MapPin,
  RefreshCw,
  Upload,
  X,
} from 'lucide-react';
import { postAcademic } from './AcademicPanel';
import { cx } from '../lib/cx';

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

export type AcademicTaskKind = 'homework' | 'exam' | 'change' | 'other';

export const TASK_KIND_LABELS: Record<AcademicTaskKind, string> = {
  homework: '作业',
  exam: '考试',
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

  return { semester, firstMonday, importedAt, courses, remarks };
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
      kindValue === 'change' ||
      kindValue === 'other'
        ? kindValue
        : 'other';
    const title = asText(item.title).trim();
    const course = asText(item.course).trim();
    if (!title && !course) continue;
    tasks.push({
      id,
      version,
      kind,
      course,
      title,
      deadline: asText(item.deadline).trim(),
      location: asText(item.location).trim(),
      requirements: asText(item.requirements).trim(),
    });
  }
  return tasks;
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

export interface CalendarViewProps {
  token: string;
  onBack: () => void;
  onReview: () => void;
  revision: number;
}

export function CalendarView({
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
  const [monday, setMonday] = useState<string>(() =>
    mondayOfWeekIso(beijingTodayIso()),
  );
  const [jumpDate, setJumpDate] = useState('');
  const [firstMondayInput, setFirstMondayInput] = useState('');
  const [showImport, setShowImport] = useState(false);
  const [importing, setImporting] = useState(false);
  const [detail, setDetail] = useState<DetailItem | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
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

  const groupedTasks = useMemo(() => groupTasksByDate(tasks), [tasks]);
  const dates = useMemo(() => weekDatesFromMonday(monday), [monday]);
  const dayCoursesByDate = useMemo(() => {
    const map = new Map<string, TimetableCourse[]>();
    for (const date of dates) {
      map.set(date, coursesForDate(timetable.courses, date, timetable.firstMonday));
    }
    return map;
  }, [dates, timetable.courses, timetable.firstMonday]);

  const weekNumber = weekNumberForDate(monday, timetable.firstMonday);
  const weekTasks = dates.reduce((count, date) => count + (groupedTasks.byDate[date]?.length ?? 0), 0);
  const nextDue = Object.keys(groupedTasks.byDate).sort().find(date => date > dates[6]);
  const firstMondayInvalid =
    firstMondayInput.trim() !== '' && !isMondayIso(firstMondayInput.trim());
  const hasTimetable =
    timetable.courses.length > 0 ||
    Boolean(timetable.semester) ||
    Boolean(timetable.firstMonday);
  const detailTask = detail?.kind === 'task' ? detail.task : null;
  const detailDeadline = detailTask
    ? parseBeijingDeadline(detailTask.deadline)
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
              待确认事务
            </button>
            {hasTimetable && <button type="button" className="focus-ring rounded-lg border border-line px-3 py-1.5 text-xs hover:bg-canvas"
              onClick={() => {setShowImport(!showImport); setActionError(null); setNotice(null);}}>
              {showImport ? '收起' : '更新课表'}
            </button>}
          </div>
        </div>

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
        {!loading && !loadError && <div className="mb-3 flex flex-wrap items-center gap-2 px-1 text-xs text-ink-soft">
          <span className="rounded-md bg-[#fff1df] px-2 py-1 font-medium text-[#914417]">本周截止 {weekTasks} 项</span>
          {tasks.length === 0 && <button className="focus-ring text-accent-strong" onClick={onReview}>
            在「待确认事务」中确认后，待办会显示在这里 →
          </button>}
          {nextDue && <button className="focus-ring text-accent-strong" onClick={() => handleJumpDate(nextDue)}>
            查看后续待办 · {nextDue} →
          </button>}
        </div>}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-7">
          {dates.map((date) => {
            const dayCourses = dayCoursesByDate.get(date) ?? [];
            const dayTasks = groupedTasks.byDate[date] ?? [];
            const isToday = date === today;
            const weekend = isWeekendIso(date);
            const parsedDay = parseIsoDate(date);
            return (
              <section
                key={date}
                aria-label={`${date} ${weekdayLabelForIso(date)}`}
                className={cx(
                  'flex min-h-24 min-w-0 flex-col rounded-xl border p-2.5 sm:min-h-[180px] xl:min-h-[380px]',
                  isToday
                    ? 'border-accent-line bg-panel ring-1 ring-accent/30'
                    : 'border-line bg-panel',
                  weekend && !isToday ? 'bg-[#fafafc]' : '',
                )}
              >
                <header className="mb-2 flex items-center justify-between gap-2">
                  <div>
                    <p
                      className={cx(
                        'text-xs font-medium',
                        isToday
                          ? 'text-accent-strong'
                          : weekend
                            ? 'text-muted'
                            : 'text-ink-soft',
                      )}
                    >
                      {weekdayLabelForIso(date)}
                    </p>
                    <p
                      className={cx(
                        'text-[16px] font-semibold tabular-nums',
                        isToday
                          ? 'text-accent-strong'
                          : weekend
                            ? 'text-muted'
                            : 'text-ink',
                      )}
                    >
                      {parsedDay ? `${parsedDay.month}/${parsedDay.day}` : date}
                    </p>
                  </div>
                  {isToday ? (
                    <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[10px] font-medium text-accent-strong">
                      今天
                    </span>
                  ) : weekend ? (
                    <span className="text-[10px] text-muted">周末</span>
                  ) : null}
                </header>
                <div className="flex-1 space-y-2">
                  {dayCourses.length === 0 && dayTasks.length === 0 ? (
                    <p className="text-[11.5px] text-muted">无课程与待办</p>
                  ) : null}
                  {dayTasks.map(({ task, deadline }) => (
                    <button key={task.id} type="button" onClick={() => setDetail({ kind: 'task', task })}
                      className="focus-ring block w-full rounded-lg border-l-[3px] border-[#e48037] bg-[#fff1df] p-2 text-left text-[#914417] hover:bg-[#ffe8c9]">
                      <span className="block text-xs font-semibold tabular-nums">{deadline.time} 截止</span>
                      <span className="mt-1 block break-words font-semibold text-ink">{task.title || task.course}</span>
                      <span className="mt-1 block break-words text-xs">{task.course || TASK_KIND_LABELS[task.kind]}</span>
                    </button>
                  ))}
                  {dayCourses.map((course, index) => (
                    <button key={index} type="button" onClick={() => setDetail({ kind: 'course', course })}
                      className="focus-ring block w-full rounded-lg bg-[#f1f2fe] p-2 text-left transition-colors hover:bg-[#e6e7fe]">
                      <span className="block text-xs font-medium text-accent-strong">第 {course.periodText} 节</span>
                      <span className="mt-1 block break-words font-medium text-ink">{course.course}</span>
                      {course.location && <span className="mt-1 block break-words text-xs text-ink-soft">{course.location}</span>}
                    </button>
                  ))}
                </div>
              </section>
            );
          })}
        </div>

        {groupedTasks.undated.length > 0 && <section
          aria-label="未定日期待办"
          className="mt-5 rounded-xl border border-[#f1dfc7] bg-[#fffaf1] p-3"
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-1.5 text-[12px] font-semibold text-warn">
              <ClipboardList className="h-3.5 w-3.5" aria-hidden="true" />
              未定日期待办
            </h2>
            <span className="text-[11.5px] text-muted">
              {groupedTasks.undated.length} 项
            </span>
          </div>
            <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {groupedTasks.undated.map((task) => (
                <li key={task.id}>
                  <button
                    type="button"
                    onClick={() => setDetail({ kind: 'task', task })}
                    className="focus-ring w-full rounded-lg border border-[#f1dfc7] bg-white/80 px-2.5 py-2 text-left transition-colors hover:border-[#e4c28f] hover:bg-white"
                  >
                    <p className="truncate text-[11.5px] font-semibold text-ink">
                      {task.title || task.course || '未命名待办'}
                    </p>
                    <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[10px] text-muted">
                      <span className="font-medium text-warn">
                        {TASK_KIND_LABELS[task.kind]}
                      </span>
                      {task.course ? <span>· {task.course}</span> : null}
                      <span>· 截止：{task.deadline || '未设置'}</span>
                    </p>
                  </button>
                </li>
              ))}
            </ul>
        </section>}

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
                        截止时间（北京时间）
                      </dt>
                      <dd className="mt-0.5 flex items-center gap-1 text-ink-soft">
                        <Clock className="h-3 w-3 text-muted" aria-hidden="true" />
                        {detailDeadline
                          ? detailDeadline.label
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
                  </dl>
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
