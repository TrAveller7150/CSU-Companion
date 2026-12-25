import { localDayKey } from '../lib/format';

type Sample = { group?: string; text: string; time: number };
const priority = { urgent: 0, ready: 1, waiting: 2 };

// Each call is scoped to one platform. Never combine private or unidentified notifications.
export function noticeBatches(samples: Sample[], now = Date.now()) {
  const groups = new Map<string, Sample[]>();
  const seen = new Set<string>();
  for (const message of [...samples].sort((a, b) => a.time - b.time)) {
    const {group, text, time} = message;
    if (!group || !text.trim() || !Number.isFinite(time)) continue;
    const id = JSON.stringify([group,time,text]);
    if (seen.has(id)) continue;
    seen.add(id);
    const key = localDayKey(time / 1000) + group;
    const messages = groups.get(key) ?? [];
    messages.push(message);
    groups.set(key, messages);
  }
  return [...groups.values()].map(messages => {
    const urgent = messages.some(m => /紧急|立即|临时|取消|调课|停课|改到|提前|(?:今天|今日|今晚|明早|马上).*(?:实验|考试|截止|上课|提交)/.test(m.text));
    const status: keyof typeof priority = urgent ? 'urgent'
      : now - messages[messages.length - 1].time >= 120000 ? 'ready' : 'waiting';
    return { messages, status };
  }).sort((a,b) => priority[a.status] - priority[b.status]);
}
