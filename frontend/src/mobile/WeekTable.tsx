import { useMemo } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import type { Snapshot } from './store';
import './weekTable.css';

type Lesson = Snapshot['lessons'][number];

const WEEKDAY_NAMES = [
  '星期一',
  '星期二',
  '星期三',
  '星期四',
  '星期五',
  '星期六',
  '星期日',
] as const;

const BASE_BLOCKS = [
  { label: '1–2', start: '08:00', end: '09:40' },
  { label: '3–4', start: '10:00', end: '11:40' },
  { label: '5–6', start: '14:00', end: '15:40' },
  { label: '7–8', start: '16:00', end: '17:40' },
  { label: '9–10', start: '19:00', end: '20:40' },
  { label: '11–12', start: '', end: '' },
] as const;

const KIND_LABEL: Record<Lesson['kind'], string> = {
  course: '课程',
  lab: '实验',
  exam: '考试',
};

interface Entry {
  key: string;
  lesson: Lesson;
  dayIndex: number;
  start: number;
  end: number;
}

interface PositionedEntry {
  entry: Entry;
  lane: number;
  laneCount: number;
  conflict: boolean;
}

function dateText(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return value;
  return `${Number(match[2])}/${Number(match[3])}`;
}

function buildEntries(dates: string[], lessons: Lesson[]): Entry[] {
  const dateIndex = new Map<string, number>();
  dates.forEach((date, index) => dateIndex.set(date, index));
  const entries: Entry[] = [];
  lessons.forEach((lesson, index) => {
    const dayIndex = dateIndex.get(lesson.date);
    if (dayIndex === undefined) return;
    if (
      !Number.isInteger(lesson.start) ||
      !Number.isInteger(lesson.end) ||
      lesson.start < 1 ||
      lesson.end > 12 ||
      lesson.start > lesson.end
    ) {
      return;
    }
    entries.push({
      key: `${index}-${lesson.date}-${lesson.start}-${lesson.end}-${lesson.kind}`,
      lesson,
      dayIndex,
      start: lesson.start,
      end: lesson.end,
    });
  });
  return entries;
}

function layoutDay(entries: Entry[]): PositionedEntry[] {
  const sorted = entries
    .slice()
    .sort(
      (left, right) =>
        left.start - right.start ||
        right.end - left.end ||
        left.key.localeCompare(right.key),
    );

  const positioned: PositionedEntry[] = [];
  let cluster: Entry[] = [];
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
        conflict: cluster.length > 1,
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
  return positioned;
}

export function WeekTable({
  dates,
  lessons,
  today,
  onDay,
}: {
  dates: string[];
  lessons: Snapshot['lessons'];
  today: string;
  onDay: (date: string) => void;
}): ReactNode {
  const { entries, blocks } = useMemo(() => {
    const nextEntries = buildEntries(dates, lessons);
    const hasLate = nextEntries.some((entry) => entry.end >= 11);
    return {
      entries: nextEntries,
      blocks: hasLate ? BASE_BLOCKS : BASE_BLOCKS.slice(0, 5),
    };
  }, [dates, lessons]);

  const positionedByDay = useMemo(() => {
    const byDay = new Map<number, Entry[]>();
    for (const entry of entries) {
      const list = byDay.get(entry.dayIndex);
      if (list) list.push(entry);
      else byDay.set(entry.dayIndex, [entry]);
    }
    const positioned = new Map<number, PositionedEntry[]>();
    for (const [dayIndex, list] of byDay) {
      positioned.set(dayIndex, layoutDay(list));
    }
    return positioned;
  }, [entries]);

  const totalPeriods = blocks.length * 2;

  return (
    <section
      className="csu-week"
      aria-label="周课表"
      style={
        {
          '--csu-blocks': blocks.length,
          '--csu-block-min': blocks.length === 5 ? '76px' : '84px',
        } as CSSProperties
      }
    >
      <div className="csu-week-head">
        <div className="csu-week-corner" aria-hidden="true">
          节次
        </div>
        {dates.map((date, index) => {
          const isToday = date === today;
          const weekday = WEEKDAY_NAMES[index] ?? '';
          const label = dateText(date);
          return (
            <button
              key={date}
              type="button"
              className={`csu-week-head-day${isToday ? ' is-today' : ''}`}
              aria-label={`${weekday} ${label}${isToday ? ' 今天' : ''}，查看当天课表`}
              aria-current={isToday ? 'date' : undefined}
              onClick={() => onDay(date)}
            >
              <span className="csu-week-head-weekday">{weekday}</span>
              <span className="csu-week-head-date">{label}</span>
              {isToday ? <span className="csu-week-head-today">今天</span> : null}
            </button>
          );
        })}
      </div>
      <div className="csu-week-scroll">
        <div className="csu-week-grid">
          <div className="csu-week-times">
            {blocks.map((block) => (
              <div key={block.label} className="csu-week-time">
                <span className="csu-week-period">{block.label}</span>
                {block.start ? <span className="csu-week-clock">{block.start}</span> : null}
                {block.end ? <span className="csu-week-clock">{block.end}</span> : null}
              </div>
            ))}
          </div>
          {dates.map((date, dayIndex) => {
            const isToday = date === today;
            const positioned = positionedByDay.get(dayIndex) ?? [];
            return (
              <div
                key={date}
                className={`csu-week-day${isToday ? ' is-today' : ''}${
                  dayIndex >= 5 ? ' is-weekend' : ''
                }`}
              >
                <div className="csu-week-lines" aria-hidden="true">
                  {blocks.map((block) => (
                    <span key={block.label} className="csu-week-line" />
                  ))}
                </div>
                {positioned.map(({ entry, lane, laneCount, conflict }) => {
                  const lesson = entry.lesson;
                  const course = lesson.course.trim();
                  const title = lesson.title.trim();
                  const primary = course || title || '未命名';
                  const secondary = title && title !== primary ? title : '';
                  const location = lesson.location.trim();
                  const kindLabel = KIND_LABEL[lesson.kind];
                  const top = ((entry.start - 1) / totalPeriods) * 100;
                  const height = ((entry.end - entry.start + 1) / totalPeriods) * 100;
                  const left = (lane / laneCount) * 100;
                  const width = 100 / laneCount;
                  return (
                    <button
                      key={entry.key}
                      type="button"
                      className={`csu-week-card csu-week-card--${lesson.kind}${
                        conflict ? ' is-conflict' : ''
                      }`}
                      style={{
                        top: `calc(${top}% + 2px)`,
                        height: `calc(${height}% - 4px)`,
                        left: `calc(${left}% + 1px)`,
                        width: `calc(${width}% - 2px)`,
                      }}
                      aria-label={`${kindLabel}：${primary}${
                        secondary ? `，${secondary}` : ''
                      }${location ? `，${location}` : ''}，${entry.start}–${entry.end}节${
                        conflict ? '，时间冲突' : ''
                      }`}
                      onClick={() => onDay(date)}
                    >
                      {lesson.kind !== 'course' || conflict ? (
                        <span className="csu-week-card-tags">
                          {lesson.kind !== 'course' ? (
                            <span className="csu-week-card-kind">{kindLabel}</span>
                          ) : null}
                          {conflict ? (
                            <span className="csu-week-conflict-badge" aria-hidden="true">
                              !
                            </span>
                          ) : null}
                        </span>
                      ) : null}
                      <span className="csu-week-card-title">{primary}</span>
                      <span className="csu-week-card-loc">{location || '地点待定'}</span>
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
