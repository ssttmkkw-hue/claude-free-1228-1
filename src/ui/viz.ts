/** 模块卡片上的专用小画面：步进格、欧几里得圆环、旋律轨迹、包络曲线…… */
import { euclid, imageToGrid } from '../core/generators';
import { DRAW_COLS, DRAW_ROWS, type Params, type ParamValue } from '../core/modules';
import type { PlayedNote } from '../audio/engine';
import { clamp, h, toast } from './dom';

export interface Viz {
  el: HTMLElement;
  update(p: Readonly<Params>): void;
  note?(e: PlayedNote): void;
  /** 每帧调用；level 为模块输出强度 */
  frame?(level: number): void;
  reset?(): void;
}
export interface VizHost {
  set(key: string, value: ParamValue, gesture: string): void;
  end(): void;
  /** 按下第几个琴键，返回松手函数 */
  pressKey(degree: number): () => void;
  connectMidi(): void;
  cells(): readonly number[];
}

const C = { note: '#8fcdea', cv: '#ee8a72', dim: '#33493f', text: '#93a99e', ink: '#0f1c1a', bright: '#eaf1e6' };
const FONT = '11px "PingFang SC","Microsoft YaHei","Noto Sans SC",sans-serif';

/** 画布按 2 倍像素绘制，放大画布时仍清晰 */
function surface(w: number, hgt: number, label: string, focusable = false) {
  const el = h('canvas', { class: 'viz', width: w * 2, height: hgt * 2, style: `width:${w}px;height:${hgt}px`, role: 'img', 'aria-label': label, tabindex: focusable ? 0 : undefined });
  const g = el.getContext('2d')!;
  g.scale(2, 2);
  g.font = FONT;
  return { el, g };
}

function probViz(host: VizHost): Viz {
  const W = 368, H = 148, TOP = 14, MID = 86, BOT = 142;
  const { el, g } = surface(W, H, '16 步音高与概率。左右键选步，上下键改概率，Shift 加上下键改音高。', true);
  el.classList.add('editable');
  let prob: number[] = [], deg: number[] = [], len = 16, now = -1, cursor = -1;
  const cw = W / 16;
  const draw = () => {
    g.clearRect(0, 0, W, H);
    g.fillStyle = C.text;
    g.fillText('音高', 2, 10);
    g.fillText('概率', 2, 97);
    for (let i = 0; i < 16; i++) {
      const x = i * cw, off = i >= len;
      g.globalAlpha = off ? 0.25 : 1;
      g.fillStyle = i === now ? '#2b4940' : i % 4 === 0 ? '#1d302b' : '#182925';
      g.fillRect(x + 1, TOP, cw - 2, MID - TOP - 2);
      g.fillRect(x + 1, MID + 14, cw - 2, BOT - MID - 14);
      const p = prob[i] / 100;
      const y = MID - 8 - (deg[i] / 9) * (MID - TOP - 14);
      g.globalAlpha *= p === 0 ? 0.25 : 0.4 + 0.6 * p;
      g.fillStyle = i === now && p > 0 ? C.bright : C.note;
      g.beginPath();
      g.arc(x + cw / 2, y, 4.5, 0, 7);
      g.fill();
      g.globalAlpha = off ? 0.25 : 1;
      const ph = (BOT - MID - 14) * p;
      g.fillRect(x + 1, BOT - ph, cw - 2, ph);
      if (i === cursor) {
        g.strokeStyle = C.bright;
        g.strokeRect(x + 1.5, TOP + 0.5, cw - 3, BOT - TOP - 1);
      }
    }
    g.globalAlpha = 1;
  };
  const edit = (key: 'prob' | 'deg', i: number, v: number) => {
    const list = key === 'prob' ? prob : deg;
    if (list[i] === v) return;
    host.set(key, list.map((x, j) => (j === i ? v : x)), key);
  };
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    el.setPointerCapture(e.pointerId);
    const box = el.getBoundingClientRect();
    const lane = ((e.clientY - box.top) / box.height) * H < MID + 4 ? 'deg' : 'prob';
    const paint = (ev: PointerEvent) => {
      const i = clamp(Math.floor(((ev.clientX - box.left) / box.width) * 16), 0, 15);
      const y = ((ev.clientY - box.top) / box.height) * H;
      if (lane === 'deg') {
        edit('deg', i, clamp(Math.round(((MID - 8 - y) / (MID - TOP - 14)) * 9), 0, 9));
        // 给静音的步画音高，说明想让它响
        if (prob[i] === 0) edit('prob', i, 100);
      } else edit('prob', i, clamp(Math.round(((BOT - y) / (BOT - MID - 14)) * 20) * 5, 0, 100));
    };
    paint(e);
    const end = () => {
      el.removeEventListener('pointermove', paint);
      el.removeEventListener('pointerup', end);
      el.removeEventListener('pointercancel', end);
      host.end();
    };
    el.addEventListener('pointermove', paint);
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  });
  el.addEventListener('keydown', (e) => {
    const x = { ArrowLeft: -1, ArrowRight: 1 }[e.key], y = { ArrowUp: 1, ArrowDown: -1 }[e.key];
    if (x) cursor = (Math.max(cursor, 0) + x + 16) % 16;
    else if (y && cursor >= 0) {
      if (e.shiftKey) edit('deg', cursor, clamp(deg[cursor] + y, 0, 9));
      else edit('prob', cursor, clamp(prob[cursor] + y * 10, 0, 100));
    } else return;
    e.preventDefault();
    e.stopPropagation();
    draw();
  });
  // 按住连改算一步，松手后另起一步
  el.addEventListener('keyup', () => host.end());
  el.addEventListener('blur', () => { cursor = -1; draw(); });
  return {
    el,
    update(p) { prob = p.prob as number[]; deg = p.deg as number[]; len = p.len as number; draw(); },
    note(e) { now = e.step % len; draw(); },
    reset() { now = -1; draw(); },
  };
}

function euclidViz(): Viz {
  const W = 192, H = 120;
  const { el, g } = surface(W, H, '欧几里得节奏圆环');
  let ring: boolean[] = [], now = -1;
  const draw = () => {
    g.clearRect(0, 0, W, H);
    const cx = W / 2, cy = H / 2, r = 48, n = ring.length;
    g.strokeStyle = C.dim;
    g.lineWidth = 1;
    g.beginPath();
    g.arc(cx, cy, r, 0, 7);
    g.stroke();
    const at = (i: number) => [cx + r * Math.sin((i / n) * Math.PI * 2), cy - r * Math.cos((i / n) * Math.PI * 2)] as const;
    const hits = ring.flatMap((x, i) => (x ? [i] : []));
    if (hits.length > 1) {
      g.beginPath();
      hits.forEach((i, k) => (k ? g.lineTo(...at(i)) : g.moveTo(...at(i))));
      g.closePath();
      g.fillStyle = 'rgba(143,205,234,.10)';
      g.fill();
      g.strokeStyle = 'rgba(143,205,234,.45)';
      g.stroke();
    }
    ring.forEach((hit, i) => {
      g.beginPath();
      g.arc(...at(i), i === now ? 6.5 : hit ? 4.5 : 2.5, 0, 7);
      g.fillStyle = i === now ? C.bright : hit ? C.note : '#4b655a';
      g.fill();
    });
    g.fillStyle = C.bright;
    g.textAlign = 'center';
    g.font = '15px Georgia,serif';
    g.fillText(`${hits.length} / ${n}`, cx, cy + 5);
  };
  return {
    el,
    update(p) { ring = euclid(p.steps as number, p.hits as number, p.rotate as number); draw(); },
    note(e) { now = e.step % ring.length; draw(); },
    reset() { now = -1; draw(); },
  };
}

function trailViz(): Viz {
  const W = 192, H = 68;
  const { el, g } = surface(W, H, '最近的旋律走向');
  let trail: { n: number; at: number }[] = [];
  const draw = () => {
    g.clearRect(0, 0, W, H);
    g.fillStyle = '#182925';
    g.fillRect(0, 0, W, H);
    if (!trail.length) {
      g.fillStyle = C.text;
      g.textAlign = 'center';
      g.fillText('播放后在这里长出旋律', W / 2, H / 2 + 4);
      return;
    }
    const last = trail.at(-1)!.at;
    const lo = Math.min(...trail.map((t) => t.n)) - 1, hi = Math.max(...trail.map((t) => t.n)) + 1;
    const pt = (t: { n: number; at: number }) => [W - 10 - (last - t.at) * 7.5, H - 6 - ((t.n - lo) / (hi - lo)) * (H - 12)] as const;
    g.strokeStyle = 'rgba(143,205,234,.4)';
    g.lineWidth = 1.5;
    g.beginPath();
    trail.forEach((t, i) => (i ? g.lineTo(...pt(t)) : g.moveTo(...pt(t))));
    g.stroke();
    trail.forEach((t, i) => {
      g.fillStyle = i === trail.length - 1 ? C.bright : C.note;
      g.beginPath();
      g.arc(...pt(t), i === trail.length - 1 ? 4.5 : 2.6, 0, 7);
      g.fill();
    });
  };
  return {
    el,
    update: draw,
    note(e) { trail = [...trail, { n: e.notes[0], at: e.step }].filter((t) => e.step - t.at < 25 && t.at <= e.step); draw(); },
    reset() { trail = []; draw(); },
  };
}

function cellViz(host: VizHost): Viz {
  const W = 192, H = 118, ROWS = 9;
  const { el, g } = surface(W, H, '元胞自动机的演化');
  let rows: number[][] = [], width = 16, pos = -1, gen = -1;
  const draw = () => {
    g.clearRect(0, 0, W, H);
    const cw = W / width, ch = H / ROWS;
    for (let r = 0; r < ROWS; r++) {
      const row = rows[rows.length - ROWS + r];
      for (let i = 0; i < width; i++) {
        const cur = r === ROWS - 1;
        g.globalAlpha = 0.25 + (0.75 * (r + 1)) / ROWS;
        g.fillStyle = row?.[i] ? (cur && i === pos ? C.bright : C.note) : cur && i === pos ? '#2b4940' : '#182925';
        g.fillRect(i * cw + 0.75, r * ch + 0.75, cw - 1.5, ch - 1.5);
      }
    }
    g.globalAlpha = 1;
  };
  return {
    el,
    update(p) { if (p.width !== width) rows = []; width = p.width as number; draw(); },
    note(e) {
      pos = e.step % width;
      const now = Math.floor(e.step / width);
      if (now !== gen) { gen = now; rows = [...rows, [...host.cells()]].slice(-ROWS); }
      draw();
    },
    reset() { rows = []; gen = -1; pos = -1; draw(); },
  };
}

function drawViz(host: VizHost): Viz {
  const W = 368, H = 140;
  const { el, g } = surface(W, H, '旋律画布，16 列 10 行。方向键移动，回车画上或擦掉。', true);
  el.classList.add('editable');
  let grid: number[] = [], now = -1, cur: [number, number] | null = null;
  const cw = W / DRAW_COLS, ch = H / DRAW_ROWS;
  const draw = () => {
    g.clearRect(0, 0, W, H);
    for (let x = 0; x < DRAW_COLS; x++) for (let y = 0; y < DRAW_ROWS; y++) {
      const on = (grid[x] >> (DRAW_ROWS - 1 - y)) & 1;
      g.fillStyle = on ? (x === now ? C.bright : C.note) : x === now ? '#2b4940' : x % 4 === 0 ? '#1d302b' : '#182925';
      g.fillRect(x * cw + 0.75, y * ch + 0.75, cw - 1.5, ch - 1.5);
    }
    if (cur) {
      g.strokeStyle = C.bright;
      g.lineWidth = 1.5;
      g.strokeRect(cur[0] * cw + 1, cur[1] * ch + 1, cw - 2, ch - 2);
    }
  };
  const put = (x: number, y: number, on: boolean) => {
    const bit = 1 << (DRAW_ROWS - 1 - y);
    const v = on ? grid[x] | bit : grid[x] & ~bit;
    if (v !== grid[x]) host.set('grid', grid.map((c, i) => (i === x ? v : c)), 'grid');
  };
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    el.setPointerCapture(e.pointerId);
    const box = el.getBoundingClientRect();
    const at = (ev: PointerEvent) => [clamp(Math.floor(((ev.clientX - box.left) / box.width) * DRAW_COLS), 0, DRAW_COLS - 1), clamp(Math.floor(((ev.clientY - box.top) / box.height) * DRAW_ROWS), 0, DRAW_ROWS - 1)] as const;
    const [x0, y0] = at(e);
    // 落笔在空格上就是画，落在有色格上就是擦
    const on = !((grid[x0] >> (DRAW_ROWS - 1 - y0)) & 1);
    let last = [x0, y0];
    const move = (ev: PointerEvent) => {
      const [x, y] = at(ev);
      // 补齐快速划过时跳过的格子
      const n = Math.max(1, Math.abs(x - last[0]), Math.abs(y - last[1]));
      for (let i = 0; i <= n; i++) put(Math.round(last[0] + ((x - last[0]) * i) / n), Math.round(last[1] + ((y - last[1]) * i) / n), on);
      last = [x, y];
    };
    move(e);
    const end = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', end);
      el.removeEventListener('pointercancel', end);
      host.end();
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  });
  el.addEventListener('keydown', (e) => {
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (step) cur = cur ? [clamp(cur[0] + step[0], 0, DRAW_COLS - 1), clamp(cur[1] + step[1], 0, DRAW_ROWS - 1)] : [0, DRAW_ROWS - 1];
    else if (e.key === 'Enter' && cur) {
      put(cur[0], cur[1], !((grid[cur[0]] >> (DRAW_ROWS - 1 - cur[1])) & 1));
      host.end();
    } else return;
    e.preventDefault();
    e.stopPropagation();
    draw();
  });
  el.addEventListener('blur', () => { cur = null; draw(); });

  const file = h('input', { type: 'file', accept: 'image/*', hidden: true });
  file.addEventListener('change', async () => {
    const f = file.files?.[0];
    file.value = '';
    if (!f) return;
    try {
      const img = await createImageBitmap(f);
      const c = h('canvas', { width: DRAW_COLS, height: DRAW_ROWS });
      const cg = c.getContext('2d', { willReadFrequently: true })!;
      cg.imageSmoothingQuality = 'high';
      cg.fillStyle = '#fff';
      cg.fillRect(0, 0, DRAW_COLS, DRAW_ROWS);
      cg.drawImage(img, 0, 0, DRAW_COLS, DRAW_ROWS);
      const px = cg.getImageData(0, 0, DRAW_COLS, DRAW_ROWS).data;
      const luma = Array.from({ length: DRAW_COLS * DRAW_ROWS }, (_, i) => 0.3 * px[i * 4] + 0.59 * px[i * 4 + 1] + 0.11 * px[i * 4 + 2]);
      const next = imageToGrid(luma, DRAW_COLS, DRAW_ROWS);
      if (!next.some(Boolean)) return toast('这张图太平淡了，换一张明暗分明的试试');
      host.set('grid', next, 'image');
      host.end();
      toast('图片已变成旋律');
    } catch {
      toast('没能读取这张图片');
    }
  });
  const btn = (text: string, fn: () => void) => {
    const b = h('button', { type: 'button' }, text);
    b.addEventListener('pointerdown', (e) => e.stopPropagation());
    b.addEventListener('click', fn);
    return b;
  };
  return {
    el: h('div', {}, el, h('div', { class: 'draw-tools' }, btn('从图片取样', () => file.click()), btn('擦干净', () => { host.set('grid', grid.map(() => 0), 'clear'); host.end(); }), file)),
    update(p) { grid = p.grid as number[]; draw(); },
    note(e) { now = e.step % DRAW_COLS; draw(); },
    reset() { now = -1; draw(); },
  };
}

function textViz(host: VizHost): Viz {
  const area = h('textarea', { class: 'text-edit', rows: 2, maxlength: 200, 'aria-label': '要唱的文字', spellcheck: 'false' });
  const char = h('span', { class: 'text-char', 'aria-hidden': 'true' });
  const stop = (e: Event) => e.stopPropagation();
  area.addEventListener('pointerdown', stop);
  area.addEventListener('keydown', stop);
  area.addEventListener('input', () => host.set('text', area.value, 'text'));
  area.addEventListener('change', () => host.end());
  let chars: string[] = [];
  return {
    el: h('div', { class: 'text-viz' }, area, char),
    update(p) {
      const t = p.text as string;
      if (area.value !== t) area.value = t;
      chars = [...t];
      // 与 textToDegrees 一致：开头的标点会被略去
      while (chars.length && /[\s\p{P}\p{S}]/u.test(chars[0])) chars.shift();
    },
    note(e) { char.textContent = chars[e.step % chars.length] ?? ''; },
    reset() { char.textContent = ''; },
  };
}

function keysViz(host: VizHost): Viz {
  const row = h('div', { class: 'keys-row' });
  for (let i = 0; i < 9; i++) {
    const key = h('button', { type: 'button', 'aria-label': `弹奏第 ${i + 1} 个音` }, 'ASDFGHJKL'[i]);
    key.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      if (e.button !== 0) return;
      const lift = host.pressKey(i);
      const up = (ev: PointerEvent) => {
        if (ev.pointerId !== e.pointerId) return;
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        lift();
      };
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    });
    // 键盘聚焦后按回车：没有“松手”，响一下就好
    key.addEventListener('click', (e) => { if (e.detail === 0) host.pressKey(i)(); });
    row.append(key);
  }
  const midi = h('button', { type: 'button', class: 'keys-midi' }, '连接 MIDI 键盘');
  midi.addEventListener('pointerdown', (e) => e.stopPropagation());
  midi.addEventListener('click', () => host.connectMidi());
  return { el: h('div', { class: 'keys-viz' }, row, midi), update() {} };
}

function curveViz(kind: 'env' | 'lfo'): Viz {
  const W = 192, H = 48;
  const { el, g } = surface(W, H, kind === 'env' ? '包络曲线' : 'LFO 波形');
  let p: Readonly<Params> = {}, shown = -1;
  const noise = [0.2, -0.7, 0.5, 0.9, -0.3, -0.9, 0.1, 0.6, -0.4];
  const draw = (level: number) => {
    g.clearRect(0, 0, W, H);
    g.fillStyle = '#182925';
    g.fillRect(0, 0, W, H);
    g.strokeStyle = C.cv;
    g.lineWidth = 1.8;
    g.beginPath();
    if (kind === 'env') {
      const { a, d, s, r } = p as Record<string, number>;
      const w = [a, d, 0.25, r].map((x, i) => (i === 2 ? 26 : 8 + 40 * Math.sqrt(x / (x + 1.2))));
      const y = (v: number) => H - 5 - v * (H - 11);
      let x = 5;
      g.moveTo(x, y(0));
      g.lineTo((x += w[0]), y(1));
      g.quadraticCurveTo(x + w[1] * 0.3, y(s / 100), (x += w[1]), y(s / 100));
      g.lineTo((x += w[2]), y(s / 100));
      g.quadraticCurveTo(x + w[3] * 0.3, y(0), x + w[3], y(0));
    } else {
      const wave = p.wave as number;
      for (let i = 0; i <= W - 18; i++) {
        const t = (i / (W - 18)) * 2, f = t % 1;
        const k = t * 4, j = Math.floor(k), m = k - j;
        const v = [Math.sin(t * 2 * Math.PI), f < 0.25 ? f * 4 : f < 0.75 ? 2 - f * 4 : f * 4 - 4, f < 0.5 ? f * 2 : f * 2 - 2, f < 0.5 ? 1 : -1, noise[j], noise[j] + ((noise[j + 1] ?? 0) - noise[j]) * m][wave];
        const y = H / 2 - v * (H / 2 - 6) * ((p.depth as number) / 100);
        if (i) g.lineTo(i + 4, y); else g.moveTo(i + 4, y);
      }
    }
    g.stroke();
    g.fillStyle = C.dim;
    g.fillRect(W - 7, 4, 4, H - 8);
    g.fillStyle = C.cv;
    const hgt = (H - 8) * Math.min(1, level);
    g.fillRect(W - 7, H - 4 - hgt, 4, hgt);
  };
  return {
    el,
    update(next) { p = next; shown = -1; draw(0); },
    frame(level) {
      const q = Math.round(level * 40);
      if (q !== shown) { shown = q; draw(level); }
    },
  };
}

export function createViz(type: string, host: VizHost): Viz | null {
  switch (type) {
    case 'prob': return probViz(host);
    case 'euclid': return euclidViz();
    case 'markov': return trailViz();
    case 'cell': return cellViz(host);
    case 'draw': return drawViz(host);
    case 'text': return textViz(host);
    case 'keys': return keysViz(host);
    case 'env': return curveViz('env');
    case 'lfo': return curveViz('lfo');
  }
  return null;
}
