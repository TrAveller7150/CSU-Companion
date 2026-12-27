import { localDayKey } from './lib/format';
import { postAcademic } from './components/AcademicPanel';
import { savedMessages, type SavedGroup } from './domain/workspace';
import { Setup } from './components/Setup';
import { Dashboard } from './components/Dashboard';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { CalendarView } from './components/CalendarView';
import { DetailPanel } from './components/DetailPanel';
import { MessageList } from './components/MessageList';
import type { Notice } from './components/NoticeBanner';
import { Sidebar } from './components/Sidebar';
import type { QqSyncPanelProps } from './components/QqSyncPanel';
import {
  isTauriRuntime,
  readLocalImportFile,
  readSnapshotTokenFromHash,
} from './data/snapshotSource';
import {
  loadQqBootstrap,
  loadQqOverview,
  syncQqGroup,
  upsertQqSyncRecord,
  type QqAccountInfo,
  type QqGroupInfo,
  type QqSyncRecord,
} from './data/qqSync';
import {
  buildSourceKey,
  createEmptyWorkspace,
  deriveSources,
  deriveStats,
  filterAndSortMessages,
  getCandidatesForMessage,
  importQQFiles,
  ImportBatchError,
  toggleManualCandidate,
} from './domain/workspace';
import type { ImportFile, ImportIssue } from './domain/workspace';
import { cx } from './lib/cx';

const DegreeProgress = lazy(() => import('./components/DegreeProgress').then(m => ({ default: m.DegreeProgress })));
type MobilePane = 'home' | 'sources' | 'messages' | 'detail' | 'calendar' | 'progress';

type SyncPhase = 'offline' | 'loading' | 'ready' | 'error';

interface SyncUiState {
  phase: SyncPhase;
  online: boolean;
  account: QqAccountInfo | null;
  groups: QqGroupInfo[];
  synced: QqSyncRecord[];
  selected: string[];
  progress: string;
  query: string;
  syncing: boolean;
  refreshing: boolean;
  error: string | null;
  restoredCount: number;
}

export default function App() {
  const [ready, setReady] = useState(false);
  const enter = useCallback((imported = false) => {
    if (imported) setSyncVersion(n => n + 1);
    setReady(true);
  }, []);
  const isTauri = isTauriRuntime();
  const [qqWorkspace, setWorkspace] = useState(createEmptyWorkspace);
  const [savedGroups, setSavedGroups] = useState<SavedGroup[]>([]);
  const [feedRevision, reloadFeed] = useState(0);
  const feedVersion = useRef('');
  const workspace = useMemo(() => ({
    ...qqWorkspace, messages: [...qqWorkspace.messages, ...savedMessages(savedGroups)],
  }), [qqWorkspace, savedGroups]);
  const [snapshotLoading, setSnapshotLoading] = useState(false);
  const [launcherToken] = useState<string | null>(() =>
    isTauriRuntime() ? null : readSnapshotTokenFromHash(window.location.hash || window.history.state?.snapshot || ''),
  );
  const [sync, setSync] = useState<SyncUiState>(() => ({
    phase: launcherToken ? 'loading' : 'offline',
    online: false,
    account: null,
    groups: [],
    synced: [],
    selected: [], progress: '',
    query: '',
    syncing: false,
    refreshing: false,
    error: null,
    restoredCount: 0,
  }));
  const [query, setQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState('all');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [mobilePane, setMobilePane] = useState<MobilePane>(() => !launcherToken ? 'sources'
    : !window.location.hash && window.history.state?.calendar ? 'calendar'
    : !window.location.hash && window.history.state?.progress ? 'progress' : 'home');
  const [panel, setPanel] = useState<'agent' | 'settings' | 'review' | 'screenshot' | null>(null);
  const [revision, setRevision] = useState(0);
  const refreshPlan = useCallback(() => setRevision(n => n + 1), []);
  const home = mobilePane === 'home' && launcherToken !== null;
  const [syncVersion, setSyncVersion] = useState(0);
  const [pendingCount, setPendingCount] = useState(0);
  const progress = mobilePane === 'progress' && launcherToken !== null;
  const calendar = mobilePane === 'calendar' && launcherToken !== null;
  const [notice, setNotice] = useState<Notice | null>(null);
  const [isImporting, setIsImporting] = useState(false);

  const backupKeys = useRef(new Set<string>());
  const fileInputRef = useRef<HTMLInputElement>(null);
  const importLockRef = useRef(false);
  const syncLockRef = useRef(false);
  const busy = isImporting || snapshotLoading || sync.syncing;
  const syncAvailable = !isTauri && launcherToken !== null;

  useEffect(() => {
    if (!ready || !launcherToken) return;
    const controller = new AbortController();
    let loading = false;
    async function refreshFeed() {
      if (loading || !launcherToken || document.hidden) return;
      loading = true;
      const result = await postAcademic<{version:string; groups?:SavedGroup[]}>(
        launcherToken, 'saved-messages', { version:feedVersion.current }, controller.signal);
      loading = false;
      if (controller.signal.aborted) return;
      if (!result.ok) {
        setNotice({tone:'error', title:'未能刷新已导入的微信消息', lines:[result.error]});
      } else if (result.data.groups) {
        feedVersion.current = result.data.version;
        setSavedGroups(result.data.groups);
      }
    }
    void refreshFeed();
    const timer = window.setInterval(refreshFeed, 60000);
    document.addEventListener('visibilitychange', refreshFeed);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshFeed);
    };
  }, [ready, launcherToken, feedRevision]);

  const { sources, sortedGroups } = useMemo(() => {
    const account = sync.account?.alias ?? '';
    const times = new Map(sync.groups.map(g => [g.alias, g.lastMessageAt ?? 0]));
    for (const m of workspace.messages) {
      if (m.platform === 'qq' && m.accountAlias === account) times.set(m.groupAlias, Math.max(times.get(m.groupAlias) ?? 0, m.sentAt));
    }
    const recent = new Map(Array.from(times, ([group, t]) => [buildSourceKey('qq', account, group), t]));
    const sortedGroups = sync.groups
      .map(g => ({ ...g, lastMessageAt: times.get(g.alias) || null }))
      .sort((a, b) => (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0));
    return { sources: deriveSources(workspace, recent), sortedGroups };
  }, [workspace, sync.account, sync.groups]);
  const stats = useMemo(() => deriveStats(workspace, sources), [workspace, sources]);
  const groupName = (item: { platform?: string; accountAlias: string; groupAlias: string }) =>
    (item.platform !== 'qq' && savedGroups.find(g => g.accountAlias === item.accountAlias && g.groupAlias === item.groupAlias)?.name) ||
    sync.synced.find(r => r.accountAlias === item.accountAlias && r.groupAlias === item.groupAlias)?.groupName || item.groupAlias;
  const visibleMessages = useMemo(
    () => filterAndSortMessages(workspace.messages, sourceFilter, query,
      new Map(sources.map(source => [source.key, groupName(source)]))),
    [workspace.messages, sourceFilter, query, sources, sync.synced, savedGroups],
  );
  const [groupsOpen, setGroupsOpen] = useState(false);

  const activeSource = sources.find(source => source.key === sourceFilter);
  const activeSourceLabel = activeSource ? groupName(activeSource) : '全部来源';
  const selectedMessage = useMemo(
    () => visibleMessages.find((message) => message.key === selectedKey) ?? null,
    [visibleMessages, selectedKey],
  );
  const candidates = useMemo(
    () =>
      selectedMessage
        ? getCandidatesForMessage(selectedMessage, workspace.manualCandidateKeys)
        : [],
    [selectedMessage, workspace.manualCandidateKeys],
  );
  const manualMarked = selectedMessage
    ? workspace.manualCandidateKeys.includes(selectedMessage.key)
    : false;

  // 当筛选结果变化导致当前选中项不可见时，自动选中第一条可见消息。
  useEffect(() => {
    if (selectedKey !== null && visibleMessages.some((message) => message.key === selectedKey)) {
      return;
    }
    setSelectedKey(visibleMessages.length > 0 ? visibleMessages[0].key : null);
  }, [visibleMessages, selectedKey]);

  // 只保留在当前历史条目，刷新仍可连接，复制地址不会携带令牌。
  useEffect(() => {
    if (launcherToken) {
      window.history.replaceState({snapshot: 'snapshot=' + launcherToken, calendar, progress}, '',
        window.location.pathname + window.location.search);
    }
  }, [launcherToken, calendar, progress]);

  useEffect(() => {
    const token = launcherToken;
    if (!token || !ready) {
      return;
    }
    let cancelled = false;
    setSnapshotLoading(true);
    setSync((previous) => ({ ...previous, phase: 'loading', error: null }));

    void (async () => {
      try {
        const bootResult = await loadQqBootstrap(token);
        if (cancelled) return;

        let syncLoadMessage: string | null = null;
        let restoredCount = 0;
        let syncedRecords: QqSyncRecord[] = [];
        if (bootResult?.status === 'ready') {
          syncedRecords = bootResult.synced;
          if (bootResult.packages.length > 0) {
            try {
              const outcome = importQQFiles(
                createEmptyWorkspace(),
                bootResult.packages.map((entry) => ({
                  fileName: entry.fileName,
                  text: JSON.stringify(entry.package),
                })),
              );
              setWorkspace(outcome.state);
              restoredCount = bootResult.packages.length;
            } catch (error) {
              syncLoadMessage =
                error instanceof ImportBatchError
                  ? error.issues.map((issue) => issue.message).join('；')
                  : error instanceof Error
                    ? error.message
                    : '已同步导出包校验失败';
            }
          }
        } else if (bootResult?.status === 'error') {
          syncLoadMessage = bootResult.message;
        }

        if (syncLoadMessage) setNotice({ tone: 'info', title: '消息恢复失败', lines: [syncLoadMessage] });
        setSync(previous => ({
          ...previous, phase: 'offline', synced: syncedRecords, restoredCount,
        }));
      } catch (error) {
        if (cancelled) return;
        const message = error instanceof Error ? error.message : '无法读取本机快照';
        setSync((previous) => ({ ...previous, phase: 'error', error: message }));
        setNotice({ tone: 'error', title: '本机快照读取失败', lines: [message] });
      } finally {
        if (!cancelled) {
          setSnapshotLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [launcherToken, ready]);

  const sourceDisplay = activeSource ? (activeSource.platform === 'wechat' ? '微信' : 'QQ') : syncAvailable ? '本机群聊记录' : '离线浏览';
  const emptySourceNote = busy ? '正在加载…' : syncAvailable
    ? '选择课程群，同步最近 30 天的消息。' : '导入消息，或使用「CSU Companion.exe」连接 QQ。';
  const handleSyncQueryChange = (value: string) => {
    setSync((previous) => ({ ...previous, query: value }));
  };

  const handleSelectGroup = (groupId: string) => {
    setSync(prev => ({ ...prev, selected: prev.selected.includes(groupId)
      ? prev.selected.filter(id => id !== groupId) : [...prev.selected, groupId] }));
  };

  const handleRefreshGroups = async () => {
    const token = launcherToken;
    if (!token || sync.refreshing || sync.syncing) return;
    setSync((previous) => ({ ...previous, refreshing: true, error: null }));
    const result = await loadQqOverview(token);
    if (result.status === 'ready') {
      const overview = result.overview;
      setSync((previous) => ({
        ...previous,
        phase: 'ready',
        refreshing: false,
        online: overview.online,
        account: overview.account,
        groups: overview.groups,
        synced: overview.synced,
        selected: previous.account?.id === overview.account?.id
          ? previous.selected.filter(id => overview.groups.some(g => g.groupId === id)) : [],
        error: overview.online ? null : (overview.message ?? '本机 QQ 未连接'),
      }));
      if (!overview.online) {
        setNotice({
          tone: 'info',
          title: '本机 QQ 未连接',
          lines: [overview.message ?? '请确认 QQ/OneBot 已启动；已同步数据仍可查看。'],
        });
      }
    } else {
      setSync((previous) => ({
        ...previous,
        phase: 'error',
        refreshing: false,
        online: false,
        error: result.message,
      }));
      setNotice({
        tone: 'error',
        title: '刷新 QQ 群列表失败',
        lines: [result.message],
      });
    }
  };

  const handleSyncSelected = async () => {
    const token = launcherToken;
    if (!token || !sync.selected.length || syncLockRef.current || sync.refreshing || !sync.online) return false;
    syncLockRef.current = true;
    const failed: string[] = [];
    const errors: string[] = [];
    let next = qqWorkspace, synced = sync.synced, added = 0, count = 0;
    try {
      for (const [i, id] of sync.selected.entries()) {
        const name = sync.groups.find(g => g.groupId === id)?.groupName || id;
        setSync(prev => ({ ...prev, syncing: true, error: null, progress: `正在导入 ${i+1}/${sync.selected.length} · ${name}` }));
        try {
          const result = await syncQqGroup(token, id);
          if (result.status === 'error') throw new Error(result.message);
          const data = result.result;
          next = importQQFiles(next, [{fileName:data.fileName, text:JSON.stringify(data.package)}]).state;
          synced = upsertQqSyncRecord(synced, data.record);
          added += data.summary.added;
          count += data.record.messageCount;
        } catch (e) {
          failed.push(id);
          errors.push(`${name}：${e instanceof Error ? e.message : '导入失败'}`);
        }
      }
      setWorkspace(next);
      if (ready && added) setSyncVersion(n => n + 1);
      if (!ready && !count && !failed.length) errors.push('所选群近 30 天没有可导入的消息，请选择有记录的群。');
      setSync(prev => ({...prev, synced, selected:failed, query:'', error:errors.join('；') || null,
        groups:prev.groups.map(g => {
          const record = synced.find(r => r.accountId === prev.account?.id && r.groupId === g.groupId);
          return record ? {...g, synced:true, messageCount:record.messageCount,lastSyncAt:record.lastSyncAt} : g;
        })}));
      if (errors.length) return false;
      setGroupsOpen(false);
      if (ready) setMobilePane('messages');
      setNotice({tone:'success',title:`已导入 ${sync.selected.length} 个群`,lines:[`新增 ${added} 条消息，已自动去重。`]});
      return true;
    } finally {
      syncLockRef.current = false;
      setSync(prev => ({...prev, syncing:false, progress:''}));
    }
  };

  const openFilePicker = () => {
    if (busy || importLockRef.current) return;
    fileInputRef.current?.click();
  };

  const handleFiles = async (files: File[]) => {
    if (files.length === 0 || importLockRef.current || snapshotLoading) return;
    importLockRef.current = true;
    setIsImporting(true);
    setNotice(null);
    try {
      const readFiles: ImportFile[] = [];
      const readIssues: ImportIssue[] = [];
      for (const file of files) {
        try {
          readFiles.push(await readLocalImportFile(file));
        } catch (error) {
          readIssues.push({
            fileName: file.name || '未命名文件',
            message: error instanceof Error ? error.message : '读取文件失败',
          });
        }
      }
      if (readIssues.length > 0) {
        throw new ImportBatchError('validation', readIssues);
      }

      const outcome = importQQFiles(qqWorkspace, readFiles);
      outcome.summary.newMessageKeys.forEach(key => backupKeys.current.add(key));
      setWorkspace(outcome.state);
      setNotice({
        tone: 'success',
        title: '导入完成 · 仅本次会话',
        lines: [
          `${outcome.summary.files} 个文件：新增 ${outcome.summary.added} 条消息，去重 ${outcome.summary.duplicates} 条。`,
        ],
      });
    } catch (error) {
      if (error instanceof ImportBatchError) {
        setNotice({
          tone: 'error',
          title:
            error.kind === 'conflict'
              ? '导入失败：消息冲突，整批未写入'
              : '导入失败：校验未通过，整批未写入',
          lines: error.issues.map((issue) =>
            issue.fileName ? `${issue.fileName}：${issue.message}` : issue.message,
          ),
        });
      } else {
        setNotice({
          tone: 'error',
          title: '导入失败，整批未写入',
          lines: [error instanceof Error ? error.message : '发生未知错误'],
        });
      }
    } finally {
      importLockRef.current = false;
      setIsImporting(false);
    }
  };

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const files = input.files ? Array.from(input.files) : [];
    input.value = '';
    if (files.length > 0) {
      void handleFiles(files);
    }
  };

  const handleSelectSource = (key: string) => {
    setSourceFilter(key);
    setMobilePane('messages');
  };

  const handleSelectMessage = (key: string) => {
    setSelectedKey(key);
    setMobilePane('detail');
  };

  const handleClearFilters = () => {
    setQuery('');
    setSourceFilter('all');
  };

  const handleToggleManual = () => {
    if (!selectedMessage) return;
    setWorkspace(previous => ({ ...previous, manualCandidateKeys: toggleManualCandidate(workspace, selectedMessage.key).manualCandidateKeys }));
  };

  const syncPanel: QqSyncPanelProps | null = syncAvailable
    ? {
        phase: sync.phase,
        online: sync.online,
        account: sync.account,
        groups: sortedGroups,
        selected: sync.selected, progress: sync.progress,
        query: sync.query,
        syncing: sync.syncing,
        refreshing: sync.refreshing,
        error: sync.error,
        restoredCount: sync.restoredCount,
        onQueryChange: handleSyncQueryChange,
        onSelectGroup: handleSelectGroup,
        onSync: handleSyncSelected,
        onRefresh: () => {
          void handleRefreshGroups();
        },
      }
    : null;

  if (launcherToken && syncPanel && !ready) return <Setup token={launcherToken} onReady={enter} sync={syncPanel}/>;

  return (
    <div className="app-shell flex h-dvh w-full overflow-hidden lg:grid lg:grid-cols-[264px_382px_minmax(0,1fr)]">
      <input
        ref={fileInputRef}
        type="file"
        accept=".json,application/json"
        multiple
        className="hidden"
        tabIndex={-1}
        aria-hidden="true"
        disabled={busy}
        onChange={handleFileInputChange}
      />

      <div
        className={cx(
          'h-full min-h-0 w-full min-w-0 flex-1 flex-col lg:flex',
          mobilePane === 'sources' ? 'flex' : 'hidden',
        )}
      >
        <Sidebar
          agentRows={selectedMessage ? [...workspace.messages.filter(m=>m.sourceKey===selectedMessage.sourceKey &&
            m.sentAt<=selectedMessage.sentAt && m.sentAt>=selectedMessage.sentAt-1800 &&
            m.key!==selectedMessage.key && localDayKey(m.sentAt)===localDayKey(selectedMessage.sentAt))
            .sort((a,b)=>a.sentAt-b.sentAt).slice(-5),selectedMessage] : []}
          panel={panel}
          setPanel={setPanel}
          home={home} onHome={() => setMobilePane('home')} onPending={setPendingCount}
          progress={progress} onProgress={() => setMobilePane('progress')}
          calendar={calendar}
          onCalendar={() => setMobilePane('calendar')}
          syncVersion={syncVersion}
          onMessagesSaved={() => reloadFeed(n => n + 1)}
          onTaskSaved={refreshPlan}
          stats={stats}
          sources={sources}
          token={launcherToken}
          messages={workspace.messages.filter(m => backupKeys.current.has(m.key))}
          groupsOpen={groupsOpen}
          setGroupsOpen={open => {
            setGroupsOpen(open);
            if (open) void handleRefreshGroups();
          }}
          groupName={groupName}
          activeSourceKey={sourceFilter}
          onSelectSource={handleSelectSource}
          onImport={openFilePicker}
          busy={busy}
          sync={syncPanel}
        />
      </div>

      {home ? (
        <main className="col-span-2 h-full min-h-0 min-w-0 flex-1">
          <Dashboard token={launcherToken} revision={revision} pending={pendingCount}
            onMenu={() => setMobilePane('sources')} onCalendar={() => setMobilePane('calendar')}
            onReview={() => setPanel('review')} />
        </main>
      ) : progress ? (
        <main className="col-span-2 h-full min-h-0 min-w-0 flex-1">
          <Suspense fallback={<p className="p-6 text-ink-soft">正在打开学业进度…</p>}>
            <DegreeProgress token={launcherToken} onMenu={() => setMobilePane('sources')}/>
          </Suspense>
        </main>
      ) : calendar ? (
        <main className="col-span-2 h-full min-h-0 min-w-0 flex-1">
          <CalendarView
            sourceGroups={[...savedGroups.map(g=>({...g,platform:'wx'})),
              ...sync.synced.filter(g=>!sync.account || g.accountId===sync.account.id).map(g=>({...g,platform:'qq',name:g.groupName}))]}
            qqNames={sync.synced.filter(g => (!sync.account || g.accountId === sync.account.id) && g.groupName !== g.groupId).map(g => g.groupName)}
            token={launcherToken}
            revision={revision}
            onBack={() => setMobilePane('sources')}
            onReview={() => setPanel('review')}
          />
        </main>
      ) : (
        <>
          <div
            className={cx(
              'h-full min-h-0 w-full min-w-0 flex-1 flex-col lg:flex',
              mobilePane === 'messages' ? 'flex' : 'hidden',
            )}
          >
            <MessageList
              visibleMessages={visibleMessages}
              totalMessages={workspace.messages.length}
              packageCount={workspace.packages.length}
              query={query}
              onQueryChange={setQuery}
              activeSourceLabel={activeSourceLabel}
              groupName={m => (m.platform === 'wechat' ? '微信 · ' : 'QQ · ') + groupName(m)}
              selectedKey={selectedKey}
              onSelectMessage={handleSelectMessage}
              manualCandidateKeys={workspace.manualCandidateKeys}
              notice={notice}
              onDismissNotice={() => setNotice(null)}
              onClearFilters={handleClearFilters}
              onImport={syncAvailable ? () => { setMobilePane('sources'); setGroupsOpen(true); void handleRefreshGroups(); } : openFilePicker}
              onBackToSources={() => setMobilePane('sources')}
              busy={busy}
              sourceDisplay={sourceDisplay}
              emptySourceNote={emptySourceNote}
              syncAvailable={syncAvailable}
            />
          </div>

          <div
            className={cx(
              'h-full min-h-0 w-full min-w-0 flex-1 flex-col lg:flex',
              mobilePane === 'detail' ? 'flex' : 'hidden',
            )}
          >
            <DetailPanel token={launcherToken}
              message={selectedMessage}
              groupName={selectedMessage ? groupName(selectedMessage) : ''}
              candidates={candidates}
              manualMarked={manualMarked}
              onToggleManual={handleToggleManual}
              onBackToList={() => setMobilePane('messages')}
            />
          </div>
        </>
      )}
    </div>
  );
}
