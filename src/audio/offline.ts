/** 离线渲染：用同一套机架和演奏器，把若干小节直接算成音频。 */
import { Clock, TICKS_PER_BAR } from '../core/clock';
import { Performer } from '../core/performer';
import { applyScene, sceneAtBar, type Project } from '../core/project';
import { createMaster, Rack } from './rack';
import { loadWorklets } from './worklet';

export async function renderProject(project: Project, bars: number, tail = 4, onProgress: (k: number) => void = () => {}, sampleRate = 44100): Promise<AudioBuffer> {
  const barSeconds = 240 / project.bpm;
  const length = bars * barSeconds + tail;
  const ctx = new OfflineAudioContext(2, Math.ceil(length * sampleRate), sampleRate);
  const worklets = await loadWorklets(ctx);
  const { input } = createMaster(ctx, ctx.destination);
  const first = sceneAtBar(project, 0);
  let scene = first;
  let current = first === null ? project : applyScene(project, first);
  const rack = new Rack(ctx, input, project.seed, worklets);
  rack.sync(current, 0);
  const performer = new Performer(current);
  const clock = new Clock(0.02, project.bpm, project.swing);

  const doBar = (bar: number) => {
    const next = sceneAtBar(project, bar);
    if (next !== null && next !== scene) {
      scene = next;
      current = applyScene(project, next);
      performer.update(current);
      rack.sync(current, clock.timeOf(bar * TICKS_PER_BAR));
    }
    for (let i = 0; i < TICKS_PER_BAR; i++) {
      const tick = bar * TICKS_PER_BAR + i;
      const time = clock.timeOf(tick);
      for (const e of performer.tick(tick)) rack.play(e, time, e.dur * clock.tickDuration);
    }
  };

  doBar(0);
  if (typeof ctx.suspend === 'function') {
    // 逐小节暂停、排音、继续：波形类参数也能准时切换，内存占用也更平稳
    const arm = (bar: number) => {
      if (bar >= bars) return;
      void ctx.suspend(bar * barSeconds).then(() => {
        onProgress((bar * barSeconds) / length);
        doBar(bar);
        arm(bar + 1);
        void ctx.resume();
      });
    };
    arm(1);
  } else for (let bar = 1; bar < bars; bar++) doBar(bar);

  const fade = Math.min(1.5, tail * 0.6);
  input.gain.setValueAtTime(1, length - fade);
  input.gain.linearRampToValueAtTime(0, length);
  const buffer = await ctx.startRendering();
  onProgress(1);
  return buffer;
}
