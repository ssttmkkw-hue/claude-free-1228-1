/** 实时引擎：前瞻调度、播放控制、静音与监听。 */
import { Conductor } from '../core/arrange';
import { Clock, TICKS_PER_BAR } from '../core/clock';
import { Performer, type Emission } from '../core/performer';
import type { Heard } from '../core/freeze';
import { applyScene, type Project } from '../core/project';
import { soloView } from '../core/stems';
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
/** 按住的键先当作很长的音，松手时再收 */
const HOLD = 3600;
/** 每个模块记住最近多少次发声，够“定格”用 */
const MEMORY = 96;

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
  private conductor: Conductor | null = null;
  private startTick = 0;
  private turn = 0;
  private queue: PlayedNote[] = [];
  private sceneQueue: { scene: number; time: number }[] = [];
  private starting: Promise<void> | null = null;
  private monitored: string | null = null;
  private monitorNode: AudioNode | null = null;
  analyser: AnalyserNode | null = null;
  playing = false;
  muted = false;
  /** 正在独听的模块；空表示听全部 */
  private solo: readonly string[] = [];
  private presses = 0;
  private memory = new Map<string, Heard[]>();
  private stoppedAt = 0;
  private recording: Recording | null = null;
  /** 播放、静音或录音状态改变时通知界面 */
  onState: () => void = () => {};
  /** 录音结束，交出 WAV 文件 */
  onRecorded: (wav: Blob, seconds: number, full: boolean) => void = () => {};

  /** 真正拿去发声的工程：独听时少了别的声源 */
  private project: Project;
  constructor(private whole: Project) {
    this.project = whole;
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
    return Math.max(this.startTick, this.nextTick - (this.clock.timeOf(this.nextTick) - this.time) / this.clock.tickDuration);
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

  /** 从第 bar 小节（从 0 数）开始播放。 */
  start(bar = 0): Promise<void> {
    if (this.playing) return Promise.resolve();
    return (this.starting ??= this.begin(bar).finally(() => (this.starting = null)));
  }

  private async begin(bar: number): Promise<void> {
    const ctx = await this.init();
    await ctx.resume();
    // 每次播放都用全新的节点和演奏器：同一种子听到的开头永远一样
    this.rack?.dispose();
    this.rack = new Rack(ctx, this.master, this.project.seed, this.worklets);
    this.conductor = new Conductor(this.project);
    this.performer = new Performer(this.project);
    this.startTick = bar * TICKS_PER_BAR;
    // 从中途开始时，先不出声地把前面演奏一遍：旋律会记住并变异乐句，跳过去就不是同一首了
    for (let tick = 0; tick < this.startTick; tick++) {
      const next = this.conductor.advance(tick);
      if (next) this.performer.update(next);
      this.performer.tick(tick);
    }
    this.conductor.advance(this.startTick);
    this.performer.update(this.conductor.sounding);
    this.rack.sync(this.conductor.sounding, ctx.currentTime);
    const t0 = ctx.currentTime + 0.12;
    this.clock = new Clock(t0, this.project.bpm, this.project.swing);
    this.clock.jump(this.startTick, t0);
    this.nextTick = this.startTick;
    this.queue = [];
    this.memory.clear();
    this.sceneQueue = this.conductor.scene === null ? [] : [{ scene: this.conductor.scene, time: ctx.currentTime }];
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
    this.turn++;
    this.stoppedAt = this.position;
    this.playing = false;
    this.stopTicker?.();
    this.stopTicker = null;
    this.master.gain.cancelScheduledValues(0);
    this.master.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
    const rack = this.rack;
    // 先认领这一段录音：若马上又按了录音，那是新的一段，不能被这里收走
    const rec = this.recording;
    this.recording = null;
    setTimeout(async () => {
      // 等尾音淡出再收录音，文件结尾才不会咔嗒一声
      if (rec) await this.deliverRecording(rec, false);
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
    await this.deliverRecording(rec, full);
  }
  private async deliverRecording(rec: Recording, full: boolean): Promise<void> {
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
  update(whole: Project): void {
    const p = this.adopt(whole);
    if (!this.playing || !this.ctx) return;
    this.clock!.retime(this.nextTick, p.bpm, p.swing);
    // 下一个场景已提前排好、界面还没跟上时，别把声音拽回旧场景
    const ahead = this.sceneQueue.at(-1)?.scene;
    const now = p.arrange && ahead !== undefined && ahead !== p.scene && p.scenes[ahead] ? applyScene(p, ahead) : p;
    const next = this.conductor!.replace(now, this.nextTick);
    this.performer!.update(next);
    this.rack!.sync(next, this.ctx.currentTime);
    this.applyMonitor();
  }

  private adopt(whole: Project): Project {
    this.whole = whole;
    // 编号会重复使用：删掉的模块不能把记忆留给后来的同名者
    for (const id of this.memory.keys()) if (!whole.mods.some((m) => m.id === id)) this.memory.delete(id);
    return (this.project = (this.solo.length && soloView(whole, this.solo)) || whole);
  }
  /** 独听所选模块；传空则恢复全部。只影响现场（含录音），不影响导出。 */
  setSolo(ids: readonly string[]): void {
    this.solo = ids;
    this.update(this.whole);
  }

  /** 载入新工程：正在播放就从头重放。 */
  async load(p: Project): Promise<void> {
    this.adopt(p);
    if (this.playing) await this.seek(0);
    // 停着时换了工程，“定格”不该还认得上一首的音符
    else this.memory.clear();
  }

  /** 跳到第 bar 小节（从 0 数）；没在播放就从那里开始播放。 */
  async seek(bar: number): Promise<void> {
    if (!this.playing) return this.start(bar);
    // 淡出期间仍算“播放中”，这样此时按停止才有效；连续跳转则只认最后一次
    const turn = ++this.turn;
    this.stopTicker?.();
    this.stopTicker = null;
    this.master.gain.setTargetAtTime(0, this.ctx!.currentTime, 0.02);
    await new Promise((r) => setTimeout(r, 90));
    if (!this.playing || turn !== this.turn) return;
    this.playing = false;
    await this.start(bar);
  }

  /** 现场按下一个键，立刻发声；返回松手函数。按得再短也至少响 seconds 秒。 */
  pressKey(modId: string, midi: number, vel: number, seconds: number): () => void {
    if (!this.playing || !this.clock) return () => {};
    const press = ++this.presses;
    const { rack, performer, clock } = this;
    const began = this.time;
    const tick = this.position;
    const e: Emission = { from: modId, notes: [midi], vel, dur: HOLD / clock.tickDuration, step: 0, press };
    // 用非整数 tick 触发：只让音符流过变换和琶音器，不会惊动其他音序器
    const sent = performer!.tick(this.nextTick - 0.5, [e]);
    this.deliver(sent, this.time + 0.004);
    const notes = sent.map((x) => this.remember(x, tick, seconds / clock.tickDuration));
    let lifted = false;
    return () => {
      if (lifted) return;
      lifted = true;
      const wait = seconds - (this.time - began);
      const lift = () => {
        for (const x of notes) x.dur = Math.max(x.dur, (this.time - began) / clock.tickDuration);
        // 其间重放过，旧机架已经拆掉
        if (!this.playing || this.rack !== rack) return;
        performer!.release(press);
        rack!.release(press, this.time + 0.004);
      };
      if (wait > 0) setTimeout(lift, wait * 1000);
      else lift();
    };
  }

  private remember(e: Emission, tick: number, dur = e.dur): Heard {
    const list = this.memory.get(e.from) ?? this.memory.set(e.from, []).get(e.from)!;
    const x: Heard = { tick, notes: e.notes, dur };
    list.push(x);
    if (list.length > MEMORY) list.shift();
    return x;
  }
  /** 某个音符模块最近真正响过的音；停止之后仍可取，重新播放才清空。 */
  heard(id: string): readonly Heard[] {
    const now = this.playing ? this.position : this.stoppedAt;
    return (this.memory.get(id) ?? []).filter((x) => x.tick <= now);
  }

  private deliver(list: Emission[], time: number): void {
    const now = this.time;
    for (const e of list) {
      this.rack!.play(e, Math.max(time, now + 0.001), e.dur * this.clock!.tickDuration);
      this.queue.push({ ...e, time });
    }
  }

  private pump(): void {
    if (!this.playing || !this.stopTicker || !this.ctx || this.ctx.state !== 'running') return;
    const clock = this.clock!;
    const now = this.ctx.currentTime;
    if (clock.timeOf(this.nextTick) < now - 0.25) clock.jump(this.nextTick, now + 0.03);
    for (const { tick, time } of clock.collect(this.nextTick, now + (document.hidden ? AHEAD_HIDDEN : AHEAD))) {
      this.advance(tick, time);
      const list = this.performer!.tick(tick);
      this.deliver(list, time);
      for (const e of list) this.remember(e, tick);
      this.nextTick = tick + 1;
    }
    // 后台时界面不取队列，别让它无限增长
    if (this.queue.length > 600) this.queue.splice(0, this.queue.length - 300);
  }

  private advance(tick: number, time: number): void {
    const conductor = this.conductor!;
    const before = conductor.scene;
    const next = conductor.advance(tick);
    if (next) {
      this.performer!.update(next);
      this.rack!.sync(next, time);
    }
    if (conductor.scene !== null && conductor.scene !== before) this.sceneQueue.push({ scene: conductor.scene, time });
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
