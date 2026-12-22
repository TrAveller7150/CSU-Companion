import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { DetailPanel } from './components/DetailPanel';
import { MessageList } from './components/MessageList';
import type { Notice } from './components/NoticeBanner';
import { Sidebar } from './components/Sidebar';
import type { QqSyncPanelProps } from './components/QqSyncPanel';
import {
  PRIMARY_SNAPSHOT_NAME,
  describeActiveSource,
  isTauriRuntime,
  loadLauncherSnapshot,
  readLocalImportFile,
  readSnapshotTokenFromHash,
  type SnapshotLoadResult,
  type SnapshotState,
} from './data/snapshotSource';
import {
  describeQqSyncSource,
  loadQqBootstrap,
  loadQqOverview,
  syncQqGroup,
  upsertQqSyncRecord,
  type QqAccountInfo,
  type QqGroupInfo,
  type QqOverviewResponse,
  type QqSyncRecord,
} from './data/qqSync';
import {
  createEmptyWorkspace,
  deriveCoverage,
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

type MobilePane = 'sources' | 'messages' | 'detail';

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
  sourceLabel: string | null;
}

export default function App() {
  const isTauri = isTauriRuntime();
  const [workspace, setWorkspace] = useState(createEmptyWorkspace);
  const [snapshot, setSnapshot] = useState<SnapshotState>({ phase: 'none' });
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
    sourceLabel: null,
  }));
  const [importedFiles, setImportedFiles] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState('all');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [mobilePane, setMobilePane] = useState<MobilePane>('messages');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [isImporting, setIsImporting] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const importLockRef = useRef(false);
  const syncLockRef = useRef(false);
  const busy = isImporting || snapshotLoading || sync.syncing;
  const syncAvailable = !isTauri && launcherToken !== null;

  const sources = useMemo(() => deriveSources(workspace), [workspace]);
  const coverage = useMemo(() => deriveCoverage(workspace), [workspace]);
  const stats = useMemo(() => deriveStats(workspace, sources), [workspace, sources]);
  const visibleMessages = useMemo(
    () => filterAndSortMessages(workspace.messages, sourceFilter, query),
    [workspace.messages, sourceFilter, query],
  );
  const activeSourceLabel =
    sourceFilter === 'all'
      ? '全部来源'
      : (sources.find((source) => source.key === sourceFilter)?.groupAlias ?? '全部来源');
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

  // 启动器通过 URL 片段传入一次性随机令牌；快照回退、已同步包恢复与 QQ 状态并行加载。
  useEffect(() => {
    const token = isTauri ? null : readSnapshotTokenFromHash(window.location.hash);
    if (!token) {
      return;
    }
    let cancelled = false;
    setLauncherToken(token);
    setSnapshot({ phase: 'loading' });
    setSnapshotLoading(true);
    setSync((previous) => ({ ...previous, phase: 'loading', error: null }));

    void (async () => {
      try {
        const snapshotPromise: Promise<SnapshotLoadResult> = loadLauncherSnapshot(token).catch(
          (error): SnapshotLoadResult => ({
            status: 'error',
            source: null,
            message: error instanceof Error ? error.message : '无法读取本机快照',
          }),
        );
        const bootstrapPromise = isTauri ? Promise.resolve(null) : loadQqBootstrap(token);
        const overviewPromise = isTauri ? Promise.resolve(null) : loadQqOverview(token);
        const [snapResult, bootResult, overResult] = await Promise.all([
          snapshotPromise,
          bootstrapPromise,
          overviewPromise,
        ]);
        if (cancelled) return;

        let workspaceFromSynced = false;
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
              workspaceFromSynced = true;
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

        let noticeToSet: Notice | null = null;
        if (!workspaceFromSynced) {
          if (snapResult.status === 'unavailable') {
            setSnapshot({ phase: 'missing', checked: snapResult.checked });
          } else if (snapResult.status === 'error') {
            setSnapshot({
              phase: 'error',
              source: snapResult.source,
              message: snapResult.message,
            });
            noticeToSet = {
              tone: 'error',
              title: snapResult.source
                ? `本机快照 ${snapResult.source} 读取失败`
                : '本机快照读取失败',
              lines: [snapResult.message, '已保持空态，未载入其他文件。'],
            };
          } else {
            try {
              const outcome = importQQFiles(createEmptyWorkspace(), [
                { fileName: snapResult.source, text: snapResult.text },
              ]);
              setWorkspace(outcome.state);
              setSnapshot({
                phase: 'loaded',
                source: snapResult.source,
                fallback: snapResult.fallback,
              });
            } catch (error) {
              const message =
                error instanceof ImportBatchError
                  ? error.issues.map((issue) => issue.message).join('；')
                  : error instanceof Error
                    ? error.message
                    : '本机快照校验失败';
              setSnapshot({ phase: 'error', source: snapResult.source, message });
              noticeToSet = {
                tone: 'error',
                title: `本机快照 ${snapResult.source} 校验失败`,
                lines: [message, '已保持空态，未回退到其他文件。'],
              };
            }
          }
          if (
            noticeToSet === null &&
            syncLoadMessage !== null &&
            snapResult.status === 'ready'
          ) {
            noticeToSet = {
              tone: 'info',
              title: '已同步数据暂不可用，已回退离线快照',
              lines: [syncLoadMessage],
            };
          } else if (
            noticeToSet === null &&
            bootResult?.status === 'error' &&
            snapResult.status === 'ready'
          ) {
            noticeToSet = {
              tone: 'info',
              title: '同步服务不可用，已载入离线快照',
              lines: [bootResult.message],
            };
          }
        } else {
          if (snapResult.status === 'unavailable') {
            setSnapshot({ phase: 'missing', checked: snapResult.checked });
          } else if (snapResult.status === 'error') {
            setSnapshot({
              phase: 'error',
              source: snapResult.source,
              message: snapResult.message,
            });
          } else {
            setSnapshot({
              phase: 'loaded',
              source: snapResult.source,
              fallback: snapResult.fallback,
            });
          }
          const total = syncedRecords.reduce((sum, record) => sum + record.messageCount, 0);
          noticeToSet = {
            tone: 'success',
            title: '已恢复本机已同步 QQ 数据',
            lines: [
              syncLoadMessage
                ? `已恢复 ${restoredCount} 个群；${syncLoadMessage}`
                : `已恢复 ${restoredCount} 个群，共 ${total} 条消息。`,
            ],
          };
        }
        if (noticeToSet) setNotice(noticeToSet);

        let overview: QqOverviewResponse | null = null;
        let syncErrorMessage = syncLoadMessage;
        if (overResult?.status === 'ready') {
          overview = overResult.overview;
          if (overview.synced.length > 0 || !workspaceFromSynced) {
            syncedRecords = overview.synced;
          }
          if (!overview.online) {
            syncErrorMessage = overview.message ?? '本机 QQ 未连接';
          } else if (!workspaceFromSynced || restoredCount > 0) {
            syncErrorMessage = workspaceFromSynced ? null : syncErrorMessage;
          }
        } else if (overResult?.status === 'error' && !syncErrorMessage) {
          syncErrorMessage = overResult.message;
        }
        const sourceLabel = workspaceFromSynced
          ? describeQqSyncSource(syncedRecords)
          : null;
        setSync((previous) => {
          const selectedGroupId =
            previous.selectedGroupId &&
            overview?.groups.some((group) => group.groupId === previous.selectedGroupId)
              ? previous.selectedGroupId
              : (overview?.groups[0]?.groupId ?? null);
          return {
            ...previous,
            phase: overview ? 'ready' : 'error',
            online: overview ? overview.online : false,
            account: overview ? overview.account : null,
            groups: overview ? overview.groups : [],
            synced: syncedRecords,
            selectedGroupId,
            syncing: false,
            refreshing: false,
            error: syncErrorMessage,
            restoredCount,
            sourceLabel,
          };
        });
      } catch (error) {
        if (cancelled) return;
        const message = error instanceof Error ? error.message : '无法读取本机快照';
        setSnapshot({ phase: 'error', source: null, message });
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

  const manualSuffix =
    importedFiles.length > 0 ? `；另补导 ${importedFiles.length} 个文件` : '';
  const sourceDisplay = sync.sourceLabel
    ? `${sync.sourceLabel}${manualSuffix}`
    : describeActiveSource(snapshot, importedFiles, isTauri);

  let emptySourceNote: string;
  if (syncAvailable && (snapshotLoading || sync.phase === 'loading')) {
    emptySourceNote = '正在恢复已同步数据并检查本机 QQ 连接，请稍候…';
  } else if (syncAvailable && sync.phase === 'ready' && !sync.online) {
    emptySourceNote =
      '本机 QQ 未连接；此前已同步的数据会自动恢复，也可使用备用文件导入载入本机 QQ v1 JSON。';
  } else if (syncAvailable) {
    emptySourceNote =
      '在上方选择 QQ 群并点击同步，拉取最近 7 天消息；也可使用备用文件导入本机 QQ v1 JSON。';
  } else if (snapshot.phase === 'missing') {
    const checked =
      snapshot.checked.length > 0 ? snapshot.checked.join(' 或 ') : PRIMARY_SNAPSHOT_NAME;
    emptySourceNote = `未找到本机快照 ${checked}，已显示空态。可直接选择本机 QQ v1 JSON 文件，数据只保留在当前会话。`;
  } else if (snapshot.phase === 'loading') {
    emptySourceNote = '正在从本机启动器载入默认快照，请稍候…';
  } else if (snapshot.phase === 'error') {
    emptySourceNote =
      '本机快照读取或校验失败，已保持空态。可直接选择本机 JSON 文件重试；数据只保留在当前会话。';
  } else if (isTauri) {
    emptySourceNote =
      'Tauri 桌面版直接使用本机文件选择读取 QQ v1 JSON，不上传、不写入磁盘。';
  } else {
    emptySourceNote =
      '选择本机 QQ v1 JSON 文件开始整理；数据只保留在当前会话，不上传、不写入磁盘。';
  }

  const systemNotice: Notice | null =
    sync.sourceLabel === null && snapshot.phase === 'loaded' && snapshot.fallback
      ? {
          tone: 'info',
          title: `已回退载入 ${snapshot.source}`,
          lines: [`未找到 ${PRIMARY_SNAPSHOT_NAME}，实际来源为 ${snapshot.source}。`],
        }
      : null;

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
            : (overview.groups[0]?.groupId ?? null),
        error: overview.online ? null : (overview.message ?? '本机 QQ 未连接'),
        sourceLabel: previous.sourceLabel
          ? describeQqSyncSource(overview.synced)
          : previous.sourceLabel,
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
      try {
        const outcome = importQQFiles(workspace, [
          { fileName: data.fileName, text: JSON.stringify(data.package) },
        ]);
        const nextSynced = upsertQqSyncRecord(sync.synced, data.record);
        setWorkspace(outcome.state);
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
          sourceLabel: describeQqSyncSource(nextSynced),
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
      setWorkspace(outcome.state);
      const names = files.map((file) => file.name || '未命名文件');
      setImportedFiles((previous) => {
        const next = [...previous];
        for (const name of names) {
          if (!next.includes(name)) next.push(name);
        }
        return next;
      });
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
        groups: sync.groups,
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
          stats={stats}
          sources={sources}
          coverage={coverage}
          activeSourceKey={sourceFilter}
          onSelectSource={handleSelectSource}
          onImport={openFilePicker}
          busy={busy}
          snapshot={snapshot}
          importedFiles={importedFiles}
          isTauri={isTauri}
          sync={syncPanel}
          syncSourceLabel={sync.sourceLabel}
        />
      </div>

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
          showSourceLabels={sourceFilter === 'all'}
          selectedKey={selectedKey}
          onSelectMessage={handleSelectMessage}
          manualCandidateKeys={workspace.manualCandidateKeys}
          notice={notice}
          systemNotice={systemNotice}
          onDismissNotice={() => setNotice(null)}
          onClearFilters={handleClearFilters}
          onImport={openFilePicker}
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
          launcherToken={launcherToken}
          candidates={candidates}
          manualMarked={manualMarked}
          onToggleManual={handleToggleManual}
          onBackToList={() => setMobilePane('messages')}
        />
      </div>
    </div>
  );
}
