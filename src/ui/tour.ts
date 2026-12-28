/** 新手引导：三步连出第一个声音。每一步都看真实的工程状态来判断是否完成。 */
import { emptyProject, findMod, type Project } from '../core/project';
import { addMod, connect } from '../core/project';
import type { Board } from './board';
import { h } from './dom';
import type { Store } from './store';

interface Step {
  title: string;
  text: string;
  done(p: Project): boolean;
  /** 需要高亮的元素 */
  targets(p: Project): string[];
  help(p: Project): Project;
}
const first = (p: Project, type: string) => p.mods.find((m) => m.type === type);
const outId = (p: Project) => first(p, 'out')!.id;
const linked = (p: Project, a: string, b: string) => p.cables.some((c) => findMod(p, c.from)?.type === a && findMod(p, c.to)?.type === b);
const port = (id: string, side: string, name: string) => `.port[data-mod="${id}"][data-side="${side}"][data-port="${name}"]`;
const place = (p: Project, type: string, dx: number, dy: number) => {
  const out = first(p, 'out')!;
  return addMod(p, type, out.x + dx, out.y + dy)!;
};

const STEPS: Step[] = [
  {
    title: '种下一个声音', text: '点一下模块库里的“振荡器”（手机上先点左下角“添加模块”）。它是最基本的声源，就像一根会响的弦。',
    done: (p) => !!first(p, 'osc'), targets: () => ['.palette [data-type="osc"]', '.palette-toggle'],
    help: (p) => place(p, 'osc', -320, -60).project,
  },
  {
    title: '接到主输出', text: '按住振荡器右边亮着的“声音”圆点，拖到主输出左边的圆点上再松手。接上就能听到长鸣。',
    done: (p) => linked(p, 'osc', 'out'),
    targets: (p) => (first(p, 'osc') ? [port(first(p, 'osc')!.id, 'out', 'out'), port(outId(p), 'in', 'in')] : []),
    help: (p) => connect(p, first(p, 'osc')!.id, 'out', outId(p), 'in').project,
  },
  {
    title: '让它自己演奏', text: '再从模块库点一个“概率音序器”，把它的“音符”圆点拖到振荡器的“音符”圆点。旋律就开始了。',
    done: (p) => linked(p, 'prob', 'osc'),
    targets: (p) => (first(p, 'prob') && first(p, 'osc') ? [port(first(p, 'prob')!.id, 'out', 'note'), port(first(p, 'osc')!.id, 'in', 'note')] : ['.palette [data-type="prob"]', '.palette-toggle']),
    help(p) {
      const seq = first(p, 'prob');
      const osc = first(p, 'osc')!;
      const added = seq ? { project: p, id: seq.id } : addMod(p, 'prob', osc.x - 460, osc.y)!;
      return connect(added.project, added.id, 'note', osc.id, 'note').project;
    },
  },
];

export class Tour {
  readonly el = h('aside', { class: 'tour', hidden: true, 'aria-live': 'polite' });
  private step = -1;

  constructor(private store: Store, private board: Board, private play: () => void, private openPresets: () => void, private onFinish: () => void, private replace: (p: Project) => void) {
    store.subscribe(() => this.check());
  }
  get active(): boolean {
    return this.step >= 0;
  }
  start(): void {
    this.replace({ ...emptyProject(), name: '我的第一座花园' });
    this.step = 0;
    this.show();
    this.board.fit();
  }
  stop(): void {
    this.step = -1;
    this.el.hidden = true;
    this.mark([]);
    this.onFinish();
  }
  private check(): void {
    if (this.step < 0 || this.step >= STEPS.length) return;
    const p = this.store.project;
    // 引导途中删掉前面的成果，就退回那一步
    const next = STEPS.findIndex((x) => !x.done(p));
    const now = next === -1 ? STEPS.length : next;
    if (now !== this.step) {
      if (now >= 2 && now > this.step) this.play();
      this.step = now;
      this.show();
    }
    this.mark(now < STEPS.length ? STEPS[now].targets(p) : []);
  }
  private mark(selectors: string[]): void {
    document.querySelectorAll('.hint').forEach((e) => e.classList.remove('hint'));
    for (const q of selectors) document.querySelector(q)?.classList.add('hint');
  }
  private show(): void {
    const btn = (text: string, fn: () => void, cls = '') => {
      const b = h('button', { type: 'button', class: cls }, text);
      b.addEventListener('click', fn);
      return b;
    };
    this.el.hidden = false;
    if (this.step >= STEPS.length) {
      this.el.replaceChildren(
        h('h2', {}, '你的花园开始唱歌了'),
        h('p', {}, '试着拖动音序器里的小柱子，或转一转顶上的“音阶”。在振荡器和主输出之间插一个“混响”，声音会飘得更远。'),
        h('div', { class: 'row' }, btn('继续自己玩', () => this.stop(), 'primary'), btn('看看现成的预设', () => { this.stop(); this.openPresets(); })));
      return;
    }
    const st = STEPS[this.step];
    this.el.replaceChildren(
      h('div', { class: 'tour-dots', 'aria-label': `第 ${this.step + 1} 步，共 ${STEPS.length} 步` }, ...STEPS.map((_, i) => h('i', { class: i < this.step ? 'done' : i === this.step ? 'now' : '' }))),
      h('h2', {}, st.title), h('p', {}, st.text),
      h('div', { class: 'row' }, btn('帮我做这一步', () => { this.store.edit(st.help(this.store.project)); this.board.fit(); }), btn('退出引导', () => this.stop(), 'plain')));
    this.mark(st.targets(this.store.project));
  }
}
