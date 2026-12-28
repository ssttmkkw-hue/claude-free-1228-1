/** 乐理：音阶、音级与 MIDI 音高互转。全部为纯函数。 */

export interface Scale {
  id: string;
  name: string;
  group: '五声' | '日本' | '七声' | '其他';
  steps: readonly number[];
}

export const SCALES: readonly Scale[] = [
  { id: 'gong', name: '宫调五声', group: '五声', steps: [0, 2, 4, 7, 9] },
  { id: 'shang', name: '商调五声', group: '五声', steps: [0, 2, 5, 7, 10] },
  { id: 'jue', name: '角调五声', group: '五声', steps: [0, 3, 5, 8, 10] },
  { id: 'zhi', name: '徵调五声', group: '五声', steps: [0, 2, 5, 7, 9] },
  { id: 'yu', name: '羽调五声', group: '五声', steps: [0, 3, 5, 7, 10] },
  { id: 'miyako', name: '日本都节', group: '日本', steps: [0, 1, 5, 7, 8] },
  { id: 'ryukyu', name: '琉球音阶', group: '日本', steps: [0, 4, 5, 7, 11] },
  { id: 'major', name: '自然大调', group: '七声', steps: [0, 2, 4, 5, 7, 9, 11] },
  { id: 'minor', name: '自然小调', group: '七声', steps: [0, 2, 3, 5, 7, 8, 10] },
  { id: 'dorian', name: '多利亚', group: '七声', steps: [0, 2, 3, 5, 7, 9, 10] },
  { id: 'lydian', name: '利底亚', group: '七声', steps: [0, 2, 4, 6, 7, 9, 11] },
  { id: 'mixo', name: '混合利底亚', group: '七声', steps: [0, 2, 4, 5, 7, 9, 10] },
  { id: 'harmonic', name: '和声小调', group: '七声', steps: [0, 2, 3, 5, 7, 8, 11] },
  { id: 'blues', name: '布鲁斯', group: '其他', steps: [0, 3, 5, 6, 7, 10] },
  { id: 'whole', name: '全音阶', group: '其他', steps: [0, 2, 4, 6, 8, 10] },
];

export const NOTE_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'] as const;

export function getScale(id: string): Scale {
  return SCALES.find((s) => s.id === id) ?? SCALES[0];
}

const mod = (a: number, b: number) => ((a % b) + b) % b;

/** 音级（可为负，可超过一个八度）转 MIDI。octave=0 时主音落在 C4 一带。 */
export function degreeToMidi(degree: number, root: number, scale: Scale, octave = 0): number {
  const n = scale.steps.length;
  const d = Math.round(degree);
  return 60 + root + 12 * (octave + Math.floor(d / n)) + scale.steps[mod(d, n)];
}

/** 找到离 midi 最近的音级；距离相同时取较低的。 */
export function midiToDegree(midi: number, root: number, scale: Scale): number {
  const n = scale.steps.length;
  const rel = midi - 60 - root;
  const oct = Math.floor(rel / 12);
  let best = 0;
  let bestDist = Infinity;
  for (let d = (oct - 1) * n; d <= (oct + 2) * n; d++) {
    const pitch = 12 * Math.floor(d / n) + scale.steps[mod(d, n)];
    const dist = Math.abs(pitch - rel);
    if (dist < bestDist) {
      best = d;
      bestDist = dist;
    }
  }
  return best;
}

export function quantize(midi: number, root: number, scale: Scale): number {
  return degreeToMidi(midiToDegree(midi, root, scale), root, scale);
}

export function inScale(midi: number, root: number, scale: Scale): boolean {
  return scale.steps.includes(mod(midi - root, 12));
}

export const midiToFreq = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

export const midiName = (midi: number) => `${NOTE_NAMES[mod(Math.round(midi), 12)]}${Math.floor(Math.round(midi) / 12) - 1}`;

/**
 * 各音级的稳定度：主音最稳，五度次之，三度再次。
 * 旋律和和声游走时借它“往家里靠”，不用懂乐理也不会跑偏。
 */
export function stability(degree: number, scale: Scale): number {
  const pc = scale.steps[mod(degree, scale.steps.length)];
  if (pc === 0) return 1.6;
  if (pc === 7) return 1.35;
  if (pc === 3 || pc === 4) return 1.15;
  if (pc === 1 || pc === 6 || pc === 11) return 0.6;
  return 0.9;
}
