/** 分轨导出：逐个声源离线渲染，装进一个 ZIP。 */
import type { Project } from '../core/project';
import { splitStems } from '../core/stems';
import { encodeFloatWav } from '../core/wav';
import { Zip } from '../core/zip';
import { renderProject } from './offline';

const TAIL = 4;
const RATE = 44100;
/** ZIP 单文件上限是 4 GB，浏览器通常更早就撑不住 */
const MAX_BYTES = 2e9;

export interface StemResult {
  zip: Blob;
  count: number;
  /** 从头到尾没出声、因而略去的轨数 */
  silent: number;
}

export const stemsTooBig = (p: Project, bars: number) => splitStems(p).length * ((bars * 240) / p.bpm + TAIL) * RATE * 8 > MAX_BYTES;

/** 中途取消则返回 null。 */
export async function renderStems(p: Project, bars: number, onProgress: (k: number) => void, cancelled: () => boolean): Promise<StemResult | null> {
  const stems = splitStems(p);
  const zip = new Zip();
  let count = 0;
  for (const [i, stem] of stems.entries()) {
    const buf = await renderProject(stem.project, bars, TAIL, (k) => onProgress((i + k) / stems.length), { sampleRate: RATE, limit: false });
    if (cancelled()) return null;
    const channels = [buf.getChannelData(0), buf.getChannelData(1)];
    if (!channels.some((ch) => ch.some((x) => Math.abs(x) > 1e-5))) continue;
    zip.add(`${stem.name}.wav`, encodeFloatWav(channels, RATE));
    count++;
  }
  return { zip: zip.finish(), count, silent: stems.length - count };
}
