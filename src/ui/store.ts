import { History } from '../core/history';
import type { Project } from '../core/project';

/** edit：普通编辑；load：换了整个工程，需要从头播放；scene：编排自动切换 */
export type Change = 'edit' | 'load' | 'scene';

const roster = (p: Project) => p.mods.map((m) => m.id).join();

export class Store {
  private history: History<Project>;
  private listeners: ((p: Project, why: Change) => void)[] = [];

  /** 每个历史版本属于第几次“换工程”；撤销跨过边界时，声音也要从头来 */
  private era = new WeakMap<Project, number>();
  private latest = 0;

  constructor(initial: Project) {
    this.history = new History(initial);
    this.era.set(initial, 0);
  }
  get project(): Project {
    return this.history.value;
  }
  get canUndo(): boolean {
    return this.history.canUndo;
  }
  get canRedo(): boolean {
    return this.history.canRedo;
  }
  subscribe(fn: (p: Project, why: Change) => void): void {
    this.listeners.push(fn);
  }
  private emit(why: Change): void {
    for (const fn of this.listeners) fn(this.project, why);
  }
  edit(next: Project, key: string | null = null): void {
    if (next === this.project) return;
    this.stay(next);
    this.history.push(next, key);
    this.emit('edit');
  }
  /** 换工程也记入历史：误点预设时可以撤销回来 */
  load(next: Project): void {
    this.era.set(next, ++this.latest);
    this.history.push(next);
    this.emit('load');
  }
  amend(next: Project): void {
    this.stay(next);
    this.history.amend(next);
    this.emit('scene');
  }
  seal(): void {
    this.history.seal();
  }
  private stay(next: Project): void {
    this.era.set(next, this.era.get(this.project)!);
  }
  /** 返回是否换到了另一座花园（模块不同），界面据此重新取景 */
  undo(): boolean {
    return this.travel(() => this.history.undo());
  }
  redo(): boolean {
    return this.travel(() => this.history.redo());
  }
  private travel(move: () => boolean): boolean {
    const before = this.project;
    if (!move()) return false;
    const crossed = this.era.get(before) !== this.era.get(this.project);
    this.emit(crossed ? 'load' : 'edit');
    return crossed && roster(before) !== roster(this.project);
  }
}
