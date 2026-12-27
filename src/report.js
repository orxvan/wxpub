const C = {
  reset: '\x1b[0m', dim: '\x1b[2m', bold: '\x1b[1m',
  green: '\x1b[32m', yellow: '\x1b[33m', red: '\x1b[31m', cyan: '\x1b[36m', blue: '\x1b[34m',
};

export function buildReport({ input, outDir, data, meta, images, limits, content, contentAfterUpload }) {
  const uploadable = images.filter((i) => i.file).length;
  const missing = images.filter((i) => i.missing);
  return {
    input,
    outDir,
    root: data.root,
    title: meta.title,
    digest: meta.digest,
    stats: {
      ...data.stats,
      images: images.length,
      imagesUploadable: uploadable,
      imagesPendingUpload: uploadable,
      textChars: content.replace(/<[^>]+>/g, '').replace(/data:[^"')]+/g, '').length,
    },
    limits,
    tagCounts: data.tagCounts,
    droppedTags: data.droppedTags,
    droppedProps: data.droppedProps,
    notes: data.notes,
    missingImages: missing.map((m) => ({ src: m.src.slice(0, 140), reason: m.reason })),
  };
}

const fmt = (n) => n.toLocaleString('en-US');

export function printReport(r) {
  const L = [];
  const p = (s = '') => L.push(s);
  p(`${C.bold}${C.cyan}wxpub${C.reset} ${C.dim}${r.input}${C.reset}`);
  p(`  标题   ${C.bold}${r.title || '(未取到)'}${C.reset}  ${C.dim}${r.limits.titleChars} 字${C.reset}`);
  if (r.digest) p(`  摘要   ${r.digest.slice(0, 60)}${r.digest.length > 60 ? '…' : ''}  ${C.dim}${r.limits.digestChars} 字${C.reset}`);
  p(`  内容根 ${r.root.tag}${r.root.cls ? '.' + r.root.cls.split(/\s+/).join('.') : ''} ${C.dim}(${r.root.mode}${r.root.unwrapped ? ', 已剥离预览外壳' : ''})${C.reset}`);
  p();
  p(`  ${C.bold}产物${C.reset}`);
  p(`    元素 ${fmt(r.stats.elementCount)} 个 · 图片 ${r.stats.images} 张 · 字体/边框全部内联`);
  p(`    载荷 ${fmt(r.limits.contentChars)} 字符（粘贴版）· 上传图片后约 ${fmt(r.limits.contentCharsAfterUpload)} 字符 ${C.dim}上限 ${fmt(20000)}${C.reset}`);
  p(`    输出 ${r.outDir}`);

  const dropped = Object.entries(r.droppedProps).filter(([k]) => k !== 'display:grid→block');
  if (dropped.length) {
    p();
    p(`  ${C.bold}已按微信规则改写${C.reset}`);
    for (const [k, v] of dropped.sort((a, b) => b[1] - a[1])) {
      p(`    ${C.yellow}·${C.reset} ${k} ${C.dim}×${v}${C.reset}`);
    }
  }
  const tags = Object.entries(r.droppedTags).filter(([k]) => !k.startsWith('script') && !k.startsWith('style') && !k.startsWith('meta') && !k.startsWith('link') && !k.startsWith('title') && !k.startsWith('head'));
  if (tags.length) {
    p();
    p(`  ${C.bold}标签调整${C.reset}`);
    p(`    ${tags.map(([k, v]) => `${k}×${v}`).join('  ')}`);
  }
  if (r.missingImages.length) {
    p();
    p(`  ${C.red}${C.bold}图片读取失败${C.reset}`);
    for (const m of r.missingImages) p(`    ${m.src} ${C.dim}(${m.reason})${C.reset}`);
  }
  if (r.notes.length) {
    p();
    p(`  ${C.dim}备注${C.reset}`);
    for (const n of [...new Set(r.notes)]) p(`    ${C.dim}${n}${C.reset}`);
  }
  if (r.limits.issues.length) {
    p();
    for (const i of r.limits.issues) {
      const tag = i.level === 'error' ? `${C.red}✗` : `${C.yellow}!`;
      p(`  ${tag}${C.reset} ${i.msg}`);
    }
  }
  p();
  return L.join('\n');
}
