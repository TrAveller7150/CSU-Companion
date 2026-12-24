import { useMemo } from 'react';
import type { ReactNode } from 'react';
import type { CalendarTask, TimetableCourse } from './CalendarView';
import { cx } from '../lib/cx';

export const MAX_PERIOD_COUNT = 12;
export const BASE_PERIOD_COUNT = 10;
export const GRID_ROW_HEIGHT = 51;

export const WEEKDAY_NAMES = [
  '星期一',
  '星期二',
  '星期三',
  '星期四',
  '星期五',
  '星期六',
  '星期日',
] as const;

const DAY_MS = 86_400_000;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
export const BLOCK_TIMES = ['08:00–09:40', '10:00–11:40', '14:00–15:40', '16:00–17:40', '19:00–20:40'];

export interface GridEntry {
  key: string;
  kind: 'course' | 'lab' | 'exam';
  date: string;
  dayIndex: number;
  start: number;
  end: number;
  title: string;
  course: string;
  location: string;
  teacher: string;
  task: CalendarTask | null;
  timetableCourse: TimetableCourse | null;
}

export interface PositionedGridEntry {
  entry: GridEntry;
  lane: number;
  laneCount: number;
}

export interface WeekGridConflict {
  date: string;
  overlapStart: number;
  overlapEnd: number;
  left: GridEntry;
  right: GridEntry;
}

export function findWeekGridConflicts(entries: GridEntry[]): WeekGridConflict[] {
  const conflicts: WeekGridConflict[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const left = entries[i];
    for (let j = i + 1; j < entries.length; j += 1) {
      const right = entries[j];
      if (left.date !== right.date) continue;
      const overlapStart = Math.max(left.start, right.start);
      const overlapEnd = Math.min(left.end, right.end);
      if (overlapStart <= overlapEnd) {
        conflicts.push({
          date: left.date,
          overlapStart,
          overlapEnd,
          left,
          right,
        });
      }
    }
  }
  return conflicts;
}

function parseDateMs(value: string): number | null {
  if (typeof value !== 'string') return null;
  const match = ISO_DATE_PATTERN.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return null;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > daysInMonth) return null;
  return Date.UTC(year, month - 1, day);
}

export function isValidGridDate(value: string): boolean {
  return parseDateMs(value) !== null;
}

function isMonday(value: string): boolean {
  const ms = parseDateMs(value);
  if (ms === null) return false;
  return new Date(ms).getUTCDay() === 1;
}

function weekNumberFor(dateIso: string, firstMonday: string): number | null {
  const targetMs = parseDateMs(dateIso);
  const startMs = parseDateMs(firstMonday);
  if (targetMs === null || startMs === null || !isMonday(firstMonday)) return null;
  const diffDays = Math.round((targetMs - startMs) / DAY_MS);
  if (diffDays < 0) return null;
  return Math.floor(diffDays / 7) + 1;
}

export function isScheduledPlacement(task: CalendarTask): boolean {
  if (!task || (task.kind !== 'lab' && task.kind !== 'exam')) return false;
  const slot = task.slot;
  if (!slot) return false;
  if (!isValidGridDate(slot.date)) return false;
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

export function hasLatePeriodCourses(
  courses: TimetableCourse[],
  tasks: CalendarTask[],
): boolean {
  if (courses.some((course) => course.periodEnd >= 11)) return true;
  return tasks.some((task) => {
    if (!isScheduledPlacement(task)) return false;
    return (task.slot?.end ?? 0) >= 11;
  });
}

export function periodRows(
  courses: TimetableCourse[],
  tasks: CalendarTask[],
): number[] {
  const count = hasLatePeriodCourses(courses, tasks)
    ? MAX_PERIOD_COUNT
    : BASE_PERIOD_COUNT;
  return Array.from({ length: count }, (_, index) => index + 1);
}

export function buildWeekGridEntries(
  dates: string[],
  courses: TimetableCourse[],
  tasks: CalendarTask[],
  firstMonday: string,
): GridEntry[] {
  const dateIndex = new Map<string, number>();
  dates.forEach((date, index) => dateIndex.set(date, index));

  const scheduled = tasks.filter(isScheduledPlacement);
  const entries: GridEntry[] = [];
  let counter = 0;
  for (const date of dates) {
    const dayIndex = dateIndex.get(date);
    if (dayIndex === undefined) continue;
    const weekNumber = weekNumberFor(date, firstMonday);
    if (weekNumber === null) continue;
    const weekday = (dayIndex + 1) % 7;
    for (const course of courses) {
      if (course.dayOfWeek !== weekday || !course.weeks.includes(weekNumber)) {
        continue;
      }
      if (course.periodStart < 1 || course.periodStart > MAX_PERIOD_COUNT) continue;
      const start = course.periodStart;
      const end = Math.min(MAX_PERIOD_COUNT, course.periodEnd);
      if (end < start) continue;
      const courseName = course.course.trim();
      if (scheduled.some(({slot,course}) => slot?.date === date &&
        (slot.replaces === courseName || course.trim() === courseName) &&
        slot.start <= start && slot.end >= end)) continue;
      counter += 1;
      entries.push({
        key: `course-${counter}-${date}-${course.course}`,
        kind: 'course',
        date,
        dayIndex,
        start,
        end,
        title: course.course,
        course: course.course,
        location: course.location,
        teacher: course.teacher,
        task: null,
        timetableCourse: course,
      });
    }
  }

  for (const task of scheduled) {
    const slot = task.slot;
    if (!slot) continue;
    const dayIndex = dateIndex.get(slot.date);
    if (dayIndex === undefined) continue;
    const kind = task.kind === 'lab' ? 'lab' : 'exam';
    counter += 1;
    entries.push({
      key: `task-${counter}-${task.id}`,
      kind,
      date: slot.date,
      dayIndex,
      start: slot.start,
      end: slot.end,
      title: task.title || task.course || (kind === 'lab' ? '实验' : '考试'),
      course: task.course,
      location: task.location,
      teacher: '',
      task,
      timetableCourse: null,
    });
  }

  entries.sort(
    (left, right) =>
      left.dayIndex - right.dayIndex ||
      left.start - right.start ||
      right.end - left.end ||
      left.title.localeCompare(right.title, 'zh-Hans-CN') ||
      left.key.localeCompare(right.key),
  );
  return entries;
}

export function layoutDayEntries(entries: GridEntry[]): PositionedGridEntry[] {
  const sorted = entries
    .slice()
    .sort(
      (left, right) =>
        left.start - right.start ||
        right.end - left.end ||
        left.title.localeCompare(right.title, 'zh-Hans-CN') ||
        left.key.localeCompare(right.key),
    );
  const positioned: PositionedGridEntry[] = [];
  let cluster: GridEntry[] = [];
  let clusterEnd = -Infinity;

  const flush = () => {
    if (cluster.length === 0) return;
    const laneEnds: number[] = [];
    const placed = cluster.map((entry) => {
      let lane = laneEnds.findIndex((end) => end < entry.start);
      if (lane === -1) {
        lane = laneEnds.length;
        laneEnds.push(entry.end);
      } else {
        laneEnds[lane] = entry.end;
      }
      return { entry, lane };
    });
    const laneCount = laneEnds.length;
    for (const item of placed) {
      positioned.push({
        entry: item.entry,
        lane: item.lane,
        laneCount,
      });
    }
    cluster = [];
    clusterEnd = -Infinity;
  };

  for (const entry of sorted) {
    if (cluster.length === 0 || entry.start <= clusterEnd) {
      cluster.push(entry);
      clusterEnd = Math.max(clusterEnd, entry.end);
    } else {
      flush();
      cluster.push(entry);
      clusterEnd = entry.end;
    }
  }
  flush();

  positioned.sort(
    (left, right) =>
      left.entry.start - right.entry.start ||
      left.lane - right.lane ||
      left.entry.key.localeCompare(right.entry.key),
  );
  return positioned;
}

const ENTRY_STYLES: Record<GridEntry['kind'], string> = {
  course:
    'border-[#9ec4f5] border-l-[#3b82f6] bg-[#eaf3ff] text-[#17457e] hover:bg-[#dfeeff]',
  lab: 'border-[#8fd7c6] border-l-[#0f9b82] bg-[#e4f8f2] text-[#0d6354] hover:bg-[#d6f3ea]',
  exam: 'border-[#c5b1f2] border-l-[#7c4dff] bg-[#f1eaff] text-[#512a9c] hover:bg-[#e8ddff]',
};

const ENTRY_KIND_LABELS: Record<GridEntry['kind'], string> = {
  course: '课表课程',
  lab: '实验',
  exam: '考试',
};

export interface WeekGridProps {
  dates: string[];
  courses: TimetableCourse[];
  tasks: CalendarTask[];
  firstMonday: string;
  today: string;
  onCourseSelect: (course: TimetableCourse) => void;
  onTaskSelect: (task: CalendarTask) => void;
}

export function WeekGrid({
  dates,
  courses,
  tasks,
  firstMonday,
  today,
  onCourseSelect,
  onTaskSelect,
}: WeekGridProps): ReactNode {
  const rows = useMemo(() => periodRows(courses, tasks), [courses, tasks]);
  const lastPeriod = rows[rows.length - 1] ?? BASE_PERIOD_COUNT;
  const entries = useMemo(
    () => buildWeekGridEntries(dates, courses, tasks, firstMonday),
    [dates, courses, tasks, firstMonday],
  );
  const conflicts = useMemo(() => findWeekGridConflicts(entries), [entries]);
  const entriesByDay = useMemo(() => {
    const map = new Map<number, GridEntry[]>();
    for (const entry of entries) {
      const list = map.get(entry.dayIndex);
      if (list) list.push(entry);
      else map.set(entry.dayIndex, [entry]);
    }
    return map;
  }, [entries]);
  const selectEntry = (entry: GridEntry) => {
    if (entry.task) onTaskSelect(entry.task);
    else if (entry.timetableCourse) onCourseSelect(entry.timetableCourse);
  };

  return (
    <div
      aria-label="周课表"
      className="overflow-auto rounded-xl border border-line bg-panel"
      style={{ maxHeight: 'max(420px, calc(100dvh - 130px))' }}
    >
      {conflicts.length > 0 ? (
        <section
          role="alert"
          aria-label="排课冲突自检"
          className="border-b-2 border-[#e28b8b] bg-[#fff2f2] px-2.5 py-1.5 text-[11px] text-[#9b1c1c]"
        >
          <div className="flex flex-wrap items-start gap-x-2 gap-y-1">
            <strong className="shrink-0 rounded bg-[#d64545] px-1.5 py-0.5 text-[10.5px] font-semibold text-white">
              冲突自检 · {conflicts.length} 处
            </strong>
            <ul className="flex min-w-0 flex-1 flex-wrap gap-1">
              {conflicts.map((conflict) => (
                <li
                  key={`${conflict.left.key}::${conflict.right.key}`}
                  className="flex flex-wrap items-center gap-1 rounded border border-[#efb4b4] bg-white/85 px-1.5 py-0.5"
                >
                  <span className="font-semibold tabular-nums">
                    {conflict.date} 第 {conflict.overlapStart}{conflict.overlapStart !== conflict.overlapEnd && `–${conflict.overlapEnd}`} 节
                  </span>
                  {[conflict.left, conflict.right].map((entry, index) => (
                    <span key={entry.key} className="flex items-center gap-1">
                      {index === 1 ? <span aria-hidden="true">↔</span> : null}
                      <button
                        type="button"
                        onClick={() => selectEntry(entry)}
                        className="focus-ring inline-flex items-center gap-1 rounded px-1 py-0.5 font-medium underline decoration-dotted underline-offset-2 hover:bg-[#ffe1e1]"
                        title={`查看${ENTRY_KIND_LABELS[entry.kind]}：${entry.title || entry.course}`}
                      >
                        <span className="rounded bg-[#fde3e3] px-1 text-[10px] font-semibold">
                          {ENTRY_KIND_LABELS[entry.kind]}
                        </span>
                        {entry.course || entry.title}
                      </button>
                    </span>
                  ))}
                </li>
              ))}
            </ul>
          </div>
        </section>
      ) : null}
      <div className="min-w-[732px]">
        <div className="sticky top-0 z-30 flex border-b-2 border-line bg-panel/95 backdrop-blur">
          <div className="sticky left-0 z-40 w-[88px] shrink-0 border-r border-line bg-panel px-2 py-2 text-[11px] font-semibold text-ink-soft">
            节次 / 时间
          </div>
          <div
            className="grid flex-1"
            style={{ gridTemplateColumns: 'repeat(7, minmax(0, 1fr))' }}
          >
            {dates.map((date, index) => {
              const ms = parseDateMs(date);
              const parsedDate = ms !== null ? new Date(ms) : null;
              const isToday = date === today;
              const weekend = index >= 5;
              return (
                <div
                  key={date}
                  className={cx(
                    'border-r border-line px-2 py-2 text-center last:border-r-0',
                    isToday && 'bg-accent-soft/60',
                    weekend && !isToday && 'bg-[#fafafc]',
                  )}
                >
                  <p
                    className={cx(
                      'text-[11.5px] font-semibold',
                      isToday
                        ? 'text-accent-strong'
                        : weekend
                          ? 'text-muted'
                          : 'text-ink-soft',
                    )}
                  >
                    {WEEKDAY_NAMES[index] ?? ''}
                    {isToday ? ' · 今天' : ''}
                  </p>
                  <p
                    className={cx(
                      'text-[13px] font-semibold tabular-nums',
                      isToday ? 'text-accent-strong' : 'text-ink',
                    )}
                  >
                    {parsedDate
                      ? `${parsedDate.getUTCMonth() + 1}/${parsedDate.getUTCDate()}`
                      : date}
                  </p>
                </div>
              );
            })}
          </div>
        </div>

        <div className="flex">
          <div className="sticky left-0 z-20 w-[88px] shrink-0 border-r border-line bg-panel">
            {rows.filter(period => period % 2 === 1).map((period, index) => (
              <div key={period} style={{ height: GRID_ROW_HEIGHT * 2 }}
                className="flex flex-col items-center justify-center gap-1 border-b-2 border-line last:border-0">
                <span className="font-semibold text-ink">{period}–{period + 1} 节</span>
                <span className="text-xs tabular-nums text-ink-soft">{BLOCK_TIMES[index] ?? '加课'}</span>
              </div>
            ))}
          </div>

          <div
            className="grid flex-1"
            style={{ gridTemplateColumns: 'repeat(7, minmax(0, 1fr))' }}
          >
            {dates.map((date, dayIndex) => {
              const dayEntries = entriesByDay.get(dayIndex) ?? [];
              const positioned = layoutDayEntries(dayEntries);
              return (
                <div
                  key={date}
                  className={cx(
                    'relative border-r border-line last:border-r-0',
                    dayIndex >= 5 && 'bg-[#fafafc]/70',
                  )}
                  style={{ height: rows.length * GRID_ROW_HEIGHT }}
                >
                  {rows.map((period) => {
                    const isLast = period === lastPeriod;
                    return (
                      <div
                        key={period}
                        aria-hidden="true"
                        style={{ height: GRID_ROW_HEIGHT }}
                        className={cx(
                          isLast
                            ? 'border-b-0'
                            : period % 2 === 0
                              ? 'border-b-2 border-line'
                              : 'border-b border-line-soft',
                        )}
                      />
                    );
                  })}
                  {positioned.map(({ entry, lane, laneCount }) => (
                    <button
                      key={entry.key}
                      type="button"
                      onClick={() => selectEntry(entry)}
                      style={{
                        top: (entry.start - 1) * GRID_ROW_HEIGHT + 3,
                        height:
                          (entry.end - entry.start + 1) * GRID_ROW_HEIGHT - 6,
                        left: `calc(${(lane / laneCount) * 100}% + 2px)`,
                        width: `calc(${100 / laneCount}% - 4px)`,
                      }}
                      className={cx(
                        'focus-ring absolute z-10 flex flex-col overflow-hidden rounded-lg border border-l-[3px] px-1.5 py-1 text-left shadow-sm transition-shadow hover:shadow-md',
                        ENTRY_STYLES[entry.kind],
                      )}
                    >
                      {entry.kind !== 'course' ? (
                        <span className="text-[9.5px] font-semibold uppercase tracking-wide opacity-80">
                          {entry.kind === 'lab' ? '实验' : '考试'}
                        </span>
                      ) : null}
                      <span className="line-clamp-3 break-words text-xs font-semibold leading-snug">
                        {entry.kind === 'course' ? entry.title : entry.course || entry.title}
                      </span>
                      {entry.kind !== 'course' && entry.course && entry.title !== entry.course && (
                        <span className="mt-1 line-clamp-2 text-[11px] leading-tight">{entry.title}</span>
                      )}
                      <span className="mt-1 line-clamp-2 break-words text-[11px] leading-tight opacity-90">
                        {entry.location || `第 ${entry.start}–${entry.end} 节`}
                      </span>
                    </button>
                  ))}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
