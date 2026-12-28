/** 极简 DOM 工具：不引入框架，够用就好。 */
import { safeName } from '../core/stems';

type Child = Node | string | null | undefined | false;
type Props = Record<string, unknown>;

function apply(el: Element, props: Props, kids: Child[]): void {
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids) if (c) el.append(c);
}
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...kids: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  apply(el, props, kids);
  return el;
}
export function s<K extends keyof SVGElementTagNameMap>(tag: K, props: Props = {}, ...kids: Child[]): SVGElementTagNameMap[K] {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  apply(el, props, kids);
  return el;
}

const ICONS = {
  play: 'M8 5.5v13l11-6.5z',
  stop: 'M7 7h10v10H7z',
  sound: 'M4 9.5v5h3.5L12 18.5v-13L7.5 9.5zM15 9a4 4 0 0 1 0 6M17.5 6.5a8 8 0 0 1 0 11',
  mute: 'M4 9.5v5h3.5L12 18.5v-13L7.5 9.5zM15.5 9.5l5 5M20.5 9.5l-5 5',
  undo: 'M9 7L5 11l4 4M5 11h9a5 5 0 0 1 0 10h-3',
  redo: 'M15 7l4 4-4 4M19 11h-9a5 5 0 0 0 0 10h3',
  dice: 'M5 5h14v14H5zM9 9h.01M15 15h.01M12 12h.01M15 9h.01M9 15h.01',
  tidy: 'M4 5h6v5H4zM14 5h6v5h-6zM4 14h6v5H4zM14 14h6v5h-6z',
  fit: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  close: 'M6 6l12 12M18 6L6 18',
  loop: 'M17 3l3 3-3 3M20 6H8a4 4 0 0 0-4 4v1M7 21l-3-3 3-3M4 18h12a4 4 0 0 0 4-4v-1',
  leaf: 'M5 19C5 9 10 5 20 4c0 10-5 15-13 14M5 21c1-5 4-8 9-10',
  copy: 'M8 8h11v11H8zM5 15V5h10',
  ear: 'M7 9a5 5 0 0 1 10 0c0 4-4 4.5-4 8a3 3 0 0 1-5.5 1.6M10 9.5a2 2 0 0 1 4 0c0 1.6-1.8 2-1.8 3.5',
  freeze: 'M12 3v18M4.2 7.5l15.6 9M19.8 7.5l-15.6 9M9.5 4.5L12 7l2.5-2.5M9.5 19.5L12 17l2.5 2.5',
  trash: 'M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13',
} as const;
export type IconName = keyof typeof ICONS;
export function icon(name: IconName): SVGSVGElement {
  const solid = name === 'play' || name === 'stop';
  return s('svg', { viewBox: '0 0 24 24', class: `icon${solid ? ' solid' : ''}`, 'aria-hidden': 'true' }, s('path', { d: ICONS[name] }));
}

/** 模块的花形徽记：花瓣数因模块而异。 */
export function flower(petals: number, cls: string): SVGSVGElement {
  const g = s('g', { class: 'petals' });
  const rx = Math.min(4.2, 15 / petals);
  for (let i = 0; i < petals; i++) g.append(s('ellipse', { cx: 0, cy: -7, rx, ry: 5, transform: `rotate(${(360 / petals) * i})` }));
  return s('svg', { viewBox: '-13 -13 26 26', class: `flower ${cls}`, 'aria-hidden': 'true' }, g, s('circle', { r: 2.6, class: 'pistil' }));
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function toast(text: string): void {
  let el = document.querySelector<HTMLElement>('.toast');
  if (!el) document.body.append((el = h('div', { class: 'toast', role: 'status' })));
  // 打开的 <dialog> 在顶层，提示也得放进去才看得见
  (document.querySelector('dialog[open]') ?? document.body).append(el);
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

export function download(name: string, data: BlobPart, type: string): void {
  const url = URL.createObjectURL(new Blob([data], { type }));
  h('a', { href: url, download: safeName(name) }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
