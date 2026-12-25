import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { FrameCollector } from '../lib/qrTransfer';
import type { Snapshot } from './store';
import './qrScan.css';

interface Props {
  onReceive: (snapshot: Snapshot) => void;
  onClose: () => void;
  onFile: () => void;
}

export function QrScan(props: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [hint, setHint] = useState('正在打开相机…');
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  // Clock ticks in the parent must not interrupt an in-progress batch.
  const handlers = useRef(props);
  handlers.current = props;

  useEffect(() => {
    const modal = dialog.current!;
    const player = video.current!;
    const collector = new FrameCollector();
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    let active = true;
    let stream: MediaStream | undefined;
    let timer: number;

    function stop() {
      active = false;
      window.clearTimeout(timer);
      stream?.getTracks().forEach(track => track.stop());
      player.srcObject = null;
    }
    function background() {
      if (document.hidden && active) {
        stop();
        handlers.current.onClose();
      }
    }
    function fail(message: string) {
      if (!active) return;
      stop();
      setError(message);
    }

    async function scan() {
      if (!navigator.mediaDevices?.getUserMedia) {
        fail('当前设备无法使用相机，请改用文件导入。');
        return;
      }
      const { default: decode } = await import('jsqr');
      if (!active) return;
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        audio: false,
      });
      if (!active) { stop(); return; }
      player.srcObject = stream;
      await player.play();
      if (!active) return;
      setHint('请将整个二维码放入框内，保持不动');
      async function read() {
        if (!active) return;
        const { videoWidth: w, videoHeight: h } = player;
        const side = Math.min(w, h);
        if (!side || player.readyState < 2) return;
        const size = Math.min(side, 960);
        if (canvas.width !== size) canvas.width = canvas.height = size;
        ctx.drawImage(player, (w - side) / 2, (h - side) / 2, side, side, 0, 0, size, size);
        const pixels = ctx.getImageData(0, 0, size, size);
        const text = decode(pixels.data, size, size, { inversionAttempts: 'dontInvert' })?.data;
        if (!text) return;
        const result = await collector.accept(text);
        if (!active) return;
        if (result) {
          stop();
          handlers.current.onReceive(result);
        } else {
          setHint(collector.total
            ? `已收集 ${collector.received} / ${collector.total} 张，请继续对准轮播画面`
            : '请扫描中南学业助手生成的二维码');
        }
      }
      async function tick() {
        try {
          await read();
          if (active) timer = window.setTimeout(tick, 160);
        } catch (e) {
          fail(e instanceof Error ? e.message : '无法读取，请重试。');
        }
      }
      await tick();
    }

    modal.showModal();
    document.addEventListener('visibilitychange', background);
    scan().catch(e => fail(e?.name === 'NotAllowedError'
      ? '未获得相机权限。可在系统设置中允许使用相机，或改用文件导入。'
      : '无法启动相机，请检查相机是否被占用，或改用文件导入。'));
    return () => {
      document.removeEventListener('visibilitychange', background);
      stop();
      modal.close();
    };
  }, [attempt]);

  return (
    <dialog ref={dialog} className="qr-scan" onCancel={props.onClose} aria-label="扫码导入">
      <header>
        <h2>扫码导入</h2>
        <button type="button" aria-label="关闭扫码" onClick={props.onClose}><X size={20} /></button>
      </header>
      <video ref={video} playsInline muted hidden={!!error} />
      <p role="status">{error || hint}</p>
      {error && <button type="button" className="primary-button" onClick={() => {
        setError(''); setHint('正在打开相机…'); setAttempt(n => n + 1);
      }}>重新扫描</button>}
      <button type="button" className="text-button qr-file" onClick={props.onFile}>改用 JSON 文件</button>
    </dialog>
  );
}
