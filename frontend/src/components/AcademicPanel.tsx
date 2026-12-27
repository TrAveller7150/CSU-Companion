import { useEffect, useRef, useState } from 'react';
import {
  Check,
  History,
  Loader2,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import { formatLocalDateTime } from '../lib/format';
import { cx } from '../lib/cx';

type DraftKind = 'homework' | 'exam' | 'lab' | 'change' | 'other';
type DraftField = keyof AcademicDraft;
type TargetMode = 'new' | 'existing';

interface AcademicDraft {
  kind: DraftKind;
  course: string;
  title: string;
  deadline: string;
  location: string;
  requirements: string;
}

interface AcademicSlot {
  date: string;
  start: number;
  end: number;
  replaces: string;
}

interface AcademicTask extends AcademicDraft {
  id: string;
  version: number;
  groupAlias: string;
  accountAlias: string;
}

interface AcademicMessagePayload {
  id: string;
  text: string;
  sentAt: number;
  groupAlias: string;
  accountAlias: string;
}

interface SaveBody {
  facts?: Record<string,string>;
  message: AcademicMessagePayload;
  draft: AcademicDraft;
  taskId?: string;
  version?: number;
  fields: DraftField[];
  slot?: AcademicSlot;
}

export interface Review {
  facts?: Record<string,string>;
  question?: string;
  quick?: boolean;
  awaitingTime?: boolean;
  replacement?: { label: string };
  delegate?: boolean;
  updateDeadline?: boolean;
  key: number;
  message: AcademicMessagePayload;
  draft: AcademicDraft;
  matches: unknown[];
  slot?: AcademicSlot;
}

interface HistorySourceView {
  text: string;
  sentAt: string;
  groupAlias: string;
  accountAlias: string;
  messageId: string;
}

interface HistoryItemView {
  heading: string;
  time: string;
  summary: string;
  extra: string;
  fields: string[];
  source: HistorySourceView | null;
  raw: string | null;
}

type ApiResult<T> = { ok: true; data: T } | { ok: false; error: string };

const DRAFT_FIELDS: readonly DraftField[] = [
  'kind',
  'course',
  'title',
  'deadline',
  'location',
  'requirements',
];
const FIELD_LABELS: Record<DraftField, string> = {
  kind: '类型',
  course: '课程',
  title: '标题',
  deadline: '截止时间',
  location: '地点',
  requirements: '要求',
};
const KIND_LABELS: Record<DraftKind, string> = {
  homework: '作业',
  exam: '考试',
  lab: '实验课',
  change: '变动',
  other: '其他',
};
const KIND_OPTIONS: readonly DraftKind[] = ['homework', 'exam', 'lab', 'change', 'other'];
const PERIOD_OPTIONS = Array.from({ length: 12 }, (_, index) => index + 1);
const MAJOR_PERIOD_TIMES = [
  { label: '第1大节', time: '08:00–09:40' },
  { label: '第2大节', time: '10:00–11:40' },
  { label: '第3大节', time: '14:00–15:40' },
  { label: '第4大节', time: '16:00–17:40' },
  { label: '第5大节', time: '19:00–20:40' },
] as const;
const INPUT_CLASS =
  'focus-ring w-full rounded-lg border border-line bg-white px-2.5 py-1.5 text-[11.5px] text-ink outline-none transition-colors placeholder:text-muted/70 focus:border-accent-line';
const ACADEMIC_ERROR_MESSAGES: Record<string, string> = {
  answer_unclear: '还不能确定你的意思。可以回答“我符合”“不需要”，或补充日期和节次。未修改任何安排。',
  review_conflict: '这条通知涉及变更，请通过手动修正确认要更新的安排。',
  invalid_message: '消息格式无效，无法提取或保存。',
  invalid_draft: '事务草稿格式无效。',
  invalid_deadline: '截止时间需为 YYYY-MM-DD 或 YYYY-MM-DD HH:MM。',
  invalid_slot: '排课信息无效，请检查日期、起止小节（1–12）及先后顺序。',
  invalid_replacement: '被替换的原课选择无效，请重新选择或保留原课。',
  ocr_failed: '截图识别失败，请更换截图或重试。',
  ocr_timeout: '识别超过 30 秒，已停止本次识别。请裁剪截图后重试或直接输入文字。',
  ocr_busy: '正在识别其他图片，请稍后重试。',
  ocr_unavailable: '截图识别服务不可用，请稍后重试。',
  empty_text: '识别文本不能为空，请先填写或编辑内容。',
  model_auth: '模型服务拒绝了密钥，请检查 API Key 和访问权限。',
  model_required: '请先选择并验证分析模型。',
  invalid_fields: '更新字段无效。',
  fields_required: '请至少勾选一个要更新的字段。',
  missing_course_or_title: '课程和标题不能为空。',
  duplicate_task: '同群已有相同任务。若是变更，请选择“更新已有任务”并勾选需要修改的字段。',
  screenshot_duplicate: '这项作业已在待办中，未重复添加。请在课表与待办中查看。',
  task_not_found: '未找到对应任务，请刷新任务列表。',
  invalid_task_id: '任务 ID 无效。',
  version_required: '更新任务需要版本号，请刷新后重试。',
  version_conflict: '任务已被更新，请刷新后重试。',
  source_mismatch: '当前消息来源与目标任务不一致，不能更新。',
  duplicate_evidence: '该消息已作为此任务的证据使用过。',
  stale_evidence: '这条消息早于任务最新证据，不能用于回滚。',
  batch_busy: '提取进行中，请完成后再试。',
  config_unavailable: '无法读取模型配置，请重新保存。',
  consent_required: '请先授权发送消息给所选模型。',
  invalid_config: '模型配置格式无效。',
  invalid_base_url: 'API 地址无效，请输入 http:// 或 https:// 地址。',
  https_required: '远程模型地址必须使用 https://；本地 http 仅限回环地址。',
  invalid_api_key: 'API Key 格式无效。',
  local_model_unavailable:
    '请在「模型与 API Key」配置模型。',
  model_network:
    '无法连接模型服务，请检查网络和接口地址。',
  model_http: '模型服务请求失败，请检查模型名称、账户余额和调用限制。',
  model_redirect: '模型服务尝试重定向，已拒绝。',
  model_bad_response: '模型响应格式无效。',
  model_invalid: '模型返回的提取结果格式无效。',
  invalid_content_type: '请求内容必须为 JSON。',
  invalid_json: '请求内容不是有效的 JSON 对象。',
  payload_too_large: '当前消息过长，无法提交提取。',
  method_not_allowed: '接口请求方式无效。',
  storage_error: '本机事务数据库读写失败。',
  internal_error: '服务内部错误，请稍后重试。',
};

export function academicErrorMessage(code: string): string {
  return ACADEMIC_ERROR_MESSAGES[code] ?? code;
}

const SOURCE_NEST_KEYS = [
  'message',
  'source',
  'evidence',
  'sourceMessage',
  'sourceEvidence',
  'messageSnapshot',
] as const;
const SOURCE_TEXT_KEYS = [
  'text',
  'messageText',
  'sourceText',
  'content',
  'excerpt',
  'evidence',
  'evidenceText',
  'body',
] as const;
const SOURCE_TIME_KEYS = ['sentAt', 'sourceSentAt', 'messageSentAt', 'originalSentAt'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function isDraftKind(value: unknown): value is DraftKind {
  return (
    value === 'homework' ||
    value === 'exam' ||
    value === 'lab' ||
    value === 'change' ||
    value === 'other'
  );
}

function normalizeDraft(value: unknown): AcademicDraft | null {
  if (!isRecord(value)) return null;
  return {
    kind: isDraftKind(value.kind) ? value.kind : 'other',
    course: asText(value.course),
    title: asText(value.title),
    deadline: asText(value.deadline),
    location: asText(value.location),
    requirements: asText(value.requirements),
  };
}

function parseYmd(value: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

function ymdToDayNumber(value: string): number | null {
  const parsed = parseYmd(value);
  if (!parsed) return null;
  return Date.UTC(parsed.year, parsed.month - 1, parsed.day) / 86400000;
}

function isValidYmd(value: string): boolean {
  return parseYmd(value) !== null;
}

function isValidDeadline(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  const match = /^(\d{4}-\d{2}-\d{2})(?: (\d{2}):(\d{2}))?$/.exec(trimmed);
  if (!match || parseYmd(match[1]) === null) return false;
  if (match[2] !== undefined) {
    const hour = Number(match[2]);
    const minute = Number(match[3]);
    if (hour > 23 || minute > 59) return false;
  }
  return true;
}

function parsePeriodValue(value: string): number | null {
  if (!/^\d{1,2}$/.test(value)) return null;
  const parsed = Number(value);
  return parsed >= 1 && parsed <= 12 ? parsed : null;
}

function initialPeriodValue(value: unknown): string {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 12) {
    return String(value);
  }
  if (typeof value === 'string') {
    const parsed = parsePeriodValue(value);
    return parsed === null ? '' : String(parsed);
  }
  return '';
}

interface TimetableCourse {
  course: string;
  dayOfWeek: number;
  periodStart: number;
  periodEnd: number;
  weeks: number[];
}

interface TimetableData {
  firstMonday: string;
  courses: TimetableCourse[];
}

function normalizeTimetable(value: unknown): TimetableData | null {
  if (!isRecord(value)) return null;
  const firstMonday = typeof value.firstMonday === 'string' ? value.firstMonday : '';
  if (!isValidYmd(firstMonday)) return null;
  if (!Array.isArray(value.courses)) return null;
  const courses: TimetableCourse[] = [];
  for (const raw of value.courses) {
    if (!isRecord(raw)) continue;
    const course = asText(raw.course).trim();
    const dayOfWeek = raw.dayOfWeek;
    const periodStart = raw.periodStart;
    const periodEnd = raw.periodEnd;
    if (
      !course ||
      typeof dayOfWeek !== 'number' ||
      !Number.isInteger(dayOfWeek) ||
      dayOfWeek < 0 ||
      dayOfWeek > 6 ||
      typeof periodStart !== 'number' ||
      !Number.isInteger(periodStart) ||
      periodStart < 1 ||
      periodStart > 12 ||
      typeof periodEnd !== 'number' ||
      !Number.isInteger(periodEnd) ||
      periodEnd < 1 ||
      periodEnd > 12 ||
      periodEnd < periodStart
    ) {
      continue;
    }
    const weeks = Array.isArray(raw.weeks)
      ? raw.weeks.filter(
          (week): week is number =>
            typeof week === 'number' && Number.isInteger(week) && week > 0,
        )
      : [];
    courses.push({ course, dayOfWeek, periodStart, periodEnd, weeks });
  }
  return { firstMonday, courses };
}

function findReplacementCourses(
  timetable: TimetableData | null,
  date: string,
  start: number | null,
  end: number | null,
): TimetableCourse[] {
  if (!timetable || start === null || end === null || start > end) return [];
  const parsedDate = parseYmd(date);
  const selectedDay = ymdToDayNumber(date);
  const firstDay = ymdToDayNumber(timetable.firstMonday);
  if (!parsedDate || selectedDay === null || firstDay === null) return [];
  const offset = selectedDay - firstDay;
  if (offset < 0) return [];
  const week = Math.floor(offset / 7) + 1;
  const weekday = new Date(
    Date.UTC(parsedDate.year, parsedDate.month - 1, parsedDate.day),
  ).getUTCDay();
  const result: TimetableCourse[] = [];
  const seen = new Set<string>();
  for (const course of timetable.courses) {
    if (
      course.dayOfWeek !== weekday ||
      !course.weeks.includes(week) ||
      course.periodStart < start ||
      course.periodEnd > end ||
      seen.has(course.course)
    ) {
      continue;
    }
    seen.add(course.course);
    result.push(course);
  }
  return result;
}

function normalizeTask(value: unknown): AcademicTask | null {
  if (!isRecord(value)) return null;
  const id = asText(value.id);
  const version =
    typeof value.version === 'number' && Number.isFinite(value.version) ? value.version : null;
  if (!id || version === null) return null;
  const draft = normalizeDraft(value);
  if (!draft) return null;
  return {
    id,
    version,
    ...draft,
    groupAlias: asText(value.groupAlias),
    accountAlias: asText(value.accountAlias),
  };
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException || error instanceof Error) && error.name === 'AbortError'
  );
}

export async function postAcademic<T>(
  token: string,
  action: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<ApiResult<T>> {
  try {
    const response = await fetch(`/api/${encodeURIComponent(token)}/academic/${action}`, {
      method: 'POST',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      referrerPolicy: 'no-referrer',
      signal,
    });
    let payload: unknown;
    try {
      payload = await response.json();
    } catch (error) {
      if (isAbortError(error)) return { ok: false, error: '请求已取消' };
      return { ok: false, error: `响应解析失败（HTTP ${response.status}）` };
    }
    if (isRecord(payload) && typeof payload.error === 'string') {
      return { ok: false, error: academicErrorMessage(payload.error) };
    }
    if (isRecord(payload) && typeof payload.code === 'string') {
      const message =
        typeof payload.message === 'string' && payload.message.trim()
          ? payload.message
          : academicErrorMessage(payload.code);
      return { ok: false, error: message };
    }
    if (!response.ok) {
      return { ok: false, error: `请求失败（HTTP ${response.status}）` };
    }
    if (!isRecord(payload)) {
      return { ok: false, error: '响应格式无效' };
    }
    return { ok: true, data: payload as T };
  } catch (error) {
    if (isAbortError(error)) return { ok: false, error: '请求已取消' };
    return { ok: false, error: '请求失败，请检查服务连接' };
  }
}

function draftFieldValue(draft: AcademicDraft, field: DraftField): string {
  return field === 'kind' ? draft.kind : draft[field];
}

function taskFieldValue(task: AcademicTask, field: DraftField): string {
  return field === 'kind' ? task.kind : task[field];
}

function displayFieldValue(
  source: AcademicDraft,
  field: DraftField,
): string {
  if (field === 'kind') return KIND_LABELS[source.kind];
  return source[field];
}

function conflictFieldsBetween(draft: AcademicDraft, task: AcademicTask): DraftField[] {
  return DRAFT_FIELDS.filter(
    (field) => draftFieldValue(draft, field) !== taskFieldValue(task, field),
  );
}

function summarizeMatch(match: unknown, index: number): string {
  if (typeof match === 'string' && match.trim()) return match;
  if (isRecord(match)) {
    const source = isRecord(match.task) ? match.task : match;
    const title = findText([source], ['title', 'name']);
    const course = findText([source], ['course']);
    const deadline = findText([source], ['deadline']);
    const id = findText([source], ['id']);
    const label = [course, title].filter(Boolean).join(' · ') || id;
    if (label) return deadline ? `${label}（${deadline}）` : label;
  }
  return `匹配 ${index + 1}`;
}

function collectSourceRecords(root: Record<string, unknown>): Record<string, unknown>[] {
  const result: Record<string, unknown>[] = [];
  const queue: Record<string, unknown>[] = [root];
  const seen = new Set<Record<string, unknown>>();
  while (queue.length > 0 && result.length < 40) {
    const current = queue.shift();
    if (!current || seen.has(current)) continue;
    seen.add(current);
    result.push(current);
    for (const key of SOURCE_NEST_KEYS) {
      const value = current[key];
      const items = Array.isArray(value) ? value : [value];
      for (const item of items) {
        if (isRecord(item) && !seen.has(item)) queue.push(item);
      }
    }
  }
  return result;
}

function findText(
  records: Record<string, unknown>[],
  keys: readonly string[],
): string {
  for (const record of records) {
    for (const key of keys) {
      const value = record[key];
      if (typeof value === 'string' && value.trim() !== '') return value;
      if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    }
  }
  return '';
}

function formatTimeValue(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const seconds = value > 1e12 ? value / 1000 : value;
    const date = new Date(seconds * 1000);
    if (Number.isNaN(date.getTime())) return String(value);
    return formatLocalDateTime(seconds, true);
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const trimmed = value.trim();
    if (/^\d{10,13}$/.test(trimmed)) {
      const numeric = Number(trimmed);
      return formatTimeValue(numeric);
    }
    if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(trimmed)) {
      const parsed = Date.parse(
        trimmed.includes('T') ? trimmed : trimmed.replace(' ', 'T'),
      );
      if (!Number.isNaN(parsed)) return formatLocalDateTime(parsed / 1000, true);
    }
    return trimmed;
  }
  return '';
}

function findTime(
  records: Record<string, unknown>[],
  keys: readonly string[],
): string {
  for (const record of records) {
    for (const key of keys) {
      const formatted = formatTimeValue(record[key]);
      if (formatted) return formatted;
    }
  }
  return '';
}

function historyFieldLabel(field: string): string {
  return DRAFT_FIELDS.includes(field as DraftField)
    ? FIELD_LABELS[field as DraftField]
    : field;
}

function historyHeading(entry: Record<string, unknown>): string {
  const action = findText([entry], ['action', 'event', 'operation']);
  const lower = action.toLowerCase();
  let label = '已确认事务';
  if (lower) {
    if (lower.includes('create') || lower.includes('new') || lower.includes('insert')) {
      label = '新建事务';
    } else if (
      lower.includes('update') ||
      lower.includes('edit') ||
      lower.includes('patch') ||
      lower.includes('modify')
    ) {
      label = '更新事务';
    } else if (lower.includes('delete') || lower.includes('remove')) {
      label = '删除事务';
    } else if (lower.includes('confirm') || lower.includes('save')) {
      label = '确认保存';
    } else {
      label = action;
    }
  }
  const versionValue = entry.version ?? (isRecord(entry.task) ? entry.task.version : undefined);
  const versionText =
    typeof versionValue === 'number' && Number.isFinite(versionValue)
      ? `v${versionValue}`
      : '';
  return versionText ? `${label} · ${versionText}` : label;
}

function safeJson(value: unknown): string {
  try {
    const output = JSON.stringify(value, null, 2);
    return output ?? String(value);
  } catch {
    return String(value);
  }
}

function parseHistoryItem(entry: unknown, index: number): HistoryItemView {
  if (typeof entry === 'string') {
    return {
      heading: `记录 ${index + 1}`,
      time: '',
      summary: entry,
      extra: '',
      fields: [],
      source: null,
      raw: null,
    };
  }
  if (!isRecord(entry)) {
    return {
      heading: `记录 ${index + 1}`,
      time: '',
      summary: '',
      extra: '',
      fields: [],
      source: null,
      raw: safeJson(entry),
    };
  }

  const records = collectSourceRecords(entry);
  const heading = historyHeading(entry);
  const time = findTime(
    [entry],
    ['confirmedAt', 'createdAt', 'savedAt', 'updatedAt', 'timestamp', 'time'],
  );
  const fieldsRaw = entry.fields ?? entry.changedFields ?? entry.updatedFields;
  const fields = Array.isArray(fieldsRaw)
    ? fieldsRaw
        .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
        .map(historyFieldLabel)
    : [];
  const singleField = findText([entry], ['field']);
  if (singleField) {
    const label = historyFieldLabel(singleField);
    if (!fields.includes(label)) fields.push(label);
  }

  const taskRecord = isRecord(entry.task) ? entry.task : entry;
  const kindText = findText([taskRecord], ['kind']);
  const kindLabel = isDraftKind(kindText) ? KIND_LABELS[kindText] : '';
  let summary = [
    kindLabel,
    findText([taskRecord], ['course']),
    findText([taskRecord], ['title']),
  ]
    .filter(Boolean)
    .join(' · ');
  if (!summary && singleField) {
    const hasOld = Object.prototype.hasOwnProperty.call(entry, 'oldValue');
    const hasNew = Object.prototype.hasOwnProperty.call(entry, 'newValue');
    if (hasOld || hasNew) {
      const oldValue = asText(entry.oldValue);
      const newValue = asText(entry.newValue);
      summary = `${historyFieldLabel(singleField)}：${oldValue || '（空）'} → ${
        newValue || '（空）'
      }`;
    }
  }
  const extraParts: string[] = [];
  const deadline = findText([taskRecord], ['deadline']);
  const location = findText([taskRecord], ['location']);
  if (deadline) extraParts.push(`截止 ${deadline}`);
  if (location) extraParts.push(`地点 ${location}`);

  const text = findText(records, SOURCE_TEXT_KEYS);
  const sentAt = findTime(records, SOURCE_TIME_KEYS);
  const groupAlias = findText(records, ['groupAlias', 'sourceGroupAlias']);
  const accountAlias = findText(records, ['accountAlias', 'sourceAccountAlias']);
  let messageId = findText(records, ['messageId', 'sourceMessageId', 'msgId']);
  if (!messageId) {
    for (const record of records.slice(1)) {
      const id = asText(record.id);
      if (id) {
        messageId = id;
        break;
      }
    }
  }
  if (!messageId && text) {
    messageId = asText(entry.id);
  }

  const hasSource = Boolean(text || sentAt || groupAlias || accountAlias || messageId);
  const source: HistorySourceView | null = hasSource
    ? { text, sentAt, groupAlias, accountAlias, messageId }
    : null;
  const hasAction = Boolean(findText([entry], ['action', 'event', 'operation']));
  const recognized = Boolean(
    time || summary || extraParts.length > 0 || fields.length > 0 || source || hasAction,
  );

  return {
    heading,
    time,
    summary,
    extra: extraParts.join(' · '),
    fields,
    source,
    raw: recognized ? null : safeJson(entry),
  };
}

export function AcademicPanel({ item, token, onSaved }: {
  item: Review;
  token: string;
  onSaved: () => void;
}) {
  const { message, matches } = item;
  const initialSlot = item.slot;
  const [draft, setDraft] = useState<AcademicDraft | null>(item.draft);
  const [saving, setSaving] = useState(false);
  const [loadingTasks, setLoadingTasks] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [tasks, setTasks] = useState<AcademicTask[] | null>(null);
  const [targetMode, setTargetMode] = useState<TargetMode>('new');
  const [selectedTaskId, setSelectedTaskId] = useState('');
  const [checkedFields, setCheckedFields] = useState<DraftField[]>([]);
  const [confirmedTask, setConfirmedTask] = useState<AcademicTask | null>(null);
  const [history, setHistory] = useState<{ taskId: string; items: unknown[] } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [scheduleEnabled, setScheduleEnabled] = useState(Boolean(initialSlot));
  const [slotDate, setSlotDate] = useState(
    typeof initialSlot?.date === 'string' ? initialSlot.date : '',
  );
  const [slotStart, setSlotStart] = useState(initialPeriodValue(initialSlot?.start));
  const [slotEnd, setSlotEnd] = useState(initialPeriodValue(initialSlot?.end));
  const [slotReplaces, setSlotReplaces] = useState(
    typeof initialSlot?.replaces === 'string' ? initialSlot.replaces : '',
  );
  const [timetable, setTimetable] = useState<TimetableData | null>(null);
  const [loadingTimetable, setLoadingTimetable] = useState(false);
  const [timetableError, setTimetableError] = useState<string | null>(null);

  const aliveRef = useRef(true);
  const controllersRef = useRef<Set<AbortController>>(new Set());
  const tasksSeqRef = useRef(0);
  const saveSeqRef = useRef(0);
  const historySeqRef = useRef(0);
  const timetableSeqRef = useRef(0);

  const canScheduleNew =
    targetMode === 'new' && (draft?.kind === 'lab' || draft?.kind === 'exam');
  const scheduleActive = canScheduleNew && scheduleEnabled;
  const slotStartNumber = parsePeriodValue(slotStart);
  const slotEndNumber = parsePeriodValue(slotEnd);
  const slotFormValid =
    isValidYmd(slotDate) &&
    slotStartNumber !== null &&
    slotEndNumber !== null &&
    slotStartNumber <= slotEndNumber;
  const replacementCandidates = scheduleActive
    ? findReplacementCourses(timetable, slotDate, slotStartNumber, slotEndNumber)
    : [];

  useEffect(() => {
    aliveRef.current = true;
    const controllers = controllersRef.current;
    return () => {
      aliveRef.current = false;
      tasksSeqRef.current += 1;
      saveSeqRef.current += 1;
      historySeqRef.current += 1;
      timetableSeqRef.current += 1;
      controllers.forEach((controller) => controller.abort());
      controllers.clear();
    };
  }, []);

  useEffect(() => {
    if (timetable !== null) return;
    void loadTimetable();
  }, [scheduleActive, timetable, token]);

  function beginRequest(): { controller: AbortController; signal: AbortSignal } {
    const controller = new AbortController();
    controllersRef.current.add(controller);
    return { controller, signal: controller.signal };
  }

  function finishRequest(controller: AbortController): void {
    controllersRef.current.delete(controller);
  }

  function clearHistoryState(): void {
    historySeqRef.current += 1;
    setHistory(null);
    setLoadingHistory(false);
  }

  async function loadTasks(): Promise<void> {
    const seq = ++tasksSeqRef.current;
    const { controller, signal } = beginRequest();
    setLoadingTasks(true);
    setError(null);
    try {
      const result = await postAcademic<{ tasks: unknown }>(
        token,
        'list',
        { accountAlias: message.accountAlias },
        signal,
      );
      if (!aliveRef.current || tasksSeqRef.current !== seq) return;
      if (!result.ok) {
        setError(result.error);
        return;
      }
      if (!Array.isArray(result.data.tasks)) {
        setError('任务列表响应格式无效');
        return;
      }
      const nextTasks = result.data.tasks
        .map(normalizeTask)
        .filter((task): task is AcademicTask => task !== null)
        .filter(
          (task) =>
            task.accountAlias === message.accountAlias &&
            task.groupAlias === message.groupAlias,
        );
      setTasks(nextTasks);
      setSelectedTaskId((current) =>
        nextTasks.some((task) => task.id === current) ? current : '',
      );
    } finally {
      finishRequest(controller);
      if (aliveRef.current && tasksSeqRef.current === seq) setLoadingTasks(false);
    }
  }

  async function loadTimetable(): Promise<void> {
    const seq = ++timetableSeqRef.current;
    const { controller, signal } = beginRequest();
    setLoadingTimetable(true);
    setTimetableError(null);
    try {
      const result = await postAcademic<unknown>(token, 'timetable', {}, signal);
      if (!aliveRef.current || timetableSeqRef.current !== seq) return;
      if (!result.ok) {
        setTimetableError(result.error);
        return;
      }
      const normalized = normalizeTimetable(result.data);
      if (!normalized) {
        setTimetableError('课表响应格式无效');
        return;
      }
      setTimetable(normalized);
    } finally {
      finishRequest(controller);
      if (aliveRef.current && timetableSeqRef.current === seq) {
        setLoadingTimetable(false);
      }
    }
  }

  function chooseTargetMode(next: TargetMode): void {
    if (saving) return;
    setTargetMode(next);
    setSelectedTaskId('');
    setCheckedFields([]);
    setError(null);
    clearHistoryState();
    if (next === 'existing' && tasks === null && !loadingTasks) {
      void loadTasks();
    }
  }

  function selectTask(id: string): void {
    setSelectedTaskId(id);
    setCheckedFields([]);
    setError(null);
    clearHistoryState();
  }

  function toggleField(field: DraftField): void {
    setCheckedFields((current) =>
      current.includes(field)
        ? current.filter((item) => item !== field)
        : [...current, field],
    );
  }

  function updateDraftKind(value: DraftKind): void {
    setDraft((current) => (current ? { ...current, kind: value } : current));
  }

  function updateDraftText(
    field: 'course' | 'title' | 'deadline' | 'location' | 'requirements',
    value: string,
  ): void {
    setDraft((current) => (current ? { ...current, [field]: value } : current));
  }

  function toggleSchedule(enabled: boolean): void {
    setScheduleEnabled(enabled);
    setError(null);
  }

  function updateSlotDate(value: string): void {
    setSlotDate(value);
    setSlotReplaces('');
    setError(null);
  }

  function updateSlotPeriod(field: 'start' | 'end', value: string): void {
    if (field === 'start') setSlotStart(value);
    else setSlotEnd(value);
    setSlotReplaces('');
    setError(null);
  }

  function updateSlotReplaces(value: string): void {
    setSlotReplaces(value);
    setError(null);
  }

  async function handleSave(): Promise<void> {
    if (saving || !draft) return;
    setError(null);
    const task =
      targetMode === 'existing'
        ? (tasks?.find((item) => item.id === selectedTaskId) ?? null)
        : null;
    if (targetMode === 'existing' && !task) {
      setError('请选择要更新的已有任务');
      return;
    }
    const conflicts = task ? conflictFieldsBetween(draft, task) : [];
    const fields: DraftField[] = task
      ? checkedFields.filter((field) => conflicts.includes(field))
      : [...DRAFT_FIELDS];
    if (task && fields.length === 0) {
      setError('请至少勾选一个要更新的字段。');
      return;
    }
    if ((!task || fields.includes('deadline')) && !isValidDeadline(draft.deadline)) {
      setError(academicErrorMessage('invalid_deadline'));
      return;
    }
    let slot: AcademicSlot | undefined;
    if (targetMode === 'new' && scheduleActive) {
      if (loadingTimetable) {
        setError('正在读取课表，请稍候再保存。');
        return;
      }
      const start = parsePeriodValue(slotStart);
      const end = parsePeriodValue(slotEnd);
      if (!isValidYmd(slotDate) || start === null || end === null || start > end) {
        setError(academicErrorMessage('invalid_slot'));
        return;
      }
      if (
        slotReplaces &&
        !replacementCandidates.some((course) => course.course === slotReplaces)
      ) {
        setError(academicErrorMessage('invalid_replacement'));
        return;
      }
      slot = { date: slotDate.trim(), start, end, replaces: slotReplaces };
    }
    const body: SaveBody = {
      facts: item.facts,
      message,
      draft,
      fields,
    };
    if (slot) {
      body.slot = slot;
      if (draft.deadline.slice(0, 10) !== slot.date) body.draft = { ...draft, deadline: slot.date };
    }
    if (task) {
      body.taskId = task.id;
      body.version = task.version;
    }

    const seq = ++saveSeqRef.current;
    const { controller, signal } = beginRequest();
    setSaving(true);
    try {
      const result = await postAcademic<{ task: unknown }>(token, 'save', body, signal);
      if (!aliveRef.current || saveSeqRef.current !== seq) return;
      if (!result.ok) {
        setError(result.error);
        return;
      }
      const saved = normalizeTask(result.data.task);
      if (!saved) {
        setError('保存响应缺少有效任务');
        return;
      }
      setConfirmedTask(saved);
      setDraft(null);
      onSaved();
      setTasks((current) => {
        if (current === null) return [saved];
        const index = current.findIndex((item) => item.id === saved.id);
        if (index === -1) return [...current, saved];
        return current.map((item) => (item.id === saved.id ? saved : item));
      });
      setCheckedFields([]);
      clearHistoryState();
    } finally {
      finishRequest(controller);
      if (aliveRef.current && saveSeqRef.current === seq) setSaving(false);
    }
  }

  async function loadHistory(task: AcademicTask): Promise<void> {
    if (saving) return;
    const seq = ++historySeqRef.current;
    const { controller, signal } = beginRequest();
    setLoadingHistory(true);
    setError(null);
    setHistory(null);
    try {
      const result = await postAcademic<{ history: unknown }>(
        token,
        'history',
        { taskId: task.id, accountAlias: message.accountAlias },
        signal,
      );
      if (!aliveRef.current || historySeqRef.current !== seq) return;
      if (!result.ok) {
        setError(result.error);
        return;
      }
      if (!Array.isArray(result.data.history)) {
        setError('历史记录响应格式无效');
        return;
      }
      const historyItems = result.data.history.filter((item) => {
        if (!isRecord(item)) return true;
        const accountAlias = asText(item.accountAlias);
        const groupAlias = asText(item.groupAlias);
        return (
          (!accountAlias || accountAlias === message.accountAlias) &&
          (!groupAlias || groupAlias === message.groupAlias)
        );
      });
      setHistory({ taskId: task.id, items: historyItems });
    } finally {
      finishRequest(controller);
      if (aliveRef.current && historySeqRef.current === seq) setLoadingHistory(false);
    }
  }

  const selectedTask =
    targetMode === 'existing' && tasks
      ? (tasks.find((task) => task.id === selectedTaskId) ?? null)
      : null;
  const conflictFields =
    draft && selectedTask ? conflictFieldsBetween(draft, selectedTask) : [];
  const effectiveCheckedFields = checkedFields.filter((field) =>
    conflictFields.includes(field),
  );
  const historyTask = history
    ? (tasks?.find((task) => task.id === history.taskId) ??
      (confirmedTask?.id === history.taskId ? confirmedTask : null))
    : null;
  const historyTaskLabel = history
    ? historyTask
      ? `${historyTask.title || '未命名'}${historyTask.course ? ` · ${historyTask.course}` : ''}`
      : history.taskId
    : '';
  const canSave =
    draft !== null &&
    !saving &&
    !(scheduleActive && loadingTimetable) &&
    (targetMode === 'new' ||
      (selectedTask !== null && effectiveCheckedFields.length > 0));

  return (
    <div className="border-t border-line-soft px-4 py-3">
      {error ? (
        <div
          role="alert"
          className="mt-3 flex items-start gap-1.5 rounded-lg border border-[#f3d6dc] bg-danger-soft px-3 py-2 text-[11px] leading-5 text-danger"
        >
          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="break-words">{error}</span>
        </div>
      ) : null}

      {draft ? (
        <div className="mt-3 space-y-3">
          {matches.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] text-muted">
              <span>提取时匹配 {matches.length} 条：</span>
              {matches.slice(0, 3).map((match, index) => (
                <span
                  key={`${index}-${summarizeMatch(match, index)}`}
                  className="rounded-md border border-line bg-white px-1.5 py-0.5 text-ink-soft"
                >
                  {summarizeMatch(match, index)}
                </span>
              ))}
              {matches.length > 3 ? <span>等</span> : null}
            </div>
          ) : null}

          <section aria-label="事务草稿" className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[11px] font-semibold text-ink">事务草稿</h3>
              <span className="text-[10px] text-muted">可编辑检查</span>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <label className="block text-[10.5px] text-muted">
                <span className="mb-1 block">类型</span>
                <select
                  value={draft.kind}
                  onChange={(event) => {
                    if (isDraftKind(event.target.value)) {
                      updateDraftKind(event.target.value);
                    }
                  }}
                  className={INPUT_CLASS}
                >
                  {KIND_OPTIONS.map((kind) => (
                    <option key={kind} value={kind}>
                      {KIND_LABELS[kind]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-[10.5px] text-muted">
                <span className="mb-1 block">课程或事项类别</span>
                {timetable && <select className={INPUT_CLASS + ' mb-1'} aria-label="从课表选择课程" value=""
                  onChange={e => { if (e.target.value) updateDraftText('course', e.target.value); }}>
                  <option value="">从课表选择课程</option>
                  {[...new Set(timetable.courses.map(c => c.course))].sort().map(name =>
                    <option key={name} value={name}>{name}</option>)}
                </select>}
                <input
                  placeholder="非课程通知可填班级事务等"
                  value={draft.course}
                  onChange={(event) => updateDraftText('course', event.target.value)}
                  className={INPUT_CLASS}
                />
              </label>
              <label className="block text-[10.5px] text-muted sm:col-span-2">
                <span className="mb-1 block">标题</span>
                <input
                  value={draft.title}
                  onChange={(event) => updateDraftText('title', event.target.value)}
                  className={INPUT_CLASS}
                />
              </label>
              <label className="block text-[10.5px] text-muted">
                <span className="mb-1 block">截止时间</span>
                <input
                  value={draft.deadline}
                  onChange={(event) => updateDraftText('deadline', event.target.value)}
                  placeholder="YYYY-MM-DD 或 YYYY-MM-DD HH:MM"
                  className={INPUT_CLASS}
                />
              </label>
              <label className="block text-[10.5px] text-muted">
                <span className="mb-1 block">地点</span>
                <input
                  value={draft.location}
                  onChange={(event) => updateDraftText('location', event.target.value)}
                  className={INPUT_CLASS}
                />
              </label>
              <label className="block text-[10.5px] text-muted sm:col-span-2">
                <span className="mb-1 block">要求</span>
                <textarea
                  value={draft.requirements}
                  onChange={(event) =>
                    updateDraftText('requirements', event.target.value)
                  }
                  rows={2}
                  className={cx(INPUT_CLASS, 'resize-y')}
                />
              </label>
            </div>
          </section>

          <section aria-label="保存目标" className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[10.5px] text-muted">保存目标</span>
              <div
                role="group"
                aria-label="保存目标"
                className="inline-flex rounded-lg border border-line bg-white p-0.5"
              >
                <button
                  type="button"
                  aria-pressed={targetMode === 'new'}
                  onClick={() => chooseTargetMode('new')}
                  disabled={saving}
                  className={cx(
                    'focus-ring rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors disabled:opacity-50',
                    targetMode === 'new'
                      ? 'bg-accent-soft text-accent-strong'
                      : 'text-muted hover:text-ink',
                  )}
                >
                  新建任务
                </button>
                <button
                  type="button"
                  aria-pressed={targetMode === 'existing'}
                  onClick={() => chooseTargetMode('existing')}
                  disabled={saving}
                  className={cx(
                    'focus-ring rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors disabled:opacity-50',
                    targetMode === 'existing'
                      ? 'bg-accent-soft text-accent-strong'
                      : 'text-muted hover:text-ink',
                  )}
                >
                  更新已有任务
                </button>
              </div>
              {targetMode === 'existing' ? (
                <button
                  type="button"
                  onClick={() => void loadTasks()}
                  disabled={loadingTasks || saving}
                  className="focus-ring inline-flex items-center gap-1 rounded-lg border border-line bg-white px-2 py-1 text-[10.5px] font-medium text-ink-soft hover:bg-[#f5f5fa] disabled:opacity-50"
                >
                  <RefreshCw
                    className={cx('h-3 w-3', loadingTasks && 'animate-spin')}
                    aria-hidden="true"
                  />
                  {loadingTasks ? '加载中…' : '刷新任务'}
                </button>
              ) : null}
            </div>

            {targetMode === 'existing' ? (
              <div className="space-y-2">
                {tasks === null && loadingTasks ? (
                  <p className="text-[10.5px] text-muted">正在加载已有任务…</p>
                ) : null}
                {tasks === null && !loadingTasks ? (
                  <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-[#d7d9e6] bg-white/60 px-3 py-2 text-[10.5px] text-muted">
                    <span>尚未加载已有任务。</span>
                    <button
                      type="button"
                      onClick={() => void loadTasks()}
                      disabled={loadingTasks}
                      className="focus-ring rounded-md border border-line bg-white px-2 py-1 text-[10.5px] font-medium text-ink-soft hover:bg-[#f5f5fa]"
                    >
                      加载任务
                    </button>
                  </div>
                ) : null}
                {tasks !== null && tasks.length === 0 ? (
                  <p className="text-[10.5px] text-muted">
                    暂无已确认任务，可保存为新建任务。
                  </p>
                ) : null}
                {tasks !== null && tasks.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label="选择已有任务"
                      value={selectedTaskId}
                      onChange={(event) => selectTask(event.target.value)}
                      disabled={saving}
                      className={cx(INPUT_CLASS, 'sm:max-w-[360px]')}
                    >
                      <option value="">选择已有任务</option>
                      {tasks.map((task) => (
                        <option key={task.id} value={task.id}>
                          {KIND_LABELS[task.kind]} · {task.title || '未命名'} ·{' '}
                          {task.course || '未填课程'}（v{task.version}）
                        </option>
                      ))}
                    </select>
                    {selectedTask ? (
                      <button
                        type="button"
                        onClick={() => void loadHistory(selectedTask)}
                        disabled={loadingHistory || saving}
                        className="focus-ring inline-flex items-center gap-1 rounded-lg border border-line bg-white px-2 py-1 text-[10.5px] font-medium text-ink-soft hover:bg-[#f5f5fa] disabled:opacity-50"
                      >
                        <History className="h-3 w-3" aria-hidden="true" />
                        {loadingHistory ? '加载中…' : '查看历史'}
                      </button>
                    ) : null}
                  </div>
                ) : null}

                {selectedTask ? (
                  <div className="space-y-1.5">
                    {conflictFields.length === 0 ? (
                      <p className="text-[10.5px] text-good">
                        草稿与所选任务一致，无冲突字段。
                      </p>
                    ) : (
                      <p className="text-[10.5px] text-muted">
                        共 {conflictFields.length} 处冲突；默认不勾选，仅勾选的字段会更新。
                      </p>
                    )}
                    <div className="space-y-1.5">
                      {DRAFT_FIELDS.map((field) => {
                        const isConflict = conflictFields.includes(field);
                        return (
                          <div
                            key={field}
                            className={cx(
                              'rounded-lg border px-2.5 py-2',
                              isConflict
                                ? 'border-[#f1dfc7] bg-[#fffaf1]'
                                : 'border-line-soft bg-white',
                            )}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0 flex-1 text-[10.5px] leading-4">
                                <span className="font-medium text-ink">
                                  {FIELD_LABELS[field]}
                                </span>
                                <p className="mt-0.5 whitespace-pre-wrap break-words text-muted">
                                  已有：
                                  {displayFieldValue(selectedTask, field) || '（空）'}
                                </p>
                                <p className="whitespace-pre-wrap break-words text-ink-soft">
                                  草稿：{displayFieldValue(draft, field) || '（空）'}
                                </p>
                              </div>
                              {isConflict ? (
                                <label className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-[10.5px] text-ink-soft">
                                  <input
                                    type="checkbox"
                                    checked={checkedFields.includes(field)}
                                    onChange={() => toggleField(field)}
                                    disabled={saving}
                                    className="h-3.5 w-3.5 accent-[#6258e8]"
                                  />
                                  允许更新
                                </label>
                              ) : (
                                <span className="shrink-0 rounded-md border border-[#cfe8dc] bg-good-soft px-1.5 py-0.5 text-[10px] font-medium text-good">
                                  一致
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}
          </section>

          {canScheduleNew ? (
            <section
              aria-label="课表排课"
              className="space-y-2 rounded-xl border border-line-soft bg-[#fbfbff] p-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-ink">
                  <input
                    type="checkbox"
                    checked={scheduleEnabled}
                    onChange={(event) => toggleSchedule(event.target.checked)}
                    disabled={saving}
                    className="h-3.5 w-3.5 accent-[#6258e8]"
                  />
                  排入课表
                </label>
                <span className="text-[10px] text-muted">
                  {scheduleEnabled ? '仅新建任务时写入课表' : '不排课则仅保存到备忘录'}
                </span>
              </div>
              {scheduleEnabled ? (
                <>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <label className="block text-[10.5px] text-muted">
                      <span className="mb-1 block">排课日期</span>
                      <input
                        type="date"
                        value={slotDate}
                        onChange={(event) => updateSlotDate(event.target.value)}
                        disabled={saving}
                        className={INPUT_CLASS}
                      />
                    </label>
                    <label className="block text-[10.5px] text-muted">
                      <span className="mb-1 block">开始小节（1–12）</span>
                      <select
                        aria-label="开始小节"
                        value={slotStart}
                        onChange={(event) => updateSlotPeriod('start', event.target.value)}
                        disabled={saving}
                        className={INPUT_CLASS}
                      >
                        <option value="">请选择</option>
                        {PERIOD_OPTIONS.map((period) => (
                          <option key={period} value={period}>
                            {period}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block text-[10.5px] text-muted">
                      <span className="mb-1 block">结束小节（1–12）</span>
                      <select
                        aria-label="结束小节"
                        value={slotEnd}
                        onChange={(event) => updateSlotPeriod('end', event.target.value)}
                        disabled={saving}
                        className={INPUT_CLASS}
                      >
                        <option value="">请选择</option>
                        {PERIOD_OPTIONS.map((period) => (
                          <option key={period} value={period}>
                            {period}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  {slotStartNumber !== null &&
                  slotEndNumber !== null &&
                  slotStartNumber > slotEndNumber ? (
                    <p className="text-[10px] text-danger">结束小节不能早于开始小节。</p>
                  ) : null}
                  <div className="rounded-lg border border-line-soft bg-white/70 px-2.5 py-2">
                    <p className="text-[10px] text-muted">大节时段参考</p>
                    <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[10px] tabular-nums text-ink-soft">
                      {MAJOR_PERIOD_TIMES.map((slotTime) => (
                        <span key={slotTime.label}>
                          {slotTime.label} {slotTime.time}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[10.5px] text-muted">
                      <span className="mb-1 block">被替换的原课</span>
                      <select
                        aria-label="被替换的原课"
                        value={slotReplaces}
                        onChange={(event) => updateSlotReplaces(event.target.value)}
                        disabled={saving || loadingTimetable || !slotFormValid}
                        className={INPUT_CLASS}
                      >
                        <option value="">不替换（保留原课）</option>
                        {slotReplaces &&
                        !loadingTimetable &&
                        !replacementCandidates.some(
                          (course) => course.course === slotReplaces,
                        ) ? (
                          <option value={slotReplaces}>{slotReplaces}（需重新选择）</option>
                        ) : null}
                        {replacementCandidates.map((course) => (
                          <option
                            key={`${course.course}-${course.periodStart}-${course.periodEnd}`}
                            value={course.course}
                          >
                            {course.course}（第{course.periodStart}–{course.periodEnd}节）
                          </option>
                        ))}
                      </select>
                    </label>
                    {!slotFormValid ? (
                      <p className="text-[10px] text-muted">
                        请先填写有效的排课日期和起止小节。
                      </p>
                    ) : loadingTimetable ? (
                      <p className="text-[10px] text-muted">正在读取课表并匹配原课…</p>
                    ) : timetableError ? (
                      <div className="flex flex-wrap items-center gap-2 text-[10px] text-danger">
                        <span className="break-words">{timetableError}</span>
                        <button
                          type="button"
                          onClick={() => void loadTimetable()}
                          disabled={saving}
                          className="focus-ring rounded-md border border-line bg-white px-2 py-1 text-[10px] font-medium text-ink-soft hover:bg-[#f5f5fa] disabled:opacity-50"
                        >
                          重试
                        </button>
                      </div>
                    ) : replacementCandidates.length === 0 ? (
                      <p className="text-[10px] text-muted">
                        当日同节次没有整段被覆盖的原课，默认保留原课。
                      </p>
                    ) : slotReplaces ? null : (
                      <p className="text-[10px] text-muted">
                        默认保留原课；如需替换，请明确选择被替换的原课。
                      </p>
                    )}
                  </div>
                </>
              ) : null}
            </section>
          ) : null}

          {targetMode === 'existing' ? (
            <p className="rounded-lg border border-line-soft bg-[#f8f8fc] px-2.5 py-2 text-[10.5px] leading-5 text-muted">
              更新已有任务只更新勾选字段，不会修改课表排课。
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={!canSave}
              className="primary-button focus-ring inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[11.5px] font-medium text-white disabled:opacity-50"
            >
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {saving ? '保存中…' : '确认保存'}
            </button>
            <span className="text-[10.5px] text-muted">
              {targetMode === 'existing'
                ? !selectedTask
                  ? '请选择要更新的已有任务'
                  : effectiveCheckedFields.length > 0
                    ? `将更新 ${effectiveCheckedFields.length} 个字段`
                    : '请勾选至少一个冲突字段'
                : '新建任务'}
            </span>
          </div>
        </div>
      ) : null}

      {confirmedTask ? (
        <section
          aria-label="已确认事务"
          className="mt-3 rounded-lg border border-[#cfe8dc] bg-good-soft px-3 py-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="flex items-center gap-1.5 text-[11px] font-semibold text-good">
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
              已确认事务
              <span className="rounded-md border border-[#cfe8dc] bg-white/70 px-1.5 py-px font-mono text-[10px] font-medium text-ink-soft">
                v{confirmedTask.version}
              </span>
            </h3>
            <button
              type="button"
              onClick={() => void loadHistory(confirmedTask)}
              disabled={loadingHistory || saving}
              className="focus-ring inline-flex items-center gap-1 rounded-lg border border-line bg-white px-2 py-1 text-[10.5px] font-medium text-ink-soft hover:bg-[#f5f5fa] disabled:opacity-50"
            >
              <History className="h-3 w-3" aria-hidden="true" />
              {loadingHistory ? '加载中…' : '历史来源证据'}
            </button>
          </div>
          <p className="mt-1 text-[11.5px] font-medium text-ink">
            {KIND_LABELS[confirmedTask.kind]} · {confirmedTask.title || '未命名'}
            {confirmedTask.course ? ` · ${confirmedTask.course}` : ''}
          </p>
          <p className="mt-0.5 text-[10.5px] leading-4 text-ink-soft">
            截止：{confirmedTask.deadline || '未设置'} · 地点：
            {confirmedTask.location || '未设置'}
          </p>
          {confirmedTask.requirements ? (
            <p className="mt-0.5 whitespace-pre-wrap break-words text-[10.5px] leading-4 text-ink-soft">
              要求：{confirmedTask.requirements}
            </p>
          ) : null}
        </section>
      ) : null}

      {history ? (
        <section aria-label="历史与来源证据" className="mt-3 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="flex items-center gap-1 text-[11px] font-semibold text-ink">
              <History className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
              历史与来源证据
            </h3>
            {historyTaskLabel ? (
              <span className="truncate text-[10px] text-muted">{historyTaskLabel}</span>
            ) : null}
          </div>
          {history.items.length === 0 ? (
            <p className="rounded-lg border border-dashed border-[#d7d9e6] px-3 py-2 text-[10.5px] text-muted">
              暂无历史确认记录。
            </p>
          ) : (
            <ol className="space-y-1.5">
              {history.items.map((item, index) => {
                const view = parseHistoryItem(item, index);
                return (
                  <li
                    key={`${history.taskId}-${index}`}
                    className="rounded-lg border border-line bg-white px-3 py-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <span className="text-[11px] font-medium text-ink">
                        {view.heading}
                      </span>
                      {view.time ? (
                        <span className="text-[10px] tabular-nums text-muted">
                          {view.time}
                        </span>
                      ) : null}
                    </div>
                    {view.summary ? (
                      <p className="mt-1 text-[11px] text-ink-soft">{view.summary}</p>
                    ) : null}
                    {view.extra ? (
                      <p className="mt-0.5 text-[10.5px] text-muted">{view.extra}</p>
                    ) : null}
                    {view.fields.length > 0 ? (
                      <p className="mt-0.5 text-[10.5px] text-muted">
                        更新字段：{view.fields.join('、')}
                      </p>
                    ) : null}
                    {view.source ? (
                      <div className="mt-1.5 rounded-md border border-line-soft bg-[#f8f8fc] px-2.5 py-2">
                        <p className="text-[10px] font-medium text-muted">来源证据</p>
                        {view.source.text ? (
                          <p className="mt-1 whitespace-pre-wrap break-words text-[11px] leading-5 text-ink-soft">
                            {view.source.text}
                          </p>
                        ) : null}
                        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-muted">
                          {view.source.sentAt ? (
                            <span>发送时间 {view.source.sentAt}</span>
                          ) : null}
                          {view.source.groupAlias ? (
                            <span>群 {view.source.groupAlias}</span>
                          ) : null}
                          {view.source.accountAlias ? (
                            <span>账号 {view.source.accountAlias}</span>
                          ) : null}
                        </div>
                      </div>
                    ) : null}
                    {view.raw ? (
                      <pre className="mt-1.5 overflow-x-auto whitespace-pre-wrap break-all rounded-md bg-[#f8f8fc] p-2 font-mono text-[10px] leading-4 text-muted">
                        {view.raw}
                      </pre>
                    ) : null}
                  </li>
                );
              })}
            </ol>
          )}
        </section>
      ) : null}
    </div>
  );
}
