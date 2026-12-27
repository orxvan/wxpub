import fs from 'node:fs';
import path from 'node:path';
import { convert, printReport, slugName } from './convert.js';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { loadConfig, saveConfig, CONFIG_HINT } from './config.js';

export function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { positional.push(...argv.slice(i + 1)); break; }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      let key, val;
      if (eq > -1) { key = a.slice(2, eq); val = a.slice(eq + 1); }
      else { key = a.slice(2); val = undefined; }
      key = key.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      if (val === undefined) {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('-')) { val = next; i++; }
        else val = true;
      }
      if (key === 'drop' || key === 'keep') {
        flags[key] = flags[key] || [];
        flags[key].push(val);
      } else flags[key] = val;
    } else positional.push(a);
  }
  return { flags, positional };
}

const HELP = `wxpub — 把本地 HTML 变成公众号正文，并推到草稿箱

用法：
  wxpub build <file.html>            转换并生成预览（不碰微信接口）
  wxpub preview <file.html|目录>     起本地预览页，一键复制正文
  wxpub push <file.html>             上传图片 + 建草稿（需要 AppID/AppSecret）
  wxpub publish <file.html> --yes    草稿 + 直接发表（不可逆，需要发表权限）
  wxpub batch <目录>                 批量转换目录下所有 html
  wxpub compare <file.html>          生成「原图 vs 转换后」对照图，肉眼验收
  wxpub mp <文件|目录|zip>           个人号也能用：开真浏览器替你填进编辑器并存草稿
  wxpub doctor                       自检：Chrome、凭据、接口连通性
  wxpub config [set k=v ...]         查看/设置配置

选项：
  --selector <css>   指定正文根（默认自动识别，够聪明但可覆盖）
  --preset <mode>    auto | preview | raw    preview=剥离手机壳/提示条（默认 auto 识别）
  --drop <css>       额外剔掉的元素，可重复
  --out <dir>        输出目录（batch 时指单篇目录）
  --out-root <dir>   batch 时把每篇输出到 <dir>/<篇名>/
  --title/--digest/--author  覆盖取到的标题、摘要、作者
  --cover <file>     指定封面图（默认取正文第一张图）
  --thumb <media_id> 直接指定已上传的封面 media_id
  --open             生成后自动打开预览
  --verbose          打印详细报告（默认打印简版）

mp 专用：
  --editor           改走「操作编辑器」的老路（默认走网页内部接口，更快更稳）
  --open-draft       建完直接打开草稿页给你看
  --manual           填到正文就不动了，剩下的你点保存（第一次用建议先这样）
  --dry-run          只把内容填进编辑器，不点保存
  --probe            把公众号后台的 DOM 结构抓成 mp-probe.json（改版时用）
  --profile <dir>    浏览器登录态目录，默认 ~/.wxpub/mp-profile
  --login-timeout <s> 等扫码的秒数，默认 300
  --editor-url <url> 指定编辑页地址（调试/自测用）

凭据（环境变量或 ~/.wxpub/config.json）：
  WXPUB_APPID / WXPUB_SECRET
${CONFIG_HINT}`;

export async function main(argv) {
  const { flags, positional } = parseArgs(argv);
  const cmd = positional[0] || (flags.help ? 'help' : 'help');

  if (cmd === 'help' || flags.help) { console.log(HELP); return; }

  if (cmd === 'config') return cmdConfig(positional.slice(1), flags);
  if (cmd === 'doctor') return (await import('./doctor.js')).doctor(flags);

  if (cmd === 'build') {
    const input = requireInput(positional[1]);
    const res = await convert(input, convertOptions(flags));
    emit(res, flags);
    return;
  }

  if (cmd === 'preview') {
    const input = positional[1];
    const { servePreview } = await import('./server.js');
    if (!input) { console.log(HELP); return; }
    if (input.endsWith('.html') || input.endsWith('.htm')) {
      const res = await convert(input, { ...convertOptions(flags), out: flags.out });
      emit(res, flags);
      await servePreview(res.outDir, { open: flags.open !== false });
    } else {
      await servePreview(path.resolve(input), { open: flags.open !== false });
    }
    return;
  }

  if (cmd === 'push' || cmd === 'publish') {
    const input = requireInput(positional[1]);
    const { pushArticle } = await import('./wechat/push.js');
    const res = await convert(input, convertOptions(flags));
    if (flags.verbose) console.log(printReport(res.report));
    const out = await pushArticle(res, { ...flags, publish: cmd === 'publish' });
    console.log(out.text);
    return;
  }

  if (cmd === 'compare') {
    const input = requireInput(positional[1]);
    const { buildCompare } = await import('./compare.js');
    const res = await convert(input, convertOptions(flags));
    const png = await buildCompare({
      htmlPath: path.resolve(input), content: res.content, outDir: res.outDir,
      title: res.meta.title, leftWidth: flags.left ? Number(flags.left) : 414,
      rightWidth: flags.right ? Number(flags.right) : 375,
    });
    console.log(`\n对照图：${png}`);
    const { exec } = await import('node:child_process');
    if (flags.open !== false) exec(`${process.platform === 'darwin' ? 'open' : 'xdg-open'} "${png}"`, () => {});
    return;
  }

  if (cmd === 'mp') {
    const input = requireInput(positional[1]);
    const { runMp } = await import('./mp/run.js');
    const files = collectInputs(input);
    if (!files.length) { console.error('没找到 HTML 文件'); process.exit(2); }
    if (files.length > 1 && flags.title) {
      console.error('多篇一起推时不能对全部用同一个 --title，已忽略');
      delete flags.title;
    }
    console.log(`\n准备 ${files.length} 篇：`);
    const articles = [];
    for (const f of files) {
      const res = await convert(f, convertOptions(flags));
      articles.push({
        file: f,
        title: flags.title || res.meta.title,
        digest: flags.digest || res.meta.digest,
        author: flags.author || loadConfig().author,
        content: res.content,
        outDir: res.outDir,
        images: res.images,
        assets: res.images.filter((i) => i.file).map((i) => i.file),
      });
      console.log(`  ${path.basename(f)}  \x1b[2m${res.report.limits.contentCharsAfterUpload} 字符 · ${res.report.stats.images} 图\x1b[0m`);
    }
    const out = await runMp(articles, {
      profile: typeof flags.profile === 'string' ? flags.profile : undefined,
      editor: !!flags.editor,
      manual: !!flags.manual,
      dryRun: !!flags.dryRun,
      openDraft: !!flags.openDraft,
      cover: typeof flags.cover === 'string' ? flags.cover : undefined,
      source: typeof flags.source === 'string' ? flags.source : undefined,
      apiBase: typeof flags.apiBase === 'string' ? flags.apiBase : undefined,
      probe: !!flags.probe,
      probeFile: typeof flags.probeFile === 'string' ? flags.probeFile : undefined,
      editorUrl: typeof flags.editorUrl === 'string' ? flags.editorUrl : undefined,
      loginTimeout: flags.loginTimeout ? Number(flags.loginTimeout) * 1000 : undefined,
      keepOpen: flags.keepOpen !== false,
      echo: true,
    });
    if (!out.probe) console.log('');
    return;
  }

  if (cmd === 'batch') {
    const dir = requireInput(positional[1]);
    return cmdBatch(dir, flags);
  }

  console.log(HELP);
}

/** 支持：单文件 / 目录（递归找 html）/ zip 包（解到自己临时目录） */
function collectInputs(input) {
  const abs = path.resolve(input);
  if (!fs.existsSync(abs)) { console.error('路径不存在：' + abs); process.exit(2); }
  const st = fs.statSync(abs);
  if (st.isFile() && /\.zip$/i.test(abs)) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wxpub-zip-'));
    try { execFileSync('unzip', ['-o', '-q', abs, '-d', dir]); }
    catch { throw new Error('解压失败：系统里没有 unzip？'); }
    const files = collectInputs(dir).filter((f) => !f.includes('__MACOSX'));
    console.log(`解压到 ${dir}`);
    return files;
  }
  if (st.isFile()) return /(head|title)\.html$/i.test(abs) ? [] : [abs];
  const out = [];
  const walk = (d, depth) => {
    if (depth > 3) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name.startsWith('.') || e.name === 'node_modules' || e.name.endsWith('.wechat')) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (/\.html?$/i.test(e.name)) out.push(p);
    }
  };
  walk(abs, 0);
  return out;
}

function requireInput(p) {
  if (!p) { console.error('缺少输入文件。wxpub build <file.html>'); process.exit(2); }
  return p;
}

function convertOptions(flags) {
  return {
    selector: typeof flags.selector === 'string' ? flags.selector : undefined,
    preset: typeof flags.preset === 'string' ? flags.preset : 'auto',
    drop: flags.drop || [],
    out: typeof flags.out === 'string' ? flags.out : undefined,
    author: typeof flags.author === 'string' ? flags.author : undefined,
    viewportWidth: flags.width ? Number(flags.width) : 414,
  };
}

function emit(res, flags) {
  const text = printReport(res.report);
  if (flags.verbose) {
    console.log(text);
  } else {
    const r = res.report;
    console.log(`\x1b[2m${r.input}\x1b[0m`);
    console.log(`  \x1b[1m${r.title}\x1b[0m`);
    console.log(`  ${r.stats.elementCount} 元素 · ${r.stats.images} 图 · 载荷 ${r.limits.contentCharsAfterUpload}/20000 字符`);
    for (const i of r.limits.issues) console.log(`  ${i.level === 'error' ? '\x1b[31m✗' : '\x1b[33m!'}\x1b[0m ${i.msg}`);
    if (flags.debugDropped) {
      const d = Object.entries(r.droppedProps);
      if (d.length) console.log('  \x1b[2m改写：' + d.map(([k, v]) => `${k}×${v}`).join(' ') + '\x1b[0m');
    }
    console.log(`  → ${r.outDir}`);
  }
}

async function cmdBatch(dir, flags) {
  const root = path.resolve(dir);
  const found = [];
  const walk = (d, depth) => {
    if (depth > 3) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (/\.html?$/i.test(e.name) && !/\.wechat/.test(p)) found.push(p);
    }
  };
  walk(root, 0);
  if (!found.length) { console.log('没找到 HTML 文件'); return; }
  console.log(`找到 ${found.length} 个 HTML，开始转换…\n`);
  const results = [];
  for (const f of found) {
    try {
      const opts = convertOptions(flags);
      if (flags.outRoot) opts.out = path.join(path.resolve(flags.outRoot), slugName(f));
      const res = await convert(f, opts);
      results.push({ file: f, ok: true, out: res.outDir, title: res.report.title, chars: res.report.limits.contentCharsAfterUpload });
      console.log(`\x1b[32m✓\x1b[0m ${path.relative(root, f)}  ${res.report.limits.contentCharsAfterUpload}/20000 字符`);
    } catch (err) {
      results.push({ file: f, ok: false, err: err.message });
      console.log(`\x1b[31m✗\x1b[0m ${path.relative(root, f)}  ${err.message}`);
    }
  }
  const okCount = results.filter((r) => r.ok).length;
  console.log(`\n完成 ${okCount}/${results.length}`);
  if (flags.json) fs.writeFileSync(path.resolve(flags.json), JSON.stringify(results, null, 2));
}

function cmdConfig(args, flags) {
  const sub = args[0];
  if (!sub || sub === 'show') {
    const cfg = loadConfig();
    const masked = { ...cfg, secret: cfg.secret ? cfg.secret.slice(0, 4) + '****' : '' };
    console.log(JSON.stringify(masked, null, 2));
    console.log(`\n配置文件：${CONFIG_HINT}（权限 600，Secret 只显示前 4 位）`);
    return;
  }
  if (sub === 'set') {
    const patch = {};
    for (const kv of args.slice(1)) {
      const i = kv.indexOf('=');
      if (i < 0) continue;
      patch[kv.slice(0, i)] = kv.slice(i + 1);
    }
    saveConfig(patch);
    console.log('已保存：', Object.keys(patch).join(', '));
  }
}
