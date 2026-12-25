import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { createRoot } from 'react-dom/client';
import {
  AlertCircle,
  Calendar,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Clock,
  GraduationCap,
  ListChecks,
  MapPin,
  RefreshCw,
  Upload,
  X,
} from 'lucide-react';
import { loadSnapshot, parseSnapshot, saveSnapshot, setDone } from './store';
import type { Snapshot } from './store';
import './mobile.css';

type Lesson = Snapshot['lessons'][number];
type Task = Snapshot['tasks'][number];

const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
const DAY_MS = 86_400_000;
const BLOCK_TIMES = ['08:00–09:40', '10:00–11:40', '14:00–15:40', '16:00–17:40', '19:00–20:40'];
const WEEKDAY_SHORT = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;
const WEEKDAY_LONG = [
  '星期日',
  '星期一',
  '星期二',
  '星期三',
  '星期四',
  '星期五',
  '星期六',
] as const;

const LESSON_KIND_LABEL: Record<Lesson['kind'], string> = {
  course: '课程',
  exam: '考试',
  lab: '实验',
};

const TASK_KIND_LABEL: Record<Task['kind'], string> = {
  homework: '作业',
  exam: '考试',
  lab: '实验',
  change: '变动',
  other: '其他',
};

interface Clock {
  date: string;
  minutes: number;
}

interface ParsedDeadline {
  date: string;
  time: string | null;
  minutes: number | null;
}

interface DeadlineState {
  tone: 'danger' | 'warn' | 'soon' | 'normal' | 'done' | 'none';
  relative: string;
  overdue: boolean;
}

interface ToastState {
  id: number;
  message: string;
  tone: 'default' | 'error';
  actionLabel?: string;
  onAction?: () => void;
}

interface PreviewState {
  snapshot: Snapshot;
  fileName: string;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function parseDateMs(value: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const ms = Date.UTC(year, month - 1, day);
  const date = new Date(ms);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return ms;
}

function formatDateMs(ms: number): string {
  const date = new Date(ms);
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

function shiftDate(date: string, days: number): string {
  const ms = parseDateMs(date);
  if (ms === null) return date;
  return formatDateMs(ms + days * DAY_MS);
}

function mondayOf(date: string): string {
  const ms = parseDateMs(date);
  if (ms === null) return date;
  const weekday = new Date(ms).getUTCDay();
  const offset = (weekday + 6) % 7;
  return formatDateMs(ms - offset * DAY_MS);
}

function getDateInfo(
  date: string,
): { year: number; month: number; day: number; weekday: number } | null {
  const ms = parseDateMs(date);
  if (ms === null) return null;
  const value = new Date(ms);
  return {
    year: value.getUTCFullYear(),
    month: value.getUTCMonth() + 1,
    day: value.getUTCDate(),
    weekday: value.getUTCDay(),
  };
}

function formatFullDate(date: string, withWeekday = true): string {
  const info = getDateInfo(date);
  if (!info) return date;
  return `${info.year}年${info.month}月${info.day}日${
    withWeekday ? ` ${WEEKDAY_LONG[info.weekday]}` : ''
  }`;
}

function formatMonthDay(date: string): string {
  const info = getDateInfo(date);
  return info ? `${info.month}月${info.day}日` : date;
}

function formatWeekday(date: string): string {
  const info = getDateInfo(date);
  return info ? WEEKDAY_LONG[info.weekday] : '';
}

function formatDateRange(start: string, end: string): string {
  const left = getDateInfo(start);
  const right = getDateInfo(end);
  if (!left || !right) return `${start} – ${end}`;
  if (left.year === right.year) {
    return `${left.month}月${left.day}日 – ${right.month}月${right.day}日`;
  }
  return `${left.year}年${left.month}月${left.day}日 – ${right.year}年${right.month}月${right.day}日`;
}

function getBeijingNow(): Clock {
  const now = new Date();
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now);
    const values: Record<string, string> = {};
    for (const part of parts) {
      if (part.type !== 'literal') values[part.type] = part.value;
    }
    const year = Number(values.year);
    const month = Number(values.month);
    const day = Number(values.day);
    const hour = Number(values.hour) % 24;
    const minute = Number(values.minute);
    if (
      [year, month, day, hour, minute].every((value) => Number.isFinite(value)) &&
      month >= 1 &&
      month <= 12 &&
      day >= 1 &&
      day <= 31
    ) {
      return {
        date: `${year}-${pad2(month)}-${pad2(day)}`,
        minutes: hour * 60 + minute,
      };
    }
  } catch {
    // 回退到固定 UTC+8，保持离线可用。
  }
  const shifted = new Date(now.getTime() + 8 * 3_600_000);
  return {
    date: `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(
      shifted.getUTCDate(),
    )}`,
    minutes: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(),
  };
}

function weekLabelFor(date: string, firstMonday: string): string {
  const targetMonday = parseDateMs(mondayOf(date));
  const startMonday = parseDateMs(firstMonday);
  if (targetMonday === null || startMonday === null) return '本周';
  const week = Math.floor((targetMonday - startMonday) / (7 * DAY_MS)) + 1;
  return week >= 1 ? `第${week}周` : '开学前';
}

function parseDeadline(value: string): ParsedDeadline | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const match = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}):(\d{2}))?$/.exec(trimmed);
  if (!match) return null;
  const date = match[1];
  if (parseDateMs(date) === null) return null;
  if (match[2] === undefined) {
    return { date, time: null, minutes: null };
  }
  const hour = Number(match[2]);
  const minute = Number(match[3]);
  if (hour > 23 || minute > 59) return null;
  return { date, time: `${match[2]}:${match[3]}`, minutes: hour * 60 + minute };
}

function getDeadlineState(
  deadline: ParsedDeadline | null,
  raw: string,
  nowDate: string,
  nowMinutes: number,
  done: boolean,
): DeadlineState {
  if (done) return { tone: 'done', relative: '已完成', overdue: false };
  if (!deadline) {
    return {
      tone: 'none',
      relative: raw.trim() ? '截止时间' : '无截止时间',
      overdue: false,
    };
  }
  const todayMs = parseDateMs(nowDate);
  const deadlineMs = parseDateMs(deadline.date);
  if (todayMs === null || deadlineMs === null) {
    return { tone: 'none', relative: '截止时间', overdue: false };
  }
  const diff = Math.round((deadlineMs - todayMs) / DAY_MS);
  if (diff < 0) {
    return {
      tone: 'danger',
      relative: diff === -1 ? '昨天已截止' : `已逾期 ${-diff} 天`,
      overdue: true,
    };
  }
  if (diff === 0) {
    if (deadline.minutes !== null && deadline.minutes < nowMinutes) {
      return { tone: 'danger', relative: '今天已截止', overdue: true };
    }
    if (deadline.minutes !== null) {
      const remain = deadline.minutes - nowMinutes;
      if (remain <= 120) {
        return {
          tone: 'warn',
          relative: remain <= 0 ? '今天截止' : `今天剩 ${remain} 分钟`,
          overdue: false,
        };
      }
    }
    return { tone: 'warn', relative: '今天截止', overdue: false };
  }
  if (diff === 1) return { tone: 'soon', relative: '明天截止', overdue: false };
  if (diff <= 3) return { tone: 'soon', relative: `${diff} 天后截止`, overdue: false };
  return { tone: 'normal', relative: `${diff} 天后`, overdue: false };
}

function deadlineExactLabel(deadline: ParsedDeadline | null, raw: string): string {
  if (!raw.trim()) return '无截止时间';
  if (!deadline) return raw;
  return `${deadline.date}${deadline.time ? ` ${deadline.time}` : ''}`;
}

function deadlineOrder(task: Task): number {
  const deadline = parseDeadline(task.deadline);
  if (!deadline) return Number.POSITIVE_INFINITY;
  const dateMs = parseDateMs(deadline.date);
  if (dateMs === null) return Number.POSITIVE_INFINITY;
  const minutes = deadline.minutes ?? 24 * 60 - 1;
  return dateMs + minutes * 60_000;
}

function sortByDeadline(tasks: Task[]): Task[] {
  return [...tasks].sort((left, right) => {
    const a = deadlineOrder(left);
    const b = deadlineOrder(right);
    if (a === b) return 0;
    return a < b ? -1 : 1;
  });
}

function findNearestLessonDate(dates: string[], anchor: string): string | null {
  if (dates.length === 0) return null;
  const anchorMs = parseDateMs(anchor);
  if (anchorMs === null) return dates[0];
  let best: string | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  let bestIsFuture = false;
  for (const date of dates) {
    const ms = parseDateMs(date);
    if (ms === null) continue;
    const delta = ms - anchorMs;
    const distance = Math.abs(delta);
    const isFuture = delta >= 0;
    if (
      distance < bestDistance ||
      (distance === bestDistance && isFuture && !bestIsFuture)
    ) {
      best = date;
      bestDistance = distance;
      bestIsFuture = isFuture;
    }
  }
  return best;
}

function readFileAsText(file: File): Promise<string> {
  if (typeof file.text === 'function') {
    return file.text();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('无法读取所选文件，请重试。'));
    reader.readAsText(file, 'utf-8');
  });
}

function toErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error) {
    const message = error.message.trim();
    if (message) return message;
  }
  if (typeof error === 'string' && error.trim()) return error.trim();
  return fallback;
}

function lessonPeriodLabel(start: number, end: number): string {
  return start === end ? `第${start}节` : `第${start}–${end}节`;
}

function lessonTimeHint(start: number, end: number): string {
  const startBlock = Math.floor((start - 1) / 2);
  const endBlock = Math.floor((end - 1) / 2);
  if (startBlock === endBlock && BLOCK_TIMES[startBlock]) {
    return BLOCK_TIMES[startBlock];
  }
  return '';
}

function LessonCard({ lesson }: { lesson: Lesson }) {
  const course = lesson.course.trim();
  const title = lesson.title.trim();
  const primary = title || course || '未命名课程';
  const secondary = course && course !== primary ? course : '';
  const location = lesson.location.trim();
  const hint = lessonTimeHint(lesson.start, lesson.end);
  return (
    <li className={`lesson-card kind-${lesson.kind}`}>
      <div className="lesson-rail">
        <span className="lesson-period">{lessonPeriodLabel(lesson.start, lesson.end)}</span>
        {hint ? <span className="lesson-time-hint">{hint}</span> : null}
      </div>
      <div className="lesson-body">
        <span className={`kind-pill kind-${lesson.kind}`}>
          {LESSON_KIND_LABEL[lesson.kind]}
        </span>
        <h3 className="lesson-title">{primary}</h3>
        {secondary ? <p className="lesson-course">{secondary}</p> : null}
        {location ? (
          <p className="lesson-location">
            <MapPin size={13} aria-hidden="true" />
            <span>{location}</span>
          </p>
        ) : null}
      </div>
    </li>
  );
}

function TaskItem({
  task,
  now,
  onToggle,
}: {
  task: Task;
  now: Clock;
  onToggle: (task: Task) => void;
}) {
  const title = task.title.trim() || task.course.trim() || '未命名待办';
  const course = task.course.trim();
  const deadline = parseDeadline(task.deadline);
  const state = getDeadlineState(deadline, task.deadline, now.date, now.minutes, task.done);
  const deadlineText = deadlineExactLabel(deadline, task.deadline);
  return (
    <li className={`task-card ${task.done ? 'is-done' : ''} tone-${state.tone}`}>
      <button
        type="button"
        role="checkbox"
        aria-checked={task.done}
        aria-label={`${task.done ? '撤销完成' : '完成待办'}：${title}`}
        className={`task-check ${task.done ? 'is-checked' : ''}`}
        onClick={() => onToggle(task)}
      >
        {task.done ? <Check size={15} strokeWidth={3} aria-hidden="true" /> : null}
      </button>
      <div className="task-content">
        <div className="task-meta">
          <span className={`kind-pill task-kind-${task.kind}`}>{TASK_KIND_LABEL[task.kind]}</span>
          <span className={`deadline-state tone-${state.tone}`}>{state.relative}</span>
        </div>
        <p className="task-title">{title}</p>
        {course && course !== title ? <p className="task-course">{course}</p> : null}
        <p className="task-deadline">
          <Clock size={13} aria-hidden="true" />
          <span>{deadlineText}</span>
        </p>
      </div>
    </li>
  );
}

function Onboarding({
  importing,
  error,
  onPick,
}: {
  importing: boolean;
  error: string | null;
  onPick: () => void;
}) {
  return (
    <div className="onboarding-inner">
      <div className="onboarding-brand">
        <div className="brand">
          <span className="brand-mark">
            <GraduationCap size={20} aria-hidden="true" />
          </span>
          <span className="brand-text">
            <span className="brand-name">CSU Companion</span>
            <span className="brand-sub">中南学业助手 · 离线版</span>
          </span>
        </div>
      </div>

      <section className="onboarding-hero">
        <h1>把课表装进口袋</h1>
        <p>在桌面端课表与待办页点击「导出到手机」，将文件发送到手机后选择文件导入。</p>
        <ul className="feature-list">
          <li>
            <CalendarDays size={17} aria-hidden="true" />
            <span>按周 / 按天查看实际课表</span>
          </li>
          <li>
            <ListChecks size={17} aria-hidden="true" />
            <span>查看截止日期，完成状态可随时撤销</span>
          </li>
          <li>
            <CheckCircle2 size={17} aria-hidden="true" />
            <span>数据仅保存在本机，完全离线可用</span>
          </li>
        </ul>
      </section>

      <section className="upload-panel" aria-label="导入课表快照">
        <label
          htmlFor="snapshot-file-input"
          role="button"
          tabIndex={0}
          aria-disabled={importing}
          className={`upload-zone ${importing ? 'is-loading' : ''}`}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              onPick();
            }
          }}
        >
          <span className="upload-icon">
            <Upload size={24} aria-hidden="true" />
          </span>
          <strong>{importing ? '正在读取快照…' : '选择文件导入'}</strong>
          <span className="upload-desc">选择桌面端导出的 .json 文件，最大 2 MiB</span>
          <span className="upload-cta">{importing ? '解析中…' : '选择文件'}</span>
        </label>

        {error ? (
          <div className="inline-error" role="alert">
            <AlertCircle size={18} aria-hidden="true" />
            <div className="inline-error-content">
              <strong>导入失败</strong>
              <p>{error}</p>
              <button type="button" className="text-button" onClick={onPick} disabled={importing}>
                重新选择文件
              </button>
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
}

function PreviewSheet({
  snapshot,
  fileName,
  error,
  onCancel,
  onConfirm,
}: {
  snapshot: Snapshot;
  fileName: string;
  error: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const knownCourses = new Set(
    snapshot.lessons.map((lesson) => lesson.course.trim()).filter(Boolean),
  );
  const dates = snapshot.lessons
    .map((lesson) => lesson.date)
    .filter((date) => parseDateMs(date) !== null)
    .sort();
  const firstDate = dates[0];
  const lastDate = dates[dates.length - 1];
  const dateRange = !firstDate || !lastDate
    ? '暂无课程日期'
    : firstDate === lastDate
      ? formatFullDate(firstDate, false)
      : formatDateRange(firstDate, lastDate);

  return (
    <div
      className="modal-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <section
        className="preview-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="preview-title"
      >
        <div className="sheet-grip" aria-hidden="true" />
        <header className="preview-head">
          <span className="preview-icon">
            <Upload size={20} aria-hidden="true" />
          </span>
          <div className="preview-heading">
            <h2 id="preview-title">导入预览</h2>
            <p className="preview-file" title={fileName}>
              {fileName}
            </p>
          </div>
          <button type="button" className="icon-button" aria-label="取消导入" onClick={onCancel}>
            <X size={18} aria-hidden="true" />
          </button>
        </header>

        <div className="preview-body">
          <div className="preview-card">
            <div className="preview-row">
              <span>学期</span>
              <strong>{snapshot.semester}</strong>
            </div>
            <div className="preview-row">
              <span>开学日期（第一周周一）</span>
              <strong>{formatFullDate(snapshot.firstMonday)}</strong>
            </div>
            <div className="preview-row">
              <span>课程日期</span>
              <strong>{dateRange}</strong>
            </div>
          </div>

          <div className="preview-stats">
            <div className="preview-stat">
              <span>课次</span>
              <strong>{snapshot.lessons.length}</strong>
            </div>
            <div className="preview-stat">
              <span>任务总数</span>
              <strong>{snapshot.tasks.length}</strong>
            </div>
            <div className="preview-stat">
              <span>课程门数</span>
              <strong>{knownCourses.size}</strong>
            </div>
          </div>

          <p className="preview-hint">确认后将保存到本机，仅保存在当前设备，离线可用。</p>

          {error ? (
            <div className="inline-error" role="alert">
              <AlertCircle size={18} aria-hidden="true" />
              <div className="inline-error-content">
                <strong>保存失败</strong>
                <p>{error}</p>
              </div>
            </div>
          ) : null}
        </div>

        <footer className="sheet-actions">
          <button type="button" className="secondary-button" onClick={onCancel}>
            取消
          </button>
          <button type="button" className="primary-button" onClick={onConfirm}>
            确认导入
          </button>
        </footer>
      </section>
    </div>
  );
}

export function App() {
  const [initial] = useState<{ snapshot: Snapshot | null; error: string | null }>(() => {
    try {
      return { snapshot: loadSnapshot(), error: null };
    } catch (error) {
      return {
        snapshot: null,
        error: toErrorMessage(error, '读取本地数据失败，请重新导入快照。'),
      };
    }
  });

  const [snapshot, setSnapshot] = useState<Snapshot | null>(initial.snapshot);
  const [importError, setImportError] = useState<string | null>(initial.error);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [clock, setClock] = useState<Clock>(getBeijingNow);
  const [selectedDate, setSelectedDate] = useState(clock.date);
  const [viewMode, setViewMode] = useState<'week' | 'day'>('week');
  const [tab, setTab] = useState<'schedule' | 'tasks'>('schedule');
  const [toast, setToast] = useState<ToastState | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const toastIdRef = useRef(0);

  useEffect(() => {
    const timer = window.setInterval(() => setClock(getBeijingNow()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!preview) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setPreview(null);
        setPreviewError(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [preview]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(
      () => {
        setToast((current) => (current && current.id === toast.id ? null : current));
      },
      toast.actionLabel ? 6500 : 4000,
    );
    return () => window.clearTimeout(timer);
  }, [toast]);

  const lessonsByDate = useMemo(() => {
    const map = new Map<string, Lesson[]>();
    if (snapshot) {
      for (const lesson of snapshot.lessons) {
        const existing = map.get(lesson.date);
        if (existing) existing.push(lesson);
        else map.set(lesson.date, [lesson]);
      }
      for (const list of map.values()) {
        list.sort(
          (left, right) =>
            left.start - right.start ||
            left.end - right.end ||
            left.course.localeCompare(right.course, 'zh-CN') ||
            left.title.localeCompare(right.title, 'zh-CN'),
        );
      }
    }
    return map;
  }, [snapshot]);

  const lessonDates = useMemo(
    () => Array.from(lessonsByDate.keys()).sort(),
    [lessonsByDate],
  );
  const pendingTasks = useMemo(
    () => sortByDeadline((snapshot?.tasks ?? []).filter((task) => !task.done)),
    [snapshot],
  );
  const doneTasks = useMemo(
    () => (snapshot?.tasks ?? []).filter((task) => task.done),
    [snapshot],
  );

  const today = clock.date;
  const activeDate = parseDateMs(selectedDate) === null ? today : selectedDate;
  const weekMonday = mondayOf(activeDate);
  const weekDates = useMemo(() => {
    const startMs = parseDateMs(weekMonday);
    if (startMs === null) return [activeDate];
    return Array.from({ length: 7 }, (_, index) => formatDateMs(startMs + index * DAY_MS));
  }, [weekMonday, activeDate]);
  const weekLabel = snapshot ? weekLabelFor(activeDate, snapshot.firstMonday) : '本周';
  const weekLessonCount = weekDates.reduce(
    (total, date) => total + (lessonsByDate.get(date)?.length ?? 0),
    0,
  );
  const dayLessons = lessonsByDate.get(activeDate) ?? [];
  const nearestLessonDate = findNearestLessonDate(lessonDates, activeDate);

  const pendingDeadlines = pendingTasks.map((task) => {
    const parsed = parseDeadline(task.deadline);
    return {
      parsed,
      state: getDeadlineState(parsed, task.deadline, clock.date, clock.minutes, false),
    };
  });
  const overdueCount = pendingDeadlines.filter((item) => item.state.overdue).length;
  const todayDueCount = pendingDeadlines.filter(
    (item) => item.parsed !== null && item.parsed.date === clock.date,
  ).length;

  function showToast(
    message: string,
    options?: {
      tone?: 'default' | 'error';
      actionLabel?: string;
      onAction?: () => void;
    },
  ): void {
    toastIdRef.current += 1;
    setToast({
      id: toastIdRef.current,
      message,
      tone: options?.tone ?? 'default',
      actionLabel: options?.actionLabel,
      onAction: options?.onAction,
    });
  }

  function openFilePicker(): void {
    if (importing) return;
    fileInputRef.current?.click();
  }

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    setImporting(true);
    setImportError(null);
    try {
      if (file.size > MAX_IMPORT_BYTES) {
        throw new Error('文件超过 2 MiB 上限，请选择较小的 JSON 文件。');
      }
      const raw = await readFileAsText(file);
      if (!raw.trim()) {
        throw new Error('文件内容为空，请选择有效的 JSON 快照文件。');
      }
      const next = parseSnapshot(raw);
      setPreviewError(null);
      setPreview({ snapshot: next, fileName: file.name || '所选 JSON 文件' });
    } catch (error) {
      setImportError(toErrorMessage(error, '导入失败，请检查 JSON 文件后重试。'));
    } finally {
      setImporting(false);
    }
  }

  function handleConfirmImport(): void {
    if (!preview) return;
    try {
      const saved = saveSnapshot(preview.snapshot);
      setSnapshot(saved);
      setPreview(null);
      setPreviewError(null);
      setImportError(null);
      setSelectedDate(getBeijingNow().date);
      setViewMode('week');
      setTab('schedule');
      showToast('快照已保存，可离线查看');
    } catch (error) {
      setPreviewError(toErrorMessage(error, '保存快照失败，请检查本机存储空间后重试。'));
    }
  }

  function handleCancelImport(): void {
    setPreview(null);
    setPreviewError(null);
  }

  function handleToggleTask(task: Task): void {
    const title = task.title.trim() || task.course.trim() || '待办';
    if (!task.done && !window.confirm(`确认完成「${title}」？`)) {
      return;
    }
    const nextDone = !task.done;
    try {
      const nextSnapshot = setDone(task.id, nextDone);
      setSnapshot(nextSnapshot);
      showToast(nextDone ? `已完成「${title}」` : `已将「${title}」恢复为待办`, {
        actionLabel: '撤销',
        onAction: () => {
          try {
            const restored = setDone(task.id, task.done);
            setSnapshot(restored);
            showToast(`已撤销「${title}」`);
          } catch (error) {
            showToast(toErrorMessage(error, '撤销失败，请重试。'), { tone: 'error' });
          }
        },
      });
    } catch (error) {
      showToast(toErrorMessage(error, '保存完成状态失败，请重试。'), { tone: 'error' });
    }
  }

  function shiftPeriod(delta: number): void {
    setSelectedDate((current) => shiftDate(current, viewMode === 'week' ? delta * 7 : delta));
  }

  function goToday(): void {
    setSelectedDate(clock.date);
  }

  function openDay(date: string): void {
    setSelectedDate(date);
    setViewMode('day');
  }

  function jumpToLesson(date: string): void {
    setSelectedDate(date);
    setViewMode('day');
  }

  const heroWeekLabel = snapshot ? weekLabelFor(today, snapshot.firstMonday) : '本周';

  return (
    <div className={`app-shell ${snapshot ? '' : 'onboarding-shell'}`}>
      {snapshot ? (
        <>
          <header className="topbar">
            <div className="topbar-inner">
              <div className="brand">
                <span className="brand-mark">
                  <GraduationCap size={20} aria-hidden="true" />
                </span>
                <span className="brand-text">
                  <span className="brand-name">CSU Companion</span>
                  <span className="brand-sub">{snapshot.semester || '离线课表'}</span>
                </span>
              </div>
              <button
                type="button"
                className="reimport-button"
                onClick={openFilePicker}
                disabled={importing}
              >
                <RefreshCw size={15} aria-hidden="true" />
                <span>{importing ? '读取中…' : '重新导入'}</span>
              </button>
            </div>
          </header>

          <main className="page">
            {tab === 'schedule' ? (
              <>
                <section className="hero-card" aria-label="学期概览">
                  <div className="hero-top">
                    <div>
                      <p className="hero-kicker">离线课表 · 北京时间</p>
                      <h1 className="hero-title">{snapshot.semester || '当前学期'}</h1>
                    </div>
                    <span className="hero-week-badge">{heroWeekLabel}</span>
                  </div>
                  <p className="hero-today">
                    <CalendarDays size={15} aria-hidden="true" />
                    <span>今天 {formatFullDate(today)}</span>
                  </p>
                  <div className="hero-stats">
                    <div className="hero-stat">
                      <strong>{snapshot.lessons.length}</strong>
                      <span>课程安排</span>
                    </div>
                    <div className="hero-stat">
                      <strong>{pendingTasks.length}</strong>
                      <span>待完成</span>
                    </div>
                    <div className="hero-stat">
                      <strong>{doneTasks.length}</strong>
                      <span>已完成</span>
                    </div>
                  </div>
                </section>

                <section className="schedule-section" aria-label="课表">
                  <div className="schedule-toolbar">
                    <div className="view-switch" role="group" aria-label="查看方式">
                      <button
                        type="button"
                        className={viewMode === 'week' ? 'is-active' : ''}
                        aria-pressed={viewMode === 'week'}
                        onClick={() => setViewMode('week')}
                      >
                        周视图
                      </button>
                      <button
                        type="button"
                        className={viewMode === 'day' ? 'is-active' : ''}
                        aria-pressed={viewMode === 'day'}
                        onClick={() => setViewMode('day')}
                      >
                        日视图
                      </button>
                    </div>
                    <button
                      type="button"
                      className={`today-button ${activeDate === today ? 'is-today' : ''}`}
                      onClick={goToday}
                    >
                      <CalendarDays size={14} aria-hidden="true" />
                      <span>回到今天</span>
                    </button>
                  </div>

                  <div className="period-nav">
                    <button
                      type="button"
                      className="nav-arrow"
                      aria-label={viewMode === 'week' ? '上一周' : '前一天'}
                      onClick={() => shiftPeriod(-1)}
                    >
                      <ChevronLeft size={20} aria-hidden="true" />
                    </button>
                    <div className="period-heading">
                      <strong>
                        {viewMode === 'week'
                          ? `${weekLabel} · ${formatDateRange(weekDates[0], weekDates[6])}`
                          : `${formatMonthDay(activeDate)} ${formatWeekday(activeDate)}`}
                      </strong>
                      <span>
                        {viewMode === 'week'
                          ? `本周共 ${weekLessonCount} 节课`
                          : `当天共 ${dayLessons.length} 节课`}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="nav-arrow"
                      aria-label={viewMode === 'week' ? '下一周' : '后一天'}
                      onClick={() => shiftPeriod(1)}
                    >
                      <ChevronRight size={20} aria-hidden="true" />
                    </button>
                  </div>

                  <div className="week-strip" role="group" aria-label="选择日期">
                    {weekDates.map((date) => {
                      const info = getDateInfo(date);
                      const count = lessonsByDate.get(date)?.length ?? 0;
                      const isToday = date === today;
                      const isSelected = date === activeDate;
                      return (
                        <button
                          key={date}
                          type="button"
                          className={`day-chip ${isToday ? 'is-today' : ''} ${
                            isSelected ? 'is-selected' : ''
                          }`}
                          aria-label={`${
                            info
                              ? `${info.month}月${info.day}日 ${WEEKDAY_LONG[info.weekday]}`
                              : date
                          }，${count} 节课${isToday ? '，今天' : ''}`}
                          aria-current={isToday ? 'date' : undefined}
                          onClick={() => {
                            if (viewMode === 'week') openDay(date);
                            else setSelectedDate(date);
                          }}
                        >
                          <span className="day-chip-weekday">
                            {info ? WEEKDAY_SHORT[info.weekday] : ''}
                          </span>
                          <span className="day-chip-day">{info ? info.day : ''}</span>
                          <span
                            className={`day-chip-dot ${count > 0 ? 'has-lessons' : ''}`}
                            aria-hidden="true"
                          />
                        </button>
                      );
                    })}
                  </div>

                  {viewMode === 'week' ? (
                    weekLessonCount === 0 ? (
                      <div className="empty-card">
                        <div className="empty-icon">
                          <Calendar size={26} aria-hidden="true" />
                        </div>
                        <h2>本周暂无课程</h2>
                        <p>
                          {lessonDates.length > 0
                            ? '这一周没有排课，可以切换到其他周，或直接跳到有课的一天。'
                            : '当前快照中还没有课程安排。'}
                        </p>
                        {nearestLessonDate ? (
                          <button
                            type="button"
                            className="primary-button jump-button"
                            onClick={() => jumpToLesson(nearestLessonDate)}
                          >
                            <CalendarDays size={16} aria-hidden="true" />
                            <span>跳到有课日</span>
                            <span className="jump-meta">
                              {formatMonthDay(nearestLessonDate)} {formatWeekday(nearestLessonDate)}
                            </span>
                          </button>
                        ) : null}
                      </div>
                    ) : (
                      <div className="week-list">
                        {weekDates.map((date) => {
                          const list = lessonsByDate.get(date) ?? [];
                          const info = getDateInfo(date);
                          const isToday = date === today;
                          return (
                            <section
                              key={date}
                              className={`day-group ${isToday ? 'is-today' : ''} ${
                                list.length === 0 ? 'is-empty' : ''
                              }`}
                              aria-label={`${formatMonthDay(date)} ${formatWeekday(date)}`}
                            >
                              <div className="day-group-head">
                                <div className="day-group-date">
                                  <span className="day-group-weekday">
                                    {info ? WEEKDAY_LONG[info.weekday] : ''}
                                  </span>
                                  <span className="day-group-md">
                                    {info ? `${info.month}月${info.day}日` : date}
                                  </span>
                                  {isToday ? <span className="today-badge">今天</span> : null}
                                </div>
                                {list.length > 0 ? (
                                  <button
                                    type="button"
                                    className="day-open-btn"
                                    onClick={() => openDay(date)}
                                    aria-label={`查看${info ? `${info.month}月${info.day}日` : date}课表`}
                                  >
                                    <span>{list.length} 节</span>
                                    <ChevronRight size={14} aria-hidden="true" />
                                  </button>
                                ) : (
                                  <span className="day-empty-label">无课</span>
                                )}
                              </div>
                              {list.length > 0 ? (
                                <ul className="lesson-list">
                                  {list.map((lesson, index) => (
                                    <LessonCard
                                      key={`${lesson.date}-${index}-${lesson.start}-${lesson.end}-${lesson.course}`}
                                      lesson={lesson}
                                    />
                                  ))}
                                </ul>
                              ) : null}
                            </section>
                          );
                        })}
                      </div>
                    )
                  ) : dayLessons.length === 0 ? (
                    <div className="empty-card">
                      <div className="empty-icon">
                        <CalendarDays size={26} aria-hidden="true" />
                      </div>
                      <h2>当天无课</h2>
                      <p>
                        {lessonDates.length > 0
                          ? '这一天没有课程安排，可以查看最近有课的一天。'
                          : '当前快照中还没有课程安排。'}
                      </p>
                      {nearestLessonDate ? (
                        <button
                          type="button"
                          className="primary-button jump-button"
                          onClick={() => jumpToLesson(nearestLessonDate)}
                        >
                          <CalendarDays size={16} aria-hidden="true" />
                          <span>跳到有课日</span>
                          <span className="jump-meta">
                            {formatMonthDay(nearestLessonDate)} {formatWeekday(nearestLessonDate)}
                          </span>
                        </button>
                      ) : null}
                    </div>
                  ) : (
                    <ul className="lesson-list day-lesson-list">
                      {dayLessons.map((lesson, index) => (
                        <LessonCard
                          key={`${lesson.date}-${index}-${lesson.start}-${lesson.end}-${lesson.course}`}
                          lesson={lesson}
                        />
                      ))}
                    </ul>
                  )}
                </section>
              </>
            ) : (
              <>
                <div className="page-heading">
                  <div>
                    <h1>待办清单</h1>
                    <p>{snapshot.semester || '当前学期'} · 北京时间</p>
                  </div>
                </div>

                <div className="task-summary">
                  <div className="summary-tile">
                    <span>待完成</span>
                    <strong>{pendingTasks.length}</strong>
                  </div>
                  <div className={`summary-tile ${overdueCount > 0 ? 'is-danger' : ''}`}>
                    <span>已逾期</span>
                    <strong>{overdueCount}</strong>
                  </div>
                  <div className={`summary-tile ${todayDueCount > 0 ? 'is-warn' : ''}`}>
                    <span>今日截止</span>
                    <strong>{todayDueCount}</strong>
                  </div>
                </div>

                {snapshot.tasks.length === 0 ? (
                  <div className="empty-card">
                    <div className="empty-icon">
                      <ClipboardList size={26} aria-hidden="true" />
                    </div>
                    <h2>暂无待办</h2>
                    <p>导入的快照中没有待办事项。完成状态会自动保存在本机。</p>
                  </div>
                ) : (
                  <>
                    {pendingTasks.length > 0 ? (
                      <section aria-label="未完成待办">
                        <h2 className="task-group-title">
                          <span>未完成</span>
                          <span className="task-group-count">{pendingTasks.length}</span>
                        </h2>
                        <ul className="task-list">
                          {pendingTasks.map((task) => (
                            <TaskItem
                              key={task.id}
                              task={task}
                              now={clock}
                              onToggle={handleToggleTask}
                            />
                          ))}
                        </ul>
                      </section>
                    ) : null}
                    {doneTasks.length > 0 ? (
                      <section aria-label="已完成待办">
                        <h2 className="task-group-title">
                          <span>已完成</span>
                          <span className="task-group-count">{doneTasks.length}</span>
                        </h2>
                        <ul className="task-list">
                          {doneTasks.map((task) => (
                            <TaskItem
                              key={task.id}
                              task={task}
                              now={clock}
                              onToggle={handleToggleTask}
                            />
                          ))}
                        </ul>
                      </section>
                    ) : null}
                  </>
                )}
              </>
            )}
          </main>

          <nav className="bottom-nav" aria-label="主导航">
            <div className="bottom-nav-inner">
              <button
                type="button"
                className={`nav-item ${tab === 'schedule' ? 'is-active' : ''}`}
                aria-current={tab === 'schedule' ? 'page' : undefined}
                onClick={() => setTab('schedule')}
              >
                <CalendarDays size={20} aria-hidden="true" />
                <span>课表</span>
              </button>
              <button
                type="button"
                className={`nav-item ${tab === 'tasks' ? 'is-active' : ''}`}
                aria-current={tab === 'tasks' ? 'page' : undefined}
                onClick={() => setTab('tasks')}
              >
                <span className="nav-icon-wrap">
                  <ListChecks size={20} aria-hidden="true" />
                  {pendingTasks.length > 0 ? (
                    <span className="nav-badge">
                      {pendingTasks.length > 99 ? '99+' : pendingTasks.length}
                    </span>
                  ) : null}
                </span>
                <span>待办</span>
              </button>
            </div>
          </nav>
        </>
      ) : (
        <Onboarding importing={importing} error={importError} onPick={openFilePicker} />
      )}

      <input
        ref={fileInputRef}
        id="snapshot-file-input"
        type="file"
        className="file-input"
        accept=".json,application/json"
        aria-label="选择 JSON 快照文件"
        tabIndex={-1}
        disabled={importing}
        onChange={(event) => {
          void handleFileChange(event);
        }}
      />

      {preview ? (
        <PreviewSheet
          snapshot={preview.snapshot}
          fileName={preview.fileName}
          error={previewError}
          onCancel={handleCancelImport}
          onConfirm={handleConfirmImport}
        />
      ) : null}

      {snapshot && !preview && (importError || toast) ? (
        <div className="floating-stack" aria-live="polite">
          {importError ? (
            <div className="error-banner" role="alert">
              <AlertCircle size={18} aria-hidden="true" />
              <div className="error-banner-text">
                <strong>导入失败</strong>
                <p>{importError}</p>
              </div>
              <button
                type="button"
                className="error-retry"
                onClick={openFilePicker}
                disabled={importing}
              >
                重新选择
              </button>
              <button
                type="button"
                className="error-close"
                aria-label="关闭错误提示"
                onClick={() => setImportError(null)}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
          ) : null}
          {toast ? (
            <div
              className={`toast ${toast.tone === 'error' ? 'is-error' : ''}`}
              role={toast.tone === 'error' ? 'alert' : 'status'}
            >
              <div className="toast-message">
                {toast.tone === 'error' ? (
                  <AlertCircle size={17} aria-hidden="true" />
                ) : (
                  <CheckCircle2 size={17} aria-hidden="true" />
                )}
                <span>{toast.message}</span>
              </div>
              {toast.actionLabel && toast.onAction ? (
                <button type="button" className="toast-action" onClick={toast.onAction}>
                  {toast.actionLabel}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export default App;

if (typeof document !== 'undefined') {
  const root = document.getElementById('root');
  if (root) {
    createRoot(root).render(<App />);
  }
}
