/** 只打包、不压缩的 ZIP：音频压不小，省下一个依赖。 */
const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export class Zip {
  private parts: BlobPart[] = [];
  private index: Uint8Array<ArrayBuffer>[] = [];
  private at = 0;
  private readonly stamp: [number, number];

  constructor(now = new Date()) {
    this.stamp = [
      (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1),
      ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate(),
    ];
  }

  /** 本地文件头与目录项共有的那 26 字节；第 11 位标志表示文件名是 UTF-8 */
  private common(v: DataView, at: number, crc: number, size: number, name: number): void {
    v.setUint16(at, 20, true);
    v.setUint16(at + 2, 0x0800, true);
    v.setUint16(at + 6, this.stamp[0], true);
    v.setUint16(at + 8, this.stamp[1], true);
    v.setUint32(at + 10, crc, true);
    v.setUint32(at + 14, size, true);
    v.setUint32(at + 18, size, true);
    v.setUint16(at + 22, name, true);
  }

  add(name: string, data: Uint8Array<ArrayBuffer>): void {
    const text = new TextEncoder().encode(name);
    const crc = crc32(data);
    const head = new Uint8Array(30 + text.length);
    const hv = new DataView(head.buffer);
    hv.setUint32(0, 0x04034b50, true);
    this.common(hv, 4, crc, data.length, text.length);
    head.set(text, 30);

    const entry = new Uint8Array(46 + text.length);
    const ev = new DataView(entry.buffer);
    ev.setUint32(0, 0x02014b50, true);
    ev.setUint16(4, 20, true);
    this.common(ev, 6, crc, data.length, text.length);
    ev.setUint32(42, this.at, true);
    entry.set(text, 46);

    // 立刻装进 Blob：浏览器可以把它挪到磁盘，不必一直占着内存
    this.parts.push(head, new Blob([data]));
    this.index.push(entry);
    this.at += head.length + data.length;
  }

  finish(): Blob {
    const size = this.index.reduce((n, e) => n + e.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, this.index.length, true);
    end.setUint16(10, this.index.length, true);
    end.setUint32(12, size, true);
    end.setUint32(16, this.at, true);
    return new Blob([...this.parts, ...this.index, end], { type: 'application/zip' });
  }
}
