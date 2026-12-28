import { describe, expect, it } from 'vitest';
import { mustDef, type KnobDef } from '../src/core/modules';
import { emptyProject, setParam } from '../src/core/project';
import { PRESETS } from '../src/core/presets';
import { readValue } from '../src/ui/knob';
import { Store } from '../src/ui/store';

describe('工程仓库', () => {
  it('撤销跨过“换工程”时按重新载入处理，普通编辑则不会', () => {
    const store = new Store(emptyProject());
    const seen: string[] = [];
    store.subscribe((_, why) => seen.push(why));
    store.load(PRESETS[0].make());
    store.edit({ ...store.project, bpm: 111 });
    expect(store.undo()).toBe(false);
    expect(store.undo()).toBe(true);
    expect(store.redo()).toBe(true);
    expect(store.redo()).toBe(false);
    expect(seen).toEqual(['load', 'edit', 'edit', 'load', 'load', 'edit']);
  });
  it('换种子要重放，但不算换了花园', () => {
    const store = new Store(emptyProject());
    store.load({ ...store.project, seed: '新' });
    store.amend(setParam(store.project, 'out1', 'level', 10));
    const seen: string[] = [];
    store.subscribe((_, why) => seen.push(why));
    expect(store.undo()).toBe(false);
    expect(seen).toEqual(['load']);
  });
});

describe('旋钮手输', () => {
  const knob = (type: string, id: string) => mustDef(type).params.find((p) => p.id === id) as KnobDef;
  it('认得显示出来的单位', () => {
    expect(readValue(knob('filter', 'cutoff'), '1.2k')).toBe(1200);
    expect(readValue(knob('filter', 'cutoff'), '1.2 kHz')).toBe(1200);
    expect(readValue(knob('filter', 'cutoff'), '440Hz')).toBe(440);
    expect(readValue(knob('env', 'a'), '300ms')).toBeCloseTo(0.3);
    expect(readValue(knob('env', 'a'), '2')).toBe(2);
    expect(readValue(knob('env', 'a'), 'abc')).toBeNaN();
  });
});
