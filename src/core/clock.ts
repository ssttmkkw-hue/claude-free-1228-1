/**
 * 音乐时钟：tick ↔ 秒。每个四分音符 24 tick。
 * 时间总是从锚点直接算出（锚点 + tick 数 × 每 tick 时长），不做累加，所以不会漂移。
 */
export const PPQ = 24;
export const TICKS_PER_BAR = PPQ * 4;
const EIGHTH = PPQ / 2;

/** 摇摆：把每个八分音符里的后半个十六分推迟。swing 0–0.6，返回带小数的 tick。 */
export function swingTick(tick: number, swing: number): number {
  const base = Math.floor(tick / EIGHTH) * EIGHTH;
  const pos = (tick - base) / EIGHTH;
  const mid = 0.5 + 0.25 * swing;
  const warped = pos < 0.5 ? pos * 2 * mid : mid + (pos - 0.5) * 2 * (1 - mid);
  return base + warped * EIGHTH;
}

export class Clock {
  private anchorTick = 0;
  constructor(private anchorTime: number, public bpm: number, public swing: number) {}

  get tickDuration(): number {
    return 60 / this.bpm / PPQ;
  }

  timeOf(tick: number): number {
    return this.anchorTime + (swingTick(tick, this.swing) - this.anchorTick) * this.tickDuration;
  }

  /** 从 atTick 起换用新的速度；此前的时间不受影响。 */
  retime(atTick: number, bpm: number, swing: number): void {
    if (bpm === this.bpm && swing === this.swing) return;
    // 在八分音符的边界上重新落锚：那里摇摆偏移为 0
    const edge = Math.floor(atTick / EIGHTH) * EIGHTH;
    const now = this.timeOf(atTick);
    this.bpm = bpm;
    this.swing = swing;
    this.anchorTick = edge;
    this.anchorTime = now - (swingTick(atTick, swing) - edge) * this.tickDuration;
  }

  /** 电脑休眠或主线程长时间卡死后，把 atTick 挪到 time，避免一口气补发一堆音符。 */
  jump(atTick: number, time: number): void {
    this.anchorTime += time - this.timeOf(atTick);
  }

  /** 取出从 from 开始、时间早于 horizon 的所有 tick。 */
  collect(from: number, horizon: number): { tick: number; time: number }[] {
    const out: { tick: number; time: number }[] = [];
    for (let tick = from; ; tick++) {
      const time = this.timeOf(tick);
      if (time >= horizon) return out;
      out.push({ tick, time });
    }
  }
}
