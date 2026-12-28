/** 本地存档与分享链接。 */
import { parseProject, serializeProject, type Project } from '../core/project';

const AUTO = 'shengwen.auto';
const SLOTS = 'shengwen.slots';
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
