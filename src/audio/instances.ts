/** 每种模块对应的 Web Audio 节点图。实时与离线渲染共用。 */
import { EnvelopeTracker } from '../core/envelope';
import { DELAY_TIMES, type Params } from '../core/modules';
import type { Emission } from '../core/performer';
import { hashString } from '../core/rng';
import { midiToFreq } from '../core/theory';
import { impulseSamples, noiseSamples, pluckSamples } from './samples';

export interface Env {
  ctx: BaseAudioContext;
  worklets: boolean;
  seed: number;
}
export interface Update {
  params: Readonly<Params>;
  /** 已接线的输入口 */
  wired: ReadonlySet<string>;
  bpm: number;
  root: number;
  time: number;
}
export interface Instance {
  inputs: Record<string, AudioNode | AudioParam>;
  out: GainNode;
  update(u: Update): void;
  note?(e: Emission, time: number, seconds: number): void;
  /** 松开现场按住的键；会自己衰减的声音（拨弦、铃、鼓）不必理会 */
  release?(press: number, time: number): void;
  dispose(): void;
}

const num = (u: Update, key: string) => u.params[key] as number;

/** 平滑地改旋钮；首次直接到位，免得开头滑一下。 */
function mover() {
  let first = true;
  return {
    move(param: AudioParam, value: number, time: number, tc = 0.015) {
      if (first) param.value = value;
      else param.setTargetAtTime(value, time, tc);
    },
    done() {
      first = false;
    },
  };
}

const bufferCache = new Map<string, AudioBuffer>();
function cached(env: Env, key: string, make: () => Float32Array[]): AudioBuffer {
  const full = `${env.ctx.sampleRate}|${key}`;
  let buf = bufferCache.get(full);
  if (buf) {
    // 重新插入，保持“最近使用”的顺序
    bufferCache.delete(full);
  } else {
    const channels = make();
    buf = env.ctx.createBuffer(channels.length, channels[0].length, env.ctx.sampleRate);
    channels.forEach((c, i) => buf!.copyToChannel(c as Float32Array<ArrayBuffer>, i));
  }
  bufferCache.set(full, buf);
  if (bufferCache.size > 160) bufferCache.delete(bufferCache.keys().next().value!);
  return buf;
}
const noiseBuffer = (env: Env, color: number, seed: number) =>
  cached(env, `noise${color}/${seed}`, () => {
    const n = Math.floor(env.ctx.sampleRate * (color === 3 ? 9 : 5));
    return [noiseSamples(color, n, env.ctx.sampleRate, seed), noiseSamples(color, n, env.ctx.sampleRate, seed + 1)];
  });

const curveCache = new Map<string, Float32Array<ArrayBuffer>>();
function curve(key: string, fn: (x: number) => number, size = 2049): Float32Array<ArrayBuffer> {
  let c = curveCache.get(key);
  if (!c) {
    c = new Float32Array(size);
    for (let i = 0; i < size; i++) c[i] = fn((i / (size - 1)) * 2 - 1);
    curveCache.set(key, c);
  }
  return c;
}

/** 等功率干湿混合 */
function wetDry(ctx: BaseAudioContext, input: AudioNode, out: AudioNode) {
  const dry = ctx.createGain();
  const wet = ctx.createGain();
  input.connect(dry).connect(out);
  wet.connect(out);
  return {
    wet,
    set(m: ReturnType<typeof mover>, mix: number, time: number, boost = 1) {
      m.move(dry.gain, Math.cos((mix * Math.PI) / 2), time);
      m.move(wet.gain, Math.sin((mix * Math.PI) / 2) * boost, time);
    },
  };
}

type Factory = (env: Env, id: string) => Instance;
const gain = (ctx: BaseAudioContext, v = 1) => {
  const g = ctx.createGain();
  g.gain.value = v;
  return g;
};
/** 发完声的节点自行断开，避免越积越多 */
function autoFree(src: AudioScheduledSourceNode, ...nodes: AudioNode[]) {
  src.onended = () => [src, ...nodes].forEach((n) => n.disconnect());
}
const stopAll = (nodes: AudioScheduledSourceNode[]) =>
  nodes.forEach((n) => {
    n.stop();
    n.disconnect();
  });

/** 换声源时，旧的留到 time 再停：场景切换是提前排好的，立刻掐断会空出一小段 */
function retire(src: AudioScheduledSourceNode, time: number) {
  src.onended = () => src.disconnect();
  src.stop(time);
}

/**
 * 波形、滤波类型、混响形状没有时间参数，一设就生效；而场景切换是提前排好的（后台时提前两秒多）。
 * 借一个无声的声源准点结束来报时，到点再换。首次设置和手动改动立刻生效。
 */
function switcher(ctx: BaseAudioContext) {
  let pending: ConstantSourceNode | null = null;
  const cancel = () => {
    const old = pending;
    pending = null;
    old?.stop();
  };
  return {
    at(time: number, fn: () => void) {
      cancel();
      if (!(ctx instanceof AudioContext) || time - ctx.currentTime < 0.02) return fn();
      const timer = ctx.createConstantSource();
      const quiet = gain(ctx, 0);
      timer.connect(quiet).connect(ctx.destination);
      timer.onended = () => {
        timer.disconnect();
        quiet.disconnect();
        if (pending !== timer) return;
        pending = null;
        fn();
      };
      timer.start();
      timer.stop(time);
      pending = timer;
    },
    cancel,
  };
}

/** 单声部声源同时按着几个键时：唱最后按下的；松开它就回到还按着的那个，全松开才收声。 */
function handStack() {
  let current: Emission | null = null;
  let down: Emission[] = [];
  return {
    play(e: Emission) {
      current = e;
      if (e.press !== undefined) down.push(e);
    },
    /** 返回 'stop' 表示该收声，返回音符表示该回到它，null 表示不用动 */
    lift(press: number): Emission | 'stop' | null {
      if (!down.some((e) => e.press === press)) return null;
      down = down.filter((e) => e.press !== press);
      if (current?.press !== press) return null;
      current = down.at(-1) ?? null;
      return current ?? 'stop';
    },
  };
}

const WAVES: OscillatorType[] = ['sine', 'triangle', 'sawtooth', 'square'];
/** 各波形响度差别很大，先拉到相近的水平 */
const WAVE_GAIN = [0.5, 0.52, 0.24, 0.2];

const osc: Factory = ({ ctx }) => {
  const node = ctx.createOscillator();
  const gate = gain(ctx, 0);
  const tone = gain(ctx);
  const out = gain(ctx);
  const fm = gain(ctx, 0);
  fm.connect(node.detune);
  node.connect(gate).connect(tone).connect(out);
  node.start();
  const m = mover();
  let tracker = new EnvelopeTracker();
  let held: boolean | null = null;
  let last: Update;
  let midi: number | null = null;
  let wave: OscillatorType | null = null;
  const swap = switcher(ctx);
  const hands = handStack();
  const tune = (e: Emission, time: number) => {
    midi = e.notes[(num(last, 'voice') - 1) % e.notes.length] + num(last, 'oct') * 12;
    const glide = num(last, 'glide');
    if (glide > 0.005) node.frequency.setTargetAtTime(midiToFreq(midi), time, glide / 3);
    else node.frequency.setValueAtTime(midiToFreq(midi), time);
  };
  return {
    inputs: { fm },
    out,
    update(u) {
      last = u;
      const type = WAVES[num(u, 'wave')];
      if (wave !== type) {
        wave = type;
        swap.at(u.time, () => (node.type = type));
      }
      m.move(tone.gain, (num(u, 'level') / 100) * WAVE_GAIN[num(u, 'wave')], u.time);
      m.move(fm.gain, num(u, 'fmDepth') * 100, u.time);
      m.move(node.detune, num(u, 'detune'), u.time);
      if (!u.wired.has('note')) midi = null;
      if (midi === null) m.move(node.frequency, midiToFreq(60 + u.root + num(u, 'oct') * 12), u.time);
      const hold = !u.wired.has('note') || num(u, 'mode') === 1;
      if (hold !== held) {
        gate.gain.cancelScheduledValues(u.time);
        m.move(gate.gain, hold ? 1 : 0, u.time);
        tracker = new EnvelopeTracker();
        held = hold;
      }
      m.done();
    },
    note(e, time, seconds) {
      tune(e, time);
      hands.play(e);
      if (!held) tracker.trigger(gate.gain, time, seconds, e.vel, { a: 0.006, d: 0.15, s: 0.8, r: num(last, 'release') });
    },
    release(press, time) {
      const next = hands.lift(press);
      if (next === 'stop') tracker.release(gate.gain, time);
      else if (next) tune(next, time);
    },
    dispose() {
      swap.cancel();
      stopAll([node]);
    },
  };
};

const noise: Factory = (env, id) => {
  const out = gain(env.ctx);
  const level = gain(env.ctx);
  level.connect(out);
  const m = mover();
  let src: AudioBufferSourceNode | null = null;
  let color = -1;
  return {
    inputs: {},
    out,
    update(u) {
      m.move(level.gain, num(u, 'level') / 100, u.time);
      m.done();
      if (num(u, 'color') === color) return;
      color = num(u, 'color');
      if (src) retire(src, u.time);
      src = env.ctx.createBufferSource();
      src.buffer = noiseBuffer(env, color, env.seed ^ hashString(id));
      src.loop = true;
      src.connect(level);
      src.start(u.time);
    },
    dispose: () => src && stopAll([src]),
  };
};

const fm: Factory = ({ ctx }) => {
  const out = gain(ctx);
  const level = gain(ctx);
  level.connect(out);
  const m = mover();
  let last: Update;
  const live = new Set<OscillatorNode>();
  return {
    inputs: {},
    out,
    update(u) {
      last = u;
      m.move(level.gain, (num(u, 'level') / 100) * 0.42, u.time);
      m.done();
    },
    note(e, time) {
      const attack = num(last, 'attack');
      const decay = num(last, 'decay');
      for (const n of e.notes) {
        const f = midiToFreq(n + num(last, 'oct') * 12);
        const carrier = ctx.createOscillator();
        const modulator = ctx.createOscillator();
        const depth = gain(ctx, 0);
        const amp = gain(ctx, 0);
        const fMod = Math.min(ctx.sampleRate / 2.2, f * num(last, 'ratio'));
        carrier.frequency.value = f;
        modulator.frequency.value = fMod;
        // 高音区收敛亮度，避免刺耳
        const index = num(last, 'index') * e.vel * Math.min(1, (900 / f) ** 0.6);
        depth.gain.setValueAtTime(index * fMod, time);
        depth.gain.setTargetAtTime(index * fMod * 0.08, time + attack, decay / 6);
        amp.gain.setValueAtTime(0, time);
        amp.gain.linearRampToValueAtTime(e.vel / Math.sqrt(e.notes.length), time + attack);
        amp.gain.setTargetAtTime(0, time + attack, decay / 4);
        modulator.connect(depth).connect(carrier.frequency);
        carrier.connect(amp).connect(level);
        const end = time + attack + decay * 1.8;
        carrier.start(time);
        modulator.start(time);
        carrier.stop(end);
        modulator.stop(end);
        live.add(carrier).add(modulator);
        carrier.onended = () => {
          [carrier, modulator, depth, amp].forEach((x) => x.disconnect());
          live.delete(carrier);
          live.delete(modulator);
        };
      }
    },
    dispose: () => live.forEach((o) => o.stop()),
  };
};

const pluck: Factory = (env) => {
  const { ctx } = env;
  const out = gain(ctx);
  const level = gain(ctx);
  level.connect(out);
  const m = mover();
  let last: Update;
  return {
    inputs: {},
    out,
    update(u) {
      last = u;
      m.move(level.gain, (num(u, 'level') / 100) * 0.5, u.time);
      m.done();
    },
    note(e, time) {
      const bright = Math.round(num(last, 'bright') / 4) / 25;
      const decay = Number(num(last, 'decay').toPrecision(2));
      for (const n of e.notes) {
        const midi = n + num(last, 'oct') * 12;
        const freq = midiToFreq(midi);
        let actual = freq;
        const key = `pluck${midi}/${bright}/${decay}`;
        const buffer = cached(env, key, () => [pluckSamples(freq, bright, decay, ctx.sampleRate, midi * 131).data]);
        const b = 0.5 - 0.44 * bright;
        actual = ctx.sampleRate / (Math.max(2, Math.round(ctx.sampleRate / freq - b)) + b);
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        src.playbackRate.value = freq / actual;
        const amp = gain(ctx, e.vel / Math.sqrt(e.notes.length));
        src.connect(amp).connect(level);
        src.start(time);
        autoFree(src, amp);
      }
    },
    dispose() {},
  };
};

const drum: Factory = (env, id) => {
  const { ctx } = env;
  const out = gain(ctx);
  const level = gain(ctx);
  level.connect(out);
  const m = mover();
  let last: Update;
  const seed = env.seed ^ hashString(id);
  const hiss = (time: number, type: BiquadFilterType, freq: number, q: number, peak: number, attack: number, decay: number, offset: number) => {
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer(env, 0, seed);
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = Math.min(freq, ctx.sampleRate * 0.45);
    f.Q.value = q;
    const amp = gain(ctx, 0);
    amp.gain.setValueAtTime(0, time);
    amp.gain.linearRampToValueAtTime(peak, time + attack);
    amp.gain.setTargetAtTime(0, time + attack, decay / 4);
    src.connect(f).connect(amp).connect(level);
    src.start(time, offset % 4);
    src.stop(time + attack + decay * 2);
    autoFree(src, f, amp);
  };
  const tone = (time: number, type: OscillatorType, from: number, to: number, sweep: number, peak: number, decay: number) => {
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(from, time);
    o.frequency.setTargetAtTime(to, time, sweep);
    const amp = gain(ctx, 0);
    amp.gain.setValueAtTime(0, time);
    amp.gain.linearRampToValueAtTime(peak, time + 0.002);
    amp.gain.setTargetAtTime(0, time + 0.012, decay / 4);
    o.connect(amp).connect(level);
    o.start(time);
    o.stop(time + 0.012 + decay * 2);
    autoFree(o, amp);
  };
  return {
    inputs: {},
    out,
    update(u) {
      last = u;
      m.move(level.gain, num(u, 'level') / 100, u.time);
      m.done();
    },
    note(e, time) {
      const v = e.vel;
      const k = num(last, 'decay');
      const t = 2 ** (num(last, 'tune') / 12);
      const at = e.step * 0.37;
      switch (num(last, 'kind')) {
        case 0:
          tone(time, 'sine', 165 * t, 48 * t, 0.022, 0.85 * v, 0.42 * k);
          hiss(time, 'lowpass', 2200, 0.5, 0.12 * v, 0.001, 0.015, at);
          break;
        case 1:
          tone(time, 'triangle', 240 * t, 175 * t, 0.02, 0.35 * v, 0.13 * k);
          hiss(time, 'highpass', 1400 * t, 0.6, 0.5 * v, 0.001, 0.2 * k, at);
          break;
        case 2:
          hiss(time, 'highpass', 7800 * t, 1, 0.34 * v, 0.001, 0.055 * k, at);
          break;
        case 3:
          hiss(time, 'highpass', 6800 * t, 1, 0.3 * v, 0.001, 0.36 * k, at);
          break;
        case 4:
          [0, 0.011, 0.023].forEach((d, i) => hiss(time + d, 'bandpass', 1500 * t, 1.4, 0.7 * v, 0.001, i === 2 ? 0.17 * k : 0.012, at + i));
          break;
        case 5:
          tone(time, 'sine', 1000 * t, 820 * t, 0.006, 0.4 * v, 0.06 * k);
          tone(time, 'triangle', 1620 * t, 1500 * t, 0.006, 0.12 * v, 0.03 * k);
          break;
        case 6:
          hiss(time, 'bandpass', 5200 * t, 1.2, 0.4 * v, 0.018 * k, 0.05 * k, at);
          break;
      }
    },
    dispose() {},
  };
};

const env: Factory = ({ ctx }) => {
  const src = ctx.createConstantSource();
  src.offset.value = 0;
  const out = gain(ctx);
  src.connect(out);
  src.start();
  const tracker = new EnvelopeTracker();
  const hands = handStack();
  let last: Update;
  return {
    inputs: {},
    out,
    update(u) {
      last = u;
    },
    note(e, time, seconds) {
      hands.play(e);
      tracker.trigger(src.offset, time, seconds, e.vel, { a: num(last, 'a'), d: num(last, 'd'), s: num(last, 's') / 100, r: num(last, 'r') });
    },
    release(press, time) {
      if (hands.lift(press) === 'stop') tracker.release(src.offset, time);
    },
    dispose: () => stopAll([src]),
  };
};

const LFO_STEPS = 256;
const lfo: Factory = (e, id) => {
  const { ctx } = e;
  const depth = gain(ctx, 0);
  const out = gain(ctx);
  depth.connect(out);
  const bias = ctx.createConstantSource();
  bias.offset.value = 0;
  bias.connect(out);
  bias.start();
  const m = mover();
  let src: OscillatorNode | AudioBufferSourceNode | null = null;
  let wave = -1;
  return {
    inputs: {},
    out,
    update(u) {
      const next = num(u, 'wave');
      const hz = num(u, 'rate');
      const amount = num(u, 'depth') / 100;
      const uni = num(u, 'polar') === 1;
      m.move(depth.gain, uni ? amount / 2 : amount, u.time);
      m.move(bias.offset, uni ? amount / 2 : 0, u.time);
      const swap = next !== wave;
      if (swap) {
        wave = next;
        if (src) retire(src, u.time);
        if (wave < 4) {
          src = ctx.createOscillator();
          src.type = WAVES[wave];
        } else {
          // 随机波：把一串随机数当成超低速播放的采样；阶梯每值重复多次，漂移则由插值平滑
          const hold = wave === 4 ? 64 : 1;
          src = ctx.createBufferSource();
          src.loop = true;
          src.buffer = cached(e, `lfo${wave}/${e.seed}/${id}`, () => {
            const raw = noiseSamples(0, LFO_STEPS, 1, e.seed ^ hashString(id));
            return [Float32Array.from({ length: LFO_STEPS * hold }, (_, i) => raw[Math.floor(i / hold)] * 2)];
          });
        }
        src.connect(depth);
      }
      if (src instanceof OscillatorNode) {
        if (swap) src.frequency.value = hz;
        else src.frequency.setTargetAtTime(hz, u.time, 0.02);
      } else if (src) {
        const speed = (hz * (wave === 4 ? 64 : 1)) / ctx.sampleRate;
        if (swap) src.playbackRate.value = speed;
        else src.playbackRate.setTargetAtTime(speed, u.time, 0.02);
      }
      if (swap) src!.start(u.time);
      m.done();
    },
    dispose() {
      stopAll([bias, ...(src ? [src] : [])]);
    },
  };
};

const FILTERS: BiquadFilterType[] = ['lowpass', 'highpass', 'bandpass', 'notch'];
const filter: Factory = ({ ctx }) => {
  const f = ctx.createBiquadFilter();
  const cv = gain(ctx, 0);
  const out = gain(ctx);
  cv.connect(f.detune);
  f.connect(out);
  const m = mover();
  const swap = switcher(ctx);
  let kind = -1;
  return {
    inputs: { in: f, cv },
    out,
    update(u) {
      const type = num(u, 'type');
      if (type !== kind) {
        kind = type;
        swap.at(u.time, () => (f.type = FILTERS[type]));
      }
      m.move(f.frequency, num(u, 'cutoff'), u.time);
      m.move(f.Q, type < 2 ? num(u, 'q') : 0.4 + num(u, 'q') * 0.8, u.time);
      m.move(cv.gain, num(u, 'depth') * 100, u.time);
      m.done();
    },
    dispose: swap.cancel,
  };
};

const vca: Factory = ({ ctx }) => {
  const out = gain(ctx, 0);
  const amp = gain(ctx, 0);
  amp.connect(out);
  out.gain.value = 1;
  const rect = ctx.createWaveShaper();
  // 负的控制电压等于关门，而不是反相
  rect.curve = curve('rect', (x) => Math.max(0, x), 1025);
  const depth = gain(ctx, 0);
  rect.connect(depth).connect(amp.gain);
  const m = mover();
  return {
    inputs: { in: amp, cv: rect },
    out,
    update(u) {
      const level = num(u, 'level') / 100;
      const wired = u.wired.has('cv');
      m.move(amp.gain, wired ? 0 : level, u.time);
      m.move(depth.gain, wired ? level : 0, u.time);
      m.done();
    },
    dispose() {},
  };
};

const drive: Factory = ({ ctx }) => {
  const input = gain(ctx);
  const out = gain(ctx);
  const pre = gain(ctx);
  const shaper = ctx.createWaveShaper();
  shaper.curve = curve('tanh', (x) => Math.tanh(x * 4));
  const post = gain(ctx);
  const tone = ctx.createBiquadFilter();
  tone.type = 'lowpass';
  tone.Q.value = 0;
  const mix = wetDry(ctx, input, out);
  input.connect(pre).connect(shaper).connect(tone).connect(post).connect(mix.wet);
  const m = mover();
  return {
    inputs: { in: input },
    out,
    update(u) {
      const a = num(u, 'amount') / 100;
      m.move(pre.gain, 0.25 * 60 ** a, u.time);
      m.move(post.gain, 1 / (1 + a * 2.2), u.time);
      m.move(tone.frequency, num(u, 'tone'), u.time);
      mix.set(m, num(u, 'mix') / 100, u.time);
      m.done();
    },
    dispose() {},
  };
};

const crush: Factory = (e) => {
  const { ctx } = e;
  const input = gain(ctx);
  const out = gain(ctx);
  const mix = wetDry(ctx, input, out);
  const m = mover();
  const node = e.worklets ? new AudioWorkletNode(ctx, 'crush', { outputChannelCount: [2] }) : null;
  const shaper = node ? null : ctx.createWaveShaper();
  input.connect(node ?? shaper!).connect(mix.wet);
  return {
    inputs: { in: input },
    out,
    update(u) {
      const bits = num(u, 'bits');
      if (node) {
        m.move(node.parameters.get('bits')!, bits, u.time);
        m.move(node.parameters.get('down')!, num(u, 'down'), u.time);
      } else {
        const levels = 2 ** (bits - 1);
        shaper!.curve = curve(`crush${bits}`, (x) => Math.round(x * levels) / levels, 8193);
      }
      mix.set(m, num(u, 'mix') / 100, u.time);
      m.done();
    },
    dispose() {},
  };
};

const grain: Factory = (e, id) => {
  const { ctx } = e;
  const input = gain(ctx);
  const out = gain(ctx);
  const mix = wetDry(ctx, input, out);
  const m = mover();
  const node = e.worklets ? new AudioWorkletNode(ctx, 'grain', { outputChannelCount: [2], processorOptions: { seed: e.seed ^ hashString(id) } }) : null;
  if (node) input.connect(node).connect(mix.wet);
  else {
    // 简化实现：几条长短不一的延迟，得到相近的朦胧感
    [0.13, 0.31, 0.57].forEach((t, i) => {
      const d = ctx.createDelay(1);
      d.delayTime.value = t;
      const p = ctx.createStereoPanner();
      p.pan.value = i - 1;
      const g = gain(ctx, 0.55);
      input.connect(d).connect(p).connect(g).connect(mix.wet);
    });
  }
  return {
    inputs: { in: input },
    out,
    update(u) {
      if (node) for (const key of ['size', 'density', 'spread', 'pitch']) m.move(node.parameters.get(key)!, num(u, key), u.time, key === 'pitch' ? 0.0001 : 0.015);
      mix.set(m, num(u, 'mix') / 100, u.time);
      m.done();
    },
    dispose() {},
  };
};

const delay: Factory = ({ ctx }) => {
  const input = gain(ctx);
  const out = gain(ctx);
  const mix = wetDry(ctx, input, out);
  const m = mover();
  const mono = gain(ctx);
  mono.channelCount = 1;
  mono.channelCountMode = 'explicit';
  input.connect(mono);
  /*
   * 乒乓回声：左边在 T、3T、5T…，右边在 2T、4T、6T…
   * 直觉的写法是两条延迟线互相反馈，但那样环里有两个入口，浏览器先算哪条并不确定，
   * 回声会随机错开一个渲染块。这里让环只含一条 2T 的延迟线、只从 hub 进入，结果就是确定的。
   */
  const toneAndFade = () => {
    const tone = ctx.createBiquadFilter();
    tone.type = 'lowpass';
    tone.Q.value = 0;
    const fade = gain(ctx, 0);
    tone.connect(fade);
    return { tone, fade };
  };
  const panner = (from: AudioNode) => {
    const p = ctx.createStereoPanner();
    from.connect(p).connect(mix.wet);
    return p;
  };
  const first = ctx.createDelay(4.2);
  const second = ctx.createDelay(4.2);
  const loop = ctx.createDelay(8.4);
  const hub = gain(ctx);
  const stages = [toneAndFade(), toneAndFade(), toneAndFade()];
  mono.connect(first).connect(hub);
  hub.connect(stages[0].tone);
  stages[0].fade.connect(stages[1].tone);
  stages[1].fade.connect(loop).connect(hub);
  hub.connect(stages[2].tone);
  stages[2].fade.connect(second);
  const left = panner(hub);
  const right = panner(second);
  /** 环路自身带来一个渲染块的延迟，要从延迟时间里扣掉 */
  const block = 128 / ctx.sampleRate;
  return {
    inputs: { in: input },
    out,
    update(u) {
      const seconds = Math.min(4.15, (DELAY_TIMES[num(u, 'time')].beats * 60) / u.bpm);
      const width = num(u, 'ping') === 1 ? 0.75 : 0;
      m.move(first.delayTime, seconds, u.time, 0.08);
      m.move(second.delayTime, seconds, u.time, 0.08);
      m.move(loop.delayTime, seconds * 2 - block, u.time, 0.08);
      for (const k of stages) {
        m.move(k.tone.frequency, num(u, 'tone'), u.time);
        m.move(k.fade.gain, num(u, 'feedback') / 100, u.time);
      }
      m.move(left.pan, -width, u.time);
      m.move(right.pan, width, u.time);
      mix.set(m, num(u, 'mix') / 100, u.time);
      m.done();
    },
    dispose() {},
  };
};

const reverb: Factory = (e, id) => {
  const { ctx } = e;
  const input = gain(ctx);
  const out = gain(ctx);
  const mix = wetDry(ctx, input, out);
  const conv = ctx.createConvolver();
  input.connect(conv).connect(mix.wet);
  const m = mover();
  let shape = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  const swap = switcher(ctx);
  const seed = hashString(id);
  return {
    inputs: { in: input },
    out,
    update(u) {
      const size = Number(num(u, 'size').toPrecision(2));
      const damp = Math.round(num(u, 'damp') / 5) / 20;
      const key = `verb${size}/${damp}/${seed}`;
      if (key !== shape) {
        const apply = () => {
          conv.buffer = cached(e, key, () => [0, 1].map((c) => impulseSamples(size, damp, ctx.sampleRate, seed + c)));
        };
        // 拖动旋钮时别每一帧都重算几秒长的脉冲
        clearTimeout(timer);
        swap.cancel();
        if (shape && u.time - ctx.currentTime > 0.02) swap.at(u.time, apply);
        else if (!shape || !(ctx instanceof AudioContext)) apply();
        else timer = setTimeout(apply, 140);
        shape = key;
      }
      mix.set(m, num(u, 'mix') / 100, u.time, 1.6);
      m.done();
    },
    dispose() {
      clearTimeout(timer);
      swap.cancel();
    },
  };
};

const pan: Factory = ({ ctx }) => {
  const p = ctx.createStereoPanner();
  const cv = gain(ctx, 0);
  const out = gain(ctx);
  cv.connect(p.pan);
  p.connect(out);
  const m = mover();
  return {
    inputs: { in: p, cv },
    out,
    update(u) {
      m.move(p.pan, num(u, 'pan') / 100, u.time);
      m.move(cv.gain, num(u, 'depth') / 100, u.time);
      m.done();
    },
    dispose() {},
  };
};

const mixer: Factory = ({ ctx }) => {
  const out = gain(ctx);
  const ch = [1, 2, 3, 4].map(() => {
    const g = gain(ctx);
    g.connect(out);
    return g;
  });
  const m = mover();
  return {
    inputs: { in1: ch[0], in2: ch[1], in3: ch[2], in4: ch[3] },
    out,
    update(u) {
      ch.forEach((g, i) => m.move(g.gain, num(u, `l${i + 1}`) / 100, u.time));
      m.done();
    },
    dispose() {},
  };
};

const output: Factory = ({ ctx }) => {
  const level = gain(ctx);
  const out = gain(ctx);
  level.connect(out);
  const m = mover();
  return {
    inputs: { in: level },
    out,
    update(u) {
      m.move(level.gain, num(u, 'level') / 100, u.time);
      m.done();
    },
    dispose() {},
  };
};

export const FACTORIES: Record<string, Factory> = { osc, noise, fm, pluck, drum, env, lfo, filter, vca, drive, crush, grain, delay, reverb, pan, mixer, out: output };
