import type { KnobDef } from '../core/modules';
import { clamp, h, s } from './dom';

const SWEEP = 270;
const R = 13;
const LEN = 2 * Math.PI * R * (SWEEP / 360);

export function toUnit(d: KnobDef, v: number): number {
  return d.log ? Math.log(v / d.min) / Math.log(d.max / d.min) : (v - d.min) / (d.max - d.min);
}
export function fromUnit(d: KnobDef, u: number): number {
  const k = clamp(u, 0, 1);
  const v = d.log ? d.min * (d.max / d.min) ** k : d.min + (d.max - d.min) * k;
  return snap(d, v);
}
function snap(d: KnobDef, v: number): number {
  const x = d.step ? Math.round(v / d.step) * d.step : Number(v.toPrecision(3));
  return clamp(Number(x.toFixed(4)), d.min, d.max);
}
export function formatValue(d: KnobDef, v: number): string {
  if (d.id === 'phrase' && v === 0) return '自由';
  if (d.id === 'loop' && v === 0) return '不循环';
  if (d.unit === 'Hz' && v >= 1000) return `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}kHz`;
  if (d.unit === 's' && v < 1) return `${Math.round(v * 1000)}ms`;
  const n = Math.abs(v) >= 100 || Number.isInteger(v) ? String(Math.round(v)) : v.toFixed(Math.abs(v) < 10 ? (v < 0.1 ? 2 : 1) : 0);
  const sign = d.min < 0 && v > 0 ? '+' : '';
  return `${sign}${n}${d.unit ?? ''}`;
}

/** 读手输的数值，认得显示出来的写法，如 1.2k、300ms */
export function readValue(d: KnobDef, text: string): number {
  const v = parseFloat(text);
  if (d.unit === 'Hz' && /\dk/i.test(text.replace(/\s/g, ''))) return v * 1000;
  if (d.unit === 's' && /ms/i.test(text)) return v / 1000;
  return v;
}

export interface Knob {
  el: HTMLElement;
  set(v: number): void;
}

/** 旋钮：上下拖动、方向键、双击复位、点数值直接输入。 */
export function createKnob(d: KnobDef, onInput: (v: number) => void, onEnd: () => void, onLearn: () => void): Knob {
  let value = d.def;
  const rot = 90 + (360 - SWEEP) / 2;
  const ring = (cls: string) => s('circle', { r: R, class: cls, transform: `rotate(${rot})`, 'stroke-dasharray': `${LEN} 999` });
  const arc = ring('knob-arc');
  const hand = s('line', { y1: -4, y2: -9.5, class: 'knob-hand' });
  const dial = h('div', { class: 'knob-dial', tabindex: 0, role: 'slider', 'aria-label': d.name, 'aria-valuemin': d.min, 'aria-valuemax': d.max },
    s('svg', { viewBox: '-17 -17 34 34' }, ring('knob-track'), arc, hand));
  const label = h('button', { class: 'knob-value', tabindex: -1, type: 'button' });
  const el = h('div', { class: 'knob', title: `${d.name}：上下拖动调节，双击复位，点数值可输入，右键绑定 MIDI 旋钮` }, h('span', { class: 'knob-name' }, d.name), dial, label);

  const show = () => {
    const u = toUnit(d, value);
    // 双极参数从正中往两边画
    const zero = d.min < 0 && d.max > 0 ? toUnit(d, 0) : 0;
    const a = Math.min(u, zero);
    const b = Math.max(u, zero);
    arc.setAttribute('stroke-dasharray', `0 ${a * LEN} ${(b - a) * LEN} 999`);
    hand.setAttribute('transform', `rotate(${(u - 0.5) * SWEEP})`);
    const text = formatValue(d, value);
    label.textContent = text;
    dial.setAttribute('aria-valuenow', String(value));
    dial.setAttribute('aria-valuetext', text);
  };
  const change = (v: number) => {
    const next = snap(d, v);
    if (next === value) return;
    value = next;
    show();
    onInput(next);
  };

  dial.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    dial.focus({ preventScroll: true });
    dial.setPointerCapture(e.pointerId);
    let unit = toUnit(d, value);
    let y = e.clientY;
    let x = e.clientX;
    const move = (ev: PointerEvent) => {
      unit = clamp(unit + ((y - ev.clientY + (ev.clientX - x) * 0.5) / 170) * (ev.shiftKey ? 0.15 : 1), 0, 1);
      y = ev.clientY;
      x = ev.clientX;
      change(fromUnit(d, unit));
    };
    const end = () => {
      dial.removeEventListener('pointermove', move);
      dial.removeEventListener('pointerup', end);
      dial.removeEventListener('pointercancel', end);
      onEnd();
    };
    dial.addEventListener('pointermove', move);
    dial.addEventListener('pointerup', end);
    dial.addEventListener('pointercancel', end);
  });
  dial.addEventListener('dblclick', (e) => {
    e.stopPropagation();
    change(d.def);
    onEnd();
  });
  dial.addEventListener('keydown', (e) => {
    const dir = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 5, PageDown: -5 }[e.key];
    if (e.key === 'Home') change(d.min);
    else if (e.key === 'End') change(d.max);
    else if (e.key === 'Enter') label.click();
    else if (dir === undefined) return;
    else {
      const by = fromUnit(d, toUnit(d, value) + dir * 0.02);
      const min = d.step && !d.log ? d.step : 0;
      change(Math.abs(by - value) < min ? value + Math.sign(dir) * min : by);
    }
    e.preventDefault();
    e.stopPropagation();
  });
  dial.addEventListener('keyup', onEnd);
  el.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    onLearn();
  });
  label.addEventListener('click', () => {
    const input = h('input', { class: 'knob-input', type: 'text', inputmode: 'decimal', 'aria-label': `${d.name} 数值` });
    input.value = String(value);
    label.replaceWith(input);
    input.select();
    let done = false;
    const close = (keep: boolean) => {
      if (done) return;
      done = true;
      const v = readValue(d, input.value);
      input.replaceWith(label);
      if (keep && Number.isFinite(v)) change(clamp(v, d.min, d.max));
      onEnd();
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') close(true);
      if (e.key === 'Escape') close(false);
    });
    input.addEventListener('blur', () => close(true));
    input.focus();
  });
  show();
  return {
    el,
    set(v) {
      if (v === value) return;
      value = v;
      show();
    },
  };
}
