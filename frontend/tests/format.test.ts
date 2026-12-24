import { expect, test } from 'vitest';
import { formatLocalDateTime, localDayKey } from '../src/lib/format';

test('消息与教学日统一按北京时间显示', () => {
  expect(formatLocalDateTime(Date.parse('2026-12-09T10:07:00Z') / 1000)).toBe('2026-12-09 18:07');
  expect(localDayKey(Date.parse('2026-12-09T16:01:00Z') / 1000)).toBe('2026-12-10');
});
