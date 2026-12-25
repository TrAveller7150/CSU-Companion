/** 群消息和教学日均按北京时间显示。 */

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function formatLocalDateTime(value: number | string, withSeconds = false): string {
  const raw = String(value ?? '').trim();
  if (!raw) return '时间未知';
  const n = Number(raw);
  const ms = Number.isFinite(n) ? (n >= 1e12 ? n : n * 1000) : Date.parse(raw);
  const date = new Date(ms + 8 * 3600 * 1000);
  if (!Number.isFinite(date.getTime())) return '时间未知';
  const base = `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())} ${pad2(
    date.getUTCHours(),
  )}:${pad2(date.getUTCMinutes())}`;
  return withSeconds ? `${base}:${pad2(date.getUTCSeconds())}` : base;
}

export function formatLocalTime(epochSeconds: number): string {
  const date = new Date((epochSeconds + 8 * 3600) * 1000);
  return `${pad2(date.getUTCHours())}:${pad2(date.getUTCMinutes())}`;
}

const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

export function localDayKey(epochSeconds: number): string {
  const date = new Date((epochSeconds + 8 * 3600) * 1000);
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

export function formatDayLabel(epochSeconds: number): string {
  const date = new Date((epochSeconds + 8 * 3600) * 1000);
  return `${date.getUTCFullYear()}年${date.getUTCMonth() + 1}月${date.getUTCDate()}日 · ${
    WEEKDAY_LABELS[date.getUTCDay()]
  }`;
}
