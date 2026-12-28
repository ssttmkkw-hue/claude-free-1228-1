/** 实时引擎：前瞻调度、播放控制、静音与监听。 */
import { Clock, TICKS_PER_BAR } from '../core/clock';
import { Performer, type Emission } from '../core/performer';
import { applyScene, sceneAtBar, type Project } from '../core/project';
import { createMaster, Rack } from './rack';
import { Recording } from './recording';
import { loadWorklets } from './worklet';

export interface PlayedNote extends Emission {
  time: number;
}

/** 前台提前 0.16 秒排好音符；后台标签页可能被降频，提前量放宽到 2.5 秒。 */
const AHEAD = 0.16;
const AHEAD_HIDDEN = 2.5;
const INTERVAL = 25;

/** 放在 Worker 里的节拍器：后台标签页的主线程计时器会被限到每秒一次，Worker 不会。 */
function createTicker(fn: () => void): () => void {
  try {
    const url = URL.createObjectURL(new Blob([`setInterval(()=>postMessage(0),${INTERVAL})`], { type: 'text/javascript' }));
    const worker = new Worker(url);
    worker.onmessage = fn;
    // 万一 Worker 启动失败，退回普通计时器
    let backup: ReturnType<typeof setInterval> | undefined;
    worker.onerror = () => (backup ??= setInterval(fn, INTERVAL));
    return () => {
      worker.terminate();
      clearInterval(backup);
      URL.revokeObjectURL(url);
    };
  } catch {
    const id = setInterval(fn, INTERVAL);
    return () => clearInterval(id);
  }
}

export class Engine {
  private ctx: AudioContext | null = null;
  private worklets = false;
  private master!: GainNode;
  private muteGain!: GainNode;
  private masterOut!: AudioNode;
  private rack: Rack | null = null;
  private performer: Performer | null = null;
  private clock: Clock | null = null;
  private stopTicker: (() => void) | null = null;
  private nextTick = 0;
  private scene: number | null = null;
  private queue: PlayedNote[] = [];
  private sceneQueue: { scene: number; time: number }[] = [];
  private starting: Promise<void> | null = null;
  private monitored: string | null = null;
  private monitorNode: AudioNode | null = null;
  analyser: AnalyserNode | null = null;
  playing = false;
  muted = false;
  private recording: Recording | null = null;
  /** 播放、静音或录音状态改变时通知界面 */
  onState: () => void = () => {};
  /** 录音结束，交出 WAV 文件 */
  onRecorded: (wav: Blob, seconds: number, full: boolean) => void = () => {};

  constructor(private project: Project) {
    document.addEventListener('visibilitychange', () => {
      if (!this.playing) return;
      // 手机来电或锁屏会打断声音，回到页面时接着放
      if (!document.hidden && this.ctx?.state !== 'running') void this.ctx?.resume().catch(() => {});
      this.pump();
    });
  }

  get time(): number {
    return this.ctx?.currentTime ?? 0;
  }
  get sampleRate(): number {
    return this.ctx?.sampleRate ?? 48000;
  }
  /** 当前听到的位置（tick），未播放时为 0 */
  get position(): number {
    if (!this.playing || !this.clock) return 0;
    return Math.max(0, this.nextTick - (this.clock.timeOf(this.nextTick) - this.time) / this.clock.tickDuration);
  }

  private async init(): Promise<AudioContext> {
    if (this.ctx) return this.ctx;
    const ctx = new AudioContext({ latencyHint: 'interactive' });
    this.ctx = ctx;
    this.muteGain = ctx.createGain();
    this.muteGain.gain.value = this.muted ? 0 : 1;
    this.muteGain.connect(ctx.destination);
    const chain = createMaster(ctx, this.muteGain);
    this.master = chain.input;
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 4096;
    this.analyser.smoothingTimeConstant = 0.78;
    this.monitorNode = chain.out;
    chain.out.connect(this.analyser);
    this.masterOut = chain.out;
    this.worklets = await loadWorklets(ctx);
    return ctx;
  }

  start(): Promise<void> {
    if (this.playing) return Promise.resolve();
    return (this.starting ??= this.begin().finally(() => (this.starting = null)));
  }

  private async begin(): Promise<void> {
    const ctx = await this.init();
    await ctx.resume();
    // 每次播放都从第 0 步、全新的节点开始：同一种子听到的开头永远一样
    this.rack?.dispose();
    this.rack = new Rack(ctx, this.master, this.project.seed, this.worklets);
    this.performer = new Performer(this.project);
    this.scene = null;
    this.rack.sync(this.project, ctx.currentTime);
    const t0 = ctx.currentTime + 0.12;
    this.clock = new Clock(t0, this.project.bpm, this.project.swing);
    this.nextTick = 0;
    this.queue = [];
    this.sceneQueue = [];
    this.master.gain.cancelScheduledValues(0);
    this.master.gain.setValueAtTime(0, ctx.currentTime);
    this.master.gain.linearRampToValueAtTime(1, t0);
    this.playing = true;
    this.applyMonitor();
    this.stopTicker = createTicker(() => this.pump());
    this.pump();
    this.onState();
  }

  stop(): void {
    if (!this.playing || !this.ctx) return;
    this.playing = false;
    this.stopTicker?.();
    this.stopTicker = null;
    this.master.gain.cancelScheduledValues(0);
    this.master.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
    const rack = this.rack;
    setTimeout(async () => {
      // 等尾音淡出再收录音，文件结尾才不会咔嗒一声
      await this.finishRecording();
      if (this.rack !== rack || this.playing || this.starting) return;
      rack?.dispose();
      this.rack = null;
      void this.ctx?.suspend();
    }, 350);
    this.queue = [];
    this.sceneQueue = [];
    this.onState();
  }

  get isRecording(): boolean {
    return !!this.recording;
  }
  /** 已录的秒数 */
  get recorded(): number {
    return this.recording?.seconds ?? 0;
  }
  /** 从此刻开始录下主输出（不受一键静音影响）；还没播放就从头播放。环境不支持时返回 false。 */
  async record(): Promise<boolean> {
    await this.start();
    if (!this.worklets || !this.ctx) return false;
    this.recording ??= new Recording(this.ctx, this.masterOut, () => void this.finishRecording(true));
    this.onState();
    return true;
  }
  async finishRecording(full = false): Promise<void> {
    const rec = this.recording;
    if (!rec) return;
    this.recording = null;
    this.onState();
    const wav = await rec.finish();
    this.onRecorded(wav, rec.seconds, full);
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.ctx) {
      this.muteGain.gain.cancelScheduledValues(0);
      this.muteGain.gain.setTargetAtTime(muted ? 0 : 1, this.ctx.currentTime, 0.012);
    }
    this.onState();
  }

  /** 编辑后同步到正在播放的声音；换了种子则需要重新播放才会从头生效。 */
  update(p: Project): void {
    this.project = p;
    if (!this.playing || !this.ctx) return;
    this.clock!.retime(this.nextTick, p.bpm, p.swing);
    this.performer!.update(p);
    this.rack!.sync(p, this.ctx.currentTime);
    this.scene = p.scene;
    this.applyMonitor();
  }

  /** 载入新工程：正在播放就从头重放。 */
  async load(p: Project): Promise<void> {
    this.project = p;
    if (!this.playing) return;
    this.playing = false;
    this.stopTicker?.();
    this.master.gain.setTargetAtTime(0, this.ctx!.currentTime, 0.02);
    await new Promise((r) => setTimeout(r, 90));
    await this.start();
  }

  /** 现场弹奏一个音，立刻发声。 */
  playKey(modId: string, midi: number, vel: number, seconds: number): void {
    if (!this.playing || !this.clock) return;
    const e: Emission = { from: modId, notes: [midi], vel, dur: seconds / this.clock.tickDuration, step: 0 };
    // 用非整数 tick 触发：只让音符流过变换和琶音器，不会惊动其他音序器
    this.deliver(this.performer!.tick(this.nextTick - 0.5, [e]), this.time + 0.004);
  }

  private deliver(list: Emission[], time: number): void {
    const now = this.time;
    for (const e of list) {
      this.rack!.play(e, Math.max(time, now + 0.001), e.dur * this.clock!.tickDuration);
      this.queue.push({ ...e, time });
    }
  }

  private pump(): void {
    if (!this.playing || !this.ctx || this.ctx.state !== 'running') return;
    const clock = this.clock!;
    const now = this.ctx.currentTime;
    if (clock.timeOf(this.nextTick) < now - 0.25) clock.jump(this.nextTick, now + 0.03);
    for (const { tick, time } of clock.collect(this.nextTick, now + (document.hidden ? AHEAD_HIDDEN : AHEAD))) {
      if (tick % TICKS_PER_BAR === 0) this.enterBar(tick / TICKS_PER_BAR, time);
      this.deliver(this.performer!.tick(tick), time);
      this.nextTick = tick + 1;
    }
    // 后台时界面不取队列，别让它无限增长
    if (this.queue.length > 600) this.queue.splice(0, this.queue.length - 300);
  }

  private enterBar(bar: number, time: number): void {
    const next = sceneAtBar(this.project, bar);
    if (next === null || next === this.scene) return;
    this.scene = next;
    this.project = applyScene(this.project, next);
    this.performer!.update(this.project);
    this.rack!.sync(this.project, time);
    this.sceneQueue.push({ scene: next, time });
  }

  /** 取出已经响起的音符，供界面闪光。 */
  drainNotes(): PlayedNote[] {
    const now = this.time;
    if (!this.queue.some((e) => e.time <= now)) return [];
    const due = this.queue.filter((e) => e.time <= now);
    this.queue = this.queue.filter((e) => e.time > now);
    return due;
  }
  /** 取出刚刚自动切换到的场景 */
  drainScene(): number | null {
    const now = this.time;
    const due = this.sceneQueue.filter((e) => e.time <= now);
    this.sceneQueue = this.sceneQueue.filter((e) => e.time > now);
    return due.at(-1)?.scene ?? null;
  }

  level(id: string): number {
    return this.playing ? (this.rack?.level(id) ?? 0) : 0;
  }
  cellsOf(id: string): readonly number[] {
    return this.performer?.cellsOf(id) ?? [];
  }

  /** 示波器改看某个模块；null 或无声模块则看主输出。 */
  monitor(id: string | null): void {
    this.monitored = id;
    this.applyMonitor();
  }
  private applyMonitor(): void {
    if (!this.analyser) return;
    const node = (this.monitored && this.playing && this.rack?.outputOf(this.monitored)) || this.masterOut;
    if (node === this.monitorNode) return;
    try {
      this.monitorNode?.disconnect(this.analyser);
    } catch {
      // 原节点已被删除，连接自然不存在
    }
    node.connect(this.analyser);
    this.monitorNode = node;
  }
}
