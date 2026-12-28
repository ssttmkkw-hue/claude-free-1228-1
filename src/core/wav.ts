/** 16 位 PCM WAV 的 44 字节文件头；extra 为后面预留的字节数 */
export function wavHeader(frames: number, count: number, sampleRate: number, extra = 0): ArrayBuffer {
  const bytes = frames * count * 2;
  const buf = new ArrayBuffer(44 + extra);
  const v = new DataView(buf);
  const text = (at: number, s: string) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF');
  v.setUint32(4, 36 + bytes, true);
  text(8, 'WAVEfmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, count, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * count * 2, true);
  v.setUint16(32, count * 2, true);
  v.setUint16(34, 16, true);
  text(36, 'data');
  v.setUint32(40, bytes, true);
  return buf;
}

/** 把多声道浮点采样编码为 16 位 PCM WAV。 */
export function encodeWav(channels: readonly Float32Array[], sampleRate: number): ArrayBuffer {
  const count = channels.length;
  const frames = channels[0]?.length ?? 0;
  const buf = wavHeader(frames, count, sampleRate, frames * count * 2);
  const v = new DataView(buf);
  let at = 44;
  for (let i = 0; i < frames; i++) {
    for (const ch of channels) {
      const x = Math.max(-1, Math.min(1, ch[i]));
      v.setInt16(at, Math.round(x * 32767), true);
      at += 2;
    }
  }
  return buf;
}

/** 32 位浮点 WAV：分轨不过限幅器，个别峰值会超过满刻度，用浮点存就不会削掉。 */
export function encodeFloatWav(channels: readonly Float32Array[], sampleRate: number): Uint8Array<ArrayBuffer> {
  const count = channels.length;
  const frames = channels[0]?.length ?? 0;
  const bytes = frames * count * 4;
  const HEAD = 58;
  const buf = new ArrayBuffer(HEAD + bytes);
  const v = new DataView(buf);
  const text = (at: number, s: string) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF');
  v.setUint32(4, HEAD - 8 + bytes, true);
  text(8, 'WAVEfmt ');
  v.setUint32(16, 18, true);
  v.setUint16(20, 3, true);
  v.setUint16(22, count, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * count * 4, true);
  v.setUint16(32, count * 4, true);
  v.setUint16(34, 32, true);
  // 非整数格式按规范要带 fact 块，写明帧数
  text(38, 'fact');
  v.setUint32(42, 4, true);
  v.setUint32(46, frames, true);
  text(50, 'data');
  v.setUint32(54, bytes, true);
  let at = HEAD;
  for (let i = 0; i < frames; i++) {
    for (const ch of channels) {
      v.setFloat32(at, ch[i], true);
      at += 4;
    }
  }
  return new Uint8Array(buf);
}
