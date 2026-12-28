/**
 * 自制的 AudioWorklet 处理器：比特破碎、颗粒云与录音。
 * 以字符串形式内嵌、经 data URL 加载，这样单文件网页用 file:// 打开也能用。
 */
const SOURCE = /* js */ `
class Crush extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'bits', defaultValue: 8, minValue: 1, maxValue: 16, automationRate: 'k-rate' },
      { name: 'down', defaultValue: 6, minValue: 1, maxValue: 64, automationRate: 'k-rate' },
    ];
  }
  constructor() { super(); this.phase = 0; this.hold = [0, 0]; }
  process(inputs, outputs, p) {
    const input = inputs[0], output = outputs[0];
    const levels = Math.pow(2, p.bits[0] - 1), down = p.down[0];
    for (let i = 0; i < output[0].length; i++) {
      this.phase += 1;
      const take = this.phase >= down;
      if (take) this.phase -= down;
      for (let c = 0; c < output.length; c++) {
        const src = input[c] || input[0];
        if (take) this.hold[c] = src ? Math.round(src[i] * levels) / levels : 0;
        output[c][i] = this.hold[c];
      }
    }
    return true;
  }
}
registerProcessor('crush', Crush);

class Grain extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'size', defaultValue: 0.18, minValue: 0.01, maxValue: 1, automationRate: 'k-rate' },
      { name: 'density', defaultValue: 14, minValue: 0.5, maxValue: 60, automationRate: 'k-rate' },
      { name: 'spread', defaultValue: 0.8, minValue: 0, maxValue: 3, automationRate: 'k-rate' },
      { name: 'pitch', defaultValue: 0, minValue: 0, maxValue: 4, automationRate: 'k-rate' },
    ];
  }
  constructor(options) {
    super();
    this.len = Math.ceil(sampleRate * 5);
    this.buf = [new Float32Array(this.len), new Float32Array(this.len)];
    this.write = 0;
    this.wait = 0;
    this.grains = [];
    this.a = options.processorOptions.seed | 0;
  }
  random() {
    this.a = (this.a + 0x6d2b79f5) | 0;
    let t = Math.imul(this.a ^ (this.a >>> 15), 1 | this.a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  process(inputs, outputs, p) {
    const input = inputs[0], [L, R] = outputs[0];
    const mode = Math.round(p.pitch[0]);
    const norm = 0.9 / Math.sqrt(Math.max(1, p.density[0] * p.size[0] * 0.5));
    for (let i = 0; i < L.length; i++) {
      const l = input[0] ? input[0][i] : 0;
      this.buf[0][this.write] = l;
      this.buf[1][this.write] = input[1] ? input[1][i] : l;
      if (--this.wait <= 0) {
        this.wait = (sampleRate / p.density[0]) * (0.4 + 1.2 * this.random());
        const rate = mode === 4 ? [0.5, 1, 2][Math.floor(this.random() * 3)] : [1, 2, 0.5, 1.5][mode];
        const n = Math.max(64, Math.floor(p.size[0] * sampleRate));
        // 变快播放时要提前退后，免得读到尚未写入的将来
        const back = Math.min(this.len - n * 2 - 256, Math.max(0, rate - 1) * n + 128 + this.random() * p.spread[0] * sampleRate);
        const pan = this.random();
        if (this.grains.length < 48) this.grains.push({ pos: this.write - back + this.len, rate, n, i: 0, l: Math.cos(pan * 1.5708), r: Math.sin(pan * 1.5708) });
      }
      let ol = 0, or = 0;
      for (let g = this.grains.length - 1; g >= 0; g--) {
        const k = this.grains[g];
        const w = 0.5 - 0.5 * Math.cos((6.28318 * k.i) / k.n);
        const at = Math.floor(k.pos), f = k.pos - at, a = at % this.len, b = (at + 1) % this.len;
        const s0 = this.buf[0][a] * (1 - f) + this.buf[0][b] * f, s1 = this.buf[1][a] * (1 - f) + this.buf[1][b] * f;
        ol += (s0 * 0.7 + s1 * 0.3) * w * k.l;
        or += (s1 * 0.7 + s0 * 0.3) * w * k.r;
        k.pos += k.rate;
        if (++k.i >= k.n) { this.grains[g] = this.grains[this.grains.length - 1]; this.grains.pop(); }
      }
      L[i] = ol * norm; R[i] = or * norm;
      this.write = (this.write + 1) % this.len;
    }
    return true;
  }
}
registerProcessor('grain', Grain);

// 录音：把经过的声音攒成 16 位交错采样，一小批一小批寄回主线程
class Recorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.reset();
    this.on = true;
    this.port.onmessage = () => { this.send(); this.on = false; this.port.postMessage(null); };
  }
  reset() { this.pcm = new Int16Array(4096); this.n = 0; }
  send() {
    const part = this.pcm.slice(0, this.n);
    if (part.length) this.port.postMessage(part, [part.buffer]);
    this.reset();
  }
  process(inputs) {
    const [L, R] = inputs[0];
    for (let i = 0; i < 128; i++) {
      for (const ch of [L, R || L]) this.pcm[this.n++] = ch ? Math.round(Math.max(-1, Math.min(1, ch[i])) * 32767) : 0;
    }
    if (this.n === this.pcm.length) this.send();
    return this.on;
  }
}
registerProcessor('recorder', Recorder);
`;

/** 装载处理器。环境不支持时返回 false，相关模块会退回到原生节点实现。 */
export async function loadWorklets(ctx: BaseAudioContext): Promise<boolean> {
  if (!ctx.audioWorklet || typeof AudioWorkletNode === 'undefined') return false;
  // 用 data: 而不是 blob:——以 file:// 打开时，Chrome 会拒绝来源为 null 的 blob 脚本
  const url = `data:text/javascript;charset=utf-8,${encodeURIComponent(SOURCE)}`;
  try {
    await ctx.audioWorklet.addModule(url);
    return true;
  } catch (e) {
    console.warn('AudioWorklet 不可用，改用简化实现', e);
    return false;
  }
}
