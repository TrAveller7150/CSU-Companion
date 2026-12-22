import { describe, expect, it } from 'vitest';
import {
  CANDIDATE_FULL_LABELS,
  CANDIDATE_KIND_LABELS,
  createManualCandidate,
  detectCandidates,
  parseDeadlineHint,
} from '../src/domain/rules';
import { BASE_START } from './fixtures';

const CST = 8 * 3600;

describe('截止时间提示解析', () => {
  it('解析绝对日期与时段', () => {
    expect(parseDeadlineHint('请在2026-12-20 18:30前提交', BASE_START, CST)).toBe(1_797_762_600);
    expect(parseDeadlineHint('2026年12月20日 下午6:30截止', BASE_START, CST)).toBe(1_797_762_600);
  });

  it('解析月日并按时段偏移', () => {
    expect(parseDeadlineHint('12月21日 下午3:30 答辩', BASE_START, CST)).toBe(1_797_838_200);
    const nextYear = parseDeadlineHint('1月5日 交报告', BASE_START, CST);
    expect(nextYear).not.toBeNull();
    expect(new Date(((nextYear ?? 0) + CST) * 1000).getUTCFullYear()).toBe(2027);
  });

  it('解析相对日期与默认 23:59', () => {
    expect(parseDeadlineHint('明天上午9:30前交', BASE_START, CST)).toBe(1_797_643_800);
    expect(parseDeadlineHint('今天 09:00 查收', BASE_START, CST)).toBe(1_797_555_600);
    expect(parseDeadlineHint('今天 07:00 已过时间', BASE_START, CST)).toBe(1_797_548_400);
    expect(parseDeadlineHint('后天交', BASE_START, CST)).toBe(
      BASE_START + 2 * 86_400 + 57_540,
    );
  });

  it('解析星期：本周未来时间与已过时间顺延一周', () => {
    expect(parseDeadlineHint('周四提交', BASE_START, CST)).toBe(1_798_127_940);
    expect(parseDeadlineHint('周五 07:00 前', BASE_START, CST)).toBe(1_798_153_200);
    expect(parseDeadlineHint('周五 23:00 前', BASE_START, CST)).toBe(BASE_START + 54_000);
  });

  it('无法确定或非法日期返回 null', () => {
    expect(parseDeadlineHint('', BASE_START, CST)).toBeNull();
    expect(parseDeadlineHint('记得提交实验报告', BASE_START, CST)).toBeNull();
    expect(parseDeadlineHint('2026-02-30 10:00 交', BASE_START, CST)).toBeNull();
    expect(parseDeadlineHint('2月29日 交', BASE_START, CST)).toBeNull();
  });
});

describe('规则候选', () => {
  it('识别作业关键词并给出规则名与建议截止', () => {
    const candidates = detectCandidates('第三次实验周四提交📚', BASE_START, CST);
    expect(candidates).toEqual([
      {
        source: 'rule',
        kind: 'homework',
        ruleName: '作业与提交：实验',
        suggestedDeadline: 1_798_127_940,
      },
    ]);
  });

  it('识别延期关键词', () => {
    const candidates = detectCandidates('改到周五，地点不变', BASE_START, CST);
    expect(candidates).toEqual([
      {
        source: 'rule',
        kind: 'postponement',
        ruleName: '延期调整：改到',
        suggestedDeadline: 1_797_609_540,
      },
    ]);
  });

  it('同一消息可同时命中多类规则并共享建议截止', () => {
    const candidates = detectCandidates('明天考试，记得提交报告', BASE_START, CST);
    expect(candidates.map((candidate) => candidate.kind)).toEqual(['homework', 'exam']);
    expect(candidates.map((candidate) => candidate.ruleName)).toEqual([
      '作业与提交：提交',
      '考试安排：考试',
    ]);
    expect(candidates.every((candidate) => candidate.suggestedDeadline === 1_797_695_940)).toBe(
      true,
    );
  });

  it('英文关键词不区分大小写，并按 Unicode 词边界匹配', () => {
    const matched = detectCandidates('DDL 明天截止', BASE_START, CST);
    expect(matched[0]).toMatchObject({
      kind: 'homework',
      ruleName: '作业与提交：DDL',
    });
    expect(detectCandidates('交ddl', BASE_START, CST)).toEqual([]);
    expect(detectCandidates('Exam 安排', BASE_START, CST)[0]).toMatchObject({
      kind: 'exam',
      ruleName: '考试安排：Exam',
    });
  });

  it('无命中返回空数组；空文本也返回空数组', () => {
    expect(detectCandidates('晚上一起吃饭吗', BASE_START, CST)).toEqual([]);
    expect(detectCandidates('   ', BASE_START, CST)).toEqual([]);
  });

  it('手工候选独立于规则候选并带解析提示', () => {
    const manual = createManualCandidate('改到周五，地点不变', BASE_START);
    expect(manual.source).toBe('manual');
    expect(manual.kind).toBe('manual');
    expect(manual.ruleName).toBe('人工标记：候选');
    expect(typeof manual.suggestedDeadline).toBe('number');
  });

  it('候选显示标签覆盖四类', () => {
    expect(CANDIDATE_KIND_LABELS).toEqual({
      homework: '作业',
      exam: '考试',
      postponement: '延期',
      manual: '人工',
    });
    expect(CANDIDATE_FULL_LABELS.manual).toBe('人工候选');
  });
});
