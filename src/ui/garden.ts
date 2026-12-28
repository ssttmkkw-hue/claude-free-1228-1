/** 全屏花园：每个音符种下一株花。音高决定位置，力度决定大小，模块决定花形与颜色。 */
import type { Engine, PlayedNote } from '../audio/engine';
import { mustDef } from '../core/modules';
import { findMod } from '../core/project';
import { h, icon } from './dom';
import type { Store } from './store';

interface Plant {
  x: number;
  height: number;
  size: number;
  petals: number;
  color: string;
  born: number;
  lean: number;
  depth: number;
}
const COLORS = ['#f0c25a', '#ee8a72', '#8fcdea', '#e9e3c8', '#b7d77a', '#e3a0b4', '#f29e4c', '#a9b8e8'];
const LIFE = 13;

export class Garden {
  readonly el: HTMLElement;
  private canvas = h('canvas', { role: 'img', 'aria-label': '音乐花园：每个音符长成一株花' });
  private plants: Plant[] = [];
  private flies = Array.from({ length: 26 }, () => ({ x: Math.random(), y: Math.random(), p: Math.random() * 7 }));
  private wave: Float32Array<ArrayBuffer> = new Float32Array(1024);
  private energy = 0;
  open = false;

  constructor(private engine: Engine, private store: Store) {
    const close = h('button', { type: 'button', class: 'garden-close', 'aria-label': '返回工作台' }, icon('close'), '返回工作台');
    close.addEventListener('click', () => this.hide());
    this.el = h('div', { class: 'garden', hidden: true }, this.canvas, close);
    document.addEventListener('fullscreenchange', () => {
      if (!document.fullscreenElement && this.open) this.hide();
    });
  }
  show(): void {
    this.open = true;
    this.el.hidden = false;
    this.plants = [];
    this.el.requestFullscreen?.().catch(() => {});
    this.el.querySelector('button')!.focus();
  }
  hide(): void {
    this.open = false;
    this.el.hidden = true;
    if (document.fullscreenElement) void document.exitFullscreen();
  }
  notes(list: PlayedNote[]): void {
    if (!this.open) return;
    const p = this.store.project;
    // 只为真正驱动声音的音序器开花，按它在工程里的次序取色
    const makers = p.mods.filter((m) => mustDef(m.type).category === '音序');
    for (const e of list) {
      const i = makers.findIndex((m) => m.id === e.from);
      const target = p.cables.filter((c) => c.from === e.from).map((c) => findMod(p, c.to)!).find((m) => mustDef(m.type).category === '声源');
      if (!target) continue;
      const drum = target.type === 'drum';
      for (const n of e.notes) {
        const jitter = Math.random();
        const depth = drum ? 0.85 + jitter * 0.15 : 0.25 + jitter * 0.55;
        this.plants.push({
          x: drum ? Math.random() : 0.06 + 0.88 * Math.min(1, Math.max(0, (n - 34) / 62)) + (jitter - 0.5) * 0.06,
          height: drum ? 0.04 + e.vel * 0.05 : 0.16 + jitter * 0.2 + ((n - 34) / 62) * 0.2,
          size: (drum ? 7 : 15) * (0.5 + e.vel * 0.8),
          petals: mustDef(target.type).petals, color: COLORS[i % COLORS.length], born: performance.now() / 1000, lean: (Math.random() - 0.5) * 0.5, depth,
        });
      }
    }
    if (this.plants.length > 150) this.plants.splice(0, this.plants.length - 150);
  }
  frame(): void {
    if (!this.open) return;
    const c = this.canvas, r = Math.min(2, devicePixelRatio || 1);
    const w = c.clientWidth, H = c.clientHeight;
    if (c.width !== Math.round(w * r)) c.width = Math.round(w * r);
    if (c.height !== Math.round(H * r)) c.height = Math.round(H * r);
    const g = c.getContext('2d')!;
    g.setTransform(r, 0, 0, r, 0, 0);
    const t = performance.now() / 1000;
    const sky = g.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, '#0a1518');
    sky.addColorStop(0.7, '#15302c');
    sky.addColorStop(1, '#1f4238');
    g.fillStyle = sky;
    g.fillRect(0, 0, w, H);

    const a = this.engine.playing ? this.engine.analyser : null;
    let rms = 0;
    if (a) {
      a.getFloatTimeDomainData(this.wave);
      for (const x of this.wave) rms += x * x;
      rms = Math.sqrt(rms / this.wave.length);
    }
    this.energy += (rms - this.energy) * 0.12;

    // 月亮：边缘就是此刻的波形
    const mx = w * 0.78, my = H * 0.24, mr = Math.min(w, H) * 0.09;
    const halo = g.createRadialGradient(mx, my, mr * 0.8, mx, my, mr * (2.4 + this.energy * 5));
    halo.addColorStop(0, `rgba(240,226,170,${0.22 + this.energy})`);
    halo.addColorStop(1, 'rgba(240,226,170,0)');
    g.fillStyle = halo;
    g.fillRect(0, 0, w, H);
    g.beginPath();
    for (let i = 0; i <= 180; i++) {
      const k = (i / 180) * Math.PI * 2;
      // 首尾渐隐，让圆环闭合处不错位
      const fade = Math.min(1, i / 14, (180 - i) / 14);
      const rr = mr * (1 + (a ? this.wave[i * 5] : 0) * 0.5 * fade);
      g.lineTo(mx + Math.cos(k) * rr, my + Math.sin(k) * rr);
    }
    g.fillStyle = '#f0e6bd';
    g.fill();

    const ground = (x: number, d: number) => H * (0.8 + d * 0.15) + Math.sin(x * 0.006 + d * 5) * 12;
    this.plants = this.plants.filter((p) => t - p.born < LIFE);
    for (let layer = 0; layer < 3; layer++) {
      const d0 = layer / 3;
      g.fillStyle = ['#1b3a32', '#16302a', '#102420'][layer];
      g.beginPath();
      g.moveTo(0, H);
      for (let x = 0; x <= w + 20; x += 20) g.lineTo(x, ground(x, d0));
      g.lineTo(w, H);
      g.fill();
      for (const p of this.plants) if (Math.min(2, Math.floor(p.depth * 3)) === layer) this.drawPlant(g, p, t, w, H, ground(p.x * w, d0) + 6);
    }
    for (const f of this.flies) {
      const x = ((f.x + Math.sin(t * 0.13 + f.p) * 0.08) % 1) * w, y = H * (0.35 + f.y * 0.5) + Math.sin(t * 0.5 + f.p * 3) * 16;
      const glow = Math.max(0, Math.sin(t * 1.3 + f.p * 5)) * (0.25 + Math.min(0.75, this.energy * 5));
      g.fillStyle = `rgba(222,240,140,${glow})`;
      g.beginPath();
      g.arc(x, y, 2.2, 0, 7);
      g.fill();
    }
  }
  private drawPlant(g: CanvasRenderingContext2D, p: Plant, t: number, w: number, H: number, y0: number): void {
    const age = t - p.born;
    const grow = 1 - (1 - Math.min(1, age / 0.9)) ** 3;
    const fade = Math.min(1, (LIFE - age) / 4);
    const sway = Math.sin(t * 0.9 + p.x * 12) * 9 * grow;
    const x0 = p.x * w, len = p.height * H * grow;
    const x1 = x0 + p.lean * len * 0.6 + sway, y1 = y0 - len;
    g.globalAlpha = fade;
    g.strokeStyle = '#5f8f64';
    g.lineWidth = 1.2 + p.depth * 1.4;
    g.beginPath();
    g.moveTo(x0, y0);
    g.quadraticCurveTo(x0 + p.lean * len * 0.1, y0 - len * 0.6, x1, y1);
    g.stroke();
    const size = p.size * (0.6 + p.depth * 0.7) * Math.min(1, Math.max(0, (age - 0.15) / 0.5)) * (1 + 0.3 * Math.exp(-age * 4));
    g.translate(x1, y1);
    g.rotate(p.lean + sway * 0.012);
    g.fillStyle = p.color;
    for (let i = 0; i < p.petals; i++) {
      g.rotate((Math.PI * 2) / p.petals);
      g.beginPath();
      g.ellipse(0, -size * 0.62, Math.min(size * 0.34, (size * 1.5) / p.petals), size * 0.55, 0, 0, 7);
      g.fill();
    }
    g.fillStyle = '#12211d';
    g.beginPath();
    g.arc(0, 0, size * 0.2, 0, 7);
    g.fill();
    g.rotate(-(p.lean + sway * 0.012));
    g.translate(-x1, -y1);
    g.globalAlpha = 1;
  }
}
