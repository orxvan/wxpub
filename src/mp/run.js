import fs from 'node:fs';
import path from 'node:path';
import { launchPersistent, goHome, waitForLogin, findToken, readCommonData, MP_HOME } from './browser.js';
import { MpWebApi } from './webapi.js';
import {
  findBody, fillTitle, fillAuthor, fillDigest, writeClipboard, pasteInto, injectHtml,
  bodyHasContent, readBodyLength, clickSave, openEditor, waitReady, probe,
} from './editor.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const C = { reset: '\x1b[0m', bold: '\x1b[1m', dim: '\x1b[2m', green: '\x1b[32m', yellow: '\x1b[33m', red: '\x1b[31m', cyan: '\x1b[36m' };

function plainOf(html) {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|section|h[1-6]|div|li|blockquote|figure)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function grantClipboard(browser, url) {
  let origin;
  try { origin = new URL(url).origin; } catch { return null; }
  const ctx = browser.defaultBrowserContext();
  for (const perms of [['clipboard-read', 'clipboard-write', 'clipboard-sanitized-write'], ['clipboard-read', 'clipboard-write']]) {
    try { await ctx.overridePermissions(origin, perms); return perms.join(','); } catch { /* 老版本不认 */ }
  }
  return null;
}

/** 拿到登录态 + token + cookie，组装出网页内部接口客户端 */
export async function openSession(opts = {}) {
  const { browser, page } = await launchPersistent({ profileDir: opts.profile, chrome: opts.chrome, headless: opts.headless });
  try {
    await goHome(page);
    const ok = await waitForLogin(page, { timeoutMs: opts.loginTimeout ?? 300000, say: opts.say || (() => {}) });
    if (!ok) throw new Error('等登录超时。重跑一次，在浏览器里扫码后再执行。');
    const cd = await readCommonData(page);
    if (!cd || !cd.token) {
      throw new Error('已经登录，但页面上没取到 token（window.wx.commonData）。可能是后台改结构了，跑 wxpub mp --probe 看看。');
    }
    const cookies = await page.cookies();
    const api = new MpWebApi({
      base: opts.apiBase || MP_HOME, cookies, token: cd.token,
      ticket: cd.ticket, userName: cd.userName, svrTime: cd.svrTime,
    });
    return { browser, page, api, commonData: cd };
  } catch (err) {
    await browser.close().catch(() => {});
    throw err;
  }
}

/** 复用已登录页面的 cookie/token 造接口客户端（上传图片要用） */
async function buildApi(page, opts) {
  const cd = await readCommonData(page);
  if (!cd || !cd.token) return null;
  const cookies = await page.cookies();
  return new MpWebApi({
    base: opts.apiBase || MP_HOME, cookies, token: cd.token,
    ticket: cd.ticket, userName: cd.userName, svrTime: cd.svrTime,
  });
}

/** 先把正文里的 data URI 换成微信图床地址；失败就返回原样（退回让编辑器自己传） */
async function preUploadImages(api, art, content, log) {
  if (!api || !art.images || !art.images.length) return content;
  let out = content;
  const done = new Map();
  for (const img of art.images) {
    if (!img.file || !img.dataUri) continue;
    let info = done.get(img.sha);
    if (!info) {
      info = await api.uploadImage(fs.readFileSync(img.file), path.basename(img.file), img.mime);
      done.set(img.sha, info);
    }
    out = out.split(img.dataUri).join(info.url);
  }
  log(`  图片已先传到微信图床（${done.size} 张）`);
  return out;
}

async function runApi(articles, opts, log) {
  const results = [];
  if (opts.dryRun && !opts.api) {
    // 不登录也能预览将要提交的东西
    log(`${C.yellow}（dry-run：没有登录，也没有调用后台）${C.reset}`);
    for (const art of articles) {
      const chars = art.content.replace(/data:[^"]{100,}/g, '<<mmbiz-url>>').length;
      log(`  «${art.title}»`);
      log(`    ${C.dim}正文约 ${chars} 字符 · ${art.images.length} 图 · 摘要 ${[...(art.digest || '')].length} 字${C.reset}`);
    }
    return { ok: true, dryRun: true, results, text: '' };
  }

  let session = null;
  const api = opts.api || (session = await openSession({ ...opts, say: log })).api;
  try {
    for (const [i, art] of articles.entries()) {
      log('');
      log(`${C.bold}[${i + 1}/${articles.length}] ${art.title}${C.reset}`);
      let content = art.content;
      const uploaded = new Map();
      let cover = null;
      let idx = 0;
      for (const img of art.images) {
        idx += 1;
        if (!img.file) continue;
        let info = uploaded.get(img.sha);
        if (!info) {
          info = await api.uploadImage(fs.readFileSync(img.file), path.basename(img.file), img.mime);
          uploaded.set(img.sha, info);
          log(`  图片 ${idx}/${art.images.length} → ${info.url.slice(0, 52)}…`);
        }
        if (img.dataUri) content = content.split(img.dataUri).join(info.url);
        if (!cover && (img.naturalWidth || img.cssWidth) >= 300) cover = info;
      }
      if (opts.cover && !cover) {
        const p = path.resolve(opts.cover);
        cover = await api.uploadImage(fs.readFileSync(p), path.basename(p));
        log(`  封面 → ${cover.url.slice(0, 52)}…`);
      }
      if (/data:image\//.test(content)) {
        throw new Error('还有图片没换成微信图床地址，微信会显示不出来');
      }
      const appMsgId = await api.createDraft({
        title: art.title,
        author: art.author || '',
        digest: art.digest || '',
        content,
        sourceUrl: opts.source || '',
        coverUrl: cover ? cover.url : '',
        showCover: '0',
      });
      const link = api.draftUrl(appMsgId);
      log(`  ${C.green}✓${C.reset} 草稿已建：appMsgId ${appMsgId}`);
      log(`  ${C.dim}${link}${C.reset}`);
      results.push({ title: art.title, ok: true, appMsgId, link, chars: content.length });
      await sleep(400);
    }
    return { ok: true, results, text: '' };
  } finally {
    if (session) {
      if (opts.openDraft && results.length) {
        await session.page.goto(results[0].link, { waitUntil: 'domcontentloaded' }).catch(() => {});
        log(`${C.dim}已在浏览器里打开第一篇草稿，检查完关掉浏览器即可${C.reset}`);
        await new Promise((resolve) => {
          const t = setTimeout(resolve, 1000 * 60 * 20);
          session.browser.on('disconnected', () => { clearTimeout(t); resolve(); });
        });
      }
      await session.browser.close().catch(() => {});
    }
  }
}

async function runEditor(articles, opts, log) {
  const { browser, page } = await launchPersistent({ profileDir: opts.profile, chrome: opts.chrome, headless: opts.headless });
  const results = [];
  let leaveOpen = false;
  const localEditor = !!opts.editorUrl;
  try {
    if (localEditor) log(`${C.dim}本地编辑页模式：${opts.editorUrl}${C.reset}`);
    else {
      log(`${C.dim}打开公众号后台…${C.reset}`);
      await goHome(page);
      const ok = await waitForLogin(page, { timeoutMs: opts.loginTimeout ?? 300000, say: log });
      if (!ok) throw new Error('等登录超时。请重跑，或在浏览器里完成扫码后再执行。');
    }
    const perms = await grantClipboard(browser, opts.editorUrl || MP_HOME);
    if (!perms) log(`${C.yellow}!${C.reset} 没能授予剪贴板权限，粘贴可能失败`);
    const token = localEditor ? '' : await findToken(page);
    const api = localEditor ? null : await buildApi(page, opts).catch(() => null);

    await openEditor(page, { token, editorUrl: opts.editorUrl });
    const ready = await waitReady(page);
    if (!ready) {
      leaveOpen = true;
      throw new Error('没等到编辑器加载。可能是改版了，跑 wxpub mp --probe 把结构抓回来。');
    }
    for (const [i, art] of articles.entries()) {
      log('');
      log(`${C.bold}[${i + 1}/${articles.length}] ${art.title}${C.reset}`);
      const titleSel = await fillTitle(page, art.title);
      log(titleSel ? `  标题 ✓` : `  ${C.yellow}!${C.reset} 没找到标题输入框`);
      const body = await findBody(page);
      let pasted = false, bodyChars = 0, bodyImgs = 0;
      if (body) {
        let content = art.content;
        try { content = await preUploadImages(api, art, content, log); }
        catch (err) { log(`  ${C.yellow}!${C.reset} 预上传图片失败（${err.message.slice(0, 40)}），改让编辑器自己传`); }

        // 主路：合成 paste 事件（公众号编辑器是 ProseMirror，会自己处理）
        await injectHtml(page, body.handle, content);
        await sleep(900);
        let has = await bodyHasContent(body.handle);
        let how = '合成粘贴';
        if (!has) {
          // 兜底：系统剪贴板 + 真实粘贴
          const wrote = await writeClipboard(page, content, plainOf(content));
          if (wrote === 'ok') {
            await pasteInto(page, body.handle);
            await sleep(1200);
            has = await bodyHasContent(body.handle);
            how = '系统剪贴板';
          } else {
            log(`  ${C.yellow}!${C.reset} 剪贴板写入失败：${wrote}`);
          }
        }
        const info = await readBodyLength(body.handle);
        bodyChars = info.chars; bodyImgs = info.imgs;
        pasted = has;
        log(pasted ? `  正文 ✓ ${bodyChars} 字 · ${bodyImgs} 张图 ${C.dim}（${how}）${C.reset}` : `  ${C.red}✗${C.reset} 正文还是空的`);
      } else {
        log(`  ${C.red}✗${C.reset} 没找到正文编辑区`);
      }
      const authorSel = await fillAuthor(page, art.author);
      if (art.author) log(authorSel ? `  作者 ✓` : `  ${C.yellow}!${C.reset} 没找到作者输入框`);
      const digestSel = await fillDigest(page, art.digest);
      if (art.digest) log(digestSel ? `  摘要 ✓` : `  ${C.yellow}!${C.reset} 没找到摘要输入框`);
      if (opts.manual || opts.dryRun) {
        leaveOpen = true;
        results.push({ title: art.title, ok: pasted, manual: opts.manual, dryRun: opts.dryRun, bodyChars });
        log(opts.manual ? '  人工接管：检查后手动点保存' : '  dry-run：不点保存');
        break;
      }
      const saved = await clickSave(page);
      if (!saved.ok) { log(`  ${C.red}✗${C.reset} 保存失败：${saved.reason}`); results.push({ title: art.title, ok: false, reason: saved.reason }); continue; }
      await sleep(2500);
      log(`  ${C.green}✓${C.reset} 已点保存为草稿`);
      results.push({ title: art.title, ok: pasted, bodyChars, bodyImgs, saved: true });
      if (i < articles.length - 1) {
        await openEditor(page, { token, editorUrl: opts.editorUrl });
        await waitReady(page);
      }
    }
    return { ok: true, results, text: '' };
  } finally {
    if (leaveOpen && opts.keepOpen !== false) {
      log(`${C.dim}浏览器保持打开（关掉窗口脚本退出）${C.reset}`);
      await new Promise((resolve) => {
        const t = setTimeout(resolve, 1000 * 60 * 30);
        browser.on('disconnected', () => { clearTimeout(t); resolve(); });
      });
    } else {
      await browser.close().catch(() => {});
    }
  }
}

export async function runMp(articles, opts = {}) {
  const lines = [];
  const log = (s = '') => { lines.push(s); if (opts.echo !== false) console.log(s); };

  if (opts.probe) {
    const { browser, page } = await launchPersistent({ profileDir: opts.profile, chrome: opts.chrome });
    try {
      if (!opts.editorUrl) {
        await goHome(page);
        await waitForLogin(page, { timeoutMs: opts.loginTimeout ?? 300000, say: log });
      }
      await openEditor(page, { token: opts.editorUrl ? '' : await findToken(page), editorUrl: opts.editorUrl });
      await waitReady(page).catch(() => false);
      await sleep(1500);
      const dump = await probe(page);
      const file = path.resolve(opts.probeFile || 'mp-probe.json');
      fs.writeFileSync(file, JSON.stringify(dump, null, 2));
      log(`${C.green}✓${C.reset} 已把编辑器结构写到 ${file}`);
      for (const f of dump) log(`  ${C.dim}${f.frame}${C.reset}  ${f.rows.length} 个元素`);
      return { ok: true, probe: dump, file, text: lines.join('\n') };
    } finally {
      await browser.close().catch(() => {});
    }
  }

  const mode = opts.editor ? 'editor' : 'api';
  const out = mode === 'editor' ? await runEditor(articles, opts, log) : await runApi(articles, opts, log);

  if (!out.dryRun && out.results) {
    const okCount = out.results.filter((r) => r.ok).length;
    log('');
    log(`${okCount === out.results.length ? C.green : C.yellow}${okCount}/${out.results.length} 篇完成${C.reset}`);
    if (mode === 'api') log(`${C.dim}去 公众平台 → 内容与互动 → 草稿箱 检查后再发表${C.reset}`);
  }
  return { ...out, text: lines.join('\n') };
}
