// 公众号图文编辑器的操作层。
// 微信后台的 DOM 会改版，所以每一步都是「多套选择器 + 文案兜底」，找不到就报清楚，
// 绝不假装成功——最差情况也能把内容塞进剪贴板、把编辑器打开，让人按一下 ⌘V。

export const EDITOR_URL = (token) =>
  `https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit_v2&action=edit&isNew=1&type=77&createType=0&token=${token}&lang=zh_CN&timestamp=${Date.now()}`;

const TITLE_SELS = ['textarea#title', '#title', 'div.ProseMirror[data-placeholder="请在这里输入标题"]',
  'input#title', '.ww_editor_title textarea', 'textarea[placeholder*="标题"]', 'input[placeholder*="标题"]'];
const AUTHOR_SELS = ['#author', 'input#author', 'input[placeholder*="作者"]'];
const DIGEST_SELS = ['#js_description', 'textarea#js_description', 'textarea[placeholder*="摘要"]',
  '.js_desc textarea', 'textarea[placeholder*="简介"]'];
const BODY_SELS = ['div.ProseMirror[contenteditable="true"]', '#ueditor_0', '.ProseMirror',
  '#js_editor', '.ww_editor__body', '[contenteditable="true"]'];
const BODY_PLACEHOLDER = '从这里开始写正文';
const SAVE_SELECTOR = '#js_submit button';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function waitReady(page, ms = 30000) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (await hasBodyEditor(page)) return true;
    await sleep(500);
  }
  return false;
}

async function hasBodyEditor(page) {
  for (const frame of page.frames()) {
    const ok = await frame.evaluate((sels) => {
      for (const s of sels) {
        const el = document.querySelector(s);
        if (el && el.getBoundingClientRect().width > 120) return true;
      }
      return false;
    }, BODY_SELS).catch(() => false);
    if (ok) return true;
  }
  return false;
}

/** 正文编辑区可能在 iframe 里，逐个 frame 找 */
export async function findBody(page) {
  let best = null;
  for (const frame of page.frames()) {
    const info = await frame.evaluate((sels) => {
      const cands = [];
      for (const s of sels) for (const el of document.querySelectorAll(s)) cands.push(el);
      let pick = null, area = 0;
      for (const el of cands) {
        const r = el.getBoundingClientRect();
        let a = r.width * r.height;
        // 带「从这里开始写正文」占位的那一个，基本就是正文区
        if ((el.textContent || '').includes('从这里开始写正文')) a += 1e6;
        if (a > area) { area = a; pick = el; }
      }
      if (!pick) return null;
      pick.setAttribute('data-wxpub-body', '1');
      return { area, tag: pick.tagName.toLowerCase(), cls: pick.className && String(pick.className).slice(0, 60) };
    }, BODY_SELS).catch(() => null);
    if (info && info.area > 10000 && (!best || info.area > best.area)) best = { frame, ...info };
  }
  if (!best) return null;
  const handle = await best.frame.$('[data-wxpub-body="1"]').catch(() => null);
  if (handle) await handle.evaluate((el) => el.removeAttribute('data-wxpub-body'));
  return handle ? { ...best, handle } : null;
}

/** 按文案找元素（后台按钮没有稳定 id，只能按文字找） */
export async function findByText(page, texts, { frames = true } = {}) {
  const list = frames ? page.frames() : [page.mainFrame()];
  for (const frame of list) {
    const handle = await frame.evaluateHandle((txts) => {
      const norm = (s) => (s || '').replace(/\s+/g, '');
      const all = [...document.querySelectorAll('button, a, div, span, li, input[type=button], input[type=submit]')];
      const hits = all.filter((el) => {
        const t = norm(el.innerText || el.value || '');
        return t && txts.some((x) => t === norm(x));
      });
      if (!hits.length) return null;
      const depth = (el) => { let d = 0, n = el; while (n.parentElement) { d += 1; n = n.parentElement; } return d; };
      // 同样的文案往往同时出现在按钮和它的外层容器上：优先真按钮，其次取最内层，
      // 否则会点到不会响应点击的 div 上（这条踩过）
      const inter = (el) => (/^(BUTTON|A)$/.test(el.tagName) || /^(button|submit)$/.test(el.type || '') ? 1 : 0);
      hits.sort((a, b) => (inter(b) - inter(a)) || (depth(b) - depth(a)) || ((a.innerText || '').length - (b.innerText || '').length));
      return hits[0];
    }, texts).catch(() => null);
    const el = handle && handle.asElement();
    if (el) return el;
  }
  return null;
}

async function fillInput(frame, selectors, value, { label }) {
  for (const sel of selectors) {
    const el = await frame.$(sel).catch(() => null);
    if (!el) continue;
    const visible = await el.evaluate((n) => {
      const r = n.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }).catch(() => false);
    if (!visible) continue;
    await el.click({ clickCount: 3 }).catch(() => {});
    await el.evaluate((n) => { n.value = ''; }).catch(() => {});
    await el.type(value, { delay: 8 }).catch(async () => {
      await el.evaluate((n, v) => { n.value = v; n.dispatchEvent(new Event('input', { bubbles: true })); }, value);
    });
    return sel;
  }
  return null;
}

export async function fillTitle(page, title) {
  for (const frame of page.frames()) {
    const hit = await fillInput(frame, TITLE_SELS, title, { label: '标题' });
    if (hit) return hit;
  }
  return null;
}

export async function fillAuthor(page, author) {
  if (!author) return null;
  for (const frame of page.frames()) {
    const hit = await fillInput(frame, AUTHOR_SELS, author, { label: '作者' });
    if (hit) return hit;
  }
  return null;
}

export async function fillDigest(page, digest) {
  if (!digest) return null;
  for (const frame of page.frames()) {
    const hit = await fillInput(frame, DIGEST_SELS, digest, { label: '摘要' });
    if (hit) return hit;
  }
  return null;
}

/** 把 HTML 写进系统剪贴板（富文本），返回是否成功 */
export async function writeClipboard(page, html, plain) {
  return page.evaluate(async ({ html, plain }) => {
    try {
      if (!navigator.clipboard || !window.ClipboardItem) return 'no-api';
      await navigator.clipboard.write([new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([plain], { type: 'text/plain' }),
      })]);
      return 'ok';
    } catch (e) { return 'error: ' + e.message; }
  }, { html, plain }).catch((e) => 'error: ' + e.message);
}

/**
 * 注入 HTML 的两条路：
 *  A. 合成 paste 事件（data 里面塞 DataTransfer）—— 公众号编辑器是 ProseMirror，
 *     它自己处理 paste 事件，所以这条路能通，且不依赖系统剪贴板。（主路）
 *  B. CDP 触发真实粘贴（commands:['paste']）—— 需要系统剪贴板权限。（兜底）
 * 先试 A，正文没进来再试 B。
 */
export async function injectHtml(page, handle, html) {
  const fired = await handle.evaluate((el, h) => {
    try {
      const ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: new DataTransfer() });
      ev.clipboardData.setData('text/html', h);
      ev.clipboardData.setData('text/plain', h.replace(/<[^>]+>/g, ''));
      el.focus();
      el.dispatchEvent(ev);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    } catch (e) { return String(e.message || e); }
  }, html).catch((e) => String(e.message));
  if (fired !== true) return { ok: false, method: 'synthetic', error: fired };
  return { ok: true, method: 'synthetic' };
}

/** 编辑器里是不是已经有内容了 */
export async function bodyHasContent(handle) {
  return handle.evaluate((el) => {
    const t = (el.innerText || '').replace(/\s+/g, '');
    if (t.includes('从这里开始写正文')) return false;   // 还是占位文案 = 没粘进去
    return t.length > 5 || el.querySelectorAll('img').length > 0;
  }).catch(() => false);
}

/** 兜底：系统剪贴板 + 真实粘贴 */
export async function pasteInto(page, handle) {
  await handle.evaluate((el) => { el.focus(); }).catch(() => {});
  await handle.click({ delay: 10 }).catch(() => {});
  const cdp = await page.createCDPSession();
  try {
    const isMac = process.platform === 'darwin';
    const modifiers = isMac ? 4 : 2; // 4=Metal(Cmd) 2=Ctrl
    const native = isMac ? 9 : 0x56;
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'rawKeyDown', modifiers, key: 'v', code: 'KeyV',
      windowsVirtualKeyCode: 86, nativeVirtualKeyCode: native, commands: ['paste'],
    });
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyUp', modifiers, key: 'v', code: 'KeyV',
      windowsVirtualKeyCode: 86, nativeVirtualKeyCode: native,
    });
    return true;
  } finally {
    await cdp.detach().catch(() => {});
  }
}

export async function readBodyLength(handle) {
  return handle.evaluate((el) => {
    const t = el.innerText || el.textContent || '';
    return { chars: t.length, imgs: el.querySelectorAll('img').length };
  }).catch(() => ({ chars: 0, imgs: 0 }));
}

export async function clickSave(page) {
  for (const frame of page.frames()) {
    const byId = await frame.$(SAVE_SELECTOR).catch(() => null);
    if (byId) {
      try { await byId.click(); return { ok: true, via: SAVE_SELECTOR }; } catch { /* 继续按文案找 */ }
    }
  }
  const btn = await findByText(page, ['保存为草稿', '保存', '保存草稿', '存为草稿']);
  if (!btn) return { ok: false, reason: 'button-not-found' };
  try {
    await btn.click();
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: 'click-failed: ' + err.message };
  }
}

/** 打开新建图文页 */
export async function openEditor(page, { token, editorUrl }) {
  if (editorUrl) {
    await page.goto(editorUrl, { waitUntil: 'domcontentloaded', timeout: 40000 });
    return 'url';
  }
  if (token) {
    await page.goto(EDITOR_URL(token), { waitUntil: 'domcontentloaded', timeout: 40000 });
    return 'token-url';
  }
  const btn = await findByText(page, ['图文消息', '图文']);
  if (btn) { await btn.click().catch(() => {}); return 'click'; }
  return null;
}

/** 探针：把编辑器里所有可填/可点元素倒出来，方便改选择器 */
export async function probe(page) {
  const out = [];
  for (const frame of page.frames()) {
    const rows = await frame.evaluate(() => {
      const desc = (el) => ({
        tag: el.tagName.toLowerCase(),
        id: el.id || '',
        cls: String(el.className || '').slice(0, 80),
        placeholder: el.getAttribute('placeholder') || el.getAttribute('data-placeholder') || '',
        type: el.getAttribute('type') || '',
        editable: el.getAttribute('contenteditable') || '',
        w: Math.round(el.getBoundingClientRect().width),
        h: Math.round(el.getBoundingClientRect().height),
        text: (el.innerText || el.value || '').replace(/\s+/g, ' ').slice(0, 40),
      });
      return [...document.querySelectorAll('input, textarea, [contenteditable="true"], button, a')]
        .map(desc).filter((d) => d.w > 0 && d.h > 0);
    }).catch(() => []);
    if (rows.length) out.push({ frame: frame.url().slice(0, 80), rows });
  }
  return out;
}
