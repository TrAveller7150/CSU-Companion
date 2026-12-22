/** 确定性候选规则与截止时间提示解析，规则对照 csu_companion/domain.py。 */

import type {
  CandidateDisplayKind,
  CandidateKind,
  ManualCandidate,
  RuleCandidate,
} from './types';

const WORD = '[\\p{L}\\p{N}_]';

const HOMEWORK_RE = new RegExp(
  `作业|实验|报告|论文|习题|练习|课程设计|大作业|提交|截止|(?<!${WORD})ddl(?!${WORD})`,
  'iu',
);
const EXAM_RE = new RegExp(
  `考试|测验|期中|期末|小测|随堂测|考场|监考|(?<!${WORD})exam(?!${WORD})|(?<!${WORD})quiz(?!${WORD})`,
  'iu',
);
const POSTPONE_RE = /改到|改成|改至|改期|延期|推迟|顺延|延后|调整到|调到|延至|改时间/iu;

interface RuleDefinition {
  kind: CandidateKind;
  pattern: RegExp;
  label: string;
}

const RULE_DEFINITIONS: readonly RuleDefinition[] = [
  { kind: 'homework', pattern: HOMEWORK_RE, label: '作业与提交' },
  { kind: 'exam', pattern: EXAM_RE, label: '考试安排' },
  { kind: 'postponement', pattern: POSTPONE_RE, label: '延期调整' },
];

export const CANDIDATE_KIND_LABELS: Record<CandidateDisplayKind, string> = {
  homework: '作业',
  exam: '考试',
  postponement: '延期',
  manual: '人工',
};

export const CANDIDATE_FULL_LABELS: Record<CandidateDisplayKind, string> = {
  homework: '作业候选',
  exam: '考试候选',
  postponement: '延期候选',
  manual: '人工候选',
};

export const MANUAL_CANDIDATE_RULE = '人工标记：候选';

const ABS_DATE_RE =
  /(?<!\d)(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?(?:\s*(上午|下午|晚上|中午)?\s*(\d{1,2})\s*[:：]\s*(\d{2}))?/;
const MONTH_DAY_RE =
  /(?<!\d)(\d{1,2})\s*月\s*(\d{1,2})\s*日(?:\s*(上午|下午|晚上|中午)?\s*(\d{1,2})\s*[:：]\s*(\d{2}))?/;
const RELATIVE_RE =
  /(今天|明天|后天)(?:\s*(上午|下午|晚上|中午)?\s*(\d{1,2})\s*[:：]\s*(\d{2}))?/;
const WEEKDAY_RE =
  /(?:周|星期|礼拜)([一二三四五六日天])(?:\s*(上午|下午|晚上|中午)?\s*(\d{1,2})\s*[:：]\s*(\d{2}))?/;

const WEEKDAYS: Record<string, number> = {
  一: 0,
  二: 1,
  三: 2,
  四: 3,
  五: 4,
  六: 5,
  日: 6,
  天: 6,
};
const PERIOD_OFFSET: Record<string, number> = {
  上午: 0,
  下午: 12,
  晚上: 12,
  中午: 12,
};
const RELATIVE_DAYS: Record<string, number> = {
  今天: 0,
  明天: 1,
  后天: 2,
};

function makeUtcMilliseconds(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
): number | null {
  if (
    year < 1 ||
    year > 9999 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59
  ) {
    return null;
  }
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, 0, 0);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day ||
    date.getUTCHours() !== hour ||
    date.getUTCMinutes() !== minute
  ) {
    return null;
  }
  return date.getTime();
}

function browserLocalOffsetSeconds(sentAt: number): number {
  return -new Date(sentAt * 1000).getTimezoneOffset() * 60;
}

interface CalendarParts {
  year: number;
  month: number;
  day: number;
}

/**
 * 按发送时刻所在本地时区的固定偏移解析。
 * offsetSeconds 便于测试与离线复现；不传时使用浏览器本地时区。
 */
export function parseDeadlineHint(
  text: string,
  sentAt: number,
  offsetSeconds?: number,
): number | null {
  if (typeof text !== 'string' || !text.trim()) {
    return null;
  }
  const offset = offsetSeconds ?? browserLocalOffsetSeconds(sentAt);
  const base = new Date((sentAt + offset) * 1000);
  if (Number.isNaN(base.getTime())) {
    return null;
  }
  const baseYear = base.getUTCFullYear();
  const baseMonth = base.getUTCMonth() + 1;
  const baseDay = base.getUTCDate();
  const baseWeekday = (base.getUTCDay() + 6) % 7;

  const makeTime = (
    year: number,
    month: number,
    day: number,
    hour: number | null,
    minute: number | null,
    period: string | null,
  ): number | null => {
    let hours = hour === null ? 23 : hour;
    const minutes = minute === null ? 59 : minute;
    const shift = period === null ? undefined : PERIOD_OFFSET[period];
    if (shift !== undefined && hour !== null && hours < 12) {
      hours += shift;
    }
    if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
      return null;
    }
    const utc = makeUtcMilliseconds(year, month, day, hours, minutes);
    if (utc === null) {
      return null;
    }
    return Math.trunc(utc / 1000) - offset;
  };

  const shiftDay = (deltaDays: number): CalendarParts | null => {
    const midnight = makeUtcMilliseconds(baseYear, baseMonth, baseDay, 0, 0);
    if (midnight === null) {
      return null;
    }
    const target = new Date(midnight + deltaDays * 86_400_000);
    return {
      year: target.getUTCFullYear(),
      month: target.getUTCMonth() + 1,
      day: target.getUTCDate(),
    };
  };

  const absolute = ABS_DATE_RE.exec(text);
  if (absolute) {
    const candidate = makeTime(
      Number(absolute[1]),
      Number(absolute[2]),
      Number(absolute[3]),
      absolute[5] ? Number(absolute[5]) : null,
      absolute[6] ? Number(absolute[6]) : null,
      absolute[4] ?? null,
    );
    if (candidate !== null) {
      return candidate;
    }
  }

  const monthDay = MONTH_DAY_RE.exec(text);
  if (monthDay) {
    const month = Number(monthDay[1]);
    const day = Number(monthDay[2]);
    const hour = monthDay[4] ? Number(monthDay[4]) : null;
    const minute = monthDay[5] ? Number(monthDay[5]) : null;
    const period = monthDay[3] ?? null;
    let candidate = makeTime(baseYear, month, day, hour, minute, period);
    if (candidate !== null) {
      if (candidate < sentAt - 180 * 86_400) {
        candidate = makeTime(baseYear + 1, month, day, hour, minute, period);
      }
      return candidate;
    }
  }

  const relative = RELATIVE_RE.exec(text);
  if (relative) {
    const deltaDays = RELATIVE_DAYS[relative[1]];
    if (deltaDays !== undefined) {
      const target = shiftDay(deltaDays);
      if (target !== null) {
        const candidate = makeTime(
          target.year,
          target.month,
          target.day,
          relative[3] ? Number(relative[3]) : null,
          relative[4] ? Number(relative[4]) : null,
          relative[2] ?? null,
        );
        if (candidate !== null) {
          return candidate;
        }
      }
    }
  }

  const weekday = WEEKDAY_RE.exec(text);
  if (weekday) {
    const targetIndex = WEEKDAYS[weekday[1]];
    if (targetIndex !== undefined) {
      const deltaDays = (targetIndex - baseWeekday + 7) % 7;
      const target = shiftDay(deltaDays);
      if (target !== null) {
        let candidate = makeTime(
          target.year,
          target.month,
          target.day,
          weekday[3] ? Number(weekday[3]) : null,
          weekday[4] ? Number(weekday[4]) : null,
          weekday[2] ?? null,
        );
        if (candidate !== null) {
          if (deltaDays === 0 && candidate < sentAt) {
            candidate += 7 * 86_400;
          }
          return candidate;
        }
      }
    }
  }

  return null;
}

/** 按确定性关键词规则标记作业、考试与延期候选。 */
export function detectCandidates(
  text: string,
  sentAt: number,
  offsetSeconds?: number,
): RuleCandidate[] {
  if (typeof text !== 'string' || !text.trim()) {
    return [];
  }
  const suggestedDeadline = parseDeadlineHint(text, sentAt, offsetSeconds);
  const found: RuleCandidate[] = [];
  for (const rule of RULE_DEFINITIONS) {
    const match = rule.pattern.exec(text);
    if (match) {
      found.push({
        source: 'rule',
        kind: rule.kind,
        ruleName: `${rule.label}：${match[0]}`,
        suggestedDeadline,
      });
    }
  }
  return found;
}

/** 手工标记产生的会话内候选（不覆盖、不去重规则候选）。 */
export function createManualCandidate(text: string, sentAt: number): ManualCandidate {
  return {
    source: 'manual',
    kind: 'manual',
    ruleName: MANUAL_CANDIDATE_RULE,
    suggestedDeadline: parseDeadlineHint(text, sentAt),
  };
}
