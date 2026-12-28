import { describe, expect, it } from 'vitest';
import { growGarden } from '../src/core/grow';
import { silenceReason } from '../src/core/diagnose';
import { exportMidi, performBars, varLen } from '../src/core/midi';
import { MODULES, moduleSize } from '../src/core/modules';
import { Performer } from '../src/core/performer';
import { addMod, applyScene, autoLayout, connect, connectError, copyMods, duplicateMods, emptyProject, enterScene, findMod, insertable, insertMod, LIMITS, parseProject, pasteMods, removeMods, sceneAtBar, serializeProject, setParam, toggleMute, type Project } from '../src/core/project';
import { PRESETS } from '../src/core/presets';
import { getScale, inScale } from '../src/core/theory';
import { encodeWav } from '../src/core/wav';

const add = (p: Project, type: string, params = {}) => addMod(p, type, 0, 0, params)!.project;
const wire = (p: Project, a: string, ap: string, b: string, bp: string) => {
  const r = connect(p, a, ap, b, bp);
  if (r.error) throw new Error(r.error);
  return r.project;
};

describe('在连线中间插入', () => {
  const links = (p: Project) => p.cables.map((c) => `${c.from}.${c.fromPort}>${c.to}.${c.toPort}`).sort();
  const base = wire(wire(add(add(emptyProject(), 'osc'), 'chord'), 'osc1', 'out', 'out1', 'in'), 'chord1', 'note', 'osc1', 'note');
  const cable = (p: Project, from: string) => p.cables.find((c) => c.from === from)!;
  it('每一种列出的模块都能插进去，两头接好', () => {
    for (const from of ['osc1', 'chord1']) {
      const c = cable(base, from);
      const list = insertable(base, c);
      expect(list.length).toBeGreaterThan(1);
      for (const d of list) {
        const { project, id } = insertMod(base, c.id, d.type, 0, 0)!;
        expect(project.cables).toHaveLength(3);
        expect(links(project)).toContain(`${from}.${c.fromPort}>${id}.${d.inputs[0].id}`);
        expect(links(project)).toContain(`${id}.${d.outputs[0].id}>${c.to}.${c.toPort}`);
      }
    }
    expect(insertable(base, cable(base, 'chord1')).map((d) => d.type).sort()).toEqual(['arp', 'shift']);
  });
  it('控制线也能插，仍通到原来的调制口', () => {
    const p = wire(add(base, 'lfo'), 'lfo1', 'out', 'osc1', 'fm');
    expect(links(insertMod(p, cable(p, 'lfo1').id, 'vca', 0, 0)!.project)).toEqual(expect.arrayContaining(['lfo1.out>vca1.in', 'vca1.out>osc1.fm']));
  });
  it('接不上、没有这根线或模块已满时不动工程', () => {
    expect(insertMod(base, cable(base, 'osc1').id, 'arp', 0, 0)).toBeNull();
    expect(insertMod(base, 'nope', 'reverb', 0, 0)).toBeNull();
    let full = base;
    while (full.mods.length < LIMITS.mods) full = add(full, 'lfo');
    expect(insertMod(full, cable(full, 'osc1').id, 'reverb', 0, 0)).toBeNull();
  });
});

describe('连线规则', () => {
  const p = add(add(add(add(emptyProject(), 'osc'), 'prob'), 'filter'), 'delay');
  it('音符只接音符', () => {
    expect(connectError(p, 'prob1', 'note', 'osc1', 'note')).toBeNull();
    expect(connectError(p, 'prob1', 'note', 'filter1', 'in')).toMatch('音符');
    expect(connectError(p, 'osc1', 'out', 'osc1', 'note')).toMatch('音符');
    expect(connectError(p, 'osc1', 'out', 'filter1', 'cv')).toBeNull();
  });
  it('拒绝重复、成环与不存在的端口', () => {
    let q = wire(p, 'osc1', 'out', 'filter1', 'in');
    expect(connectError(q, 'osc1', 'out', 'filter1', 'in')).toMatch('已经');
    q = wire(q, 'filter1', 'out', 'delay1', 'in');
    expect(connectError(q, 'delay1', 'out', 'filter1', 'in')).toMatch('一圈');
    expect(connectError(q, 'delay1', 'out', 'delay1', 'in')).toMatch('一圈');
    expect(connectError(q, 'nope', 'out', 'delay1', 'in')).toMatch('找不到');
  });
  it('删除模块带走连线，主输出删不掉', () => {
    const q = removeMods(wire(p, 'osc1', 'out', 'out1', 'in'), ['osc1', 'out1']);
    expect(q.cables).toHaveLength(0);
    expect(findMod(q, 'out1')).toBeTruthy();
  });
  it('复制时保留内部连线', () => {
    const { project, ids } = duplicateMods(wire(p, 'prob1', 'note', 'osc1', 'note'), ['prob1', 'osc1']);
    expect(ids).toEqual(['prob2', 'osc2']);
    expect(project.cables.some((c) => c.from === 'prob2' && c.to === 'osc2')).toBe(true);
  });
});

describe('场景', () => {
  it('编辑写进当前场景，切换互不影响', () => {
    let p = add(emptyProject(), 'osc');
    p = enterScene(p, 0);
    p = setParam(p, 'osc1', 'level', 10);
    p = enterScene(p, 1);
    p = setParam(p, 'osc1', 'level', 90);
    expect(findMod(enterScene(p, 0), 'osc1')!.params.level).toBe(10);
    expect(findMod(applyScene(enterScene(p, 0), 1), 'osc1')!.params.level).toBe(90);
  });
  it('后来添加的模块在每个场景里都有记录，轮换结果不依赖先后', () => {
    let p = enterScene(enterScene(emptyProject(), 0), 1);
    p = setParam(add(p, 'osc', { level: 50 }), 'osc1', 'level', 90);
    expect(findMod(applyScene(p, 0), 'osc1')!.params.level).toBe(50);
    expect(findMod(applyScene(applyScene(p, 0), 1), 'osc1')!.params.level).toBe(90);
  });
  it('按小节轮换', () => {
    const p = PRESETS.find((x) => x.id === 'techno')!.make();
    expect([0, 3, 4, 11, 12, 16, 23, 24].map((b) => sceneAtBar(p, b))).toEqual([0, 0, 1, 1, 2, 3, 3, 0]);
    expect(sceneAtBar({ ...p, arrange: false }, 5)).toBeNull();
  });
});

describe('存档', () => {
  it('往返无损', () => {
    for (const x of PRESETS) {
      const p = x.make();
      const q = parseProject(JSON.parse(serializeProject(p)));
      expect(q.mods).toEqual(p.mods);
      expect(q.scenes).toEqual(p.scenes);
      expect(q.cables.map(({ id: _, ...c }) => c)).toEqual(p.cables.map(({ id: _, ...c }) => c));
    }
  });
  it('拒绝无关文件，修好坏数据', () => {
    for (const bad of [null, 3, [], {}, { mods: 1 }]) expect(() => parseProject(bad)).toThrow();
    const p = parseProject({
      bpm: 1e9, scale: '??', seed: 5, mods: [
        { id: 'a', type: 'osc', x: NaN, params: { wave: 99, level: 'x', oct: -50 } }, { id: 'a', type: 'osc' }, { id: '<b>', type: 'osc' }, { id: 'z', type: '__proto__' }, null,
        { id: 'p', type: 'prob', params: { prob: [1, 'x', 999] } },
      ], cables: [{ from: 'a', fromPort: 'out', to: 'q', toPort: 'in' }, 7], scenes: 'x', scene: 2,
    });
    expect(p.bpm).toBe(220);
    expect(p.mods.map((m) => m.type)).toEqual(['osc', 'prob', 'out']);
    expect(p.mods[0].params).toMatchObject({ wave: 3, level: 70, oct: -3 });
    expect((p.mods[1].params.prob as number[]).slice(0, 4)).toEqual([1, 0, 100, 0]);
    expect(p.cables).toEqual([]);
    expect(p.scene).toBeNull();
  });
  it('整数旋钮带小数时取整，不会算出空音符', () => {
    const p = parseProject({ mods: [{ id: 'a', type: 'prob', params: { len: 2.5, oct: 0.4 } }], cables: [] });
    expect(p.mods[0].params).toMatchObject({ len: 3, oct: 0 });
    for (const e of performBars(p, 4)) expect(e.notes.every(Number.isInteger)).toBe(true);
  });
});

describe('复制与粘贴', () => {
  it('贴到另一座花园：保留名字、静音、旋钮和内部连线，不带主输出', () => {
    let p = add(add(emptyProject(), 'prob'), 'osc', { level: 33 });
    p = toggleMute(wire(wire(p, 'prob1', 'note', 'osc1', 'note'), 'osc1', 'out', 'out1', 'in'), 'osc1');
    const clip = copyMods(p, p.mods.map((m) => m.id));
    expect(clip.mods).toHaveLength(2);
    expect(clip.cables).toHaveLength(1);
    const { project, ids } = pasteMods(add(emptyProject(), 'osc'), clip, 10, 20);
    expect(ids).toEqual(['prob1', 'osc2']);
    expect(findMod(project, 'osc2')).toMatchObject({ x: 10, y: 20, muted: true, params: { level: 33 } });
    expect(project.cables).toHaveLength(1);
    expect(project.mods.filter((m) => m.type === 'out')).toHaveLength(1);
  });
});

describe('无声诊断', () => {
  it('预设与随机花园都不误报', () => {
    for (const x of PRESETS) expect(silenceReason(x.make())).toBeNull();
    for (let i = 0; i < 100; i++) expect(silenceReason(growGarden(`诊-${i}`))).toBeNull();
  });
  it('逐步指出缺了什么', () => {
    let p = add(add(add(add(emptyProject(), 'pluck'), 'reverb'), 'keys'), 'prob');
    expect(silenceReason(p)).toMatch('接到主输出');
    p = wire(p, 'reverb1', 'out', 'out1', 'in');
    expect(silenceReason(p)).toMatch('没有声源');
    p = wire(p, 'pluck1', 'out', 'reverb1', 'in');
    expect(silenceReason(p)).toMatch('等音符');
    p = wire(p, 'keys1', 'note', 'pluck1', 'note');
    expect(silenceReason(p)).toMatch('等你来弹');
    p = wire(p, 'prob1', 'note', 'pluck1', 'note');
    expect(silenceReason(p)).toBeNull();
    expect(silenceReason(toggleMute(p, 'reverb1'))).toMatch('静音');
    expect(silenceReason(setParam(p, 'out1', 'level', 0))).toMatch('音量是 0');
  });
  it('没接音符的振荡器会长鸣，不算无声', () => {
    expect(silenceReason(wire(add(emptyProject(), 'osc'), 'osc1', 'out', 'out1', 'in'))).toBeNull();
  });
});

/** 读出一个 MIDI 文件里的全部音符开关 */
function midiNotes(d: Uint8Array) {
  const out: { at: number; on: boolean; ch: number; key: number }[] = [];
  let i = 14;
  while (i < d.length) {
    const end = i + 8 + ((d[i + 4] << 24) | (d[i + 5] << 16) | (d[i + 6] << 8) | d[i + 7]);
    i += 8;
    let at = 0;
    const vlq = () => { let v = 0, b; do { b = d[i++]; v = (v << 7) | (b & 127); } while (b & 128); return v; };
    while (i < end) {
      at += vlq();
      const s = d[i++];
      if (s === 0xff) { i++; const n = vlq(); i += n; continue; }
      out.push({ at, on: s >> 4 === 9, ch: s & 15, key: d[i] });
      i += 2;
    }
  }
  return out;
}

describe('MIDI 与听感一致', () => {
  const seq = (sinks: [string, object][], params = {}) => {
    let p = add(emptyProject(), 'prob', { prob: new Array(16).fill(100), deg: new Array(16).fill(0), drift: 0, ...params });
    for (const [type, q] of sinks) { p = add(p, type, q); p = wire(p, 'prob1', 'note', p.mods.at(-1)!.id, 'note'); }
    return p;
  };
  const keys = (p: Project) => [...new Set(midiNotes(exportMidi(p, 1)).map((n) => `${n.ch}:${n.key}`))].sort();
  it('计入声源的八度，静音的声源不写', () => {
    expect(keys(seq([['osc', { oct: -2 }], ['pluck', { oct: 1 }]]))).toEqual(['0:36', '0:72']);
    expect(keys(toggleMute(seq([['osc', { oct: -2 }], ['pluck', { oct: 1 }]]), 'osc1'))).toEqual(['0:72']);
    expect(keys(seq([['drum', { kind: 1 }]]))).toEqual(['9:38']);
  });
  it('每个声部只写自己唱的音', () => {
    let p = add(add(emptyProject(), 'chord', { voices: 3, open: 0, oct: 0 }), 'osc', { voice: 2 });
    p = wire(p, 'chord1', 'note', 'osc1', 'note');
    expect(midiNotes(exportMidi(p, 1)).filter((n) => n.on)).toHaveLength(1);
  });
  it('同音重叠时先松后按', () => {
    const held = new Set<number>();
    const ev = midiNotes(exportMidi(seq([['pluck', {}]], { gate: 4 }), 1));
    expect(ev.filter((n) => n.on)).toHaveLength(16);
    for (const n of ev) {
      expect(held.has(n.key)).toBe(!n.on);
      if (n.on) held.add(n.key); else held.delete(n.key);
    }
  });
});

describe('演奏', () => {
  it('同种子逐音相同，换种子就不同', () => {
    for (const x of PRESETS) {
      const p = x.make();
      const a = performBars(p, 16);
      expect(a.length).toBeGreaterThan(20);
      expect(performBars(p, 16)).toEqual(a);
      expect(performBars({ ...p, seed: '另一颗种子' }, 16)).not.toEqual(a);
    }
  });
  it('所有音符都在音阶内，且音高合理', () => {
    for (const x of PRESETS) for (const scale of ['miyako', 'ryukyu', 'gong', 'blues', 'harmonic']) {
      const p = { ...x.make(), scale, root: 8 };
      for (const e of performBars(p, 12)) for (const n of e.notes) {
        expect(inScale(n, 8, getScale(scale))).toBe(true);
        expect(n).toBeGreaterThan(12);
        expect(n).toBeLessThan(120);
      }
    }
  });
  it('每种音序器在参数极端时都不出错', () => {
    for (const def of MODULES.filter((m) => m.outputs.some((o) => o.signal === 'note'))) {
      for (const end of ['min', 'max'] as const) {
        const params = Object.fromEntries(def.params.flatMap((d) => (d.kind === 'knob' ? [[d.id, d[end]]] : [])));
        let p = add(add(emptyProject(), 'chord', { rate: 5 }), def.type, params);
        const id = p.mods.at(-1)!.id;
        if (def.inputs.length) p = wire(p, 'chord1', 'note', id, 'note');
        for (const e of performBars(p, 8)) expect(e.notes.length > 0 && e.notes.every(Number.isFinite) && e.vel > 0 && e.vel <= 1 && e.dur > 0).toBe(true);
      }
    }
  });
  it('概率 100 必响，概率 0 必静', () => {
    const run = (v: number) => performBars(add(emptyProject(), 'prob', { prob: new Array(16).fill(v), drift: 0 }), 4).length;
    expect(run(100)).toBe(64);
    expect(run(0)).toBe(0);
  });
  it('琶音器拆开和弦', () => {
    let p = add(add(emptyProject(), 'chord', { voices: 3 }), 'arp', { density: 100, octaves: 1 });
    p = wire(p, 'chord1', 'note', 'arp1', 'note');
    const ev = performBars(p, 1);
    const chord = ev.find((e) => e.from === 'chord1')!.notes;
    expect(ev.filter((e) => e.from === 'arp1').slice(0, 3).map((e) => e.notes[0])).toEqual(chord);
  });
  it('现场弹奏只经过变换，不触发其他音序器', () => {
    let p = add(add(add(emptyProject(), 'keys'), 'shift', { oct: 1 }), 'prob');
    p = wire(p, 'keys1', 'note', 'shift1', 'note');
    const out = new Performer(p).tick(5.5, [{ from: 'keys1', notes: [60], vel: 1, dur: 6, step: 0 }]);
    expect(out.map((e) => [e.from, e.notes])).toEqual([['keys1', [60]], ['shift1', [72]]]);
  });
});

describe('导出', () => {
  it('变长整数', () => {
    expect([0, 127, 128, 8192, 0x0fffffff].map(varLen)).toEqual([[0], [127], [0x81, 0], [0xc0, 0], [255, 255, 255, 127]]);
  });
  it('MIDI 结构完整，音符开关成对', () => {
    for (const x of PRESETS) {
      const d = exportMidi(x.make(), 8);
      const u32 = (i: number) => (d[i] << 24) | (d[i + 1] << 16) | (d[i + 2] << 8) | d[i + 3];
      let at = 14, tracks = 0, on = 0, off = 0;
      while (at < d.length) {
        expect(String.fromCharCode(...d.slice(at, at + 4))).toBe('MTrk');
        const end = at + 8 + u32(at + 4);
        let i = at + 8;
        const vlq = () => { let v = 0, b; do { b = d[i++]; v = (v << 7) | (b & 127); } while (b & 128); return v; };
        while (i < end) {
          vlq();
          const s = d[i++];
          if (s === 0xff) { i++; const n = vlq(); i += n; } else { if (s >> 4 === 9) on++; else off++; expect(d[i] < 128 && d[i + 1] < 128).toBe(true); i += 2; }
        }
        expect(i).toBe(end);
        at = end;
        tracks++;
      }
      expect(tracks).toBe((d[10] << 8) | d[11]);
      expect(on).toBeGreaterThan(10);
      expect(on).toBe(off);
    }
  });
  it('WAV 头与限幅', () => {
    const v = new DataView(encodeWav([new Float32Array([0, 2]), new Float32Array([-2, 0.5])], 44100));
    expect(v.byteLength).toBe(52);
    expect([44, 46, 48, 50].map((i) => v.getInt16(i, true))).toEqual([0, -32767, 32767, 16384]);
  });
});

describe('布局', () => {
  it('自动整理后卡片互不重叠', () => {
    for (const x of PRESETS) {
      const { mods } = autoLayout(x.make());
      for (const a of mods) for (const b of mods) {
        if (a.id >= b.id) continue;
        const s = moduleSize(a.type), t = moduleSize(b.type);
        expect(a.x + s.w <= b.x || b.x + t.w <= a.x || a.y + s.h <= b.y || b.y + t.h <= a.y).toBe(true);
      }
    }
  });
});

describe('随机花园', () => {
  it('五百颗种子都能长成合法、有声、不超量的工程', { timeout: 120_000 }, () => {
    for (let i = 0; i < 500; i++) {
      const p = growGarden(`试种-${i}`);
      expect(parseProject(JSON.parse(serializeProject(p))).mods).toEqual(p.mods);
      expect(p.cables.some((c) => c.to === 'out1')).toBe(true);
      // 除主输出外，没有哪个模块的输出悬空
      for (const m of p.mods) if (m.type !== 'out') expect(p.cables.some((c) => c.from === m.id)).toBe(true);
      if (i % 10 === 0) {
        const ev = performBars(p, 16);
        expect(ev.length).toBeGreaterThan(8);
        for (const e of ev) for (const n of e.notes) expect(n > 14 && n < 118).toBe(true);
      }
    }
  });
  it('同名必同貌', () => expect(growGarden('雨荷-1')).toEqual(growGarden('雨荷-1')));
});

describe('静音', () => {
  it('不出声，但不打乱旋律位置', () => {
    const p = add(emptyProject(), 'markov');
    const all = performBars(p, 8);
    expect(performBars(toggleMute(p, 'markov1'), 8)).toEqual([]);
    const perf = new Performer(toggleMute(p, 'markov1'));
    for (let t = 0; t < 384; t++) perf.tick(t);
    perf.update(p);
    const late = [];
    for (let t = 384; t < 768; t++) late.push(...perf.tick(t).map((e) => e.notes));
    expect(late).toEqual(all.filter((e) => e.tick >= 384).map((e) => e.notes));
  });
});
