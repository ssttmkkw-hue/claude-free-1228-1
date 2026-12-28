/**
 * 演奏器：给定工程和 tick，算出此刻哪些音符模块发出哪些音符。
 * 不碰 Web Audio，所以实时播放、离线渲染、MIDI 导出和测试共用同一份逻辑，结果逐音相同。
 */
import { chordDegrees, euclid, markovMatrix, nextChordRoot, nextGeneration, textToDegrees } from './generators';
import { mustDef, RATES } from './modules';
import type { Mod, Project } from './project';
import { hashString, pickWeighted, rand } from './rng';
import { degreeToMidi, getScale, midiToDegree, stability, type Scale } from './theory';

export interface Emission {
  /** 发出音符的模块 */
  from: string;
  /** MIDI 音高，升序；和弦含多个 */
  notes: number[];
  /** 0–1 */
  vel: number;
  /** 时值（tick） */
  dur: number;
  /** 发声步的序号，供界面显示播放位置 */
  step: number;
  /** 现场按住的键的编号；松手时凭它收音。音序器发出的没有 */
  press?: number;
}

interface State {
  /** 马尔可夫当前音级 / 和弦当前根音 */
  deg: number;
  memory: (number | null)[];
  cells: number[];
  /** 琶音器手里握着的音 */
  held: { note: number; until: number; press?: number }[];
  arpIndex: number;
}
const newState = (): State => ({ deg: 0, memory: [], cells: [], held: [], arpIndex: 0 });

const isNoteModule = (type: string) => mustDef(type).outputs.some((o) => o.signal === 'note');

export class Performer {
  private project!: Project;
  private scale!: Scale;
  private seed = 0;
  private order: Mod[] = [];
  private sources = new Map<string, string[]>();
  private states = new Map<string, State>();
  /** 各音序器最近一步的位置，供界面读取 */
  readonly steps = new Map<string, number>();

  constructor(project: Project) {
    this.update(project);
  }

  /** 换上编辑后的工程，保留各音序器的行进状态。 */
  update(project: Project): void {
    this.project = project;
    this.scale = getScale(project.scale);
    this.seed = hashString(project.seed);
    const mods = project.mods.filter((m) => isNoteModule(m.type));
    const ids = new Set(mods.map((m) => m.id));
    this.sources = new Map(mods.map((m) => [m.id, []]));
    for (const c of project.cables) if (ids.has(c.from) && ids.has(c.to)) this.sources.get(c.to)!.push(c.from);
    for (const id of this.states.keys()) if (!ids.has(id)) this.states.delete(id);
    // 拓扑排序：上游先发声，琶音器才能在同一刻接住和弦
    const done = new Set<string>();
    this.order = [];
    const visit = (m: Mod) => {
      if (done.has(m.id)) return;
      done.add(m.id);
      for (const s of this.sources.get(m.id)!) visit(mods.find((x) => x.id === s)!);
      this.order.push(m);
    };
    mods.forEach(visit);
  }

  private state(id: string): State {
    let s = this.states.get(id);
    if (!s) this.states.set(id, (s = newState()));
    return s;
  }

  /** 松开一个键：琶音器不再弹它 */
  release(press: number): void {
    for (const s of this.states.values()) if (s.held.length) s.held = s.held.filter((x) => x.press !== press);
  }

  /** 供界面显示元胞自动机当前一代 */
  cellsOf(id: string): readonly number[] {
    return this.states.get(id)?.cells ?? [];
  }

  tick(tick: number, live: readonly Emission[] = []): Emission[] {
    const emitted = new Map<string, Emission[]>();
    for (const e of live) (emitted.get(e.from) ?? emitted.set(e.from, []).get(e.from)!).push(e);
    for (const m of this.order) {
      const input = this.sources.get(m.id)!.flatMap((s) => emitted.get(s) ?? []);
      // 静音时也要运行：取消静音后旋律仍在它本该在的位置
      const out = this.run(m, tick, input);
      if (m.muted) emitted.delete(m.id);
      else if (out.length) emitted.set(m.id, [...(emitted.get(m.id) ?? []), ...out]);
    }
    return [...emitted.values()].flat();
  }

  private run(m: Mod, tick: number, input: Emission[]): Emission[] {
    const n = (key: string) => m.params[key] as number;
    const salt = this.seed ^ hashString(m.id);
    const { root } = this.project;
    const pitch = (deg: number) => degreeToMidi(deg, root, this.scale, m.params.oct as number);

    if (m.type === 'shift') {
      return input.flatMap((e, i) => {
        if (rand(salt, tick, 10 + i) * 100 >= n('pass')) return [];
        const notes = e.notes.map((x) => degreeToMidi(midiToDegree(x, root, this.scale) + n('deg'), root, this.scale, n('oct')));
        if (rand(salt, tick, 40 + i) * 100 < n('double')) notes.push(...notes.map((x) => x + 12));
        return [{ ...e, from: m.id, notes: [...new Set(notes)].sort((a, b) => a - b) }];
      });
    }
    if (m.type === 'keys') return [];

    const ticks = RATES[n('rate')].ticks;
    const st = this.state(m.id);
    if (m.type === 'arp') {
      if (input.length) {
        const fresh = input.flatMap((e) => e.notes.map((note) => ({ note, until: tick + e.dur, press: e.press })));
        // 新和弦换下旧和弦；手按着的键则要等松开
        const byHand = input.every((e) => e.press !== undefined);
        const kept = st.held.filter((x) => tick < x.until && (byHand || x.press !== undefined));
        if (!kept.length) st.arpIndex = 0;
        st.held = [...kept, ...fresh];
      }
    }
    if (tick % ticks !== 0) return [];
    const step = tick / ticks;
    const r = (use: number) => rand(salt, step, use);
    const emit = (notes: number[], vel: number, gate: number): Emission[] => [
      { from: m.id, notes, vel: Math.max(0.05, Math.min(1, vel)), dur: gate * ticks, step },
    ];
    /** 强拍重一些，其余随机起伏；amount 为力度差 */
    const velocity = (strong: boolean) => 1 - (n('accent') / 100) * (strong ? 0 : 0.35 + 0.65 * r(7));

    switch (m.type) {
      case 'prob': {
        const i = step % n('len');
        this.steps.set(m.id, i);
        if (r(0) * 100 >= (m.params.prob as number[])[i]) return [];
        let deg = (m.params.deg as number[])[i];
        if (r(1) * 100 < n('drift')) deg += [-2, -1, 1, 2][Math.floor(r(2) * 4)];
        return emit([pitch(deg)], velocity(i % 4 === 0), n('gate'));
      }
      case 'euclid': {
        const i = step % n('steps');
        this.steps.set(m.id, i);
        if (!euclid(n('steps'), n('hits'), n('rotate'))[i] || r(0) * 100 >= n('prob')) return [];
        return emit([pitch(n('deg'))], velocity(i === n('rotate') % n('steps')), n('gate'));
      }
      case 'markov': {
        const range = n('range');
        const size = range + 1;
        const phrase = n('phrase');
        const slot = phrase ? step % phrase : 0;
        let next: number | null | undefined = phrase && step >= phrase ? st.memory[slot] : undefined;
        if (st.memory.length > phrase) st.memory.length = phrase;
        if (next === undefined || r(3) * 100 < n('mutate')) {
          if (slot !== 0 && r(0) * 100 >= n('density')) next = null;
          else if (phrase && slot === 0) {
            // 乐句开头落在稳定音上，听起来像“重新开口”
            next = pickWeighted(Array.from({ length: size }, (_, d) => stability(d, this.scale) ** 4 / (1 + Math.abs(d - range / 2))), r(1));
          } else next = pickWeighted(markovMatrix(n('style'), size, this.scale)[Math.min(range, st.deg)], r(1));
          if (phrase) st.memory[slot] = next;
        }
        this.steps.set(m.id, next ?? -1);
        if (next === null) return [];
        next = Math.min(range, next);
        st.deg = next;
        return emit([pitch(next)], velocity(slot % 4 === 0), n('gate'));
      }
      case 'chord': {
        const loop = n('loop');
        const slot = loop ? step % loop : 0;
        const known = loop && step >= loop ? st.memory[slot] : undefined;
        if (typeof known === 'number') st.deg = known;
        else {
          st.deg = step === 0 || (loop && slot === 0) ? 0 : nextChordRoot(st.deg, this.scale, r(0));
          if (loop) st.memory[slot] = st.deg;
        }
        this.steps.set(m.id, st.deg);
        // 高位根音向下折，声部进行更平顺
        const size = this.scale.steps.length;
        const base = st.deg > size / 2 ? st.deg - size : st.deg;
        return emit(chordDegrees(base, this.scale, n('voices'), n('open') === 1).map(pitch), 0.85, n('gate') / 100);
      }
      case 'cell': {
        const width = n('width');
        const pos = step % width;
        const gen = Math.floor(step / width);
        if (pos === 0 || st.cells.length !== width) {
          const reborn = gen % n('reset') === 0 || st.cells.length !== width;
          st.cells = reborn
            ? Array.from({ length: width }, (_, i) => (i === width >> 1 || rand(salt, gen, 100 + i) < 0.18 ? 1 : 0))
            : nextGeneration(st.cells, n('rule'));
        }
        this.steps.set(m.id, pos);
        if (!st.cells[pos] || r(0) * 100 >= n('density')) return [];
        // 音高取自邻居的疏密：同样的局部图案总是同一个音
        const range = n('range') + 1;
        const look = (k: number) => st.cells[(pos + k) % width];
        const deg = (look(1) + look(2) * 2 + look(3) * 4 + (pos >> 2) * 2) % range;
        const notes = Array.from({ length: n('poly') }, (_, k) => k).filter((k) => k === 0 || look(k * 2)).map((k) => pitch((deg + k * 2) % range));
        return emit([...new Set(notes)].sort((a, b) => a - b), pos % 4 === 0 ? 0.95 : 0.7, n('gate'));
      }
      case 'text': {
        const line = textToDegrees(m.params.text as string, n('range'));
        if (!line.length) return [];
        const i = step % line.length;
        this.steps.set(m.id, i);
        const deg = line[i];
        if (deg === null || r(0) * 100 >= n('density')) return [];
        return emit([pitch(deg)], i === 0 || line[i - 1] === null ? 0.95 : 0.75, n('gate'));
      }
      case 'draw': {
        const grid = m.params.grid as number[];
        const i = step % grid.length;
        this.steps.set(m.id, i);
        if (!grid[i] || r(0) * 100 >= n('density')) return [];
        const notes = Array.from({ length: 10 }, (_, d) => d).filter((d) => (grid[i] >> d) & 1).map(pitch);
        return emit(notes, velocity(i % 4 === 0), n('gate'));
      }
      case 'arp': {
        const chord = [...new Set(st.held.filter((x) => tick < x.until).map((x) => x.note))];
        if (!chord.length) return [];
        const pool = Array.from({ length: n('octaves') }, (_, o) => chord.map((x) => x + 12 * o)).flat().sort((a, b) => a - b);
        const len = pool.length;
        const k = st.arpIndex++;
        let i = k % len;
        if (n('mode') === 1) i = len - 1 - i;
        else if (n('mode') === 2 && len > 1) {
          const cycle = k % (2 * len - 2);
          i = cycle < len ? cycle : 2 * len - 2 - cycle;
        } else if (n('mode') === 3) i = Math.floor(r(1) * len);
        if (r(0) * 100 >= n('density')) return [];
        return emit([pool[i]], velocity(k % 4 === 0), n('gate'));
      }
    }
    return [];
  }
}
