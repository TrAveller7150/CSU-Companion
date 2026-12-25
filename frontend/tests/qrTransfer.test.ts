import { describe, expect, it } from 'vitest';
import { FrameCollector, makeFrames } from '../src/lib/qrTransfer';
import type { Snapshot } from '../src/mobile/store';
import QRCode from 'qrcode';
import jsQR from 'jsqr';

function makeSnapshot(taskCount = 0): Snapshot {
  let seed = 0x12345678;
  const nextHex = () => {
    let out = '';
    for (let i = 0; i < 8; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      out += seed.toString(16).padStart(8, '0');
    }
    return out;
  };
  return {
    format: 'csu-companion',
    version: 1,
    semester: '2026-2027-1',
    firstMonday: '2026-09-07',
    exportedAt: '2026-09-01T00:00:00.000Z',
    lessons: [{ date: '2026-09-07', start: 1, end: 2, kind: 'course', course: '数据库', title: '概论', location: '教学楼502' }],
    tasks: Array.from({ length: taskCount }, (_, i) => ({
      id: `task-${i}`,
      kind: 'homework' as const,
      course: '数据库',
      title: nextHex(),
      deadline: i % 2 ? '2026-09-10 23:59' : '',
      done: i % 3 === 0,
    })),
  };
}

async function framesForBytes(data: Uint8Array): Promise<string[]> {
  const input = new Uint8Array(data.byteLength);
  input.set(data);
  const stream = new Blob([input.buffer]).stream().pipeThrough(new CompressionStream('gzip'));
  const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', compressed.buffer));
  const hash = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
  let binary = '';
  for (const byte of compressed) binary += String.fromCharCode(byte);
  const encoded = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const chunks: string[] = [];
  for (let i = 0; i < encoded.length; i += 720) chunks.push(encoded.slice(i, i + 720));
  return chunks.map((chunk, i) => `CSU1:${hash}:${i + 1}:${chunks.length}:${chunk}`);
}

describe('二维码离线传输', () => {
  it('实际轮播码带白边渲染后，可以用手机端解码器乱序收齐', async () => {
    const sample = makeSnapshot(16);
    sample.groups = { wx: ['实验课群'], qq: ['班群', '课程群'] };
    const frames = await makeFrames(JSON.stringify(sample));
    expect(frames.length).toBeGreaterThan(1);
    const collector = new FrameCollector();
    let result: Snapshot | null = null;
    for (const frame of frames.reverse()) {
      const { modules } = QRCode.create(frame, { errorCorrectionLevel: 'M' });
      const size = (modules.size + 8) * 4;
      const rgba = new Uint8ClampedArray(size * size * 4).fill(255);
      modules.data.forEach((dark, i) => {
        if (!dark) return;
        const x = (i % modules.size + 4) * 4;
        const y = (Math.floor(i / modules.size) + 4) * 4;
        for (let row = y; row < y + 4; row++) {
          for (let col = x; col < x + 4; col++) {
            const offset = (row * size + col) * 4;
            rgba.fill(0, offset, offset + 3);
          }
        }
      });
      const code = jsQR(rgba, size, size, { inversionAttempts: 'dontInvert' });
      expect(code?.data).toBe(frame);
      result = await collector.accept(code!.data);
    }
    expect(result).toEqual(sample);
  });

  it('不发送手机无法接受的超大原文', async () => {
    await expect(makeFrames('测'.repeat(700000))).rejects.toThrow(/2MiB/);
  });

  it('单帧生成、解析并校验帧格式', async () => {
    const snapshot = makeSnapshot(0);
    const frames = await makeFrames(JSON.stringify(snapshot));
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatch(/^CSU1:[0-9a-f]{64}:1:1:[A-Za-z0-9_-]+$/);
    const collector = new FrameCollector();
    await expect(collector.accept('随便一个普通二维码')).resolves.toBeNull();
    await expect(collector.accept(frames[0])).resolves.toEqual(snapshot);
    expect(collector.received).toBe(1);
    expect(collector.total).toBe(1);
  });

  it('多帧乱序、重复帧去重后还原快照', async () => {
    const snapshot = makeSnapshot(120);
    const frames = await makeFrames(JSON.stringify(snapshot));
    expect(frames.length).toBeGreaterThan(1);
    expect(frames.length).toBeLessThanOrEqual(64);
    for (const frame of frames) expect(frame.split(':')[4].length).toBeLessThanOrEqual(720);
    const collector = new FrameCollector();
    for (let i = frames.length - 1; i >= 1; i--) {
      await expect(collector.accept(frames[i])).resolves.toBeNull();
      await expect(collector.accept(frames[i])).resolves.toBeNull();
      expect(collector.total).toBe(frames.length);
    }
    const result = await collector.accept(frames[0]);
    expect(result).toEqual(snapshot);
    expect(collector.received).toBe(frames.length);
    await expect(collector.accept(frames[0])).resolves.toBeNull();
  });

  it('忽略非本应用二维码与其他批次帧', async () => {
    const a = makeSnapshot(100);
    const b = makeSnapshot(60);
    const framesA = await makeFrames(JSON.stringify(a));
    const framesB = await makeFrames(JSON.stringify(b));
    expect(framesA.length).toBeGreaterThan(1);
    const collector = new FrameCollector();
    await expect(collector.accept(framesA[0])).resolves.toBeNull();
    await expect(collector.accept(framesB[0])).resolves.toBeNull();
    await expect(collector.accept('CSU1')).resolves.toBeNull();
    expect(collector.received).toBe(1);
    expect(collector.total).toBe(framesA.length);
    await expect(collector.accept(framesA[1])).resolves.toBeNull();
  });

  it('不完整批次保持等待', async () => {
    const frames = await makeFrames(JSON.stringify(makeSnapshot(100)));
    expect(frames.length).toBeGreaterThan(1);
    const collector = new FrameCollector();
    for (const frame of frames.slice(0, -1)) {
      await expect(collector.accept(frame)).resolves.toBeNull();
    }
    expect(collector.received).toBe(frames.length - 1);
    expect(collector.total).toBe(frames.length);
  });

  it('哈希不匹配时抛出中文损坏错误', async () => {
    const frames = await makeFrames(JSON.stringify(makeSnapshot(0)));
    const parts = frames[0].split(':');
    parts[1] = '0'.repeat(64);
    const collector = new FrameCollector();
    await expect(collector.accept(parts.join(':'))).rejects.toThrow(/SHA256/);
    const badData = frames[0].split(':');
    badData[4] = (badData[4].startsWith('A') ? 'B' : 'A') + badData[4].slice(1);
    const c2 = new FrameCollector();
    await expect(c2.accept(badData.join(':'))).rejects.toThrow(/损坏|校验/);
  });

  it('拒绝格式错误帧和超限数据并引导文件导入', async () => {
    const c = new FrameCollector();
    await expect(c.accept(`CSU1:${'a'.repeat(64)}:1:65:AAAA`)).rejects.toThrow(/格式错误/);
    await expect(c.accept('CSU1:bad:1:1:AAAA')).rejects.toThrow(/格式错误/);
    await expect(c.accept(`CSU1:${'a'.repeat(64)}:1:1:AAAA!`)).rejects.toThrow(/格式错误/);
    let seed = 7;
    let huge = '';
    for (let i = 0; i < 30000; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      huge += seed.toString(16).padStart(8, '0');
    }
    await expect(makeFrames(huge)).rejects.toThrow(/JSON/);
  });

  it('解压炸弹超过 2MiB 时拒绝', async () => {
    const bomb = new Uint8Array(2 * 1024 * 1024 + 1);
    const frames = await framesForBytes(bomb);
    expect(frames.length).toBeLessThanOrEqual(64);
    const collector = new FrameCollector();
    await expect(async () => {
      for (const frame of frames) await collector.accept(frame);
    }).rejects.toThrow(/2MiB/);
  });
});
