/** 只截图，不断言：node scripts/shots.mjs [预设id…] */
import { chromium } from 'playwright-core';
import { pathToFileURL } from 'node:url';
const b = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
await p.goto(pathToFileURL('dist/index.html').href);
await p.keyboard.press('Escape');
for (const id of process.argv.slice(2)) {
  await p.evaluate(async (i) => { const g = window.__garden; g.store.load(g.presets.find((x) => x.id === i).make()); g.board.fit(); await g.engine.start(); }, id);
  await p.waitForTimeout(3500);
  await p.screenshot({ path: `.shots/p-${id}.png` });
}
await b.close();
