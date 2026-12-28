/** 本地存档与分享链接。 */
import { copyMods, parseProject, serializeProject, type Clip, type Project } from '../core/project';

const AUTO = 'shengwen.auto';
const SLOTS = 'shengwen.slots';
const SNIPS = 'shengwen.snips';
const REPLACED = 'shengwen.replaced';
const KEEP_REPLACED = 3;

function read(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}
/** 返回是否写入成功：隐私模式或空间已满时会失败 */
function write(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export const saveAuto = (p: Project) => write(AUTO, serializeProject(p, false));
export function loadAuto(): Project | null {
  try {
    return parseProject(read(AUTO));
  } catch {
    return null;
  }
}

export interface Slot {
  name: string;
  savedAt: number;
  project: unknown;
}
const readSlots = (key: string): Slot[] => {
  const raw = read(key);
  return Array.isArray(raw) ? raw.filter((x): x is Slot => typeof x?.name === 'string' && typeof x?.savedAt === 'number') : [];
};
export const listSlots = () => readSlots(SLOTS);
/** 同名存档会被覆盖 */
export function saveSlot(p: Project): boolean {
  const rest = listSlots().filter((x) => x.name !== p.name);
  return write(SLOTS, JSON.stringify([{ name: p.name, savedAt: Date.now(), project: p }, ...rest]));
}
export function deleteSlot(name: string): void {
  write(SLOTS, JSON.stringify(listSlots().filter((x) => x.name !== name)));
}

/** 改过却没存档就被换下的作品，留最近几份，免得误点预设或打开分享链接后找不回来 */
export const listReplaced = () => readSlots(REPLACED);
export const keepReplaced = (p: Project) =>
  write(REPLACED, JSON.stringify([{ name: p.name, savedAt: Date.now(), project: p }, ...listReplaced()].slice(0, KEEP_REPLACED)));

/** “我的模块组”：存下一组接好的模块，在任何工程里都能再种一次。同名会覆盖 */
export const listSnips = () => readSlots(SNIPS);
export const saveSnip = (name: string, clip: Clip) =>
  write(SNIPS, JSON.stringify([{ name, savedAt: Date.now(), project: clip }, ...listSnips().filter((x) => x.name !== name)]));
export const deleteSnip = (name: string) => write(SNIPS, JSON.stringify(listSnips().filter((x) => x.name !== name)));
/** 外来数据变成可以种下的模块组；坏得没法用就抛错 */
export function parseClip(raw: unknown): Clip {
  const p = parseProject(raw);
  return copyMods(p, p.mods.map((m) => m.id));
}

// ── 备份：全部存档与模块组装进一个文件 ──
export interface Backup {
  slots: Slot[];
  snips: Slot[];
}
const BACKUP = 'shengwen-backup';
export const makeBackup = () => JSON.stringify({ kind: BACKUP, version: 1, slots: listSlots(), snips: listSnips() });

/** 认出备份文件；不是备份则返回 null。打不开的条目会被剔除。 */
export function parseBackup(raw: unknown): Backup | null {
  const r = raw as { kind?: unknown; slots?: unknown; snips?: unknown } | null;
  if (r?.kind !== BACKUP) return null;
  const clean = (list: unknown, usable: (p: unknown) => boolean) => (Array.isArray(list) ? list : []).filter((x): x is Slot => {
    if (typeof x?.name !== 'string' || !x.name || !Number.isFinite(x.savedAt)) return false;
    try {
      return usable(x.project);
    } catch {
      return false;
    }
  });
  return { slots: clean(r.slots, (p) => !!parseProject(p)), snips: clean(r.snips, (p) => parseClip(p).mods.length > 0) };
}

/** 并入另一批存档，绝不覆盖已有的：同名但内容不同就另起名字，完全相同则跳过。 */
export function mergeSlots(mine: readonly Slot[], more: readonly Slot[]): { list: Slot[]; added: number } {
  const print = (x: Slot) => JSON.stringify({ ...(x.project as object), name: '' });
  const list = [...mine];
  let added = 0;
  for (const x of more) {
    const family = (n: string) => n === x.name || (n.startsWith(`${x.name} (`) && /^\d+\)$/.test(n.slice(x.name.length + 2)));
    const kin = list.filter((y) => family(y.name));
    if (kin.some((y) => print(y) === print(x))) continue;
    let name = x.name;
    for (let i = 2; list.some((y) => y.name === name); i++) name = `${x.name} (${i})`;
    const project = name === x.name || !('name' in (x.project as object)) ? x.project : { ...(x.project as object), name };
    list.push({ name, savedAt: x.savedAt, project });
    added++;
  }
  return { list: list.sort((a, b) => b.savedAt - a.savedAt), added };
}
/** 返回新增数量；存不下则返回 null，且不留下半份 */
export function restoreBackup(b: Backup): { slots: number; snips: number } | null {
  const before = listSlots();
  const slots = mergeSlots(before, b.slots);
  const snips = mergeSlots(listSnips(), b.snips);
  if (!write(SLOTS, JSON.stringify(slots.list))) return null;
  if (!write(SNIPS, JSON.stringify(snips.list))) {
    write(SLOTS, JSON.stringify(before));
    return null;
  }
  return { slots: slots.added, snips: snips.added };
}

export function readFlag(key: string): string | null {
  try {
    return localStorage.getItem(`shengwen.${key}`);
  } catch {
    return null;
  }
}
export const writeFlag = (key: string, value: string) => write(`shengwen.${key}`, value);

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const body = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(body).arrayBuffer());
}

/** 工程压缩后放进网址的 # 之后；# 后的内容不会发给任何服务器。 */
export async function toShareHash(p: Project): Promise<string> {
  const bytes = await pipe(new TextEncoder().encode(serializeProject(p, false)), new CompressionStream('deflate-raw'));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return `#g=${btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}
export async function fromShareHash(hash: string): Promise<Project | null> {
  if (!hash.startsWith('#g=')) return null;
  const bin = atob(hash.slice(3).replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = await pipe(Uint8Array.from(bin, (c) => c.charCodeAt(0)), new DecompressionStream('deflate-raw'));
  return parseProject(JSON.parse(new TextDecoder().decode(bytes)));
}
