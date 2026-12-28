/** 开箱即听的预设。只写参数与接线，位置由自动布局算出。 */
import type { Params } from './modules';
import { addMod, applyScene, autoLayout, connect, emptyProject, renameMod, setParam, type Project } from './project';

export interface Recipe {
  id: string;
  title: string;
  desc: string;
  bpm: number;
  swing?: number;
  root: number;
  scale: string;
  seed: string;
  /** 主输出音量，用来拉齐各预设的响度 */
  level?: number;
  /** 名称: [类型, 参数]；名称用于接线，也显示在卡片上 */
  mods: Record<string, [string, Params?]>;
  /** "a > b.口"；省略端口时用该模块第一个口 */
  wires: string[];
  /** 场景：小节数、相对基础参数的改动、渐变小节数 */
  scenes?: [number, Record<string, Params>, number?][];
}

/** 步长下标，对应 modules.ts 的 RATES */
const R = { s16: 2, e8t: 3, e8: 4, q: 5, half: 6, bar: 7, bar2: 8, bar4: 9 };

const RECIPES: readonly Recipe[] = [
  {
    id: 'ambient', title: '氛围 · 晨雾', desc: '缓慢呼吸的和弦，雾里偶尔传来几声钟', bpm: 60, root: 2, scale: 'lydian', seed: '晨雾-2046',
    mods: {
      和弦: ['chord', { rate: R.bar2, voices: 3, oct: -1, open: 1, loop: 0, gate: 90 }],
      低: ['osc', { wave: 1, mode: 1, voice: 1, oct: -1, glide: 0.4, level: 75 }],
      中: ['osc', { wave: 2, mode: 1, voice: 2, detune: -7, glide: 0.5, level: 50 }],
      高: ['osc', { wave: 2, mode: 1, voice: 3, detune: 8, glide: 0.6, level: 45 }],
      呼吸: ['env', { a: 2.6, d: 2, s: 75, r: 4 }],
      门: ['vca', { level: 85 }],
      雾: ['filter', { type: 0, cutoff: 620, q: 1, depth: 14 }],
      风: ['lfo', { wave: 5, rate: 0.16, depth: 90 }],
      钟声: ['markov', { style: 1, rate: R.q, density: 34, range: 10, oct: 1, phrase: 0, accent: 60 }],
      钟: ['fm', { ratio: 3.51, index: 1.6, decay: 4.5, attack: 0.004, level: 34 }],
      回声: ['delay', { time: 6, feedback: 55, mix: 45, tone: 2600 }],
      混合: ['mixer', { l1: 95, l2: 70, l3: 16, l4: 0 }],
      气息: ['noise', { color: 2, level: 60 }],
      山谷: ['reverb', { size: 7, damp: 55, mix: 52 }],
    },
    wires: ['和弦 > 低', '和弦 > 中', '和弦 > 高', '和弦 > 呼吸', '低 > 雾', '中 > 雾', '高 > 雾', '风 > 雾.cv', '雾 > 门', '呼吸 > 门.cv', '门 > 混合.in1',
      '钟声 > 钟', '钟 > 回声', '回声 > 混合.in2', '气息 > 混合.in3', '混合 > 山谷', '山谷 > out'],
  },
  {
    id: 'lofi', title: 'Lo-fi · 深夜书桌', desc: '懒洋洋的鼓点、旧电钢琴和唱片爆豆声', bpm: 76, swing: 0.42, root: 3, scale: 'dorian', seed: '夜桂-1994',
    mods: {
      和弦: ['chord', { rate: R.bar, voices: 4, oct: -1, open: 1, loop: 4, gate: 90 }],
      电钢: ['fm', { ratio: 1, index: 1.4, attack: 0.006, decay: 3.4, level: 66 }],
      小颤: ['lfo', { wave: 0, rate: 4.2, depth: 30 }],
      摇摆: ['pan', { pan: 0, depth: 70 }],
      旋律: ['markov', { style: 0, rate: R.e8, density: 42, range: 8, oct: 0, phrase: 16, mutate: 22, accent: 50 }],
      吉他: ['pluck', { bright: 34, decay: 1.6, level: 58 }],
      回声: ['delay', { time: 4, feedback: 32, mix: 26, tone: 1800 }],
      低音句: ['prob', { prob: [100, 0, 0, 35, 0, 0, 70, 0, 85, 0, 0, 30, 0, 50, 0, 0], deg: [0, 0, 0, 0, 0, 0, 4, 0, 0, 0, 0, 2, 0, 4, 0, 0], oct: -2, drift: 6, gate: 1.8 }],
      贝斯: ['osc', { wave: 1, release: 0.18, level: 95 }],
      底鼓谱: ['prob', { prob: [100, 0, 0, 0, 0, 0, 25, 60, 0, 0, 100, 0, 0, 20, 0, 0], drift: 0, accent: 20 }],
      底鼓: ['drum', { kind: 0, decay: 0.8, level: 82 }],
      军鼓谱: ['euclid', { steps: 16, hits: 2, rotate: 4, accent: 15 }],
      军鼓: ['drum', { kind: 1, tune: -3, level: 46 }],
      踩镲谱: ['prob', { prob: [95, 15, 85, 25, 95, 10, 85, 40, 95, 15, 85, 25, 95, 20, 80, 55], drift: 0, accent: 75 }],
      踩镲: ['drum', { kind: 2, tune: -2, level: 44 }],
      爆豆: ['noise', { color: 3, level: 9 }],
      乐器: ['mixer', { l1: 80, l2: 75, l3: 88, l4: 100 }],
      鼓组: ['mixer', { l1: 95, l2: 85, l3: 80, l4: 0 }],
      旧采样器: ['crush', { bits: 9.5, down: 3, mix: 45 }],
      磁带: ['filter', { type: 0, cutoff: 4200, q: 0.5 }],
      房间: ['reverb', { size: 1.1, damp: 70, mix: 16 }],
    },
    wires: ['和弦 > 电钢', '电钢 > 摇摆', '小颤 > 摇摆.cv', '摇摆 > 乐器.in1', '旋律 > 吉他', '吉他 > 回声', '回声 > 乐器.in2', '低音句 > 贝斯', '贝斯 > 乐器.in3', '爆豆 > 乐器.in4',
      '底鼓谱 > 底鼓', '军鼓谱 > 军鼓', '踩镲谱 > 踩镲', '底鼓 > 鼓组.in1', '军鼓 > 鼓组.in2', '踩镲 > 鼓组.in3', '鼓组 > 旧采样器', '乐器 > 旧采样器', '旧采样器 > 磁带', '磁带 > 房间', '房间 > out'],
  },
  {
    id: 'techno', title: 'Techno · 地下温室', desc: '四拍底鼓推着酸性贝斯，四个场景自动轮换', bpm: 128, root: 9, scale: 'minor', seed: '夜萤-0303',
    mods: {
      底鼓谱: ['euclid', { steps: 16, hits: 4, rotate: 0, accent: 0 }],
      底鼓: ['drum', { kind: 0, decay: 0.9, level: 88 }],
      镲谱: ['euclid', { steps: 16, hits: 4, rotate: 2, accent: 10 }],
      开镲: ['drum', { kind: 3, decay: 0.6, level: 42 }],
      沙谱: ['prob', { prob: [70, 90, 60, 95, 70, 90, 60, 95, 70, 90, 60, 95, 70, 90, 80, 100], drift: 0, accent: 80 }],
      沙锤: ['drum', { kind: 6, level: 34 }],
      拍手谱: ['euclid', { steps: 16, hits: 2, rotate: 4, accent: 0 }],
      拍手: ['drum', { kind: 4, level: 44 }],
      酸句: ['prob', { prob: [100, 40, 75, 90, 20, 100, 45, 80, 95, 30, 70, 100, 25, 85, 60, 90], deg: [0, 0, 7, 0, 2, 0, 3, 7, 0, 0, 4, 0, 2, 7, 3, 1], oct: -2, drift: 14, gate: 0.7, accent: 60 }],
      锯齿: ['osc', { wave: 2, mode: 1, glide: 0.04, level: 90 }],
      弹跳: ['env', { a: 0.003, d: 0.16, s: 12, r: 0.12 }],
      酸: ['filter', { type: 0, cutoff: 260, q: 13, depth: 34 }],
      门: ['vca', { level: 80 }],
      咆哮: ['drive', { amount: 38, tone: 5200, mix: 90 }],
      和弦: ['chord', { rate: R.bar2, voices: 3, oct: 0, open: 0, loop: 2 }],
      琶音: ['arp', { rate: R.s16, mode: 3, octaves: 2, density: 38, gate: 0.4 }],
      刺: ['fm', { ratio: 2, index: 2.2, decay: 0.35, level: 36 }],
      回声: ['delay', { time: 4, feedback: 58, mix: 48, tone: 3000 }],
      鼓组: ['mixer', { l1: 100, l2: 80, l3: 80, l4: 85 }],
      空间: ['reverb', { size: 2.2, damp: 50, mix: 24 }],
    },
    wires: ['底鼓谱 > 底鼓', '镲谱 > 开镲', '沙谱 > 沙锤', '拍手谱 > 拍手', '底鼓 > 鼓组.in1', '开镲 > 鼓组.in2', '沙锤 > 鼓组.in3', '拍手 > 鼓组.in4', '鼓组 > out',
      '酸句 > 锯齿', '酸句 > 弹跳', '锯齿 > 酸', '弹跳 > 酸.cv', '酸 > 门', '弹跳 > 门.cv', '门 > 咆哮', '咆哮 > out',
      '和弦 > 琶音', '琶音 > 刺', '刺 > 回声', '回声 > 空间', '空间 > out'],
    scenes: [
      [4, { 镲谱: { prob: 0 }, 拍手谱: { prob: 0 }, 酸: { cutoff: 140, depth: 20 }, 琶音: { density: 14 } }],
      [8, {}, 4],
      [4, { 底鼓谱: { prob: 0 }, 拍手谱: { prob: 0 }, 酸: { cutoff: 420, depth: 12 }, 琶音: { density: 78 }, 回声: { feedback: 72 } }],
      [8, { 酸: { cutoff: 480, depth: 42 }, 琶音: { density: 52 }, 咆哮: { amount: 52 } }],
    ],
  },
  {
    id: 'musicbox', title: '八音盒 · 阁楼', desc: '上紧发条，小小的金属齿轮开始转动', bpm: 92, root: 5, scale: 'major', seed: '雪樱-1888',
    mods: {
      旋律: ['markov', { style: 0, rate: R.e8, density: 72, range: 9, oct: 1, phrase: 16, mutate: 12, accent: 40 }],
      梳齿: ['fm', { ratio: 5.42, index: 0.7, attack: 0.001, decay: 1.7, level: 66 }],
      和弦: ['chord', { rate: R.bar, voices: 3, oct: 0, open: 0, loop: 4 }],
      滚筒: ['arp', { rate: R.e8, mode: 2, octaves: 1, density: 88, accent: 35 }],
      低齿: ['fm', { ratio: 4, index: 0.5, attack: 0.001, decay: 1.5, level: 44 }],
      发条: ['prob', { prob: [60, 0, 35, 0, 60, 0, 35, 0, 60, 0, 35, 0, 60, 0, 35, 20], drift: 0, accent: 70 }],
      咔嗒: ['drum', { kind: 5, tune: 9, decay: 0.35, level: 9 }],
      混合: ['mixer', { l1: 90, l2: 80, l3: 60, l4: 0 }],
      回声: ['delay', { time: 4, feedback: 24, mix: 18, tone: 5000 }],
      木匣: ['reverb', { size: 2.4, damp: 30, mix: 32 }],
    },
    wires: ['旋律 > 梳齿', '和弦 > 滚筒', '滚筒 > 低齿', '发条 > 咔嗒', '梳齿 > 混合.in1', '低齿 > 混合.in2', '咔嗒 > 混合.in3', '混合 > 回声', '回声 > 木匣', '木匣 > out'],
  },
  {
    id: 'rain', title: '雨夜 · 都节', desc: '屋檐下听雨，远处有人拨着筝', bpm: 54, root: 4, scale: 'miyako', seed: '雨竹-0721', level: 135,
    mods: {
      雨点: ['noise', { color: 3, level: 62 }],
      雨幕: ['noise', { color: 1, level: 55 }],
      窗: ['filter', { type: 0, cutoff: 900, q: 0, depth: 18 }],
      阵风: ['lfo', { wave: 5, rate: 0.12, depth: 100 }],
      雨: ['mixer', { l1: 60, l2: 45, l3: 0, l4: 0 }],
      指: ['markov', { style: 2, rate: R.q, density: 50, range: 9, oct: 0, phrase: 8, mutate: 38, accent: 55 }],
      筝: ['pluck', { bright: 58, decay: 4, level: 85 }],
      应答: ['shift', { deg: 0, oct: -1, pass: 28, double: 0 }],
      低弦: ['pluck', { bright: 30, decay: 5, level: 70 }],
      云: ['grain', { pitch: 1, size: 0.32, density: 9, spread: 2.2, mix: 42 }],
      远雷: ['osc', { wave: 1, mode: 1, oct: -2, level: 34 }],
      雷门: ['vca', { level: 65 }],
      雷涌: ['lfo', { wave: 5, polar: 1, rate: 0.09, depth: 80 }],
      屋檐: ['reverb', { size: 5.5, damp: 60, mix: 40 }],
    },
    wires: ['雨点 > 雨.in1', '雨幕 > 窗', '阵风 > 窗.cv', '窗 > 雨.in2', '雨 > out', '指 > 筝', '指 > 应答', '应答 > 低弦', '筝 > 云', '低弦 > 云', '云 > 屋檐', '远雷 > 雷门', '雷涌 > 雷门.cv', '雷门 > 屋檐', '屋檐 > out'],
  },
  {
    id: 'pentatonic', title: '五声 · 竹林', desc: '笛子与古筝一问一答，木鱼敲着欧几里得节奏', bpm: 84, root: 7, scale: 'zhi', seed: '风竹-0618', level: 140,
    mods: {
      筝谱: ['markov', { style: 2, rate: R.e8, density: 66, range: 10, oct: 0, phrase: 16, mutate: 20, accent: 45 }],
      古筝: ['pluck', { bright: 70, decay: 2.8, level: 78 }],
      笛谱: ['markov', { style: 0, rate: R.half, density: 72, range: 7, oct: 1, phrase: 8, mutate: 30, gate: 0.85, accent: 25 }],
      竹笛: ['osc', { wave: 1, mode: 1, glide: 0.07, fmDepth: 0.35, level: 62 }],
      颤音: ['lfo', { wave: 0, rate: 5.2, depth: 60 }],
      气: ['env', { a: 0.14, d: 0.4, s: 72, r: 0.45 }],
      笛门: ['vca', { level: 58 }],
      低音谱: ['euclid', { steps: 16, hits: 3, rotate: 0, oct: -2, prob: 92, rate: R.s16, gate: 2 }],
      低筝: ['pluck', { bright: 36, decay: 2.4, level: 82 }],
      木鱼谱: ['euclid', { steps: 16, hits: 5, rotate: 2, prob: 88, accent: 60 }],
      木鱼: ['drum', { kind: 5, tune: -4, level: 34 }],
      沙谱: ['euclid', { steps: 12, hits: 7, prob: 70, accent: 70 }],
      沙锤: ['drum', { kind: 6, level: 20 }],
      打击: ['mixer', { l1: 90, l2: 80, l3: 0, l4: 0 }],
      合奏: ['mixer', { l1: 88, l2: 72, l3: 90, l4: 80 }],
      回声: ['delay', { time: 4, feedback: 30, mix: 20, tone: 3200 }],
      竹林: ['reverb', { size: 3, damp: 45, mix: 30 }],
    },
    wires: ['筝谱 > 古筝', '古筝 > 合奏.in1', '笛谱 > 竹笛', '笛谱 > 气', '颤音 > 竹笛.fm', '竹笛 > 笛门', '气 > 笛门.cv', '笛门 > 合奏.in2', '低音谱 > 低筝', '低筝 > 合奏.in3',
      '木鱼谱 > 木鱼', '沙谱 > 沙锤', '木鱼 > 打击.in1', '沙锤 > 打击.in2', '打击 > 合奏.in4', '合奏 > 回声', '回声 > 竹林', '竹林 > out'],
  },
  {
    id: 'poem', title: '诗 · 静夜思', desc: '把一首唐诗唱出来；换成你自己的句子试试', bpm: 72, root: 0, scale: 'yu', seed: '月莲-0815',
    mods: {
      诗句: ['text', { text: '床前明月光，疑是地上霜。举头望明月，低头思故乡。', rate: R.e8, range: 8, oct: 0 }],
      琴: ['pluck', { bright: 50, decay: 3.2, level: 80 }],
      影子: ['shift', { deg: 2, oct: 1, pass: 34, double: 0 }],
      铃: ['fm', { ratio: 3, index: 0.9, decay: 2.6, level: 30 }],
      和弦: ['chord', { rate: R.bar2, voices: 3, oct: -1, open: 1, loop: 4 }],
      底: ['osc', { wave: 1, voice: 1, oct: -1, release: 2.2, level: 48 }],
      五度: ['osc', { wave: 0, voice: 2, release: 2.2, level: 40 }],
      回声: ['delay', { time: 5, feedback: 42, mix: 28, tone: 2800 }],
      月色: ['reverb', { size: 5, damp: 50, mix: 42 }],
    },
    wires: ['诗句 > 琴', '诗句 > 影子', '影子 > 铃', '和弦 > 底', '和弦 > 五度', '琴 > 回声', '铃 > 回声', '回声 > 月色', '底 > 月色', '五度 > 月色', '月色 > out'],
  },
  {
    id: 'cells', title: '生态 · 琉球浅海', desc: '元胞自动机在琉球音阶里繁殖，像珊瑚生长', bpm: 104, root: 5, scale: 'ryukyu', seed: '露萍-0090', level: 100,
    mods: {
      珊瑚: ['cell', { rule: 90, width: 16, reset: 8, range: 9, oct: 0, density: 78 }],
      三线: ['pluck', { bright: 80, decay: 1.2, level: 70 }],
      水母: ['cell', { rule: 30, width: 12, reset: 16, rate: R.e8, range: 7, oct: 1, density: 55, poly: 2 }],
      泡泡: ['fm', { ratio: 2, index: 1.1, decay: 0.9, level: 34 }],
      潮: ['noise', { color: 1, level: 60 }],
      浪: ['filter', { type: 0, cutoff: 500, q: 0, depth: 26 }],
      潮汐: ['lfo', { wave: 0, rate: 0.11, depth: 100 }],
      底谱: ['euclid', { steps: 16, hits: 3, oct: -2, gate: 2.4, accent: 20 }],
      底音: ['osc', { wave: 1, release: 0.4, level: 80 }],
      回声: ['delay', { time: 4, feedback: 44, mix: 32, tone: 4200 }],
      混合: ['mixer', { l1: 85, l2: 70, l3: 26, l4: 72 }],
      海: ['reverb', { size: 3.6, damp: 40, mix: 30 }],
    },
    wires: ['珊瑚 > 三线', '三线 > 混合.in1', '水母 > 泡泡', '泡泡 > 回声', '回声 > 混合.in2', '潮 > 浪', '潮汐 > 浪.cv', '浪 > 混合.in3', '底谱 > 底音', '底音 > 混合.in4', '混合 > 海', '海 > out'],
  },
];

export function buildRecipe(r: Recipe): Project {
  let p: Project = { ...emptyProject(), name: r.title, bpm: r.bpm, swing: r.swing ?? 0, root: r.root, scale: r.scale, seed: r.seed };
  if (r.level) p = setParam(p, 'out1', 'level', r.level);
  const ids: Record<string, string> = { out: 'out1' };
  for (const [name, [type, params]] of Object.entries(r.mods)) {
    const added = addMod(p, type, 0, 0, params)!;
    p = renameMod(added.project, added.id, name);
    ids[name] = added.id;
  }
  for (const w of r.wires) {
    const [a, b] = w.split(' > ');
    const [to, port] = b.split('.');
    const src = p.mods.find((m) => m.id === ids[a]);
    const dst = p.mods.find((m) => m.id === ids[to]);
    if (!src || !dst) throw new Error(`预设 ${r.id} 接线有误：${w}`);
    const isNote = NOTE_TYPES.has(src.type);
    const res = connect(p, src.id, isNote ? 'note' : 'out', dst.id, port ?? (isNote ? 'note' : 'in'));
    if (res.error) throw new Error(`预设 ${r.id} 接线有误：${w}：${res.error}`);
    p = res.project;
  }
  if (r.scenes) {
    const scenes = p.scenes.map((_, i) => {
      const s = r.scenes![i];
      if (!s) return null;
      const changes = new Map(Object.entries(s[1]).map(([name, v]) => [ids[name], v]));
      return { bars: s[0], ...(s[2] && { fade: s[2] }), params: Object.fromEntries(p.mods.map((m) => [m.id, { ...m.params, ...changes.get(m.id) }])) };
    });
    p = applyScene({ ...p, scenes, arrange: true }, 0);
  }
  return autoLayout(p);
}
const NOTE_TYPES = new Set(['prob', 'euclid', 'markov', 'chord', 'cell', 'text', 'draw', 'keys', 'arp', 'shift']);

export const PRESETS = RECIPES.map((r) => ({ id: r.id, title: r.title, desc: r.desc, make: () => buildRecipe(r) }));
