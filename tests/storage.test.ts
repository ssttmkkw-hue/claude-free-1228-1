import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addMod, connect, copyMods, emptyProject, type Project } from '../src/core/project';
import { fromShareHash, listSlots, listSnips, makeBackup, mergeSlots, parseBackup, parseClip, restoreBackup, saveSlot, saveSnip, toShareHash } from '../src/ui/storage';

/** 够用的假 localStorage；room 为总共能存多少字 */
function fakeStorage(room = Infinity, data = new Map<string, string>()) {
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      const others = [...data].reduce((n, [key, x]) => n + (key === k ? 0 : x.length), 0);
      if (others + v.length > room) throw new Error('QuotaExceeded');
      data.set(k, v);
    },
  });
  return data;
}
const garden = (name: string, bpm = 96): Project => ({ ...emptyProject(), name, bpm });
const duo = () => {
  let p = addMod(emptyProject(), 'prob', 0, 0)!.project;
  p = addMod(p, 'osc', 300, 0)!.project;
  return copyMods(connect(p, 'prob1', 'note', 'osc1', 'note').project, ['prob1', 'osc1', 'out1']);
};
beforeEach(() => fakeStorage());

describe('备份与恢复', () => {
  it('换一个浏览器也能完整恢复，重复恢复不会变多', () => {
    saveSlot(garden('甲'));
    saveSnip('二重奏', duo());
    const file = JSON.parse(makeBackup());
    fakeStorage();
    expect(restoreBackup(parseBackup(file)!)).toEqual({ slots: 1, snips: 1 });
    expect(listSlots()[0].name).toBe('甲');
    expect(parseClip(listSnips()[0].project)).toEqual(duo());
    expect(restoreBackup(parseBackup(file)!)).toEqual({ slots: 0, snips: 0 });
  });
  it('同名不同内容两份都留，再恢复一次也不重复', () => {
    const slot = (name: string, bpm: number, savedAt: number) => ({ name, savedAt, project: garden(name, bpm) });
    const once = mergeSlots([slot('甲', 90, 2)], [slot('甲', 120, 1)]);
    expect(once.list.map((x) => x.name)).toEqual(['甲', '甲 (2)']);
    expect((once.list[1].project as Project).name).toBe('甲 (2)');
    expect(mergeSlots(once.list, [slot('甲', 120, 1)]).added).toBe(0);
  });
  it('普通工程不是备份；坏条目剔除，不连累好的', () => {
    expect(parseBackup(garden('甲'))).toBeNull();
    expect(parseBackup(null)).toBeNull();
    const b = parseBackup({ kind: 'shengwen-backup', slots: [{ name: '坏', savedAt: 1, project: 7 }, null, { name: '好', savedAt: 1, project: garden('好') }], snips: 'x' })!;
    expect(b.slots.map((x) => x.name)).toEqual(['好']);
    expect(b.snips).toEqual([]);
  });
  it('空间不够时不留下半份', () => {
    const data = fakeStorage();
    saveSlot(garden('原有'));
    const pack = parseBackup({ kind: 'shengwen-backup', slots: [{ name: '新', savedAt: 1, project: garden('新') }], snips: [{ name: '组', savedAt: 1, project: duo() }] })!;
    // 存档放得下、模块组放不下：已写入的存档也要退回
    fakeStorage(1000, data);
    expect(restoreBackup(pack)).toBeNull();
    expect(listSlots().map((x) => x.name)).toEqual(['原有']);
    fakeStorage(5000, data);
    expect(restoreBackup(pack)).toEqual({ slots: 1, snips: 1 });
  });
});

describe('分享链接', () => {
  it('往返无损，含中文与场景渐变', async () => {
    const p = garden('雨荷 & 晨雾');
    expect(await fromShareHash(await toShareHash(p))).toEqual(p);
    expect(await fromShareHash('#别的')).toBeNull();
  });
});
