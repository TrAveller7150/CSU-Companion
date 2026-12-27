export const MAX_PERIOD_COUNT = 12;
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
  imageId?: string;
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

export const EMPTY_TIMETABLE: TimetableData = {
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
  calendar_unavailable: '未能核对校历，请手动选择第 1 周周一后重新导入。',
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

export function isRecord(value: unknown): value is Record<string, unknown> {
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
    sources.push({ group, sentAt, text, ...(typeof item.imageId==='string' && {imageId:item.imageId}) });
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

export function isScheduledPlacement(task: CalendarTask): boolean {
  if (!task || (task.kind !== 'lab' && task.kind !== 'exam')) return false;
  const slot = task.slot;
  if (!slot) return false;
  if (!isValidIsoDate(slot.date)) return false;
  if (
    !Number.isInteger(slot.start) ||
    !Number.isInteger(slot.end) ||
    slot.start < 1 ||
    slot.end > MAX_PERIOD_COUNT ||
    slot.start > slot.end
  ) {
    return false;
  }
  return true;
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
