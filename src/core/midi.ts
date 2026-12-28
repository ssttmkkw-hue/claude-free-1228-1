/** 把工程演奏若干小节，写成标准 MIDI 文件（格式 1，每个音序器一条音轨）。 */
import { PPQ, swingTick, TICKS_PER_BAR } from './clock';
import { DRUMS, mustDef } from './modules';
import { Performer } from './performer';
import { applyScene, modName, sceneAtBar, type Project } from './project';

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
    for (const e of performer.tick(tick)) out.push({ from: e.from, tick: swingTick(tick, project.swing), notes: e.notes, vel: e.vel, dur: e.dur });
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
  for (const m of project.mods) {
    // 只导出真正连到声源或包络的音符模块，中间环节不重复写
    const targets = project.cables.filter((c) => c.from === m.id).map((c) => project.mods.find((x) => x.id === c.to)!);
    const sinks = targets.filter((t) => !mustDef(t.type).outputs.some((o) => o.signal === 'note'));
    const mine = events.filter((e) => e.from === m.id);
    if (!sinks.length || !mine.length) continue;
    const drums = sinks.filter((s) => s.type === 'drum').map((s) => GM_DRUM[s.params.kind as number] ?? 36);
    if (drums.length > DRUMS.length) drums.length = DRUMS.length;
    const melodic = sinks.some((s) => s.type !== 'drum');
    let channel = 9;
    if (melodic) {
      channel = nextChannel % 16 === 9 ? ++nextChannel % 16 : nextChannel % 16;
      nextChannel++;
    }
    const raw: { at: number; on: boolean; ch: number; key: number; vel: number }[] = [];
    for (const e of mine) {
      const on = Math.round(e.tick * MULT);
      const off = Math.max(on + 1, Math.round((e.tick + e.dur) * MULT));
      const vel = Math.max(1, Math.round(e.vel * 127));
      const keys = [...(melodic ? e.notes.map((key) => ({ key, ch: channel })) : []), ...[...new Set(drums)].map((key) => ({ key, ch: 9 }))];
      for (const { key, ch } of keys) {
        const k = Math.max(0, Math.min(127, key));
        raw.push({ at: on, on: true, ch, key: k, vel }, { at: off, on: false, ch, key: k, vel: 0 });
      }
    }
    // 同一时刻先关后开，避免同音重叠时把新音关掉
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
