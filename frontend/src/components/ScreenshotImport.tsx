import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
} from 'react';
import { ImagePlus, Loader2, ShieldAlert, Sparkles } from 'lucide-react';
import { academicErrorMessage, postAcademic, type Review } from './AcademicPanel';
import { cx } from '../lib/cx';

interface ScreenshotImportProps {
  token: string;
  onReview: (item: Review) => void;
  destination: string;
}

const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const INPUT_CLASS =
  'focus-ring w-full rounded-lg border border-line bg-white px-2.5 py-1.5 text-[11.5px] text-ink outline-none transition-colors placeholder:text-muted/70 focus:border-accent-line';

function validateImageFile(file: File): string | null {
  const type = file.type.toLowerCase();
  const isPng = type === 'image/png' || (!type && /\.png$/i.test(file.name));
  const isJpeg =
    type === 'image/jpeg' ||
    type === 'image/jpg' ||
    (!type && /\.jpe?g$/i.test(file.name));
  if (!isPng && !isJpeg) return '仅支持 JPG 或 PNG 截图。';
  if (file.size > MAX_IMAGE_BYTES) return '截图大小不能超过 6MiB。';
  if (file.size === 0) return '截图文件为空，请重新选择。';
  return null;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('read_failed'));
    reader.readAsDataURL(file);
  });
}

function isValidDateValue(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

export function ScreenshotImport({
  token,
  onReview,
  destination,
}: ScreenshotImportProps) {
  const [imageDataUrl, setImageDataUrl] = useState('');
  const [fileName, setFileName] = useState('');
  const [text, setText] = useState('');
  const [sentDate, setSentDate] = useState('');
  const [ocrLoading, setOcrLoading] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const aliveRef = useRef(true);
  const controllersRef = useRef<Set<AbortController>>(new Set());
  const imageSeqRef = useRef(0);
  const ocrSeqRef = useRef(0);
  const submitSeqRef = useRef(0);
  const submitLockRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    aliveRef.current = true;
    const controllers = controllersRef.current;
    return () => {
      aliveRef.current = false;
      imageSeqRef.current += 1;
      ocrSeqRef.current += 1;
      submitSeqRef.current += 1;
      controllers.forEach((controller) => controller.abort());
      controllers.clear();
    };
  }, []);

  useEffect(() => {
    function onPaste(event: ClipboardEvent): void {
      if (ocrLoading || analyzing) return;
      let file: File | null = null;
      const items = event.clipboardData?.items;
      if (items) {
        for (const item of Array.from(items)) {
          if (
            item.kind === 'file' &&
            (item.type === 'image/png' ||
              item.type === 'image/jpeg' ||
              item.type === 'image/jpg')
          ) {
            file = item.getAsFile();
            if (file) break;
          }
        }
      }
      if (!file) {
        const files = event.clipboardData?.files;
        if (files && files.length > 0) {
          const candidate = files[0];
          if (
            /^image\/(png|jpe?g)$/i.test(candidate.type) ||
            /\.(png|jpe?g)$/i.test(candidate.name)
          ) {
            file = candidate;
          }
        }
      }
      if (!file) return;
      event.preventDefault();
      void acceptFile(file);
    }
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [ocrLoading, analyzing, token]);

  function beginRequest(): { controller: AbortController; signal: AbortSignal } {
    const controller = new AbortController();
    controllersRef.current.add(controller);
    return { controller, signal: controller.signal };
  }

  function finishRequest(controller: AbortController): void {
    controllersRef.current.delete(controller);
  }

  async function runOcr(base64: string): Promise<void> {
    const seq = ++ocrSeqRef.current;
    const { controller, signal } = beginRequest();
    setOcrLoading(true);
    setText('');
    setError(null);
    try {
      const result = await postAcademic<{ text?: unknown }>(
        token,
        'ocr',
        { imageBase64: base64 },
        signal,
      );
      if (!aliveRef.current || ocrSeqRef.current !== seq) return;
      if (!result.ok) {
        setError(result.error);
        return;
      }
      if (typeof result.data.text !== 'string') {
        setError('识别响应格式无效');
        return;
      }
      setText(result.data.text);
    } finally {
      finishRequest(controller);
      if (aliveRef.current && ocrSeqRef.current === seq) setOcrLoading(false);
    }
  }

  async function acceptFile(file: File): Promise<void> {
    if (ocrLoading || analyzing) return;
    const validation = validateImageFile(file);
    if (validation) {
      setError(validation);
      return;
    }
    const seq = ++imageSeqRef.current;
    setError(null);
    let dataUrl = '';
    try {
      dataUrl = await readFileAsDataUrl(file);
    } catch {
      if (aliveRef.current && imageSeqRef.current === seq) {
        setError('读取截图失败，请重试。');
      }
      return;
    }
    if (!aliveRef.current || imageSeqRef.current !== seq) return;
    const commaIndex = dataUrl.indexOf(',');
    const base64 = commaIndex >= 0 ? dataUrl.slice(commaIndex + 1) : dataUrl;
    if (!base64) {
      setError('读取截图失败，请重试。');
      return;
    }
    setImageDataUrl(dataUrl);
    setFileName(file.name || '粘贴的截图');
    setSentDate('');
    void runOcr(base64);
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>): void {
    const file = event.target.files?.[0] ?? null;
    event.target.value = '';
    if (file) void acceptFile(file);
  }

  async function handleAnalyze(): Promise<void> {
    if (submitLockRef.current || analyzing || ocrLoading) return;
    const trimmedText = text.trim();
    if (!trimmedText) {
      setError(academicErrorMessage('empty_text'));
      return;
    }
    const dateValue = sentDate.trim();
    if (dateValue && !isValidDateValue(dateValue)) {
      setError('消息日期格式需为 YYYY-MM-DD，无法确定请留空。');
      return;
    }
    submitLockRef.current = true;
    const seq = ++submitSeqRef.current;
    const { controller, signal } = beginRequest();
    setAnalyzing(true);
    setError(null);
    try {
      const result = await postAcademic<Review>(
        token,
        'screenshot',
        { text: trimmedText, sentDate: dateValue },
        signal,
      );
      if (!aliveRef.current || submitSeqRef.current !== seq) return;
      if (!result.ok) {
        setError(result.error);
        return;
      }
      onReview(result.data);
    } finally {
      finishRequest(controller);
      submitLockRef.current = false;
      if (aliveRef.current && submitSeqRef.current === seq) setAnalyzing(false);
    }
  }

  const busy = ocrLoading || analyzing;
  const destinationLabel = destination.trim();

  return (
    <div className="space-y-3">
      {error ? (
        <div
          role="alert"
          className="flex items-start gap-1.5 rounded-lg border border-[#f3d6dc] bg-danger-soft px-3 py-2 text-[11px] leading-5 text-danger"
        >
          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="break-words">{error}</span>
        </div>
      ) : null}

      <div
        tabIndex={0}
        className="focus-ring-inset rounded-xl border border-dashed border-[#cfd2e4] bg-[#f8f8fc] p-3 outline-none transition-colors focus:border-accent-line"
      >
        {imageDataUrl ? (
          <div className="space-y-1.5">
            <img
              src={imageDataUrl}
              alt="截图本地预览"
              className="mx-auto max-h-52 w-full rounded-lg border border-line bg-white object-contain"
            />
            <p className="break-all text-[10px] text-muted">{fileName || '已选择截图'}</p>
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center gap-1.5 py-5 text-center">
            <ImagePlus className="h-5 w-5 text-muted" aria-hidden="true" />
            <p className="text-[11px] font-medium text-ink-soft">
              选择或粘贴 JPG/PNG 截图
            </p>
            <p className="max-w-[320px] text-[10px] leading-4 text-muted">
              点击下方按钮选择，或点击此处后按 Ctrl+V 粘贴；单张不超过 6MiB。
            </p>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png"
          className="hidden"
          onChange={handleFileChange}
          disabled={busy}
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={busy}
          className="focus-ring inline-flex items-center gap-1.5 rounded-lg border border-line bg-white px-2.5 py-1.5 text-[11px] font-medium text-ink-soft hover:bg-[#f5f5fa] disabled:opacity-50"
        >
          <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
          {imageDataUrl ? '重新选择截图' : '选择截图'}
        </button>
        {ocrLoading ? (
          <span className="inline-flex items-center gap-1 text-[10.5px] text-muted">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            文字识别中…
          </span>
        ) : null}
      </div>

      <label className="block text-[10.5px] text-muted">
        <span className="mb-1 block">通知内容（可直接输入老师的口头通知）</span>
        <textarea
          value={text}
          onChange={(event) => setText(event.target.value)}
          rows={7}
          disabled={busy}
          aria-busy={ocrLoading}
          placeholder={
            ocrLoading
              ? '正在识别截图文字…'
              : '例如，软件测试实验报告改到本周五下午 5 点前提交。使用相对日期时请填写下方消息日期。'
          }
          className={cx(INPUT_CLASS, 'min-h-[150px] resize-y leading-5')}
        />
      </label>

      <label className="block max-w-full text-[10.5px] text-muted sm:max-w-[240px]">
        <span className="mb-1 block">消息日期（可选）</span>
        <input
          type="date"
          value={sentDate}
          onChange={(event) => setSentDate(event.target.value)}
          disabled={busy}
          className={INPUT_CLASS}
        />
        <span className="mt-1 block text-[10px] leading-4 text-muted">
          不确定请留空，不会自动补全缺失日期或时刻。
        </span>
      </label>

      <div className="rounded-lg border border-line-soft bg-[#f8f8fc] px-2.5 py-2 text-[10.5px] leading-5 text-ink-soft">
        <p className="break-words">
          {destinationLabel ? <>点击“分析”后，编辑过的文字会发送至
          <span className="font-medium text-ink">{destinationLabel}</span>。</> : '请先在「模型与 API Key」配置模型，仍可识别和编辑文字。'}
        </p>
        <p className="mt-0.5 text-[10px] text-muted">
          图片仅用于本机文字识别，不会上传外网，也不会被保存。
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void handleAnalyze()}
          disabled={busy || !destinationLabel}
          className="primary-button focus-ring inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[11.5px] font-medium text-white disabled:opacity-50"
        >
          {analyzing ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          {analyzing ? '分析中…' : '分析'}
        </button>
        <span className="text-[10.5px] text-muted">
          {ocrLoading
            ? '等待文字识别完成'
            : analyzing
              ? '正在生成待确认事务'
              : text.trim()
                ? '仅发送上方编辑后的文字'
                : '输入通知或选择截图'}
        </span>
      </div>
    </div>
  );
}
