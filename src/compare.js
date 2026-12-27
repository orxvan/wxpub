import fs from 'node:fs';
import path from 'node:path';
import { launch } from './chrome.js';
import { wechatShell } from './shot.js';

/**
 * 把「原始 HTML」和「转换后的载荷」并排渲染成一张对照图。
 * 左右两个 iframe 各自独立排版，所以能真实反映换了语境后的观感。
 */
export async function buildCompare({ htmlPath, content, outDir, title = '', leftWidth = 414, rightWidth = 375 }) {
  fs.mkdirSync(outDir, { recursive: true });
  const rightFile = path.join(outDir, '.compare-right.html');
  fs.writeFileSync(rightFile, wechatShell(content, rightWidth), 'utf8');

  const browser = await launch({});
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: leftWidth + rightWidth + 80, height: 1200, deviceScaleFactor: 2 });
    const compareFile = path.join(outDir, '.compare.html');
    fs.writeFileSync(compareFile, `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<style>
  body { margin:0; background:#e9e9ec; font:13px/1.5 -apple-system,"PingFang SC",sans-serif; color:#333; }
  .row { display:flex; gap:24px; padding:0 24px 24px; align-items:flex-start; }
  .col { background:#fff; border-radius:8px; overflow:hidden; box-shadow:0 4px 18px rgba(0,0,0,.08); }
  .cap { padding:10px 14px; font-size:12px; color:#666; background:#fafafa; border-bottom:1px solid #ececec; }
  .cap b { color:#111; }
  .cap.r b { color:#0a7cff; }
  iframe { display:block; border:0; background:#fff; }
</style></head><body>
<div class="row">
  <div class="col"><div class="cap">原始文件 <b>${escapeHtml(path.basename(htmlPath))}</b> · ${leftWidth}px</div>
    <iframe id="l" src="file://${encodeURI(htmlPath)}" style="width:${leftWidth}px"></iframe></div>
  <div class="col"><div class="cap r">wxpub 转换后 <b>${escapeHtml(title)}</b> · 微信语境 ${rightWidth}px</div>
    <iframe id="r" src="file://${encodeURI(rightFile)}" style="width:${rightWidth}px"></iframe></div>
</div>
</body></html>`, 'utf8');

    await page.goto('file://' + encodeURI(compareFile), { waitUntil: 'load', timeout: 30000 });
    await new Promise((r) => setTimeout(r, 900));
    await page.evaluate(async () => {
      await Promise.all([...document.images].map((i) => (i.complete ? null : new Promise((r) => { i.onload = i.onerror = r; }))));
      for (const id of ['l', 'r']) {
        const f = document.getElementById(id);
        const doc = f.contentDocument;
        if (!doc) continue;
        // 把 iframe 拉到内容实际高度，整页截图才不会截断
        f.style.height = Math.max(doc.documentElement.scrollHeight, doc.body.scrollHeight) + 8 + 'px';
      }
    });
    await new Promise((r) => setTimeout(r, 300));
    const png = await page.screenshot({ fullPage: true, type: 'png' });
    const out = path.join(outDir, 'compare.png');
    fs.writeFileSync(out, png);
    fs.rmSync(compareFile, { force: true });
    fs.rmSync(rightFile, { force: true });
    return out;
  } finally {
    await browser.close().catch(() => {});
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}
