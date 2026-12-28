/** 按下播放却没声音时，说清楚缺了哪一步。 */
import { mustDef } from './modules';
import { findMod, findPort, type Mod, type Project } from './project';

/** 能确定不会出声时返回原因；会响或说不准则返回 null。 */
export function silenceReason(p: Project): string | null {
  const out = p.mods.find((m) => m.type === 'out')!;
  const feeds = (id: string, port?: string) =>
    p.cables.filter((c) => c.to === id && (!port || c.toPort === port)).map((c) => ({ mod: findMod(p, c.from)!, signal: findPort(findMod(p, id)!.type, 'in', c.toPort)!.signal }));

  if (!feeds(out.id).length) return '还没有声音接到主输出：把声源的“声音”圆点拖过去';
  if (out.params.level === 0) return '主输出的音量是 0，把它转大一点';

  // 从主输出沿声音线往回找声源；被静音的模块挡住去路
  const seen = new Set<string>([out.id]);
  const stack = [out.id];
  const sources: Mod[] = [];
  let blocked = false;
  while (stack.length) {
    for (const { mod, signal } of feeds(stack.pop()!)) {
      if (signal !== 'audio' || seen.has(mod.id)) continue;
      seen.add(mod.id);
      if (mod.muted) blocked = true;
      else {
        const { category } = mustDef(mod.type);
        // 包络和 LFO 也能当声音用，说不准，不下结论
        if (category === '调制') return null;
        if (category === '声源') sources.push(mod);
        stack.push(mod.id);
      }
    }
  }
  if (!sources.length) return blocked ? '通往主输出的模块被静音了，点它标题旁的小喇叭恢复' : '声音线上还没有声源：加一个振荡器、拨弦或鼓试试';

  /** 音符线上游有没有会自己演奏的音序器；只有键盘时要等人来弹 */
  const drive = (id: string): 'auto' | 'keys' | null => {
    let found: 'keys' | null = null;
    for (const { mod } of feeds(id, 'note')) {
      if (mod.muted) continue;
      const kind = mod.type === 'keys' ? 'keys' : mustDef(mod.type).inputs.length ? drive(mod.id) : 'auto';
      if (kind === 'auto') return 'auto';
      found ??= kind;
    }
    return found;
  };
  let keys = false;
  for (const s of sources) {
    if (s.type === 'noise' || (s.type === 'osc' && (s.params.mode === 1 || !feeds(s.id, 'note').length))) return null;
    const kind = drive(s.id);
    if (kind === 'auto') return null;
    keys ||= kind === 'keys';
  }
  return keys ? '等你来弹：按键盘上的 A–L' : '声源在等音符：接一个音序器给它，比如“概率音序器”';
}
