import {
  MAX_PERIOD_COUNT,
  isScheduledPlacement,
  weekNumberForDate,
  type CalendarTask,
  type TimetableCourse,
} from './calendar';

export const BASE_PERIOD_COUNT = 10;
export const GRID_ROW_HEIGHT = 51;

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
    const weekNumber = weekNumberForDate(date, firstMonday);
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
