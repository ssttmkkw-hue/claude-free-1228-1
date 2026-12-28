/** 现场录音：把主输出原样存成无损 WAV，连同你边听边改的每一个动作。 */
import { wavHeader } from '../core/wav';

/** 最长 10 分钟，约 115 MB，再长就可能撑爆手机内存 */
const MAX_SECONDS = 600;

export class Recording {
  private node: AudioWorkletNode;
  private parts: Int16Array<ArrayBuffer>[] = [];
  private frames = 0;
  private ended: (() => void) | null = null;

  constructor(private ctx: AudioContext, private source: AudioNode, onFull: () => void) {
    this.node = new AudioWorkletNode(ctx, 'recorder', { channelCount: 2, channelCountMode: 'explicit', outputChannelCount: [2] });
    this.node.port.onmessage = (e: MessageEvent<Int16Array<ArrayBuffer> | null>) => {
      if (!e.data) return this.ended?.();
      this.parts.push(e.data);
      const before = this.seconds;
      this.frames += e.data.length / 2;
      if (before < MAX_SECONDS && this.seconds >= MAX_SECONDS) onFull();
    };
    source.connect(this.node);
    // 处理器不输出声音，但要接到终点才会被驱动
    this.node.connect(ctx.destination);
  }
  get seconds(): number {
    return this.frames / this.ctx.sampleRate;
  }
  async finish(): Promise<Blob> {
    await new Promise<void>((resolve) => {
      this.ended = resolve;
      this.node.port.postMessage(null);
      // 音频线程万一没有回应，也要把已录到的交出去
      setTimeout(resolve, 400);
    });
    this.source.disconnect(this.node);
    this.node.disconnect();
    return new Blob([wavHeader(this.frames, 2, this.ctx.sampleRate), ...this.parts], { type: 'audio/wav' });
  }
}
