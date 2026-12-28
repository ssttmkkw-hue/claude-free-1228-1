/**
 * 包络的解析模型。
 * Web Audio 无法可靠地“从当前值重新触发”（cancelAndHold 并非所有浏览器都有），
 * 所以在这里自己算出任意时刻的包络值，重触发时从该值平滑接上，不产生咔嗒声。
 */
export interface EnvShape {
  a: number;
  d: number;
  s: number;
  r: number;
}

/** 参数对象需要的最小接口，方便测试时用假对象代替 AudioParam。 */
export interface ParamLike {
  cancelScheduledValues(t: number): unknown;
  setValueAtTime(v: number, t: number): unknown;
  linearRampToValueAtTime(v: number, t: number): unknown;
  setTargetAtTime(v: number, t: number, tc: number): unknown;
}

const MIN = 0.002;

export class EnvelopeTracker {
  private t0 = -Infinity;
  private v0 = 0;
  private peak = 0;
  private attackEnd = -Infinity;
  private gateEnd = -Infinity;
  private shape: EnvShape = { a: 0.01, d: 0.1, s: 0.5, r: 0.1 };

  private sustainValue(t: number): number {
    const { d, s } = this.shape;
    const target = this.peak * s;
    return target + (this.peak - target) * Math.exp(-(t - this.attackEnd) / (Math.max(MIN, d) / 3));
  }

  valueAt(t: number): number {
    if (t < this.t0 || this.t0 === -Infinity) return 0;
    if (t < this.attackEnd) return this.v0 + ((this.peak - this.v0) * (t - this.t0)) / (this.attackEnd - this.t0);
    if (t < this.gateEnd) return this.sustainValue(t);
    return this.sustainValue(this.gateEnd) * Math.exp(-(t - this.gateEnd) / (Math.max(MIN, this.shape.r) / 3));
  }

  trigger(param: ParamLike, t: number, dur: number, peak: number, shape: EnvShape): void {
    const v = this.valueAt(t);
    param.cancelScheduledValues(t);
    if (t < this.attackEnd) param.linearRampToValueAtTime(v, t);
    else param.setValueAtTime(v, t);
    this.shape = shape;
    this.t0 = t;
    this.v0 = v;
    this.peak = peak;
    this.attackEnd = t + Math.max(MIN, shape.a);
    this.gateEnd = Math.max(t + dur, this.attackEnd);
    param.linearRampToValueAtTime(peak, this.attackEnd);
    param.setTargetAtTime(peak * shape.s, this.attackEnd, Math.max(MIN, shape.d) / 3);
    param.setTargetAtTime(0, this.gateEnd, Math.max(MIN, shape.r) / 3);
  }

  /** 提前松手：从此刻的值开始释放。已经在释放中则不管。 */
  release(param: ParamLike, t: number): void {
    if (t >= this.gateEnd) return;
    const v = this.valueAt(t);
    param.cancelScheduledValues(t);
    if (t < this.attackEnd) param.linearRampToValueAtTime(v, t);
    else param.setValueAtTime(v, t);
    this.t0 = this.attackEnd = this.gateEnd = t;
    this.v0 = this.peak = v;
    param.setTargetAtTime(0, t, Math.max(MIN, this.shape.r) / 3);
  }
}
