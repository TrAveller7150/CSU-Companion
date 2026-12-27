import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, X } from 'lucide-react';
import type { CalendarTask, TimetableData } from '../../domain/calendar';
import { buildMobileExportJson } from '../../lib/mobileExport';
import { makeFrames } from '../../lib/qrTransfer';
import type { GroupNames } from '../../mobile/store';

interface Props {
  groups: GroupNames & {notes?:string};
  timetable: TimetableData;
  tasks: CalendarTask[];
  onClose: () => void;
  onDownload: (notes?:string) => void;
}

export function TransferQr({ timetable, tasks, groups, onClose, onDownload }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [images, setImages] = useState<string[]>([]);
  const [includeNotes,setIncludeNotes] = useState(false);
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [error, setError] = useState('');
  // Keep the same batch if the timetable refreshes while the phone is scanning.
  const [batch] = useState(() => ({ timetable, tasks, groups }));

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    let closed = false;
    async function prepare() {
      const frames = await makeFrames(buildMobileExportJson(batch.timetable, batch.tasks, new Date(), batch.groups, includeNotes ? batch.groups.notes : undefined));
      const { default: qr } = await import('qrcode');
      const urls = [];
      for (const frame of frames) {
        if (closed) return;
        urls.push(await qr.toDataURL(frame, { errorCorrectionLevel: 'M', margin: 4, scale: 6 }));
      }
      if (!closed) setImages(urls);
    }
    prepare().catch(e => {
      if (!closed) setError(e instanceof Error ? e.message : '生成失败，请改用文件导入');
    });
    return () => { closed = true; el.close(); };
  }, [batch, includeNotes]);

  const count = images.length;
  useEffect(() => {
    if (paused || count < 2) return;
    const timer = window.setInterval(() => setIndex(i => (i + 1) % count), 1200);
    return () => window.clearInterval(timer);
  }, [paused, count]);

  function step(delta: number) {
    setPaused(true);
    setIndex(i => (i + delta + count) % count);
  }

  return (
    <dialog ref={dialog} onCancel={onClose} aria-label="导出到手机"
      className="m-auto max-h-[96dvh] w-[min(94vw,clamp(320px,100dvh_-_178px,680px))] rounded-3xl bg-white px-3 py-4 text-center text-slate-800 shadow-xl backdrop:bg-slate-950/45">
      <button type="button" aria-label="关闭" className="absolute right-3 top-3 rounded-lg p-2 hover:bg-slate-100" onClick={onClose}><X size={18} /></button>
      <h2 className="text-lg font-bold">扫码导入课表与待办</h2>
      <p className="mt-1 text-sm text-slate-600">在手机端点「扫码导入」，对准整张码即可</p>
      {batch.groups.notes && <label className="mt-1 block text-xs text-indigo-700">
        <input type="checkbox" checked={includeNotes} onChange={e=>{
          setImages([]);setIndex(0);setError('');setIncludeNotes(e.target.checked);
        }}/> 携带专业、班级、课程别名、教师、报告分工和课程记忆（合计最多 1000 字）
      </label>}
      {count ? (
        <img src={images[index]} alt="离线课表二维码" draggable={false}
          className="mx-auto my-1 block aspect-square w-full [image-rendering:pixelated]" />
      ) : <p className="py-12" role="status">{error || '正在生成二维码…'}</p>}
      {count > 1 && (
        <div className="flex items-center justify-center gap-4 text-sm">
          <button type="button" aria-label="上一张" onClick={() => step(-1)}><ChevronLeft size={20} /></button>
          <span className="tabular-nums">第 {index + 1} / {count} 张</span>
          <button type="button" aria-label="下一张" onClick={() => step(1)}><ChevronRight size={20} /></button>
          <button type="button" className="rounded-lg bg-indigo-50 px-3 py-2 text-indigo-700" onClick={() => setPaused(!paused)}>
            {paused ? '继续轮播' : '暂停轮播'}
          </button>
        </div>
      )}
      <div className="mt-3 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 border-t border-slate-100 pt-3 text-xs">
        <span className="text-slate-500">含课表、待办及群名（微信 {groups.wx.length} · QQ {groups.qq.length}），请勿分享</span>
        <button type="button" className="inline-flex items-center gap-1 text-indigo-700" onClick={()=>onDownload(includeNotes ? batch.groups.notes : undefined)}>
          <Download size={14} />改用 JSON 文件
        </button>
      </div>
    </dialog>
  );
}
