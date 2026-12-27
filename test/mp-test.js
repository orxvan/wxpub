// 用本地「模拟公众号编辑器」验证自动化动作链：填标题 → 粘贴富文本 → 填作者/摘要 → 点保存
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { runMp } from '../src/mp/run.js';

const editor = fs.readFileSync(new URL('./mock-editor.html', import.meta.url), 'utf8');
let saved = null;

const server = http.createServer((req, res) => {
  if (process.env.MP_DEBUG) console.log('  [srv]', req.method, req.url);
  if (req.method === 'POST' && req.url === '/saved') {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => { saved = JSON.parse(Buffer.concat(chunks).toString('utf8')); res.writeHead(200).end('ok'); });
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(editor);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;

const CONTENT = '<section style="font-size:16px;color:#222"><h1 style="font-size:24px;margin:0 0 12px">测试标题</h1>'
  + '<p style="font-size:16px;line-height:1.8;margin:0 0 12px">第一段正文，<strong>加粗</strong>和 <span style="color:#c00">红字</span>。</p>'
  + '<img style="display:block;width:100%" src="data:image/gif;base64,R0lGODlhAQABAIAAAP8AAAAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==">'
  + '<p style="font-size:16px">第二段。</p></section>';

const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'wxpub-mp-'));
const results = [];
const check = (name, fn) => {
  try { fn(); results.push(true); console.log(`  \x1b[32m✓\x1b[0m ${name}`); }
  catch (e) { results.push(false); console.log(`  \x1b[31m✗\x1b[0m ${name}\n      ${e.message}`); }
};

console.log('\n\x1b[1m自动化动作链（模拟编辑器）\x1b[0m');
await runMp([{ title: '测试标题', digest: '这是摘要', author: '作者名', content: CONTENT }], {
  editor: true, editorUrl: base, profile: tmpProfile, headless: true, echo: true, closeOnError: true,
});

check('标题填进了 #title', () => assert.equal(saved.title, '测试标题'));
check('正文真的粘进去了（走的是 paste 事件）', () => assert.ok(saved.bodyText.includes('第一段正文'), saved.bodyText));
check('内联样式在粘贴后保留', () => assert.ok(/color:#c00|color: rgb\(204, 0, 0\)/.test(saved.body), saved.body.slice(0, 200)));
check('图片一并粘进去了', () => assert.equal(saved.images, 1));
check('作者写进去了', () => assert.equal(saved.author, '作者名'));
check('摘要写进去了', () => assert.equal(saved.digest, '这是摘要'));
check('点了「保存为草稿」', () => assert.ok(saved));

fs.rmSync(tmpProfile, { recursive: true, force: true });
server.close();
const okCount = results.filter(Boolean).length;
console.log(`${okCount === results.length ? '\x1b[32m' : '\x1b[31m'}${okCount}/${results.length} 通过\x1b[0m`);
process.exit(okCount === results.length ? 0 : 1);
