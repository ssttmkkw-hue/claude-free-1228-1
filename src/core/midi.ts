/** 把工程演奏若干小节，写成标准 MIDI 文件（格式 1，每个音序器一条音轨）。 */
import { PPQ, swingTick, TICKS_PER_BAR } from './clock';
import { mustDef } from './modules';
import { Performer } from './performer';
import { applyScene, modName, sceneAtBar, type Mod, type Project } from './project';

/** 文件内每四分音符的 tick 数；比内部精度高，以保留摇摆 */
const FILE_PPQ = 480;
const MULT = FILE_PPQ / PPQ;
/** General MIDI 鼓键位，与 DRUMS 一一对应 */
const GM_DRUM: readonly number[] = [36, 38, 42, 46, 39, 76, 70];

export interface NoteEvent {
  from: string;
  /** 内部 tick，含摇摆 */
  tick: number;
  notes: number[];
  vel: number;
  dur: number;
  /** 响起时所在的场景；没有轮换则为 null */
  scene: number | null;
}

/** 声源收到这组音符后，实际唱出的音高 */
function soundingKeys(sink: Mod, notes: readonly number[]): number[] {
  const n = (key: string) => sink.params[key] as number;
  switch (sink.type) {
    case 'drum': return [GM_DRUM[n('kind')]];
    case 'osc': return [notes[(n('voice') - 1) % notes.length] + n('oct') * 12];
    case 'fm':
    case 'pluck': return notes.map((x) => x + n('oct') * 12);
    default: return [...notes];
  }
}

/** 从头演奏 bars 小节，返回全部音符。会按编排切换场景。 */
export function performBars(project: Project, bars: number): NoteEvent[] {
  let current = project;
  let scene: number | null = null;
  const performer = new Performer(project);
  const out: NoteEvent[] = [];
  for (let tick = 0; tick < bars * TICKS_PER_BAR; tick++) {
    if (tick % TICKS_PER_BAR === 0) {
      const next = sceneAtBar(project, tick / TICKS_PER_BAR);
      if (next !== null && next !== scene) {
        scene = next;
        current = applyScene(project, next);
        performer.update(current);
      }
    }
    for (const e of performer.tick(tick)) out.push({ from: e.from, tick: swingTick(tick, project.swing), notes: e.notes, vel: e.vel, dur: e.dur, scene });
  }
  return out;
}

export function varLen(value: number): number[] {
  const out = [value & 0x7f];
  while ((value >>= 7) > 0) out.unshift((value & 0x7f) | 0x80);
  return out;
}

const chunk = (id: string, body: number[]) => {
  const n = body.length;
  return [...id].map((c) => c.charCodeAt(0)).concat([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255], body);
};

export function exportMidi(project: Project, bars: number): Uint8Array {
  const events = performBars(project, bars);
  const tempo = Math.round(60_000_000 / project.bpm);
  const tracks = [[0, 0xff, 0x51, 3, (tempo >> 16) & 255, (tempo >> 8) & 255, tempo & 255, 0, 0xff, 0x58, 4, 4, 2, 24, 8, 0, 0xff, 0x2f, 0]];
  let nextChannel = 0;
  // 场景会改变声源的八度、声部和鼓的种类，所以按音符响起时的场景取参数
  const byScene = new Map<number | null, Map<string, Mod>>();
  const modsAt = (scene: number | null) => {
    let mods = byScene.get(scene);
    if (!mods) byScene.set(scene, (mods = new Map((scene === null ? project : applyScene(project, scene)).mods.map((m) => [m.id, m]))));
    return mods;
  };
  for (const m of project.mods) {
    // 只导出真正连到声源或包络的音符模块，中间环节不重复写
    const targets = project.cables.filter((c) => c.from === m.id).map((c) => project.mods.find((x) => x.id === c.to)!);
    const sinks = targets.filter((t) => !t.muted && !mustDef(t.type).outputs.some((o) => o.signal === 'note'));
    const mine = events.filter((e) => e.from === m.id);
    if (!sinks.length || !mine.length) continue;
    const voices = sinks.filter((s) => s.type !== 'env');
    const melodic = !voices.length || voices.some((s) => s.type !== 'drum');
    let channel = 9;
    if (melodic) {
      channel = nextChannel % 16 === 9 ? ++nextChannel % 16 : nextChannel % 16;
      nextChannel++;
    }
    // 每个（通道，键）各记一串音，方便处理重叠
    const lanes = new Map<string, { ch: number; key: number; list: { on: number; off: number; vel: number }[] }>();
    for (const e of mine) {
      const on = Math.round(e.tick * MULT);
      const off = Math.max(on + 1, Math.round((e.tick + e.dur) * MULT));
      const vel = Math.max(1, Math.round(e.vel * 127));
      const mods = modsAt(e.scene);
      const played = (voices.length ? voices : [m]).flatMap((s) => soundingKeys(mods.get(s.id)!, e.notes).map((key) => ({ key: Math.max(0, Math.min(127, key)), ch: s.type === 'drum' ? 9 : channel })));
      for (const { key, ch } of played) {
        const id = `${ch}/${key}`;
        const lane = lanes.get(id) ?? lanes.set(id, { ch, key, list: [] }).get(id)!;
        const last = lane.list.at(-1);
        if (last?.on === on) continue;
        // 同一个键还没松开又要按下：先松开，否则旧音的结束会把新音一起关掉
        if (last && last.off > on) last.off = on;
        lane.list.push({ on, off, vel });
      }
    }
    const raw = [...lanes.values()].flatMap(({ ch, key, list }) => list.flatMap((n) => [{ at: n.on, on: true, ch, key, vel: n.vel }, { at: n.off, on: false, ch, key, vel: 0 }]));
    // 同一时刻先关后开
    raw.sort((a, b) => a.at - b.at || Number(a.on) - Number(b.on));
    const name = [...new TextEncoder().encode(modName(m))];
    const body = [0, 0xff, 0x03, ...varLen(name.length), ...name];
    let at = 0;
    for (const e of raw) {
      body.push(...varLen(e.at - at), (e.on ? 0x90 : 0x80) | e.ch, e.key, e.vel);
      at = e.at;
    }
    body.push(0, 0xff, 0x2f, 0);
    tracks.push(body);
  }
  const head = chunk('MThd', [0, 1, tracks.length >> 8, tracks.length & 255, FILE_PPQ >> 8, FILE_PPQ & 255]);
  const parts = [head, ...tracks.map((t) => chunk('MTrk', t))];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
