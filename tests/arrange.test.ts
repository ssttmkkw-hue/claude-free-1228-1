import { describe, expect, it } from 'vitest';
import { blendParams, Conductor, soundingAt } from '../src/core/arrange';
import { performBars } from '../src/core/midi';
import { defaultParams } from '../src/core/modules';
import { Performer } from '../src/core/performer';
import { PRESETS } from '../src/core/presets';
import { addMod, applyScene, emptyProject, enterScene, findMod, parseProject, sceneSpan, sceneStart, serializeProject, setParam, setSceneBars, setSceneFade, type Project } from '../src/core/project';

/** A：4 小节，音量 0；B：8 小节，音量 80，渐变 fade 小节 */
function song(fade: number): Project {
  let p = addMod(emptyProject(), 'osc', 0, 0)!.project;
  p = setSceneBars(setParam(enterScene(p, 0), 'osc1', 'level', 0), 0, 4);
  p = setParam(setParam(enterScene(p, 1), 'osc1', 'level', 80), 'osc1', 'oct', 2);
  return applyScene({ ...setSceneFade(p, 1, fade), arrange: true }, 0);
}
/** 逐刻走到 tick，返回那一刻在响的旋钮 */
function walk(p: Project, tick: number) {
  const c = new Conductor(p);
  for (let t = 0; t <= tick; t++) c.advance(t);
  return findMod(c.sounding, 'osc1')!.params;
}
const BAR = 96;

describe('场景渐变', () => {
  it('从上一个场景匀速滑到这一个，步数类整数直接换', () => {
    const p = song(4);
    expect(walk(p, 4 * BAR - 1).level).toBe(0);
    expect(walk(p, 4 * BAR)).toMatchObject({ level: 0, oct: 2 });
    expect(walk(p, 6 * BAR).level).toBeCloseTo(40);
    expect(walk(p, 8 * BAR).level).toBe(80);
  });
  it('没设渐变就立刻切换；渐变不会长过场景本身', () => {
    expect(walk(song(0), 4 * BAR).level).toBe(80);
    expect(walk(song(64), 8 * BAR).level).toBeCloseTo(40);
  });
  it('曲子开头不渐变，第二轮回到开头时才渐变', () => {
    const p = setSceneFade(song(0), 0, 2);
    expect(walk(p, 0).level).toBe(0);
    expect(walk(p, 13 * BAR).level).toBeCloseTo(40);
  });
  it('频率按比例滑动', () => {
    const at = (cutoff: number) => ({ ...defaultParams('filter'), cutoff });
    expect(blendParams('filter', at(100), at(1600), 0.5).cutoff).toBeCloseTo(400);
    const same = at(100);
    expect(blendParams('filter', at(100), same, 0.5)).toBe(same);
  });
  it('不在渐变中时原样返回，手动切到别的场景时不插手', () => {
    const p = song(4);
    expect(soundingAt(p, 0)).toBe(p);
    expect(soundingAt(p, 5 * BAR)).toBe(p);
  });
  it('渐变途中改旋钮，朝新目标继续', () => {
    const c = new Conductor(song(4));
    for (let t = 0; t <= 6 * BAR; t++) c.advance(t);
    const edited = setParam(applyScene(song(4), 1), 'osc1', 'level', 40);
    expect(findMod(c.replace(edited, 6 * BAR), 'osc1')!.params.level).toBeCloseTo(20);
  });
  it('编辑场景与存取都保留渐变长度，坏数据忽略', () => {
    const p = setParam(applyScene(song(4), 1), 'osc1', 'level', 33);
    expect(p.scenes[1]!.fade).toBe(4);
    expect(parseProject(JSON.parse(serializeProject(p)))).toEqual(p);
    const bad = JSON.parse(serializeProject(p));
    bad.scenes[1].fade = 'x';
    expect(parseProject(bad).scenes[1]).not.toHaveProperty('fade');
    expect(setSceneFade(p, 1, 0).scenes[1]).not.toHaveProperty('fade');
  });
  it('概率从 0 渐变到 100 时，音符由疏到密', () => {
    let p = addMod(emptyProject(), 'euclid', 0, 0, { steps: 16, hits: 16, prob: 0 })!.project;
    p = setSceneBars(enterScene(p, 0), 0, 1);
    p = setSceneBars(setParam(enterScene(p, 1), 'euclid1', 'prob', 100), 1, 16);
    const notes = performBars({ ...setSceneFade(p, 1, 16), arrange: true }, 17);
    const count = (a: number, b: number) => notes.filter((e) => e.tick >= a * BAR && e.tick < b * BAR).length;
    expect(count(0, 1)).toBe(0);
    expect(count(1, 9)).toBeGreaterThan(10);
    expect(count(9, 17)).toBeGreaterThan(count(1, 9) * 1.5);
  });
});

describe('编排位置', () => {
  it('知道从哪个场景过来、从第几小节开始', () => {
    const p = song(0);
    expect(sceneSpan(p, 0)).toEqual({ scene: 0, into: 0, prev: null });
    expect(sceneSpan(p, 5)).toEqual({ scene: 1, into: 1, prev: 0 });
    expect(sceneSpan(p, 12)).toEqual({ scene: 0, into: 0, prev: 1 });
    expect(sceneStart(p, 1)).toBe(4);
  });
  it('跳到中途：默默演奏过前面后，音符与从头听到的相同', () => {
    for (const preset of PRESETS) {
      const p = preset.make();
      const run = (from: number) => {
        const c = new Conductor(p);
        const perf = new Performer(p);
        const heard = [];
        for (let t = 0; t < 12 * BAR; t++) {
          const next = c.advance(t);
          if (next) perf.update(next);
          const out = perf.tick(t);
          if (t >= from) heard.push(...out);
        }
        return heard;
      };
      const start = 7 * BAR;
      const full = performBars(p, 12).filter((_, i, all) => all[i].tick >= start);
      expect(run(start).map((e) => e.notes)).toEqual(full.map((e) => e.notes));
    }
  });
});
