import { History } from '../core/history';
import type { Project } from '../core/project';

/** edit：普通编辑；load：换了整个工程，需要从头播放；scene：编排自动切换 */
export type Change = 'edit' | 'load' | 'scene';

export class Store {
  private history: History<Project>;
  private listeners: ((p: Project, why: Change) => void)[] = [];

  constructor(initial: Project) {
    this.history = new History(initial);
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
    this.history.push(next, key);
    this.emit('edit');
  }
  /** 换工程也记入历史：误点预设时可以撤销回来 */
  load(next: Project): void {
    this.history.push(next);
    this.emit('load');
  }
  amend(next: Project): void {
    this.history.amend(next);
    this.emit('scene');
  }
  seal(): void {
    this.history.seal();
  }
  undo(): void {
    if (this.history.undo()) this.emit('edit');
  }
  redo(): void {
    if (this.history.redo()) this.emit('edit');
  }
}
