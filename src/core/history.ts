/** 撤销 / 重做。相同 key 的连续改动（例如拖动同一个旋钮）合并成一步。 */
export class History<T> {
  private past: T[] = [];
  private future: T[] = [];
  private lastKey: string | null = null;

  constructor(private current: T, private readonly limit = 200) {}

  get value(): T {
    return this.current;
  }
  get canUndo(): boolean {
    return this.past.length > 0;
  }
  get canRedo(): boolean {
    return this.future.length > 0;
  }

  push(next: T, key: string | null = null): void {
    if (next === this.current) return;
    if (key === null || key !== this.lastKey) {
      this.past.push(this.current);
      if (this.past.length > this.limit) this.past.shift();
    }
    this.lastKey = key;
    this.current = next;
    this.future = [];
  }

  /** 替换当前状态而不留下撤销记录（例如编排自动切换场景）。 */
  amend(next: T): void {
    this.current = next;
    this.lastKey = null;
  }

  /** 一次手势结束：之后即便 key 相同也另起一步。 */
  seal(): void {
    this.lastKey = null;
  }

  undo(): boolean {
    if (!this.past.length) return false;
    this.future.push(this.current);
    this.current = this.past.pop()!;
    this.lastKey = null;
    return true;
  }

  redo(): boolean {
    if (!this.future.length) return false;
    this.past.push(this.current);
    this.current = this.future.pop()!;
    this.lastKey = null;
    return true;
  }
}
