/**
 * 浏览器检查：用真正的 Chrome 以 file:// 打开成品，走一遍主要流程。
 * 用法：npm run build && npm run check
 * 默认用本机的 Chrome 或 Edge，也可用环境变量 CHROME 指定浏览器路径；截图存到 .shots/。
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { launch } from './browser.mjs';
import { pathToFileURL } from 'node:url';

mkdirSync('.shots', { recursive: true });
const browser = await launch(['--autoplay-policy=user-gesture-required']);
const url = pathToFileURL('dist/index.html').href;
let failed = 0;
const ok = (name, pass, info = '') => {
  if (!pass) failed++;
  console.log(`${pass ? '通过' : '失败'}  ${name}${info !== '' ? `  [${info}]` : ''}`);
};
const errors = [];
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
// 机器繁忙时一次点击也可能要等很久，那不是产品的错
context.setDefaultTimeout(120_000);
const page = await context.newPage();
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => ['error', 'warning'].includes(m.type()) && errors.push(m.text()));
const shot = (name) => page.screenshot({ path: `.shots/${name}.png` });
const peak = () => page.evaluate(() => {
  const a = window.__garden.engine.analyser;
  if (!a) return 0;
  const d = new Float32Array(a.fftSize);
  a.getFloatTimeDomainData(d);
  return Math.max(...d.map(Math.abs));
});
const maxPeak = async (ms) => {
  let m = 0;
  for (let t = 0; t < ms; t += 80) { m = Math.max(m, await peak()); await page.waitForTimeout(80); }
  return m;
};
const center = async (sel) => {
  const b = await page.locator(sel).first().boundingBox();
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};
const drag = async (a, b) => {
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.mouse.up();
};
const dot = (type, side, port) => `.port[data-mod="${type}"][data-side="${side}"][data-port="${port}"] i`;

// ── 引导 ──
await page.goto(url);
await page.waitForSelector('dialog[open]');
await shot('01-welcome');
await page.getByRole('button', { name: '三步连出第一个声音' }).click();
await page.locator('.palette [data-type="osc"]').click();
await page.waitForTimeout(150);
await shot('02-tour');
await drag(await center(dot('osc1', 'out', 'out')), await center(dot('out1', 'in', 'in')));
// 没有声卡的机器首次打开音频要一两秒，等时钟真正走起来
await page.waitForFunction(() => window.__garden.engine.time > 0.4, null, { timeout: 15000 });
ok('引导第二步后听到长鸣', (await peak()) > 0.05, (await peak()).toFixed(3));
await page.locator('.palette [data-type="prob"]').click();
await drag(await center(dot('prob1', 'out', 'note')), await center(dot('osc1', 'in', 'note')));
await page.waitForTimeout(1500);
ok('引导完成', await page.locator('.tour h2').textContent() === '你的花园开始唱歌了');
ok('旋律在响', (await maxPeak(1200)) > 0.05);
await shot('03-tour-done');
await page.getByRole('button', { name: '继续自己玩' }).click();
ok('引导卡片能关闭', !(await page.locator('.tour').isVisible()));
const scale = () => page.evaluate(() => new DOMMatrix(getComputedStyle(document.querySelector('.world')).transform).a);
const k0 = await scale();
await page.getByRole('button', { name: '放大' }).click();
ok('缩放按钮有效', (await scale()) > k0);
await page.getByRole('button', { name: '看全景（F）' }).click();
await page.mouse.move(700, 760);
await page.mouse.wheel(0, 240);
ok('滚轮缩放有效', (await scale()) < k0);
await page.keyboard.press('f');
await page.getByRole('button', { name: '帮助' }).click();
await page.getByRole('button', { name: '重新走一遍三步引导' }).click();
for (let i = 0; i < 3; i++) await page.getByRole('button', { name: '帮我做这一步' }).click();
ok('“帮我做这一步”能走完引导', await page.locator('.tour h2').textContent() === '你的花园开始唱歌了');
await page.getByRole('button', { name: '继续自己玩' }).click();

// ── 编辑 ──
const count = () => page.evaluate(() => [window.__garden.store.project.mods.length, window.__garden.store.project.cables.length].join());
const before = await count();
await page.locator('.node[data-id="osc1"] header').click();
await page.locator('.sel-bar button', { hasText: '复制' }).click();
ok('复制按钮有效', (await count()) === '4,2', await count());
await page.locator('.sel-bar button', { hasText: '删除' }).click();
ok('删除按钮有效', (await count()) === before, await count());
await page.locator('.node[data-id="osc1"] header').click();
await page.keyboard.press('Delete');
ok('删除模块带走连线', (await count()) === '2,0', await count());
await page.keyboard.press('Control+z');
ok('撤销恢复', (await count()) === before, await count());
const from = await center(dot('osc1', 'out', 'out'));
await drag(from, { x: from.x + 40, y: 700 });
ok('线头丢在空地弹出菜单', await page.locator('.quick').isVisible());
await page.locator('.quick button', { hasText: '混响' }).click();
ok('从菜单种下并接好', (await count()) === '4,3', await count());
const dial = await center('.node[data-id="osc1"] .knob:nth-child(1) .knob-dial');
await drag(dial, { x: dial.x, y: dial.y - 60 });
const oct = await page.evaluate(() => window.__garden.store.project.mods.find((m) => m.id === 'osc1').params.oct);
ok('旋钮可拖动', oct > 0, oct);
await page.keyboard.press('Control+z');
ok('一次拖动只算一步撤销', (await page.evaluate(() => window.__garden.store.project.mods.find((m) => m.id === 'osc1').params.oct)) === 0);
await page.locator('.mute').click();
await page.waitForTimeout(100);
ok('静音按钮状态', (await page.locator('.mute').getAttribute('aria-pressed')) === 'true');
await page.locator('.mute').click();

// ── 预设：实时 + 离线 ──
// 两次渲染应当一致；比特破碎的取整会把浮点误差放大到一个量化档，所以阈值留到 5e-3
const presets = await page.evaluate(() => window.__garden.presets.map((p) => [p.id, p.title]));
for (const [i, [id, title]] of presets.entries()) {
  await page.getByRole('button', { name: '预设', exact: true }).click();
  if (i === 0) { await page.waitForTimeout(150); await shot('04-presets'); }
  await page.locator('.preset', { hasText: title }).click();
  await page.waitForTimeout(2600);
  await shot(`p-${id}`);
  const live = await maxPeak(1200);
  const stat = await page.evaluate(async (pid) => {
    const { presets, renderProject } = window.__garden;
    const p = presets.find((x) => x.id === pid).make();
    const render = async () => {
      const b = await renderProject(p, 8, 2);
      return [b.getChannelData(0), b.getChannelData(1)];
    };
    const [L, R] = await render();
    let peak = 0, sum = 0, mean = 0, bad = 0, jump = 0;
    for (const ch of [L, R]) for (let k = 0; k < ch.length; k++) {
      const x = ch[k];
      if (!Number.isFinite(x)) bad++;
      peak = Math.max(peak, Math.abs(x)); sum += x * x; mean += x;
      if (k) jump = Math.max(jump, Math.abs(x - ch[k - 1]));
    }
    const n = L.length * 2;
    const [L2] = await render();
    let diff = 0;
    for (let k = 0; k < L.length; k++) diff = Math.max(diff, Math.abs(L[k] - L2[k]));
    return { peak, rms: 20 * Math.log10(Math.sqrt(sum / n)), dc: mean / n, bad, jump, diff };
  }, id);
  ok(`预设 ${title}`, live > 0.02 && stat.bad === 0 && stat.peak <= 0.951 && stat.peak > 0.15 && Math.abs(stat.dc) < 0.01 && stat.diff < 5e-3,
    `现场 ${live.toFixed(2)} 峰值 ${stat.peak.toFixed(2)} 响度 ${stat.rms.toFixed(1)}dB 直流 ${stat.dc.toFixed(4)} 两次渲染差 ${stat.diff.toExponential(1)}`);
}

// ── 时钟稳定性：主线程反复卡顿时，音符仍准点 ──
const drift = await page.evaluate(async () => {
  const { engine, presets, store } = window.__garden;
  store.load(presets.find((p) => p.id === 'techno').make());
  await new Promise((r) => setTimeout(r, 1200));
  const seen = [];
  const drain = engine.drainNotes.bind(engine);
  engine.drainNotes = () => { const x = drain(); seen.push(...x); return x; };
  const t0 = performance.now();
  while (performance.now() - t0 < 5000) {
    const s = performance.now();
    while (performance.now() - s < 90);
    await new Promise((r) => setTimeout(r, 20));
  }
  const step = 60 / 128 / 4;
  const ts = seen.map((e) => e.time);
  return { n: ts.length, err: Math.max(...ts.map((t) => { const k = (t - ts[0]) / step; return Math.abs(k - Math.round(k)) * step; })) };
});
ok('主线程卡顿时节奏不漂移', drift.n > 60 && drift.err < 1e-6, `${drift.n} 个音，最大误差 ${(drift.err * 1000).toFixed(4)}ms`);

// ── 后台标签页：提前量放宽 ──
const ahead = await page.evaluate(async () => {
  const { engine } = window.__garden;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
  document.dispatchEvent(new Event('visibilitychange'));
  await new Promise((r) => setTimeout(r, 100));
  const lead = engine.clock.timeOf(engine.nextTick) - engine.time;
  delete document.hidden;
  document.dispatchEvent(new Event('visibilitychange'));
  return lead;
});
ok('切到后台时提前排好音符', ahead > 2, `${ahead.toFixed(2)} 秒`);

// ── 随机花园、模块静音、键盘与 MIDI ──
await page.getByRole('button', { name: '预设', exact: true }).click();
await page.locator('.preset.wild').click();
await page.waitForTimeout(3000);
await shot('p-grown');
ok('随机花园会响', (await maxPeak(2500)) > 0.02);
await page.evaluate(async () => {
  let handler;
  window.__cc = (...bytes) => handler.onmidimessage({ data: new Uint8Array(bytes) });
  navigator.requestMIDIAccess = async () => ({ inputs: new Map([['x', (handler = {})]]) });
  const { store, board } = window.__garden;
  const { parse } = JSON;
  const blank = parse(JSON.stringify(store.project));
  store.load({ ...blank, name: '弹奏', mods: blank.mods.filter((m) => m.type === 'out'), cables: [], arrange: false, scale: 'gong', root: 0 });
  board.fit();
  board.add('keys');
  board.add('osc');
});
await drag(await center(dot('keys1', 'out', 'note')), await center(dot('osc1', 'in', 'note')));
await drag(await center(dot('osc1', 'out', 'out')), await center(dot('out1', 'in', 'in')));
await page.waitForTimeout(900);
ok('没弹时安静', (await maxPeak(400)) < 0.005);
await page.keyboard.press('g');
ok('电脑键盘能弹', (await maxPeak(300)) > 0.05);
await page.locator('.keys-midi').click();
await page.waitForTimeout(1200);
await page.evaluate(() => window.__cc(0x90, 61, 110));
ok('MIDI 键盘能弹', (await maxPeak(300)) > 0.05);
await page.locator('.node[data-id="osc1"] .knob', { hasText: '音量' }).click({ button: 'right', position: { x: 24, y: 5 } });
await page.waitForTimeout(100);
await page.evaluate(() => { window.__cc(0xb0, 21, 64); window.__cc(0xb0, 21, 127); });
ok('MIDI 旋钮绑定', (await page.evaluate(() => window.__garden.store.project.mods.find((m) => m.id === 'osc1').params.level)) === 100);
await page.waitForTimeout(1000);
await page.locator('.node[data-id="osc1"] header').hover();
await page.locator('.node[data-id="osc1"] .node-mute').click();
await page.waitForTimeout(250);
await page.keyboard.press('g');
ok('单个模块可静音', (await maxPeak(300)) < 0.005);
await page.locator('.node[data-id="osc1"] header .node-name').dblclick();
await page.keyboard.type('小号');
await page.keyboard.press('Enter');
ok('模块可改名', (await page.locator('.node[data-id="osc1"] .node-name').textContent()) === '小号');
await shot('10-keys');
// 画布旋律：手绘与图片取样
await page.evaluate(() => { const g = window.__garden; g.store.load({ ...g.store.project, mods: g.store.project.mods.filter((m) => m.type === 'out'), cables: [] }); g.board.add('draw'); g.board.fit(); });
const grid = () => page.evaluate(() => window.__garden.store.project.mods.find((m) => m.type === 'draw').params.grid);
await page.getByRole('button', { name: '擦干净' }).click();
const box = await page.locator('.node[data-id="draw1"] canvas').boundingBox();
await drag({ x: box.x + 3, y: box.y + box.height - 3 }, { x: box.x + box.width - 3, y: box.y + 3 });
ok('手绘旋律', (await grid()).every((v) => v > 0), (await grid()).join());
const png = await page.evaluate(() => {
  const c = Object.assign(document.createElement('canvas'), { width: 320, height: 200 });
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, 320, 200);
  g.fillStyle = '#123'; g.beginPath(); g.moveTo(0, 200); g.lineTo(160, 0); g.lineTo(200, 0); g.lineTo(40, 200); g.fill();
  return c.toDataURL().split(',')[1];
});
await page.locator('.node[data-id="draw1"] input[type=file]').setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
await page.waitForTimeout(300);
ok('图片变旋律', (await grid())[0] > 0 && (await grid())[15] === 0, (await grid()).join());
await shot('11-draw');
await page.evaluate(() => { const g = window.__garden; g.store.load(g.presets.find((p) => p.id === 'techno').make()); g.board.fit(); });

// ── 全屏花园 ──
await page.getByRole('button', { name: '全屏花园' }).click();
await page.waitForTimeout(3500);
await shot('05-garden');
await page.keyboard.press('Escape');
await page.waitForTimeout(300);
if (await page.locator('.garden').isVisible()) await page.locator('.garden-close').click();
await page.getByRole('button', { name: '全屏花园' }).click();
await page.waitForTimeout(200);
await page.keyboard.press(' ');
ok('花园里空格是停止，不会退出', (await page.locator('.garden').isVisible()) && !(await page.evaluate(() => window.__garden.engine.playing)));
await page.keyboard.press(' ');
await page.keyboard.press('Escape');
await page.waitForTimeout(300);
if (await page.locator('.garden').isVisible()) await page.locator('.garden-close').click();

// ── 工程：保存、导出、分享 ──
await page.getByRole('button', { name: '工程', exact: true }).click();
await page.getByRole('button', { name: '保存', exact: true }).click();
ok('存档出现在列表', (await page.locator('section > .slots li b').count()) === 1);
ok('同名保存前提示覆盖', await page.getByRole('button', { name: '覆盖同名存档' }).isVisible());
await page.waitForTimeout(200);
await shot('06-files');
for (const [name, ext, min] of [['导出 MIDI', '.mid', 1000], ['导出工程', '.json', 1000], ['导出 WAV', '.wav', 1e6]]) {
  const [d] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), page.getByRole('button', { name }).click()]);
  const { statSync } = await import('node:fs');
  const size = statSync(await d.path()).size;
  ok(name, d.suggestedFilename().endsWith(ext) && size > min, `${d.suggestedFilename()} ${size} 字节`);
}
{
  await page.getByLabel('导出长度').selectOption('8');
  const [d] = await Promise.all([page.waitForEvent('download', { timeout: 300000 }), page.getByRole('button', { name: '分轨导出' }).click()]);
  const zip = readFileSync(await d.path());
  await d.saveAs('.shots/stems.zip');
  const n = zip.readUInt16LE(zip.length - 12);
  const want = await page.evaluate(() => window.__garden.splitStems(window.__garden.store.project).length);
  ok('分轨导出 zip', d.suggestedFilename().endsWith('分轨.zip') && n > 1 && n <= want, `${n}/${want} 轨 ${zip.length} 字节`);
  await page.getByRole('button', { name: '分轨导出' }).click();
  await page.getByRole('button', { name: '取消分轨' }).click();
  await page.getByRole('button', { name: '分轨导出' }).waitFor({ timeout: 60000 });
  ok('分轨导出可以取消', (await page.locator('.toast').textContent()) === '已取消分轨导出');
}
// 各轨相加应当就是不过限幅器的整首（选没有失真类效果的预设）
const sum = await page.evaluate(async () => {
  const { presets, renderProject, splitStems } = window.__garden;
  const p = presets.find((x) => x.id === 'ambient').make();
  const render = async (q) => (await renderProject(q, 4, 2, undefined, { limit: false })).getChannelData(0);
  const whole = await render(p);
  const acc = new Float32Array(whole.length);
  const stems = splitStems(p);
  for (const s of stems) (await render(s.project)).forEach((x, i) => (acc[i] += x));
  let diff = 0, peak = 0;
  for (let i = 0; i < acc.length; i++) { diff = Math.max(diff, Math.abs(acc[i] - whole[i])); peak = Math.max(peak, Math.abs(whole[i])); }
  return { n: stems.length, diff, peak };
});
ok('分轨相加等于整首', sum.n > 2 && sum.peak > 0.1 && sum.diff < 2e-3, `${sum.n} 轨，最大差 ${sum.diff.toExponential(1)}，峰值 ${sum.peak.toFixed(2)}`);
await page.getByRole('button', { name: '复制分享链接' }).click();
await page.waitForTimeout(300);
const link = await page.locator('dialog input[readonly]').inputValue();
ok('分享链接长度适中', link.length < 6000, link.length);
const fresh = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
fresh.setDefaultTimeout(120_000);
const phone = await fresh.newPage();
phone.on('pageerror', (e) => errors.push(e.message));
await phone.goto(link);
await phone.waitForTimeout(500);
ok('分享链接可还原', (await phone.evaluate(() => window.__garden.store.project.mods.length)) === (await page.evaluate(() => window.__garden.store.project.mods.length)));
await phone.screenshot({ path: '.shots/07-phone.png' });
await phone.locator('.palette-toggle').tap();
await phone.waitForTimeout(300);
await phone.screenshot({ path: '.shots/08-phone-palette.png' });
await phone.touchscreen.tap(200, 200);
await phone.waitForTimeout(300);
ok('手机上点空白收起模块库', await phone.evaluate(() => !document.getElementById('app').classList.contains('palette-open')));
await phone.getByRole('button', { name: '预设', exact: true }).tap();
await phone.locator('.preset').first().tap();
await phone.waitForTimeout(1500);
await phone.screenshot({ path: '.shots/12-phone-preset.png' });
await phone.locator('.top').evaluate((el) => { el.scrollLeft = 9999; });
ok('手机上播放键始终可见', await phone.locator('.play').evaluate((el) => { const b = el.getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth && document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)?.closest('.play') === el; }));
ok('手机页面不横向溢出', await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

await page.locator('section > .slots button.sure, section > .slots li button').last().click();
ok('删除存档要点两下', (await page.locator('section > .slots li b').count()) === 1);
await page.getByRole('button', { name: '确认删除' }).click();
ok('确认后删除存档', (await page.locator('section > .slots li b').count()) === 0);

await page.keyboard.press('Escape');

// ── 换工程的安全网：撤销、备份、同一标签页打开分享链接 ──
const name = () => page.evaluate(() => window.__garden.store.project.name);
await page.evaluate(() => { const { store } = window.__garden; store.edit({ ...store.project, name: '我改过的' }); });
await page.evaluate((hash) => { location.hash = hash; }, link.slice(link.indexOf('#')));
await page.waitForTimeout(400);
ok('同一标签页贴入分享链接能打开', (await name()) !== '我改过的' && !(await page.evaluate(() => location.hash)), await name());
await page.getByRole('button', { name: '工程', exact: true }).click();
await page.locator('.replaced summary').click();
ok('被换下的作品留有备份', (await page.locator('.replaced li b').first().textContent()) === '我改过的');
await shot('13-replaced');
await page.keyboard.press('Escape');
await page.evaluate(() => window.__garden.engine.start());
await page.waitForTimeout(1500);
const rack = () => page.evaluate(() => { const e = window.__garden.engine; const same = e.rack === window.__rack; window.__rack = e.rack; return same; });
await rack();
await page.keyboard.press('Control+z');
await page.waitForTimeout(500);
ok('撤销换工程会从头重放', (await name()) === '我改过的' && !(await rack()));

// ── 复制粘贴、接线中途取消 ──
await page.evaluate(() => { const g = window.__garden; g.store.load({ ...g.store.project, mods: g.store.project.mods.filter((m) => m.type === 'out'), cables: [], scenes: [null, null, null, null], scene: null, arrange: false }); g.board.fit(); g.board.add('osc'); g.board.add('keys'); });
await page.locator('.toast').waitFor();
await drag(await center(dot('keys1', 'out', 'note')), await center(dot('osc1', 'in', 'note')));
await page.keyboard.press('Control+a');
await page.keyboard.press('Control+c');
await page.keyboard.press('Control+v');
ok('复制粘贴带内部连线', (await count()) === '5,2', await count());
await page.keyboard.press('Delete');
ok('删光所选后操作栏收起', !(await page.locator('.sel-bar').isVisible()) && (await count()) === '3,1', await count());
await page.locator('.node[data-id="osc1"] header').click();
await page.locator('.node[data-id="osc1"] .node-del').click();
ok('点叉删除后示波器回到主输出', !(await page.locator('.sel-bar').isVisible()) && (await page.locator('.dock-info b').textContent()) === '主输出');
await page.keyboard.press('Control+z');
const plug = await center(dot('osc1', 'in', 'note'));
await page.mouse.move(plug.x, plug.y);
await page.mouse.down();
await page.mouse.move(plug.x - 40, plug.y + 60, { steps: 4 });
await page.keyboard.press('Escape');
await page.mouse.move(plug.x - 60, plug.y + 80, { steps: 3 });
await page.mouse.up();
ok('拔线时按 Esc，线会插回去', (await count()) === '3,1', await count());

// ── 模块组、备份恢复 ──
await page.evaluate(() => window.__garden.board.selectAll());
await page.getByRole('button', { name: '存为模块组' }).click();
await page.getByLabel('模块组名字').fill('小合奏');
await page.keyboard.press('Enter');
ok('模块组出现在模块库', (await page.locator('.snip button').first().textContent()) === '小合奏');
await page.evaluate(() => { const g = window.__garden; const p = g.store.project; g.store.load({ ...p, name: '另一座', mods: p.mods.filter((m) => m.type === 'out'), cables: [] }); g.board.fit(); });
await page.locator('.snip button').first().click();
ok('在别的工程里种下模块组', (await count()) === '3,1', await count());
const overlaps = await page.evaluate(() => {
  const r = [...document.querySelectorAll('.node')].map((e) => e.getBoundingClientRect());
  return r.filter((a, i) => r.some((b, k) => k > i && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)).length;
});
ok('种下的模块组不压住已有模块', overlaps === 0, overlaps);
await shot('15-snip');
await page.getByRole('button', { name: '工程', exact: true }).click();
const beforeSave = await page.locator('.replaced li').count();
await page.getByRole('button', { name: '保存', exact: true }).click();
const [pack] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '备份全部存档' }).click()]);
const packText = readFileSync(await pack.path());
await page.locator('section > .slots li button').last().click();
await page.getByRole('button', { name: '确认删除' }).click();
await page.keyboard.press('Escape');
await page.locator('.snip').hover();
await page.locator('.snip button').last().click();
await page.locator('.snip button.sure').click();
ok('模块组可删除，删光后标题收起', (await page.locator('.snip').count()) === 0 && !(await page.getByText('我的模块组', { exact: true }).isVisible()));
await page.getByRole('button', { name: '工程', exact: true }).click();
await page.locator('dialog input[type=file]').setInputFiles({ name: 'b.json', mimeType: 'application/json', buffer: packText });
await page.waitForTimeout(200);
ok('备份能恢复存档与模块组', (await page.locator('section > .slots li b').first().textContent()) === '另一座' && (await page.locator('.snip').count()) === 1, await page.locator('.toast').textContent());
await shot('16-backup');
await page.locator('dialog input[type=file]').setInputFiles({ name: 'b.json', mimeType: 'application/json', buffer: packText });
await page.waitForTimeout(200);
ok('重复恢复不会多出一份', (await page.locator('section > .slots li b').count()) === 1);
await page.keyboard.press('Escape');
await page.getByRole('button', { name: '预设', exact: true }).click();
await page.locator('.preset', { hasText: 'Techno' }).click();
await page.getByRole('button', { name: '工程', exact: true }).click();
ok('存过档的作品不占用备份位', (await page.locator('.replaced li').count()) === beforeSave && (await page.locator('.replaced li b').first().textContent()) !== '另一座');
await page.keyboard.press('Escape');

// ── 跳转与场景渐变 ──
await page.waitForFunction(() => window.__garden.engine.playing);
await page.locator('.place').click();
await page.locator('.place-input').fill('5');
await page.keyboard.press('Enter');
await page.waitForFunction(() => window.__garden.engine.position > 4 * 96 + 60, null, { timeout: 10000 });
const mid = await page.evaluate(() => {
  const { engine, store } = window.__garden;
  const find = (p) => p.mods.find((m) => m.label === '酸').params.cutoff;
  return { bar: document.querySelector('.place').textContent, scene: store.project.scene, now: find(engine.conductor.sounding), goal: find(store.project), start: store.project.scenes[0].params[store.project.mods.find((m) => m.label === '酸').id].cutoff };
});
ok('跳到第 5 小节，界面跟到场景 B', mid.bar.startsWith('5.') && mid.scene === 1, JSON.stringify(mid));
ok('渐变途中滤波处在两个场景之间', mid.now > mid.start && mid.now < mid.goal, mid.now.toFixed(0));
await page.locator('.scene').nth(1).click();
await shot('17-scene');
await page.getByRole('button', { name: '从这个场景开始听' }).click();
await page.waitForTimeout(600);
ok('能从某个场景开始听', (await page.locator('.place').textContent()).startsWith('5.'));
// 轮换时点别的场景：播放位置一起跳过去，过了小节线也不会被拽回来
await page.locator('.scene').nth(2).click();
await page.waitForFunction(() => window.__garden.engine.playing && window.__garden.engine.position % 96 > 40, null, { timeout: 15000 });
const hop = await page.evaluate(async () => {
  const { engine, store } = window.__garden;
  const from = Math.floor(engine.position / 96);
  while (Math.floor(engine.position / 96) === from) await new Promise((r) => setTimeout(r, 30));
  await new Promise((r) => setTimeout(r, 200));
  const start = store.project.scenes.slice(0, 2).reduce((a, s) => a + s.bars, 0);
  return { scene: store.project.scene, sounding: engine.conductor.scene, from, start };
});
ok('轮换时点场景会跳到那里并留下', hop.scene === 2 && hop.sounding === 2 && hop.from === hop.start, JSON.stringify(hop));
const visible = () => page.locator('.scene:visible').count();
const filled = await page.evaluate(() => window.__garden.store.project.scenes.filter(Boolean).length);
const had = await visible();
await page.evaluate(() => window.__garden.engine.stop());
for (let i = filled; i < 5; i++) await page.locator('.scene').nth(i).click();
ok('用满四个场景后长出新的', had === Math.max(4, filled + 1) && (await visible()) === 6, `${had} → ${await visible()}`);
await shot('18-scenes');
for (let i = filled; i < 5; i++) await page.keyboard.press('Control+z');
await page.evaluate(() => window.__garden.engine.start());
// 提前排好了下一场景、界面还没跟上时改旋钮，声音不能退回旧场景
const race = await page.evaluate(async () => {
  const { engine, store } = window.__garden;
  engine.sceneQueue.push({ scene: 2, time: engine.time + 1 });
  store.edit({ ...store.project, swing: 0.1 });
  const s = engine.conductor.scene;
  engine.sceneQueue = [];
  return s;
});
ok('切场景前一刻改旋钮不会退回旧场景', race === 2, race);
const far = await page.evaluate(async () => { const { engine } = window.__garden; const t = performance.now(); await engine.seek(998); return performance.now() - t; });
ok('跳到最远的第 999 小节也不久等', far < 4000, `${far.toFixed(0)} 毫秒`);
const halted = await page.evaluate(async () => {
  const { engine } = window.__garden;
  void engine.seek(2);
  engine.stop();
  await new Promise((r) => setTimeout(r, 400));
  const quiet = !engine.playing;
  await engine.start();
  // 连续跳两次，以后一次为准
  void engine.seek(2);
  await engine.seek(6);
  return [quiet, Math.floor(engine.position / 96) + 1].join();
});
ok('跳转途中能停下，连续跳转以最后一次为准', halted === 'true,7', halted);
// 刚剪断连线就停下重放：淡出中的旧线要恰好清理一次，不能报错
const tidy = errors.length;
await page.evaluate(async () => {
  const { engine, store } = window.__garden;
  store.edit({ ...store.project, cables: store.project.cables.slice(1) });
  await engine.seek(0);
  store.undo();
  await new Promise((r) => setTimeout(r, 200));
});
ok('剪线后立刻重放不报错', errors.length === tidy, errors.at(-1) ?? '');
// 停止后立刻再录，是新的一段，不会被上一段的收尾带走
const again = await page.evaluate(async () => {
  const { engine } = window.__garden;
  const real = engine.onRecorded;
  const tapes = [];
  engine.onRecorded = (_, s) => tapes.push(s);
  await engine.record();
  await new Promise((r) => setTimeout(r, 500));
  engine.stop();
  await engine.record();
  await new Promise((r) => setTimeout(r, 1200));
  const alive = engine.isRecording;
  await engine.finishRecording();
  engine.onRecorded = real;
  return { alive, tapes };
});
ok('停止后马上再录，两段都完整', again.alive && again.tapes.length === 2 && again.tapes[1] > 0.8, again.tapes.map((x) => x.toFixed(2)).join());

// 场景换噪声颜色时，旧声源应一直响到新声源接上：逐 2 毫秒看切换点附近有没有空洞
const hole = await page.evaluate(async () => {
  const { store, renderProject } = window.__garden;
  const out = store.project.mods.find((m) => m.type === 'out');
  const mods = [out, { id: 'noise1', type: 'noise', x: 0, y: 0, params: { color: 0, level: 60 } }];
  const at = (color) => ({ bars: 1, params: { [out.id]: out.params, noise1: { color, level: 60 } } });
  const b = await renderProject({ ...store.project, bpm: 120, swing: 0, mods, cables: [{ id: 'c1', from: 'noise1', fromPort: 'out', to: out.id, toPort: 'in' }], scenes: [at(0), at(1), null, null], scene: 0, arrange: true }, 2, 1);
  const x = b.getChannelData(0), w = Math.round(b.sampleRate * 0.002);
  let low = 1;
  for (let i = Math.round(b.sampleRate * 1.95); i < b.sampleRate * 2.1; i += w) low = Math.min(low, Math.hypot(...x.subarray(i, i + w)) / Math.sqrt(w));
  return low;
});
ok('切换噪声颜色时声音不断', hole > 0.005, hole.toFixed(4));

// ── MIDI 绑定：取消与解除 ──
const learn = async () => { await page.locator('.knob').first().click({ button: 'right', position: { x: 24, y: 5 } }); await page.waitForTimeout(100); };
const toastText = () => page.locator('.toast').textContent();
await learn();
await page.keyboard.press('Escape');
ok('Esc 取消绑定', (await toastText()) === '已取消绑定');
await learn();
await page.evaluate(() => window.__cc(0xb0, 50, 64));
await learn();
await page.keyboard.press('Delete');
ok('Delete 解除绑定', (await toastText()) === '已解除 MIDI 绑定' && !Object.keys(JSON.parse(await page.evaluate(() => localStorage.getItem('shengwen.cc')))).includes('50'));

await page.evaluate(() => { const g = window.__garden; const p = g.store.project; g.store.load({ ...p, mods: p.mods.filter((m) => m.type === 'out'), cables: [], scenes: [null, null, null, null], scene: null, arrange: false }); g.board.add('osc'); });

// ── 按住延音、定格、独听、方向键 ──
const bench = (types, wires) => page.evaluate(async ([types, wires]) => {
  const g = window.__garden;
  g.engine.stop();
  const p = g.store.project;
  g.store.load({ ...p, bpm: 120, swing: 0, scale: 'gong', root: 0, mods: p.mods.filter((m) => m.type === 'out').map((m) => ({ ...m, id: 'out1' })), cables: [], scenes: [null, null, null, null], scene: null, arrange: false });
  for (const t of types) g.board.add(t);
  g.store.edit({ ...g.store.project, cables: wires.map((w, i) => { const [from, fromPort, to, toPort] = w.split(' '); return { id: `c${i + 1}`, from, fromPort, to, toPort }; }) });
  g.board.fit();
  await new Promise((r) => setTimeout(r, 400));
  await g.engine.start();
}, [types, wires]);
await bench(['keys', 'osc'], ['keys1 note osc1 note', 'osc1 out out1 in']);
await page.waitForTimeout(400);
await page.keyboard.down('a');
await page.waitForTimeout(1500);
const sustained = await maxPeak(200);
await page.keyboard.down('g');
await page.waitForTimeout(500);
await page.keyboard.up('g');
await page.waitForTimeout(200);
const back = await page.evaluate(() => window.__garden.engine.rack.slots.get('osc1').inst);
const stillOn = await maxPeak(200);
await page.keyboard.up('a');
await page.waitForTimeout(900);
const lifted = await maxPeak(200);
ok('按住琴键延音，松开收声', !!back && sustained > 0.05 && stillOn > 0.05 && lifted < 0.005, [sustained, stillOn, lifted].map((x) => x.toFixed(3)).join());
await page.keyboard.down('a');
await page.waitForTimeout(600);
await page.evaluate(() => window.dispatchEvent(new Event('blur')));
await page.waitForTimeout(900);
ok('切走窗口时不会留下长音', (await maxPeak(200)) < 0.005);
await page.keyboard.up('a');
const freeze = page.locator('.sel-bar button', { hasText: '定格旋律' });
await page.locator('.node[data-id="keys1"] header').click();
await freeze.click();
const looped = await page.evaluate(() => { const p = window.__garden.store.project; return { grid: p.mods.find((m) => m.type === 'draw')?.params.grid, wires: p.cables.map((c) => `${c.from}>${c.to}`).sort().join() }; });
ok('弹过的音能定格成循环，键盘仍接着', looped.grid?.some(Boolean) && looped.wires === 'draw1>osc1,keys1>osc1,osc1>out1', JSON.stringify(looped));
ok('定格后自己循环起来', (await maxPeak(2500)) > 0.05);
await shot('19-freeze');

await bench(['prob', 'osc', 'noise'], ['prob1 note osc1 note', 'osc1 out out1 in', 'noise1 out out1 in']);
await page.waitForTimeout(3500);
await page.locator('.node[data-id="prob1"] header').click();
const played = await page.evaluate(() => window.__garden.engine.heard('prob1').slice(-3).map((e) => [e.tick / 6 % 16, e.notes[0]]));
await freeze.click();
const froze = await page.evaluate((played) => {
  const p = window.__garden.store.project, d = p.mods.find((m) => m.type === 'draw').params, steps = [0, 2, 4, 7, 9];
  const has = ([col, note]) => Array.from({ length: 10 }, (_, r) => r).some((r) => (d.grid[col] >> r) & 1 && 60 + 12 * (d.oct + Math.floor(r / 5)) + steps[r % 5] === note);
  return { same: played.length > 0 && played.every(has), wires: p.cables.map((c) => `${c.from}>${c.to}`).sort().join() };
}, played);
ok('音序器定格后音高与听到的一致，并接管连线', froze.same && froze.wires === 'draw1>osc1,noise1>out1,osc1>out1', JSON.stringify(froze));
await page.keyboard.press('Control+z');
ok('定格可以撤销', (await count()) === '4,3', await count());

const wiresLive = () => page.evaluate(() => [...window.__garden.engine.rack.wires.values()].map((w) => w.cable.from).sort().join());
await page.locator('.node[data-id="prob1"] header').click();
await page.keyboard.press('s');
ok('独听音序器只留它驱动的声音', (await wiresLive()) === 'osc1' && (await page.locator('.solo-chip').textContent()).includes('概率音序器') && (await count()) === '4,3', await wiresLive());
await shot('20-solo');
await page.locator('.node[data-id="osc1"] .node-del').click();
ok('独听的声音没了就恢复全部', (await wiresLive()) === 'noise1' && !(await page.locator('.solo-chip').isVisible()));
await page.keyboard.press('Control+z');
await page.locator('.node[data-id="noise1"] header').click();
await page.locator('.sel-bar button', { hasText: '独听' }).click();
const only = await wiresLive();
await page.locator('.solo-chip').click();
ok('点提示条结束独听', only === 'noise1' && (await wiresLive()) === 'noise1,osc1', only);

const spotOf = () => page.evaluate(() => { const m = window.__garden.store.project.mods.find((x) => x.id === 'noise1'); return [m.x, m.y]; });
const p0 = await spotOf();
for (const k of ['ArrowRight', 'ArrowRight', 'Shift+ArrowDown']) await page.keyboard.press(k);
const p1 = await spotOf();
await page.keyboard.press('Control+z');
const p2 = await spotOf();
ok('方向键挪动模块，每次松手各算一步', p1[0] - p0[0] === 16 && p1[1] - p0[1] === 32 && p2[1] === p0[1] && p2[0] === p1[0], [p0, p1, p2].join(' → '));

// 场景切换提前排好时，波形要等到那一刻才换
const punctual = await page.evaluate(async () => {
  const { engine, store } = window.__garden;
  const rack = engine.rack, p = store.project;
  const seen = [];
  const make = engine.ctx.createOscillator.bind(engine.ctx);
  engine.ctx.createOscillator = () => (seen.push(make()), seen.at(-1));
  store.edit({ ...p, mods: [...p.mods, { ...p.mods.find((m) => m.id === 'osc1'), id: 'osc9' }] });
  const node = seen[0];
  const before = node.type;
  const at = engine.time + 0.8;
  rack.sync({ ...store.project, mods: store.project.mods.map((m) => (m.id === 'osc9' ? { ...m, params: { ...m.params, wave: 3 } } : m)) }, at);
  await new Promise((r) => setTimeout(r, 300));
  const early = node.type;
  while (node.type === before && engine.time < at + 1) await new Promise((r) => setTimeout(r, 2));
  engine.ctx.createOscillator = make;
  return { before, early, after: node.type, late: engine.time - at };
});
ok('换波形准点发生，不会提前', punctual.early === punctual.before && punctual.after === 'square' && punctual.late > -0.005 && punctual.late < 0.15, JSON.stringify(punctual));

// ── 在连线中间插入、菜单筛选 ──
await bench(['prob', 'osc'], ['prob1 note osc1 note', 'osc1 out out1 in']);
const wiresNow = () => page.evaluate(() => window.__garden.store.project.cables.map((c) => `${c.from}>${c.to}`).sort().join());
/** 像人一样：把鼠标移到线上没被卡片盖住的地方，再点冒出来的加号 */
const clickPlus = async (id) => {
  const at = await page.evaluate((id) => {
    const path = document.querySelector(`.cable[data-id="${id}"] .hit`);
    const m = path.getScreenCTM(), len = path.getTotalLength();
    for (let k = 0.5; k < 1; k += 0.02) for (const f of [k, 1 - k]) {
      const p = path.getPointAtLength(len * f).matrixTransform(m);
      const clear = [[0, 0], [14, -20], [14, -10]].every(([x, y]) => !document.elementFromPoint(p.x + x, p.y + y)?.closest('.node,button'));
      if (clear && document.elementFromPoint(p.x, p.y) === path) return { x: p.x, y: p.y };
    }
    return null;
  }, id);
  await page.mouse.move(at.x, at.y - 60);
  await page.mouse.move(at.x, at.y);
  const b = await center(`.cable[data-id="${id}"] .plus circle`);
  await page.mouse.move(b.x, b.y, { steps: 6 });
  await page.mouse.down();
  await page.mouse.up();
};
await clickPlus('c2');
await page.locator('.quick').waitFor();
await shot('21-insert');
await page.keyboard.type('混');
const matched = await page.locator('.quick button:visible').allTextContents();
await page.keyboard.press('ArrowDown');
const onItem = await page.evaluate(() => document.activeElement.textContent);
await page.keyboard.press('Enter');
ok('加号能在线中间插入，菜单可打字筛选', matched.join() === '混响,混音器' && onItem === '混响' && (await wiresNow()) === 'osc1>reverb1,prob1>osc1,reverb1>out1', `${matched} ${await wiresNow()}`);
ok('插入后声音仍通', (await maxPeak(2500)) > 0.05);
await page.keyboard.press('Control+z');
ok('插入可以一步撤销', (await wiresNow()) === 'osc1>out1,prob1>osc1', await wiresNow());
await page.locator('.node[data-id="osc1"] header').click();
const osc0 = await page.evaluate(() => window.__garden.store.project.mods.find((m) => m.id === 'osc1').x);
await clickPlus('c1');
await page.keyboard.press('ArrowRight');
await page.keyboard.press('Escape');
ok('菜单里的方向键不会挪动模块，Esc 收起菜单', !(await page.locator('.quick').isVisible()) && osc0 === (await page.evaluate(() => window.__garden.store.project.mods.find((m) => m.id === 'osc1').x)));

// ── 定格不串味 ──
const memory = await page.evaluate(async () => {
  const { engine, store } = window.__garden;
  const had = engine.heard('prob1').length;
  const p = store.project;
  store.edit({ ...p, mods: p.mods.filter((m) => m.id !== 'prob1'), cables: p.cables.filter((c) => c.from !== 'prob1') });
  store.edit(p);
  const reborn = engine.heard('prob1').length;
  await new Promise((r) => setTimeout(r, 1500));
  engine.stop();
  const paused = engine.heard('prob1').length;
  store.load({ ...p });
  return { had, reborn, paused, loaded: engine.heard('prob1').length };
});
ok('定格只认现在这个模块响过的音', memory.had > 0 && memory.reborn === 0 && memory.paused > 0 && memory.loaded === 0, JSON.stringify(memory));

// ── 延音踏板 ──
/** 按音频时钟等待：机器繁忙时它走得比墙上的钟慢 */
const audioWait = (sec) => page.evaluate(async (sec) => {
  const { engine } = window.__garden;
  for (const until = engine.time + sec; engine.time < until;) await new Promise((r) => setTimeout(r, 20));
}, sec);
await bench(['keys', 'osc'], ['keys1 note osc1 note', 'osc1 out out1 in']);
await page.evaluate(() => { window.__cc(0xb0, 64, 127); window.__cc(0x90, 60, 110); });
await audioWait(0.7);
await page.evaluate(() => window.__cc(0x80, 60, 0));
await audioWait(1);
const underPedal = await maxPeak(200);
await page.evaluate(() => window.__cc(0xb0, 64, 0));
await audioWait(1);
const pedalUp = await maxPeak(200);
ok('延音踏板托住松开的键，抬脚才收', underPedal > 0.05 && pedalUp < 0.005, [underPedal, pedalUp].map((x) => x.toFixed(3)).join());
await page.evaluate(() => window.__cc(0x90, 62, 110));
await audioWait(0.6);
const ringing = await maxPeak(200);
await page.evaluate(() => window.__cc(0xb0, 123, 0));
await audioWait(1);
const hushed = await maxPeak(200);
ok('键盘发来“全部收声”时立刻安静', ringing > 0.05 && hushed < 0.005, [ringing, hushed].map((x) => x.toFixed(4)).join());

// ── 轮换途中撤销 ──
const undone = await page.evaluate(async () => {
  const { engine, store, presets } = window.__garden;
  engine.stop();
  store.load({ ...presets.find((p) => p.id === 'techno').make(), bpm: 200 });
  store.edit({ ...store.project, scenes: store.project.scenes.map((s) => s && { ...s, bars: 1, fade: undefined }) });
  await engine.start();
  store.edit({ ...store.project, swing: 0.2 });
  const from = store.project.scene;
  while (store.project.scene === from) await new Promise((r) => setTimeout(r, 10));
  const live = store.project.scene;
  document.querySelector('[aria-label="撤销"]').click();
  return { from, live, after: store.project.scene, sounding: engine.conductor.sounding.scene, swing: store.project.swing };
});
ok('轮换途中撤销不会跳回旧场景', undone.live !== undone.from && undone.after === undone.live && undone.sounding === undone.live && undone.swing !== 0.2, JSON.stringify(undone));

// ── 选完下拉框，空格仍是播放 ──
await page.evaluate(() => window.__garden.engine.stop());
await page.locator('.rules select').first().dispatchEvent('pointerdown');
await page.locator('.rules select').first().focus();
await page.locator('.rules select').first().selectOption({ index: 3 });
await page.keyboard.press(' ');
await page.waitForTimeout(400);
ok('选完下拉框后空格仍能播放', await page.evaluate(() => window.__garden.engine.playing));

// ── 无声提示与现场录音 ──
await page.evaluate(() => window.__garden.engine.stop());
await page.waitForTimeout(500);
await page.evaluate(() => { const g = window.__garden, p = g.store.project; g.store.load({ ...p, mods: p.mods.filter((m) => m.type === 'out'), cables: [], scenes: [null, null, null, null], scene: null, arrange: false }); g.board.add('osc'); });
await page.keyboard.press('Escape');
await page.keyboard.press(' ');
ok('没接主输出时说明原因', (await toastText()).includes('主输出'), await toastText());
await page.evaluate(() => { const g = window.__garden; g.engine.stop(); g.store.load(g.presets.find((p) => p.id === 'techno').make()); g.board.fit(); });
await page.waitForTimeout(500);
await page.keyboard.press('r');
await page.waitForFunction(() => window.__garden.engine.recorded > 2.5, null, { timeout: 15000 });
await shot('14-recording');
const [tape] = await Promise.all([page.waitForEvent('download'), page.keyboard.press(' ')]);
const wav = readFileSync(await tape.path());
let loud = 0, end = 0, crest = 0;
for (let i = 44; i + 1 < wav.length; i += 2) { const v = Math.abs(wav.readInt16LE(i)) / 32767; crest = Math.max(crest, v); if (v > 0.02) loud++; if (i > wav.length - 400) end = Math.max(end, v); }
const seconds = (wav.length - 44) / 4 / wav.readUInt32LE(24);
ok('现场录音存成 WAV', wav.toString('latin1', 0, 4) === 'RIFF' && wav.readUInt32LE(40) === wav.length - 44 && seconds > 2.5 && seconds < 8 && crest > 0.15 && crest <= 0.951 && loud > 10000, `${seconds.toFixed(2)} 秒 峰值 ${crest.toFixed(2)}`);
ok('录音结尾已淡出', end < 0.02, end.toFixed(4));
ok('停止后录音按钮复位', (await page.locator('.rec').getAttribute('aria-pressed')) === 'false');

await page.getByRole('button', { name: '帮助' }).click();
await page.waitForTimeout(150);
await shot('09-help');
await page.keyboard.press('Escape');
await page.waitForTimeout(700);
const kept = await page.evaluate(() => window.__garden.store.project.mods.length);
await page.reload();
await page.waitForTimeout(400);
ok('刷新后自动恢复', (await page.evaluate(() => window.__garden.store.project.mods.length)) === kept);
ok('没有控制台报错', errors.length === 0, errors.slice(0, 5).join(' | '));
await browser.close();
console.log(failed ? `\n${failed} 项失败` : '\n全部通过');
process.exit(failed ? 1 : 0);
