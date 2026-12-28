/** 底部的示波器与频谱。 */
import type { Engine } from '../audio/engine';
import { h } from './dom';

export class Scope {
  readonly el: HTMLElement;
  private wave = h('canvas', { role: 'img', 'aria-label': '实时波形' });
  private spec = h('canvas', { role: 'img', 'aria-label': '实时频谱' });
  private source = h('b', {}, '主输出');
  private peakText = h('span', { class: 'peak' }, '静');
  private time: Float32Array<ArrayBuffer> = new Float32Array(4096);
  private freq: Uint8Array<ArrayBuffer> = new Uint8Array(2048);
  private held: number[] = [];
  private peak = 0;
  private idle = false;

  constructor(private engine: Engine) {
    this.el = h('footer', { class: 'dock' },
      h('div', { class: 'dock-info' }, h('span', {}, '正在看'), this.source, this.peakText),
      h('figure', {}, h('figcaption', {}, '波形'), this.wave),
      h('figure', {}, h('figcaption', {}, '频谱'), this.spec));
  }
  setSource(name: string): void {
    this.source.textContent = name;
  }
  private prep(c: HTMLCanvasElement): [CanvasRenderingContext2D, number, number] {
    const w = c.clientWidth, hgt = c.clientHeight, r = Math.min(2, devicePixelRatio || 1);
    if (c.width !== Math.round(w * r) || c.height !== Math.round(hgt * r)) {
      c.width = Math.round(w * r);
      c.height = Math.round(hgt * r);
      this.idle = false;
    }
    const g = c.getContext('2d')!;
    g.setTransform(r, 0, 0, r, 0, 0);
    g.clearRect(0, 0, w, hgt);
    return [g, w, hgt];
  }
  frame(): void {
    const a = this.engine.analyser;
    const live = !!a && this.engine.playing;
    if (!live && this.idle && this.wave.width === Math.round(this.wave.clientWidth * Math.min(2, devicePixelRatio || 1))) return;
    const [g, w, hgt] = this.prep(this.wave);
    g.strokeStyle = '#2b4038';
    g.beginPath();
    g.moveTo(0, hgt / 2);
    g.lineTo(w, hgt / 2);
    g.stroke();
    const [f, fw, fh] = this.prep(this.spec);
    if (!live) {
      this.idle = true;
      this.held = [];
      this.peakText.textContent = '静';
      return;
    }
    this.idle = false;
    a.getFloatTimeDomainData(this.time);
    let peak = 0;
    for (const x of this.time) peak = Math.max(peak, Math.abs(x));
    this.peak = Math.max(peak, this.peak * 0.94);
    this.peakText.textContent = this.peak < 0.001 ? '静' : `${(20 * Math.log10(this.peak)).toFixed(0)} dB`;
    // 从上升过零点开始画，波形才站得住
    let start = 0;
    for (let i = 1; i < 2048; i++) if (this.time[i - 1] < 0 && this.time[i] >= 0) { start = i; break; }
    const gain = Math.min(4, 0.9 / Math.max(0.2, this.peak));
    g.strokeStyle = '#f0c25a';
    g.lineWidth = 1.8;
    g.lineJoin = 'round';
    g.beginPath();
    for (let x = 0; x <= w; x++) {
      const v = this.time[start + Math.floor((x / w) * 1800)] * gain;
      const y = hgt / 2 - v * (hgt / 2 - 3);
      if (x) g.lineTo(x, y); else g.moveTo(x, y);
    }
    g.stroke();

    a.getByteFrequencyData(this.freq);
    const n = Math.max(12, Math.floor(fw / 9));
    const hz = this.engine.sampleRate / a.fftSize;
    for (let i = 0; i < n; i++) {
      const lo = 40 * 400 ** (i / n), hi = 40 * 400 ** ((i + 1) / n);
      const from = Math.floor(lo / hz), to = Math.max(from + 1, Math.ceil(hi / hz));
      let m = 0;
      for (let k = from; k < to && k < this.freq.length; k++) m = Math.max(m, this.freq[k]);
      const v = m / 255;
      this.held[i] = Math.max(v, (this.held[i] ?? 0) - 0.008);
      f.fillStyle = '#ee8a72';
      f.fillRect(i * 9, fh - v * (fh - 4), 6, v * (fh - 4));
      f.fillStyle = '#f7d9c8';
      f.fillRect(i * 9, fh - this.held[i] * (fh - 4) - 1.5, 6, 1.5);
    }
  }
}
