import { withPage } from './chrome.js';
import fs from 'node:fs';
import path from 'node:path';

/** 把某个 HTML 文件整页截图（用于肉眼比对还原度） */
export async function shot(htmlPath, outPng, opts = {}) {
  const width = opts.width || 414;
  const buf = await withPage(htmlPath, { ...opts, viewportWidth: width }, async (page) => {
    if (opts.beforeShot) await page.evaluate(opts.beforeShot);
    return page.screenshot({ fullPage: opts.fullPage !== false, type: 'png' });
  });
  fs.mkdirSync(path.dirname(outPng), { recursive: true });
  fs.writeFileSync(outPng, buf);
  return outPng;
}

/** 用微信的排版语境包裹正文载荷，模拟公众号里的真实观感 */
export function wechatShell(content, width = 375) {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<style>
  * { box-sizing: border-box; }
  body { margin:0; background:#fff; width:${width}px; padding:0 16px;
         font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Helvetica Neue","Microsoft YaHei",sans-serif;
         font-size:16px; color:#333; line-height:1.6; -webkit-font-smoothing:antialiased; }
  img { max-width:100%; }
</style></head><body>${content}</body></html>`;
}
