import { useEffect, useId, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  History,
  Loader2,
  RefreshCw,
  Settings2,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import type { MessageRecord } from '../domain/types';
import { formatLocalDateTime } from '../lib/format';
import { cx } from '../lib/cx';

type DraftKind = 'homework' | 'exam' | 'change' | 'other';
type DraftField = keyof AcademicDraft;
type Provider = 'local' | 'deepseek' | 'custom';
type TargetMode = 'new' | 'existing';

interface AcademicDraft {
  kind: DraftKind;
  course: string;
  title: string;
  deadline: string;
  location: string;
  requirements: string;
}

interface AcademicTask extends AcademicDraft {
  id: string;
  version: number;
  groupAlias: string;
  accountAlias: string;
}

interface AcademicMessagePayload {
  id: string;
  text: string;
  sentAt: number;
  groupAlias: string;
  accountAlias: string;
}

interface AcademicConfig {
  baseUrl: string;
  model: string;
  apiKey: string;
}

interface ExtractBody {
  message: AcademicMessagePayload;
  config: AcademicConfig;
}

interface SaveBody {
  message: AcademicMessagePayload;
  draft: AcademicDraft;
  taskId?: string;
  version?: number;
  fields: DraftField[];
}

interface PendingConfirmation {
  host: string;
  body: ExtractBody;
}

interface WorkflowProps {
  message: MessageRecord;
  token: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  configKey: string;
}

interface HistorySourceView {
  text: string;
  sentAt: string;
  groupAlias: string;
  accountAlias: string;
  messageId: string;
}

interface HistoryItemView {
  heading: string;
  time: string;
  summary: string;
  extra: string;
  fields: string[];
  source: HistorySourceView | null;
  raw: string | null;
}

type ApiResult<T> = { ok: true; data: T } | { ok: false; error: string };

const LOCAL_BASE_URL = 'http://127.0.0.1:18081/v1';
const LOCAL_MODEL = 'qwen';
const DEEPSEEK_BASE_URL = 'https://api.deepseek.com';
const DEEPSEEK_MODEL = 'deepseek-flash';
const DRAFT_FIELDS: readonly DraftField[] = [
  'kind',
  'course',
  'title',
  'deadline',
  'location',
  'requirements',
];
const FIELD_LABELS: Record<DraftField, string> = {
  kind: '类型',
  course: '课程',
  title: '标题',
  deadline: '截止时间',
  location: '地点',
  requirements: '要求',
};
const KIND_LABELS: Record<DraftKind, string> = {
  homework: '作业',
  exam: '考试',
  change: '变动',
  other: '其他',
};
const KIND_OPTIONS: readonly DraftKind[] = ['homework', 'exam', 'change', 'other'];
const INPUT_CLASS =
  'focus-ring w-full rounded-lg border border-line bg-white px-2.5 py-1.5 text-[11.5px] text-ink outline-none transition-colors placeholder:text-muted/70 focus:border-accent-line';
const ACADEMIC_ERROR_MESSAGES: Record<string, string> = {
  invalid_message: '消息格式无效，无法提取或保存。',
  invalid_draft: '事务草稿格式无效。',
  invalid_deadline: '截止时间需为 YYYY-MM-DD HH:MM。',
  invalid_fields: '更新字段无效。',
  fields_required: '请至少勾选一个要更新的字段。',
  missing_course_or_title: '课程和标题不能为空。',
  duplicate_task: '同群同课程同标题的任务已存在。',
  task_not_found: '未找到对应任务，请刷新任务列表。',
  invalid_task_id: '任务 ID 无效。',
  version_required: '更新任务需要版本号，请刷新后重试。',
  version_conflict: '任务已被更新，请刷新后重试。',
  source_mismatch: '当前消息来源与目标任务不一致，不能更新。',
  duplicate_evidence: '该消息已作为此任务的证据使用过。',
  stale_evidence: '这条消息早于任务最新证据，不能用于回滚。',
  invalid_config: '模型配置格式无效。',
  invalid_base_url: 'API 地址无效，请输入 http:// 或 https:// 地址。',
  https_required: '远程模型地址必须使用 https://；本地 http 仅限回环地址。',
  invalid_api_key: 'API Key 格式无效。',
  local_model_unavailable:
    '本地模型未启动或未安装。请安装本地模型，或在“模型设置”中配置自带 API 地址与密钥。',
  model_network:
    '无法连接本地模型服务。请确认本地模型已安装，或在“模型设置”中配置自带 API 地址与密钥。',
  model_http: '模型服务返回错误状态。',
  model_redirect: '模型服务尝试重定向，已拒绝。',
  model_bad_response: '模型响应格式无效。',
  model_invalid: '模型返回的提取结果格式无效。',
  invalid_content_type: '请求内容必须为 JSON。',
  invalid_json: '请求内容不是有效的 JSON 对象。',
  payload_too_large: '当前消息过长，无法提交提取。',
  method_not_allowed: '接口请求方式无效。',
  storage_error: '本机事务数据库读写失败。',
  internal_error: '服务内部错误，请稍后重试。',
};

function academicErrorMessage(code: string): string {
  return ACADEMIC_ERROR_MESSAGES[code] ?? code;
}

const SOURCE_NEST_KEYS = [
  'message',
  'source',
  'evidence',
  'sourceMessage',
  'sourceEvidence',
  'messageSnapshot',
] as const;
const SOURCE_TEXT_KEYS = [
  'text',
  'messageText',
  'sourceText',
  'content',
  'excerpt',
  'evidence',
  'evidenceText',
  'body',
] as const;
const SOURCE_TIME_KEYS = ['sentAt', 'sourceSentAt', 'messageSentAt', 'originalSentAt'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function isDraftKind(value: unknown): value is DraftKind {
  return value === 'homework' || value === 'exam' || value === 'change' || value === 'other';
}

function normalizeDraft(value: unknown): AcademicDraft | null {
  if (!isRecord(value)) return null;
  return {
    kind: isDraftKind(value.kind) ? value.kind : 'other',
    course: asText(value.course),
    title: asText(value.title),
    deadline: asText(value.deadline),
    location: asText(value.location),
    requirements: asText(value.requirements),
  };
}

function normalizeTask(value: unknown): AcademicTask | null {
  if (!isRecord(value)) return null;
  const id = asText(value.id);
  const version =
    typeof value.version === 'number' && Number.isFinite(value.version) ? value.version : null;
  if (!id || version === null) return null;
  const draft = normalizeDraft(value);
  if (!draft) return null;
  return {
    id,
    version,
    ...draft,
    groupAlias: asText(value.groupAlias),
    accountAlias: asText(value.accountAlias),
  };
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException || error instanceof Error) && error.name === 'AbortError'
  );
}

async function postAcademic<T>(
  token: string,
  action: string,
  body: unknown,
  signal: AbortSignal,
): Promise<ApiResult<T>> {
  try {
    const response = await fetch(`/api/${encodeURIComponent(token)}/academic/${action}`, {
      method: 'POST',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      referrerPolicy: 'no-referrer',
      signal,
    });
    let payload: unknown;
    try {
      payload = await response.json();
    } catch (error) {
      if (isAbortError(error)) return { ok: false, error: '请求已取消' };
      return { ok: false, error: `响应解析失败（HTTP ${response.status}）` };
    }
    if (isRecord(payload) && typeof payload.error === 'string') {
      return { ok: false, error: academicErrorMessage(payload.error) };
    }
    if (isRecord(payload) && typeof payload.code === 'string') {
      const message =
        typeof payload.message === 'string' && payload.message.trim()
          ? payload.message
          : academicErrorMessage(payload.code);
      return { ok: false, error: message };
    }
    if (!response.ok) {
      return { ok: false, error: `请求失败（HTTP ${response.status}）` };
    }
    if (!isRecord(payload)) {
      return { ok: false, error: '响应格式无效' };
    }
    return { ok: true, data: payload as T };
  } catch (error) {
    if (isAbortError(error)) return { ok: false, error: '请求已取消' };
    return { ok: false, error: '请求失败，请检查服务连接' };
  }
}

function parseBaseUrl(value: string): URL | null {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (!url.hostname) return null;
    if (url.username || url.password || url.search || url.hash) return null;
    if (value.includes('\\') || /[\u0000-\u001f\u007f]/.test(value)) return null;
    return url;
  } catch {
    return null;
  }
}

function isLocalHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host === '::1') return true;
  const match = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return false;
  return match.slice(1).every((part) => Number(part) <= 255);
}

function toMessagePayload(message: MessageRecord): AcademicMessagePayload {
  return {
    id: message.id,
    text: message.text,
    sentAt: message.sentAt,
    groupAlias: message.groupAlias,
    accountAlias: message.accountAlias,
  };
}

function draftFieldValue(draft: AcademicDraft, field: DraftField): string {
  return field === 'kind' ? draft.kind : draft[field];
}

function taskFieldValue(task: AcademicTask, field: DraftField): string {
  return field === 'kind' ? task.kind : task[field];
}

function displayFieldValue(
  source: AcademicDraft,
  field: DraftField,
): string {
  if (field === 'kind') return KIND_LABELS[source.kind];
  return source[field];
}

function conflictFieldsBetween(draft: AcademicDraft, task: AcademicTask): DraftField[] {
  return DRAFT_FIELDS.filter(
    (field) => draftFieldValue(draft, field) !== taskFieldValue(task, field),
  );
}

function summarizeMatch(match: unknown, index: number): string {
  if (typeof match === 'string' && match.trim()) return match;
  if (isRecord(match)) {
    const source = isRecord(match.task) ? match.task : match;
    const title = findText([source], ['title', 'name']);
    const course = findText([source], ['course']);
    const deadline = findText([source], ['deadline']);
    const id = findText([source], ['id']);
    const label = [course, title].filter(Boolean).join(' · ') || id;
    if (label) return deadline ? `${label}（${deadline}）` : label;
  }
  return `匹配 ${index + 1}`;
}

function collectSourceRecords(root: Record<string, unknown>): Record<string, unknown>[] {
  const result: Record<string, unknown>[] = [];
  const queue: Record<string, unknown>[] = [root];
  const seen = new Set<Record<string, unknown>>();
  while (queue.length > 0 && result.length < 40) {
    const current = queue.shift();
    if (!current || seen.has(current)) continue;
    seen.add(current);
    result.push(current);
    for (const key of SOURCE_NEST_KEYS) {
      const value = current[key];
      const items = Array.isArray(value) ? value : [value];
      for (const item of items) {
        if (isRecord(item) && !seen.has(item)) queue.push(item);
      }
    }
  }
  return result;
}

function findText(
  records: Record<string, unknown>[],
  keys: readonly string[],
): string {
  for (const record of records) {
    for (const key of keys) {
      const value = record[key];
      if (typeof value === 'string' && value.trim() !== '') return value;
      if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    }
  }
  return '';
}

function formatTimeValue(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const seconds = value > 1e12 ? value / 1000 : value;
    const date = new Date(seconds * 1000);
    if (Number.isNaN(date.getTime())) return String(value);
    return formatLocalDateTime(seconds, true);
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const trimmed = value.trim();
    if (/^\d{10,13}$/.test(trimmed)) {
      const numeric = Number(trimmed);
      return formatTimeValue(numeric);
    }
    if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(trimmed)) {
      const parsed = Date.parse(
        trimmed.includes('T') ? trimmed : trimmed.replace(' ', 'T'),
      );
      if (!Number.isNaN(parsed)) return formatLocalDateTime(parsed / 1000, true);
    }
    return trimmed;
  }
  return '';
}

function findTime(
  records: Record<string, unknown>[],
  keys: readonly string[],
): string {
  for (const record of records) {
    for (const key of keys) {
      const formatted = formatTimeValue(record[key]);
      if (formatted) return formatted;
    }
  }
  return '';
}

function historyFieldLabel(field: string): string {
  return DRAFT_FIELDS.includes(field as DraftField)
    ? FIELD_LABELS[field as DraftField]
    : field;
}

function historyHeading(entry: Record<string, unknown>): string {
  const action = findText([entry], ['action', 'event', 'operation']);
  const lower = action.toLowerCase();
  let label = '已确认事务';
  if (lower) {
    if (lower.includes('create') || lower.includes('new') || lower.includes('insert')) {
      label = '新建事务';
    } else if (
      lower.includes('update') ||
      lower.includes('edit') ||
      lower.includes('patch') ||
      lower.includes('modify')
    ) {
      label = '更新事务';
    } else if (lower.includes('delete') || lower.includes('remove')) {
      label = '删除事务';
    } else if (lower.includes('confirm') || lower.includes('save')) {
      label = '确认保存';
    } else {
      label = action;
    }
  }
  const versionValue = entry.version ?? (isRecord(entry.task) ? entry.task.version : undefined);
  const versionText =
    typeof versionValue === 'number' && Number.isFinite(versionValue)
      ? `v${versionValue}`
      : '';
  return versionText ? `${label} · ${versionText}` : label;
}

function safeJson(value: unknown): string {
  try {
    const output = JSON.stringify(value, null, 2);
    return output ?? String(value);
  } catch {
    return String(value);
  }
}

function parseHistoryItem(entry: unknown, index: number): HistoryItemView {
  if (typeof entry === 'string') {
    return {
      heading: `记录 ${index + 1}`,
      time: '',
      summary: entry,
      extra: '',
      fields: [],
      source: null,
      raw: null,
    };
  }
  if (!isRecord(entry)) {
    return {
      heading: `记录 ${index + 1}`,
      time: '',
      summary: '',
      extra: '',
      fields: [],
      source: null,
      raw: safeJson(entry),
    };
  }

  const records = collectSourceRecords(entry);
  const heading = historyHeading(entry);
  const time = findTime(
    [entry],
    ['confirmedAt', 'createdAt', 'savedAt', 'updatedAt', 'timestamp', 'time'],
  );
  const fieldsRaw = entry.fields ?? entry.changedFields ?? entry.updatedFields;
  const fields = Array.isArray(fieldsRaw)
    ? fieldsRaw
        .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
        .map(historyFieldLabel)
    : [];
  const singleField = findText([entry], ['field']);
  if (singleField) {
    const label = historyFieldLabel(singleField);
    if (!fields.includes(label)) fields.push(label);
  }

  const taskRecord = isRecord(entry.task) ? entry.task : entry;
  const kindText = findText([taskRecord], ['kind']);
  const kindLabel = isDraftKind(kindText) ? KIND_LABELS[kindText] : '';
  let summary = [
    kindLabel,
    findText([taskRecord], ['course']),
    findText([taskRecord], ['title']),
  ]
    .filter(Boolean)
    .join(' · ');
  if (!summary && singleField) {
    const hasOld = Object.prototype.hasOwnProperty.call(entry, 'oldValue');
    const hasNew = Object.prototype.hasOwnProperty.call(entry, 'newValue');
    if (hasOld || hasNew) {
      const oldValue = asText(entry.oldValue);
      const newValue = asText(entry.newValue);
      summary = `${historyFieldLabel(singleField)}：${oldValue || '（空）'} → ${
        newValue || '（空）'
      }`;
    }
  }
  const extraParts: string[] = [];
  const deadline = findText([taskRecord], ['deadline']);
  const location = findText([taskRecord], ['location']);
  if (deadline) extraParts.push(`截止 ${deadline}`);
  if (location) extraParts.push(`地点 ${location}`);

  const text = findText(records, SOURCE_TEXT_KEYS);
  const sentAt = findTime(records, SOURCE_TIME_KEYS);
  const groupAlias = findText(records, ['groupAlias', 'sourceGroupAlias']);
  const accountAlias = findText(records, ['accountAlias', 'sourceAccountAlias']);
  let messageId = findText(records, ['messageId', 'sourceMessageId', 'msgId']);
  if (!messageId) {
    for (const record of records.slice(1)) {
      const id = asText(record.id);
      if (id) {
        messageId = id;
        break;
      }
    }
  }
  if (!messageId && text) {
    messageId = asText(entry.id);
  }

  const hasSource = Boolean(text || sentAt || groupAlias || accountAlias || messageId);
  const source: HistorySourceView | null = hasSource
    ? { text, sentAt, groupAlias, accountAlias, messageId }
    : null;
  const hasAction = Boolean(findText([entry], ['action', 'event', 'operation']));
  const recognized = Boolean(
    time || summary || extraParts.length > 0 || fields.length > 0 || source || hasAction,
  );

  return {
    heading,
    time,
    summary,
    extra: extraParts.join(' · '),
    fields,
    source,
    raw: recognized ? null : safeJson(entry),
  };
}

export function AcademicPanel({
  message,
  token,
}: {
  message: MessageRecord | null;
  token: string | null;
}) {
  if (!token || !token.trim() || !message) return null;
  return <AcademicPanelContent message={message} token={token} />;
}

function AcademicPanelContent({
  message,
  token,
}: {
  message: MessageRecord;
  token: string;
}) {
  const settingsId = useId();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [provider, setProvider] = useState<Provider>('local');
  const [baseUrl, setBaseUrl] = useState(LOCAL_BASE_URL);
  const [model, setModel] = useState(LOCAL_MODEL);
  const [apiKey, setApiKey] = useState('');

  function handleProviderChange(next: Provider): void {
    setProvider(next);
    if (next === 'local') {
      setBaseUrl(LOCAL_BASE_URL);
      setModel(LOCAL_MODEL);
    } else if (next === 'deepseek') {
      setBaseUrl(DEEPSEEK_BASE_URL);
      setModel(DEEPSEEK_MODEL);
    } else {
      setBaseUrl('');
      setModel('');
    }
    setApiKey('');
  }

  function handleBaseUrlChange(value: string): void {
    setBaseUrl(value);
    setProvider('custom');
    setApiKey('');
  }

  return (
    <section
      aria-label="事务提取"
      className="rounded-xl border border-line bg-white/80 shadow-[0_1px_2px_rgba(20,20,50,.03)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-2 px-4 py-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-1.5 text-[12px] font-semibold text-ink">
            <Sparkles className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            事务提取
          </h2>
          <p className="mt-0.5 text-[10.5px] leading-4 text-muted">
            从当前消息提取事务草稿，人工核对后确认保存。
          </p>
        </div>
        <button
          type="button"
          onClick={() => setSettingsOpen((open) => !open)}
          aria-expanded={settingsOpen}
          aria-controls={settingsId}
          className="focus-ring inline-flex shrink-0 items-center gap-1 rounded-lg border border-line bg-white px-2 py-1.5 text-[11px] font-medium text-ink-soft transition-colors hover:bg-[#f5f5fa] hover:text-ink"
        >
          <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
          模型设置
          <ChevronDown
            className={cx(
              'h-3.5 w-3.5 transition-transform',
              settingsOpen && 'rotate-180',
            )}
            aria-hidden="true"
          />
        </button>
      </div>

      {settingsOpen ? (
        <div
          id={settingsId}
          className="space-y-2.5 border-t border-line-soft bg-[#fafaff] px-4 py-3"
        >
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="block text-[10.5px] text-muted">
              <span className="mb-1 block">模型来源</span>
              <select
                value={provider}
                onChange={(event) =>
                  handleProviderChange(event.target.value as Provider)
                }
                className={INPUT_CLASS}
              >
                <option value="local">本地（127.0.0.1:18081）</option>
                <option value="deepseek">DeepSeek 预设</option>
                <option value="custom">自定义兼容 API</option>
              </select>
            </label>
            <label className="block text-[10.5px] text-muted">
              <span className="mb-1 block">模型</span>
              <input
                value={model}
                onChange={(event) => setModel(event.target.value)}
                placeholder="qwen"
                className={INPUT_CLASS}
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <label className="block text-[10.5px] text-muted sm:col-span-2">
              <span className="mb-1 block">API 地址</span>
              <input
                type="url"
                value={baseUrl}
                onChange={(event) => handleBaseUrlChange(event.target.value)}
                placeholder="https://example.com/v1"
                className={INPUT_CLASS}
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <label className="block text-[10.5px] text-muted sm:col-span-2">
              <span className="mb-1 block">API Key（仅内存）</span>
              <input
                type="password"
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
                placeholder="可选；不会写入存储"
                className={INPUT_CLASS}
                autoComplete="off"
                spellCheck={false}
              />
            </label>
          </div>
          <p className="text-[10px] leading-4 text-muted">
            本地默认 {LOCAL_BASE_URL} · {LOCAL_MODEL}；Key 仅保留在当前页面内存，切换服务地址会立即清空；远程提取前会确认目标域名。
          </p>
        </div>
      ) : null}

      <AcademicWorkflow
        key={`${message.platform}\u0000${message.accountAlias}\u0000${message.groupAlias}\u0000${message.key}\u0000${token}`}
        message={message}
        token={token}
        baseUrl={baseUrl}
        model={model}
        apiKey={apiKey}
        configKey={`${provider}\u0000${baseUrl}\u0000${model}\u0000${apiKey}`}
      />
    </section>
  );
}

function AcademicWorkflow({
  message,
  token,
  baseUrl,
  model,
  apiKey,
  configKey,
}: WorkflowProps) {
  const [draft, setDraft] = useState<AcademicDraft | null>(null);
  const [matches, setMatches] = useState<unknown[]>([]);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirmation | null>(null);
  const [extracting, setExtracting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadingTasks, setLoadingTasks] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [tasks, setTasks] = useState<AcademicTask[] | null>(null);
  const [targetMode, setTargetMode] = useState<TargetMode>('new');
  const [selectedTaskId, setSelectedTaskId] = useState('');
  const [checkedFields, setCheckedFields] = useState<DraftField[]>([]);
  const [confirmedTask, setConfirmedTask] = useState<AcademicTask | null>(null);
  const [history, setHistory] = useState<{ taskId: string; items: unknown[] } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);

  const aliveRef = useRef(true);
  const controllersRef = useRef<Set<AbortController>>(new Set());
  const extractSeqRef = useRef(0);
  const tasksSeqRef = useRef(0);
  const saveSeqRef = useRef(0);
  const historySeqRef = useRef(0);

  useEffect(() => {
    aliveRef.current = true;
    const controllers = controllersRef.current;
    return () => {
      aliveRef.current = false;
      extractSeqRef.current += 1;
      tasksSeqRef.current += 1;
      saveSeqRef.current += 1;
      historySeqRef.current += 1;
      controllers.forEach((controller) => controller.abort());
      controllers.clear();
    };
  }, []);

  useEffect(() => {
    setPendingConfirm(null);
  }, [configKey]);

  const messageIdentity = `${message.platform}\u0000${message.accountAlias}\u0000${message.groupAlias}\u0000${message.id}`;
  const messageIdentityRef = useRef(messageIdentity);
  useEffect(() => {
    if (messageIdentityRef.current === messageIdentity) return;
    messageIdentityRef.current = messageIdentity;
    extractSeqRef.current += 1;
    tasksSeqRef.current += 1;
    saveSeqRef.current += 1;
    historySeqRef.current += 1;
    controllersRef.current.forEach((controller) => controller.abort());
    controllersRef.current.clear();
    setDraft(null);
    setMatches([]);
    setPendingConfirm(null);
    setExtracting(false);
    setSaving(false);
    setLoadingTasks(false);
    setLoadingHistory(false);
    setTasks(null);
    setTargetMode('new');
    setSelectedTaskId('');
    setCheckedFields([]);
    setConfirmedTask(null);
    setHistory(null);
    setError(null);
  }, [messageIdentity]);

  function beginRequest(): { controller: AbortController; signal: AbortSignal } {
    const controller = new AbortController();
    controllersRef.current.add(controller);
    return { controller, signal: controller.signal };
  }

  function finishRequest(controller: AbortController): void {
    controllersRef.current.delete(controller);
  }

  function clearHistoryState(): void {
    historySeqRef.current += 1;
    setHistory(null);
    setLoadingHistory(false);
  }

  async function runExtract(body: ExtractBody): Promise<void> {
    const seq = ++extractSeqRef.current;
    const { controller, signal } = beginRequest();
    setExtracting(true);
    setError(null);
    setDraft(null);
    setMatches([]);
    setConfirmedTask(null);
    setTargetMode('new');
    setSelectedTaskId('');
    setCheckedFields([]);
    clearHistoryState();
    try {
      const result = await postAcademic<{ draft: unknown; matches?: unknown }>(
        token,
        'extract',
        body,
        signal,
      );
      if (!aliveRef.current || extractSeqRef.current !== seq) return;
      if (!result.ok) {
        setError(result.error);
        return;
      }
      const nextDraft = normalizeDraft(result.data.draft);
      if (!nextDraft) {
        setError('提取响应缺少有效的事务草稿');
        return;
      }
      setDraft(nextDraft);
      setMatches(Array.isArray(result.data.matches) ? result.data.matches : []);
    } finally {
      finishRequest(controller);
      if (aliveRef.current && extractSeqRef.current === seq) setExtracting(false);
    }
  }

  function handleExtractClick(): void {
    if (extracting || saving) return;
    setError(null);
    const url = parseBaseUrl(baseUrl);
    if (!url) {
      setPendingConfirm(null);
      setError('API 地址无效，请输入 http:// 或 https:// 地址');
      return;
    }
    const modelValue = model.trim();
    if (!modelValue) {
      setPendingConfirm(null);
      setError('请填写模型名称');
      return;
    }
    const body: ExtractBody = {
      message: toMessagePayload(message),
      config: { baseUrl: baseUrl.trim(), model: modelValue, apiKey },
    };
    if (!isLocalHostname(url.hostname)) {
      setPendingConfirm({ host: url.host, body });
      return;
    }
    setPendingConfirm(null);
    void runExtract(body);
  }

  function confirmRemoteExtract(): void {
    const pending = pendingConfirm;
    if (!pending) return;
    setPendingConfirm(null);
    void runExtract(pending.body);
  }

  async function loadTasks(): Promise<void> {
    const seq = ++tasksSeqRef.current;
    const { controller, signal } = beginRequest();
    setLoadingTasks(true);
    setError(null);
    try {
      const result = await postAcademic<{ tasks: unknown }>(
        token,
        'list',
        { accountAlias: message.accountAlias },
        signal,
      );
      if (!aliveRef.current || tasksSeqRef.current !== seq) return;
      if (!result.ok) {
        setError(result.error);
        return;
      }
      if (!Array.isArray(result.data.tasks)) {
        setError('任务列表响应格式无效');
        return;
      }
      const nextTasks = result.data.tasks
        .map(normalizeTask)
        .filter((task): task is AcademicTask => task !== null)
        .filter(
          (task) =>
            task.accountAlias === message.accountAlias &&
            task.groupAlias === message.groupAlias,
        );
      setTasks(nextTasks);
      setSelectedTaskId((current) =>
        nextTasks.some((task) => task.id === current) ? current : '',
      );
    } finally {
      finishRequest(controller);
      if (aliveRef.current && tasksSeqRef.current === seq) setLoadingTasks(false);
    }
  }

  function chooseTargetMode(next: TargetMode): void {
    if (saving || extracting) return;
    setTargetMode(next);
    setSelectedTaskId('');
    setCheckedFields([]);
    setError(null);
    clearHistoryState();
    if (next === 'existing' && tasks === null && !loadingTasks) {
      void loadTasks();
    }
  }

  function selectTask(id: string): void {
    setSelectedTaskId(id);
    setCheckedFields([]);
    setError(null);
    clearHistoryState();
  }

  function toggleField(field: DraftField): void {
    setCheckedFields((current) =>
      current.includes(field)
        ? current.filter((item) => item !== field)
        : [...current, field],
    );
  }

  function updateDraftKind(value: DraftKind): void {
    setDraft((current) => (current ? { ...current, kind: value } : current));
  }

  function updateDraftText(
    field: 'course' | 'title' | 'deadline' | 'location' | 'requirements',
    value: string,
  ): void {
    setDraft((current) => (current ? { ...current, [field]: value } : current));
  }

  async function handleSave(): Promise<void> {
    if (saving || extracting || !draft) return;
    setError(null);
    const task =
      targetMode === 'existing'
        ? (tasks?.find((item) => item.id === selectedTaskId) ?? null)
        : null;
    if (targetMode === 'existing' && !task) {
      setError('请选择要更新的已有任务');
      return;
    }
    const conflicts = task ? conflictFieldsBetween(draft, task) : [];
    const fields: DraftField[] = task
      ? checkedFields.filter((field) => conflicts.includes(field))
      : [...DRAFT_FIELDS];
    if (task && fields.length === 0) {
      setError('请至少勾选一个要更新的字段。');
      return;
    }
    const body: SaveBody = {
      message: toMessagePayload(message),
      draft,
      fields,
    };
    if (task) {
      body.taskId = task.id;
      body.version = task.version;
    }

    const seq = ++saveSeqRef.current;
    const { controller, signal } = beginRequest();
    setSaving(true);
    try {
      const result = await postAcademic<{ task: unknown }>(token, 'save', body, signal);
      if (!aliveRef.current || saveSeqRef.current !== seq) return;
      if (!result.ok) {
        setError(result.error);
        return;
      }
      const saved = normalizeTask(result.data.task);
      if (!saved) {
        setError('保存响应缺少有效任务');
        return;
      }
      setConfirmedTask(saved);
      setTasks((current) => {
        if (current === null) return [saved];
        const index = current.findIndex((item) => item.id === saved.id);
        if (index === -1) return [...current, saved];
        return current.map((item) => (item.id === saved.id ? saved : item));
      });
      setCheckedFields([]);
      clearHistoryState();
    } finally {
      finishRequest(controller);
      if (aliveRef.current && saveSeqRef.current === seq) setSaving(false);
    }
  }

  async function loadHistory(task: AcademicTask): Promise<void> {
    if (saving) return;
    const seq = ++historySeqRef.current;
    const { controller, signal } = beginRequest();
    setLoadingHistory(true);
    setError(null);
    setHistory(null);
    try {
      const result = await postAcademic<{ history: unknown }>(
        token,
        'history',
        { taskId: task.id, accountAlias: message.accountAlias },
        signal,
      );
      if (!aliveRef.current || historySeqRef.current !== seq) return;
      if (!result.ok) {
        setError(result.error);
        return;
      }
      if (!Array.isArray(result.data.history)) {
        setError('历史记录响应格式无效');
        return;
      }
      const historyItems = result.data.history.filter((item) => {
        if (!isRecord(item)) return true;
        const accountAlias = asText(item.accountAlias);
        const groupAlias = asText(item.groupAlias);
        return (
          (!accountAlias || accountAlias === message.accountAlias) &&
          (!groupAlias || groupAlias === message.groupAlias)
        );
      });
      setHistory({ taskId: task.id, items: historyItems });
    } finally {
      finishRequest(controller);
      if (aliveRef.current && historySeqRef.current === seq) setLoadingHistory(false);
    }
  }

  const selectedTask =
    targetMode === 'existing' && tasks
      ? (tasks.find((task) => task.id === selectedTaskId) ?? null)
      : null;
  const conflictFields =
    draft && selectedTask ? conflictFieldsBetween(draft, selectedTask) : [];
  const effectiveCheckedFields = checkedFields.filter((field) =>
    conflictFields.includes(field),
  );
  const historyTask = history
    ? (tasks?.find((task) => task.id === history.taskId) ??
      (confirmedTask?.id === history.taskId ? confirmedTask : null))
    : null;
  const historyTaskLabel = history
    ? historyTask
      ? `${historyTask.title || '未命名'}${historyTask.course ? ` · ${historyTask.course}` : ''}`
      : history.taskId
    : '';
  const canSave =
    draft !== null &&
    !saving &&
    !extracting &&
    (targetMode === 'new' ||
      (selectedTask !== null && effectiveCheckedFields.length > 0));

  return (
    <div className="border-t border-line-soft px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={handleExtractClick}
          disabled={extracting || saving}
          className="primary-button focus-ring inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[11.5px] font-medium text-white disabled:opacity-50"
        >
          {extracting ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          {extracting ? '正在提取…' : '提取事务'}
        </button>
        <span className="text-[10.5px] text-muted">仅发送当前消息</span>
      </div>

      {pendingConfirm ? (
        <div
          role="alertdialog"
          aria-label="确认远程提取"
          className="mt-3 rounded-lg border border-[#f1dfc7] bg-[#fffaf1] px-3 py-2.5"
        >
          <div className="flex items-start gap-2">
            <ShieldAlert
              className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#996126]"
              aria-hidden="true"
            />
            <div className="min-w-0 text-[11px] leading-5 text-ink-soft">
              <p className="font-medium text-ink">确认发送到远程模型</p>
              <p className="mt-0.5 break-all">
                目的域名：
                <code className="rounded bg-white/70 px-1 font-mono text-[10.5px] text-ink">
                  {pendingConfirm.host}
                </code>
              </p>
              <p>
                仅发送当前消息的正文与参考北京时间，不发送消息 ID、群/账号别名或其他消息。
              </p>
            </div>
          </div>
          <div className="mt-2 flex flex-wrap gap-2 pl-5">
            <button
              type="button"
              onClick={confirmRemoteExtract}
              className="primary-button focus-ring inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-medium text-white"
            >
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
              确认发送
            </button>
            <button
              type="button"
              onClick={() => setPendingConfirm(null)}
              className="focus-ring rounded-lg border border-line bg-white px-2.5 py-1.5 text-[11px] font-medium text-ink-soft hover:bg-[#f5f5fa]"
            >
              取消
            </button>
          </div>
        </div>
      ) : null}

      {error ? (
        <div
          role="alert"
          className="mt-3 flex items-start gap-1.5 rounded-lg border border-[#f3d6dc] bg-danger-soft px-3 py-2 text-[11px] leading-5 text-danger"
        >
          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="break-words">{error}</span>
        </div>
      ) : null}

      {draft ? (
        <div className="mt-3 space-y-3">
          {matches.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] text-muted">
              <span>提取时匹配 {matches.length} 条：</span>
              {matches.slice(0, 3).map((match, index) => (
                <span
                  key={`${index}-${summarizeMatch(match, index)}`}
                  className="rounded-md border border-line bg-white px-1.5 py-0.5 text-ink-soft"
                >
                  {summarizeMatch(match, index)}
                </span>
              ))}
              {matches.length > 3 ? <span>等</span> : null}
            </div>
          ) : null}

          <section aria-label="事务草稿" className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[11px] font-semibold text-ink">事务草稿</h3>
              <span className="text-[10px] text-muted">可编辑检查</span>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <label className="block text-[10.5px] text-muted">
                <span className="mb-1 block">类型</span>
                <select
                  value={draft.kind}
                  onChange={(event) => {
                    if (isDraftKind(event.target.value)) {
                      updateDraftKind(event.target.value);
                    }
                  }}
                  className={INPUT_CLASS}
                >
                  {KIND_OPTIONS.map((kind) => (
                    <option key={kind} value={kind}>
                      {KIND_LABELS[kind]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-[10.5px] text-muted">
                <span className="mb-1 block">课程</span>
                <input
                  value={draft.course}
                  onChange={(event) => updateDraftText('course', event.target.value)}
                  className={INPUT_CLASS}
                />
              </label>
              <label className="block text-[10.5px] text-muted sm:col-span-2">
                <span className="mb-1 block">标题</span>
                <input
                  value={draft.title}
                  onChange={(event) => updateDraftText('title', event.target.value)}
                  className={INPUT_CLASS}
                />
              </label>
              <label className="block text-[10.5px] text-muted">
                <span className="mb-1 block">截止时间</span>
                <input
                  value={draft.deadline}
                  onChange={(event) => updateDraftText('deadline', event.target.value)}
                  placeholder="YYYY-MM-DD HH:MM"
                  className={INPUT_CLASS}
                />
              </label>
              <label className="block text-[10.5px] text-muted">
                <span className="mb-1 block">地点</span>
                <input
                  value={draft.location}
                  onChange={(event) => updateDraftText('location', event.target.value)}
                  className={INPUT_CLASS}
                />
              </label>
              <label className="block text-[10.5px] text-muted sm:col-span-2">
                <span className="mb-1 block">要求</span>
                <textarea
                  value={draft.requirements}
                  onChange={(event) =>
                    updateDraftText('requirements', event.target.value)
                  }
                  rows={2}
                  className={cx(INPUT_CLASS, 'resize-y')}
                />
              </label>
            </div>
          </section>

          <section aria-label="保存目标" className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[10.5px] text-muted">保存目标</span>
              <div
                role="group"
                aria-label="保存目标"
                className="inline-flex rounded-lg border border-line bg-white p-0.5"
              >
                <button
                  type="button"
                  aria-pressed={targetMode === 'new'}
                  onClick={() => chooseTargetMode('new')}
                  disabled={saving || extracting}
                  className={cx(
                    'focus-ring rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors disabled:opacity-50',
                    targetMode === 'new'
                      ? 'bg-accent-soft text-accent-strong'
                      : 'text-muted hover:text-ink',
                  )}
                >
                  新建任务
                </button>
                <button
                  type="button"
                  aria-pressed={targetMode === 'existing'}
                  onClick={() => chooseTargetMode('existing')}
                  disabled={saving || extracting}
                  className={cx(
                    'focus-ring rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors disabled:opacity-50',
                    targetMode === 'existing'
                      ? 'bg-accent-soft text-accent-strong'
                      : 'text-muted hover:text-ink',
                  )}
                >
                  更新已有任务
                </button>
              </div>
              {targetMode === 'existing' ? (
                <button
                  type="button"
                  onClick={() => void loadTasks()}
                  disabled={loadingTasks || saving || extracting}
                  className="focus-ring inline-flex items-center gap-1 rounded-lg border border-line bg-white px-2 py-1 text-[10.5px] font-medium text-ink-soft hover:bg-[#f5f5fa] disabled:opacity-50"
                >
                  <RefreshCw
                    className={cx('h-3 w-3', loadingTasks && 'animate-spin')}
                    aria-hidden="true"
                  />
                  {loadingTasks ? '加载中…' : '刷新任务'}
                </button>
              ) : null}
            </div>

            {targetMode === 'existing' ? (
              <div className="space-y-2">
                {tasks === null && loadingTasks ? (
                  <p className="text-[10.5px] text-muted">正在加载已有任务…</p>
                ) : null}
                {tasks === null && !loadingTasks ? (
                  <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-[#d7d9e6] bg-white/60 px-3 py-2 text-[10.5px] text-muted">
                    <span>尚未加载已有任务。</span>
                    <button
                      type="button"
                      onClick={() => void loadTasks()}
                      disabled={loadingTasks}
                      className="focus-ring rounded-md border border-line bg-white px-2 py-1 text-[10.5px] font-medium text-ink-soft hover:bg-[#f5f5fa]"
                    >
                      加载任务
                    </button>
                  </div>
                ) : null}
                {tasks !== null && tasks.length === 0 ? (
                  <p className="text-[10.5px] text-muted">
                    暂无已确认任务，可保存为新建任务。
                  </p>
                ) : null}
                {tasks !== null && tasks.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label="选择已有任务"
                      value={selectedTaskId}
                      onChange={(event) => selectTask(event.target.value)}
                      disabled={saving || extracting}
                      className={cx(INPUT_CLASS, 'sm:max-w-[360px]')}
                    >
                      <option value="">选择已有任务</option>
                      {tasks.map((task) => (
                        <option key={task.id} value={task.id}>
                          {KIND_LABELS[task.kind]} · {task.title || '未命名'} ·{' '}
                          {task.course || '未填课程'}（v{task.version}）
                        </option>
                      ))}
                    </select>
                    {selectedTask ? (
                      <button
                        type="button"
                        onClick={() => void loadHistory(selectedTask)}
                        disabled={loadingHistory || saving}
                        className="focus-ring inline-flex items-center gap-1 rounded-lg border border-line bg-white px-2 py-1 text-[10.5px] font-medium text-ink-soft hover:bg-[#f5f5fa] disabled:opacity-50"
                      >
                        <History className="h-3 w-3" aria-hidden="true" />
                        {loadingHistory ? '加载中…' : '查看历史'}
                      </button>
                    ) : null}
                  </div>
                ) : null}

                {selectedTask ? (
                  <div className="space-y-1.5">
                    {conflictFields.length === 0 ? (
                      <p className="text-[10.5px] text-good">
                        草稿与所选任务一致，无冲突字段。
                      </p>
                    ) : (
                      <p className="text-[10.5px] text-muted">
                        共 {conflictFields.length} 处冲突；默认不勾选，仅勾选的字段会更新。
                      </p>
                    )}
                    <div className="space-y-1.5">
                      {DRAFT_FIELDS.map((field) => {
                        const isConflict = conflictFields.includes(field);
                        return (
                          <div
                            key={field}
                            className={cx(
                              'rounded-lg border px-2.5 py-2',
                              isConflict
                                ? 'border-[#f1dfc7] bg-[#fffaf1]'
                                : 'border-line-soft bg-white',
                            )}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0 flex-1 text-[10.5px] leading-4">
                                <span className="font-medium text-ink">
                                  {FIELD_LABELS[field]}
                                </span>
                                <p className="mt-0.5 whitespace-pre-wrap break-words text-muted">
                                  已有：
                                  {displayFieldValue(selectedTask, field) || '（空）'}
                                </p>
                                <p className="whitespace-pre-wrap break-words text-ink-soft">
                                  草稿：{displayFieldValue(draft, field) || '（空）'}
                                </p>
                              </div>
                              {isConflict ? (
                                <label className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-[10.5px] text-ink-soft">
                                  <input
                                    type="checkbox"
                                    checked={checkedFields.includes(field)}
                                    onChange={() => toggleField(field)}
                                    disabled={saving || extracting}
                                    className="h-3.5 w-3.5 accent-[#6258e8]"
                                  />
                                  允许更新
                                </label>
                              ) : (
                                <span className="shrink-0 rounded-md border border-[#cfe8dc] bg-good-soft px-1.5 py-0.5 text-[10px] font-medium text-good">
                                  一致
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}
          </section>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={!canSave}
              className="primary-button focus-ring inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[11.5px] font-medium text-white disabled:opacity-50"
            >
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {saving ? '保存中…' : '确认保存'}
            </button>
            <span className="text-[10.5px] text-muted">
              {targetMode === 'existing'
                ? !selectedTask
                  ? '请选择要更新的已有任务'
                  : effectiveCheckedFields.length > 0
                    ? `将更新 ${effectiveCheckedFields.length} 个字段`
                    : '请勾选至少一个冲突字段'
                : '新建任务'}
            </span>
          </div>
        </div>
      ) : null}

      {confirmedTask ? (
        <section
          aria-label="已确认事务"
          className="mt-3 rounded-lg border border-[#cfe8dc] bg-good-soft px-3 py-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="flex items-center gap-1.5 text-[11px] font-semibold text-good">
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
              已确认事务
              <span className="rounded-md border border-[#cfe8dc] bg-white/70 px-1.5 py-px font-mono text-[10px] font-medium text-ink-soft">
                v{confirmedTask.version}
              </span>
            </h3>
            <button
              type="button"
              onClick={() => void loadHistory(confirmedTask)}
              disabled={loadingHistory || saving}
              className="focus-ring inline-flex items-center gap-1 rounded-lg border border-line bg-white px-2 py-1 text-[10.5px] font-medium text-ink-soft hover:bg-[#f5f5fa] disabled:opacity-50"
            >
              <History className="h-3 w-3" aria-hidden="true" />
              {loadingHistory ? '加载中…' : '历史来源证据'}
            </button>
          </div>
          <p className="mt-1 text-[11.5px] font-medium text-ink">
            {KIND_LABELS[confirmedTask.kind]} · {confirmedTask.title || '未命名'}
            {confirmedTask.course ? ` · ${confirmedTask.course}` : ''}
          </p>
          <p className="mt-0.5 text-[10.5px] leading-4 text-ink-soft">
            截止：{confirmedTask.deadline || '未设置'} · 地点：
            {confirmedTask.location || '未设置'}
          </p>
          {confirmedTask.requirements ? (
            <p className="mt-0.5 whitespace-pre-wrap break-words text-[10.5px] leading-4 text-ink-soft">
              要求：{confirmedTask.requirements}
            </p>
          ) : null}
          <p className="mt-1 font-mono text-[10px] text-muted">ID {confirmedTask.id}</p>
        </section>
      ) : null}

      {history ? (
        <section aria-label="历史与来源证据" className="mt-3 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="flex items-center gap-1 text-[11px] font-semibold text-ink">
              <History className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
              历史与来源证据
            </h3>
            {historyTaskLabel ? (
              <span className="truncate text-[10px] text-muted">{historyTaskLabel}</span>
            ) : null}
          </div>
          {history.items.length === 0 ? (
            <p className="rounded-lg border border-dashed border-[#d7d9e6] px-3 py-2 text-[10.5px] text-muted">
              暂无历史确认记录。
            </p>
          ) : (
            <ol className="space-y-1.5">
              {history.items.map((item, index) => {
                const view = parseHistoryItem(item, index);
                return (
                  <li
                    key={`${history.taskId}-${index}`}
                    className="rounded-lg border border-line bg-white px-3 py-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <span className="text-[11px] font-medium text-ink">
                        {view.heading}
                      </span>
                      {view.time ? (
                        <span className="text-[10px] tabular-nums text-muted">
                          {view.time}
                        </span>
                      ) : null}
                    </div>
                    {view.summary ? (
                      <p className="mt-1 text-[11px] text-ink-soft">{view.summary}</p>
                    ) : null}
                    {view.extra ? (
                      <p className="mt-0.5 text-[10.5px] text-muted">{view.extra}</p>
                    ) : null}
                    {view.fields.length > 0 ? (
                      <p className="mt-0.5 text-[10.5px] text-muted">
                        更新字段：{view.fields.join('、')}
                      </p>
                    ) : null}
                    {view.source ? (
                      <div className="mt-1.5 rounded-md border border-line-soft bg-[#f8f8fc] px-2.5 py-2">
                        <p className="text-[10px] font-medium text-muted">来源证据</p>
                        {view.source.text ? (
                          <p className="mt-1 whitespace-pre-wrap break-words text-[11px] leading-5 text-ink-soft">
                            {view.source.text}
                          </p>
                        ) : null}
                        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-muted">
                          {view.source.sentAt ? (
                            <span>发送时间 {view.source.sentAt}</span>
                          ) : null}
                          {view.source.groupAlias ? (
                            <span>群 {view.source.groupAlias}</span>
                          ) : null}
                          {view.source.accountAlias ? (
                            <span>账号 {view.source.accountAlias}</span>
                          ) : null}
                          {view.source.messageId ? (
                            <span className="font-mono">#{view.source.messageId}</span>
                          ) : null}
                        </div>
                      </div>
                    ) : null}
                    {view.raw ? (
                      <pre className="mt-1.5 overflow-x-auto whitespace-pre-wrap break-all rounded-md bg-[#f8f8fc] p-2 font-mono text-[10px] leading-4 text-muted">
                        {view.raw}
                      </pre>
                    ) : null}
                  </li>
                );
              })}
            </ol>
          )}
        </section>
      ) : null}
    </div>
  );
}
