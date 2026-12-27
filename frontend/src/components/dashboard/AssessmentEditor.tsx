import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { ImagePlus, Loader2, Plus, ShieldAlert, Sparkles, Trash2 } from 'lucide-react';
import { postAcademic } from '../AcademicPanel';
import { cx } from '../../lib/cx';

interface Row { name: string; weight: string; count: string }
type RuleItem = { name: string; weight: number; count?: number; equal?: true };
const INPUT_CLASS = 'focus-ring w-full rounded-lg border border-line bg-white px-2.5 py-1.5 text-xs text-ink outline-none transition-colors placeholder:text-muted/70 focus:border-accent-line';
const BTN_CLASS = 'focus-ring inline-flex items-center gap-1.5 rounded-lg border border-line bg-white px-2.5 py-1.5 text-xs font-medium text-ink-soft hover:bg-[#f5f5fa] disabled:opacity-50';
const PRIMARY_CLASS = 'primary-button focus-ring inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50';
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
function rowsFor(weights: Record<string, RuleItem[]>, course: string): Row[] {
  return (weights[course] ?? weights[course.trim()] ?? []).map((item) => ({
    name: item.name,
    weight: String(item.weight),
    count: typeof item.count === 'number' ? String(item.count) : '',
  }));
}
function parseWeight(value: string): number | null {
  const text = value.trim();
  if (!/^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(text)) return null;
  const number = Number(text);
  return Number.isFinite(number) && number > 0 && number <= 100 ? Math.round(number * 100) : null;
}
function sumWeights(rows: Row[]): number | null {
  const values = rows.map((row) => parseWeight(row.weight));
  return values.some((value) => value === null) ? null : values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
}
function parseCount(value: string): number | null {
  const text = value.trim();
  if (!/^\d+$/.test(text)) return null;
  const number = Number(text);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}
function isSuggestion(value: unknown): value is RuleItem {
  if (typeof value !== 'object' || value === null) return false;
  const item = value as Record<string, unknown>;
  if (typeof item.name !== 'string' || typeof item.weight !== 'number' || !Number.isFinite(item.weight)) return false;
  if ('count' in item || 'equal' in item) {
    return typeof item.count === 'number' && Number.isInteger(item.count) && item.count > 0 && item.equal === true;
  }
  return true;
}
function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => { const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('read_failed')); reader.readAsDataURL(file);
  });
}
export function AssessmentEditor({ token, courses, credits, weights, onSaved, onClose }: {
  credits: Record<string,number>;
  token: string; courses: string[]; weights: Record<string, RuleItem[]>; onSaved: () => void; onClose: () => void;
}) {
  const initial = courses[0] ?? Object.keys(weights)[0] ?? '';
  const [course, setCourse] = useState(initial); const [items, setItems] = useState<Row[]>(() => rowsFor(weights, initial));
  const [text, setText] = useState(''); const [image, setImage] = useState<{ url: string; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null); const [ocrLoading, setOcrLoading] = useState(false);
  const [suggesting, setSuggesting] = useState(false); const [saving, setSaving] = useState(false);
  const aliveRef = useRef(true); const courseVerRef = useRef(0); const draftVerRef = useRef(0);
  const ocrSeqRef = useRef(0); const suggestSeqRef = useRef(0); const saveSeqRef = useRef(0);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      courseVerRef.current += 1; ocrSeqRef.current += 1; suggestSeqRef.current += 1; saveSeqRef.current += 1;
    };
  }, []);
  function markDraft() { draftVerRef.current += 1; }
  function changeCourse(value: string) {
    if (saving || value === course) return;
    courseVerRef.current += 1; draftVerRef.current += 1; ocrSeqRef.current += 1; suggestSeqRef.current += 1;
    setCourse(value); setItems(rowsFor(weights, value)); setText(''); setImage(null);
    setOcrLoading(false); setSuggesting(false); setError(null);
  }
  function updateItem(index: number, patch: Partial<Row>) { markDraft(); setItems((current) => current.map((item, i) => (i === index ? { ...item, ...patch } : item))); }
  function addItem() { markDraft(); setItems((current) => [...current, { name: '', weight: '', count: '' }]); }
  function removeItem(index: number) { markDraft(); setItems((current) => current.filter((_, i) => i !== index)); }
  async function acceptFile(file: File) {
    if (ocrLoading || suggesting || saving) return;
    const type = file.type.toLowerCase();
    if (!/^image\/(png|jpe?g)$/.test(type) && !(!type && /\.(png|jpe?g)$/i.test(file.name))) { setError('仅支持 JPG 或 PNG 截图。'); return; }
    if (file.size === 0) { setError('截图文件为空，请重新选择。'); return; }
    if (file.size > MAX_IMAGE_BYTES) { setError('截图大小不能超过 6MiB。'); return; }
    const seq = ++ocrSeqRef.current, version = courseVerRef.current;
    setError(null); setOcrLoading(true); setText(''); setImage(null);
    const isCurrent = () => aliveRef.current && seq === ocrSeqRef.current && version === courseVerRef.current;
    try {
      const dataUrl = await readFileAsDataUrl(file);
      if (!isCurrent()) return;
      const comma = dataUrl.indexOf(',');
      const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
      if (!base64) { setError('读取截图失败，请重试。'); return; }
      setImage({ url: dataUrl, name: file.name || '粘贴的截图' });
      const result = await postAcademic<{ text?: unknown }>(token, 'ocr', { imageBase64: base64 });
      if (!isCurrent()) return;
      if (!result.ok) { setError(result.error); return; }
      if (typeof result.data.text !== 'string') { setError('识别响应格式无效'); return; }
      setText(result.data.text);
    } catch {
      if (isCurrent()) setError('读取截图失败，请重试。');
    } finally {
      if (isCurrent()) setOcrLoading(false);
    }
  }
  function handleFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] ?? null; event.target.value = ''; if (file) void acceptFile(file);
  }
  async function handleSuggest() {
    if (ocrLoading || suggesting || saving) return;
    const trimmed = text.trim();
    if (!trimmed) { setError('请先识别或填写需要校对的文本。'); return; }
    const seq = ++suggestSeqRef.current, version = courseVerRef.current, draftVersion = draftVerRef.current;
    setError(null); setSuggesting(true);
    try {
      const result = await postAcademic<{ items: RuleItem[] }>(token, 'suggest-weights', { text: trimmed });
      if (!aliveRef.current || seq !== suggestSeqRef.current || version !== courseVerRef.current) return;
      if (draftVersion !== draftVerRef.current) { setError('草稿已变化，AI 建议未覆盖当前内容。'); return; }
      if (!result.ok) { setError(result.error); return; }
      const list: unknown = result.data?.items;
      if (!Array.isArray(list) || !list.every(isSuggestion)) { setError('建议结果格式无效，未修改草稿。'); return; }
      draftVerRef.current += 1;
      setItems((list as RuleItem[]).map((item) => ({
        name: item.name,
        weight: String(item.weight),
        count: typeof item.count === 'number' ? String(item.count) : '',
      })));
    } finally {
      if (aliveRef.current && seq === suggestSeqRef.current) setSuggesting(false);
    }
  }
  function validate(): RuleItem[] | null {
    if (!course.trim()) { setError('请选择或输入课程。'); return null; }
    if (items.length === 0) { setError('请至少添加一个计分项。'); return null; }
    const seen = new Set<string>(), payload: RuleItem[] = []; let total = 0;
    for (const row of items) {
      const name = row.name.trim(), weight = parseWeight(row.weight);
      const countText = row.count.trim(), count = countText ? parseCount(row.count) : null;
      if (!name) { setError('考核项名称不能为空。'); return null; }
      if (seen.has(name.toLowerCase())) { setError(`考核项名称不能重复：${name}`); return null; }
      if (weight === null) { setError(`“${name}”的权重需为大于 0 且不超过 100 的数字（最多两位小数）。`); return null; }
      if (countText && count === null) { setError(`“${name}”的等权次数需为正整数，或留空不声明。`); return null; }
      seen.add(name.toLowerCase()); total += weight;
      payload.push(count === null ? { name, weight: weight / 100 } : { name, weight: weight / 100, count, equal: true });
    }
    if (total !== 10000) { setError(`权重总和必须正好为 100，当前为 ${total / 100}。`); return null; }
    return payload;
  }
  async function handleSave() {
    if (ocrLoading || suggesting || saving) return;
    setError(null);
    const payload = validate();
    if (!payload) return;
    const seq = ++saveSeqRef.current;
    setSaving(true);
    try {
      const result = await postAcademic(token, 'save-weights', { course: course.trim(), items: payload });
      if (!aliveRef.current || seq !== saveSeqRef.current) return;
      if (!result.ok) { setError(result.error); return; }
      onSaved(); onClose();
    } finally {
      if (aliveRef.current && seq === saveSeqRef.current) setSaving(false);
    }
  }
  const busy = ocrLoading || suggesting || saving;
  const total = sumWeights(items);
  const itemGrid = 'grid grid-cols-[minmax(0,1fr)_72px_72px_auto] items-center gap-1.5 sm:grid-cols-[minmax(0,1fr)_96px_96px_auto]';
  return (
    <div className="space-y-3">
      {error && <div role="alert" className="flex items-start gap-1.5 rounded-lg border border-[#f3d6dc] bg-danger-soft px-3 py-2 text-xs leading-5 text-danger"><ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" /><span className="break-words">{error}</span></div>}
      <label className="block text-xs text-muted"><span className="mb-1 block">课程</span>
        <input aria-label="课程" list="assessment-editor-courses" value={course} onChange={(event) => changeCourse(event.target.value)} disabled={saving} placeholder="选择或输入课程名称" className={INPUT_CLASS} />
        <datalist id="assessment-editor-courses">{courses.map((name) => <option key={name} value={name}>{credits[name] != null ? credits[name]+' 学分' : ''}</option>)}</datalist></label>
      {credits[course.trim()] != null && <p className="text-xs text-accent-strong">教务选课 · 本学期 {credits[course.trim()]} 学分</p>}
      <section aria-label="计分项" className="space-y-2">
        <div className="flex items-center justify-between gap-2"><h3 className="text-xs font-semibold text-ink">计分项</h3><span className={cx('text-xs tabular-nums', total === 10000 ? 'text-good' : total === null ? 'text-muted' : 'text-danger')}>合计 {total === null ? '—' : total / 100} / 100</span></div>
        <p className="text-xs text-muted">同类任务等权时填次数，单项填 1，不确定可留空。</p>
        {items.length === 0 ? <p className="rounded-lg border border-dashed border-[#d7d9e6] bg-white/60 px-3 py-2 text-xs text-muted">暂无考核项，可手动添加，或识别截图后由 AI 生成草稿。</p> : <div className="space-y-1.5">{items.map((item, index) => (
          <div key={index} className={itemGrid}>
            <input aria-label={`考核项名称 ${index + 1}`} value={item.name} onChange={(event) => updateItem(index, { name: event.target.value })} disabled={saving} placeholder="考核项名称" className={INPUT_CLASS} /><input aria-label={`考核项权重 ${index + 1}`} value={item.weight} onChange={(event) => updateItem(index, { weight: event.target.value })} disabled={saving} inputMode="decimal" placeholder="权重" className={cx(INPUT_CLASS, 'tabular-nums')} />
            <input aria-label={`考核项等权次数 ${index + 1}`} title="等权次数选填，明确单项请填 1" value={item.count} onChange={(event) => updateItem(index, { count: event.target.value })} disabled={saving} inputMode="numeric" placeholder="等权次数" className={cx(INPUT_CLASS, 'tabular-nums')} />
            <button type="button" aria-label={`删除考核项 ${index + 1}`} onClick={() => removeItem(index)} disabled={saving} className={cx(BTN_CLASS, 'px-2 py-1.5 text-danger')}><Trash2 className="h-3.5 w-3.5" aria-hidden="true" /></button></div>
        ))}</div>}
        <button type="button" onClick={addItem} disabled={saving} className={BTN_CLASS}><Plus className="h-3.5 w-3.5" aria-hidden="true" />添加考核项</button>
      </section>
      <section aria-label="截图识别" className="space-y-2 rounded-xl border border-line-soft bg-[#fbfbff] p-3">
        <div className="flex items-center justify-between gap-2"><h3 className="text-xs font-semibold text-ink">截图识别（本机 OCR）</h3>{ocrLoading && <span className="inline-flex items-center gap-1 text-xs text-muted"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />识别中…</span>}</div>
        {image && <img src={image.url} alt="截图本地预览" className="mx-auto max-h-40 w-full rounded-lg border border-line bg-white object-contain" />}
        <div className="flex flex-wrap items-center gap-2">
          <input ref={fileRef} type="file" accept="image/jpeg,image/png" className="hidden" onChange={handleFile} disabled={busy} />
          <button type="button" onClick={() => fileRef.current?.click()} disabled={busy} className={BTN_CLASS}><ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />{image ? '重新选择截图' : '选择截图'}</button>
          {image?.name && <span className="break-all text-[10px] text-muted">{image.name}</span>}</div>
        <label className="block text-xs text-muted"><span className="mb-1 block">识别文本（可校对编辑）</span><textarea aria-label="识别文本" value={text} onChange={(event) => setText(event.target.value)} rows={4} disabled={busy} placeholder="选择 JPG/PNG 截图后在本机识别，也可直接输入考核说明。" className={cx(INPUT_CLASS, 'min-h-[96px] resize-y leading-5')} /></label>
        <div className="rounded-lg border border-line-soft bg-[#f8f8fc] px-2.5 py-2 text-xs leading-5">点击“AI 建议”后，上方校对文本会发送给已配置模型生成权重草稿；图片仅用于本机 OCR，不会上传外网或保存。</div>
        <button type="button" onClick={() => void handleSuggest()} disabled={busy} className={PRIMARY_CLASS}>{suggesting ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}{suggesting ? '生成建议中…' : 'AI 建议'}</button>
      </section>
      <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-xs text-muted">保存前请确认名称不重复且总和精确为 100；等权次数留空不声明整类为单项。</span><button type="button" onClick={() => void handleSave()} disabled={busy} className={PRIMARY_CLASS}>{saving && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}{saving ? '保存中…' : '确认保存'}</button></div>
    </div>
  );
}
