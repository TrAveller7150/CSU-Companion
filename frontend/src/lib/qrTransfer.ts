import { parseSnapshot, type Snapshot } from '../mobile/store';

const MAX_RAW_BYTES = 2 * 1024 * 1024;
const MAX_CHUNK = 720;
const MAX_FRAMES = 64;
const HEX64 = /^[0-9a-f]{64}$/;
const B64URL = /^[A-Za-z0-9_-]+$/;

function assertSupported(): void {
  if (
    typeof CompressionStream === 'undefined' ||
    typeof DecompressionStream === 'undefined' ||
    !globalThis.crypto?.subtle
  ) {
    throw new Error('当前浏览器不支持二维码传输，请升级浏览器或系统 WebView，或改用 JSON 文件');
  }
}

async function readLimited(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_RAW_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new Error('二维码数据解压后超过 2MiB 上限，已拒绝');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function sha256Hex(data: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function encodeBase64Url(data: Uint8Array): string {
  let binary = '';
  for (const byte of data) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

async function gunzip(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  try {
    const source = new Blob([data]).stream();
    const stream = source.pipeThrough(new DecompressionStream('gzip'));
    return await readLimited(stream);
  } catch (error) {
    if (error instanceof Error && error.message.includes('2MiB')) throw error;
    throw new Error('二维码数据损坏，解压失败');
  }
}

export async function makeFrames(json: string): Promise<string[]> {
  assertSupported();
  if (typeof json !== 'string') throw new Error('快照内容必须是字符串');
  const source = new Blob([json]);
  if (source.size > MAX_RAW_BYTES) throw new Error('数据超过手机导入上限 2MiB，请缩小范围');
  const stream = source.stream().pipeThrough(new CompressionStream('gzip'));
  const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
  if (compressed.length > MAX_FRAMES * MAX_CHUNK * 3 / 4) {
    throw new Error('课表和待办较多，请改用 JSON 文件导入');
  }
  const hash = await sha256Hex(compressed);
  const encoded = encodeBase64Url(compressed);
  const chunks: string[] = [];
  // 均分数据，避免最后一帧过短导致轮播时二维码密度突变。
  const step = Math.ceil(encoded.length / Math.ceil(encoded.length / MAX_CHUNK));
  for (let i = 0; i < encoded.length; i += step) chunks.push(encoded.slice(i, i + step));
  const total = chunks.length;
  return chunks.map((chunk, index) => `CSU1:${hash}:${index + 1}:${total}:${chunk}`);
}

export class FrameCollector {
  received = 0;
  total = 0;
  private hash: string | null = null;
  private parts = new Map<number, string>();

  async accept(text: string): Promise<Snapshot | null> {
    assertSupported();
    if (typeof text !== 'string' || !text.startsWith('CSU1:')) return null;
    const fields = text.split(':');
    if (fields.length !== 5) throw new Error('二维码帧格式错误');
    const [, hash, seqText, totalText, chunk] = fields;
    if (!HEX64.test(hash) || !/^[1-9]\d*$/.test(seqText) || !/^[1-9]\d*$/.test(totalText) || !B64URL.test(chunk) || chunk.length > MAX_CHUNK) {
      throw new Error('二维码帧格式错误');
    }
    const seq = Number(seqText);
    const total = Number(totalText);
    if (!Number.isSafeInteger(seq) || !Number.isSafeInteger(total) || total > MAX_FRAMES || seq > total) {
      throw new Error('二维码帧格式错误');
    }
    if (this.total === 0) {
      this.hash = hash;
      this.total = total;
    } else if (hash !== this.hash || total !== this.total) {
      return null;
    }
    const existing = this.parts.get(seq);
    if (existing !== undefined) {
      if (existing !== chunk) throw new Error('二维码帧内容冲突，数据可能已损坏');
      return null;
    }
    this.parts.set(seq, chunk);
    this.received = this.parts.size;
    if (this.received < this.total) return null;
    const full = Array.from({ length: this.total }, (_, i) => this.parts.get(i + 1) ?? '').join('');
    if (full.length % 4 === 1) throw new Error('二维码数据损坏：Base64 长度无效');
    let raw: Uint8Array<ArrayBuffer>;
    try {
      raw = decodeBase64Url(full);
    } catch {
      throw new Error('二维码数据损坏：Base64 解码失败');
    }
    if ((await sha256Hex(raw)) !== this.hash) throw new Error('二维码数据校验失败：SHA256 不匹配，数据可能已损坏');
    const unzipped = await gunzip(raw);
    let json: string;
    try {
      json = new TextDecoder('utf-8', { fatal: true }).decode(unzipped);
    } catch {
      throw new Error('二维码数据损坏：不是有效的 UTF-8 文本');
    }
    return parseSnapshot(json);
  }
}
