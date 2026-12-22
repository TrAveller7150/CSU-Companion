import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { DetailPanel } from './components/DetailPanel';
import { MessageList } from './components/MessageList';
import type { Notice } from './components/NoticeBanner';
import { Sidebar } from './components/Sidebar';
import {
  PRIMARY_SNAPSHOT_NAME,
  describeActiveSource,
  isTauriRuntime,
  loadLauncherSnapshot,
  readLocalImportFile,
  readSnapshotTokenFromHash,
  type SnapshotState,
} from './data/snapshotSource';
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

export default function App() {
  const [workspace, setWorkspace] = useState(createEmptyWorkspace);
  const [snapshot, setSnapshot] = useState<SnapshotState>({ phase: 'none' });
  const [snapshotLoading, setSnapshotLoading] = useState(false);
  const [importedFiles, setImportedFiles] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState('all');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [mobilePane, setMobilePane] = useState<MobilePane>('messages');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [isImporting, setIsImporting] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const importLockRef = useRef(false);
  const isTauri = isTauriRuntime();
  const busy = isImporting || snapshotLoading;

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

  // 启动器通过 URL 片段传入一次性随机快照令牌；载入后立即从地址栏移除。
  useEffect(() => {
    const token = readSnapshotTokenFromHash(window.location.hash);
    if (!token) {
      return;
    }
    let cancelled = false;
    setSnapshot({ phase: 'loading' });
    setSnapshotLoading(true);

    void (async () => {
      try {
        const result = await loadLauncherSnapshot(token);
        if (cancelled) return;
        if (result.status === 'unavailable') {
          setSnapshot({ phase: 'missing', checked: result.checked });
          return;
        }
        if (result.status === 'error') {
          setSnapshot({ phase: 'error', source: result.source, message: result.message });
          setNotice({
            tone: 'error',
            title: result.source ? `本机快照 ${result.source} 读取失败` : '本机快照读取失败',
            lines: [result.message, '已保持空态，未载入其他文件。'],
          });
          return;
        }
        try {
          const outcome = importQQFiles(createEmptyWorkspace(), [
            { fileName: result.source, text: result.text },
          ]);
          setWorkspace(outcome.state);
          setSnapshot({ phase: 'loaded', source: result.source, fallback: result.fallback });
        } catch (error) {
          const message =
            error instanceof ImportBatchError
              ? error.issues.map((issue) => issue.message).join('；')
              : error instanceof Error
                ? error.message
                : '本机快照校验失败';
          setSnapshot({ phase: 'error', source: result.source, message });
          setNotice({
            tone: 'error',
            title: `本机快照 ${result.source} 校验失败`,
            lines: [message, '已保持空态，未回退到其他文件。'],
          });
        }
      } catch (error) {
        if (cancelled) return;
        const message = error instanceof Error ? error.message : '无法读取本机快照';
        setSnapshot({ phase: 'error', source: null, message });
        setNotice({
          tone: 'error',
          title: '本机快照读取失败',
          lines: [message],
        });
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
  }, []);

  const sourceDisplay = describeActiveSource(snapshot, importedFiles, isTauri);

  let emptySourceNote: string;
  if (snapshot.phase === 'missing') {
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
    snapshot.phase === 'loaded' && snapshot.fallback
      ? {
          tone: 'info',
          title: `已回退载入 ${snapshot.source}`,
          lines: [`未找到 ${PRIMARY_SNAPSHOT_NAME}，实际来源为 ${snapshot.source}。`],
        }
      : null;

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

  return (
    <div className="app-shell flex h-dvh w-full overflow-hidden lg:grid lg:grid-cols-[238px_382px_minmax(0,1fr)]">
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
          candidates={candidates}
          manualMarked={manualMarked}
          onToggleManual={handleToggleManual}
          onBackToList={() => setMobilePane('messages')}
        />
      </div>
    </div>
  );
}
