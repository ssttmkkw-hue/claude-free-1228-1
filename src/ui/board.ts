/** 画布：模块卡片、藤蔓连线，以及平移、缩放、选择、接线等全部手势。 */
import type { Engine, PlayedNote } from '../audio/engine';
import { GEO, knobCols, MODULES, moduleSize, mustDef, portOffset, selectCols, type ModuleDef, type ParamValue, type Signal } from '../core/modules';
import { canFreeze, freezeMod, freezeParams } from '../core/freeze';
import { addMod, compatible, connect, connectError, copyMods, disconnect, duplicateMods, findMod, findPort, insertable, insertMod, LABEL_MAX, modName, moveMods, pasteMods, removeMods, renameMod, setParam, toggleMute, type Cable, type Clip, type Mod, type Project } from '../core/project';
import { clamp, flower, h, icon, s, toast } from './dom';
import { createKnob, type Knob } from './knob';
import { parseClip } from './storage';
import type { Store } from './store';
import { createViz, type Viz } from './viz';

export const CATEGORY_CLASS: Record<ModuleDef['category'], string> = { 音序: 'c-note', 声源: 'c-audio', 调制: 'c-cv', 处理: 'c-fx', 输出: 'c-out' };

interface NodeView {
  mod: Mod;
  el: HTMLElement;
  petals: SVGGElement;
  name: HTMLElement;
  kind: HTMLElement;
  knobs: Map<string, Knob>;
  selects: Map<string, HTMLSelectElement>;
  viz: Viz | null;
  level: number;
  shown: number;
}
interface CableView {
  cable: Cable;
  g: SVGGElement;
  paths: SVGPathElement[];
  glow: SVGPathElement;
  cut: SVGGElement;
  plus: SVGGElement;
  shown: number;
}
export interface PortRef {
  mod: string;
  port: string;
  side: 'in' | 'out';
}

export interface BoardHooks {
  pressKey(modId: string, degree: number): () => void;
  connectMidi(): void;
  learn(modId: string, param: string, name: string): void;
  selection(ids: string[]): void;
}

const curvePath = (x1: number, y1: number, x2: number, y2: number) => {
  // 藤蔓：水平伸出，略微下垂；回头接线时绕大一点的弯
  const dx = Math.max(36, Math.abs(x2 - x1) * 0.45, x2 < x1 ? 90 : 0);
  const sag = Math.min(26, Math.abs(x2 - x1) * 0.06);
  return `M${x1},${y1}C${x1 + dx},${y1 + sag} ${x2 - dx},${y2 + sag} ${x2},${y2}`;
};

export class Board {
  readonly el: HTMLElement;
  private world: HTMLElement;
  private cableLayer: SVGGElement;
  private draft: SVGPathElement;
  private marquee: HTMLElement;
  private menu: HTMLElement;
  private nodes = new Map<string, NodeView>();
  private cables = new Map<string, CableView>();
  private view = { x: 0, y: 0, k: 1 };
  private selected = new Set<string>();
  private selectedCable: string | null = null;
  private flash = new Map<string, number>();
  private linking: { from: PortRef; signal: Signal; sticky: boolean } | null = null;
  private pointers = new Map<number, { x: number; y: number }>();
  private lastProject: Project | null = null;
  constructor(private store: Store, private engine: Engine, private hooks: BoardHooks) {
    this.cableLayer = s('g');
    this.draft = s('path', { class: 'draft' });
    this.world = h('div', { class: 'world' }, s('svg', { class: 'cables' }, this.cableLayer));
    // 草稿线画在卡片之上，拖到卡片上方也看得见
    this.world.append(s('svg', { class: 'cables over' }, this.draft));
    this.marquee = h('div', { class: 'marquee', hidden: true });
    this.menu = h('div', { class: 'quick', hidden: true, role: 'dialog', 'aria-label': '选择模块' });
    this.el = h('main', { class: 'board', 'aria-label': '模块画布' }, this.world, this.marquee, this.menu);
    this.bindCanvas();
    store.subscribe((p, why) => {
      if (why === 'load') this.clearSelection();
      this.render(p);
    });
    this.render(store.project);
  }

  // ── 坐标 ──
  private toWorld(cx: number, cy: number): { x: number; y: number } {
    const b = this.el.getBoundingClientRect();
    return { x: (cx - b.left - this.view.x) / this.view.k, y: (cy - b.top - this.view.y) / this.view.k };
  }
  private applyView(): void {
    const { x, y, k } = this.view;
    this.world.style.transform = `translate(${x}px,${y}px) scale(${k})`;
    this.el.classList.toggle('far', k < 0.62);
    this.el.style.backgroundPosition = `${x}px ${y}px`;
    const grid = k < 0.62 ? 64 : 32;
    this.el.style.backgroundSize = `${grid * k}px ${grid * k}px`;
    this.closeMenu();
  }
  zoomAt(factor: number, cx?: number, cy?: number): void {
    const b = this.el.getBoundingClientRect();
    const px = (cx ?? b.left + b.width / 2) - b.left;
    const py = (cy ?? b.top + b.height / 2) - b.top;
    const k = clamp(this.view.k * factor, 0.12, 2);
    const f = k / this.view.k;
    this.view = { x: px - (px - this.view.x) * f, y: py - (py - this.view.y) * f, k };
    this.applyView();
  }
  /** 画布的宽高比，供自动布局参考；太极端时收敛一些 */
  get aspect(): number {
    const b = this.el.getBoundingClientRect();
    return b.height ? clamp(b.width / b.height, 0.6, 2.4) : 1.75;
  }
  /** 把全部模块放进视野 */
  fit(max = 1): void {
    const { mods } = this.store.project;
    const b = this.el.getBoundingClientRect();
    if (!mods.length || !b.width) return;
    const height = b.height - this.bottomInset;
    const box = mods.map((m) => ({ x: m.x, y: m.y, ...moduleSize(m.type) }));
    const x0 = Math.min(...box.map((m) => m.x)), y0 = Math.min(...box.map((m) => m.y));
    const x1 = Math.max(...box.map((m) => m.x + m.w)), y1 = Math.max(...box.map((m) => m.y + m.h));
    const k = clamp(Math.min((b.width - 48) / (x1 - x0), (height - 48) / (y1 - y0)), 0.12, max);
    this.view = { k, x: (b.width - (x0 + x1) * k) / 2, y: (height - (y0 + y1) * k) / 2 };
    this.applyView();
  }
  portPosition(ref: PortRef): { x: number; y: number } | null {
    const m = findMod(this.store.project, ref.mod);
    if (!m) return null;
    const o = portOffset(m.type, ref.side, ref.port);
    return { x: m.x + o.x, y: m.y + o.y };
  }

  // ── 渲染 ──
  private render(p: Project): void {
    if (p === this.lastProject) return;
    this.lastProject = p;
    let stale = false;
    const ids = new Set(p.mods.map((m) => m.id));
    for (const [id, v] of this.nodes) {
      if (ids.has(id) && findMod(p, id)!.type === v.mod.type) continue;
      v.el.remove();
      this.nodes.delete(id);
      if (this.selected.delete(id)) stale = true;
    }
    for (const m of p.mods) {
      let v = this.nodes.get(m.id);
      if (!v) {
        v = this.createNode(m);
        this.nodes.set(m.id, v);
        this.world.insertBefore(v.el, this.world.lastElementChild);
        this.updateNode(v, m);
      } else if (v.mod !== m) {
        if (v.mod.label !== m.label && this.selected.has(m.id)) stale = true;
        this.updateNode(v, m);
      }
    }
    const cids = new Set(p.cables.map((c) => c.id));
    for (const [id, v] of this.cables) {
      if (cids.has(id)) continue;
      v.g.remove();
      this.cables.delete(id);
      if (this.selectedCable === id) this.selectedCable = null;
    }
    const wired = new Set<string>();
    for (const c of p.cables) {
      wired.add(`${c.from}|out|${c.fromPort}`).add(`${c.to}|in|${c.toPort}`);
      let v = this.cables.get(c.id);
      if (v && (v.cable.from !== c.from || v.cable.to !== c.to || v.cable.fromPort !== c.fromPort || v.cable.toPort !== c.toPort)) {
        v.g.remove();
        v = undefined;
      }
      if (!v) this.cables.set(c.id, (v = this.createCable(c, p)));
      this.placeCable(v);
    }
    for (const el of this.world.querySelectorAll<HTMLElement>('.port')) {
      el.classList.toggle('wired', wired.has(`${el.dataset.mod}|${el.dataset.side}|${el.dataset.port}`));
    }
    // 正在接线的模块没了，线头也该收回
    if (this.linking && !ids.has(this.linking.from.mod)) this.endLink();
    // 选中的模块被删或改名：操作栏和示波器跟着更新
    if (stale) this.hooks.selection(this.selection);
  }

  private set(id: string, key: string, value: ParamValue, gesture = key): void {
    this.store.edit(setParam(this.store.project, id, key, value), `${id}.${gesture}`);
  }

  private createNode(m: Mod): NodeView {
    const def = mustDef(m.type);
    const size = moduleSize(m.type);
    const badge = flower(def.petals, '');
    const name = h('span', { class: 'node-name' });
    const kind = h('span', { class: 'node-kind' });
    const head = h('header', {}, badge, name, kind);
    head.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      if (!(e.target as Element).closest('button,input')) this.rename(m.id);
    });
    if (m.type !== 'out') {
      const mute = h('button', { type: 'button', class: 'node-mute', 'aria-label': `静音${def.name}`, title: '只让这个模块安静', 'aria-pressed': 'false' }, icon('mute'));
      mute.addEventListener('pointerdown', (e) => e.stopPropagation());
      mute.addEventListener('click', () => this.store.edit(toggleMute(this.store.project, m.id)));
      head.append(mute);
      const del = h('button', { type: 'button', class: 'node-del', 'aria-label': `删除${def.name}`, title: '删除' }, icon('close'));
      del.addEventListener('pointerdown', (e) => e.stopPropagation());
      del.addEventListener('click', () => this.store.edit(removeMods(this.store.project, [m.id])));
      head.append(del);
    }
    const el = h('section', { class: `node ${CATEGORY_CLASS[def.category]}`, style: `width:${size.w}px;height:${size.h}px`, 'data-id': m.id, 'aria-label': def.name }, head);
    head.title = `${def.hint}（双击改名）`;

    const rows = Math.max(def.inputs.length, def.outputs.length);
    const ports = h('div', { class: 'ports', style: `height:${rows * GEO.port}px` });
    for (const side of ['in', 'out'] as const) {
      (side === 'in' ? def.inputs : def.outputs).forEach((pt, i) => {
        const b = h('button', { type: 'button', class: `port ${side} sig-${pt.signal}`, 'data-mod': m.id, 'data-port': pt.id, 'data-side': side, style: `top:${i * GEO.port}px`, 'aria-label': `${def.name}的${side === 'in' ? '输入' : '输出'}：${pt.name}` }, h('i'), h('span', {}, pt.name));
        b.addEventListener('pointerdown', (e) => this.portDown(e, { mod: m.id, port: pt.id, side }));
        b.addEventListener('click', (e) => e.detail === 0 && this.portClick({ mod: m.id, port: pt.id, side }));
        ports.append(b);
      });
    }
    el.append(ports);

    const end = () => this.store.seal();
    const viz = createViz(m.type, {
      set: (key, value, gesture) => this.set(m.id, key, value, gesture),
      end,
      pressKey: (deg) => this.hooks.pressKey(m.id, deg),
      connectMidi: () => this.hooks.connectMidi(),
      cells: () => this.engine.cellsOf(m.id),
    });
    if (viz) el.append(h('div', { class: 'extra', style: `height:${def.extra}px` }, viz.el));

    const selects = new Map<string, HTMLSelectElement>();
    const knobs = new Map<string, Knob>();
    const selBox = h('div', { class: 'selects', style: `grid-template-columns:repeat(${selectCols(def)},1fr)` });
    const knobBox = h('div', { class: 'knobs', style: `grid-template-columns:repeat(${knobCols(def)},1fr)` });
    for (const d of def.params) {
      if (d.kind === 'select') {
        const sel = h('select', { 'aria-label': d.name }, ...d.options.map((o, i) => h('option', { value: i }, o)));
        sel.addEventListener('change', () => { this.set(m.id, d.id, Number(sel.value)); end(); });
        selects.set(d.id, sel);
        selBox.append(h('label', { class: 'field' }, h('span', {}, d.name), sel));
      } else if (d.kind === 'knob') {
        const k = createKnob(d, (v) => this.set(m.id, d.id, v), end, () => this.hooks.learn(m.id, d.id, `${modName(this.nodes.get(m.id)!.mod)} · ${d.name}`));
        knobs.set(d.id, k);
        knobBox.append(k.el);
      }
    }
    if (selects.size) el.append(selBox);
    if (knobs.size) el.append(knobBox);
    el.addEventListener('pointerdown', (e) => this.nodeDown(e, m.id));
    return { mod: m, el, petals: badge.querySelector('.petals')!, name, kind, knobs, selects, viz, level: 0, shown: -1 };
  }

  private updateNode(v: NodeView, m: Mod): void {
    const fresh = v.shown === -1;
    if (fresh || v.mod.x !== m.x || v.mod.y !== m.y) v.el.style.transform = `translate(${m.x}px,${m.y}px)`;
    if (fresh || v.mod.muted !== m.muted) {
      v.el.classList.toggle('muted', !!m.muted);
      v.el.querySelector('.node-mute')?.setAttribute('aria-pressed', String(!!m.muted));
    }
    if (fresh || v.mod.label !== m.label) {
      v.name.textContent = modName(m);
      v.kind.textContent = m.label ? mustDef(m.type).name : '';
    }
    if (fresh || v.mod.params !== m.params) {
      for (const [k, knob] of v.knobs) knob.set(m.params[k] as number);
      for (const [k, sel] of v.selects) sel.value = String(m.params[k]);
      v.viz?.update(m.params);
    }
    v.mod = m;
  }

  private rename(id: string): void {
    const v = this.nodes.get(id);
    if (!v) return;
    const input = h('input', { class: 'node-rename', maxlength: LABEL_MAX, 'aria-label': '模块名字', placeholder: mustDef(v.mod.type).name });
    input.value = v.mod.label ?? '';
    v.name.replaceWith(input);
    let done = false;
    const close = (keep: boolean) => {
      if (done) return;
      done = true;
      input.replaceWith(v.name);
      if (keep && input.value.trim() !== (v.mod.label ?? '')) this.store.edit(renameMod(this.store.project, id, input.value));
    };
    input.addEventListener('pointerdown', (e) => e.stopPropagation());
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter' && !e.isComposing) close(true);
      if (e.key === 'Escape') close(false);
    });
    input.addEventListener('blur', () => close(true));
    input.focus();
    input.select();
  }

  private createCable(c: Cable, p: Project): CableView {
    const signal = findPort(findMod(p, c.from)!.type, 'out', c.fromPort)!.signal;
    const glow = s('path', { class: 'glow' });
    const line = s('path', { class: 'line' });
    const hit = s('path', { class: 'hit' });
    const cut = s('g', { class: 'cut', role: 'button', 'aria-label': '剪断连线' }, s('circle', { r: 11 }), s('path', { d: 'M-4,-4L4,4M4,-4L-4,4' }));
    const plus = s('g', { class: 'cut plus', role: 'button', 'aria-label': '在这根线中间插入模块' }, s('title', {}, '在中间插入模块'), s('circle', { r: 11 }), s('path', { d: 'M-5,0H5M0,-5V5' }));
    const g = s('g', { class: `cable sig-${signal}`, 'data-id': c.id }, glow, line, hit, cut, plus);
    // 按钮长在碰到线的地方：线的中点可能正好被卡片盖住
    const bring = (e: PointerEvent) => {
      const w = this.toWorld(e.clientX, e.clientY);
      this.placeButtons(this.cables.get(c.id)!, w.x, w.y - 20);
    };
    g.addEventListener('pointerenter', bring);
    hit.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      bring(e);
      this.clearSelection();
      this.selectedCable = c.id;
      g.classList.add('sel');
    });
    cut.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      this.store.edit(disconnect(this.store.project, c.id));
    });
    plus.addEventListener('pointerdown', (e) => e.stopPropagation());
    plus.addEventListener('click', (e) => this.openInsert(e.clientX, e.clientY, c));
    this.cableLayer.append(g);
    return { cable: c, g, paths: [glow, line, hit], glow, cut, plus, shown: -1 };
  }
  private placeCable(v: CableView): void {
    const { cable: c } = v;
    const a = this.portPosition({ mod: c.from, port: c.fromPort, side: 'out' });
    const b = this.portPosition({ mod: c.to, port: c.toPort, side: 'in' });
    if (!a || !b) return;
    const d = curvePath(a.x, a.y, b.x, b.y);
    if (v.paths[0].getAttribute('d') === d) return;
    for (const p of v.paths) p.setAttribute('d', d);
    const mid = this.cableMiddle(a, b);
    this.placeButtons(v, mid.x, mid.y);
  }
  private placeButtons(v: CableView, x: number, y: number): void {
    v.cut.setAttribute('transform', `translate(${x - 12},${y})`);
    v.plus.setAttribute('transform', `translate(${x + 12},${y})`);
  }

  private cableMiddle(a: { x: number; y: number }, b: { x: number; y: number }): { x: number; y: number } {
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 + Math.min(20, Math.abs(b.x - a.x) * 0.045) };
  }

  // ── 逐帧动画 ──
  notes(list: PlayedNote[]): void {
    for (const e of list) {
      this.flash.set(e.from, Math.max(this.flash.get(e.from) ?? 0, 0.35 + 0.65 * e.vel));
      this.nodes.get(e.from)?.viz?.note?.(e);
    }
  }
  resetPlayheads(): void {
    this.flash.clear();
    for (const v of this.nodes.values()) v.viz?.reset?.();
  }
  frame(dt: number): void {
    const fall = Math.exp(-dt / 0.16);
    for (const [id, v] of this.nodes) {
      const note = this.flash.get(id);
      const raw = note ?? clamp((this.engine.level(id) * 3.2) ** 0.7, 0, 1);
      v.level = Math.max(raw, v.level * fall);
      if (note !== undefined) this.flash.set(id, note * fall);
      const q = Math.round(v.level * 24) / 24;
      if (q !== v.shown) {
        v.shown = q;
        // 花瓣随信号开合
        v.petals.style.transform = `scale(${0.62 + 0.45 * q}) rotate(${q * 22}deg)`;
        v.petals.style.opacity = String(0.55 + 0.45 * q);
      }
      v.viz?.frame?.(v.level);
    }
    for (const v of this.cables.values()) {
      const q = this.nodes.get(v.cable.from)?.shown ?? 0;
      if (q === v.shown) continue;
      v.shown = q;
      v.glow.style.opacity = String(q * 0.55);
      v.glow.style.strokeWidth = String(4 + q * 9);
      v.g.style.setProperty('--lit', String(0.5 + q * 0.5));
    }
  }

  // ── 选择 ──
  get selection(): string[] {
    return [...this.selected];
  }
  private setSelection(ids: Iterable<string>): void {
    this.cables.get(this.selectedCable ?? '')?.g.classList.remove('sel');
    this.selectedCable = null;
    this.selected = new Set(ids);
    for (const [id, v] of this.nodes) v.el.classList.toggle('sel', this.selected.has(id));
    this.hooks.selection(this.selection);
  }
  clearSelection(): void {
    this.setSelection([]);
  }
  selectAll(): void {
    this.setSelection(this.nodes.keys());
  }
  deleteSelection(): void {
    if (this.selectedCable) this.store.edit(disconnect(this.store.project, this.selectedCable));
    else if (this.selected.size) {
      if (this.selected.size === 1 && this.nodes.get(this.selection[0])?.mod.type === 'out') toast('主输出是花园的根，不能删除');
      this.store.edit(removeMods(this.store.project, this.selected));
    }
    this.hooks.selection(this.selection);
  }
  duplicateSelection(): void {
    const { project, ids } = duplicateMods(this.store.project, this.selection);
    const want = this.copyClip().mods.length;
    if (ids.length < want) toast('模块太多了，没能全部复制');
    else if (!want && this.selected.size) toast('主输出只能有一个，不能复制');
    if (!ids.length) return;
    this.store.edit(project);
    this.setSelection(ids);
  }
  /** 用方向键挪动所选模块；没有选中模块时返回 false */
  nudge(dx: number, dy: number): boolean {
    const mods = this.selection.flatMap((id) => findMod(this.store.project, id) ?? []);
    if (!mods.length) return false;
    this.store.edit(moveMods(this.store.project, new Map(mods.map((m) => [m.id, { x: m.x + dx, y: m.y + dy }]))), 'nudge');
    return true;
  }
  /** 所选的是不是一个能定格的音符模块；是则返回它的编号 */
  get freezable(): string | null {
    const m = this.selected.size === 1 ? findMod(this.store.project, this.selection[0]) : undefined;
    return m && canFreeze(m.type) ? m.id : null;
  }
  /** 把所选模块刚才响过的 16 步变成一块画布旋律 */
  freeze(): void {
    const id = this.freezable;
    const p = this.store.project;
    const params = id && freezeParams(p, id, this.engine.heard(id));
    if (!id || !params) return toast('还没听到它的音符。先播放一会儿，遇到喜欢的再按“定格”');
    const m = findMod(p, id)!;
    const size = moduleSize('draw');
    const at = this.freeSpot(m.x, m.y + moduleSize(m.type).h + 24, size);
    const done = freezeMod(p, id, params, at.x, at.y);
    if (!done) return toast('模块太多了，先删掉几个吧');
    this.store.edit(done.project);
    this.setSelection([done.id]);
    this.reveal(at, size);
    toast(m.type === 'keys' ? '刚才弹的已变成循环图案，可以接着往上弹' : '已定格刚才的 16 步，从这里起由它演奏。原来的模块还留着');
  }
  copyClip(): Clip {
    return copyMods(this.store.project, this.selected);
  }
  /** 所选模块的文字形式，可贴到另一个标签页，也可以发给别人 */
  copyText(): string | null {
    const clip = this.copyClip();
    return clip.mods.length ? JSON.stringify(clip) : null;
  }
  /** 把 copyText 的结果种到视野中央；不是声纹花园的内容就返回 false */
  pasteText(text: string): boolean {
    try {
      return this.plant(parseClip(JSON.parse(text)));
    } catch {
      return false;
    }
  }
  /** 把一组模块种到视野中央并选中 */
  plant(clip: Clip): boolean {
    if (!clip.mods.length) return false;
    const box = clip.mods.map((m) => ({ x: m.x, y: m.y, ...moduleSize(m.type) }));
    const x0 = Math.min(...box.map((b) => b.x)), y0 = Math.min(...box.map((b) => b.y));
    const size = { w: Math.max(...box.map((b) => b.x + b.w)) - x0, h: Math.max(...box.map((b) => b.y + b.h)) - y0 };
    const v = this.visible();
    // 整组找一块空地，别压住已有的模块
    const spot = this.freeSpot((v.x0 + v.x1 - size.w) / 2, (v.y0 + v.y1 - size.h) / 2, size);
    const { project, ids } = pasteMods(this.store.project, clip, spot.x - x0, spot.y - y0);
    if (ids.length < clip.mods.length) toast('模块太多了，没能全部贴上');
    if (!ids.length) return true;
    this.store.edit(project);
    this.setSelection(ids);
    this.reveal(spot, size);
    return true;
  }
  cancel(): void {
    this.closeMenu();
    if (this.linking) this.endLink();
    else this.clearSelection();
  }

  // ── 添加 ──
  /** 在指定屏幕位置（缺省为视野中央附近的空位）种下一个模块 */
  add(type: string, at?: { x: number; y: number }): string | null {
    const b = this.el.getBoundingClientRect();
    const size = moduleSize(type);
    const c = this.toWorld(at?.x ?? b.left + b.width / 2, at?.y ?? b.top + b.height / 2);
    let x = c.x - size.w / 2;
    let y = at ? c.y - GEO.head / 2 : c.y - size.h / 2;
    if (!at) ({ x, y } = this.freeSpot(x, y, size));
    const added = addMod(this.store.project, type, x, y);
    if (!added) {
      toast(type === 'out' ? '主输出只能有一个，它已经在画布上了' : '模块太多了，先删掉几个吧');
      return null;
    }
    this.store.edit(added.project);
    this.setSelection([added.id]);
    this.reveal({ x, y }, size);
    return added.id;
  }
  /** 新种下的东西若不在视野里，就退远一些看到全部 */
  private reveal({ x, y }: { x: number; y: number }, size: { w: number; h: number }): void {
    const { x0, y0, x1, y1 } = this.visible();
    if (x < x0 || y < y0 || x + size.w > x1 || y + size.h > y1) this.fit(this.view.k);
  }
  /** 当前视野在画布坐标里的范围（让开底部的引导卡片） */
  private visible(): { x0: number; y0: number; x1: number; y1: number } {
    const b = this.el.getBoundingClientRect();
    const p = this.toWorld(b.left, b.top);
    const q = this.toWorld(b.right, b.bottom - this.bottomInset);
    return { x0: p.x, y0: p.y, x1: q.x, y1: q.y };
  }
  private get bottomInset(): number {
    const tour = this.el.querySelector<HTMLElement>('.tour:not([hidden])');
    return tour ? tour.offsetHeight + 24 : 0;
  }
  private freeSpot(x0: number, y0: number, size: { w: number; h: number }): { x: number; y: number } {
    const boxes = this.store.project.mods.map((m) => ({ x: m.x, y: m.y, ...moduleSize(m.type) }));
    const free = (x: number, y: number) => boxes.every((b) => x + size.w + 20 <= b.x || b.x + b.w + 20 <= x || y + size.h + 20 <= b.y || b.y + b.h + 20 <= y);
    const v = this.visible();
    const inside = (x: number, y: number) => x > v.x0 + 12 && y > v.y0 + 12 && x + size.w < v.x1 - 12 && y + size.h < v.y1 - 12;
    // 先在视野里找空位，实在没有再往外扩；从左侧开始找，因为信号从左往右流
    for (const ok of [(x: number, y: number) => free(x, y) && inside(x, y), free]) {
      for (let ring = 0; ring < 24; ring++) {
        for (let i = 0; i < Math.max(1, ring * 6); i++) {
          const a = (i / Math.max(1, ring * 6)) * Math.PI * 2 + Math.PI;
          const x = x0 + Math.cos(a) * ring * 60, y = y0 + Math.sin(a) * ring * 48;
          if (ok(x, y)) return { x, y };
        }
      }
    }
    return { x: x0, y: y0 };
  }

  // ── 接线 ──
  private signalOf(r: PortRef): Signal {
    return findPort(findMod(this.store.project, r.mod)!.type, r.side, r.port)!.signal;
  }
  private beginLink(from: PortRef, sticky: boolean): void {
    const signal = this.signalOf(from);
    this.linking = { from, signal, sticky };
    this.draft.setAttribute('class', `draft on sig-${signal}`);
    this.el.classList.add('linking');
    for (const el of this.world.querySelectorAll<HTMLElement>('.port')) {
      const to: PortRef = { mod: el.dataset.mod!, port: el.dataset.port!, side: el.dataset.side as 'in' | 'out' };
      el.classList.toggle('can', this.linkError(from, to) === null);
      el.classList.toggle('from', to.mod === from.mod && to.port === from.port && to.side === from.side);
    }
  }
  private endLink(): void {
    this.linking = null;
    this.draft.setAttribute('class', 'draft');
    this.draft.removeAttribute('d');
    this.el.classList.remove('linking');
    for (const el of this.world.querySelectorAll('.can,.from,.near')) el.classList.remove('can', 'from', 'near');
  }
  private linkError(a: PortRef, b: PortRef): string | null {
    if (a.side === b.side) return '要从输出连到输入';
    const [o, i] = a.side === 'out' ? [a, b] : [b, a];
    return connectError(this.store.project, o.mod, o.port, i.mod, i.port);
  }
  private finishLink(to: PortRef): void {
    const { from } = this.linking!;
    // 再点一次同一个口，等于取消
    if (from.mod === to.mod && from.port === to.port && from.side === to.side) return;
    const err = this.linkError(from, to);
    if (err) toast(err);
    else {
      const [o, i] = from.side === 'out' ? [from, to] : [to, from];
      this.store.edit(connect(this.store.project, o.mod, o.port, i.mod, i.port).project);
    }
  }
  /** 找落点：先看最近的端口，再看是否落在某张卡片上 */
  private dropTarget(cx: number, cy: number): PortRef | null {
    const w = this.toWorld(cx, cy);
    const from = this.linking!.from;
    const side = from.side === 'out' ? 'in' : 'out';
    let best: PortRef | null = null;
    let near: PortRef | null = null;
    const reach = Math.max(22, 26 / this.view.k);
    let dist = reach, nearDist = reach;
    for (const m of this.store.project.mods) {
      for (const pt of side === 'in' ? mustDef(m.type).inputs : mustDef(m.type).outputs) {
        const ref: PortRef = { mod: m.id, port: pt.id, side };
        const pos = this.portPosition(ref)!;
        const d = Math.hypot(pos.x - w.x, pos.y - w.y);
        // 缩小后几个圆点挤在一起：优先认接得上的那个
        if (d < dist && this.linkError(from, ref) === null) { dist = d; best = ref; }
        if (d < nearDist) { nearDist = d; near = ref; }
      }
    }
    if (best || near) return best ?? near;
    for (const m of [...this.store.project.mods].reverse()) {
      const size = moduleSize(m.type);
      if (m.id === from.mod || w.x < m.x || w.y < m.y || w.x > m.x + size.w || w.y > m.y + size.h) continue;
      const all = (side === 'in' ? mustDef(m.type).inputs : mustDef(m.type).outputs).map((pt): PortRef => ({ mod: m.id, port: pt.id, side })).filter((r) => this.linkError(from, r) === null);
      const free = all.find((r) => !this.store.project.cables.some((c) => c.to === r.mod && c.toPort === r.port));
      return free ?? all[0] ?? null;
    }
    return null;
  }
  private drawDraft(cx: number, cy: number): void {
    const { from } = this.linking!;
    const a = this.portPosition(from);
    if (!a) return;
    const target = this.dropTarget(cx, cy);
    const ok = target && this.linkError(from, target) === null ? target : null;
    const b = (ok && this.portPosition(ok)) ?? this.toWorld(cx, cy);
    this.draft.setAttribute('d', from.side === 'out' ? curvePath(a.x, a.y, b.x, b.y) : curvePath(b.x, b.y, a.x, a.y));
    for (const el of this.world.querySelectorAll('.near')) el.classList.remove('near');
    if (ok) this.world.querySelector(`.port[data-mod="${ok.mod}"][data-side="${ok.side}"][data-port="${ok.port}"]`)?.classList.add('near');
  }
  private portDown(e: PointerEvent, ref: PortRef): void {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    this.closeMenu();
    if (this.linking?.sticky) {
      this.finishLink(ref);
      this.endLink();
      return;
    }
    let from = ref;
    // 从已接线的输入口往外拖：拔起那根线，改接别处
    const existing = ref.side === 'in' ? this.store.project.cables.findLast((c) => c.to === ref.mod && c.toPort === ref.port) : undefined;
    const x0 = e.clientX, y0 = e.clientY;
    let moved = false;
    /** 中途取消时，把拔起的线插回去 */
    const putBack = () => {
      if (moved && existing) this.store.edit(connect(this.store.project, existing.from, existing.fromPort, existing.to, existing.toPort).project, 'relink');
      this.store.seal();
    };
    this.beginLink(from, false);
    const move = (ev: PointerEvent) => {
      // 拖到一半按了 Esc
      if (ev.pointerId !== e.pointerId || !this.linking) return;
      if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
      if (!moved) {
        moved = true;
        if (existing) {
          from = { mod: existing.from, port: existing.fromPort, side: 'out' };
          this.store.edit(disconnect(this.store.project, existing.id), 'relink');
          this.beginLink(from, false);
        }
      }
      this.drawDraft(ev.clientX, ev.clientY);
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (!this.linking) return putBack();
      if (ev.type === 'pointercancel') {
        this.endLink();
        return putBack();
      }
      if (!moved) {
        // 单击端口：进入“点一下、再点一下”的接线方式
        this.beginLink(from, true);
        return;
      }
      const target = this.dropTarget(ev.clientX, ev.clientY);
      const start = this.linking.from;
      const onNode = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.node');
      if (target) {
        const [o, i] = start.side === 'out' ? [start, target] : [target, start];
        const err = this.linkError(start, target);
        if (err) toast(err);
        else this.store.edit(connect(this.store.project, o.mod, o.port, i.mod, i.port).project, existing ? 'relink' : null);
      } else if (!onNode && !existing) this.openMenu(ev.clientX, ev.clientY, start);
      else if (onNode && (onNode as HTMLElement).dataset.id !== start.mod) toast(this.signalOf(start) === 'note' ? '这个模块不接受音符线' : '这个模块没有可接的口');
      this.store.seal();
      this.endLink();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }
  private portClick(ref: PortRef): void {
    if (this.linking) {
      this.finishLink(ref);
      this.endLink();
    } else this.beginLink(ref, true);
  }

  /** 把线头丢在空地上：列出能接的模块，选一个就种下并接好 */
  private openMenu(cx: number, cy: number, from: PortRef | null): void {
    const signal = from && this.signalOf(from);
    const fits = MODULES.filter((d) => d.type !== 'out' && (!from || (from.side === 'out' ? d.inputs : d.outputs).some((x) => compatible(x.signal, signal!))));
    this.showMenu(cx, cy, from ? '接到新的…' : '在这里种下…', fits, (d) => {
      const w = this.toWorld(cx, cy);
      const ports = from?.side === 'out' ? d.inputs : d.outputs;
      const pt = from && (ports.find((x) => x.signal === signal) ?? ports.find((x) => compatible(x.signal, signal!))!);
      const o = pt ? portOffset(d.type, from!.side === 'out' ? 'in' : 'out', pt.id) : { x: 0, y: 0 };
      const added = addMod(this.store.project, d.type, w.x - o.x, w.y - o.y);
      if (!added) return toast('模块太多了，先删掉几个吧');
      let p = added.project;
      if (from && pt) p = from.side === 'out' ? connect(p, from.mod, from.port, added.id, pt.id).project : connect(p, added.id, pt.id, from.mod, from.port).project;
      this.store.edit(p);
      this.setSelection([added.id]);
    });
  }
  /** 点了线上的加号：列出能插进中间的模块 */
  private openInsert(cx: number, cy: number, c: Cable): void {
    this.showMenu(cx, cy, '在中间插入…', insertable(this.store.project, c), (d) => {
      const a = this.portPosition({ mod: c.from, port: c.fromPort, side: 'out' });
      const b = this.portPosition({ mod: c.to, port: c.toPort, side: 'in' });
      if (!a || !b) return;
      const size = moduleSize(d.type);
      const mid = this.cableMiddle(a, b);
      const at = this.freeSpot(mid.x - size.w / 2, mid.y - size.h / 2, size);
      const done = insertMod(this.store.project, c.id, d.type, at.x, at.y);
      if (!done) return toast('模块或连线太多了，先删掉几个吧');
      this.store.edit(done.project);
      this.setSelection([done.id]);
      this.reveal(at, size);
    });
  }
  /** 就地弹出模块清单：可以打字筛选，方向键挑选，回车种下 */
  private showMenu(cx: number, cy: number, title: string, fits: readonly ModuleDef[], choose: (d: ModuleDef) => void): void {
    const b = this.el.getBoundingClientRect();
    const items = fits.map((d) => {
      const el = h('button', { type: 'button', title: d.hint, class: CATEGORY_CLASS[d.category] }, flower(d.petals, ''), d.name);
      el.addEventListener('click', () => {
        this.closeMenu();
        choose(d);
      });
      return { el, text: `${d.name} ${d.type} ${d.category}`.toLowerCase() };
    });
    const none = h('p', { hidden: true }, '没有这样的模块');
    const find = h('input', { type: 'text', placeholder: '打字筛选', 'aria-label': '筛选模块', spellcheck: 'false', hidden: items.length < 8 });
    const shown = () => items.filter((x) => !x.el.hidden).map((x) => x.el);
    find.addEventListener('input', () => {
      const q = find.value.trim().toLowerCase();
      for (const x of items) x.el.hidden = !x.text.includes(q);
      none.hidden = shown().length > 0;
    });
    this.menu.onkeydown = (e) => {
      const typing = e.target === find;
      const step = { ArrowDown: 2, ArrowUp: -2, ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (e.isComposing) return;
      if (e.key === 'Escape') this.closeMenu();
      else if (e.key === 'Enter' && typing) shown()[0]?.click();
      else if (step && !(typing && e.key !== 'ArrowDown')) {
        const list = shown();
        const next = typing ? 0 : list.indexOf(e.target as HTMLButtonElement) + step;
        if (next < 0 && !find.hidden) find.focus();
        else list[clamp(next, 0, list.length - 1)]?.focus();
      } else {
        // 停在按钮上直接打字，也算筛选
        if (!typing && !find.hidden && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'Backspace' || (e.key.length === 1 && e.key !== ' '))) {
          find.focus();
          e.stopPropagation();
        }
        return;
      }
      e.preventDefault();
      e.stopPropagation();
    };
    this.menu.replaceChildren(h('p', {}, title), find, ...items.map((x) => x.el), none);
    this.menu.hidden = false;
    this.menu.style.left = `${clamp(cx - b.left, 8, Math.max(8, b.width - this.menu.offsetWidth - 8))}px`;
    this.menu.style.top = `${clamp(cy - b.top, 8, Math.max(8, b.height - this.menu.offsetHeight - 8))}px`;
    // 触屏上聚焦输入框会弹出软键盘，把清单挡住
    (find.hidden || !matchMedia('(hover: hover)').matches ? items[0]?.el : find)?.focus({ preventScroll: true });
  }
  private closeMenu(): void {
    if (this.menu.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
    this.menu.hidden = true;
  }

  // ── 拖动卡片 ──
  private nodeDown(e: PointerEvent, id: string): void {
    if (e.button !== 0) return;
    e.stopPropagation();
    this.closeMenu();
    if (this.linking?.sticky) {
      const t = this.dropTarget(e.clientX, e.clientY);
      if (t) this.finishLink(t);
      this.endLink();
      return;
    }
    if (e.shiftKey) {
      const next = new Set(this.selected);
      if (!next.delete(id)) next.add(id);
      this.setSelection(next);
      return;
    }
    if (!this.selected.has(id)) this.setSelection([id]);
    // 让最近碰过的卡片浮到上面
    const el = this.nodes.get(id)!.el;
    el.style.zIndex = String((Board.top += 1));
    if ((e.target as Element).closest('select,input,textarea,button,.knob')) return;
    const start = new Map(this.selection.map((i) => [i, { x: findMod(this.store.project, i)!.x, y: findMod(this.store.project, i)!.y }]));
    const x0 = e.clientX, y0 = e.clientY;
    let moved = false;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      const dx = (ev.clientX - x0) / this.view.k, dy = (ev.clientY - y0) / this.view.k;
      if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return;
      moved = true;
      this.store.edit(moveMods(this.store.project, new Map([...start].filter(([i]) => findMod(this.store.project, i)).map(([i, p]) => [i, { x: Math.round((p.x + dx) / 4) * 4, y: Math.round((p.y + dy) / 4) * 4 }]))), 'move');
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      this.store.seal();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }
  private static top = 1;

  // ── 画布手势 ──
  private bindCanvas(): void {
    this.menu.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.menu.addEventListener('wheel', (e) => e.stopPropagation());
    this.el.addEventListener('wheel', (e) => {
      e.preventDefault();
      // 鼠标滚轮和双指捏合缩放；触控板双指滑动平移
      const mouse = e.deltaMode === 1 || (e.deltaX === 0 && Math.abs(e.deltaY) >= 50 && Number.isInteger(e.deltaY));
      if (e.ctrlKey || e.metaKey || mouse) {
        const d = e.deltaMode === 1 ? e.deltaY * 30 : e.deltaY;
        this.zoomAt(Math.exp(-clamp(d, -200, 200) * (e.ctrlKey && !mouse ? 0.012 : 0.0016)), e.clientX, e.clientY);
      } else {
        this.view.x -= e.deltaX;
        this.view.y -= e.deltaY;
        this.applyView();
      }
    }, { passive: false });
    this.el.addEventListener('dblclick', (e) => {
      if (e.target === this.el || e.target === this.world || (e.target as Element).classList.contains('cables')) this.openMenu(e.clientX, e.clientY, null);
    });
    this.el.addEventListener('pointerdown', (e) => {
      // 浮在画布上的按钮和引导卡片自己处理点击；一旦捕获指针，它们就收不到 click 了
      if (e.button > 1 || (e.target !== this.el && !this.world.contains(e.target as Node))) return;
      this.closeMenu();
      (document.activeElement as HTMLElement | null)?.blur?.();
      if (this.linking) this.endLink();
      this.el.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (e.shiftKey && this.pointers.size === 1) return this.startMarquee(e);
      if (this.pointers.size === 1 && e.button === 0) this.clearSelection();
      this.el.classList.add('panning');
    });
    this.el.addEventListener('pointermove', (e) => {
      if (this.linking?.sticky) this.drawDraft(e.clientX, e.clientY);
      const last = this.pointers.get(e.pointerId);
      if (!last || !this.marquee.hidden) return;
      const others = [...this.pointers].filter(([id]) => id !== e.pointerId).map(([, p]) => p);
      if (others.length) {
        const o = others[0];
        const before = Math.hypot(last.x - o.x, last.y - o.y), after = Math.hypot(e.clientX - o.x, e.clientY - o.y);
        this.view.x += (e.clientX - last.x) / 2;
        this.view.y += (e.clientY - last.y) / 2;
        if (before > 10) this.zoomAt(after / before, (e.clientX + o.x) / 2, (e.clientY + o.y) / 2);
      } else {
        this.view.x += e.clientX - last.x;
        this.view.y += e.clientY - last.y;
        this.applyView();
      }
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    });
    const up = (e: PointerEvent) => {
      this.pointers.delete(e.pointerId);
      if (!this.pointers.size) this.el.classList.remove('panning');
    };
    this.el.addEventListener('pointerup', up);
    this.el.addEventListener('pointercancel', up);
  }

  private startMarquee(e: PointerEvent): void {
    const b = this.el.getBoundingClientRect();
    const box = this.marquee;
    box.hidden = false;
    const draw = (ev: PointerEvent) => {
      const x = Math.min(e.clientX, ev.clientX), y = Math.min(e.clientY, ev.clientY);
      const w = Math.abs(e.clientX - ev.clientX), hgt = Math.abs(e.clientY - ev.clientY);
      Object.assign(box.style, { left: `${x - b.left}px`, top: `${y - b.top}px`, width: `${w}px`, height: `${hgt}px` });
      const p = this.toWorld(x, y), q = this.toWorld(x + w, y + hgt);
      this.setSelection(this.store.project.mods.filter((m) => {
        const size = moduleSize(m.type);
        return m.x < q.x && m.x + size.w > p.x && m.y < q.y && m.y + size.h > p.y;
      }).map((m) => m.id));
    };
    draw(e);
    const end = () => {
      box.hidden = true;
      this.el.removeEventListener('pointermove', draw);
      this.el.removeEventListener('pointerup', end);
      this.el.removeEventListener('pointercancel', end);
    };
    this.el.addEventListener('pointermove', draw);
    this.el.addEventListener('pointerup', end);
    this.el.addEventListener('pointercancel', end);
  }
}
