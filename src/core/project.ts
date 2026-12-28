/** 工程数据：不可变结构 + 纯函数编辑操作。撤销、存档、分享都建立在它上面。 */
import { cleanParam, defaultParams, moduleDef, moduleSize, MODULES, mustDef, type ModuleDef, type Params, type ParamValue, type PortDef, type Signal } from './modules';
import { SCALES } from './theory';

export interface Mod {
  readonly id: string;
  readonly type: string;
  /** 用户起的名字；没起名时显示模块类型 */
  readonly label?: string;
  /** 静音：音序器照常往前走但不出声 */
  readonly muted?: true;
  readonly x: number;
  readonly y: number;
  readonly params: Readonly<Params>;
}
export interface Cable {
  readonly id: string;
  readonly from: string;
  readonly fromPort: string;
  readonly to: string;
  readonly toPort: string;
}
/** 场景只记住参数，不记住模块与连线：切换时是“同一座花园的另一个时辰”。 */
export interface Scene {
  readonly bars: number;
  /** 轮换到这里时，用几小节从上一个场景慢慢变过来；省略为立刻切换 */
  readonly fade?: number;
  readonly params: Readonly<Record<string, Readonly<Params>>>;
}
export interface Project {
  readonly version: 1;
  readonly name: string;
  readonly bpm: number;
  readonly swing: number;
  readonly root: number;
  readonly scale: string;
  readonly seed: string;
  readonly mods: readonly Mod[];
  readonly cables: readonly Cable[];
  readonly scenes: readonly (Scene | null)[];
  /** 正在编辑的场景；改动参数会同时写进它。null 表示没有使用场景 */
  readonly scene: number | null;
  /** 是否按 A→B→C…的顺序自动轮换场景 */
  readonly arrange: boolean;
}

export const SCENE_NAMES = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'] as const;
export const LIMITS = { bpm: [30, 220], swing: [0, 0.6], mods: 80, cables: 240 } as const;

export function emptyProject(): Project {
  return {
    version: 1, name: '未命名花园', bpm: 96, swing: 0, root: 0, scale: 'gong', seed: '晨兰-1228',
    mods: [{ id: 'out1', type: 'out', x: 640, y: 160, params: defaultParams('out') }],
    cables: [], scenes: SCENE_NAMES.map(() => null), scene: null, arrange: false,
  };
}

export const findMod = (p: Project, id: string) => p.mods.find((m) => m.id === id);

function freeId(taken: Iterable<string>, prefix: string): string {
  const used = new Set(taken);
  for (let i = 1; ; i++) if (!used.has(prefix + i)) return prefix + i;
}

export function addMod(p: Project, type: string, x: number, y: number, params: Params = {}): { project: Project; id: string } | null {
  if (!moduleDef(type) || p.mods.length >= LIMITS.mods) return null;
  if (type === 'out' && p.mods.some((m) => m.type === 'out')) return null;
  const id = freeId(p.mods.map((m) => m.id), type);
  const mod: Mod = { id, type, x: Math.round(x), y: Math.round(y), params: { ...defaultParams(type), ...params } };
  // 已有的场景也记下新模块：否则轮换到别的场景时，它的旋钮会停在上次改动的位置，每次播放都不一样
  const scenes = p.scenes.map((s) => s && { ...s, params: { ...s.params, [id]: mod.params } });
  return { project: { ...p, mods: [...p.mods, mod], scenes }, id };
}

/** 删除模块及其连线。主输出不可删除。 */
export function removeMods(p: Project, ids: Iterable<string>): Project {
  const gone = new Set([...ids].filter((id) => findMod(p, id) && findMod(p, id)!.type !== 'out'));
  if (!gone.size) return p;
  return {
    ...p,
    mods: p.mods.filter((m) => !gone.has(m.id)),
    cables: p.cables.filter((c) => !gone.has(c.from) && !gone.has(c.to)),
    scenes: p.scenes.map((s) => s && { ...s, params: Object.fromEntries(Object.entries(s.params).filter(([id]) => !gone.has(id))) }),
  };
}

export function moveMods(p: Project, moves: ReadonlyMap<string, { x: number; y: number }>): Project {
  return { ...p, mods: p.mods.map((m) => (moves.has(m.id) ? { ...m, ...moves.get(m.id)! } : m)) };
}

export function setParam(p: Project, id: string, key: string, value: ParamValue): Project {
  const mods = p.mods.map((m) => (m.id === id ? { ...m, params: { ...m.params, [key]: value } } : m));
  return syncScene({ ...p, mods });
}

/** 把当前参数写回正在编辑的场景。 */
function syncScene(p: Project): Project {
  if (p.scene === null) return p;
  const params = Object.fromEntries(p.mods.map((m) => [m.id, m.params]));
  return { ...p, scenes: p.scenes.map((s, i) => (i === p.scene ? { ...s, bars: s?.bars ?? 8, params } : s)) };
}

export const LABEL_MAX = 12;
export function renameMod(p: Project, id: string, label: string): Project {
  const text = label.trim().slice(0, LABEL_MAX);
  return {
    ...p,
    mods: p.mods.map((m) => {
      if (m.id !== id) return m;
      const { label: _, ...rest } = m;
      return text && text !== mustDef(m.type).name ? { ...rest, label: text } : rest;
    }),
  };
}
export function toggleMute(p: Project, id: string): Project {
  return {
    ...p,
    mods: p.mods.map((m) => {
      if (m.id !== id) return m;
      const { muted, ...rest } = m;
      return muted ? rest : { ...rest, muted: true };
    }),
  };
}
export const modName = (m: Mod) => m.label ?? mustDef(m.type).name;

/** 一组模块和它们之间的连线，可以贴到任何工程里 */
export type Clip = Pick<Project, 'mods' | 'cables'>;

/** 摘下所选模块及其内部连线。主输出只能有一个，不参与复制。 */
export function copyMods(p: Project, ids: Iterable<string>): Clip {
  const mods = [...ids].flatMap((id) => findMod(p, id) ?? []).filter((m) => m.type !== 'out');
  const has = new Set(mods.map((m) => m.id));
  return { mods, cables: p.cables.filter((c) => has.has(c.from) && has.has(c.to)) };
}

/** 贴上一组模块，整体平移 (dx, dy)，编号自动避让。 */
export function pasteMods(p: Project, clip: Clip, dx: number, dy: number): { project: Project; ids: string[] } {
  let project = p;
  const map = new Map<string, string>();
  for (const m of clip.mods) {
    const added = addMod(project, m.type, m.x + dx, m.y + dy, { ...m.params });
    if (!added) continue;
    project = m.label ? renameMod(added.project, added.id, m.label) : added.project;
    if (m.muted) project = toggleMute(project, added.id);
    map.set(m.id, added.id);
  }
  for (const c of clip.cables) {
    if (map.has(c.from) && map.has(c.to)) project = connect(project, map.get(c.from)!, c.fromPort, map.get(c.to)!, c.toPort).project;
  }
  return { project, ids: [...map.values()] };
}
export const duplicateMods = (p: Project, ids: readonly string[]) => pasteMods(p, copyMods(p, ids), 36, 36);

export function findPort(type: string, side: 'in' | 'out', id: string): PortDef | undefined {
  const def = moduleDef(type);
  return (side === 'in' ? def?.inputs : def?.outputs)?.find((x) => x.id === id);
}

/** 音符线只能接音符口；声音与控制信号都是波形，可以互通（这正是模块合成的乐趣）。 */
export const compatible = (a: Signal, b: Signal) => (a === 'note') === (b === 'note');

function reaches(p: Project, start: string, goal: string): boolean {
  const seen = new Set<string>();
  const stack = [start];
  while (stack.length) {
    const id = stack.pop()!;
    if (id === goal) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const c of p.cables) if (c.from === id) stack.push(c.to);
  }
  return false;
}

/** 返回不能连接的原因；可以连接则返回 null。 */
export function connectError(p: Project, from: string, fromPort: string, to: string, toPort: string): string | null {
  const a = findMod(p, from);
  const b = findMod(p, to);
  const out = a && findPort(a.type, 'out', fromPort);
  const inp = b && findPort(b.type, 'in', toPort);
  if (!out || !inp) return '找不到这个接口';
  if (!compatible(out.signal, inp.signal)) return out.signal === 'note' ? '音符线要接到“音符”接口' : '这个接口只接受音符线';
  if (p.cables.some((c) => c.from === from && c.fromPort === fromPort && c.to === to && c.toPort === toPort)) return '这两处已经连着了';
  if (reaches(p, to, from)) return '不能绕成一圈，想要回声请用延迟模块';
  if (p.cables.length >= LIMITS.cables) return '连线太多了';
  return null;
}

export function connect(p: Project, from: string, fromPort: string, to: string, toPort: string): { project: Project; error: string | null } {
  const error = connectError(p, from, fromPort, to, toPort);
  if (error) return { project: p, error };
  const id = freeId(p.cables.map((c) => c.id), 'c');
  return { project: { ...p, cables: [...p.cables, { id, from, fromPort, to, toPort }] }, error: null };
}

export function disconnect(p: Project, cableId: string): Project {
  return { ...p, cables: p.cables.filter((c) => c.id !== cableId) };
}

const signalOf = (p: Project, c: Cable): Signal => findPort(findMod(p, c.from)!.type, 'out', c.fromPort)!.signal;
/** 能插进这根线中间的模块：声音和控制线上是各种处理，音符线上是琶音器和音符变换 */
export function insertable(p: Project, cable: Cable): ModuleDef[] {
  const note = signalOf(p, cable) === 'note';
  return MODULES.filter((d) => d.category === (note ? '音序' : '处理') && d.inputs.length && d.outputs.length);
}
/** 把新模块插进一根线中间：原来的线剪断，两头各接上它。 */
export function insertMod(p: Project, cableId: string, type: string, x: number, y: number): { project: Project; id: string } | null {
  const c = p.cables.find((e) => e.id === cableId);
  if (!c || !insertable(p, c).some((d) => d.type === type)) return null;
  const added = addMod(p, type, x, y);
  if (!added) return null;
  const def = mustDef(type);
  // 插入会多出一根线，刚好到顶时宁可不动
  const head = connect(disconnect(added.project, c.id), c.from, c.fromPort, added.id, def.inputs[0].id);
  const tail = connect(head.project, added.id, def.outputs[0].id, c.to, c.toPort);
  return head.error || tail.error ? null : { project: tail.project, id: added.id };
}

/** 自动整理：按信号流向分列；一列太高就折成并排的几列，让整体比例接近屏幕，全景时看得更清楚。 */
export function autoLayout(p: Project, aspect = 1.75): Project {
  const GAP_X = 72, GAP_Y = 24, GAP_SUB = 28;
  const depth = new Map<string, number>();
  const visit = (id: string): number => {
    if (depth.has(id)) return depth.get(id)!;
    depth.set(id, 0);
    const d = Math.max(-1, ...p.cables.filter((c) => c.to === id).map((c) => visit(c.from))) + 1;
    depth.set(id, d);
    return d;
  };
  p.mods.forEach((m) => visit(m.id));
  // 没有上游的模块贴近它的下游，避免连线横跨整张画布
  for (const m of p.mods) {
    if (p.cables.some((c) => c.to === m.id)) continue;
    const next = p.cables.filter((c) => c.from === m.id).map((c) => depth.get(c.to)!);
    if (next.length) depth.set(m.id, Math.max(0, Math.min(...next) - 1));
  }
  const layers: Mod[][] = [];
  for (const m of p.mods) (layers[depth.get(m.id)!] ??= []).push(m);
  const columns = Array.from(layers).filter((c) => c?.length);
  const size = new Map(p.mods.map((m) => [m.id, moduleSize(m.type)]));

  const arrange = (maxHeight: number) => {
    const pos = new Map<string, { x: number; y: number }>();
    let x = 0, top = 0, bottom = 0;
    columns.forEach((col, i) => {
      // 列内按上游的平均高度排序，减少交叉
      const key = (m: Mod) => {
        const ys = p.cables.filter((c) => c.to === m.id && pos.has(c.from)).map((c) => pos.get(c.from)!.y);
        return ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : Infinity;
      };
      const order = i === 0 ? col : col.map((m) => ({ m, k: key(m) })).sort((a, b) => (a.k === b.k ? 0 : a.k - b.k)).map((e) => e.m);
      const total = order.reduce((h, m) => h + size.get(m.id)!.h + GAP_Y, -GAP_Y);
      // 折列时尽量均分高度
      const target = total / Math.ceil(total / maxHeight);
      const subs: Mod[][] = [[]];
      let h = 0;
      for (const m of order) {
        const mh = size.get(m.id)!.h;
        if (subs.at(-1)!.length && (h + mh > maxHeight || h + mh / 2 > target)) {
          subs.push([]);
          h = 0;
        }
        subs.at(-1)!.push(m);
        h += mh + GAP_Y;
      }
      subs.forEach((sub, k) => {
        const sh = sub.reduce((a, m) => a + size.get(m.id)!.h + GAP_Y, -GAP_Y);
        let y = Math.round(-sh / 2);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y + sh);
        for (const m of sub) {
          pos.set(m.id, { x, y });
          y += size.get(m.id)!.h + GAP_Y;
        }
        x += Math.max(...sub.map((m) => size.get(m.id)!.w)) + (k < subs.length - 1 ? GAP_SUB : GAP_X);
      });
    });
    // 数值越小，全景时放得越大
    return { pos, cost: Math.max((x - GAP_X) / aspect, bottom - top) };
  };
  let best = arrange(Infinity);
  for (let h = 300; h < 2400; h += 60) {
    const next = arrange(h);
    if (next.cost < best.cost) best = next;
  }
  return moveMods(p, best.pos);
}

// ── 场景 ──
/** 换到某个场景：空场景会先复制当前参数，再从那里开始改。 */
export function enterScene(p: Project, index: number): Project {
  // 场景位不够就补上空位
  const from = syncScene({ ...p, scenes: SCENE_NAMES.map((_, i) => p.scenes[i] ?? null) });
  if (!from.scenes[index]) return syncScene({ ...from, scene: index });
  return applyScene(from, index);
}

/** 载入场景参数。场景里没有记录的模块（后来才添加的）保持原样。 */
export function applyScene(p: Project, index: number): Project {
  const scene = p.scenes[index];
  if (!scene) return p;
  return { ...p, scene: index, mods: p.mods.map((m) => (scene.params[m.id] ? { ...m, params: { ...m.params, ...scene.params[m.id] } } : m)) };
}

export function clearScene(p: Project, index: number): Project {
  const scenes = p.scenes.map((s, i) => (i === index ? null : s));
  // 剩下不足两个就没有什么可轮换的了
  return { ...p, scenes, scene: p.scene === index ? null : p.scene, arrange: p.arrange && scenes.filter(Boolean).length > 1 };
}

export function setSceneBars(p: Project, index: number, bars: number): Project {
  return { ...p, scenes: p.scenes.map((s, i) => (i === index && s ? { ...s, bars } : s)) };
}

export function setSceneFade(p: Project, index: number, fade: number): Project {
  return { ...p, scenes: p.scenes.map((s, i) => {
    if (i !== index || !s) return s;
    const { fade: _, ...rest } = s;
    return fade > 0 ? { ...rest, fade } : rest;
  }) };
}

export interface SceneSpan {
  scene: number;
  /** 已进入这个场景几小节 */
  into: number;
  /** 从哪个场景过来；曲子开头或只有一个场景时为 null */
  prev: number | null;
}
/** 自动编排时，第 bar 小节处于哪个场景；没有可用场景时返回 null。 */
export function sceneSpan(p: Project, bar: number): SceneSpan | null {
  if (!p.arrange) return null;
  const list = p.scenes.flatMap((s, i) => (s ? [{ i, bars: s.bars }] : []));
  const total = list.reduce((a, s) => a + s.bars, 0);
  if (!total) return null;
  let b = bar % total;
  for (const [k, s] of list.entries()) {
    if (b < s.bars) return { scene: s.i, into: b, prev: list.length < 2 || bar === b ? null : list.at(k - 1)!.i };
    b -= s.bars;
  }
  return null;
}
export const sceneAtBar = (p: Project, bar: number): number | null => sceneSpan(p, bar)?.scene ?? null;

/** 一轮编排里，某个场景从第几小节开始（从 0 数） */
export const sceneStart = (p: Project, index: number): number => p.scenes.slice(0, index).reduce((a, s) => a + (s?.bars ?? 0), 0);

/** 编排一整轮的小节数；未开启编排则为 null。 */
export function arrangementBars(p: Project): number | null {
  if (!p.arrange) return null;
  return p.scenes.reduce((a, s) => a + (s?.bars ?? 0), 0) || null;
}

// ── 存档 ──
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const numIn = (v: unknown, min: number, max: number, fallback: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
const ID = /^[\w-]{1,40}$/;

/** 解析外部工程（文件、链接、本地存储）。结构坏得没法用就抛错，小毛病则就地修好。 */
export function parseProject(raw: unknown): Project {
  if (!isObj(raw) || !Array.isArray(raw.mods) || !Array.isArray(raw.cables)) throw new Error('这不是声纹花园的工程文件');
  const base = emptyProject();
  const mods: Mod[] = [];
  const seen = new Set<string>();
  const cleanAll = (type: string, src: unknown) =>
    Object.fromEntries(mustDef(type).params.map((d) => [d.id, cleanParam(d, isObj(src) ? src[d.id] : undefined)]));
  for (const m of raw.mods) {
    // 主输出不可缺少，最后一个位置留给它
    if (mods.length >= LIMITS.mods - (isObj(m) && m.type !== 'out' && !mods.some((x) => x.type === 'out') ? 1 : 0)) continue;
    if (!isObj(m) || typeof m.id !== 'string' || !ID.test(m.id) || typeof m.type !== 'string' || !moduleDef(m.type) || seen.has(m.id)) continue;
    if (m.type === 'out' && mods.some((x) => x.type === 'out')) continue;
    seen.add(m.id);
    const label = typeof m.label === 'string' ? m.label.trim().slice(0, LABEL_MAX) : '';
    mods.push({ id: m.id, type: m.type, ...(label && { label }), ...(m.muted === true && { muted: true as const }), x: Math.round(numIn(m.x, -1e5, 1e5, 0)), y: Math.round(numIn(m.y, -1e5, 1e5, 0)), params: cleanAll(m.type, m.params) });
  }
  const str = (v: unknown, max: number, fallback: string) => (typeof v === 'string' && v.trim() ? v.slice(0, max) : fallback);
  let p: Project = {
    version: 1,
    name: str(raw.name, 60, base.name),
    bpm: numIn(raw.bpm, LIMITS.bpm[0], LIMITS.bpm[1], base.bpm),
    swing: numIn(raw.swing, LIMITS.swing[0], LIMITS.swing[1], 0),
    root: Math.round(numIn(raw.root, 0, 11, 0)),
    scale: SCALES.some((s) => s.id === raw.scale) ? (raw.scale as string) : base.scale,
    seed: str(raw.seed, 40, base.seed),
    mods, cables: [], scenes: base.scenes, scene: null, arrange: raw.arrange === true,
  };
  if (!mods.some((m) => m.type === 'out')) p = addMod(p, 'out', 640, 160)?.project ?? p;
  for (const c of raw.cables) {
    if (isObj(c) && [c.from, c.fromPort, c.to, c.toPort].every((v) => typeof v === 'string')) {
      p = connect(p, c.from as string, c.fromPort as string, c.to as string, c.toPort as string).project;
    }
  }
  if (Array.isArray(raw.scenes)) {
    const src = raw.scenes;
    const scenes = base.scenes.map((_, i): Scene | null => {
      const s = src[i];
      if (!isObj(s) || !isObj(s.params)) return null;
      const all = s.params;
      const params = Object.fromEntries(p.mods.map((m) => [m.id, isObj(all[m.id]) ? cleanAll(m.type, all[m.id]) : m.params]));
      const fade = Math.round(numIn(s.fade, 0, 64, 0));
      return { bars: Math.round(numIn(s.bars, 1, 64, 8)), ...(fade && { fade }), params };
    });
    const cur = raw.scene;
    p = { ...p, scenes, scene: typeof cur === 'number' && scenes[cur] ? cur : null };
  }
  // 不足两个场景就没有什么可轮换的
  return p.arrange && p.scenes.filter(Boolean).length < 2 ? { ...p, arrange: false } : p;
}

export const serializeProject = (p: Project, pretty = true) => JSON.stringify(p, null, pretty ? 2 : undefined);
