import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Loader2, MessageCircle, RefreshCw, Search, ShieldCheck, Users, WifiOff } from 'lucide-react';
import { postAcademic } from './AcademicPanel';
import {
  loadWeChatOverview,
  syncWeChat,
  weChatErrorText,
  WECHAT_DEFAULT_DAYS,
  type WeChatOverviewResponse,
  type WeChatSyncResponse,
} from '../data/wechatSync';
import { cx } from '../lib/cx';
import { formatLocalDateTime } from '../lib/format';

export interface WeChatSetupStepProps {
  token: string;
  model?: string;
  baseUrl?: string;
  finishing: boolean;
  onBack: () => void;
  /** ids 非空 = 导入已导出的明文快照；[] = 完成真实读取/跳过后进入助手。 */
  onFinish: (wechatIds: string[]) => void | Promise<void>;
}

interface SnapshotGroup {
  id: string;
  name: string;
  dates: string[];
  count: number;
}

const PRIMARY =
  'primary-button focus-ring flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-60';
const SECONDARY =
  'focus-ring flex w-full items-center justify-center gap-2 rounded-xl border border-line bg-white px-4 py-2.5 text-sm font-medium text-ink-soft hover:bg-canvas disabled:cursor-not-allowed disabled:opacity-50';
const STATUS =
  'flex items-center gap-2 rounded-xl border border-line-soft bg-canvas px-3.5 py-3 text-xs leading-5 text-ink-soft';
const ALERT = 'flex items-start gap-2 rounded-xl bg-danger-soft px-3 py-2.5 text-xs leading-5 text-danger';

export function WeChatSetupStep({ token, model, baseUrl, finishing, onBack, onFinish }: WeChatSetupStepProps) {
  const [loading, setLoading] = useState(true);
  const [overview, setOverview] = useState<WeChatOverviewResponse>();
  const [overviewError, setOverviewError] = useState('');
  const [snapshots, setSnapshots] = useState<SnapshotGroup[]>([]);
  const [snapshotError, setSnapshotError] = useState('');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [snapshotSelected, setSnapshotSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState<'loading' | 'syncing' | null>('loading');
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [syncResult, setSyncResult] = useState<WeChatSyncResponse | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    setBusy('loading');
    setLoading(true);
    setError('');
    setFeedback('');
    setOverviewError('');
    setSnapshotError('');
    const [overviewResult, snapshotResult] = await Promise.all([
      loadWeChatOverview(token),
      postAcademic<{ groups: SnapshotGroup[] }>(token, 'wechat-sources', {}),
    ]);
    if (!mounted.current) return;
    if (overviewResult.ok) setOverview(overviewResult.data);
    else {
      setOverview(undefined);
      setOverviewError(weChatErrorText(overviewResult));
    }
    if (snapshotResult.ok) setSnapshots(snapshotResult.data.groups ?? []);
    else {
      setSnapshots([]);
      setSnapshotError(snapshotResult.error);
    }
    setBusy(null);
    setLoading(false);
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  const online = overview?.online === true;
  const keyword = query.trim().toLowerCase();
  const groups = online ? overview?.groups ?? [] : [];
  const filtered = keyword
    ? groups.filter(
        (group) =>
          group.groupName.toLowerCase().includes(keyword) || group.groupId.toLowerCase().includes(keyword),
      )
    : groups;
  const disabled = busy !== null || finishing;

  function toggleGroup(groupId: string) {
    setError('');
    setSelected((previous) =>
      previous.includes(groupId) ? previous.filter((id) => id !== groupId) : [...previous, groupId],
    );
  }

  function toggleSnapshot(id: string) {
    setError('');
    setSnapshotSelected((previous) =>
      previous.includes(id) ? previous.filter((item) => item !== id) : [...previous, id],
    );
  }

  async function syncReal() {
    if (disabled || !online || selected.length === 0) return;
    setBusy('syncing');
    setError('');
    setFeedback('');
    setSyncResult(null);
    const result = await syncWeChat(token, {
      groupIds: selected,
      days: WECHAT_DEFAULT_DAYS,
      media: true,
      analyze: false,
    });
    if (!mounted.current) return;
    setBusy(null);
    if (!result.ok) {
      setError(weChatErrorText(result));
      return;
    }
    setSyncResult(result.data);
    if (result.data.errors.length) {
      setError(result.data.errors.map((item) => `${item.groupName}：${item.message}`).join('；'));
      return;
    }
    setFeedback(`已读取 ${result.data.totalExported} 条，新增 ${result.data.totalNew} 条，文字和群公告已保存到本机微信记录。`);
    await onFinish([]);
  }

  async function importSnapshots() {
    if (disabled || snapshotSelected.length === 0) return;
    setError('');
    await onFinish(snapshotSelected);
  }

  return (
    <>
      <h2 className="font-semibold text-ink">
        读取本机微信 <span className="text-xs font-normal text-muted">可选</span>
      </h2>
      <p className="text-xs leading-5 text-ink-soft">
        与 QQ 群同步类似：从本机已登录微信的本地数据库读取所选群最近 {WECHAT_DEFAULT_DAYS} 天的文字和群公告，不需要群机器人，也不会发送消息或修改微信记录。
        同步时还会在本机解密图片并 OCR，识别出的图片文字会与文字/公告一起参与分析（图片本身不发送）。
        {model ? `读取后会与 QQ 消息一起交给 ${model}${baseUrl ? `（${baseUrl}）` : ''} 分析，可能产生费用。` : ''}
      </p>

      {loading ? (
        <div role="status" className={STATUS}>
          <Loader2 size={15} className="shrink-0 animate-spin" aria-hidden="true" />
          正在检查本机微信并加载群列表（首次约需 15–25 秒）…
        </div>
      ) : null}

      {!loading && online ? (
        <>
          <div className="rounded-xl border border-accent-line bg-accent-soft/60 px-3 py-2 text-xs leading-5 text-accent-strong">
            <span className="flex items-center gap-1.5 font-medium">
              <ShieldCheck size={14} aria-hidden="true" />
              微信已连接 · 只读本机库
              {overview?.account ? <span className="font-normal">· 账号 {overview.account.id}</span> : null}
            </span>
          </div>
          <label className="relative block">
            <span className="sr-only">搜索微信群</span>
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" aria-hidden="true" />
            <input
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索群名或群标识…"
              autoComplete="off"
              spellCheck={false}
              disabled={disabled}
              className="focus-ring h-9 w-full rounded-lg border border-line bg-[#f8f8fc] pl-8 pr-3 text-[13px] text-ink outline-none placeholder:text-muted/80 focus:border-accent-line focus:bg-white disabled:opacity-60"
            />
          </label>
          <div className="scroll-area max-h-[34dvh] min-h-[44px] overflow-y-auto rounded-lg border border-line-soft bg-white/60">
            {groups.length === 0 ? (
              <p className="px-2.5 py-3 text-xs leading-5 text-muted">本机微信没有读到可选择的群聊；可在下方导入明文快照或跳过。</p>
            ) : filtered.length === 0 ? (
              <p className="px-2.5 py-3 text-xs text-muted">没有匹配的微信群。</p>
            ) : (
              <div className="space-y-0.5 p-1">
                {filtered.map((group) => {
                  const active = selected.includes(group.groupId);
                  return (
                    <button
                      key={group.groupId}
                      type="button"
                      disabled={disabled}
                      onClick={() => toggleGroup(group.groupId)}
                      aria-pressed={active}
                      title={`${group.groupName} · 群标识 ${group.groupId}`}
                      className={cx(
                        'focus-ring flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors',
                        active ? 'bg-accent-soft text-accent-strong' : 'text-ink-soft hover:bg-white hover:text-ink',
                      )}
                    >
                      <span
                        className={cx(
                          'flex h-5 w-5 shrink-0 items-center justify-center rounded border text-[9px]',
                          active ? 'border-accent-line bg-white/80 text-accent' : 'border-line bg-white/70 text-muted',
                        )}
                        aria-hidden="true"
                      >
                        {active ? <Check size={14} /> : <Users size={12} />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-medium">{group.groupName}</span>
                        <span className="block truncate text-[10px] text-muted">
                          {group.synced
                            ? `已保存 ${group.messageCount} 条 · 可分析 ${group.projectableCount} 条${
                                group.lastSyncAt ? ` · 上次 ${formatLocalDateTime(group.lastSyncAt)}` : ''
                              }`
                            : '尚未读取'}
                          {group.lastMessageAt ? ` · 最近发言 ${formatLocalDateTime(group.lastMessageAt)}` : ''}
                        </span>
                      </span>
                      {group.synced ? (
                        <span className="shrink-0 rounded border border-[#c6e6d8] bg-good-soft px-1 py-px text-[9px] font-medium text-good">已保存</span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          <p className="text-xs text-ink-soft">已选 {selected.length} 个群 · 仅读取所选群、最近 {WECHAT_DEFAULT_DAYS} 天本机微信可见记录</p>
          <button type="button" className={PRIMARY} disabled={disabled || selected.length === 0} onClick={() => void syncReal()}>
            {busy === 'syncing' || finishing ? (
              <Loader2 size={16} className="animate-spin" aria-hidden="true" />
            ) : (
              <MessageCircle size={16} aria-hidden="true" />
            )}
            {busy === 'syncing'
              ? '正在读取微信本地库，首次约需 15–25 秒…'
              : finishing
                ? '正在进入学业助手…'
                : selected.length
                  ? `读取并导入 ${selected.length} 个微信群`
                  : '请选择要读取的微信群'}
          </button>
          {syncResult ? (
            <div role="status" className="rounded-xl border border-line-soft bg-canvas px-3 py-2 text-xs leading-5 text-ink-soft">
              {syncResult.groups.map((group) => (
                <p key={group.groupId}>
                  {group.groupName}：读取 {group.exported} 条，新增 {group.new} 条，可分析 {group.projectableCount} 条
                </p>
              ))}
            </div>
          ) : null}
          {feedback ? <p role="status" className="text-xs leading-5 text-good">{feedback}</p> : null}
        </>
      ) : null}

      {!loading && !online ? (
        <>
          <div className={STATUS}>
            <WifiOff size={15} className="shrink-0" aria-hidden="true" />
            <span>
              {overview?.message || overviewError || '本机微信当前不可用'}
              {overview?.hint ? <span className="block text-muted">{overview.hint}</span> : null}
              {!overview && overviewError ? <span className="block text-muted">{overviewError}</span> : null}
            </span>
          </div>
          <button type="button" className={SECONDARY} disabled={disabled} onClick={() => void load()}>
            <RefreshCw size={16} aria-hidden="true" />
            重新检查微信
          </button>
        </>
      ) : null}

      {error ? (
        <p role="alert" className={ALERT}>
          {error}
        </p>
      ) : null}

      {!loading && snapshots.length > 0 ? (
        <details open={!online} className="rounded-xl border border-line-soft bg-canvas px-3 py-2">
          <summary className="cursor-pointer text-xs font-medium text-ink-soft">
            使用已导出的明文群快照（备用）
          </summary>
          <p className="mt-2 text-[11px] leading-5 text-muted">
            仅读取 snapshot JSON 中的文字和群公告，不包含图片、文件、系统消息；明文快照可放在 %LOCALAPPDATA%\CSUCompanion\wechat-import。
          </p>
          <div className="mt-2 space-y-1">
            {snapshots.map((group) => {
              const active = snapshotSelected.includes(group.id);
              return (
                <label key={group.id} className="flex cursor-pointer items-center gap-2 rounded-lg bg-white px-2 py-1.5 text-xs">
                  <input
                    type="checkbox"
                    checked={active}
                    disabled={disabled}
                    onChange={() => toggleSnapshot(group.id)}
                    className="h-3.5 w-3.5 shrink-0 accent-accent"
                  />
                  <span className="min-w-0 break-words">
                    {group.name}
                    <small className="block text-[10px] text-muted">
                      {Array.isArray(group.dates) ? group.dates.join(' 至 ') : ''} · {group.count} 条可分析
                    </small>
                  </span>
                </label>
              );
            })}
          </div>
          <button
            type="button"
            className={cx(SECONDARY, 'mt-2')}
            disabled={disabled || snapshotSelected.length === 0}
            onClick={() => void importSnapshots()}
          >
            {finishing ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : <Check size={15} aria-hidden="true" />}
            导入所选快照并进入学业助手
          </button>
        </details>
      ) : null}

      {!loading && snapshots.length === 0 && snapshotError && !online ? (
        <p className="text-[11px] leading-5 text-muted">未能检查已有明文快照：{snapshotError}</p>
      ) : null}

      <button type="button" className={SECONDARY} disabled={disabled} onClick={() => void onFinish([])}>
        {finishing ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : null}
        跳过微信，进入学业助手
      </button>
      <div className="flex justify-between text-xs text-accent-strong">
        <button type="button" disabled={disabled} onClick={onBack}>返回 QQ 群</button>
        <button type="button" disabled={disabled || loading} onClick={() => void load()}>重新查找</button>
      </div>
    </>
  );
}
