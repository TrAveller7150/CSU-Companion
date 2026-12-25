import { expect, test } from 'vitest';
import { formatLocalDateTime, localDayKey } from '../src/lib/format';

test('兼容历史消息的秒数字符串及无效时间', () => {
  expect(formatLocalDateTime('1797816461')).toBe('2026-12-21 09:27');
  expect(formatLocalDateTime('1797816461000')).toBe('2026-12-21 09:27');
  expect(formatLocalDateTime('')).toBe('时间未知');
  expect(formatLocalDateTime('bad')).toBe('时间未知');
});

test('消息与教学日统一按北京时间显示', () => {
  expect(formatLocalDateTime(Date.parse('2026-12-09T10:07:00Z') / 1000)).toBe('2026-12-09 18:07');
  expect(localDayKey(Date.parse('2026-12-09T16:01:00Z') / 1000)).toBe('2026-12-10');
});
