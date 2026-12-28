/** 模块图鉴：每种模块的端口、参数和说明。界面、音频引擎和存档校验都以此为准。 */

export type Signal = 'audio' | 'cv' | 'note';
export type ParamValue = number | string | number[];
export type Params = Record<string, ParamValue>;

export interface PortDef {
  id: string;
  name: string;
  signal: Signal;
}

export interface KnobDef {
  kind: 'knob';
  id: string;
  name: string;
  min: number;
  max: number;
  def: number;
  /** 最小刻度；整数参数用 1 */
  step?: number;
  /** 对数手感，适合频率和时间 */
  log?: boolean;
  unit?: string;
  /** 场景渐变时不慢慢滑过去，而是直接换：步数、八度这类整数，以及重算代价很大的混响形状 */
  whole?: boolean;
}
export interface SelectDef {
  kind: 'select';
  id: string;
  name: string;
  options: readonly string[];
  def: number;
}
export interface StepsDef {
  kind: 'steps';
  id: string;
  name: string;
  min: number;
  max: number;
  def: readonly number[];
}
export interface TextDef {
  kind: 'text';
  id: string;
  name: string;
  def: string;
  maxLength: number;
}
export type ParamDef = KnobDef | SelectDef | StepsDef | TextDef;

export type Category = '音序' | '声源' | '调制' | '处理' | '输出';

export interface ModuleDef {
  type: string;
  name: string;
  category: Category;
  hint: string;
  petals: number;
  inputs: readonly PortDef[];
  outputs: readonly PortDef[];
  params: readonly ParamDef[];
  width?: number;
  /** 专用编辑区（步进格、圆环等）的高度 */
  extra?: number;
}

/** 音序步长，单位 tick（每四分音符 24）。 */
export const RATES = [
  { name: '1/32', ticks: 3 },
  { name: '1/16 三连', ticks: 4 },
  { name: '1/16', ticks: 6 },
  { name: '1/8 三连', ticks: 8 },
  { name: '1/8', ticks: 12 },
  { name: '1/4', ticks: 24 },
  { name: '1/2', ticks: 48 },
  { name: '1 小节', ticks: 96 },
  { name: '2 小节', ticks: 192 },
  { name: '4 小节', ticks: 384 },
] as const;
const RATE_NAMES = RATES.map((r) => r.name);

export const DELAY_TIMES = [
  { name: '1/32', beats: 0.125 },
  { name: '1/16', beats: 0.25 },
  { name: '1/8 三连', beats: 1 / 3 },
  { name: '1/8', beats: 0.5 },
  { name: '1/8 附点', beats: 0.75 },
  { name: '1/4', beats: 1 },
  { name: '1/4 附点', beats: 1.5 },
  { name: '1/2', beats: 2 },
] as const;

export const DRUMS = ['底鼓', '军鼓', '闭镲', '开镲', '拍手', '木鱼', '沙锤'] as const;

const knob = (id: string, name: string, min: number, max: number, def: number, more: Partial<KnobDef> = {}): KnobDef => ({
  kind: 'knob', id, name, min, max, def, ...more,
});
const pick = (id: string, name: string, options: readonly string[], def = 0): SelectDef => ({ kind: 'select', id, name, options, def });
const pct = (id: string, name: string, def: number, min = 0, max = 100) => knob(id, name, min, max, def, { step: 1, unit: '%' });
const int = (id: string, name: string, min: number, max: number, def: number, unit?: string) => knob(id, name, min, max, def, { step: 1, unit, whole: true });
const sec = (id: string, name: string, min: number, max: number, def: number) => knob(id, name, min, max, def, { log: true, unit: 's' });
const rate = (def: number) => pick('rate', '步长', RATE_NAMES, def);
const port = (id: string, name: string, signal: Signal): PortDef => ({ id, name, signal });

const NOTE_IN = port('note', '音符', 'note');
const NOTE_OUT = port('note', '音符', 'note');
const AUDIO_IN = port('in', '声音', 'audio');
const AUDIO_OUT = port('out', '声音', 'audio');

export const MODULES: readonly ModuleDef[] = [
  // ── 音序 ──
  {
    type: 'prob', name: '概率音序器', category: '音序', petals: 8, width: 384, extra: 156,
    hint: '16 步循环。每一步有自己的音高和发声概率，“漂移”让音高偶尔走神。',
    inputs: [], outputs: [NOTE_OUT],
    params: [
      { kind: 'steps', id: 'prob', name: '概率', min: 0, max: 100, def: [100, 0, 60, 0, 85, 0, 40, 20, 100, 0, 50, 0, 80, 0, 60, 30] },
      { kind: 'steps', id: 'deg', name: '音高', min: 0, max: 9, def: [0, 0, 2, 0, 3, 0, 4, 2, 5, 0, 3, 0, 2, 0, 1, 2] },
      rate(2), int('len', '步数', 1, 16, 16), int('oct', '八度', -3, 3, 0), pct('drift', '漂移', 10), knob('gate', '时值', 0.1, 4, 0.6, { unit: '步' }), pct('accent', '力度差', 30),
    ],
  },
  {
    type: 'euclid', name: '欧几里得节奏', category: '音序', petals: 5, extra: 124,
    hint: '把若干下敲击尽量均匀地撒进一圈。世界各地的传统节奏大多能用它拼出来。',
    inputs: [], outputs: [NOTE_OUT],
    params: [
      rate(2),
      int('steps', '步数', 2, 24, 16), int('hits', '敲击', 0, 24, 5), int('rotate', '旋转', 0, 23, 0), pct('prob', '概率', 100),
      int('deg', '音级', 0, 14, 0), int('oct', '八度', -3, 3, 0), knob('gate', '时值', 0.1, 4, 0.5, { unit: '步' }), pct('accent', '力度差', 30),
    ],
  },
  {
    type: 'markov', name: '马尔可夫旋律', category: '音序', petals: 6, extra: 74,
    hint: '每个音都由上一个音决定往哪走。会记住乐句并慢慢变异，像即兴演奏。',
    inputs: [], outputs: [NOTE_OUT],
    params: [
      pick('style', '性格', ['溪流', '蝴蝶', '山歌', '落叶', '冥想'], 0), rate(4),
      pct('density', '密度', 70), int('range', '音域', 2, 14, 9), int('oct', '八度', -3, 3, 0), knob('gate', '时值', 0.1, 8, 0.9, { unit: '步' }),
      int('phrase', '乐句', 0, 32, 16, '步'), pct('mutate', '变异', 15), pct('accent', '力度差', 35),
    ],
  },
  {
    type: 'chord', name: '和弦漫步', category: '音序', petals: 4,
    hint: '在当前音阶里自动走和弦。接多个振荡器时，用“声部”让每个唱不同的音。',
    inputs: [], outputs: [NOTE_OUT],
    params: [
      rate(7), pick('open', '排列', ['密集', '开放'], 1),
      int('voices', '声部数', 1, 4, 3), int('oct', '八度', -3, 3, -1), pct('gate', '时值', 95, 5, 100), int('loop', '循环', 0, 16, 4, '个'),
    ],
  },
  {
    type: 'cell', name: '元胞自动机', category: '音序', petals: 7, extra: 124,
    hint: '一排细胞按规则代代演化，活着的细胞唱歌。换个规则号就是另一种生态。',
    inputs: [], outputs: [NOTE_OUT],
    params: [
      rate(2),
      int('rule', '规则', 0, 255, 90), int('width', '宽度', 4, 16, 16), int('reset', '重生', 1, 32, 8, '代'), int('poly', '同时发声', 1, 4, 1),
      int('range', '音域', 2, 14, 9), int('oct', '八度', -3, 3, 0), knob('gate', '时值', 0.1, 4, 0.8, { unit: '步' }), pct('density', '密度', 90),
    ],
  },
  {
    type: 'text', name: '文字旋律', category: '音序', petals: 5, extra: 62,
    hint: '写一句话，它就把这句话唱出来。标点和空格是换气。',
    inputs: [], outputs: [NOTE_OUT],
    params: [
      { kind: 'text', id: 'text', name: '文字', def: '床前明月光，疑是地上霜。', maxLength: 200 },
      rate(4),
      int('range', '音域', 2, 14, 8), int('oct', '八度', -3, 3, 0), knob('gate', '时值', 0.1, 4, 0.9, { unit: '步' }), pct('density', '密度', 100),
    ],
  },
  {
    type: 'draw', name: '画布旋律', category: '音序', petals: 9, width: 384, extra: 176,
    hint: '在格子上画画，横向是时间，纵向是音高，画什么就唱什么。也可以从照片里取样。',
    inputs: [], outputs: [NOTE_OUT],
    params: [
      { kind: 'steps', id: 'grid', name: '图案', min: 0, max: 1023, def: [1, 2, 4, 8, 16, 32, 64, 32, 16, 8, 4, 2, 5, 0, 10, 0] },
      rate(4), int('oct', '八度', -3, 3, 0), knob('gate', '时值', 0.1, 4, 0.8, { unit: '步' }), pct('density', '密度', 100), pct('accent', '力度差', 30),
    ],
  },
  {
    type: 'keys', name: '键盘输入', category: '音序', petals: 7, extra: 62,
    hint: '用电脑键盘 A–L、屏幕琴键或 MIDI 键盘弹奏，自动贴合当前音阶。按住多久就响多久，“时值”是最短长度。',
    inputs: [], outputs: [NOTE_OUT],
    params: [int('oct', '八度', -3, 3, 0), knob('gate', '时值', 0.05, 3, 0.35, { unit: 's' })],
  },
  {
    type: 'arp', name: '琶音器', category: '音序', petals: 6,
    hint: '接住送来的和弦，把它拆成一个个音依次弹出。接键盘时，按住几个键就轮流弹这几个音。',
    inputs: [NOTE_IN], outputs: [NOTE_OUT],
    params: [
      rate(2), pick('mode', '走向', ['上行', '下行', '往返', '随机'], 0),
      int('octaves', '跨八度', 1, 4, 2), pct('density', '密度', 100), knob('gate', '时值', 0.1, 4, 0.7, { unit: '步' }), pct('accent', '力度差', 25),
    ],
  },
  {
    type: 'shift', name: '音符变换', category: '音序', petals: 4,
    hint: '把经过的音符移高移低、随机丢掉一些，或叠一层八度。结果仍在音阶内。',
    inputs: [NOTE_IN], outputs: [NOTE_OUT],
    params: [int('deg', '移音级', -14, 14, 0), int('oct', '移八度', -3, 3, 0), pct('pass', '通过率', 100), pct('double', '叠八度', 0)],
  },
  // ── 声源 ──
  {
    type: 'osc', name: '振荡器', category: '声源', petals: 6,
    hint: '最基本的声音。不接音符就持续长鸣，接了音符就跟着唱。',
    inputs: [NOTE_IN, port('fm', '音高调制', 'cv')], outputs: [AUDIO_OUT],
    params: [
      pick('wave', '波形', ['正弦', '三角', '锯齿', '方波'], 1), pick('mode', '发声', ['随音符', '持续'], 0),
      int('oct', '八度', -3, 3, 0), knob('detune', '微调', -50, 50, 0, { step: 1, unit: '¢' }), int('voice', '声部', 1, 4, 1), sec('release', '余音', 0.02, 6, 0.3),
      knob('glide', '滑音', 0, 1, 0, { unit: 's' }), knob('fmDepth', '调制量', 0, 24, 0.3, { unit: '半音' }), pct('level', '音量', 70),
    ],
  },
  {
    type: 'noise', name: '噪声', category: '声源', petals: 9,
    hint: '雨声、风声、浪声的原料。配合滤波器和 LFO 效果最好。',
    inputs: [], outputs: [AUDIO_OUT],
    params: [pick('color', '颜色', ['白噪', '粉噪', '棕噪', '雨滴'], 1), pct('level', '音量', 40)],
  },
  {
    type: 'fm', name: 'FM 铃音', category: '声源', petals: 8,
    hint: '一个波去摇动另一个波，得到钟、电钢琴和金属质感。可同时发多个音。',
    inputs: [NOTE_IN], outputs: [AUDIO_OUT],
    params: [
      knob('ratio', '泛音比', 0.5, 12, 3.5, { step: 0.01 }), knob('index', '亮度', 0, 10, 2.5), sec('attack', '起音', 0.001, 2, 0.002), sec('decay', '衰减', 0.05, 8, 1.6),
      int('oct', '八度', -3, 3, 0), pct('level', '音量', 60),
    ],
  },
  {
    type: 'pluck', name: '拨弦', category: '声源', petals: 5,
    hint: '用 Karplus-Strong 算法模拟真实的弦：古筝、吉他、竖琴都从这里长出来。',
    inputs: [NOTE_IN], outputs: [AUDIO_OUT],
    params: [pct('bright', '明亮', 60), sec('decay', '衰减', 0.2, 8, 2.5), int('oct', '八度', -3, 3, 0), pct('level', '音量', 70)],
  },
  {
    type: 'drum', name: '鼓', category: '声源', petals: 4,
    hint: '合成打击乐。接上欧几里得节奏，每个模块负责一种鼓。',
    inputs: [NOTE_IN], outputs: [AUDIO_OUT],
    params: [
      pick('kind', '种类', DRUMS, 0),
      int('tune', '调音', -12, 12, 0, '半音'), knob('decay', '长短', 0.3, 3, 1, { log: true, unit: '×' }), pct('level', '音量', 75),
    ],
  },
  // ── 调制 ──
  {
    type: 'env', name: '包络', category: '调制', petals: 5, extra: 54,
    hint: '每来一个音符就画一条起伏曲线。接到 VCA 上，声音就有了开头和结尾。',
    inputs: [NOTE_IN], outputs: [port('out', '控制', 'cv')],
    params: [sec('a', '起音', 0.002, 4, 0.01), sec('d', '衰减', 0.01, 4, 0.3), pct('s', '保持', 40), sec('r', '释放', 0.01, 8, 0.5)],
  },
  {
    type: 'lfo', name: 'LFO 慢波', category: '调制', petals: 3, extra: 54,
    hint: '慢到听不见的波，用来缓缓推动别的旋钮，像风吹过。',
    inputs: [], outputs: [port('out', '控制', 'cv')],
    params: [
      pick('wave', '形状', ['正弦', '三角', '锯齿', '方波', '随机阶梯', '随机漂移'], 0), pick('polar', '方向', ['双向', '单向'], 0),
      knob('rate', '速度', 0.02, 20, 0.3, { log: true, unit: 'Hz' }), pct('depth', '幅度', 100),
    ],
  },
  // ── 处理 ──
  {
    type: 'filter', name: '滤波器', category: '处理', petals: 6,
    hint: '削掉高音或低音。截止频率越低，声音越闷、越远。',
    inputs: [AUDIO_IN, port('cv', '频率调制', 'cv')], outputs: [AUDIO_OUT],
    params: [
      pick('type', '类型', ['低通', '高通', '带通', '陷波'], 0),
      knob('cutoff', '截止', 30, 16000, 1200, { log: true, unit: 'Hz' }), knob('q', '共鸣', 0, 20, 2), knob('depth', '调制量', -60, 60, 24, { unit: '半音' }),
    ],
  },
  {
    type: 'vca', name: 'VCA 音量门', category: '处理', petals: 4,
    hint: '由控制信号开关的音量旋钮。没接控制线时就是普通音量。',
    inputs: [AUDIO_IN, port('cv', '音量控制', 'cv')], outputs: [AUDIO_OUT],
    params: [pct('level', '音量', 80, 0, 150)],
  },
  {
    type: 'drive', name: '失真', category: '处理', petals: 7,
    hint: '轻推是温暖的磁带感，重推是咆哮。',
    inputs: [AUDIO_IN], outputs: [AUDIO_OUT],
    params: [pct('amount', '强度', 30), knob('tone', '音色', 200, 16000, 6000, { log: true, unit: 'Hz' }), pct('mix', '混合', 100)],
  },
  {
    type: 'crush', name: '比特破碎', category: '处理', petals: 8,
    hint: '降低音质，回到老游戏机和采样器的颗粒感。',
    inputs: [AUDIO_IN], outputs: [AUDIO_OUT],
    params: [knob('bits', '位深', 2, 16, 8, { step: 0.5, unit: 'bit' }), knob('down', '降采样', 1, 40, 6, { step: 1, unit: '×' }), pct('mix', '混合', 60)],
  },
  {
    type: 'grain', name: '颗粒云', category: '处理', petals: 12,
    hint: '把经过的声音切成碎屑再撒回空中，适合铺一层朦胧的背景。',
    inputs: [AUDIO_IN], outputs: [AUDIO_OUT],
    params: [
      pick('pitch', '移调', ['原音', '高八度', '低八度', '高五度', '八度混合'], 0),
      knob('size', '颗粒', 0.03, 0.6, 0.18, { log: true, unit: 's' }), knob('density', '密度', 1, 40, 14, { log: true, unit: '粒/秒' }), knob('spread', '散布', 0.05, 3, 0.8, { unit: 's' }), pct('mix', '混合', 60),
    ],
  },
  {
    type: 'delay', name: '延迟', category: '处理', petals: 5,
    hint: '山谷回声，时间跟着速度走，所以总是踩在拍子上。',
    inputs: [AUDIO_IN], outputs: [AUDIO_OUT],
    params: [
      pick('time', '间隔', DELAY_TIMES.map((d) => d.name), 4), pick('ping', '方式', ['居中', '左右乒乓'], 1),
      pct('feedback', '反馈', 40, 0, 92), knob('tone', '音色', 300, 12000, 3500, { log: true, unit: 'Hz' }), pct('mix', '混合', 35),
    ],
  },
  {
    type: 'reverb', name: '混响', category: '处理', petals: 10,
    hint: '把声音放进房间、山洞或教堂。',
    inputs: [AUDIO_IN], outputs: [AUDIO_OUT],
    params: [{ ...sec('size', '空间', 0.3, 10, 3), whole: true }, { ...pct('damp', '柔和', 50), whole: true }, pct('mix', '混合', 35)],
  },
  {
    type: 'pan', name: '声像', category: '处理', petals: 3,
    hint: '决定声音在左耳还是右耳。接 LFO 可以来回飘。',
    inputs: [AUDIO_IN, port('cv', '位置调制', 'cv')], outputs: [AUDIO_OUT],
    params: [knob('pan', '位置', -100, 100, 0, { step: 1 }), pct('depth', '调制量', 60)],
  },
  {
    type: 'mixer', name: '混音器', category: '处理', petals: 4,
    hint: '四路汇成一路，各有各的音量。',
    inputs: [port('in1', '一', 'audio'), port('in2', '二', 'audio'), port('in3', '三', 'audio'), port('in4', '四', 'audio')], outputs: [AUDIO_OUT],
    params: [pct('l1', '一', 80), pct('l2', '二', 80), pct('l3', '三', 80), pct('l4', '四', 80)],
  },
  // ── 输出 ──
  {
    type: 'out', name: '主输出', category: '输出', petals: 12,
    hint: '所有声音的终点，自带限幅器，再怎么折腾也不会爆音。',
    inputs: [AUDIO_IN], outputs: [],
    params: [pct('level', '音量', 80, 0, 150)],
  },
];

const BY_TYPE = new Map(MODULES.map((m) => [m.type, m]));
export const moduleDef = (type: string): ModuleDef | undefined => BY_TYPE.get(type);
export function mustDef(type: string): ModuleDef {
  const def = BY_TYPE.get(type);
  if (!def) throw new Error(`未知模块：${type}`);
  return def;
}

export function defaultParams(type: string): Params {
  const out: Params = {};
  for (const p of mustDef(type).params) out[p.id] = p.kind === 'steps' ? [...p.def] : p.def;
  return out;
}

/** 把外部来的参数值收拾成合法值；不认识或类型不对就用默认值。 */
export function cleanParam(def: ParamDef, value: unknown): ParamValue {
  const num = (v: unknown, min: number, max: number, fallback: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
  switch (def.kind) {
    case 'knob':
      // 步数、宽度这类整数参数若带小数，音序器会取到不存在的格子
      return def.step === 1 ? Math.round(num(value, def.min, def.max, def.def)) : num(value, def.min, def.max, def.def);
    case 'select':
      return Math.round(num(value, 0, def.options.length - 1, def.def));
    case 'steps':
      return def.def.map((d, i) => Math.round(num(Array.isArray(value) ? value[i] : undefined, def.min, def.max, d)));
    case 'text':
      return typeof value === 'string' ? value.slice(0, def.maxLength) : def.def;
  }
}

/** “画布旋律”的格子：每列一个整数，第 n 位为 1 表示第 n 级音发声 */
export const DRAW_COLS = 16;
export const DRAW_ROWS = 10;

// ── 卡片几何 ──
// 卡片尺寸由定义直接算出，连线端点因此不需要测量 DOM。数值须与 style.css 保持一致。
export const GEO = { width: 208, head: 38, port: 24, select: 46, knob: 66, pad: 8, bottom: 8 } as const;

export function knobCols(def: ModuleDef): number {
  return Math.floor(((def.width ?? GEO.width) - GEO.pad * 2) / 48);
}
export function selectCols(def: ModuleDef): number {
  return Math.max(2, Math.floor(((def.width ?? GEO.width) - GEO.pad * 2) / 120));
}
export function moduleSize(type: string): { w: number; h: number } {
  const def = mustDef(type);
  const knobs = def.params.filter((p) => p.kind === 'knob').length;
  const selects = def.params.filter((p) => p.kind === 'select').length;
  const rows = Math.max(def.inputs.length, def.outputs.length);
  const h =
    GEO.head + rows * GEO.port + (def.extra ?? 0) + Math.ceil(selects / selectCols(def)) * GEO.select + Math.ceil(knobs / knobCols(def)) * GEO.knob + GEO.bottom;
  return { w: def.width ?? GEO.width, h };
}
/** 端口圆心相对卡片左上角的位置。 */
export function portOffset(type: string, side: 'in' | 'out', portId: string): { x: number; y: number } {
  const def = mustDef(type);
  const index = (side === 'in' ? def.inputs : def.outputs).findIndex((p) => p.id === portId);
  return { x: side === 'in' ? 0 : (def.width ?? GEO.width), y: GEO.head + Math.max(0, index) * GEO.port + GEO.port / 2 };
}
