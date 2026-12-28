/** 机架：把工程数据翻译成 Web Audio 节点图，并在编辑时做最小改动的增量同步。 */
import type { Emission } from '../core/performer';
import type { Cable, Mod, Project } from '../core/project';
import { hashString } from '../core/rng';
import { FACTORIES, type Env, type Instance } from './instances';

interface Slot {
  mod: Mod;
  inst: Instance;
  wired: string;
  tap: AnalyserNode | null;
}

/**
 * 主输出链：限幅压缩器 → 补偿 → 软削波 → 目的地。
 * 压缩器管住整体，软削波保证任何瞬间都不超过 ±0.95。
 */
export function createMaster(ctx: BaseAudioContext, dest: AudioNode): { input: GainNode; out: AudioNode } {
  const input = ctx.createGain();
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -9;
  comp.knee.value = 6;
  comp.ratio.value = 20;
  comp.attack.value = 0.003;
  comp.release.value = 0.18;
  const trim = ctx.createGain();
  // 规范要求压缩器自带补偿增益，约 +5 dB；抵消一部分，让未触发限幅时音量基本不变
  trim.gain.value = 0.62;
  const clip = ctx.createWaveShaper();
  const curve = new Float32Array(4097);
  for (let i = 0; i < curve.length; i++) {
    const x = (i / 2048 - 1);
    const a = Math.abs(x);
    curve[i] = Math.sign(x) * (a < 0.75 ? a : 0.75 + 0.2 * Math.tanh((a - 0.75) / 0.2));
  }
  clip.curve = curve;
  input.connect(comp).connect(trim).connect(clip).connect(dest);
  return { input, out: clip };
}

export class Rack {
  private slots = new Map<string, Slot>();
  private wires = new Map<string, { cable: Cable; gain: GainNode; from: GainNode }>();
  private noteWires = new Map<string, string[]>();
  private project: Project | null = null;
  /** 正在淡出、尚未拆除的部分 */
  private leaving = new Set<() => void>();
  private samples = new Float32Array(256);
  private readonly env: Env;
  private readonly live: boolean;

  constructor(private ctx: BaseAudioContext, private master: AudioNode, seed: string, worklets: boolean) {
    this.env = { ctx, worklets, seed: hashString(seed) };
    this.live = ctx instanceof AudioContext;
  }

  /** 让节点图与工程一致；数值类参数从 time 起平滑过渡。 */
  sync(p: Project, time: number): void {
    const prev = this.project;
    if (prev === p) return;
    this.project = p;
    const alive = new Map(p.mods.filter((m) => FACTORIES[m.type]).map((m) => [m.id, m]));

    for (const [id, w] of this.wires) {
      const still = p.cables.find((c) => c.id === id);
      if (still && still.from === w.cable.from && still.to === w.cable.to && still.fromPort === w.cable.fromPort && still.toPort === w.cable.toPort) continue;
      this.wires.delete(id);
      this.fadeOut(w.gain, () => {
        w.from.disconnect(w.gain);
        w.gain.disconnect();
      });
    }
    for (const [id, slot] of this.slots) {
      if (alive.get(id)?.type === slot.mod.type) continue;
      this.slots.delete(id);
      this.fadeOut(slot.inst.out, () => {
        slot.inst.dispose();
        slot.inst.out.disconnect();
      });
    }

    for (const m of alive.values()) {
      const wiredSet = new Set(p.cables.filter((c) => c.to === m.id).map((c) => c.toPort));
      const wired = [...wiredSet].sort().join();
      let slot = this.slots.get(m.id);
      const fresh = !slot;
      if (!slot) {
        const inst = FACTORIES[m.type](this.env, m.id);
        let tap: AnalyserNode | null = null;
        if (this.live) {
          tap = this.ctx.createAnalyser();
          tap.fftSize = 256;
          inst.out.connect(tap);
        }
        if (m.type === 'out') inst.out.connect(this.master);
        slot = { mod: m, inst, wired, tap };
        this.slots.set(m.id, slot);
      }
      if (fresh || slot.mod.params !== m.params || slot.wired !== wired || prev?.bpm !== p.bpm || prev?.root !== p.root) {
        slot.inst.update({ params: m.params, wired: wiredSet, bpm: p.bpm, root: p.root, time });
      }
      if (fresh ? m.muted : slot.mod.muted !== m.muted) {
        const g = slot.inst.out.gain;
        if (fresh) g.value = 0;
        else g.setTargetAtTime(m.muted ? 0 : 1, time, 0.02);
      }
      slot.mod = m;
      slot.wired = wired;
    }

    this.noteWires.clear();
    for (const c of p.cables) {
      const from = this.slots.get(c.from);
      const to = this.slots.get(c.to);
      if (!to) continue;
      if (!from) {
        // 上游是音序器：不是声音线，而是投递音符的名单
        this.noteWires.set(c.from, [...(this.noteWires.get(c.from) ?? []), c.to]);
        continue;
      }
      if (this.wires.has(c.id)) continue;
      const target = to.inst.inputs[c.toPort];
      if (!target) continue;
      const gain = this.ctx.createGain();
      if (prev) {
        gain.gain.value = 0;
        gain.gain.setTargetAtTime(1, time, 0.006);
      }
      from.inst.out.connect(gain);
      if (target instanceof AudioParam) gain.connect(target);
      else gain.connect(target);
      this.wires.set(c.id, { cable: c, gain, from: from.inst.out });
    }
  }

  private fadeOut(node: GainNode, then: () => void): void {
    if (!this.live) return then();
    node.gain.setTargetAtTime(0, this.ctx.currentTime, 0.012);
    // 淡出途中整个机架可能被拆掉；登记下来，保证恰好清理一次
    const finish = () => this.leaving.delete(finish) && then();
    this.leaving.add(finish);
    setTimeout(finish, 90);
  }

  play(e: Emission, time: number, seconds: number): void {
    for (const id of this.noteWires.get(e.from) ?? []) this.slots.get(id)?.inst.note?.(e, time, seconds);
  }

  /** 松开一个现场按住的键。 */
  release(press: number, time: number): void {
    for (const s of this.slots.values()) s.inst.release?.(press, time);
  }

  /** 模块输出此刻的强度（有效值）。 */
  level(id: string): number {
    const tap = this.slots.get(id)?.tap;
    if (!tap) return 0;
    tap.getFloatTimeDomainData(this.samples as Float32Array<ArrayBuffer>);
    let sum = 0;
    for (const x of this.samples) sum += x * x;
    return Math.sqrt(sum / this.samples.length);
  }

  /** 供示波器接入的输出节点 */
  outputOf(id: string): AudioNode | null {
    return this.slots.get(id)?.inst.out ?? null;
  }

  dispose(): void {
    for (const finish of [...this.leaving]) finish();
    for (const s of this.slots.values()) {
      s.inst.dispose();
      s.inst.out.disconnect();
      s.tap?.disconnect();
    }
    for (const w of this.wires.values()) w.gain.disconnect();
    this.slots.clear();
    this.wires.clear();
  }
}
