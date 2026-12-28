/**
 * 可复现的随机数。
 * 生成式音序器不保存“随机数发生器走到哪了”，而是用（种子、模块、步数、用途）
 * 直接散列出一个数：同一种子下，第 n 步的结果永远相同。
 */

/** 把任意字符串散列成 32 位无符号整数（FNV-1a）。 */
export function hashString(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function mix(x: number): number {
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return (x ^ (x >>> 16)) >>> 0;
}

/** 无状态随机：返回 [0, 1)。 */
export function rand(seed: number, step: number, use = 0): number {
  let h = mix(seed ^ 0x9e3779b9);
  h = mix((h + Math.imul(step + 1, 0x9e3779b1)) | 0);
  h = mix((h + Math.imul(use + 1, 0x7f4a7c15)) | 0);
  return h / 4294967296;
}

/** 有状态随机（mulberry32），用来生成噪声、混响脉冲等长数据。 */
export function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 按权重挑一个下标；r 取 [0,1)。权重全为 0 时返回 0。 */
export function pickWeighted(weights: readonly number[], r: number): number {
  let total = 0;
  for (const w of weights) total += w;
  if (total <= 0) return 0;
  let x = r * total;
  for (let i = 0; i < weights.length; i++) {
    x -= weights[i];
    if (x < 0) return i;
  }
  return weights.length - 1;
}

const SEED_A = ['晨', '夜', '雨', '月', '云', '苔', '露', '风', '雪', '星', '霜', '雾'];
const SEED_B = ['兰', '萤', '竹', '荷', '蕨', '藤', '菊', '梅', '莲', '桂', '萍', '樱'];

/** 随手摘一个好记的种子名，例如“雨荷-4821”。 */
export function randomSeedName(random: () => number = Math.random): string {
  const pick = (list: string[]) => list[Math.floor(random() * list.length)];
  return `${pick(SEED_A)}${pick(SEED_B)}-${1000 + Math.floor(random() * 9000)}`;
}
