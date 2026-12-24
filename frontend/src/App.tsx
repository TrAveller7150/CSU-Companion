import { Setup } from './components/Setup';
import { Dashboard } from './components/Dashboard';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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

type MobilePane = 'home' | 'sources' | 'messages' | 'detail' | 'calendar';

type SyncPhase = 'offline' | 'loading' | 'ready' | 'error';

interface SyncUiState {
  phase: SyncPhase;
  online: boolean;
  account: QqAccountInfo | null;
  groups: QqGroupInfo[];
  synced: QqSyncRecord[];
  selectedGroupId: string | null;
  query: string;
  syncing: boolean;
  refreshing: boolean;
  error: string | null;
  restoredCount: number;
}

export default function App() {
  const [token] = useState(() => isTauriRuntime() ? null : readSnapshotTokenFromHash(window.location.hash));
  const [ready, setReady] = useState(false);
  const enter = useCallback(() => setReady(true), []);
  if (token && !ready) return <Setup token={token} onReady={enter}/>;
  return <Workspace/>;
}

function Workspace() {
  const isTauri = isTauriRuntime();
  const [workspace, setWorkspace] = useState(createEmptyWorkspace);
  const [snapshotLoading, setSnapshotLoading] = useState(false);
  const [launcherToken, setLauncherToken] = useState<string | null>(() =>
    isTauriRuntime() ? null : readSnapshotTokenFromHash(window.location.hash),
  );
  const [sync, setSync] = useState<SyncUiState>(() => ({
    phase: launcherToken ? 'loading' : 'offline',
    online: false,
    account: null,
    groups: [],
    synced: [],
    selectedGroupId: null,
    query: '',
    syncing: false,
    refreshing: false,
    error: null,
    restoredCount: 0,
  }));
  const [query, setQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState('all');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [mobilePane, setMobilePane] = useState<MobilePane>(launcherToken ? 'home' : 'sources');
  const [panel, setPanel] = useState<'settings' | 'review' | 'screenshot' | null>(null);
  const [revision, setRevision] = useState(0);
  const refreshPlan = useCallback(() => setRevision(n => n + 1), []);
  const home = mobilePane === 'home' && launcherToken !== null;
  const [syncVersion, setSyncVersion] = useState(0);
  const [pendingCount, setPendingCount] = useState(0);
  const calendar = mobilePane === 'calendar' && launcherToken !== null;
  const [notice, setNotice] = useState<Notice | null>(null);
  const [isImporting, setIsImporting] = useState(false);

  const backupKeys = useRef(new Set<string>());
  const fileInputRef = useRef<HTMLInputElement>(null);
  const importLockRef = useRef(false);
  const syncLockRef = useRef(false);
  const busy = isImporting || snapshotLoading || sync.syncing;
  const syncAvailable = !isTauri && launcherToken !== null;

  const { sources, sortedGroups } = useMemo(() => {
    const account = sync.account?.alias ?? '';
    const times = new Map(sync.groups.map(g => [g.alias, g.lastMessageAt ?? 0]));
    for (const m of workspace.messages) {
      if (m.accountAlias === account) times.set(m.groupAlias, Math.max(times.get(m.groupAlias) ?? 0, m.sentAt));
    }
    const recent = new Map(Array.from(times, ([group, t]) => [buildSourceKey('qq', account, group), t]));
    const sortedGroups = sync.groups
      .map(g => ({ ...g, lastMessageAt: times.get(g.alias) || null }))
      .sort((a, b) => (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0));
    return { sources: deriveSources(workspace, recent), sortedGroups };
  }, [workspace, sync.account, sync.groups]);
  const stats = useMemo(() => deriveStats(workspace, sources), [workspace, sources]);
  const visibleMessages = useMemo(
    () => filterAndSortMessages(workspace.messages, sourceFilter, query),
    [workspace.messages, sourceFilter, query],
  );
  const groupName = (item: { accountAlias: string; groupAlias: string }) =>
    sync.synced.find(r => r.accountAlias === item.accountAlias && r.groupAlias === item.groupAlias)?.groupName || item.groupAlias;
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

  // 启动器通过 URL 片段传入一次性随机令牌；仅恢复用户先前主动同步的群。
  useEffect(() => {
    const token = isTauri ? null : readSnapshotTokenFromHash(window.location.hash);
    if (!token) {
      return;
    }
    let cancelled = false;
    setLauncherToken(token);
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
          if (window.location.hash) {
            window.history.replaceState(
              null,
              '',
              `${window.location.pathname}${window.location.search}`,
            );
          }
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isTauri]);

  const sourceDisplay = sync.online ? 'QQ 已连接' : syncAvailable ? '本机记录' : '离线浏览';
  const emptySourceNote = busy ? '正在加载…' : syncAvailable
    ? '选择课程群，同步最近 30 天的消息。' : '导入消息，或使用「打开消息中心」连接 QQ。';
  const handleSyncQueryChange = (value: string) => {
    setSync((previous) => ({ ...previous, query: value }));
  };

  const handleSelectGroup = (groupId: string) => {
    setSync((previous) => ({ ...previous, selectedGroupId: groupId }));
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
        selectedGroupId:
          previous.selectedGroupId &&
          overview.groups.some((group) => group.groupId === previous.selectedGroupId)
            ? previous.selectedGroupId
            : null,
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
    const groupId = sync.selectedGroupId;
    if (
      !token ||
      !groupId ||
      syncLockRef.current ||
      sync.syncing ||
      sync.refreshing ||
      !sync.online
    ) {
      return;
    }
    syncLockRef.current = true;
    setSync((previous) => ({ ...previous, syncing: true, error: null }));
    try {
      const result = await syncQqGroup(token, groupId);
      if (result.status === 'error') {
        setSync((previous) => ({
          ...previous,
          syncing: false,
          error: result.message,
          online: result.code.startsWith('onebot_') ? false : previous.online,
        }));
        setNotice({
          tone: 'error',
          title: 'QQ 群同步失败',
          lines: [result.message, '已保留此前同步的数据。'],
        });
        return;
      }
      const data = result.result;
      if (data.summary.added > 0) setSyncVersion(n => n + 1);
      try {
        const outcome = importQQFiles(workspace, [
          { fileName: data.fileName, text: JSON.stringify(data.package) },
        ]);
        const nextSynced = upsertQqSyncRecord(sync.synced, data.record);
        setWorkspace(outcome.state);
        setGroupsOpen(false);
        setMobilePane('messages');
        setSync((previous) => ({
          ...previous,
          syncing: false,
          error: null,
          synced: nextSynced,
          groups: previous.groups.map((group) =>
            group.groupId === data.record.groupId &&
            (previous.account === null || previous.account.id === data.record.accountId)
              ? {
                  ...group,
                  synced: true,
                  messageCount: data.record.messageCount,
                  lastSyncAt: data.record.lastSyncAt,
                  start: data.record.start,
                  endExclusive: data.record.endExclusive,
                }
              : group,
          ),
        }));
        setNotice({
          tone: 'success',
          title: `QQ 群同步完成 · ${data.record.groupName || data.record.groupId}`,
          lines: [
            `新增 ${data.summary.added} 条，去重 ${data.summary.duplicates} 条，累计 ${data.summary.totalMessages} 条。`,
          ],
        });
      } catch (error) {
        const message =
          error instanceof ImportBatchError
            ? error.issues.map((issue) => issue.message).join('；')
            : error instanceof Error
              ? error.message
              : '同步结果导入失败';
        setSync((previous) => ({ ...previous, syncing: false, error: message }));
        setNotice({
          tone: 'error',
          title: '同步结果导入失败',
          lines: [message, '本机同步数据已保存，刷新页面后可恢复。'],
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'QQ 群同步失败';
      setSync((previous) => ({ ...previous, syncing: false, error: message }));
      setNotice({
        tone: 'error',
        title: 'QQ 群同步失败',
        lines: [message, '已保留此前同步的数据。'],
      });
    } finally {
      syncLockRef.current = false;
      setSync((previous) => ({ ...previous, syncing: false }));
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

      const outcome = importQQFiles(workspace, readFiles);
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
    setWorkspace((previous) => toggleManualCandidate(previous, selectedMessage.key));
  };

  const syncPanel: QqSyncPanelProps | null = syncAvailable
    ? {
        phase: sync.phase,
        online: sync.online,
        account: sync.account,
        groups: sortedGroups,
        synced: sync.synced,
        selectedGroupId: sync.selectedGroupId,
        query: sync.query,
        syncing: sync.syncing,
        refreshing: sync.refreshing,
        error: sync.error,
        restoredCount: sync.restoredCount,
        onQueryChange: handleSyncQueryChange,
        onSelectGroup: handleSelectGroup,
        onSync: () => {
          void handleSyncSelected();
        },
        onRefresh: () => {
          void handleRefreshGroups();
        },
      }
    : null;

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
          panel={panel}
          setPanel={setPanel}
          home={home} onHome={() => setMobilePane('home')} onPending={setPendingCount}
          calendar={calendar}
          onCalendar={() => setMobilePane('calendar')}
          syncVersion={syncVersion}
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
      ) : calendar ? (
        <main className="col-span-2 h-full min-h-0 min-w-0 flex-1">
          <CalendarView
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
              groupName={groupName}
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
            <DetailPanel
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
