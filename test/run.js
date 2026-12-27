import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { convert } from '../src/convert.js';
import { pushArticle } from '../src/wechat/push.js';
import { startMock } from './mock-wechat.js';
import { WeChatClient } from '../src/wechat/client.js';

const results = [];
async function test(name, fn) {
  const t0 = Date.now();
  try { await fn(); results.push({ name, ok: true, ms: Date.now() - t0 }); console.log(`  \x1b[32m✓\x1b[0m ${name} \x1b[2m${Date.now() - t0}ms\x1b[0m`); }
  catch (err) { results.push({ name, ok: false, err }); console.log(`  \x1b[31m✗\x1b[0m ${name}\n      ${err.message.split('\n').join('\n      ')}`); }
}

const FIXTURE = path.resolve('fixtures/demo.html');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wxpub-test-'));

console.log('\n\x1b[1m1. 转换\x1b[0m');
let built;
await test('build 产出 content.html / preview.html / assets', async () => {
  built = await convert(FIXTURE, { out: path.join(TMP, 'a') });
  for (const f of ['content.html', 'preview.html', 'report.json', 'meta.json']) {
    assert.ok(fs.existsSync(path.join(built.outDir, f)), `缺少 ${f}`);
  }
  assert.equal(fs.readdirSync(path.join(built.outDir, 'assets')).length, 1);
});

await test('样式全部内联，微信会剥的东西都不在了', async () => {
  const html = fs.readFileSync(path.join(built.outDir, 'content.html'), 'utf8');
  assert.ok(!/<style[\s>]/i.test(html), '仍残留 <style>');
  assert.ok(!/class=/.test(html), '仍残留 class 属性');
  assert.ok(!/<script/i.test(html), '仍残留 <script>');
  assert.ok(!/var\(--/.test(html), 'CSS 变量没解析');
  assert.ok(/style="/.test(html), '没有任何内联样式');
  assert.ok(!/@media/.test(html), '仍残留 @media');
});

await test('长度值都带单位（否则微信当非法值丢弃）', async () => {
  const html = fs.readFileSync(path.join(built.outDir, 'content.html'), 'utf8');
  const bad = [...html.matchAll(/(?:margin|padding|border-radius|width|font-size|letter-spacing):([^;"]+)/g)]
    .filter((m) => /(^|\s)\d*\.?\d+(\s|$)/.test(m[1].replace(/px/g, 'px ')) && !/px|%|em|auto|100%/.test(m[1]));
  assert.equal(bad.length, 0, '裸数值：' + bad.slice(0, 3).map((m) => m[0]).join(' | '));
});

await test('标题/摘要取对了，全角空格没被吞', async () => {
  const html = fs.readFileSync(path.join(built.outDir, 'content.html'), 'utf8');
  assert.equal(built.meta.title, '把网页搬进公众号，真正难的是哪三件事');
  assert.ok(built.meta.digest.startsWith('样式、图片、行内语义'), built.meta.digest);
  assert.ok(html.includes('摘要</b>　'), '摘要后的全角空格丢了');
});

await test('预览壳（.kicker/.hint）被剥离', async () => {
  const html = fs.readFileSync(path.join(built.outDir, 'content.html'), 'utf8');
  assert.ok(!html.includes('公众号排版效果'), '.kicker 没剥掉');
  assert.ok(!html.includes('可直接复制进公众号编辑器'), '.hint 没剥掉');
  assert.ok(built.report.root.unwrapped === true, '没识别成预览壳');
});

await test('图片抽成真实文件并被载荷内联', async () => {
  const html = fs.readFileSync(path.join(built.outDir, 'content.html'), 'utf8');
  const img = built.images[0];
  assert.ok(img.file && fs.existsSync(img.file));
  const buf = fs.readFileSync(img.file);
  assert.equal(buf[0], 0xff); assert.equal(buf[1], 0xd8, '不是 JPEG');
  assert.ok(html.includes('data:image/jpeg;base64,'), '载荷里没有内联图');
  assert.ok(/width:100%/.test(html), '图片没有设成自适应宽度');
});

await test('载荷在上传后估算值远低于 2 万字符上限', async () => {
  assert.ok(built.report.limits.contentCharsAfterUpload < 12000, String(built.report.limits.contentCharsAfterUpload));
  assert.equal(built.report.limits.issues.filter((i) => i.level === 'error').length, 0);
});

console.log('\n\x1b[1m2. 推送（对 mock 微信后端）\x1b[0m');
process.env.WXPUB_APPID = 'wxmockappid0000001';
process.env.WXPUB_SECRET = 'mocksecret';
const mock = await startMock();

await test('push 上传图片 → 建草稿，字段完整', async () => {
  built = await convert(FIXTURE, { out: path.join(TMP, 'b') });
  const out = await pushArticle(built, { apiBase: mock.base });
  assert.ok(out.mediaId === 'DRAFT_1', 'media_id 不对：' + out.mediaId);

  assert.equal(mock.state.uploads.length, 1, '图片应该只传一次（按内容哈希去重）');
  assert.equal(mock.state.uploads[0].isMultipart, true);
  assert.equal(mock.state.uploads[0].hasField, true);
  assert.equal(mock.state.materials.length, 1, '封面应该走永久素材');

  const art = mock.state.drafts[0].articles[0];
  assert.equal(art.title, '把网页搬进公众号，真正难的是哪三件事');
  assert.ok(art.digest.startsWith('样式、图片'));
  assert.equal(art.thumb_media_id, 'PERM_MEDIA_1');
  assert.ok(art.content.includes('https://mmbiz.qpic.cn/mock/img01.jpg'), '正文图没换成微信图床');
  assert.ok(!/data:image/.test(art.content), '正文仍含 data URI');
  assert.ok(art.content.length < 20000, '正文超长：' + art.content.length);
  assert.ok(!/class=/.test(art.content));
  assert.equal(art.need_open_comment, 0);
});

await test('token 缓存命中，不重复换 token', async () => {
  const tokenCalls = mock.state.calls.filter((c) => c.path === '/cgi-bin/token').length;
  assert.ok(tokenCalls >= 1);
  const client = new WeChatClient({ appid: process.env.WXPUB_APPID, secret: 'x', apiBase: mock.base });
  await client.token();
  const after = mock.state.calls.filter((c) => c.path === '/cgi-bin/token').length;
  assert.equal(after, tokenCalls, '缓存没生效，又换了一次 token');
});

await test('重复图片只上传一次', async () => {
  const before = mock.state.uploads.length;
  const again = await convert(FIXTURE, { out: path.join(TMP, 'c') });
  await pushArticle(again, { apiBase: mock.base });
  assert.equal(mock.state.uploads.length - before, 1, '相同图片被重复上传');
});

console.log('\n\x1b[1m3. 错误要说人话\x1b[0m');
await test('IP 白名单错误 → 提示去加白名单', async () => {
  const bad = await startMock({ fail: { errcode: 40164, errmsg: 'invalid ip 1.2.3.4, not in whitelist' } });
  try {
    await pushArticle(await convert(FIXTURE, { out: path.join(TMP, 'd') }), { apiBase: bad.base });
    assert.fail('应该抛错');
  } catch (err) {
    assert.ok(err.message.includes('白名单'), err.message);
    assert.ok(err.message.includes('1.2.3.4'), '没把微信返回的 IP 带出来');
  } finally { await bad.close(); }
});

await test('未认证号 48001 → 指路剪贴板', async () => {
  const bad = await startMock({ fail: { errcode: 48001, errmsg: 'api unauthorized' } });
  try {
    await pushArticle(await convert(FIXTURE, { out: path.join(TMP, 'e') }), { apiBase: bad.base });
    assert.fail('应该抛错');
  } catch (err) {
    assert.ok(err.message.includes('wxpub preview'), err.message);
  } finally { await bad.close(); }
});

await test('没有凭据时不发请求，直接给出配置指引', async () => {
  const saved = [process.env.WXPUB_APPID, process.env.WXPUB_SECRET];
  delete process.env.WXPUB_APPID; delete process.env.WXPUB_SECRET;
  const home = process.env.HOME;
  process.env.HOME = fs.mkdtempSync(path.join(TMP, 'home-'));
  try {
    await pushArticle(built, { apiBase: mock.base });
    assert.fail('应该抛错');
  } catch (err) {
    assert.ok(err.message.includes('还没有配置公众号凭据'), err.message);
  } finally {
    process.env.WXPUB_APPID = saved[0]; process.env.WXPUB_SECRET = saved[1];
    process.env.HOME = home;
  }
});

console.log('\n\x1b[1m4. 结构更复杂的页面（外链 CSS / 伪元素 / 表格 / flex / svg）\x1b[0m');
const generic = await convert(path.resolve('fixtures/generic.html'), { out: path.join(TMP, 'g') });
const ghtml = fs.readFileSync(path.join(generic.outDir, 'content.html'), 'utf8');

await test('外部 CSS 里的规则也被内联了', async () => {
  assert.ok(ghtml.includes('border-left:4px solid #05a'), 'blockquote 的竖线没进来');
  assert.ok(ghtml.includes('border-collapse:collapse'), '表格没合边框');
  assert.ok(ghtml.includes('display:flex') && ghtml.includes('gap:16px'), 'flex 卡片没保留');
});

await test('::before 伪元素被物化成 span', async () => {
  assert.ok(/>› <\/span>/.test(ghtml), '伪元素内容丢了');
});

await test('svg / iframe / script 全部剔除', async () => {
  assert.ok(!/<svg/i.test(ghtml), 'svg 残留');
  assert.ok(!/<iframe/i.test(ghtml), 'iframe 残留');
  assert.ok(!/should be gone/.test(ghtml), 'script 内容残留');
});

await test('媒体查询按 414px 视口生效', async () => {
  assert.ok(/<h1[^>]*font-size:22px/.test(ghtml), 'max-width:480px 那一支没生效');
});

await test('自然撑满父级的块级元素不写死宽度', async () => {
  for (const tag of ['ul', 'blockquote', 'thead']) {
    const m = new RegExp('<' + tag + '([^>]*)>').exec(ghtml);
    if (!m) continue;
    assert.ok(!/width:\d+px/.test(m[1]), `${tag} 被写死了宽度：${m[1].slice(0, 90)}`);
  }
});

await test('外链保留 href', async () => {
  assert.ok(/<a [^>]*href="https:\/\/example.com\/x"/.test(ghtml), 'a 标签的 href 丢了');
});

await mock.close();
try { fs.rmSync(path.join(os.homedir(), '.wxpub', 'tokens.json')); } catch { /* ignore */ }
fs.rmSync(TMP, { recursive: true, force: true });

const failed = results.filter((r) => !r.ok);
console.log(`\n${failed.length ? '\x1b[31m' : '\x1b[32m'}${results.length - failed.length}/${results.length} 通过\x1b[0m`);
process.exit(failed.length ? 1 : 0);
