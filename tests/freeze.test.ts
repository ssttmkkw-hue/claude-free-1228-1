import { describe, expect, it } from 'vitest';
import { EnvelopeTracker, type ParamLike } from '../src/core/envelope';
import { canFreeze, freezeMod, freezeParams, type Heard } from '../src/core/freeze';
import { performBars } from '../src/core/midi';
import { MODULES } from '../src/core/modules';
import { Performer, type Emission } from '../src/core/performer';
import { addMod, connect, emptyProject, enterScene, findMod, LIMITS, parseProject, setParam, toggleMute, type Project } from '../src/core/project';
import { PRESETS } from '../src/core/presets';
import { soloView } from '../src/core/stems';

const add = (p: Project, ...types: string[]) => types.reduce((q, t) => addMod(q, t, 0, 0)!.project, p);
const wire = (p: Project, ...list: string[]) => list.reduce((q, w) => {
  const [a, b, port = 'in'] = w.split(/[>.]/);
  const r = connect(q, a, /^(prob|chord|keys|arp|shift)/.test(a) ? 'note' : 'out', b, port);
  if (r.error) throw new Error(`${w}：${r.error}`);
  return r.project;
}, p);
const edges = (p: Project) => p.cables.map((c) => `${c.from}>${c.to}`).sort();

describe('定格', () => {
  const heardOf = (p: Project, id: string, bars: number): Heard[] => {
    const f = new Performer(p);
    return Array.from({ length: bars * 96 }, (_, tick) => f.tick(tick).filter((e) => e.from === id).map((e) => ({ tick, notes: e.notes, dur: e.dur }))).flat();
  };
  it('定格后循环演奏的正是刚才那 16 步', () => {
    const p = wire(add(emptyProject(), 'markov', 'pluck'));
    const heard = heardOf(p, 'markov1', 6);
    const made = freezeMod(p, 'markov1', freezeParams(p, 'markov1', heard)!, 0, 0)!;
    const end = Math.max(...heard.map((e) => e.tick / 12));
    const want = heard.filter((e) => e.tick / 12 > end - 16).map((e) => [(e.tick / 12) % 16, ...e.notes]).sort((a, b) => a[0] - b[0]);
    const got = heardOf(made.project, made.id, 2).map((e) => [e.tick / 12, ...e.notes]);
    // 音域 9、五声：十行装得下全部音高
    expect(got).toEqual(want);
  });
  it('所有预设里的音符模块都能定格，且音都在画布内', () => {
    for (const preset of PRESETS) {
      const p = preset.make();
      const events = performBars(p, 8);
      for (const m of p.mods.filter((x) => canFreeze(x.type))) {
        const heard = events.filter((e) => e.from === m.id);
        const params = freezeParams(p, m.id, heard);
        if (!heard.length) { expect(params).toBeNull(); continue; }
        expect((params!.grid as number[]).some(Boolean)).toBe(true);
        const next = freezeMod(p, m.id, params!, 0, 0)!;
        // 过一遍存档校验仍不变，说明每个值都合法
        expect(findMod(parseProject(JSON.parse(JSON.stringify(next.project))), next.id)!.params).toEqual(findMod(next.project, next.id)!.params);
      }
    }
  });
  it('接管连线，原模块留下；键盘则两边都接着', () => {
    const p = wire(add(emptyProject(), 'prob', 'keys', 'osc'), 'prob1>osc1.note', 'keys1>osc1.note', 'osc1>out1');
    const params = freezeParams(p, 'prob1', [{ tick: 0, notes: [60], dur: 6 }])!;
    expect(edges(freezeMod(p, 'prob1', params, 0, 0)!.project)).toEqual(['draw1>osc1', 'keys1>osc1', 'osc1>out1']);
    expect(edges(freezeMod(p, 'keys1', params, 0, 0)!.project)).toEqual(['draw1>osc1', 'keys1>osc1', 'osc1>out1', 'prob1>osc1']);
  });
  it('手弹的贴到最近的格子；超出十行的移八度', () => {
    const p = add(emptyProject(), 'keys');
    const short = freezeParams(p, 'keys1', [{ tick: 0.8, notes: [60], dur: 6 }, { tick: 47, notes: [62], dur: 6 }])!;
    expect(short.rate).toBe(2);
    expect((short.grid as number[])[0]).toBe(1);
    expect((short.grid as number[])[8]).toBe(2);
    expect(freezeParams(p, 'keys1', [{ tick: 0, notes: [60], dur: 6 }, { tick: 150, notes: [62], dur: 6 }])!.rate).toBe(4);
    const wide = freezeParams(p, 'keys1', [{ tick: 0, notes: [60, 120], dur: 6 }])!;
    expect((wide.grid as number[])[0]).toBe(1 | (1 << 5));
  });
  it('模块到顶时不动工程；画布和声源不能定格', () => {
    let p = add(emptyProject(), 'prob');
    while (p.mods.length < LIMITS.mods) p = add(p, 'lfo');
    expect(freezeMod(p, 'prob1', freezeParams(p, 'prob1', [{ tick: 0, notes: [60], dur: 6 }])!, 0, 0)).toBeNull();
    expect(MODULES.filter((m) => canFreeze(m.type)).every((m) => m.category === '音序')).toBe(true);
    expect(canFreeze('draw')).toBe(false);
  });
});

describe('独听', () => {
  const p = wire(add(emptyProject(), 'prob', 'arp', 'osc', 'noise', 'filter', 'lfo', 'reverb'),
    'prob1>arp1.note', 'arp1>osc1.note', 'osc1>reverb1', 'noise1>filter1', 'filter1>reverb1', 'reverb1>out1', 'lfo1>filter1.cv');
  const gone = (ids: string[]) => { const left = new Set(edges(soloView(p, ids)!)); return edges(p).filter((e) => !left.has(e)); };
  it('声源、上游音序器、流经的效果、调制都认得', () => {
    expect(gone(['osc1'])).toEqual(['noise1>filter1']);
    expect(gone(['prob1'])).toEqual(['noise1>filter1']);
    expect(gone(['filter1'])).toEqual(['osc1>reverb1']);
    expect(gone(['lfo1'])).toEqual(['osc1>reverb1']);
    expect(gone(['reverb1'])).toEqual([]);
    expect(gone(['osc1', 'noise1'])).toEqual([]);
  });
  it('没接到主输出或被静音的不能独听', () => {
    const loose = add(p, 'pluck');
    expect(soloView(loose, ['pluck1'])).toBeNull();
    expect(soloView(toggleMute(p, 'osc1'), ['prob1'])).toBeNull();
  });
  it('被剪的声源若还在调制别人，那根线留着', () => {
    const q = wire(p, 'noise1>osc1.fm');
    expect(edges(soloView(q, ['osc1'])!)).toContain('noise1>osc1');
  });
});

describe('现场按键', () => {
  const key = (press: number, note: number): Emission => ({ from: 'keys1', notes: [note], vel: 1, dur: 1e6, step: 0, press });
  const rig = setParam(wire(add(emptyProject(), 'keys', 'arp', 'osc'), 'keys1>arp1.note', 'arp1>osc1.note'), 'arp1', 'octaves', 1);
  const run = (f: Performer, from: number, steps: number) => Array.from({ length: steps * 6 }, (_, i) => f.tick(from + i)).flat().map((e) => e.notes[0]);
  it('先后按下的几个键一起琶音，松开哪个就少哪个', () => {
    const f = new Performer(rig);
    f.tick(-0.5, [key(1, 60)]);
    f.tick(-0.5, [key(2, 64)]);
    f.tick(-0.5, [key(3, 67)]);
    expect(run(f, 0, 6)).toEqual([60, 64, 67, 60, 64, 67]);
    f.release(2);
    expect(new Set(run(f, 36, 4))).toEqual(new Set([60, 67]));
    f.release(1);
    f.release(3);
    expect(run(f, 60, 4)).toEqual([]);
  });
  it('两个音序器同一刻送来的音都进琶音', () => {
    let p = wire(add(emptyProject(), 'prob', 'prob', 'arp', 'osc'), 'prob1>arp1.note', 'prob2>arp1.note', 'arp1>osc1.note');
    for (const [id, deg] of [['prob1', 0], ['prob2', 2]] as const) {
      p = setParam(setParam(setParam(setParam(p, id, 'prob', new Array(16).fill(100)), id, 'deg', new Array(16).fill(deg)), id, 'drift', 0), id, 'rate', 7);
      p = setParam(p, id, 'gate', 1);
    }
    p = setParam(p, 'arp1', 'octaves', 1);
    const f = new Performer(p);
    const got = Array.from({ length: 24 }, (_, i) => f.tick(i)).flat().filter((e) => e.from === 'arp1').map((e) => e.notes[0]);
    expect(got).toEqual([60, 64, 60, 64]);
  });
  it('松手从当前值平滑收声，起音途中松手也不跳', () => {
    const log: [string, number, number][] = [];
    const param: ParamLike = {
      cancelScheduledValues: () => {}, setValueAtTime: (v, t) => log.push(['set', v, t]),
      linearRampToValueAtTime: (v, t) => log.push(['line', v, t]), setTargetAtTime: (v, t) => log.push(['aim', v, t]),
    };
    for (const at of [1.05, 3]) {
      const env = new EnvelopeTracker();
      env.trigger(param, 1, 3600, 1, { a: 0.1, d: 0.2, s: 0.5, r: 0.3 });
      const before = env.valueAt(at);
      log.length = 0;
      env.release(param, at);
      expect(log).toEqual([[at < 1.1 ? 'line' : 'set', before, at], ['aim', 0, at]]);
      expect(env.valueAt(at)).toBeCloseTo(before, 9);
      expect(env.valueAt(at + 2)).toBeLessThan(1e-6);
      env.release(param, at + 1);
      expect(log).toHaveLength(2);
    }
  });
});

it('只有一个场景的外来工程不会亮着“轮换”', () => {
  const one = { ...enterScene(emptyProject(), 0), arrange: true };
  expect(parseProject(JSON.parse(JSON.stringify(one))).arrange).toBe(false);
  const two = { ...enterScene(enterScene(emptyProject(), 0), 1), arrange: true };
  expect(parseProject(JSON.parse(JSON.stringify(two))).arrange).toBe(true);
});
