/**
 * 编排：场景何时切换、怎样渐变。
 * 实时播放、离线渲染和 MIDI 导出都让同一个 Conductor 领着走，所以三者听到的变化一致。
 */
import { TICKS_PER_BAR } from './clock';
import { mustDef, type Params } from './modules';
import { applyScene, sceneSpan, type Project } from './project';

/** 渐变时每隔多少 tick 推进一次（1/32 音符） */
export const FADE_STEP = 3;

/** 渐变途中的旋钮位置：频率、时间按比例走，其余按直线走。选项和步数这类只能整个换的，直接取目标值。 */
export function blendParams(type: string, from: Readonly<Params>, to: Readonly<Params>, k: number): Readonly<Params> {
  let out: Params | null = null;
  for (const d of mustDef(type).params) {
    const a = from[d.id], b = to[d.id];
    if (d.kind !== 'knob' || d.whole || typeof a !== 'number' || typeof b !== 'number' || a === b) continue;
    (out ??= { ...to })[d.id] = d.log ? a * (b / a) ** k : a + (b - a) * k;
  }
  return out ?? to;
}

/** 第 tick 刻真正该响的工程。不在渐变中就原样返回同一个对象。 */
export function soundingAt(p: Project, tick: number): Project {
  const span = sceneSpan(p, Math.floor(tick / TICKS_PER_BAR));
  // 正在手动试听别的场景时不插手
  if (!span || span.prev === null || span.scene !== p.scene) return p;
  const target = p.scenes[span.scene]!;
  const length = Math.min(target.fade ?? 0, target.bars) * TICKS_PER_BAR;
  const passed = span.into * TICKS_PER_BAR + (tick % TICKS_PER_BAR);
  if (passed >= length) return p;
  const from = p.scenes[span.prev]!.params;
  return { ...p, mods: p.mods.map((m) => {
    const params = from[m.id] ? blendParams(m.type, from[m.id], m.params, passed / length) : m.params;
    return params === m.params ? m : { ...m, params };
  }) };
}

export class Conductor {
  /** 当前所在的场景；没有轮换则为 null */
  scene: number | null = null;
  /** 此刻真正在响的工程（渐变途中，旋钮处在两个场景之间） */
  sounding!: Project;

  constructor(private project: Project) {}

  /** 走到第 tick 刻。声音需要更新时返回新的工程，否则返回 null。首次调用必有返回。 */
  advance(tick: number): Project | null {
    if (tick % TICKS_PER_BAR === 0) {
      const next = sceneSpan(this.project, tick / TICKS_PER_BAR)?.scene ?? null;
      if (next !== null && next !== this.scene) {
        this.scene = next;
        this.project = applyScene(this.project, next);
      }
    }
    return tick % FADE_STEP === 0 || !this.sounding ? this.settle(tick) : null;
  }

  /** 用户改动了工程：立刻换上，正在进行的渐变接着走。 */
  replace(p: Project, tick: number): Project {
    this.project = p;
    this.scene = p.scene;
    this.settle(tick);
    return this.sounding;
  }

  private settle(tick: number): Project | null {
    const next = soundingAt(this.project, tick);
    if (next === this.sounding) return null;
    return (this.sounding = next);
  }
}
