/** 用数学现算出来的声音素材：噪声、混响脉冲、拨弦。没有任何外部音频文件。 */
import { createRng } from '../core/rng';

export type NoiseColor = 0 | 1 | 2 | 3;

/** 生成无缝循环的噪声：白、粉、棕、雨滴。 */
export function noiseSamples(color: number, length: number, sampleRate: number, seed: number): Float32Array {
  const rnd = createRng(seed);
  const white = () => rnd() * 2 - 1;
  const out = new Float32Array(length);
  if (color === 3) {
    // 雨滴：很轻的底噪上撒随机的小水珠（频率略微上扬的衰减正弦）
    for (let i = 0; i < length; i++) out[i] = white() * 0.035;
    const drops = Math.floor((length / sampleRate) * 26);
    for (let d = 0; d < drops; d++) {
      const start = Math.floor(rnd() * length);
      const freq = 700 + rnd() ** 2 * 4200;
      const amp = 0.08 + rnd() ** 4 * 0.75;
      const decay = 0.004 + rnd() * 0.018;
      const n = Math.floor(decay * 7 * sampleRate);
      let phase = 0;
      for (let i = 0; i < n; i++) {
        const t = i / sampleRate;
        phase += (2 * Math.PI * freq * (1 + t * 9)) / sampleRate;
        out[(start + i) % length] += Math.sin(phase) * amp * Math.exp(-t / decay) * Math.min(1, i / 24);
      }
    }
    return out;
  }
  // 多生成一段并首尾交叉淡化，循环点听不出接缝
  const fade = Math.min(length >> 2, 4096);
  const raw = new Float32Array(length + fade);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, brown = 0;
  for (let i = 0; i < raw.length; i++) {
    const w = white();
    if (color === 1) {
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856;
      b4 = 0.55 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.016898;
      raw[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
      b6 = w * 0.115926;
    } else if (color === 2) {
      brown = (brown + 0.02 * w) / 1.02;
      raw[i] = brown * 3.2;
    } else raw[i] = w * 0.5;
  }
  for (let i = 0; i < length; i++) {
    const k = i / fade;
    out[i] = k < 1 ? raw[i] * Math.sqrt(k) + raw[length + i] * Math.sqrt(1 - k) : raw[i];
  }
  return out;
}

/** 混响脉冲：指数衰减的噪声，高频衰减得更快。 */
export function impulseSamples(seconds: number, damp: number, sampleRate: number, seed: number): Float32Array {
  const rnd = createRng(seed);
  const length = Math.max(1, Math.floor(seconds * sampleRate));
  const out = new Float32Array(length);
  const pre = Math.floor(0.012 * sampleRate);
  let low = 0;
  for (let i = 0; i < length; i++) {
    const t = i / length;
    // 滤波系数随时间收紧，尾巴越来越暗
    const k = 1 - Math.min(0.97, damp * (0.35 + 0.62 * Math.sqrt(t)));
    low += k * (rnd() * 2 - 1 - low);
    const rise = Math.min(1, i / pre);
    out[i] = (low / Math.sqrt(k)) * rise * Math.exp(-6.9 * t) * Math.min(1, (1 - t) * 20);
  }
  return out;
}

/** Karplus-Strong 拨弦。返回采样及实际频率（用播放速率补足音准）。 */
export function pluckSamples(freq: number, bright: number, decay: number, sampleRate: number, seed: number): { data: Float32Array; freq: number } {
  const rnd = createRng(seed);
  // 反馈回路里的平均滤波：b=0.5 最闷，b 趋近 0 最亮；它自身带来 b 个采样的延迟
  const b = 0.5 - 0.44 * bright;
  const period = Math.max(2, Math.round(sampleRate / freq - b));
  const actual = sampleRate / (period + b);
  const length = Math.floor(sampleRate * Math.min(8, decay * 1.5));
  const loss = 10 ** (-3 / (decay * actual));
  const out = new Float32Array(length);
  let low = 0;
  let mean = 0;
  const pick = 0.25 + 0.75 * bright;
  const line = new Float32Array(period);
  for (let i = 0; i < period; i++) {
    low += pick * (rnd() * 2 - 1 - low);
    line[i] = low;
    mean += low / period;
  }
  let peak = 1e-6;
  for (let i = 0; i < period; i++) peak = Math.max(peak, Math.abs((line[i] -= mean)));
  let prev = 0;
  for (let i = 0; i < length; i++) {
    const j = i % period;
    const x = line[j];
    out[i] = x / peak;
    line[j] = loss * ((1 - b) * x + b * prev);
    prev = x;
  }
  const fade = Math.min(length, Math.floor(0.03 * sampleRate));
  for (let i = 0; i < fade; i++) out[length - 1 - i] *= i / fade;
  for (let i = 0; i < 32 && i < length; i++) out[i] *= i / 32;
  return { data: out, freq: actual };
}
