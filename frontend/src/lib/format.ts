/** 本地时间展示工具（使用浏览器本地时区，不引入外部日期库）。 */

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function formatLocalDateTime(epochSeconds: number, withSeconds = false): string {
  const date = new Date(epochSeconds * 1000);
  const base = `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(
    date.getHours(),
  )}:${pad2(date.getMinutes())}`;
  return withSeconds ? `${base}:${pad2(date.getSeconds())}` : base;
}

export function formatLocalTime(epochSeconds: number): string {
  const date = new Date(epochSeconds * 1000);
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

export function localDayKey(epochSeconds: number): string {
  const date = new Date(epochSeconds * 1000);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function formatDayLabel(epochSeconds: number): string {
  const date = new Date(epochSeconds * 1000);
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 · ${
    WEEKDAY_LABELS[date.getDay()]
  }`;
}
