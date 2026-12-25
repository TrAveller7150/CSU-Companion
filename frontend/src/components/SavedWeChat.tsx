import { formatLocalDateTime } from '../lib/format';

interface Props {
  groups: { id: string; name: string; messageCount: number; projectableCount: number; lastSyncAt: number | null }[];
  selected: string[];
  busy: boolean;
  toggle: (id: string) => void;
  analyze: () => void;
}

export function SavedWeChat({ groups, selected, busy, toggle, analyze }: Props) {
  return (
    <section className="space-y-3 rounded-xl border border-line bg-white p-4 text-sm">
      <h3 className="font-semibold">本机已有的微信记录</h3>
      {groups.map(g => (
        <label key={g.id} className="flex items-center gap-3 rounded-lg bg-canvas p-3">
          <input type="checkbox" disabled={busy} checked={selected.includes(g.id)} onChange={() => toggle(g.id)} />
          <span>{g.name}
            <small className="block text-ink-soft">{g.messageCount} 条记录 · {g.projectableCount} 条文字/公告/OCR 可分析</small>
            {g.lastSyncAt && <small className="block text-ink-soft">保存于 {formatLocalDateTime(g.lastSyncAt)}</small>}
          </span>
        </label>
      ))}
      <p className="text-xs leading-5 text-ink-soft">点击分析会将所选群已保存的文字、公告正文、图片 OCR 文字及时间交给当前模型，可能产生费用。</p>
      <button type="button" disabled={busy || !groups.some(g => selected.includes(g.id) && g.projectableCount > 0)}
        onClick={analyze} className="rounded-lg bg-accent px-4 py-2 text-white disabled:opacity-45">
        {busy ? '处理中…' : '分析已选记录'}
      </button>
    </section>
  );
}
