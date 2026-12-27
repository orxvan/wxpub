import fs from 'node:fs';
import path from 'node:path';
import { WeChatClient, WeChatError } from './client.js';
import { requireCredentials, loadConfig } from '../config.js';
import { LIMITS } from '../spec.js';

const C = {
  reset: '\x1b[0m', bold: '\x1b[1m', dim: '\x1b[2m',
  green: '\x1b[32m', yellow: '\x1b[33m', red: '\x1b[31m', cyan: '\x1b[36m',
};

function pickCover(images, flags) {
  if (flags.thumb) return null;
  const usable = images.filter((i) => i.file);
  if (!usable.length) return null;
  const wide = usable.find((i) => (i.naturalWidth || 0) >= 600 || i.cssWidth >= 300);
  return wide || usable[0];
}

export async function pushArticle(res, flags = {}) {
  const cfg = loadConfig();
  const title = String(flags.title || res.meta.title || '').trim();
  const digest = String(flags.digest || res.meta.digest || '').trim();
  const author = String(flags.author || cfg.author || '').trim();
  const issues = [];

  if (!title) throw new Error('标题是空的：用 --title 指定，或确认 HTML 里有 <h1>/<title>');
  if ([...title].length > LIMITS.titleChars) throw new Error(`标题 ${[...title].length} 字，超过微信 64 字上限`);
  if ([...digest].length > LIMITS.digestChars) {
    issues.push(`摘要 ${[...digest].length} 字，超过 120 字，已截断`);
  }
  const finalDigest = [...digest].slice(0, LIMITS.digestChars).join('');

  const cover = pickCover(res.images, flags);
  const lines = [];
  const say = (s = '') => lines.push(s);

  if (flags.dryRun) {
    const payload = {
      articles: [{
        title, author, digest: finalDigest,
        content: res.content.replace(/data:[^"]{100,}/g, '<<uploaded-url>>'),
        content_source_url: flags.source || cfg.defaultSource || '',
        thumb_media_id: flags.thumb || '<<uploaded-cover-media-id>>',
      }],
    };
    const file = path.join(res.outDir, 'draft-payload.json');
    fs.writeFileSync(file, JSON.stringify(payload, null, 2));
    // 估算真实提交长度：把每张 data URI 换成 mmbiz 直链的量级
    const est = res.images.reduce((acc, i) => (i.dataUri && i.dataUri.startsWith('data:')
      ? acc.split(i.dataUri).join('https://mmbiz.qpic.cn/mmbiz_jpg/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/0?wx_fmt=jpeg')
      : acc), res.content);
    say(`${C.yellow}（dry-run，没有调用任何微信接口）${C.reset}`);
    say(`将提交：标题 «${title}» · 作者 «${author || '空'}» · 摘要 ${[...finalDigest].length} 字`);
    say(`正文约 ${est.length} 字符（上传后；上限 ${LIMITS.contentChars}）· ${res.images.filter((i) => i.file).length} 张图待上传`);
    say(`封面 ${flags.cover || cover?.fileName || flags.thumb || '未定'}`);
    if (est.length > LIMITS.contentChars) say(`${C.red}✗ 超过上限，真推会被微信拒绝${C.reset}`);
    say(`载荷已写到 ${file}`);
    return { ok: true, dryRun: true, text: lines.join('\n') };
  }

  const creds = requireCredentials();
  const client = new WeChatClient({ appid: creds.appid, secret: creds.secret, apiBase: flags.apiBase || cfg.apiBase });
  if (flags.apiBase) client.base = flags.apiBase.replace(/\/$/, '');

  say(`${C.dim}1/4 access_token${C.reset}`);
  await client.token();

  // ---- 图片：正文图走 uploadimg，按内容哈希去重 ----
  say(`${C.dim}2/4 上传正文图片（${res.images.filter((i) => i.file).length} 张）${C.reset}`);
  const bySha = new Map();
  const urlMap = new Map();
  let uploaded = 0;
  for (const img of res.images) {
    if (!img.file) continue;
    let url = bySha.get(img.sha);
    if (!url) {
      const buf = fs.readFileSync(img.file);
      url = await client.uploadContentImage(buf, path.basename(img.file), img.mime);
      bySha.set(img.sha, url);
      uploaded += 1;
    }
    urlMap.set(img.dataUri, url);
  }

  // ---- 封面 ----
  say(`${C.dim}3/4 准备封面${C.reset}`);
  let thumbId = flags.thumb || '';
  if (!thumbId) {
    const coverFile = flags.cover ? path.resolve(flags.cover) : cover && cover.file;
    if (!coverFile || !fs.existsSync(coverFile)) {
      throw new Error(
        '微信草稿必须有封面（thumb_media_id），但正文里没找到可用图片。\n' +
        '  用 --cover 指定一张图片，或加 --thumb <已上传的永久素材 media_id>。'
      );
    }
    const mat = await client.addImageMaterial(fs.readFileSync(coverFile), path.basename(coverFile), imgMime(coverFile));
    thumbId = mat.mediaId;
    say(`  封面 ${path.basename(coverFile)} → ${thumbId.slice(0, 12)}…`);
  }

  // ---- 组装正文 ----
  let content = res.content;
  for (const [from, to] of urlMap) content = content.split(from).join(to);
  if (/data:image\//.test(content)) {
    issues.push('正文里还有未替换的 data URI 图片，微信会显示不出来');
  }
  if (content.length > LIMITS.contentChars) {
    throw new Error(
      `正文 ${content.length} 字符，超过 draft/add 的 ${LIMITS.contentChars} 上限。\n` +
      '  把文章拆成两篇，或用 --preset raw + --drop 去掉冗余容器后再试。'
    );
  }
  fs.writeFileSync(path.join(res.outDir, 'content.push.html'), content, 'utf8');

  // ---- 建草稿 ----
  say(`${C.dim}4/4 建草稿${C.reset}`);
  const article = {
    title,
    author,
    digest: finalDigest,
    content,
    content_source_url: flags.source || cfg.defaultSource || '',
    thumb_media_id: thumbId,
    need_open_comment: flags.comments ? 1 : 0,
    only_fans_can_comment: 0,
  };
  const mediaId = await client.createDraft(article);

  say('');
  say(`${C.green}${C.bold}✓ 已进草稿箱${C.reset}`);
  say(`  标题     ${C.bold}${title}${C.reset}`);
  say(`  media_id ${mediaId}`);
  say(`  正文     ${content.length} 字符 · 图片 ${uploaded} 张已转微信图床`);
  if (issues.length) for (const i of issues) say(`  ${C.yellow}!${C.reset} ${i}`);
  say('');
  say(`  下一步：公众平台 → 内容与互动 → 草稿箱，检查后点「发表」`);
  say(`  ${C.dim}（也可以 wxpub publish --yes 直接发表，但发表后全网可见，慎用）${C.reset}`);

  let publishResult = null;
  if (flags.publish) {
    if (!flags.yes) {
      say('');
      say(`${C.red}拒绝发表：${C.reset}公开发表不可逆，必须显式加 --yes。`);
      return { ok: true, mediaId, text: lines.join('\n'), published: false };
    }
    say('');
    say(`${C.dim}提交发表…${C.reset}`);
    const sub = await client.submitPublish(mediaId);
    const publishId = sub.publish_id;
    say(`  publish_id ${publishId}，等待微信侧完成…`);
    for (let i = 0; i < 12; i += 1) {
      await new Promise((r) => setTimeout(r, 2500));
      const st = await client.publishStatus(publishId);
      if (st.publish_status === 0 || st.publish_status === 1) continue;
      if (st.publish_status === 2) { say(`  ${C.yellow}!${C.reset} 已发表但原创声明失败`); }
      else { say(`  ${C.red}✗${C.reset} 发表未通过，状态 ${st.publish_status}：${st.fail_idx || ''}`); }
      publishResult = st;
      break;
    }
    if (!publishResult) say(`  已提交，微信仍在处理，稍后到后台确认`);
    else if (publishResult.publish_status === 0) say(`${C.green}✓ 已发表${C.reset}`);
  }

  return { ok: true, mediaId, text: lines.join('\n'), published: !!publishResult, publishResult };
}

function imgMime(file) {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.bmp') return 'image/bmp';
  return 'image/jpeg';
}

export { WeChatError };
