/** 应用外壳：顶栏、模块库、对话框、快捷键，把各部分接到一起。 */
import { Engine } from '../audio/engine';
import { renderProject } from '../audio/offline';
import { renderStems, stemsTooBig } from '../audio/stems';
import { exportMidi } from '../core/midi';
import { MODULES, moduleDef, mustDef } from '../core/modules';
import { fromUnit } from './knob';
import { silenceReason } from '../core/diagnose';
import { PRESETS } from '../core/presets';
import { arrangementBars, autoLayout, applyScene, clearScene, emptyProject, enterScene, findMod, LIMITS, modName, parseProject, SCENE_NAMES, sceneStart, serializeProject, setParam, setSceneBars, setSceneFade, type Project } from '../core/project';
import { soloView, splitStems } from '../core/stems';
import { PPQ } from '../core/clock';
import { growGarden } from '../core/grow';
import { randomSeedName } from '../core/rng';
import { degreeToMidi, getScale, NOTE_NAMES, quantize, SCALES } from '../core/theory';
import { encodeWav } from '../core/wav';
import { Board, CATEGORY_CLASS } from './board';
import { clamp, download, flower, h, icon, toast, type IconName } from './dom';
import { Garden } from './garden';
import { Scope } from './scope';
import { deleteSlot, deleteSnip, fromShareHash, keepReplaced, listReplaced, listSlots, listSnips, loadAuto, makeBackup, parseBackup, parseClip, readFlag, restoreBackup, saveAuto, saveSlot, saveSnip, toShareHash, writeFlag, type Slot } from './storage';
import { Store } from './store';
import { Tour } from './tour';

type Btn = HTMLButtonElement;
function button(label: string, fn: () => void, opts: { icon?: IconName; cls?: string; title?: string; hideLabel?: boolean } = {}): Btn {
  const b = h('button', { type: 'button', class: opts.cls, title: opts.title ?? (opts.hideLabel ? label : undefined), 'aria-label': opts.hideLabel ? label : undefined },
    opts.icon && icon(opts.icon), !opts.hideLabel && h('span', {}, label));
  b.addEventListener('click', fn);
  return b;
}
function dialog(title: string, ...body: (Node | string | false | null)[]): HTMLDialogElement {
  const d = h('dialog', { 'aria-label': title });
  const close = button('关闭', () => d.close(), { icon: 'close', hideLabel: true, cls: 'dialog-close' });
  d.append(h('div', { class: 'dialog-in' }, h('div', { class: 'dialog-head' }, h('h2', {}, title), close), ...body.filter((x) => x !== false && x !== null) as Node[]));
  d.addEventListener('click', (e) => e.target === d && d.close());
  d.addEventListener('close', () => {
    // 提示条可能暂住在对话框里，先请回页面
    const t = d.querySelector('.toast');
    if (t) document.body.append(t);
    d.remove();
  });
  document.body.append(d);
  d.showModal();
  return d;
}

/** 删除没有撤销，所以要点两下 */
function deleteButton(what: string, fn: () => void): Btn {
  const label = (sure: boolean) => {
    del.classList.toggle('sure', sure);
    del.replaceChildren(sure ? '确认删除' : icon('trash'));
    del.setAttribute('aria-label', `${sure ? '确认删除' : '删除'}${what}`);
    del.title = '';
  };
  const del = button(`删除${what}`, () => {
    if (del.classList.contains('sure')) return fn();
    label(true);
    setTimeout(() => label(false), 3000);
  }, { icon: 'trash', hideLabel: true });
  return del;
}

export async function startApp(root: HTMLElement): Promise<void> {
  /** 取走网址里的分享内容；没有或已损坏则返回 null */
  const takeShared = async (): Promise<Project | null> => {
    if (!location.hash.startsWith('#g=')) return null;
    const p = await fromShareHash(location.hash).catch(() => null);
    if (!p) setTimeout(() => toast('分享链接已损坏，没能打开'), 300);
    history.replaceState(null, '', location.pathname + location.search);
    return p;
  };
  const shared = await takeShared();
  const saved = loadAuto();
  const store = new Store(saved ?? shared ?? PRESETS[0].make());
  const engine = new Engine(store.project);

  // ── 播放 ──
  const play = (bar?: number) => (bar === undefined ? engine.start() : engine.seek(bar)).catch((e) => {
    console.error(e);
    toast('浏览器没能启动声音，请再点一次播放');
  });
  const toggle = () => {
    if (engine.playing) return engine.stop();
    const why = engine.muted ? '现在是静音，按 M 恢复声音' : silenceReason(store.project);
    if (why) toast(why);
    void play();
  };
  const toggleRecord = async () => {
    if (engine.isRecording) return engine.finishRecording();
    try {
      if (await engine.record()) toast('正在录音，尽管转旋钮、换场景。再点一次结束');
      else toast('这个浏览器不支持录音，可以用“工程”里的导出 WAV');
    } catch (e) {
      console.error(e);
      toast('没能开始录音，请再试一次');
    }
  };
  engine.onRecorded = (wav, seconds, full) => {
    download(`${store.project.name} 现场.wav`, wav, 'audio/wav');
    toast(`${full ? '录满 10 分钟，已自动保存' : '录音已保存'}（${formatTime(seconds)}）`);
  };
  /** 按下一个音，返回松手函数。第一次弹要等声音启动，其间松了手也算数 */
  const pressKey = (modId: string, midi: number, vel: number): (() => void) => {
    let up = false;
    let lift: (() => void) | null = null;
    const strike = () => {
      const m = findMod(store.project, modId);
      if (!m) return;
      lift = engine.pressKey(modId, midi, vel, m.params.gate as number);
      if (up) lift();
    };
    if (engine.playing) strike();
    else void play().then(strike);
    return () => {
      up = true;
      lift?.();
    };
  };
  const pressDegree = (id: string, deg: number) => {
    const p = store.project;
    return pressKey(id, degreeToMidi(deg, p.root, getScale(p.scale), findMod(p, id)!.params.oct as number), 0.85);
  };
  /** 电脑键盘和 MIDI 键盘上正按着的键 */
  const down = new Map<string, (() => void)[]>();
  const liftKey = (key: string) => {
    down.get(key)?.forEach((lift) => lift());
    down.delete(key);
  };
  const holdKey = (key: string, lifts: (() => void)[]) => {
    liftKey(key);
    down.set(key, lifts);
  };
  const isMidi = (key: string) => key.startsWith('midi');
  const liftWhere = (match: (key: string) => boolean) => [...down.keys()].filter(match).forEach(liftKey);
  /** 电脑键盘弹奏；画布上没有“键盘输入”时返回 false */
  const typeKey = (key: string): boolean => {
    const deg = key.length === 1 ? 'asdfghjkl'.indexOf(key) : -1;
    const keys = store.project.mods.filter((m) => m.type === 'keys');
    if (deg < 0 || !keys.length) return false;
    holdKey(key, keys.map((m) => pressDegree(m.id, deg)));
    return true;
  };

  // ── 独听 ──
  let solo: string[] = [];
  const setSolo = (ids: string[]) => {
    if (ids.length && !soloView(store.project, ids)) return toast('它的声音还没有接到主输出，没有可独听的');
    solo = ids;
    engine.setSolo(ids);
    syncSolo();
  };
  const toggleSolo = () => {
    const ids = board.selection.filter((id) => findMod(store.project, id)?.type !== 'out');
    if (solo.length && (!ids.length || ids.join() === solo.join())) return setSolo([]);
    if (!ids.length) return toast('先点选一个模块，再按“独听”');
    setSolo(ids);
  };
  const syncSolo = () => {
    const names = solo.flatMap((id) => findMod(store.project, id) ?? []).map(modName);
    soloChip.hidden = !names.length;
    soloChip.querySelector('span')!.textContent = `正在独听：${names.slice(0, 2).join('、')}${names.length > 2 ? ` 等 ${names.length} 个` : ''}`;
    soloBtn.setAttribute('aria-pressed', String(!!solo.length && board.selection.join() === solo.join()));
  };

  // ── MIDI ──
  const ccMap: Record<string, string> = {};
  try {
    Object.assign(ccMap, JSON.parse(readFlag('cc') ?? '{}'));
  } catch {
    // 绑定记录坏了就重新绑，不该拦住整个应用
  }
  let learning: string | null = null;
  let ccTimer: ReturnType<typeof setTimeout> | undefined;
  /** 解除某个旋钮的绑定，返回原先是否绑着 */
  const unbind = (target: string) => {
    const old = Object.keys(ccMap).filter((cc) => ccMap[cc] === target);
    for (const cc of old) delete ccMap[cc];
    writeFlag('cc', JSON.stringify(ccMap));
    return old.length > 0;
  };
  let midiReady = false;
  /** 延音踏板踩着时，松开的键先记在这里，抬脚再收 */
  let pedal = false;
  const pedalled = new Set<string>();
  const liftPedal = () => {
    pedal = false;
    pedalled.forEach(liftKey);
    pedalled.clear();
  };
  const onMidi = (e: MIDIMessageEvent) => {
    if (!e.data) return;
    const [status, a, b] = e.data;
    const kind = status >> 4;
    if (kind === 9 && b > 0) {
      const p = store.project;
      const keys = p.mods.filter((m) => m.type === 'keys');
      if (!keys.length) toast('收到 MIDI 音符了。加一个“键盘输入”模块就能弹');
      pedalled.delete(`midi${a}`);
      holdKey(`midi${a}`, keys.map((m) => pressKey(m.id, quantize(a + 12 * (m.params.oct as number), p.root, getScale(p.scale)), b / 127)));
    } else if (kind === 8 || kind === 9) {
      if (pedal && down.has(`midi${a}`)) pedalled.add(`midi${a}`);
      else liftKey(`midi${a}`);
    } else if (kind === 11) {
      // 64 是延音踏板；120、123 是键盘发来的“全部收声”。已被绑到旋钮上的除外
      if (!learning && !ccMap[a]) {
        if (a === 64) return b >= 64 ? void (pedal = true) : liftPedal();
        if (a === 120 || a === 123) {
          liftPedal();
          return liftWhere(isMidi);
        }
      }
      if (learning) {
        // 一个旋钮只听一个控制器，改绑时放开旧的
        unbind(learning);
        ccMap[a] = learning;
        learning = null;
        writeFlag('cc', JSON.stringify(ccMap));
        toast(`已绑定到 MIDI 旋钮 CC ${a}`);
      }
      const [id, key] = String(ccMap[a] ?? '').split('.');
      const m = findMod(store.project, id);
      const d = m && moduleDef(m.type)!.params.find((x) => x.id === key);
      if (d?.kind !== 'knob') return;
      store.edit(setParam(store.project, id, key, fromUnit(d, b / 127)), `cc${a}`);
      // 控制器没有“松手”信号，停一会儿就算一次拧完，下次另记一步撤销
      clearTimeout(ccTimer);
      ccTimer = setTimeout(() => store.seal(), 600);
    }
  };
  const connectMidi = async (): Promise<boolean> => {
    if (midiReady) {
      toast('MIDI 已经连接');
      return true;
    }
    if (!navigator.requestMIDIAccess) {
      toast('这个浏览器不支持 Web MIDI，请换用 Chrome 或 Edge');
      return false;
    }
    try {
      const access = await navigator.requestMIDIAccess();
      const bind = () => access.inputs.forEach((i) => (i.onmidimessage = onMidi));
      bind();
      access.onstatechange = (e) => {
        bind();
        // 弹到一半拔掉键盘，就再也收不到松手了
        if (e?.port?.state !== 'disconnected') return;
        liftPedal();
        liftWhere(isMidi);
      };
      midiReady = true;
      toast(access.inputs.size ? `已连接 ${access.inputs.size} 个 MIDI 设备` : 'MIDI 已开启，插上键盘即可使用');
      return true;
    } catch {
      toast('没有获得 MIDI 权限');
      return false;
    }
  };

  const scope = new Scope(engine);
  const board = new Board(store, engine, {
    pressKey: pressDegree,
    connectMidi: () => void connectMidi(),
    async learn(id, param, name) {
      if (!(await connectMidi())) return;
      learning = `${id}.${param}`;
      toast(`转动 MIDI 控制器上的旋钮，绑定到“${name}”。Esc 取消，Delete 解除已有绑定`);
    },
    selection(ids) {
      const m = ids.length === 1 ? findMod(store.project, ids[0]) : undefined;
      const sound = m && m.type !== 'out' && mustDef(m.type).category !== '音序';
      engine.monitor(sound ? m.id : null);
      scope.setSource(sound ? modName(m) : '主输出');
      selBar.hidden = !ids.length;
      freezeBtn.hidden = !board.freezable;
      syncSolo();
    },
  });
  const garden = new Garden(engine, store);

  // ── 顶栏第一行 ──
  const playBtn = button('播放', toggle, { cls: 'primary play', title: '播放或停止（空格）' });
  const muteBtn = button('静音', () => engine.setMuted(!engine.muted), { cls: 'mute', title: '一键静音（M）' });
  const recBtn = button('录音', () => void toggleRecord(), { cls: 'rec', title: '录下现场演奏，存成 WAV（R）' });
  const recText = h('span', {}, '录音');
  recBtn.replaceChildren(h('i', { class: 'rec-dot' }), recText);
  const place = button('1.1', () => {
    const input = h('input', { type: 'number', class: 'place-input', min: 1, max: MAX_BAR, value: Math.floor(engine.position / PPQ / 4) + 1, 'aria-label': '跳到第几小节' });
    let done = false;
    const close = (go: boolean) => {
      if (done) return;
      done = true;
      const bar = Math.round(Number(input.value));
      input.replaceWith(place);
      if (go && bar >= 1) void play(Math.min(MAX_BAR, bar) - 1);
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') close(true);
      if (e.key === 'Escape') close(false);
    });
    input.addEventListener('blur', () => close(false));
    place.replaceWith(input);
    input.select();
  }, { cls: 'place', title: '小节 . 拍。点一下，输入小节号再按回车，就从那里开始播放' });
  const travel = (move: () => boolean) => {
    const { scene } = store.project;
    if (move()) return board.fit();
    // 旧版本记着当时所在的场景；轮换途中撤销，不该把声音也拽回那个场景
    const p = store.project;
    if (engine.playing && p.arrange && scene !== null && scene !== p.scene && p.scenes[scene]) store.amend(applyScene(p, scene));
  };
  const undo = () => travel(() => store.undo());
  const redo = () => travel(() => store.redo());
  const undoBtn = button('撤销', undo, { icon: 'undo', hideLabel: true, title: '撤销（Ctrl+Z）' });
  const redoBtn = button('重做', redo, { icon: 'redo', hideLabel: true, title: '重做（Ctrl+Shift+Z）' });
  const nameInput = h('input', { class: 'project-name', maxlength: 60, 'aria-label': '工程名', spellcheck: 'false' });
  nameInput.addEventListener('change', () => store.edit({ ...store.project, name: nameInput.value.trim() || '未命名花园' }));
  const top = h('header', { class: 'top' },
    h('div', { class: 'brand' }, flower(5, 'c-audio'), h('h1', {}, '声纹花园')),
    playBtn, muteBtn, recBtn, place, nameInput,
    h('div', { class: 'group' }, undoBtn, redoBtn, button('整理', () => { store.edit(autoLayout(store.project, board.aspect)); board.fit(); }, { icon: 'tidy', title: '按信号流向自动排好模块' })),
    h('div', { class: 'spacer' }),
    button('预设', () => openPresets()), button('工程', () => openFiles()), button('全屏花园', () => { garden.show(); if (!engine.playing) void play(); }), button('帮助', () => openHelp()));

  // ── 顶栏第二行：全局规则 ──
  const field = (name: string, ...els: Node[]) => h('label', { class: 'rule' }, h('span', {}, name), ...els);
  const bpm = h('input', { type: 'number', min: LIMITS.bpm[0], max: LIMITS.bpm[1], step: 1, 'aria-label': '每分钟拍数' });
  bpm.addEventListener('change', () => {
    const v = parseFloat(bpm.value);
    if (Number.isFinite(v)) store.edit({ ...store.project, bpm: clamp(v, LIMITS.bpm[0], LIMITS.bpm[1]) });
    bpm.value = String(store.project.bpm);
  });
  const bpmSlide = h('input', { type: 'range', min: 40, max: 180, 'aria-label': '速度滑杆' });
  bpmSlide.addEventListener('input', () => store.edit({ ...store.project, bpm: Number(bpmSlide.value) }, 'bpm'));
  const swing = h('input', { type: 'range', min: 0, max: 60, 'aria-label': '摇摆' });
  swing.addEventListener('input', () => store.edit({ ...store.project, swing: Number(swing.value) / 100 }, 'swing'));
  for (const el of [bpmSlide, swing]) el.addEventListener('change', () => store.seal());
  const rootSel = h('select', {}, ...NOTE_NAMES.map((n, i) => h('option', { value: i }, n)));
  rootSel.addEventListener('change', () => store.edit({ ...store.project, root: Number(rootSel.value) }));
  const groups = [...new Set(SCALES.map((x) => x.group))];
  const scaleSel = h('select', {}, ...groups.map((g) => h('optgroup', { label: g }, ...SCALES.filter((x) => x.group === g).map((x) => h('option', { value: x.id }, x.name)))));
  scaleSel.addEventListener('change', () => store.edit({ ...store.project, scale: scaleSel.value }));
  const seed = h('input', { class: 'seed', maxlength: 40, spellcheck: 'false', title: '同一颗种子永远长出同一首曲子' });
  const plant = (name: string) => {
    if (name && name !== store.project.seed) store.load({ ...store.project, seed: name });
    seed.value = store.project.seed;
  };
  seed.addEventListener('change', () => plant(seed.value.trim()));
  const sceneBtns = SCENE_NAMES.map((n, i) => {
    const b = button(n, () => {
      if (store.project.scene === i) return openScene(i);
      const empty = !store.project.scenes[i];
      store.edit(enterScene(store.project, i));
      if (empty) toast(`场景 ${n} 从当前声音复制而来，接下来的改动只影响它`);
      // 轮换时光换旋钮，到下个小节就会被拽回去；所以连播放位置一起跳到那个场景
      if (engine.playing && store.project.arrange) void play(sceneStart(store.project, i));
    }, { cls: 'scene' });
    return b;
  });
  const arrange = button('轮换', () => {
    if (!store.project.arrange && store.project.scenes.filter(Boolean).length < 2) return toast('先点亮至少两个场景，才能轮换');
    store.edit({ ...store.project, arrange: !store.project.arrange });
  }, { icon: 'loop', title: '按各场景的小节数自动轮换，让曲子有起承转合' });
  const rules = h('div', { class: 'rules' },
    field('速度', bpm, bpmSlide), field('摇摆', swing), field('主音', rootSel), field('音阶', scaleSel),
    h('div', { class: 'rule' }, h('label', { class: 'rule' }, h('span', {}, '种子'), seed), button('换一颗种子', () => plant(randomSeedName()), { icon: 'dice', hideLabel: true })),
    h('div', { class: 'rule scenes' }, h('span', {}, '场景'), ...sceneBtns, arrange));

  // 回车确认后交还焦点，空格等快捷键立刻可用
  for (const el of [nameInput, bpm, seed]) el.addEventListener('keydown', (e) => e.key === 'Enter' && !e.isComposing && el.blur());

  // ── 模块库 ──
  const palette = h('nav', { class: 'palette', 'aria-label': '模块库' });
  for (const cat of ['声源', '音序', '调制', '处理'] as const) {
    palette.append(h('h2', {}, cat));
    const box = h('div', { class: 'palette-group' });
    for (const d of MODULES.filter((m) => m.category === cat)) {
      const b = h('button', { type: 'button', class: CATEGORY_CLASS[cat], 'data-type': d.type, title: d.hint }, flower(d.petals, ''), h('span', {}, d.name));
      let dragged = false;
      b.addEventListener('pointerdown', (e) => {
        dragged = false;
        if (e.pointerType === 'touch' || e.button !== 0) return;
        let ghost: HTMLElement | null = null;
        const move = (ev: PointerEvent) => {
          if (!ghost && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 7) return;
          if (!ghost) {
            dragged = true;
            document.body.append((ghost = h('div', { class: `ghost ${CATEGORY_CLASS[cat]}` }, flower(d.petals, ''), d.name)));
          }
          ghost.style.transform = `translate(${ev.clientX - 40}px,${ev.clientY - 16}px)`;
        };
        const up = (ev: PointerEvent) => {
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
          window.removeEventListener('pointercancel', up);
          ghost?.remove();
          if (ghost && ev.type === 'pointerup' && document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.board')) board.add(d.type, { x: ev.clientX, y: ev.clientY });
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', up);
      });
      b.addEventListener('click', () => {
        if (!dragged) board.add(d.type);
        dragged = false;
        root.classList.remove('palette-open');
      });
      box.append(b);
    }
    palette.append(box);
  }
  const snipBox = h('div', { class: 'palette-group' });
  const snipHead = h('h2', {}, '我的模块组');
  palette.prepend(snipHead, snipBox);
  const refreshSnips = () => {
    const list = listSnips();
    snipHead.hidden = snipBox.hidden = !list.length;
    snipBox.replaceChildren(...list.map((x) => {
      const b = button(x.name, () => {
        root.classList.remove('palette-open');
        try {
          if (board.plant(parseClip(x.project))) return;
        } catch {
          // 与空的模块组一样提示
        }
        toast('这个模块组已损坏');
      }, { icon: 'leaf', title: `种下“${x.name}”` });
      return h('div', { class: 'snip' }, b, deleteButton(`模块组 ${x.name}`, () => { deleteSnip(x.name); refreshSnips(); }));
    }));
  };
  refreshSnips();
  const openSnip = () => {
    const clip = board.copyClip();
    if (!clip.mods.length) return toast('主输出不能存进模块组，再选几个别的模块');
    const name = h('input', { maxlength: 16, 'aria-label': '模块组名字', value: modName(clip.mods[0]) + (clip.mods.length > 1 ? '组' : '') });
    const save = () => {
      const n = name.value.trim();
      if (!n) return name.focus();
      const over = listSnips().some((x) => x.name === n);
      if (!saveSnip(n, clip)) return toast('保存失败：浏览器存储不可用或已满');
      refreshSnips();
      d.close();
      toast(`${over ? '已覆盖' : '已存下'}“${n}”，在模块库最上面`);
    };
    name.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing) return;
      // 对话框一关，焦点就回到打开它的按钮；不拦下的话，同一次回车会再按它一下
      e.preventDefault();
      save();
    });
    const d = dialog('存为模块组',
      h('p', {}, `把选中的 ${clip.mods.length} 个模块连同旋钮位置和彼此间的连线存下来，以后在任何工程里点一下就能再种一组。同名会覆盖。`),
      h('div', { class: 'row' }, name, button('存下', save, { cls: 'primary' })));
    name.select();
  };
  const paletteToggle = button('添加模块', () => root.classList.toggle('palette-open'), { icon: 'plus', cls: 'palette-toggle' });

  board.el.addEventListener('pointerdown', (e) => {
    if (!(e.target as Element).closest('.palette-toggle')) root.classList.remove('palette-open');
  }, true);

  const soloBtn = button('独听', toggleSolo, { icon: 'ear', title: '只听与所选模块有关的声音，再点一次恢复（S）' });
  const freezeBtn = button('定格旋律', () => board.freeze(), { icon: 'freeze', title: '把它刚才响过的 16 步变成一块可以逐格修改的画布旋律' });
  const soloChip = button('正在独听', () => setSolo([]), { icon: 'ear', cls: 'solo-chip', title: '点一下恢复全部声音（S）' });
  soloChip.append(icon('close'));
  soloChip.hidden = true;
  const selBar = h('div', { class: 'sel-bar', hidden: true },
    soloBtn, freezeBtn, button('复制', () => board.duplicateSelection(), { icon: 'copy', title: '复制所选（Ctrl+D）' }), button('存为模块组', openSnip, { icon: 'leaf', title: '存进模块库，以后在任何工程里都能再种一组' }), button('删除', () => board.deleteSelection(), { icon: 'trash', title: '删除所选（Delete）' }));
  const zoom = h('div', { class: 'zoom' },
    button('放大', () => board.zoomAt(1.25), { icon: 'plus', hideLabel: true }), button('缩小', () => board.zoomAt(0.8), { icon: 'minus', hideLabel: true }), button('看全景（F）', () => board.fit(), { icon: 'fit', hideLabel: true }));

  const tour = new Tour(store, board, () => void play(), () => openPresets(), () => writeFlag('visited', '1'), (p) => replace(p));
  board.el.append(soloChip, selBar, zoom, tour.el, paletteToggle);
  root.append(top, rules, h('div', { class: 'stage' }, palette, board.el), scope.el, garden.el);

  // ── 界面同步 ──
  const syncTop = () => {
    playBtn.replaceChildren(icon(engine.playing ? 'stop' : 'play'), h('span', {}, engine.playing ? '停止' : '播放'));
    muteBtn.replaceChildren(icon(engine.muted ? 'mute' : 'sound'), h('span', {}, engine.muted ? '已静音' : '静音'));
    muteBtn.setAttribute('aria-pressed', String(engine.muted));
    recBtn.setAttribute('aria-pressed', String(engine.isRecording));
    if (!engine.isRecording) recText.textContent = '录音';
  };
  engine.onState = () => {
    syncTop();
    if (!engine.playing) board.resetPlayheads();
  };
  const syncProject = (p: Project) => {
    const put = (el: HTMLInputElement | HTMLSelectElement, v: string | number) => {
      // 正在打字的输入框不去动它：场景自动轮换时也会走到这里
      const typing = el === document.activeElement && (el === nameInput || el === seed || el === bpm);
      if (el.value !== String(v) && !typing) el.value = String(v);
    };
    put(bpm, Number(p.bpm.toFixed(1)));
    put(bpmSlide, Math.round(p.bpm));
    put(swing, Math.round(p.swing * 100));
    put(rootSel, p.root);
    put(scaleSel, p.scale);
    put(seed, p.seed);
    put(nameInput, p.name);
    undoBtn.disabled = !store.canUndo;
    redoBtn.disabled = !store.canRedo;
    // 平时只露四个，用到后面的再逐个长出来
    const shown = Math.max(4, p.scenes.findLastIndex(Boolean) + 2);
    sceneBtns.forEach((b, i) => {
      const sc = p.scenes[i];
      b.hidden = i >= shown;
      b.classList.toggle('filled', !!sc);
      b.setAttribute('aria-pressed', String(p.scene === i));
      b.title = !sc ? `点亮场景 ${SCENE_NAMES[i]}` : p.scene === i ? `正在编辑场景 ${SCENE_NAMES[i]}（${sc.bars} 小节），再点一次可设置` : `切换到场景 ${SCENE_NAMES[i]}`;
    });
    arrange.setAttribute('aria-pressed', String(p.arrange));
  };
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let warned = false;
  /** 当前作品有没有改过；没改过的预设被换掉不必备份 */
  let dirty = !!saved && readFlag('dirty') !== '0';
  const replace = (p: Project) => {
    if (dirty && store.project.mods.length > 1) keepReplaced(store.project);
    store.load(p);
    dirty = false;
  };
  const flush = () => {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    writeFlag('dirty', dirty ? '1' : '0');
    if (!saveAuto(store.project) && !warned) {
      warned = true;
      toast('浏览器不允许保存，关闭前请导出工程文件');
    }
  };
  const saveSoon = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, 500);
  };
  store.subscribe((p, why) => {
    if (why !== 'scene') dirty = true;
    // 独听的模块没了、断了线，或换了工程，就恢复全部声音
    if (solo.length) {
      const still = why === 'load' ? [] : solo.filter((id) => findMod(p, id));
      const next = still.length && soloView(p, still) ? still : [];
      if (next.length < solo.length) engine.setSolo((solo = next));
    }
    if (solo.length || !soloChip.hidden) syncSolo();
    if (why === 'load') {
      board.resetPlayheads();
      void engine.load(p);
    } else engine.update(p);
    syncProject(p);
    saveSoon();
  });
  window.addEventListener('pagehide', () => saveTimer && flush());

  // ── 对话框 ──
  const openWith = (p: Project) => {
    if (tour.active) tour.stop();
    replace(p);
    board.fit();
    void play();
  };
  /** 打开工程文件，或恢复备份。返回是否换上了新工程。 */
  const openFile = async (f: File): Promise<boolean> => {
    try {
      const raw: unknown = JSON.parse(await f.text());
      const backup = parseBackup(raw);
      if (!backup) {
        openWith(parseProject(raw));
        return true;
      }
      const n = restoreBackup(backup);
      refreshSnips();
      if (!n) toast('恢复失败：浏览器存储不可用或已满');
      else toast(n.slots + n.snips ? `已恢复 ${n.slots} 份存档、${n.snips} 个模块组` : '备份里的内容这里都已经有了');
    } catch (e) {
      toast(e instanceof SyntaxError ? '文件内容不是有效的 JSON' : (e as Error).message);
    }
    return false;
  };
  function openPresets(): void {
    const grow = h('button', { type: 'button', class: 'preset wild' }, icon('dice'), h('b', {}, '随机长一座'), h('span', {}, '撒一把没人见过的种子，每次都是全新的花园'));
    grow.addEventListener('click', () => { d.close(); writeFlag('visited', '1'); openWith(autoLayout(growGarden(randomSeedName()), board.aspect)); });
    const d = dialog('选一座花园', h('div', { class: 'presets' }, ...PRESETS.map((x, i) => {
      const b = h('button', { type: 'button', class: `preset p${i % 4}` }, flower(4 + (i % 6), ''), h('b', {}, x.title), h('span', {}, x.desc));
      b.addEventListener('click', () => { d.close(); writeFlag('visited', '1'); openWith(autoLayout(x.make(), board.aspect)); });
      return b;
    }), grow), h('p', { class: 'note' }, '选好就会开始播放。当前的作品可以用撤销找回，改过的还会留在“工程 → 最近换下的作品”。'));
  }
  function openScene(i: number): void {
    const sc = store.project.scenes[i];
    if (!sc) return;
    const bars = h('input', { type: 'number', min: 1, max: 64, value: sc.bars });
    bars.addEventListener('change', () => store.edit(setSceneBars(store.project, i, clamp(Math.round(Number(bars.value)) || 8, 1, 64))));
    const fade = h('select', {}, ...[...new Set([0, 1, 2, 4, 8, 16, sc.fade ?? 0])].sort((a, b) => a - b).map((n) => h('option', { value: n, selected: n === (sc.fade ?? 0) }, n ? `${n} 小节` : '立刻切换')));
    fade.addEventListener('change', () => store.edit(setSceneFade(store.project, i, Number(fade.value))));
    const listen = button('从这个场景开始听', () => { d.close(); void play(sceneStart(store.project, i)); }, { icon: 'play' });
    listen.hidden = !store.project.arrange;
    const d = dialog(`场景 ${SCENE_NAMES[i]}`,
      h('p', {}, '场景记住所有旋钮的位置，连线则由全部场景共用。开启“轮换”后，会按下面的长度依次播放。'),
      h('label', { class: 'field inline' }, h('span', {}, '持续小节数'), bars),
      h('label', { class: 'field inline' }, h('span', {}, '从上一个场景渐变过来'), fade),
      h('p', { class: 'note' }, '渐变只在“轮换”时发生：音量、滤波、概率这类旋钮会慢慢滑过去；步数、八度和下拉选项在小节开头直接换。'),
      h('div', { class: 'row' }, button('完成', () => d.close(), { cls: 'primary' }), listen, button('清空这个场景', () => { store.edit(clearScene(store.project, i)); d.close(); })));
  }
  function openFiles(): void {
    const list = h('ul', { class: 'slots' });
    const old = h('details', { class: 'replaced' });
    const row = (x: Slot, ...more: Node[]) => h('li', {},
      h('span', {}, h('b', {}, x.name), h('small', {}, new Date(x.savedAt).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }))),
      button('打开', () => { try { openWith(parseProject(x.project)); d.close(); } catch { toast('这份存档已损坏'); } }), ...more);
    const refresh = () => {
      const slots = listSlots();
      const gone = listReplaced();
      old.hidden = !gone.length;
      old.replaceChildren(h('summary', {}, `最近换下的作品（${gone.length}）`), h('ul', { class: 'slots' }, ...gone.map((x) => row(x))));
      list.replaceChildren(...(slots.length ? slots.map((x) => {
        return row(x, deleteButton(`存档 ${x.name}`, () => { deleteSlot(x.name); refresh(); }));
      }) : [h('li', { class: 'empty' }, '还没有存档。平时的改动会自动保存，这里用来留住不同的版本。')]));
      syncSave();
    };
    const name = h('input', { value: store.project.name, maxlength: 60, 'aria-label': '存档名' });
    const saveBtn = button('保存', () => {
      const n = name.value.trim() || '未命名花园';
      const over = listSlots().some((x) => x.name === n);
      if (n !== store.project.name) store.edit({ ...store.project, name: n });
      if (saveSlot(store.project)) {
        // 存过档的作品不必再占用“最近换下的作品”那几个位置
        dirty = false;
        saveSoon();
        toast(`${over ? '已覆盖' : '已保存'}“${n}”`);
      } else toast('保存失败：浏览器存储不可用或已满');
      refresh();
    }, { cls: 'primary' });
    // 同名会盖掉旧存档，按钮上先说清楚
    const syncSave = () => { saveBtn.textContent = listSlots().some((x) => x.name === (name.value.trim() || '未命名花园')) ? '覆盖同名存档' : '保存'; };
    name.addEventListener('input', syncSave);
    const file = h('input', { type: 'file', accept: '.json,application/json', hidden: true });
    file.addEventListener('change', async () => {
      const f = file.files?.[0];
      file.value = '';
      if (!f) return;
      if (await openFile(f)) d.close();
      else refresh();
    });
    const total = arrangementBars(store.project);
    const bars = h('select', { 'aria-label': '导出长度' }, ...[...(total ? [total] : []), ...[8, 16, 32, 64].filter((n) => n !== total)].map((n, i) => h('option', { value: n, selected: total ? i === 0 : n === 16 }, `${total && i === 0 ? '完整一轮 · ' : ''}${n} 小节（${formatTime((n * 240) / store.project.bpm)}）`)));
    const progress = h('progress', { max: 1, value: 0, hidden: true });
    const wav = button('导出 WAV', async () => {
      wav.disabled = stems.disabled = true;
      progress.hidden = false;
      const p = store.project;
      try {
        const buf = await renderProject(p, Number(bars.value), 4, (k) => (progress.value = k));
        download(`${p.name}.wav`, encodeWav([buf.getChannelData(0), buf.getChannelData(1)], buf.sampleRate), 'audio/wav');
        toast('WAV 已导出');
      } catch (e) {
        console.error(e);
        toast('渲染失败，可以试试更短的长度');
      } finally {
        wav.disabled = stems.disabled = false;
        progress.hidden = true;
      }
    }, { cls: 'primary' });
    let stopStems: (() => void) | null = null;
    const stems = button('分轨导出', async () => {
      if (stopStems) return stopStems();
      const p = store.project;
      const n = Number(bars.value);
      if (!splitStems(p).length) return toast('还没有声源接到主输出，没有可分的轨');
      if (stemsTooBig(p, n)) return toast('分轨太大了，浏览器装不下，请选短一些的长度');
      let off = false;
      stopStems = () => { off = true; stems.disabled = true; stems.textContent = '正在取消'; };
      wav.disabled = true;
      progress.value = 0;
      progress.hidden = false;
      stems.textContent = '取消分轨';
      try {
        const r = await renderStems(p, n, (k) => (progress.value = k), () => off);
        if (!r) toast('已取消分轨导出');
        else if (!r.count) toast('这段时间里没有声音，没有导出');
        else {
          download(`${p.name} 分轨.zip`, r.zip, 'application/zip');
          toast(`已导出 ${r.count} 条分轨${r.silent ? `，另有 ${r.silent} 条全程无声已略去` : ''}`);
        }
      } catch (e) {
        console.error(e);
        toast('渲染失败，可以试试更短的长度');
      } finally {
        stopStems = null;
        wav.disabled = stems.disabled = false;
        stems.textContent = '分轨导出';
        progress.hidden = true;
      }
    }, { title: '每个声源一条 WAV，打包成 zip，拿到编曲软件里分别混音' });
    const link = h('input', { readonly: true, hidden: true, 'aria-label': '分享链接' });
    const share = async () => {
      if (typeof CompressionStream === 'undefined') return toast('浏览器版本较旧，请改用导出工程文件');
      const url = location.href.split('#')[0] + (await toShareHash(store.project));
      link.hidden = false;
      link.value = url;
      link.select();
      const ok = await navigator.clipboard?.writeText(url).then(() => true, () => false);
      toast(ok ? '链接已复制，整座花园都在里面' : '请手动复制下面的链接');
    };
    const d = dialog('工程',
      h('section', {}, h('h3', {}, '存档'), h('div', { class: 'row' }, name, saveBtn, button('新建空白', () => { if (tour.active) tour.stop(); replace(emptyProject()); board.fit(); d.close(); })), list, old),
      h('section', {}, h('h3', {}, '导出声音'), h('div', { class: 'row' }, bars, wav, stems, button('导出 MIDI', () => {
        download(`${store.project.name}.mid`, exportMidi(store.project, Number(bars.value)) as Uint8Array<ArrayBuffer>, 'audio/midi');
        toast('MIDI 已导出，可拖进任何编曲软件');
      })), progress, h('p', { class: 'note' }, '导出从第一拍开始，和按下播放听到的相同。分轨让每个声源各成一条 WAV，带着自己的效果，不过总限幅器。')),
      h('section', {}, h('h3', {}, '工程文件与分享'), h('div', { class: 'row' },
        button('导出工程', () => download(`${store.project.name}.json`, serializeProject(store.project), 'application/json')), button('导入工程', () => file.click()), button('复制分享链接', () => void share())), link, file,
        h('div', { class: 'row backup' }, button('备份全部存档', () => {
          if (!listSlots().length && !listSnips().length) return toast('还没有存档或模块组可以备份');
          download(`声纹花园备份 ${new Date().toLocaleDateString('sv')}.json`, makeBackup(), 'application/json');
        })), h('p', { class: 'note' }, '存档只在这个浏览器里，清理浏览数据会丢失。备份装着全部存档和模块组，用“导入工程”就能恢复，不会覆盖已有的。')));
    refresh();
  }
  function openHelp(): void {
    const keys: [string, string][] = [['空格', '播放或停止'], ['M', '静音'], ['R', '开始或结束录音'], ['F', '看全景'], ['S', '独听所选模块，再按恢复'], ['方向键', '挪动所选模块，按住 Shift 走大步'], ['Ctrl+Z / Ctrl+Shift+Z', '撤销 / 重做'], ['Ctrl+S', '打开“工程”：存档、导出、分享'], ['Ctrl+D', '就地复制所选模块'], ['Ctrl+C / Ctrl+V', '复制、粘贴模块，可跨标签页'], ['Ctrl+A', '全选'], ['Delete', '删除所选模块或连线'], ['Shift+拖动空白', '框选'], ['双击空白', '在此处添加模块'], ['双击模块标题', '给模块改名'], ['A–L', '弹奏“键盘输入”模块，按住延音，MIDI 踏板也认（此时 F、S 用来弹奏）'], ['Esc', '取消接线或选择'], ['点小节号', '跳到任意小节播放']];
    const d = dialog('怎么玩',
      h('div', { class: 'legend' },
        h('p', {}, h('i', { class: 'dot sig-note' }), h('b', {}, '音符线'), '告诉别人“现在唱哪个音”，从音序器出发。'),
        h('p', {}, h('i', { class: 'dot sig-audio' }), h('b', {}, '声音线'), '真正听得见的声音，最终要流到主输出。'),
        h('p', {}, h('i', { class: 'dot sig-cv' }), h('b', {}, '控制线'), '看不见的手，替你转动别的模块的旋钮。')),
      h('p', {}, '从圆点拖到圆点就能接线；线头丢在空地上，可以直接种下新模块。从已接好的输入口往外拖，会把线拔出来。把鼠标移到线上（触屏点一下），点叉可以剪断，点加号可以在中间插进一个效果。'),
      h('p', {}, '旋钮上下拖动，双击复位，点数值可以直接输入，右键可绑定 MIDI 旋钮。'),
      h('p', {}, '听到喜欢的一段，点选那个音序器，再点“定格旋律”：刚才的 16 步会变成一块可以逐格修改的画布，一直循环。自己弹的也行。'),
      h('div', { class: 'row' }, button('重新走一遍三步引导', () => { d.close(); tour.start(); }, { cls: 'primary' })),
      h('h3', {}, '快捷键'), h('dl', { class: 'keys' }, ...keys.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
      h('h3', {}, '模块图鉴'), h('div', { class: 'guide' }, ...MODULES.map((m) => h('p', { class: CATEGORY_CLASS[m.category] }, flower(m.petals, ''), h('span', {}, h('b', {}, m.name), m.hint)))));
  }
  function openWelcome(): void {
    const d = dialog('欢迎来到声纹花园',
      h('p', { class: 'lead' }, '这里的音乐不是谱好的，是长出来的。你种下几条规则，浏览器替你演奏一首不会重复的曲子。'),
      h('div', { class: 'row big' },
        button('先听一首', () => { d.close(); openWith(autoLayout(PRESETS[0].make(), board.aspect)); }, { cls: 'primary', icon: 'play' }),
        button('三步连出第一个声音', () => { d.close(); tour.start(); }, { icon: 'leaf' })),
      h('p', { class: 'note' }, '建议戴上耳机。所有声音都在你的浏览器里实时合成，不联网。'));
    d.addEventListener('close', () => writeFlag('visited', '1'));
  }

  // ── 快捷键 ──
  window.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement;
    if (document.querySelector('dialog[open]')) return;
    if (garden.open) {
      if (e.key === 'Escape') garden.hide();
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      if (e.key === ' ') {
        // 焦点默认在“返回”按钮上，空格仍应是播放或停止
        e.preventDefault();
        toggle();
      } else if (e.key.toLowerCase() === 'm') engine.setMuted(!engine.muted);
      else if (e.key.toLowerCase() === 'r') void toggleRecord();
      else typeKey(e.key.toLowerCase());
      return;
    }
    if (t.closest('input:not([type=range]),textarea,select')) return;
    const cmd = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (cmd) {
      if (key === 'z') e.shiftKey ? redo() : undo();
      else if (key === 'y') redo();
      else if (key === 'd') board.duplicateSelection();
      else if (key === 'a') board.selectAll();
      else if (key === 's') openFiles();
      else return;
      e.preventDefault();
      return;
    }
    if (e.altKey) return;
    if (learning && (key === 'escape' || key === 'delete' || key === 'backspace')) {
      const freed = key !== 'escape' && unbind(learning);
      learning = null;
      return toast(freed ? '已解除 MIDI 绑定' : key === 'escape' ? '已取消绑定' : '这个旋钮还没有绑定');
    }
    if (key === ' ') {
      // 键盘聚焦在按钮上时，空格仍归按钮
      if (t.closest('button') && t.matches(':focus-visible')) return;
      e.preventDefault();
      if (!e.repeat) toggle();
    } else if (key === 'delete' || key === 'backspace') board.deleteSelection();
    else if (key === 'escape') board.cancel();
    else if (key.startsWith('arrow')) {
      if (t.closest('input')) return;
      const by = e.shiftKey ? 32 : 8;
      if (board.nudge(key === 'arrowleft' ? -by : key === 'arrowright' ? by : 0, key === 'arrowup' ? -by : key === 'arrowdown' ? by : 0)) e.preventDefault();
    }
    else if (!e.repeat) {
      if (typeKey(key)) return;
      if (key === 'm') engine.setMuted(!engine.muted);
      else if (key === 'f') board.fit();
      else if (key === 'r') void toggleRecord();
      else if (key === 's') toggleSolo();
    }
  });
  window.addEventListener('keyup', (e) => {
    liftKey(e.key.toLowerCase());
    if (e.key.startsWith('Arrow')) store.seal();
  });
  // 切走窗口后收不到松手，别让音一直响着
  window.addEventListener('blur', () => liftWhere((key) => !isMidi(key)));
  // 用鼠标选完下拉框就交还焦点，否则空格会再次打开它，而不是播放
  let picking: Element | null = null;
  window.addEventListener('pointerdown', (e) => { picking = (e.target as Element).closest?.('select') ?? null; }, true);
  window.addEventListener('keydown', () => { picking = null; }, true);
  window.addEventListener('change', (e) => { if (e.target === picking && !picking?.closest('dialog')) (picking as HTMLElement | null)?.blur(); });
  const busy = (e: Event) => !!document.querySelector('dialog[open]') || garden.open || !!(e.target as Element | null)?.closest?.('input,textarea,select');
  window.addEventListener('copy', (e) => {
    const text = busy(e) ? null : board.copyText();
    if (!text || !e.clipboardData) return;
    e.preventDefault();
    e.clipboardData.setData('text/plain', text);
    toast('已复制，可以贴到这里或另一座花园');
  });
  window.addEventListener('paste', (e) => {
    const text = busy(e) ? '' : (e.clipboardData?.getData('text/plain') ?? '');
    if (!text) return;
    e.preventDefault();
    if (!board.pasteText(text)) toast('剪贴板里没有可以种下的模块');
  });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    const f = e.dataTransfer?.files[0];
    if (f && (await openFile(f))) document.querySelector<HTMLDialogElement>('dialog[open]')?.close();
  });

  // ── 主循环 ──
  let last = performance.now();
  let shownAt = '';
  const loop = (now: number) => {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    const notes = engine.drainNotes();
    const scene = engine.drainScene();
    if (scene !== null && scene !== store.project.scene) store.amend(applyScene(store.project, scene));
    const beat = Math.floor(engine.position / PPQ);
    const at = `${Math.floor(beat / 4) + 1}.${(beat % 4) + 1}`;
    if (at !== shownAt) place.textContent = shownAt = at;
    if (engine.isRecording) {
      const text = formatTime(engine.recorded);
      if (text !== recText.textContent) recText.textContent = text;
    }
    if (garden.open) {
      garden.notes(notes);
      garden.frame();
    } else {
      board.notes(notes);
      board.frame(dt);
      scope.frame();
    }
    requestAnimationFrame(loop);
  };

  syncTop();
  syncProject(store.project);
  // 等布局完成再取全景
  requestAnimationFrame(() => {
    board.fit();
    loop(performance.now());
  });
  const openShared = (p: Project) => {
    if (tour.active) tour.stop();
    if (p !== store.project) replace(p);
    saveSoon();
    board.fit();
    toast(`已打开分享的花园：${p.name}`);
  };
  // 在已经打开的标签页里贴入分享链接，浏览器不会刷新页面
  window.addEventListener('hashchange', async () => {
    const p = await takeShared();
    if (p) openShared(p);
  });
  if (shared) openShared(shared);
  else if (!saved && !readFlag('visited')) openWelcome();
  // 供自动化检查读取内部状态
  (window as unknown as Record<string, unknown>).__garden = { store, engine, board, presets: PRESETS, renderProject, splitStems, growGarden };
}
/** 跳转前要先把前面默默演奏一遍，太远会让人等 */
const MAX_BAR = 999;
const formatTime = (sec: number) => {
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
