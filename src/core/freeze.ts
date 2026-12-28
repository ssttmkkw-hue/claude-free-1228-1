/** 定格：把刚才听到的 16 步变成一块“画布旋律”，从此可以反复听、逐格改。 */
import { DRAW_COLS, DRAW_ROWS, mustDef, RATES, type Params } from './modules';
import { addMod, connect, findMod, modName, renameMod, type Project } from './project';
import { getScale, midiToDegree } from './theory';

/** 一次发声的记录；tick 可带小数（现场弹奏不一定踩在格子上） */
export interface Heard {
  tick: number;
  notes: readonly number[];
  dur: number;
}

/** 能被定格的模块：会发出音符，且本身不是画布 */
export const canFreeze = (type: string) => type !== 'draw' && mustDef(type).outputs.some((o) => o.signal === 'note');

/** 这个模块按哪种步长走；只听人弹奏、没有自己步长时返回 null */
function rateOf(p: Project, id: string): number | null {
  const m = findMod(p, id)!;
  if (typeof m.params.rate === 'number') return m.params.rate;
  for (const c of p.cables) {
    if (c.to !== id) continue;
    const r = rateOf(p, c.from);
    if (r !== null) return r;
  }
  return null;
}
const rateIndex = (ticks: number) => RATES.findIndex((r) => r.ticks === ticks);

/** 算出“画布旋律”的旋钮与图案。没有可用的音符则返回 null。 */
export function freezeParams(p: Project, id: string, heard: readonly Heard[]): Params | null {
  if (!heard.length) return null;
  const last = Math.max(...heard.map((e) => e.tick));
  // 手弹的没有步长可循：一小节之内按十六分音符记，更长就按八分音符记两小节
  const recent = heard.filter((e) => e.tick > last - 192);
  const rate = rateOf(p, id) ?? rateIndex(last - Math.min(...recent.map((e) => e.tick)) < 93 ? 6 : 12);
  const ticks = RATES[rate].ticks;
  const step = (e: Heard) => Math.round(e.tick / ticks);
  const end = Math.max(...heard.map(step));
  const kept = heard.filter((e) => step(e) > end - DRAW_COLS);

  const scale = getScale(p.scale);
  const n = scale.steps.length;
  const degrees = kept.flatMap((e) => e.notes.map((x) => ({ col: step(e) % DRAW_COLS, deg: midiToDegree(x, p.root, scale) })));
  // 画布只有十行：挑能装下最多音的八度，装不下的移到最近的同名音
  const fits = (oct: number) => degrees.filter((d) => d.deg >= oct * n && d.deg < oct * n + DRAW_ROWS).length;
  const oct = [0, -1, 1, -2, 2, -3, 3].reduce((best, o) => (fits(o) > fits(best) ? o : best));
  const grid = new Array<number>(DRAW_COLS).fill(0);
  for (const { col, deg } of degrees) {
    let row = deg - oct * n;
    while (row < 0) row += n;
    while (row >= DRAW_ROWS) row -= n;
    grid[col] |= 1 << row;
  }
  const lengths = kept.map((e) => e.dur / ticks).sort((a, b) => a - b);
  const gate = Math.min(4, Math.max(0.1, Number(lengths[lengths.length >> 1].toFixed(2))));
  const accent = findMod(p, id)!.params.accent;
  return { grid, rate, oct, gate, density: 100, accent: typeof accent === 'number' ? accent : 0 };
}

/**
 * 种下定格的图案，接管原模块送出的连线；原模块留在画布上，想换回去重新接线即可。
 * 键盘例外：连线两边都留着，这样可以一边循环一边接着弹。
 */
export function freezeMod(p: Project, id: string, params: Params, x: number, y: number): { project: Project; id: string } | null {
  const src = findMod(p, id);
  const added = src && addMod(p, 'draw', x, y, params);
  if (!added) return null;
  const mine = p.cables.filter((c) => c.from === id);
  let project = renameMod(added.project, added.id, `定格 ${modName(src)}`);
  if (src.type !== 'keys') project = { ...project, cables: project.cables.filter((c) => c.from !== id) };
  for (const c of mine) project = connect(project, added.id, 'note', c.to, c.toPort).project;
  return { project, id: added.id };
}
