import { AgentChat } from './AgentChat';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ScreenshotImport } from './ScreenshotImport';
import { StudyQuestions, type StudyContext } from './StudyQuestions';
import { GraduationCap, House, ImagePlus, CalendarDays, Inbox, Layers, MessageSquareText, Plus, Settings2, Sparkles, X } from 'lucide-react';
import type { WorkspaceStats } from '../domain/workspace';
import type { MessageRecord, SourceGroup } from '../domain/types';
import { cx } from '../lib/cx';
import { formatLocalDateTime } from '../lib/format';
import { QqSyncPanel, type QqSyncPanelProps } from './QqSyncPanel';
import { AcademicPanel, academicErrorMessage, postAcademic, type Review } from './AcademicPanel';
import { ReviewQuestion } from './ReviewQuestion';
import { ModelSettings } from './ModelSettings';

const WeChatSyncPanel = lazy(() => import('./WeChatSyncPanel').then(m => ({ default: m.WeChatSyncPanel })));

interface SidebarProps {
  agentRows: MessageRecord[];
  panel: 'agent' | 'settings' | 'review' | 'screenshot' | null;
  setPanel: (panel: 'agent' | 'settings' | 'review' | 'screenshot' | null) => void;
  home: boolean;
  onHome: () => void;
  syncVersion: number;
  onPending: (count: number) => void;
  calendar: boolean;
  onCalendar: () => void;
  progress: boolean;
  onProgress: () => void;
  onTaskSaved: () => void;
  onMessagesSaved: () => void;
  stats: WorkspaceStats;
  sources: SourceGroup[];
  activeSourceKey: string;
  onSelectSource: (key: string) => void;
  onImport: () => void;
  busy: boolean;
  sync: QqSyncPanelProps | null;
  token: string | null;
  messages: MessageRecord[];
  groupsOpen: boolean;
  setGroupsOpen: (open: boolean) => void;
  groupName: (item: Pick<MessageRecord, 'accountAlias' | 'groupAlias'>) => string;
}

interface Status {
  study?: StudyContext;
  searches?:number;
  images?: {total:number;done:number;failed:number};
  running: boolean;
  paused?: boolean;
  total?: number;
  done?: number;
  failed?: number;
  problem?: string;
  pending: Review[];
  reference?: Review[];
  added?: {requirements?:string;id:number;course:string;title:string;deadline:string}[];
  baseUrl: string;
  model: string;
  hasKey: boolean;
}

export function Sidebar({ stats, sources, activeSourceKey, onSelectSource, onImport, busy,
  syncVersion, sync, token, messages, groupsOpen, setGroupsOpen, groupName,
  agentRows, panel, setPanel, home, onHome, onPending, calendar, onCalendar, progress, onProgress, onTaskSaved, onMessagesSaved }: SidebarProps) {
  const [visitedWechat, setVisitedWechat] = useState(false);
  const [sourceTab, setSourceTab] = useState<'qq' | 'wechat'>('qq');
  const [status, setStatus] = useState<Status>();
  const [item, setItem] = useState<Review | null>(null);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [answerFeedback,setAnswerFeedback]=useState('');
  const [starting, setStarting] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const sequence = useRef(0);
  const wasRunning = useRef(false);
  const processedSync = useRef(0);
  const [outcome, setOutcome] = useState('');
  const refresh = useCallback(async () => {
    if (!token) return;
    const request = ++sequence.current;
    const result = await postAcademic<Status>(token, 'status', {});
    if (request !== sequence.current) return;
    if (result.ok) {
      setStatus(result.data);
      onPending(result.data.pending.length + (result.data.study?.questions.length ?? 0));
      if (wasRunning.current && !result.data.running) {
        onTaskSaved();
        const {done, total, failed, problem, paused} = result.data;
        setOutcome(paused ? (total ? `AI 分析已暂停 · 已处理 ${done ?? 0} / ${total} 条，可继续` : 'AI 分析已暂停')
          : problem || failed ? `AI 分析未完成 · ${problem ? academicErrorMessage(problem) : `${failed} 条待重试`}`
          : total ? `AI 分析完成 · 已处理 ${done} 条消息` : '没有待分析的新消息');
      }
      wasRunning.current = result.data.running;
    }
    else setError(result.error);
  }, [token, onPending, onTaskSaved]);
  useEffect(() => {
    if (!token) return;
    void refresh();
    const timer = window.setInterval(refresh, status?.running ? 1200 : 15000);
    return () => window.clearInterval(timer);
  }, [token, refresh, status?.running]);
  useEffect(() => {
    if (panel || groupsOpen) dialog.current?.showModal();
    else dialog.current?.close();
  }, [panel, groupsOpen]);

  function close() {
    setAnswerFeedback('');
    setSourceTab('qq');
    setVisitedWechat(false);
    setPanel(null);
    setGroupsOpen(false);
    setItem(null);
  }

  useEffect(() => {
    if (!outcome) return;
    const timer = window.setTimeout(() => setOutcome(''), 7000);
    return () => window.clearTimeout(timer);
  }, [outcome]);

  useEffect(() => {
    if (!token || !status || starting || status.running || processedSync.current === syncVersion) return;
    processedSync.current = syncVersion;
    if (status.paused) return;
    void run(true);
  }, [syncVersion, token, status, starting]);

  async function run(automatic = false) {
    if (!token || !status || starting || status.running || (automatic && status.paused)) return;
    if (!automatic && messages.length && status.hasKey && !window.confirm(`同时将离线导入的新增消息正文与时间发送至 ${status.baseUrl}？`)) return;
    setOutcome('');
    setStarting(true);
    setError('');
    setFeedback('');
    const result = await postAcademic(token, status.paused ? 'resume' : 'run', { messages: automatic ? [] : messages.map(({ id, text, accountAlias, groupAlias, sentAt }) =>
      ({ id, text, accountAlias, groupAlias, sentAt })) });
    if (!result.ok) {
      if (automatic && result.error === academicErrorMessage('batch_busy')) processedSync.current = syncVersion - 1;
      else if (result.error !== 'batch_paused') { setError(result.error); setOutcome(result.error); }
    }
    wasRunning.current = result.ok;
    await refresh();
    setStarting(false);
  }

  async function pause() {
    if (!token || !status || status.paused) return;
    setError('');
    const result = await postAcademic(token, 'pause', {});
    if (!result.ok) { setError(result.error); return; }
    await refresh();
  }

  async function resolve(action: 'undo-auto', body: unknown) {
    if (!token) return;
    const result = await postAcademic(token,action,body);
    if (!result.ok) { setError(result.error); return; }
    setError('');
    await refresh();
    onTaskSaved();
  }

  function question(v: Review) {
    return <ReviewQuestion token={token} key={v.key} item={v}
      source={`${groupName(v.message)} · ${formatLocalDateTime(v.message.sentAt)}`}
      onEdit={() => setItem(v)} onAnswer={async (answer, action) => {
        if (!token) return;
        const result = await postAcademic<{feedback?:string}>(token, 'answer', {key:v.key, answer, action});
        if (!result.ok) throw new Error(result.error);
        setAnswerFeedback(result.data.feedback??'');
        await refresh(); onTaskSaved();
      }}/>;
  }

  const running = starting || status?.running;
  const paused = !!status?.paused;
  const pausing = running && paused;
  const pending = status?.pending ?? [];
  const control = 'shrink-0 rounded-lg border border-accent-line bg-white px-2.5 py-1 text-xs font-medium text-accent-strong hover:bg-canvas disabled:opacity-60';
  const activity = running || paused || outcome ? (
    <div role="status" aria-live="polite" className="flex items-center gap-3 rounded-xl border border-accent-line bg-accent-soft px-4 py-3 text-sm font-medium text-accent-strong shadow-lg">
      <Sparkles size={19} className={running ? 'shrink-0 animate-pulse' : 'shrink-0'}/>
      <div className="min-w-0 flex-1">
        {running ? <>
          <div>{starting ? '正在准备 AI 分析…' : pausing ? '正在暂停 AI 分析，等待当前请求结束…' : 'AI 正在分析新增消息'}{!starting && !!status?.total && ` · ${status.done ?? 0} / ${status.total}`}</div>
          <progress aria-label="分析进度" className="mt-2 block h-1.5 w-full accent-accent" max={status?.total || 1} value={!starting && status?.total ? (status.done ?? 0) + (status.failed ?? 0) : undefined}/>
        </> : paused ? <>
          <div>AI 分析已暂停{status?.total ? ` · 已处理 ${status.done ?? 0} / ${status.total}` : ''}</div>
          {!!status?.total && <progress aria-label="分析进度" className="mt-2 block h-1.5 w-full accent-accent" max={status.total || 1} value={(status.done ?? 0) + (status.failed ?? 0)}/>}
        </> : outcome}
      </div>
      {running && !paused && <button className={control} aria-label="暂停 AI 分析" onClick={() => void pause()}>暂停</button>}
      {paused && !running && <button className={control} aria-label="继续 AI 分析" onClick={() => void run()}>继续</button>}
      {!running && !paused && <button aria-label="关闭分析提示" onClick={() => setOutcome('')}><X size={16}/></button>}
    </div>
  ) : null;
  const row = 'focus-ring flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-left hover:bg-white/80';
  return (
    <aside className="sidebar-surface flex h-full min-h-0 w-full flex-col border-r border-line text-ink-soft">
      <div className="scroll-area min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        <div className="flex items-center gap-2.5 px-2 py-6 text-[15px] font-semibold text-ink">
          <span className="brand-gradient brand-glow rounded-xl p-2 text-white"><MessageSquareText size={18} /></span>
          CSU Companion
        </div>
        <button className="primary-button focus-ring flex w-full items-center justify-center gap-2 rounded-lg py-2.5 text-white disabled:opacity-60"
          disabled={busy} onClick={sync ? () => setGroupsOpen(true) : onImport}>
          <Plus size={16} />{sync ? '同步群聊' : '导入消息'}
        </button>
        {token && <div className="mt-4 border-b border-line pb-4">
          <button className={cx(row, home && 'bg-accent-soft font-medium text-accent-strong')}
            aria-pressed={home} onClick={onHome}><House size={16} />学业首页</button>
          <button className={cx(row, calendar && 'bg-accent-soft font-medium text-accent-strong')}
            aria-pressed={calendar} onClick={onCalendar}>
            <CalendarDays size={16} />课表与待办
          </button>
          <button className={cx(row, progress && 'bg-accent-soft font-medium text-accent-strong')}
            aria-pressed={progress} onClick={onProgress}><GraduationCap size={17}/>学业进度</button>
          <button className={row} onClick={()=>setPanel('agent')}><Sparkles size={16}/>学业助手</button>
          <button className={row} disabled={!status} onClick={() => setPanel('screenshot')}>
            <ImagePlus size={16} />截图与口头通知
          </button>
          <button className={row} onClick={() => setPanel('review')}>
            <Inbox size={16} />分析结果<span className="ml-auto rounded-md bg-accent-soft px-2 text-accent-strong">{pending.length + (status?.study?.questions.length ?? 0)}</span>
          </button>
          <button className={cx(row, 'disabled:opacity-60')} disabled={!status || pausing}
            onClick={() => running ? void pause() : void run()}>
            <Sparkles size={16} />{pausing ? '正在暂停…' : paused ? '继续分析' : running ? `暂停分析 · ${status?.done ?? 0} / ${status?.total ?? 0}` : '提取全部新增消息'}
          </button>
          <p className="px-3 pt-1 text-xs leading-5 text-muted">{paused ? '继续后只分析未处理的消息' : <>同步后自动分析，每天 20:00 补查{!running && status && <button className="ml-1 text-accent-strong underline" onClick={() => void pause()}>暂停</button>}</>}</p>
          {paused && !running && <p role="status" className="px-3 text-xs leading-5 text-muted">
            已暂停 AI 分析{status?.total ? ` · 已处理 ${status.done ?? 0} / ${status.total} 条` : ''}
          </p>}
          {!running && !paused && status?.done !== undefined && <p role="status" className="px-3 text-xs leading-5 text-muted">
            {status.total ? `已处理 ${status.done} 条` : '没有新增消息'}{status.searches ? ` · 检索历史 ${status.searches} 次` : ''}{status.failed ? ` · ${status.failed} 条待重试` : ''}
          </p>}
          {(error || status?.problem) && <p role="alert" className="px-3 text-xs text-danger">{error || academicErrorMessage(status?.problem ?? '')}</p>}
        </div>}
        <h2 className="mb-1 mt-5 px-3 text-xs text-muted">我的群聊</h2>
        {[{ key: 'all', platform:'all', label: '全部来源', count: stats.messageCount }, ...sources.map(s => ({key: s.key, platform:s.platform, label: groupName(s), count: s.messageCount}))].map(s => (
          <button key={s.key} className={cx(row, !home && !calendar && !progress && activeSourceKey === s.key && 'bg-accent-soft font-medium text-accent-strong')}
            aria-pressed={!home && !calendar && !progress && activeSourceKey === s.key} onClick={() => onSelectSource(s.key)} title={s.label}>
            {s.key === 'all' ? <Layers size={16} /> : <span className={cx('shrink-0 rounded px-1 py-0.5 text-[10px] font-medium', s.platform === 'wechat' ? 'bg-emerald-50 text-emerald-700' : 'bg-blue-50 text-blue-700')}>{s.platform === 'wechat' ? '微信' : 'QQ'}</span>}
            <span className="min-w-0 flex-1 truncate">{s.label}</span><span className="text-xs tabular-nums">{s.count}</span>
          </button>
        ))}
      </div>
      <div className="shrink-0 border-t border-line p-3">
        {feedback && <p className="px-3 text-xs text-good" role="status">{feedback}</p>}
        <button className={row} onClick={() => {setFeedback(''); setPanel('settings');}}>
          <Settings2 size={17} />模型与 API Key
        </button>
      </div>
      {activity && !panel && !groupsOpen && createPortal(<div className="fixed inset-x-4 bottom-5 z-50 mx-auto max-w-md">{activity}</div>, document.body)}
      {createPortal(<dialog ref={dialog} onCancel={close} aria-label={groupsOpen ? '同步群聊' : panel === 'agent' ? '学业助手 · v1.5.5' : panel === 'screenshot' ? '截图与口头通知' : panel === 'settings' ? '模型与 API Key' : '分析结果'}
        className="m-auto max-h-[90dvh] w-[560px] max-w-[94vw] overflow-y-auto rounded-2xl border border-line bg-white text-ink shadow-xl backdrop:bg-slate-900/25">
        <header className="sticky top-0 z-10 flex items-center justify-between border-b border-line bg-white px-5 py-3">
          <h2 className="text-base font-semibold">{groupsOpen ? '同步群聊' : panel === 'agent' ? '学业助手 · v1.5.5' : panel === 'screenshot' ? '截图与口头通知' : panel === 'settings' ? '模型与 API Key' : '分析结果'}</h2>
          <button aria-label="关闭" onClick={close} className="rounded-lg p-2 hover:bg-canvas"><X size={17}/></button>
        </header>
        <div className="p-5">
          {token && <div hidden={panel!=='agent'||groupsOpen}>
            <AgentChat token={token} rows={agentRows} group={agentRows.length?groupName(agentRows[agentRows.length-1]):''} onSaved={onTaskSaved}/>
          </div>}
          {panel === 'screenshot' && token && status && <ScreenshotImport token={token}
            destination={status.hasKey ? status.baseUrl : ''}
            onReview={review => { setItem(review); setPanel('review'); }} />}
          {activity && (panel || groupsOpen) && <div className="mb-4">{activity}</div>}
          {groupsOpen && sync && <>
            <div className="mb-4 flex gap-1 rounded-xl bg-canvas p-1" role="group" aria-label="消息来源">
              {(['qq','wechat'] as const).map(platform => (
                <button key={platform} aria-pressed={sourceTab === platform}
                  disabled={sync.syncing}
                  onClick={() => { setSourceTab(platform); if (platform === 'wechat') setVisitedWechat(true); }}
                  className={cx('focus-ring flex-1 rounded-lg py-2 text-sm font-medium', sourceTab === platform ? 'bg-white text-accent-strong shadow-sm' : 'text-ink-soft')}>
                  {platform === 'qq' ? 'QQ 群' : '微信群'}
                </button>
              ))}
            </div>
            <p className="mb-3 rounded-lg bg-canvas px-3 py-2 text-xs leading-5 text-ink-soft">
              {status?.paused ? '分析已暂停，继续后处理新消息。' : '同步的消息可在「我的群聊」中统一搜索。'}{status?.hasKey ? `消息正文、发送时间及按需查询的同群记录和学业信息将发往 ${status.baseUrl}，可能产生费用。` : '请先在「模型与 API Key」配置模型。'}
            </p>
            {visitedWechat && token && <div hidden={sourceTab !== 'wechat'}>
              <Suspense fallback={<p>正在加载微信群…</p>}>
                <WeChatSyncPanel token={token} onSaved={onMessagesSaved} onAnalysisStarted={() => { wasRunning.current = true; void refresh(); }} />
              </Suspense>
            </div>}
            {sourceTab === 'qq' && (status ? <QqSyncPanel {...sync} /> : <p>{error || '正在检查模型配置…'}</p>)}
          </>}
          {panel === 'settings' && <>
            {token && status ? <ModelSettings token={token} status={status} onSaved={() => {
              void refresh(); setFeedback('模型设置已保存'); setError(''); close();
            }} /> : <p>{token ? error || '正在读取设置…' : '请双击「CSU Companion.exe」使用模型服务。'}</p>}
            <button className="mt-5 text-xs text-muted hover:text-accent" disabled={busy} onClick={() => {close(); onImport();}}>从备份文件导入消息</button>
          </>}
          {panel === 'review' && token && (item ? <>
            <button className="text-accent" onClick={() => setItem(null)}>{item.key === 0 ? '← 返回待确认列表' : '← 返回列表'}</button>
            <p className="mt-3 text-xs text-muted">{groupName(item.message)}{item.key !== 0 && ` · ${formatLocalDateTime(item.message.sentAt)}`}</p>
            <p className="my-3 max-h-36 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-canvas p-3">{item.message.text}</p>
            <AcademicPanel key={item.key} item={item} token={token} onSaved={() => { void refresh(); onTaskSaved(); }} />
          </> : <div className="divide-y divide-line">
            {error && <p role="alert" className="py-2 text-danger">{error}</p>}
            {!!status?.images?.total && <p className="py-2 text-xs text-muted" role="status">最近一批 QQ 群图片 · 本机检查 {status.images.done}/{status.images.total}
              {status.images.failed ? `，${status.images.failed} 张未能读取，可手动补充截图` : ''}。仅筛查实验安排和报告，识别内容不自动外发。</p>}
            {answerFeedback && <p role="status" className="rounded-xl bg-good-soft p-3 text-sm text-good">{answerFeedback}</p>}
            {status?.study && <StudyQuestions groupName={groupName} context={status.study} submit={async body=>{
              const result = await postAcademic(token,'study',{...body,term:status.study?.term});
              if (!result.ok) throw new Error(academicErrorMessage(result.error));
              await refresh(); onTaskSaved();
            }}/>}
            <section className="space-y-3 py-3">
              {pending.length ? <><h3 className="text-sm font-semibold">需要你回答 · {pending.length}</h3>{pending.map(question)}</>
                : <p className="text-center text-muted">没有需要确认的群消息</p>}
            </section>
            {!!status?.reference?.length && <details className="py-3">
              <summary className="cursor-pointer text-ink-soft">历史安排与参考消息 · {status.reference.length}</summary>
              <div className="mt-3 space-y-3">{status.reference.map(question)}</div>
            </details>}
            {!!status?.added?.length && <section className="pt-4">
              <h3 className="mb-2 font-semibold">已自动加入 · {status.added.length}</h3>
              <p className="mb-2 text-xs text-muted">无需逐项确认。仅未编辑且未完成的事务可撤销。</p>
              {status.added.map(t=><div key={t.id} className="flex items-center gap-3 py-2">
                <div className="min-w-0 flex-1 break-words">{t.title}<p className="text-xs text-muted">{t.course} · {t.deadline || '时间待定'}{t.requirements?.includes('唯一晚间大节推断') && ' · 根据作息推断为第 9–10 节'}</p></div>
                <button className="p-2 text-xs text-accent-strong" onClick={()=>resolve('undo-auto',{id:t.id})}>撤销</button>
              </div>)}
            </section>}
          </div>)}
        </div>
      </dialog>, document.body)}
    </aside>
  );
}
