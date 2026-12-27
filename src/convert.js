import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { withPage } from './chrome.js';
import { toJsonSpec, LIMITS } from './spec.js';
import { extractInPage } from './page/extract.js';
import { renderPreview } from './page/preview.js';
import { buildReport, printReport } from './report.js';

const MIME_EXT = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif',
  'image/webp': 'webp', 'image/svg+xml': 'svg', 'image/bmp': 'bmp',
};

export function mimeOf(buf, fallbackExt) {
  if (buf.length > 3) {
    if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
    if (buf[0] === 0x89 && buf[1] === 0x50) return 'image/png';
    if (buf[0] === 0x47 && buf[1] === 0x49) return 'image/gif';
    if (buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return 'image/webp';
    if (buf[0] === 0x42 && buf[1] === 0x4d) return 'image/bmp';
  }
  if (fallbackExt === 'jpg' || fallbackExt === 'jpeg') return 'image/jpeg';
  if (fallbackExt) return 'image/' + fallbackExt;
  return 'application/octet-stream';
}

export function slugName(input) {
  const base = path.basename(input).replace(/\.html?$/i, '');
  const dir = path.basename(path.dirname(input));
  const raw = base === '预览' || base === 'index' ? dir : base;
  return raw.replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 60) || 'article';
}

/** 等长占位，用来估算上传图片后的真实载荷字符数 */
const URL_STUB = 'https://mmbiz.qpic.cn/mmbiz_jpg/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/0?wx_fmt=jpeg';

async function readImageAsset(src, baseDir, downloadTimeout = 12000) {
  if (src.startsWith('data:')) {
    const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(src);
    if (!m) return null;
    const mime = m[1] || 'application/octet-stream';
    const buf = m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]));
    return { buf, mime, origin: 'inline' };
  }
  if (src.startsWith('file://')) {
    const p = decodeURIComponent(new URL(src).pathname);
    if (!fs.existsSync(p)) return { missing: true, path: p };
    const buf = fs.readFileSync(p);
    return { buf, mime: mimeOf(buf, path.extname(p).slice(1).toLowerCase()), origin: 'file', path: p };
  }
  if (/^https?:/i.test(src)) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), downloadTimeout);
      const res = await fetch(src, { signal: ctrl.signal, headers: { 'user-agent': 'Mozilla/5.0 wxpub' } });
      clearTimeout(timer);
      if (!res.ok) return { missing: true, path: src, reason: 'HTTP ' + res.status };
      const buf = Buffer.from(await res.arrayBuffer());
      return { buf, mime: mimeOf(buf, (src.split('?')[0].split('.').pop() || '').toLowerCase()), origin: 'remote' };
    } catch (err) {
      return { missing: true, path: src, reason: err.message };
    }
  }
  return { missing: true, path: src, reason: '不支持的图片地址' };
}

function extractMeta(page, extract) {
  return page.evaluate((data) => {
    const txt = (el) => ((el && el.innerText) || '').trim();
    const clean = (s) => s.replace(/^(样稿预览|预览|草稿|排版预览)\s*[·|｜:：—-]\s*/i, '').trim();
    const h1 = txt(document.querySelector('h1'));
    let title = h1 || clean(document.title || '');
    if (h1 && h1.length > 64) title = clean(document.title) || h1.slice(0, 64);

    const LABEL = /^(摘\s*要|导\s*语|前\s*言|提\s*要|内容摘要)\s*[:：]?\s*/;
    let digest = '';
    const cands = [...document.querySelectorAll('[class],[data-role]')];
    for (const el of cands) {
      const cls = (el.getAttribute('class') || '') + ' ' + (el.getAttribute('data-role') || '');
      if (/digest|summary|abstract|excerpt|lede|desc/i.test(cls)) {
        const t = txt(el).replace(LABEL, '').trim();
        if (t.length > 8) { digest = t; break; }
      }
    }
    if (!digest) {
      const md = (document.querySelector('meta[name="description"]') || {}).content || '';
      if (md.trim()) digest = md.trim();
    }
    if (!digest) {
      const p = [...document.querySelectorAll('p')].map(txt).find((t) => t.length > 30);
      if (p) digest = p;
    }
    if (digest.length > 120) digest = digest.slice(0, 118) + '…';
    return { title, digest, h1, docTitle: document.title || '' };
  }, extract);
}

export async function convert(input, options = {}) {
  const abs = path.resolve(input);
  if (!fs.existsSync(abs)) throw new Error(`找不到文件：${abs}`);
  const baseDir = path.dirname(abs);
  const outDir = options.out ? path.resolve(options.out) : path.join(baseDir, slugName(abs) + '.wechat');
  const spec = toJsonSpec();

  const extracted = await withPage(abs, options, async (page) => {
    const data = await page.evaluate(extractInPage, {
      spec,
      rootSelector: options.selector || null,
      preset: options.preset || 'auto',
      dropSelectors: options.drop || [],
    });
    const meta = await extractMeta(page, data);
    return { data, meta };
  });

  const { data, meta } = extracted;
  fs.mkdirSync(path.join(outDir, 'assets'), { recursive: true });

  // ---- 图片：落盘成真实文件（给 API 上传用），同时准备 data URI（给粘贴用） ----
  const images = [];
  const bySrc = new Map();
  let idx = 0;
  for (const img of data.images) {
    if (bySrc.has(img.src)) { images.push(bySrc.get(img.src)); continue; }
    const asset = await readImageAsset(img.src, baseDir);
    const rec = { src: img.src, alt: img.alt || '', cssWidth: img.cssWidth, naturalWidth: img.naturalWidth };
    if (asset && asset.buf) {
      idx += 1;
      const ext = MIME_EXT[asset.mime] || 'jpg';
      const name = `img-${String(idx).padStart(2, '0')}.${ext}`;
      fs.writeFileSync(path.join(outDir, 'assets', name), asset.buf);
      rec.file = path.join(outDir, 'assets', name);
      rec.fileName = name;
      rec.mime = asset.mime;
      rec.bytes = asset.buf.length;
      rec.dataUri = `data:${asset.mime};base64,${asset.buf.toString('base64')}`;
      rec.origin = asset.origin;
      rec.sha = crypto.createHash('sha1').update(asset.buf).digest('hex').slice(0, 12);
    } else {
      rec.missing = true;
      rec.reason = (asset && asset.reason) || '读取失败';
      rec.dataUri = img.src;
    }
    bySrc.set(img.src, rec);
    images.push(rec);
  }

  // ---- 生成粘贴版载荷：图片内联 data URI ----
  let content = data.html;
  for (const rec of images) {
    if (rec.dataUri && rec.src !== rec.dataUri) content = content.split(rec.src).join(rec.dataUri);
  }
  const contentAfterUpload = images.reduce((acc, rec) => {
    if (!rec.dataUri || !rec.dataUri.startsWith('data:')) return acc;
    return acc.split(rec.dataUri).join(URL_STUB);
  }, content);

  const limits = checkLimits({ title: meta.title, digest: meta.digest, content, contentAfterUpload });

  fs.writeFileSync(path.join(outDir, 'content.html'), content, 'utf8');
  fs.writeFileSync(path.join(outDir, 'meta.json'), JSON.stringify({
    title: meta.title, digest: meta.digest, author: options.author || '',
    source: abs, builtAt: new Date().toISOString(),
    images: images.map(({ src, file, fileName, mime, bytes, missing, reason }) => ({ src: src.slice(0, 120), file, fileName, mime, bytes, missing, reason })),
  }, null, 2));

  const report = buildReport({ input: abs, outDir, data, meta, images, limits, content, contentAfterUpload });
  fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(outDir, 'preview.html'), renderPreview({ content, meta, data, report }), 'utf8');

  return { outDir, report, content, images, meta, html: data.html };
}

function checkLimits({ title, digest, content, contentAfterUpload }) {
  const L = LIMITS;
  const issues = [];
  const tc = [...title].length;
  const dc = [...digest].length;
  if (tc > L.titleChars) issues.push({ level: 'warn', msg: `标题 ${tc} 字，超过微信 ${L.titleChars} 字上限，会被截断` });
  if (dc > L.digestChars) issues.push({ level: 'warn', msg: `摘要 ${dc} 字，超过 ${L.digestChars} 字，草稿箱会截断` });
  if (contentAfterUpload.length > L.contentChars) {
    issues.push({ level: 'error', msg: `正文载荷约 ${contentAfterUpload.length} 字符，超过 draft/add 的 ${L.contentChars} 上限，需拆篇` });
  } else if (contentAfterUpload.length > L.contentChars * 0.85) {
    issues.push({ level: 'warn', msg: `正文载荷约 ${contentAfterUpload.length} 字符，接近 ${L.contentChars} 上限` });
  }
  return {
    titleChars: tc, digestChars: dc,
    contentChars: content.length,
    contentCharsAfterUpload: contentAfterUpload.length,
    contentBytes: Buffer.byteLength(content, 'utf8'),
    issues,
  };
}

export { printReport };
