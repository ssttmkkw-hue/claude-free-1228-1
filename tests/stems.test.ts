import { describe, expect, it } from 'vitest';
import { silenceReason } from '../src/core/diagnose';
import { performBars } from '../src/core/midi';
import { PRESETS } from '../src/core/presets';
import { addMod, applyScene, clearScene, connect, emptyProject, enterScene, LIMITS, parseProject, renameMod, SCENE_NAMES, sceneSpan, serializeProject, setSceneBars, toggleMute, type Project } from '../src/core/project';
import { safeName, splitStems } from '../src/core/stems';
import { encodeFloatWav } from '../src/core/wav';
import { crc32, Zip } from '../src/core/zip';

const add = (p: Project, ...types: string[]) => types.reduce((q, t) => addMod(q, t, 0, 0)!.project, p);
const wire = (p: Project, ...list: string[]) => list.reduce((q, w) => {
  const [a, b, port = 'in'] = w.split(/[>.]/);
  const r = connect(q, a, /^(prob|chord)/.test(a) ? 'note' : 'out', b, port);
  if (r.error) throw new Error(`${w}：${r.error}`);
  return r.project;
}, p);
const ids = (p: Project) => p.mods.map((m) => m.id).sort();

describe('分轨', () => {
  it('每个声源一轨，带着共用的效果和自己的音序器', () => {
    const p = wire(add(emptyProject(), 'prob', 'osc', 'pluck', 'reverb', 'lfo'), 'prob1>osc1.note', 'prob1>pluck1.note', 'osc1>reverb1', 'pluck1>reverb1', 'reverb1>out1');
    const [a, b, ...rest] = splitStems(p);
    expect(rest).toEqual([]);
    expect([a.name, b.name]).toEqual(['01 振荡器', '02 拨弦']);
    expect(ids(a.project)).toEqual(['osc1', 'out1', 'prob1', 'reverb1']);
    expect(ids(b.project)).toEqual(['out1', 'pluck1', 'prob1', 'reverb1']);
  });
  it('只用来调制别人的声源不成轨，但留在被调制的那一轨里', () => {
    const p = wire(add(emptyProject(), 'osc', 'osc', 'noise'), 'osc2>osc1.fm', 'osc1>out1', 'noise1>out1');
    const stems = splitStems(p);
    expect(stems.map((s) => s.id)).toEqual(['osc1', 'noise1']);
    expect(ids(stems[0].project)).toEqual(['osc1', 'osc2', 'out1']);
    // 既出声又调制别人：各归各的轨
    const both = splitStems(wire(p, 'osc2>out1'));
    expect(both.find((s) => s.id === 'osc1')!.project.cables.map((c) => `${c.from}>${c.to}.${c.toPort}`)).toEqual(['osc2>osc1.fm', 'osc1>out1.in']);
  });
  it('静音的、没接到主输出的不成轨', () => {
    let p = wire(add(emptyProject(), 'osc', 'noise', 'pluck', 'filter'), 'osc1>filter1', 'filter1>out1', 'noise1>out1');
    p = toggleMute(p, 'filter1');
    expect(splitStems(p).map((s) => s.id)).toEqual(['noise1']);
    expect(splitStems(emptyProject())).toEqual([]);
  });
  it('单独一轨里的音符与整首里的相同', () => {
    for (const preset of PRESETS) {
      const p = preset.make();
      const all = performBars(p, 8);
      const stems = splitStems(p);
      expect(stems.length).toBeGreaterThan(1);
      for (const s of stems) {
        const mine = new Set(s.project.mods.map((m) => m.id));
        expect(performBars(s.project, 8)).toEqual(all.filter((e) => mine.has(e.from)));
      }
    }
  });
  it('名字里的斜杠不会变成文件夹', () => {
    const p = renameMod(wire(add(emptyProject(), 'osc'), 'osc1>out1'), 'osc1', '../低/音');
    expect(splitStems(p)[0].name).toBe('01 .._低_音');
    expect(safeName('a:b?\n')).toBe('a_b__');
  });
});

describe('ZIP 与浮点 WAV', () => {
  it('CRC 与标准值一致', () => expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926));
  it('目录能指回每个文件，中文名按 UTF-8 存', async () => {
    const zip = new Zip(new Date(2026, 11, 28, 15, 30));
    const files: [string, Uint8Array<ArrayBuffer>][] = [['01 低音.wav', new Uint8Array([1, 2, 3])], ['02 b.wav', new Uint8Array([9])]];
    for (const [n, d] of files) zip.add(n, d);
    const buf = await zip.finish().arrayBuffer();
    const v = new DataView(buf);
    const end = buf.byteLength - 22;
    expect(v.getUint32(end, true)).toBe(0x06054b50);
    expect(v.getUint16(end + 10, true)).toBe(2);
    let at = v.getUint32(end + 16, true);
    for (const [name, data] of files) {
      expect(v.getUint32(at, true)).toBe(0x02014b50);
      expect(v.getUint16(at + 8, true)).toBe(0x0800);
      const len = v.getUint16(at + 28, true);
      expect(new TextDecoder().decode(new Uint8Array(buf, at + 46, len))).toBe(name);
      const local = v.getUint32(at + 42, true);
      expect(v.getUint32(local, true)).toBe(0x04034b50);
      expect(v.getUint32(local + 14, true)).toBe(crc32(data));
      expect([...new Uint8Array(buf, local + 30 + len, data.length)]).toEqual([...data]);
      at += 46 + len;
    }
    expect(at).toBe(end);
  });
  it('超过满刻度的采样原样保留', () => {
    const w = encodeFloatWav([Float32Array.of(0.5, 1.5), Float32Array.of(-2, 0)], 44100);
    const v = new DataView(w.buffer);
    expect(v.getUint32(4, true)).toBe(w.length - 8);
    expect(v.getUint16(20, true)).toBe(3);
    expect([0, 1, 2, 3].map((i) => v.getFloat32(58 + i * 4, true))).toEqual([0.5, -2, 1.5, 0]);
  });
});

describe('八个场景', () => {
  it('旧工程只有四个场景位，也能点亮第八个，并依次轮换', () => {
    const old = { ...emptyProject(), scenes: [null, null, null, null] };
    let p = enterScene(enterScene(old, 0), 7);
    p = { ...setSceneBars(setSceneBars(p, 0, 2), 7, 3), arrange: true };
    expect(p.scenes).toHaveLength(SCENE_NAMES.length);
    expect(sceneSpan(p, 2)).toEqual({ scene: 7, into: 0, prev: 0 });
    expect(parseProject(JSON.parse(serializeProject(p)))).toEqual(p);
    expect(parseProject(JSON.parse(JSON.stringify(old))).scenes).toHaveLength(8);
  });
  it('清空到不足两个场景时关掉轮换', () => {
    const p = { ...enterScene(enterScene(enterScene(emptyProject(), 0), 1), 2), arrange: true };
    const two = clearScene(p, 2);
    expect(two.arrange).toBe(true);
    expect(clearScene(applyScene(two, 0), 1).arrange).toBe(false);
  });
});

describe('模块数到顶的外来工程', () => {
  const osc = Array.from({ length: LIMITS.mods + 5 }, (_, i) => ({ id: `o${i}`, type: 'osc', params: {} }));
  it('没有主输出也补得上，按播放不会报错', () => {
    const p = parseProject({ mods: osc, cables: [] });
    expect(p.mods).toHaveLength(LIMITS.mods);
    expect(p.mods.filter((m) => m.type === 'out')).toHaveLength(1);
    expect(silenceReason(p)).toContain('主输出');
  });
  it('主输出排在最后也不会被截掉，连线照旧', () => {
    const p = parseProject({ mods: [...osc, { id: 'end', type: 'out' }], cables: [{ from: 'o0', fromPort: 'out', to: 'end', toPort: 'in' }] });
    expect(p.mods).toHaveLength(LIMITS.mods);
    expect(p.cables).toHaveLength(1);
  });
});
