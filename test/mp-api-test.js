// 验证「网页内部接口」这条路：图片上传 → 建草稿 → 字段正确 → 错误码说人话
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { convert } from '../src/convert.js';
import { runMp } from '../src/mp/run.js';
import { MpWebApi } from '../src/mp/webapi.js';

const state = { uploads: [], drafts: [] };
let fail = null;

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const raw = Buffer.concat(chunks);
    const url = new URL(req.url, 'http://x');
    const send = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (fail) return send({ base_resp: { ret: fail.ret, err_msg: fail.msg } });
    if (url.pathname === '/cgi-bin/filetransfer') {
      const n = state.uploads.length + 1;
      state.uploads.push({ bytes: raw.length, hasFile: raw.includes(Buffer.from('name="file"')) });
      return send({ cdn_url: `https://mmbiz.qpic.cn/mock/up${n}.jpg`, content: 'OBJ' + n, base_resp: { ret: 0, err_msg: 'ok' } });
    }
    if (url.pathname === '/cgi-bin/operate_appmsg') {
      const form = Object.fromEntries(new URLSearchParams(raw.toString('utf8')));
      state.drafts.push(form);
      return send({ appMsgId: 1000 + state.drafts.length });
    }
    res.writeHead(404).end('nope');
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const results = [];
const check = (name, fn) => {
  try { fn(); results.push(true); console.log(`  \x1b[32m✓\x1b[0m ${name}`); }
  catch (e) { results.push(false); console.log(`  \x1b[31m✗\x1b[0m ${name}\n      ${e.message}`); }
};

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wxpub-api-'));
const built = await convert(path.resolve('fixtures/demo.html'), { out: path.join(TMP, 'a') });
const article = {
  title: built.meta.title, digest: built.meta.digest, author: '测试作者',
  content: built.content, images: built.images, outDir: built.outDir,
};

console.log('\n\x1b[1m网页内部接口（模拟后台）\x1b[0m');
const api = new MpWebApi({ base, cookies: [{ name: 'slave_sid', value: 'x' }], token: 'TOKEN123', ticket: 'TICK', userName: 'USER', svrTime: 1 });
const out = await runMp([article], { api, echo: false });

check('调用了 1 次图片上传', () => assert.equal(state.uploads.length, 1));
check('上传走的是 multipart 且带 file 字段', () => { assert.ok(state.uploads[0].hasFile); assert.ok(state.uploads[0].bytes > 1000); });
check('建了 1 篇草稿', () => assert.equal(state.drafts.length, 1));
check('标题/作者/摘要字段正确', () => {
  const d = state.drafts[0];
  assert.equal(d.title0, article.title);
  assert.equal(d.author0, '测试作者');
  assert.ok(d.digest0.startsWith('样式、图片'));
});
check('正文里的图片换成了微信图床地址', () => {
  const c = state.drafts[0].content0;
  assert.ok(c.includes('https://mmbiz.qpic.cn/mock/up1.jpg'), '没有替换成 cdn_url');
  assert.ok(!/data:image/.test(c), '还残留 data URI');
});
check('封面字段有值（cdn_url0 / 235 / 1:1）', () => {
  const d = state.drafts[0];
  assert.ok(d.cdn_url0 && d.cdn_url0.includes('mmbiz.qpic.cn'), '封面为空');
  assert.equal(d.cdn_url0, d.cdn_235_1_url0);
  assert.equal(d.cdn_url0, d.cdn_1_1_url0);
});
check('正文长度在 2 万以内', () => assert.ok(state.drafts[0].content0.length < 20000, String(state.drafts[0].content0.length)));
check('draftUrl 指向可打开的草稿页', () => {
  const u = api.draftUrl(1001);
  assert.ok(u.includes('appmsgid=1001') && u.includes('token=TOKEN123'), u);
});
check('runMp 返回 appMsgId', () => assert.ok(out.results[0].appMsgId === 1001));

console.log('\n\x1b[1m错误码要说人话\x1b[0m');
fail = { ret: 64702, msg: 'title too long' };
await assert.rejects(
  () => api.createDraft({ title: 'x', content: 'y' }),
  (err) => { check('64702 → 提示 64 字上限', () => assert.ok(err.message.includes('64 字'), err.message)); return true; },
);
fail = { ret: 64513, msg: 'need cover' };
await assert.rejects(
  () => api.createDraft({ title: 'x', content: 'y' }),
  (err) => { check('64513 → 提示必须选封面', () => assert.ok(err.message.includes('封面'), err.message)); return true; },
);
fail = { ret: 200003, msg: 'login expired' };
await assert.rejects(
  () => api.createDraft({ title: 'x', content: 'y' }),
  (err) => { check('200003 → 提示重新扫码', () => assert.ok(err.message.includes('登录态'), err.message)); return true; },
);
fail = null;

server.close();
fs.rmSync(TMP, { recursive: true, force: true });
const okCount = results.filter(Boolean).length;
console.log(`${okCount === results.length ? '\x1b[32m' : '\x1b[31m'}${okCount}/${results.length} 通过\x1b[0m`);
process.exit(okCount === results.length ? 0 : 1);
