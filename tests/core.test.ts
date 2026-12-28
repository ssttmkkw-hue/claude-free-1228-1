import { describe, expect, it } from 'vitest';
import { Clock, swingTick } from '../src/core/clock';
import { EnvelopeTracker, type ParamLike } from '../src/core/envelope';
import { chordDegrees, euclid, imageToGrid, markovMatrix, nextGeneration, textToDegrees } from '../src/core/generators';
import { History } from '../src/core/history';
import { pickWeighted, rand } from '../src/core/rng';
import { degreeToMidi, getScale, inScale, midiToDegree, midiToFreq, quantize, SCALES } from '../src/core/theory';

describe('随机', () => {
  it('同参数必同值，不同步数互不相同', () => {
    expect(rand(7, 3, 1)).toBe(rand(7, 3, 1));
    const seen = new Set(Array.from({ length: 1000 }, (_, i) => rand(7, i)));
    expect(seen.size).toBeGreaterThan(995);
  });
  it('分布大致均匀', () => {
    const buckets = new Array(10).fill(0);
    for (let i = 0; i < 20000; i++) buckets[Math.floor(rand(42, i, 2) * 10)]++;
    for (const b of buckets) expect(Math.abs(b - 2000)).toBeLessThan(250);
  });
  it('按权重挑选', () => {
    expect(pickWeighted([0, 1, 0], 0.99)).toBe(1);
    expect(pickWeighted([1, 1], 0.4)).toBe(0);
    expect(pickWeighted([0, 0], 0.5)).toBe(0);
  });
});

describe('乐理', () => {
  it('音级与音高互逆，负音级也成立', () => {
    for (const s of SCALES) for (let d = -14; d <= 14; d++) expect(midiToDegree(degreeToMidi(d, 3, s), 3, s)).toBe(d);
  });
  it('量化结果总在音阶内', () => {
    for (const s of SCALES) for (let m = 30; m < 100; m++) expect(inScale(quantize(m, 5, s), 5, s)).toBe(true);
  });
  it('都节与琉球音阶的音', () => {
    const notes = (id: string) => [0, 1, 2, 3, 4, 5].map((d) => degreeToMidi(d, 0, getScale(id)));
    expect(notes('miyako')).toEqual([60, 61, 65, 67, 68, 72]);
    expect(notes('ryukyu')).toEqual([60, 64, 65, 67, 71, 72]);
  });
  it('A4 = 440Hz', () => expect(midiToFreq(69)).toBe(440));
});

describe('生成算法', () => {
  const show = (a: boolean[]) => a.map((x) => (x ? 'x' : '.')).join('');
  it('欧几里得节奏', () => {
    expect(show(euclid(8, 3))).toBe('x..x..x.');
    expect(show(euclid(16, 4))).toBe('x...x...x...x...');
    expect(show(euclid(16, 4, 2))).toBe('..x...x...x...x.');
    expect(show(euclid(4, 9))).toBe('xxxx');
    expect(show(euclid(5, 0))).toBe('.....');
  });
  it('任意组合敲击数正确，间隔相差不超过 1', () => {
    for (let n = 1; n <= 24; n++) for (let k = 1; k <= n; k++) {
      const at = euclid(n, k, 3).flatMap((x, i) => (x ? [i] : []));
      expect(at.length).toBe(k);
      const gaps = at.map((x, i) => (i + 1 < k ? at[i + 1] - x : at[0] + n - x));
      expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThanOrEqual(1);
    }
  });
  it('马尔可夫矩阵每行和为 1', () => {
    for (let style = 0; style < 5; style++) for (const row of markovMatrix(style, 10, SCALES[0])) {
      expect(row.reduce((a, b) => a + b)).toBeCloseTo(1);
      expect(row.every((x) => x > 0)).toBe(true);
    }
  });
  it('和弦升序且声部数正确', () => {
    for (const s of SCALES) for (let v = 1; v <= 4; v++) for (const open of [true, false]) {
      const c = chordDegrees(1, s, v, open);
      expect(new Set(c).size).toBe(v);
      expect([...c].sort((a, b) => a - b)).toEqual(c);
    }
  });
  it('规则 90 是左右异或', () => expect(nextGeneration([0, 0, 1, 0, 0], 90)).toEqual([0, 1, 0, 1, 0]));
  it('图片取样：亮底暗线与暗底亮线结果一致，纯色为空', () => {
    const line = (bg: number, ink: number) => Array.from({ length: 160 }, (_, i) => (Math.floor(i / 16) === 9 - Math.floor((i % 16) / 2) ? ink : bg));
    const want = Array.from({ length: 16 }, (_, x) => 1 << Math.floor(x / 2));
    expect(imageToGrid(line(255, 0), 16, 10)).toEqual(want);
    expect(imageToGrid(line(0, 255), 16, 10)).toEqual(want);
    expect(imageToGrid(new Array(160).fill(128), 16, 10)).toEqual(new Array(16).fill(0));
  });
  it('文字旋律稳定、含休止、不越界', () => {
    const a = textToDegrees('床前明月光，疑是地上霜。', 6);
    expect(a).toEqual(textToDegrees('床前明月光，疑是地上霜。', 6));
    expect(a[5]).toBeNull();
    for (const d of textToDegrees('随便写很长很长的一句话看看会不会越界hello', 1)) expect(d === null || (d >= 0 && d <= 1)).toBe(true);
    expect(textToDegrees('', 5)).toEqual([]);
  });
});

describe('时钟', () => {
  it('一小时后仍无累计误差', () => {
    const c = new Clock(1, 120, 0);
    expect(c.timeOf(24 * 120 * 60)).toBeCloseTo(3601, 6);
  });
  it('分块取 tick 不重不漏', () => {
    const c = new Clock(0, 133, 0.3);
    const seen: number[] = [];
    let next = 0;
    for (let t = 0; t < 5; t += 0.037) for (const e of c.collect(next, t)) { seen.push(e.tick); next = e.tick + 1; }
    expect(seen).toEqual(seen.map((_, i) => i));
  });
  it('摇摆单调递增且只推迟反拍', () => {
    expect(swingTick(12, 0.5)).toBe(12);
    expect(swingTick(6, 0.5)).toBeGreaterThan(6);
    for (let t = 0; t < 48; t++) expect(swingTick(t + 1, 0.6)).toBeGreaterThan(swingTick(t, 0.6));
  });
  it('变速时时间连续', () => {
    const c = new Clock(0, 120, 0.3);
    const before = c.timeOf(102);
    c.retime(102, 60, 0.3);
    expect(c.timeOf(102)).toBeCloseTo(before, 9);
    expect(c.timeOf(126) - c.timeOf(102)).toBeCloseTo(1, 9);
  });
});

describe('包络', () => {
  /** 按 Web Audio 规范求值的假参数，用来和解析模型对照 */
  class FakeParam implements ParamLike {
    ev: { k: 's' | 'l' | 't'; v: number; t: number; tc: number }[] = [];
    cancelScheduledValues(t: number) { this.ev = this.ev.filter((e) => e.t < t); }
    setValueAtTime(v: number, t: number) { this.ev.push({ k: 's', v, t, tc: 0 }); }
    linearRampToValueAtTime(v: number, t: number) { this.ev.push({ k: 'l', v, t, tc: 0 }); }
    setTargetAtTime(v: number, t: number, tc: number) { this.ev.push({ k: 't', v, t, tc }); }
    at(t: number): number {
      let v = 0, t0 = 0;
      for (let i = 0; i < this.ev.length; i++) {
        const e = this.ev[i], next = this.ev[i + 1];
        if (e.k === 'l') { if (t < e.t) return v + ((e.v - v) * (t - t0)) / (e.t - t0); v = e.v; t0 = e.t; continue; }
        if (t < e.t) return v;
        if (e.k === 's') { v = e.v; t0 = e.t; continue; }
        const end = next && next.k !== 'l' ? Math.min(t, next.t) : t;
        const x = e.v + (v - e.v) * Math.exp(-(end - e.t) / e.tc);
        if (end === t) return x;
        v = x; t0 = end;
      }
      return v;
    }
  }
  it('解析值与实际自动化一致，重触发无跳变', () => {
    const p = new FakeParam(), env = new EnvelopeTracker();
    const shape = { a: 0.2, d: 0.3, s: 0.5, r: 0.4 };
    for (const [t, dur] of [[1, 0.5], [2, 0.1], [2.1, 0.5], [2.25, 0.05], [4, 1]]) {
      const before = env.valueAt(t);
      env.trigger(p, t, dur, 0.9, shape);
      expect(env.valueAt(t)).toBeCloseTo(before, 6);
      expect(p.at(t)).toBeCloseTo(before, 6);
      for (const d of [0.05, 0.3, 0.9]) expect(p.at(t + d)).toBeCloseTo(env.valueAt(t + d), 5);
    }
    expect(env.valueAt(20)).toBeLessThan(1e-6);
  });
});

describe('撤销', () => {
  it('合并同一手势，并可重做', () => {
    const h = new History(0);
    h.push(1, 'k'); h.push(2, 'k'); h.push(3, 'k'); h.seal(); h.push(4, 'k');
    expect(h.undo() && h.value).toBe(3);
    expect(h.undo() && h.value).toBe(0);
    expect(h.undo()).toBe(false);
    expect(h.redo() && h.value).toBe(3);
    h.push(9);
    expect(h.canRedo).toBe(false);
  });
});
