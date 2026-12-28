/**
 * 浏览器检查：用真正的 Chrome 以 file:// 打开成品，走一遍主要流程。
 * 用法：npm run build && npm run check
 * 可用环境变量 CHROME 指定浏览器路径；截图存到 .shots/。
 */
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

mkdirSync('.shots', { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.CHROME ?? '/usr/bin/google-chrome',
  args: ['--no-sandbox', '--autoplay-policy=user-gesture-required'],
});
const url = pathToFileURL('dist/index.html').href;
let failed = 0;
const ok = (name, pass, info = '') => {
  if (!pass) failed++;
  console.log(`${pass ? '通过' : '失败'}  ${name}${info !== '' ? `  [${info}]` : ''}`);
};
const errors = [];
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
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

// ── 工程：保存、导出、分享 ──
await page.getByRole('button', { name: '工程', exact: true }).click();
await page.getByRole('button', { name: '保存', exact: true }).click();
ok('存档出现在列表', (await page.locator('.slots li b').count()) === 1);
await page.waitForTimeout(200);
await shot('06-files');
for (const [name, ext, min] of [['导出 MIDI', '.mid', 1000], ['导出工程', '.json', 1000], ['导出 WAV', '.wav', 1e6]]) {
  const [d] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), page.getByRole('button', { name }).click()]);
  const { statSync } = await import('node:fs');
  const size = statSync(await d.path()).size;
  ok(name, d.suggestedFilename().endsWith(ext) && size > min, `${d.suggestedFilename()} ${size} 字节`);
}
await page.getByRole('button', { name: '复制分享链接' }).click();
await page.waitForTimeout(300);
const link = await page.locator('dialog input[readonly]').inputValue();
ok('分享链接长度适中', link.length < 6000, link.length);
const fresh = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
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
ok('手机页面不横向溢出', await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

await page.keyboard.press('Escape');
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
