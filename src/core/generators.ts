/** 生成式算法：欧几里得节奏、马尔可夫旋律、和声游走。全部为纯函数。 */
import { pickWeighted } from './rng';
import { stability, type Scale } from './theory';

/** 欧几里得节奏：把 hits 个重音尽量均匀地撒进 steps 步里，再整体旋转。 */
export function euclid(steps: number, hits: number, rotate = 0): boolean[] {
  const n = Math.max(1, Math.round(steps));
  const k = Math.max(0, Math.min(n, Math.round(hits)));
  const r = ((Math.round(rotate) % n) + n) % n;
  return Array.from({ length: n }, (_, i) => (((i - r + n) % n) * k) % n < k);
}

export const MARKOV_STYLES = [
  { name: '溪流（级进）', leaps: [0.5, 3.2, 1.6, 0.5, 0.2, 0.1], bias: 0 },
  { name: '蝴蝶（跳跃）', leaps: [0.15, 0.8, 1.5, 1.8, 1.6, 1.2], bias: 0 },
  { name: '山歌（四五度）', leaps: [0.7, 1.8, 1.5, 1.5, 0.6, 0.9], bias: 0.1 },
  { name: '落叶（下行）', leaps: [0.35, 2.6, 1.3, 0.5, 0.3, 0.6], bias: -0.55 },
  { name: '冥想（重复）', leaps: [3.0, 2.0, 0.7, 0.25, 0.1, 0.05], bias: 0 },
] as const;

/**
 * 构造转移矩阵：matrix[i][j] 是从第 i 级走到第 j 级的概率。
 * 概率 = 音程偏好 × 目标音稳定度 × 上下行倾向；每行之和为 1。
 */
export function markovMatrix(style: number, size: number, scale: Scale): number[][] {
  const s = MARKOV_STYLES[style] ?? MARKOV_STYLES[0];
  const n = Math.max(2, Math.round(size));
  return Array.from({ length: n }, (_, i) => {
    const row = Array.from({ length: n }, (_, j) => {
      const dist = Math.abs(j - i);
      const leap = dist < s.leaps.length ? s.leaps[dist] : 0.03;
      const dir = j === i ? 1 : 1 + s.bias * Math.sign(j - i);
      return leap * dir * stability(j, scale);
    });
    const total = row.reduce((a, b) => a + b, 0);
    return row.map((w) => w / total);
  });
}

/** 和声根音游走：偏爱四五度和三度进行。返回新的根音音级，范围 [0, 音阶长度)。 */
export function nextChordRoot(current: number, scale: Scale, r: number): number {
  const n = scale.steps.length;
  const from = scale.steps[current % n];
  const weights = scale.steps.map((pc, d) => {
    if (d === current % n) return 0.15;
    const interval = (pc - from + 12) % 12;
    const move = interval === 5 || interval === 7 ? 2.2 : interval === 3 || interval === 4 || interval === 8 || interval === 9 ? 1.4 : 0.8;
    return move * stability(d, scale);
  });
  return pickWeighted(weights, r);
}

/** 从根音叠出和弦音级；七声音阶按三度叠，五声音阶叠出更开阔的四五度。 */
export function chordDegrees(rootDegree: number, scale: Scale, voices: number, open: boolean): number[] {
  const seventh = scale.steps.length >= 7;
  const stack = seventh ? [0, 2, 4, 6] : [0, 2, 3, 6];
  const notes = stack.slice(0, Math.max(1, Math.min(4, Math.round(voices)))).map((d) => rootDegree + d);
  if (open && notes.length > 1) notes[1] += scale.steps.length;
  return notes.sort((a, b) => a - b);
}

/** 一维元胞自动机的下一代（环形边界）。rule 为 0–255 的 Wolfram 编号。 */
export function nextGeneration(cells: readonly number[], rule: number): number[] {
  const n = cells.length;
  return cells.map((c, i) => {
    const pattern = (cells[(i - 1 + n) % n] << 2) | (c << 1) | cells[(i + 1) % n];
    return (rule >> pattern) & 1;
  });
}

/**
 * 把文字翻译成旋律：每个字符给出一个音级，标点和空白是休止（null）。
 * 相邻字符编码差距决定走向，因此同一句话永远唱出同一段旋律。
 */
export function textToDegrees(text: string, range: number): (number | null)[] {
  const span = Math.max(1, Math.round(range));
  const out: (number | null)[] = [];
  let pos = 0;
  let prev = 0;
  for (const ch of text) {
    if (/[\s\p{P}\p{S}]/u.test(ch)) {
      if (out.length) out.push(null);
      continue;
    }
    const code = ch.codePointAt(0)!;
    const move = ((code * 7 + prev) % 7) - 3;
    pos += move;
    // 碰到边界就折返，保持在音域内
    if (pos < 0) pos = Math.min(span, -pos);
    if (pos > span) pos = Math.max(0, 2 * span - pos);
    out.push(pos);
    prev = code % 7;
  }
  return out;
}

/**
 * 把一张缩小后的灰度图（按行排列，第 0 行在最上）变成画布图案。
 * 只留下与整体明暗反差最大的格子，每列最多 perCol 个音；平淡的列就是休止。
 */
export function imageToGrid(luma: readonly number[], cols: number, rows: number, perCol = 2): number[] {
  const mean = luma.reduce((a, b) => a + b, 0) / luma.length;
  const spread = Math.sqrt(luma.reduce((a, b) => a + (b - mean) ** 2, 0) / luma.length);
  return Array.from({ length: cols }, (_, x) => {
    const cells = Array.from({ length: rows }, (_, y) => ({ row: rows - 1 - y, diff: Math.abs(luma[y * cols + x] - mean) }));
    return cells
      .filter((c) => c.diff > Math.max(4, spread * 0.9))
      .sort((a, b) => b.diff - a.diff)
      .slice(0, perCol)
      .reduce((bits, c) => bits | (1 << c.row), 0);
  });
}
