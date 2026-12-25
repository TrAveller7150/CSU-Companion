import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { WeekTable } from '../src/mobile/WeekTable';

type Lesson = {
  date: string;
  start: number;
  end: number;
  kind: 'course' | 'exam' | 'lab';
  course: string;
  title: string;
  location: string;
};

const WEEK_DATES = [
  '2026-10-12',
  '2026-10-13',
  '2026-10-14',
  '2026-10-15',
  '2026-10-16',
  '2026-10-17',
  '2026-10-18',
];

function lesson(overrides: Partial<Lesson> = {}): Lesson {
  return {
    date: '2026-10-12',
    start: 1,
    end: 2,
    kind: 'course',
    course: '数据库',
    title: '数据库',
    location: '教学楼502',
    ...overrides,
  };
}

function render(lessons: Lesson[], today = '2026-10-12'): string {
  return renderToStaticMarkup(
    createElement(WeekTable, {
      dates: WEEK_DATES,
      lessons,
      today,
      onDay: () => {},
    }),
  );
}

describe('WeekTable 手机周课表', () => {
  it('表头显示周一至周日、日期并强调今天', () => {
    const html = render([], '2026-10-14');
    for (const weekday of ['星期一', '星期二', '星期三', '星期四', '星期五', '星期六', '星期日']) {
      expect(html).toContain(weekday);
    }
    expect(html).toContain('10/12');
    expect(html).toContain('10/18');
    expect(html).toContain('csu-week-head-day is-today');
    expect(html).toContain('aria-current="date"');
    expect(html).toContain('今天');
  });

  it('无课也完整显示五大节和两行起止时间', () => {
    const html = render([]);
    for (const label of ['1–2', '3–4', '5–6', '7–8', '9–10']) {
      expect(html).toContain(label);
    }
    for (const time of ['08:00', '09:40', '10:00', '11:40', '14:00', '15:40', '16:00', '17:40', '19:00', '20:40']) {
      expect(html).toContain(time);
    }
    expect(html).not.toContain('11–12');
  });

  it('按本周数据扩展到 11-12 节且不渲染其他周的课程', () => {
    const html = render([
      lesson({ date: '2026-10-13', start: 11, end: 12, course: '晚间选修', title: '晚间选修', location: '教学楼601' }),
      lesson({ date: '2026-10-19', start: 1, end: 2, course: '下周课程', title: '下周课程' }),
    ]);
    expect(html).toContain('11–12');
    expect(html).toContain('晚间选修');
    expect(html).toContain('教学楼601');
    expect(html).not.toContain('下周课程');
    expect(html).not.toContain('21:00');
    expect(html).not.toContain('22:40');
  });

  it('区分课程、实验、考试并显示课程名和地点', () => {
    const html = render([
      lesson({ date: '2026-10-12', kind: 'course', course: '数据结构', title: '第一章', location: '教学楼A' }),
      lesson({ date: '2026-10-13', kind: 'lab', course: '数据库', title: '数据库实验', location: '实验室101' }),
      lesson({ date: '2026-10-14', kind: 'exam', course: '操作系统', title: '期中考试', location: '一教201' }),
    ]);
    expect(html).toContain('csu-week-card--course');
    expect(html).toContain('csu-week-card--lab');
    expect(html).toContain('csu-week-card--exam');
    expect(html).toContain('数据结构');
    expect(html).toContain('教学楼A');
    expect(html).toContain('数据库实验');
    expect(html).toContain('实验室101');
    expect(html).toContain('>实验<');
    expect(html).toContain('>考试<');
  });

  it('跨节纵向合并，部分重叠分栏显示并标记冲突', () => {
    const html = render([
      lesson({ date: '2026-10-12', start: 1, end: 4, course: '数据库', location: '教学楼502' }),
      lesson({ date: '2026-10-12', start: 3, end: 4, course: '操作系统', title: '操作系统', location: '教学楼503' }),
      lesson({ date: '2026-10-12', start: 5, end: 6, course: '网络', title: '网络', location: '教学楼504' }),
    ]);
    expect(html).toContain('height:calc(40% - 4px)');
    expect(html).toContain('width:calc(50% - 2px)');
    expect(html.match(/is-conflict/g)).toHaveLength(2);
    expect(html.match(/csu-week-conflict-badge/g)).toHaveLength(2);
    expect(html).toContain('冲突');
    expect(html).toContain('网络');
  });

  it('表头和课程卡片均为按钮', () => {
    const html = render([lesson()]);
    expect(html.match(/<button/g)?.length).toBe(8);
    expect(html).toContain('type="button"');
  });

  it('次标题仅保留在无障碍标签中，地点完整展示', () => {
    const html = render([
      lesson({
        date: '2026-10-12',
        course: '数据结构',
        title: '第一章',
        location: '科教南202',
      }),
    ]);
    expect(html).not.toContain('csu-week-card-sub');
    expect(html).not.toContain('>第一章<');
    expect(html).toContain('第一章');
    expect(html).toContain('>科教南202<');
  });

  it('冲突卡片保留红色叹号警示且可点击查看详情', () => {
    const html = render([
      lesson({ date: '2026-10-12', start: 1, end: 2, course: '数据库', title: '数据库', location: '科教南202' }),
      lesson({ date: '2026-10-12', start: 1, end: 2, course: '操作系统', title: '操作系统', location: '科教南203' }),
    ]);
    expect(html.match(/csu-week-conflict-badge/g)).toHaveLength(2);
    expect(html.match(/>!<\/span>/g)).toHaveLength(2);
    expect(html.match(/时间冲突/g)).toHaveLength(2);
  });
});
