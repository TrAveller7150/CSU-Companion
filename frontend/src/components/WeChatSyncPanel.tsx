import { WeChatHistory } from './WeChatHistory';
import { postAcademic } from './AcademicPanel';
import { SavedWeChat } from './SavedWeChat';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Clock3,
  Image as ImageIcon,
  MessageCircle,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Users,
  WifiOff,
} from 'lucide-react';
import {
  analyzeWeChat,
  loadWeChatGroups,
  loadWeChatStatus,
  makeCustomDateRange,
  refreshWeChatGroups,
  saveWeChatSelection,
  syncWeChat,
  weChatErrorText,
  WECHAT_DEFAULT_TYPES,
  type WeChatAnalyzeSuccess,
  type WeChatAutoPoll,
  type WeChatGroup,
  type WeChatStatus,
  type WeChatSyncResponse,
} from '../data/wechatSync';
import { cx } from '../lib/cx';
import { formatLocalDateTime, localDayKey } from '../lib/format';

export interface WeChatSyncPanelProps {
  token: string;
  /** 提交分析后通知侧栏立即刷新现有 academic/status。 */
  onAnalysisStarted?: () => void;
}

type Phase = 'loading' | 'imported' | 'cached' | 'ready' | 'unavailable' | 'error';
type BusyAction = 'loading' | 'refreshing' | 'saving' | 'syncing' | 'analyzing' | null;
type RangeMode = '30' | '90' | 'custom';

const TYPE_LABELS: Record<string, string> = {
  text: '文本',
  announcement: '公告',
  image: '图片',
  file: '文件',
  system: '系统',
  forward: '转发',
  voice: '语音',
  video: '视频',
  emoji: '表情',
  location: '位置',
  link: '链接',
  other: '其他',
};

function typeSummary(byType: Record<string, number>): string {
  const parts = Object.entries(byType)
    .filter(([, count]) => count > 0)
    .map(([kind, count]) => `${TYPE_LABELS[kind] ?? kind} ${count}`);
  return parts.length ? parts.join('、') : '无消息';
}

function sameIds(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const left = [...a].sort();
  const right = [...b].sort();
  return left.every((value, index) => value === right[index]);
}

function autoPollLabel(auto: WeChatAutoPoll): string {
  const every = auto.intervalSeconds >= 60
    ? `${Math.round(auto.intervalSeconds / 60)} 分钟`
    : `${Math.round(auto.intervalSeconds)} 秒`;
  if (!auto.enabled && !auto.running) return `自动轮询未启用（每 ${every}）`;
  const parts = [`自动轮询每 ${every}`];
  if (auto.lastSuccessAt) parts.push(`上次 ${formatLocalDateTime(auto.lastSuccessAt)}`);
  if (auto.lastNew) parts.push(`新增 ${auto.lastNew} 条`);
  if (auto.lastStatus === 'unchanged') parts.push('无变化');
  if (auto.lastStatus === 'unavailable') parts.push('微信暂不可用');
  if (auto.lastError) parts.push(auto.lastError);
  return parts.join(' · ');
}

export function WeChatSyncPanel({ token, onAnalysisStarted }: WeChatSyncPanelProps) {
  const [phase, setPhase] = useState<Phase>('loading');
  const [status, setStatus] = useState<WeChatStatus | null>(null);
  const [imported, setImported] = useState<{ imported: string[]; count: number }>();
  const [groups, setGroups] = useState<WeChatGroup[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [savedSelected, setSavedSelected] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<RangeMode>('30');
  const [startDate, setStartDate] = useState(() =>
    localDayKey(Math.floor(Date.now() / 1000) - 29 * 86400),
  );
  const [endDate, setEndDate] = useState(() => localDayKey(Math.floor(Date.now() / 1000)));
  const [media, setMedia] = useState(false);
  const [analyze, setAnalyze] = useState(true);
  const [busyAction, setBusyAction] = useState<BusyAction>(null);
  const [error, setError] = useState('');
  const [hint, setHint] = useState('');
  const [feedback, setFeedback] = useState('');
  const [syncResult, setSyncResult] = useState<WeChatSyncResponse | null>(null);
  const [analysisResult, setAnalysisResult] = useState<WeChatAnalyzeSuccess | null>(null);
  const [analysisError, setAnalysisError] = useState('');
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const loadAll = useCallback(async (showLoading: boolean) => {
    setBusyAction(showLoading ? 'loading' : 'refreshing');
    setError('');
    setHint('');
    setFeedback('');
    setSyncResult(null);
    setAnalysisResult(null);
    setAnalysisError('');

    const statusResult = await loadWeChatStatus(token);
    if (!mounted.current) return;
    if (!statusResult.ok) {
      const saved = await postAcademic<{ imported: string[]; count: number }>(token, 'wechat-sources', { importedOnly: true });
      if (!mounted.current) return;
      if (saved.ok && saved.data.imported.length) {
        setImported(saved.data);
        setPhase('imported');
        setBusyAction(null);
        return;
      }
      setPhase('error');
      setError(weChatErrorText(statusResult));
      setBusyAction(null);
      return;
    }
    setStatus(statusResult.data);
    setMedia(statusResult.data.defaults.media);
    setMode(statusResult.data.defaults.days === 90 ? '90' : '30');
    const cached = statusResult.data.syncedGroups;
    if (!statusResult.data.available) {
      if (cached.length) {
        setGroups(cached);
        setSelected(cached.filter(g => g.selected).map(g => g.id));
        setSavedSelected(statusResult.data.selectedGroupIds);
        setPhase('cached');
        setBusyAction(null);
        return;
      }
      const saved = await postAcademic<{ imported: string[]; count: number }>(token, 'wechat-sources', { importedOnly: true });
      if (!mounted.current) return;
      if (saved.ok && saved.data.imported.length) {
        setImported(saved.data);
        setPhase('imported');
        setBusyAction(null);
        return;
      }
      setPhase('unavailable');
      setHint(statusResult.data.hint || statusResult.data.message || '微信本地数据当前不可用。');
      setBusyAction(null);
      return;
    }
    const groupsResult = await loadWeChatGroups(token);
    if (!mounted.current) return;
    if (!groupsResult.ok) {
      if (cached.length) {
        setGroups(cached);
        setSelected(cached.filter(g => g.selected).map(g => g.id));
        setSavedSelected(statusResult.data.selectedGroupIds);
        setPhase('cached');
        setBusyAction(null);
        return;
      }
      const saved = await postAcademic<{ imported: string[]; count: number }>(token, 'wechat-sources', { importedOnly: true });
      if (!mounted.current) return;
      if (saved.ok && saved.data.imported.length) {
        setImported(saved.data);
        setPhase('imported');
        setBusyAction(null);
        return;
      }
      setPhase('error');
      setError(weChatErrorText(groupsResult));
      setBusyAction(null);
      return;
    }
    setGroups(groupsResult.data.groups);
    setSelected(groupsResult.data.selectedGroupIds);
    setSavedSelected(groupsResult.data.selectedGroupIds);
    setPhase('ready');
    setBusyAction(null);
  }, [token]);

  useEffect(() => {
    void loadAll(true);
  }, [loadAll]);

  const busy = busyAction !== null;
  const filteredGroups = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return groups;
    return groups.filter(
      (group) =>
        group.name.toLowerCase().includes(keyword) || group.id.toLowerCase().includes(keyword),
    );
  }, [groups, query]);
  const selectionDirty = !sameIds(selected, savedSelected);
  const syncedSelected = selected.filter((id) => groups.some((group) => group.id === id && group.lastSyncAt));
  const selectedNames = selected
    .map((id) => groups.find((group) => group.id === id)?.name || id)
    .slice(0, 3);
  const analyzeTargetText = selected.length
    ? `${selected.length} 个群（${selectedNames.join('、')}${selected.length > 3 ? ' 等' : ''}）`
    : '所选群';

  function toggleGroup(groupId: string) {
    setFeedback('');
    setSelected((previous) =>
      previous.includes(groupId) ? previous.filter((id) => id !== groupId) : [...previous, groupId],
    );
  }

  async function refreshGroups() {
    if (busy) return;
    setBusyAction('refreshing');
    setError('');
    setHint('');
    setFeedback('');
    const result = await refreshWeChatGroups(token);
    if (!mounted.current) return;
    if (!result.ok) {
      setError(weChatErrorText(result));
    } else {
      setGroups(result.data.groups);
      setSelected(result.data.selectedGroupIds);
      setSavedSelected(result.data.selectedGroupIds);
      setPhase('ready');
      setFeedback(`已刷新群列表 · ${result.data.groups.length} 个群`);
    }
    setBusyAction(null);
  }

  async function saveSelection() {
    if (busy || !selectionDirty) return;
    setBusyAction('saving');
    setError('');
    setFeedback('');
    const result = await saveWeChatSelection(token, selected);
    if (!mounted.current) return;
    if (!result.ok) {
      setError(weChatErrorText(result));
    } else {
      setSelected(result.data.selectedGroupIds);
      setSavedSelected(result.data.selectedGroupIds);
      setGroups((previous) =>
        previous.map((group) => ({
          ...group,
          selected: result.data.selectedGroupIds.includes(group.id),
        })),
      );
      setFeedback(`已保存群选择 · ${result.data.selectedGroupIds.length} 个群`);
    }
    setBusyAction(null);
  }

  async function handleSync() {
    if (busy || selected.length === 0) return;
    setBusyAction('syncing');
    setError('');
    setHint('');
    setFeedback('');
    setSyncResult(null);
    setAnalysisResult(null);
    setAnalysisError('');
    let range: { days?: number; start?: string; end?: string };
    if (mode === 'custom') {
      try {
        range = makeCustomDateRange(startDate, endDate);
      } catch (rangeError) {
        setError(rangeError instanceof Error ? rangeError.message : '时间范围无效。');
        setBusyAction(null);
        return;
      }
    } else {
      range = { days: mode === '90' ? 90 : 30 };
    }
    const result = await syncWeChat(token, {
      ...range,
      groupIds: selected,
      media,
      analyze,
      types: [...WECHAT_DEFAULT_TYPES],
    });
    if (!mounted.current) return;
    if (!result.ok) {
      setError(weChatErrorText(result));
      setBusyAction(null);
      return;
    }
    const data = result.data;
    setSyncResult(data);
    setSavedSelected(data.selectedGroupIds);
    setGroups((previous) =>
      previous.map((group) => {
        const update = data.groups.find((item) => item.groupId === group.id);
        if (!update) return group;
        const latestEpoch = update.latest ? Math.floor(Date.parse(update.latest) / 1000) : null;
        return {
          ...group,
          lastSyncAt: update.lastSyncAt,
          messageCount: update.exported,
          newCount: update.new,
          changedCount: update.changed,
          byType: update.byType,
          projectableCount: update.projectableCount,
          lastMessageAt: latestEpoch !== null && Number.isFinite(latestEpoch) ? latestEpoch : group.lastMessageAt,
          lastRange: update.range,
        };
      }),
    );
    if (data.analyze) {
      if (data.analyze.ok) {
        setAnalysisResult(data.analyze);
        if (data.analyze.started) {
          onAnalysisStarted?.();
          setFeedback(`已同步，并把 ${data.analyze.submitted} 条文本/公告交给 AI 分析`);
        } else {
          setFeedback(data.analyze.message || '已同步，但没有可交给 AI 分析的文本或公告。');
        }
      } else {
        setAnalysisError(data.analyze.hint ? `${data.analyze.message}（${data.analyze.hint}）` : data.analyze.message);
      }
    } else {
      setFeedback(`已同步 ${data.totalExported} 条，新增 ${data.totalNew} 条。`);
    }
    setBusyAction(null);
  }

  async function handleAnalyze() {
    if (busy || syncedSelected.length === 0) return;
    setBusyAction('analyzing');
    setError('');
    setHint('');
    setFeedback('');
    setAnalysisResult(null);
    setAnalysisError('');
    const result = await analyzeWeChat(token, {
      groupIds: syncedSelected,
      types: [...WECHAT_DEFAULT_TYPES],
    });
    if (!mounted.current) return;
    if (!result.ok) {
      setAnalysisError(weChatErrorText(result));
    } else if (result.data.started) {
      setAnalysisResult(result.data);
      setFeedback(`已把 ${result.data.submitted} 条文本/公告交给 AI 分析`);
      onAnalysisStarted?.();
    } else {
      setAnalysisResult(result.data);
      setFeedback(result.data.message || '没有可分析的文本或群公告。');
    }
    setBusyAction(null);
  }

  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-line bg-white/75 p-3 shadow-[0_1px_2px_rgba(20,20,50,.04)]">
        <div className="flex items-center justify-between gap-2">
          <span className="flex min-w-0 items-center gap-1.5 text-xs font-semibold tracking-[0.08em] text-muted">
            <span
              className={cx(
                'h-1.5 w-1.5 shrink-0 rounded-full',
                phase === 'ready' ? 'bg-good' : phase === 'loading' ? 'bg-warn' : 'bg-muted/70',
              )}
              aria-hidden="true"
            />
            微信本地消息
            {status ? <span className="font-normal tracking-normal">· v{status.plugin.version}</span> : null}
          </span>
          <button
            type="button"
            onClick={() => void loadAll(false)}
            disabled={busy}
            aria-label="重新检查微信状态"
            title="重新检查微信状态"
            className="focus-ring rounded-md border border-line bg-white p-1 text-ink-soft transition-colors hover:bg-[#f7f7fc] hover:text-ink disabled:opacity-45"
          >
            <RefreshCw className={cx('h-3 w-3', busyAction === 'loading' ? 'animate-spin' : '')} aria-hidden="true" />
          </button>
        </div>
        {phase === 'loading' ? (
          <p className="mt-2 flex items-center gap-1.5 text-[13px] text-ink-soft">
            <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            正在检查微信本地数据…
          </p>
        ) : null}
        {phase === 'unavailable' ? (
          <div className="mt-2 rounded-lg bg-canvas px-3 py-2 text-xs leading-5 text-ink-soft" role="status">
            <p className="flex items-center gap-1.5 font-medium text-ink-soft">
              <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
              {status?.message || '微信本地数据当前不可用'}
            </p>
            {hint ? <p className="mt-1">{hint}</p> : null}
            <button
              type="button"
              className="focus-ring mt-2 rounded-md border border-line bg-white px-2 py-1 text-xs text-accent-strong"
              disabled={busy}
              onClick={() => void loadAll(true)}
            >
              重新检查
            </button>
          </div>
        ) : null}
        {phase === 'ready' && status ? (
          <>
            <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-ink-soft">
              <span className="inline-flex items-center gap-1 text-ink">
                <ShieldCheck className="h-3.5 w-3.5 text-good" aria-hidden="true" />
                只读本地库 · 无需群机器人
              </span>
              <span className="text-muted">账号 {status.accountAlias}</span>
              {status.ffmpeg ? (
                <span className="text-muted">ffmpeg 可用</span>
              ) : media ? (
                <span className="text-warn">未找到 ffmpeg，完整图将保留 wxgf 原样</span>
              ) : null}
            </p>
          </>
        ) : null}
        {phase === 'error' ? (
          <div className="mt-2 rounded-lg bg-canvas px-3 py-2 text-xs leading-5 text-danger" role="alert">
            {error || '微信插件读取状态失败。'}
            <button
              type="button"
              className="focus-ring ml-2 text-accent-strong underline"
              disabled={busy}
              onClick={() => void loadAll(true)}
            >
              重试
            </button>
          </div>
        ) : null}
      </section>

      {(phase === 'ready' || phase === 'cached') && (
        <div className="flex items-center justify-between gap-2 text-[10px] text-muted">
          <span>已保存的文字和群公告可在同一入口检索，也会自动参与现有学业分析。</span>
          <WeChatHistory token={token} />
        </div>
      )}

      {status?.autoPoll && (
        <p className="text-[10px] leading-4 text-muted" role="status" title="后台自动轮询状态；可在启动器环境变量 CSU_WECHAT_AUTO_POLL=0 关闭">
          {autoPollLabel(status.autoPoll)}
        </p>
      )}

      {phase === 'imported' && imported && (
        <section className="space-y-3 rounded-xl border border-line bg-white p-4 text-sm">
          <h3 className="font-semibold">已导入 {imported.imported.length} 个微信群</h3>
          <p>{imported.imported.join('、')}</p>
          <WeChatHistory token={token} />
          <p className="text-xs text-ink-soft">{imported.count} 条文字和公告已纳入学业分析。可在左侧「提取全部新增消息」重试未完成的分析。</p>
          <button type="button" className="text-accent-strong" disabled={busy} onClick={() => void loadAll(true)}>尝试读取本机微信</button>
        </section>
      )}
      {phase === 'cached' && (
        <div className="space-y-2">
          <SavedWeChat groups={groups} selected={selected} busy={busy} toggle={toggleGroup}
            analyze={() => void handleAnalyze()} />
          {status?.available && <button type="button" disabled={busy} onClick={() => void refreshGroups()}
            className="ml-3 text-xs text-accent-strong">查看全部群聊</button>}
          {feedback && <p role="status">{feedback}</p>}
          {(error || analysisError) && <p role="alert">{error || analysisError}</p>}
        </div>
      )}

      {phase === 'ready' ? (
        <>
          <section className="rounded-xl border border-line bg-white/75 p-3 shadow-[0_1px_2px_rgba(20,20,50,.04)]">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-semibold tracking-[0.08em] text-muted">
                <Users className="h-3.5 w-3.5" aria-hidden="true" />
                群聊选择
                <span className="font-normal tracking-normal text-muted">
                  {selected.length} / {groups.length} 已选
                </span>
              </span>
              <button
                type="button"
                onClick={() => void refreshGroups()}
                disabled={busy}
                aria-label="刷新微信群列表"
                title="刷新微信群列表"
                className="focus-ring rounded-md border border-line bg-white p-1 text-ink-soft transition-colors hover:bg-[#f7f7fc] hover:text-ink disabled:opacity-45"
              >
                <RefreshCw
                  className={cx('h-3 w-3', busyAction === 'refreshing' ? 'animate-spin' : '')}
                  aria-hidden="true"
                />
              </button>
            </div>
            <label className="relative mt-2 block">
              <span className="sr-only">搜索微信群</span>
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-muted"
                aria-hidden="true"
              />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索群名或群标识"
                className="focus-ring w-full rounded-lg border border-line bg-white py-1.5 pl-8 pr-2 text-xs text-ink placeholder:text-muted/80"
              />
            </label>
            {groups.length === 0 ? (
              <p className="mt-2 text-xs text-muted">微信中没有读到可选择的群聊。</p>
            ) : filteredGroups.length === 0 ? (
              <p className="mt-2 text-xs text-muted">没有匹配的群聊。</p>
            ) : (
              <div className="mt-2 max-h-56 space-y-1 overflow-y-auto pr-1">
                {filteredGroups.map((group) => {
                  const checked = selected.includes(group.id);
                  return (
                    <label
                      key={group.id}
                      className={cx(
                        'flex cursor-pointer items-start gap-2 rounded-lg border px-2 py-1.5 text-xs transition-colors',
                        checked
                          ? 'border-accent-line bg-accent-soft/60'
                          : 'border-transparent hover:bg-canvas',
                      )}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleGroup(group.id)}
                        className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-accent"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium text-ink" title={group.name}>
                          {group.name}
                        </span>
                        {group.lastSyncAt ? (
                          <span className="mt-0.5 block text-[10px] leading-4 text-muted">
                            已同步 {group.messageCount} 条 · 默认可分析 {group.projectableCount} 条 · 上次{' '}
                            {formatLocalDateTime(group.lastSyncAt)}
                          </span>
                        ) : (
                          <span className="mt-0.5 block text-[10px] leading-4 text-muted">尚未同步</span>
                        )}
                        {group.lastMessageAt ? (
                          <span className="block text-[10px] leading-4 text-muted">
                            最近发言 {formatLocalDateTime(group.lastMessageAt)}
                          </span>
                        ) : null}
                      </span>
                      {checked ? <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-strong" aria-hidden="true" /> : null}
                    </label>
                  );
                })}
              </div>
            )}
            <div className="mt-2 flex items-center justify-between gap-2">
              <button
                type="button"
                disabled={!selectionDirty || busy}
                onClick={() => void saveSelection()}
                className="focus-ring rounded-md border border-line bg-white px-2 py-1 text-[11px] text-ink-soft hover:bg-canvas disabled:opacity-45"
              >
                {busyAction === 'saving' ? '正在保存…' : selectionDirty ? '保存群选择' : '选择已保存'}
              </button>
              <span className="text-[10px] text-muted">同步时也会自动保存本次选择</span>
            </div>
          </section>

          <section className="rounded-xl border border-line bg-white/75 p-3 shadow-[0_1px_2px_rgba(20,20,50,.04)]">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold tracking-[0.08em] text-muted">
              <Clock3 className="h-3.5 w-3.5" aria-hidden="true" />
              历史时间范围
            </h3>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {([
                ['30', '最近 30 天'],
                ['90', '最近 90 天'],
                ['custom', '自定义'],
              ] as const).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={mode === value}
                  onClick={() => {
                    setMode(value);
                    setFeedback('');
                  }}
                  className={cx(
                    'focus-ring rounded-md border px-2.5 py-1 text-xs transition-colors',
                    mode === value
                      ? 'border-accent-line bg-accent-soft font-medium text-accent-strong'
                      : 'border-line bg-white text-ink-soft hover:bg-canvas',
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
            {mode === 'custom' ? (
              <div className="mt-2 grid grid-cols-2 gap-2">
                <label className="text-[11px] text-muted">
                  开始日期（含）
                  <input
                    type="date"
                    value={startDate}
                    onChange={(event) => setStartDate(event.target.value)}
                    className="focus-ring mt-1 w-full rounded-lg border border-line bg-white px-2 py-1 text-xs text-ink"
                  />
                </label>
                <label className="text-[11px] text-muted">
                  结束日期（含当天）
                  <input
                    type="date"
                    value={endDate}
                    onChange={(event) => setEndDate(event.target.value)}
                    className="focus-ring mt-1 w-full rounded-lg border border-line bg-white px-2 py-1 text-xs text-ink"
                  />
                </label>
              </div>
            ) : (
              <p className="mt-2 text-[10px] leading-4 text-muted">
                {mode === '90' ? '覆盖本地库最近 90 天的可见记录。' : '覆盖本地库最近 30 天的可见记录。'}
                只读取已登录微信本地已同步消息，不查询服务端历史。
              </p>
            )}
            <div className="mt-2 space-y-1.5">
              <label className="flex cursor-pointer items-start gap-2 text-xs text-ink-soft">
                <input
                  type="checkbox"
                  checked={media}
                  onChange={(event) => setMedia(event.target.checked)}
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-accent"
                />
                <span>
                  解密并 OCR 图片
                  <span className="block text-[10px] leading-4 text-muted">
                    {status?.ffmpeg
                      ? '图片在本机解密并 OCR；识别出的文字会随消息一起交给模型分析，图片本身不发送。'
                      : '未检测到 ffmpeg；可解缩略图并 OCR，完整 wxgf 将另存并标记待转码。OCR 文字会随消息分析。'}
                  </span>
                </span>
              </label>
              <label className="flex cursor-pointer items-start gap-2 text-xs text-ink-soft">
                <input
                  type="checkbox"
                  checked={analyze}
                  onChange={(event) => setAnalyze(event.target.checked)}
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-accent"
                />
                <span>
                  同步后交给现有 AI 分析
                  <span className="block text-[10px] leading-4 text-muted">
                    会将{analyzeTargetText}的文本、群公告、图片 OCR 文字与发送时间发送到当前模型配置，可能产生费用；图片本身不会发送。
                  </span>
                </span>
              </label>
            </div>
            <p className="mt-2 rounded-lg bg-canvas px-3 py-2 text-[10px] leading-4 text-ink-soft">
              只会读取所选群、所选时间范围内本机微信可见的历史；不会发送消息或修改微信记录。已有分析记录会被现有流程自动跳过。
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy || selected.length === 0}
                onClick={() => void handleSync()}
                className="primary-button focus-ring flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-[13px] font-medium text-white transition-[filter,transform] duration-150 disabled:opacity-50 disabled:shadow-none"
              >
                {busyAction === 'syncing' ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : analyze ? (
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {busyAction === 'syncing'
                  ? '正在同步，首次读取约需 15–25 秒…'
                  : selected.length === 0
                    ? '请先选择微信群'
                    : analyze
                      ? `同步并分析 ${selected.length} 个群`
                      : `仅同步选中 ${selected.length} 个群`}
              </button>
              <button
                type="button"
                disabled={busy || syncedSelected.length === 0}
                onClick={() => void handleAnalyze()}
                title="把已同步快照再次交给现有 AI 分析；已处理消息会跳过"
                className="focus-ring rounded-lg border border-line bg-white px-3 py-2 text-xs text-ink-soft hover:bg-canvas disabled:opacity-45"
              >
                {busyAction === 'analyzing' ? '提交中…' : '分析已有快照'}
              </button>
            </div>
            {selected.length === 0 ? (
              <p className="mt-1.5 text-[10px] text-muted">请先在上方勾选要同步的课程群。</p>
            ) : null}
            {!analyze ? (
              <p className="mt-1.5 text-[10px] text-muted">未勾选「同步后交给 AI 分析」时只写本地快照，之后可点「分析已有快照」。</p>
            ) : null}
          </section>

          {error ? (
            <p role="alert" className="break-words rounded-lg border border-danger/20 bg-white px-3 py-2 text-xs leading-5 text-danger">
              {error}
            </p>
          ) : null}
          {feedback ? (
            <p role="status" className="flex items-start gap-1.5 rounded-lg border border-accent-line bg-accent-soft px-3 py-2 text-xs leading-5 text-accent-strong">
              <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {feedback}
            </p>
          ) : null}
          {analysisResult && !analysisResult.started ? (
            <p role="status" className="rounded-lg border border-line bg-canvas px-3 py-2 text-xs leading-5 text-ink-soft">
              {analysisResult.message || '没有可分析的文本或群公告。'}
            </p>
          ) : null}
          {analysisError ? (
            <p role="alert" className="break-words rounded-lg border border-warn/30 bg-white px-3 py-2 text-xs leading-5 text-warn">
              AI 分析没有接受：{analysisError}
            </p>
          ) : null}
          {syncResult ? (
            <section className="rounded-xl border border-line bg-white/75 p-3 shadow-[0_1px_2px_rgba(20,20,50,.04)]">
              <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold tracking-[0.08em] text-muted">
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                同步结果
              </h3>
              <div className="space-y-2">
                {syncResult.groups.map((group) => (
                  <div key={group.groupId} className="rounded-lg bg-canvas px-3 py-2 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="min-w-0 truncate font-medium text-ink" title={group.groupName}>
                        {group.groupName}
                      </span>
                      <span className="text-muted">
                        导出 {group.exported} · 新增 {group.new} · 变化 {group.changed}
                      </span>
                    </div>
                    <p className="mt-1 text-[10px] leading-4 text-muted">
                       {typeSummary(group.byType)} · 默认可分析 {group.projectableCount} 条
                       {group.mediaDecoded ? ` · 已解码图片 ${group.mediaDecoded} 张` : ''}
                       {group.ocrTextCount ? ` · OCR ${group.ocrTextCount} 条` : ''}
                    </p>
                  </div>
                ))}
              </div>
              {syncResult.errors.length ? (
                <div className="mt-2 rounded-lg border border-warn/30 bg-white px-3 py-2 text-[10px] text-warn" role="alert">
                  {syncResult.errors.map((item) => (
                    <p key={item.groupId}>
                      {item.groupName}：{item.message}
                      {item.hint ? `（${item.hint}）` : ''}
                    </p>
                  ))}
                </div>
              ) : null}
              {analysisResult?.started ? (
                <p className="mt-2 flex items-center gap-1.5 text-xs text-accent-strong">
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  已提交 {analysisResult.submitted} 条给现有 AI 分析；可在侧栏查看进度与待确认结果。
                </p>
              ) : null}
            </section>
          ) : null}
          <p className="flex items-center justify-center gap-1 text-[10px] text-muted">
            <ImageIcon className="h-3 w-3" aria-hidden="true" />
            图片仅在勾选时解密到本机插件目录；不会自动发给模型
          </p>
        </>
      ) : null}
    </div>
  );
}
