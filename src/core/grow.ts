/** 随机长出一座花园：先定气质，再按“旋律、和声、低音、节奏、环境”逐层挑选搭配。同名必同貌。 */
import type { Params } from './modules';
import { buildRecipe, type Recipe } from './presets';
import type { Project } from './project';
import { createRng, hashString } from './rng';

type Mood = '静' | '行' | '舞';

export function growRecipe(name: string): Recipe {
  const rng = createRng(hashString(`花园/${name}`));
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rng() * list.length)];
  const range = (a: number, b: number) => a + rng() * (b - a);
  const int = (a: number, b: number) => Math.round(range(a, b)) || 0; // 避免出现 -0
  const chance = (p: number) => rng() < p;

  const mood = pick<Mood>(['静', '静', '行', '行', '舞']);
  const [slow, fast] = { 静: [48, 72], 行: [74, 104], 舞: [108, 132] }[mood];
  const bpm = int(slow, fast);
  const scale = pick(mood === '舞' ? ['minor', 'dorian', 'yu', 'miyako', 'harmonic'] : ['gong', 'shang', 'zhi', 'yu', 'miyako', 'ryukyu', 'major', 'dorian', 'lydian', 'minor']);
  const mods: Recipe['mods'] = {};
  const wires: string[] = [];
  const mix: string[] = [];
  const add = (key: string, type: string, params: Params = {}) => {
    mods[key] = [type, params];
    return key;
  };
  const wire = (a: string, b: string) => wires.push(`${a} > ${b}`);

  // ── 和声 ──
  const chord = add('和弦', 'chord', { rate: mood === '静' ? 8 : pick([7, 8]), voices: pick([3, 3, 4]), oct: -1, open: chance(0.6) ? 1 : 0, loop: pick([0, 4, 4, 8]), gate: int(80, 98) });
  let harmony: string;
  if (chance(0.55)) {
    // 铺底：两个振荡器各唱一个声部
    const release = range(0.8, mood === '静' ? 4 : 1.6);
    const wave = pick([0, 1, 1, 2]);
    const veil = add('纱', 'filter', { type: 0, cutoff: int(500, 1500), q: range(0, 3), depth: int(6, 20) });
    for (const [i, key] of ['低声部', '高声部'].entries()) {
      add(key, 'osc', { wave, voice: i + 2, detune: i ? 6 : -6, glide: range(0, 0.4), release, level: wave === 2 ? 48 : 58 });
      wire(chord, key);
      wire(key, veil);
    }
    add('微风', 'lfo', { wave: pick([0, 1, 5]), rate: range(0.05, 0.3), depth: int(50, 100) });
    wire('微风', `${veil}.cv`);
    harmony = veil;
  } else {
    const arp = add('琶音', 'arp', { rate: mood === '静' ? 4 : pick([2, 4]), mode: int(0, 3), octaves: int(1, 2), density: int(50, 95), accent: 35 });
    wire(chord, arp);
    harmony = chance(0.5)
      ? add('铃', 'fm', { ratio: pick([1, 2, 3, 3.51, 4, 5.4]), index: range(0.5, 2), decay: range(0.5, 2.4), level: 38 })
      : add('竖琴', 'pluck', { bright: int(30, 70), decay: range(0.8, 3), level: 60 });
    wire(arp, harmony);
  }
  mix.push(harmony);

  // ── 旋律 ──
  const oct = chance(0.35) ? 1 : 0;
  const rate = mood === '静' ? pick([4, 5]) : pick([2, 4, 4]);
  const tune = pick(['markov', 'markov', 'markov', 'cell', 'prob']);
  const density = int(rate === 2 ? 35 : 45, rate === 2 ? 60 : 80);
  const line = tune === 'markov'
    ? add('歌', 'markov', { style: int(0, 4), rate, density, range: int(6, 11), oct, phrase: pick([0, 8, 16, 16, 32]), mutate: int(8, 35), accent: int(25, 60) })
    : tune === 'cell'
      ? add('苔', 'cell', { rate, rule: pick([30, 45, 54, 73, 90, 105, 110, 150]), width: pick([8, 12, 16]), reset: pick([4, 8, 16]), range: int(6, 11), oct, density })
      : add('步子', 'prob', { rate, prob: Array.from({ length: 16 }, (_, i) => (i % 4 === 0 ? int(60, 100) : chance(0.55) ? int(20, 85) : 0)), deg: Array.from({ length: 16 }, () => int(0, 8)), oct, drift: int(5, 40) });
  const voice = pick(['pluck', 'fm', 'osc'] as const);
  const singer = voice === 'pluck'
    ? add('弦', 'pluck', { bright: int(35, 85), decay: range(1, 4), level: 80 })
    : voice === 'fm'
      ? add('钟', 'fm', { ratio: pick([1, 2, 3, 3.5, 5.42, 7]), index: range(0.4, 2.2), decay: range(0.6, 3), level: 52 })
      : add('笛', 'osc', { wave: pick([0, 1, 3]), release: range(0.15, 0.9), glide: range(0, 0.12), level: 62 });
  wire(line, singer);
  let lead = singer;
  if (chance(0.8)) {
    lead = add('回声', 'delay', { time: pick([3, 4, 4, 5]), ping: 1, feedback: int(20, 58), mix: int(18, 42), tone: int(1500, 6000) });
    wire(singer, lead);
  } else if (chance(0.6)) {
    lead = add('云', 'grain', { pitch: pick([0, 1, 4]), size: range(0.08, 0.4), density: range(6, 22), spread: range(0.3, 2), mix: int(30, 60) });
    wire(singer, lead);
  }
  mix.push(lead);

  // ── 低音 ──
  if (mood !== '静' || chance(0.45)) {
    const beat = add('根步', 'euclid', { rate: 2, steps: 16, hits: mood === '静' ? 2 : int(3, 7), rotate: 0, deg: 0, oct: -2, gate: range(0.8, 2.5), prob: int(80, 100), accent: 30 });
    const bass = chance(0.6)
      ? add('低音', 'osc', { wave: 1, release: range(0.12, 0.5), level: 88 })
      : add('低弦', 'pluck', { bright: int(20, 45), decay: range(1, 2.6), level: 92 });
    wire(beat, bass);
    mix.push(bass);
  }

  // ── 节奏 ──
  const kit: [string, string, Params, Params][] = [];
  if (mood === '舞') {
    kit.push(['底鼓', '底鼓谱', { kind: 0, level: 84 }, { hits: 4, rotate: 0, accent: 0 }], ['拍手', '拍手谱', { kind: pick([1, 4]), level: 42 }, { hits: 2, rotate: 4, accent: 10 }],
      ['镲', '镲谱', { kind: pick([2, 3]), decay: range(0.5, 1), level: 38 }, { hits: pick([4, 7, 9, 11]), rotate: 2, accent: 50 }]);
  } else if (mood === '行' && chance(0.85)) {
    kit.push(['底鼓', '底鼓谱', { kind: 0, decay: range(0.6, 1), level: 70 }, { hits: int(2, 4), rotate: 0, prob: 95, accent: 20 }],
      ['轻击', '轻击谱', { kind: pick([1, 4, 5]), level: 32 }, { hits: 2, rotate: 4, prob: 95 }],
      ['沙沙', '沙沙谱', { kind: pick([2, 6]), level: 30 }, { hits: int(5, 12), rotate: int(0, 3), prob: int(70, 100), accent: 65 }]);
  } else if (chance(0.4)) {
    kit.push(['木鱼', '木鱼谱', { kind: 5, tune: int(-8, 4), level: 26 }, { hits: int(2, 5), steps: pick([12, 16, 20]), prob: 80, accent: 60 }]);
  }
  if (kit.length) {
    const bus = kit.length > 1 ? add('鼓组', 'mixer', { l1: 90, l2: 85, l3: 80, l4: 0 }) : null;
    kit.forEach(([drum, score, sound, seq], i) => {
      add(score, 'euclid', { rate: 2, steps: 16, ...seq });
      add(drum, 'drum', sound);
      wire(score, drum);
      if (bus) wire(drum, `${bus}.in${i + 1}`);
    });
    mix.push(bus ?? kit[0][0]);
  }

  // ── 环境 ──
  if (mix.length < 4 && chance(mood === '静' ? 0.8 : 0.35)) {
    const color = pick([1, 2, 3]);
    const air = add('天气', 'noise', { color, level: color === 3 ? 20 : 26 });
    if (color === 3) mix.push(air);
    else {
      const window = add('远近', 'filter', { type: 0, cutoff: int(300, 1100), q: 0, depth: int(10, 26) });
      add('阵风', 'lfo', { wave: 5, rate: range(0.06, 0.25), depth: 100 });
      wire(air, window);
      wire('阵风', `${window}.cv`);
      mix.push(window);
    }
  }

  // ── 汇合 ──
  const bus = add('合奏', 'mixer', Object.fromEntries([1, 2, 3, 4].map((i) => [`l${i}`, mix[i - 1] ? 85 : 0])));
  mix.forEach((m, i) => wire(m, `${bus}.in${i + 1}`));
  let tail = bus;
  if (chance(0.2)) {
    tail = add('旧磁带', 'crush', { bits: range(8, 11), down: int(2, 5), mix: int(25, 50) });
    wire(bus, tail);
  }
  const space = add('空间', 'reverb', { size: mood === '静' ? range(3, 7.5) : range(1, 3.2), damp: int(30, 70), mix: mood === '静' ? int(35, 55) : int(16, 30) });
  wire(tail, space);
  wire(space, 'out');
  return { id: 'grown', title: name.split('-')[0] + '花园', desc: '', bpm, swing: mood !== '静' && chance(0.35) ? range(0.15, 0.45) : 0, root: int(0, 11), scale, seed: name, level: 110, mods, wires };
}

export const growGarden = (name: string): Project => buildRecipe(growRecipe(name));
