/** 分轨：每个声源单独成一轨，带着它自己经过的效果，拼起来就是整首曲子。 */
import { mustDef } from './modules';
import { findMod, findPort, modName, type Cable, type Project } from './project';

export interface Stem {
  /** 声源模块的编号 */
  id: string;
  name: string;
  /** 只剩这个声源的工程 */
  project: Project;
}

export const safeName = (name: string) => name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_');

/** 从主输出沿声音线往回走，列出听得见的模块；被静音的模块挡住去路。 */
function heard(p: Project, isSound: (c: Cable) => boolean): Set<string> {
  const out = p.mods.find((m) => m.type === 'out')!;
  const seen = new Set([out.id]);
  for (const id of seen) {
    for (const c of p.cables) if (c.to === id && isSound(c) && !findMod(p, c.from)!.muted) seen.add(c.from);
  }
  return seen;
}

const soundIn = (p: Project) => (c: Cable) => findPort(findMod(p, c.to)!.type, 'in', c.toPort)!.signal === 'audio';
/** 包络和 LFO 也能直接当声音用 */
const isSource = (type: string) => ['声源', '调制'].includes(mustDef(type).category);

export function splitStems(p: Project): Stem[] {
  const isSound = soundIn(p);
  const live = heard(p, isSound);
  const sources = p.mods.filter((m) => live.has(m.id) && isSource(m.type));
  const ids = new Set(sources.map((m) => m.id));
  return sources.map((s, i) => {
    // 只剪别的声源通往主输出的声音线；它们若还在调制这个声源，那些线照旧
    const cables = p.cables.filter((c) => !(ids.has(c.from) && c.from !== s.id && live.has(c.to) && isSound(c)));
    // 与主输出再无关联的模块不必渲染
    const need = new Set(p.mods.filter((m) => m.type === 'out').map((m) => m.id));
    for (const id of need) for (const c of cables) if (c.to === id) need.add(c.from);
    return {
      id: s.id,
      name: `${String(i + 1).padStart(2, '0')} ${safeName(modName(s))}`,
      project: { ...p, mods: p.mods.filter((m) => need.has(m.id)), cables: cables.filter((c) => need.has(c.from) && need.has(c.to)) },
    };
  });
}

/**
 * 独听：只留下与所选模块有关的声源，其余的暂时不送往主输出。
 * 选音序器或调制，听的是它驱动的声音；选效果，听的是流经它的声音。没有可听的则返回 null。
 */
export function soloView(p: Project, ids: readonly string[]): Project | null {
  const isSound = soundIn(p);
  const live = heard(p, isSound);
  const keep = new Set<string>();
  const seen = new Set<string>();
  const visit = (id: string): void => {
    const m = findMod(p, id);
    if (!m || m.muted || seen.has(id)) return;
    seen.add(id);
    const source = isSource(m.type) && live.has(id);
    if (source) keep.add(id);
    else if (['音序', '调制', '声源'].includes(mustDef(m.type).category)) p.cables.forEach((c) => c.from === id && !isSound(c) && visit(c.to));
    else if (live.has(id)) p.cables.forEach((c) => c.to === id && isSound(c) && live.has(c.from) && visit(c.from));
  };
  ids.forEach(visit);
  if (!keep.size) return null;
  return { ...p, cables: p.cables.filter((c) => !(live.has(c.from) && !keep.has(c.from) && isSource(findMod(p, c.from)!.type) && live.has(c.to) && isSound(c))) };
}
