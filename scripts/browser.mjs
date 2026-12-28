/** 找到本机的浏览器：优先环境变量 CHROME，其次已安装的 Chrome、Edge。 */
import { chromium } from 'playwright-core';

export async function launch(args = []) {
  const base = { args: ['--no-sandbox', ...args] };
  if (process.env.CHROME) return chromium.launch({ ...base, executablePath: process.env.CHROME });
  for (const channel of ['chrome', 'msedge']) {
    try {
      return await chromium.launch({ ...base, channel });
    } catch {
      // 没装这一款，试下一款
    }
  }
  console.error('没有找到 Chrome 或 Edge。请安装其一，或用 CHROME=浏览器路径 指定。');
  process.exit(1);
}
