// 在浏览器里执行：把目标内容树「压平」成一串带内联 style 的微信可识别 HTML。
// 这个函数会被 puppeteer 序列化进页面执行，所以不能引用外部变量，全部通过 opts 传入。
export function extractInPage(opts) {
  const S = opts.spec;
  const keep = new Set(S.KEEP_TAGS);
  const drop = new Set(S.DROP_TAGS);
  const tagMap = S.TAG_MAP;
  const forceMargin = new Set(S.FORCE_BOX_TAGS);
  const forcePad = new Set(S.FORCE_PAD_TAGS || []);
  const dropProps = new Set(S.DROP_PROPS);
  const inheritProps = S.INHERIT_PROPS;
  const boxProps = S.BOX_PROPS;
  const readProps = S.ALL_READ_PROPS;
  const SIDES = ['top', 'right', 'bottom', 'left'];

  const notes = [];
  const droppedTags = {};
  const droppedProps = {};
  const images = [];
  const tagCounts = {};
  const bump = (o, k) => { o[k] = (o[k] || 0) + 1; };

  // ---------- 浏览器默认值基线（用一个无样式 iframe，避开页面 CSS） ----------
  const ifr = document.createElement('iframe');
  ifr.setAttribute('aria-hidden', 'true');
  ifr.style.cssText = 'position:absolute;left:-9999px;top:0;width:0;height:0;border:0';
  document.body.appendChild(ifr);
  const idoc = ifr.contentDocument;
  const iwin = ifr.contentWindow;
  const uaCache = new Map();
  function ua(tag) {
    if (uaCache.has(tag)) return uaCache.get(tag);
    let probe;
    try { probe = idoc.createElement(tag); } catch { probe = idoc.createElement('div'); }
    idoc.body.appendChild(probe);
    const cs = iwin.getComputedStyle(probe);
    const o = {};
    for (const p of readProps) o[p] = cs.getPropertyValue(p);
    probe.remove();
    uaCache.set(tag, o);
    return o;
  }

  // ---------- 工具 ----------
  const px = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
  const r1 = (n) => String(Math.round(n * 10) / 10);
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  function colorOf(v) {
    if (!v) return null;
    if (v === 'transparent' || /^rgba?\(0,\s*0,\s*0,\s*0\)$/.test(v)) return null;
    const m = /^rgba?\(([^)]+)\)$/.exec(v);
    if (!m) return v;
    const parts = m[1].split(',').map((s) => parseFloat(s.trim()));
    const a = parts.length > 3 ? parts[3] : 1;
    if (a === 0) return null;
    let hex = '#' + parts.slice(0, 3).map((x) => Math.round(x).toString(16).padStart(2, '0')).join('');
    if (hex[1] === hex[2] && hex[3] === hex[4] && hex[5] === hex[6]) hex = '#' + hex[1] + hex[3] + hex[5];
    return a === 1 ? hex : `rgba(${parts[0]},${parts[1]},${parts[2]},${a})`;
  }
  function box4(v) {
    const p = String(v || '0').split(/\s+/).map(px);
    if (p.length === 1) return [p[0], p[0], p[0], p[0]];
    if (p.length === 2) return [p[0], p[1], p[0], p[1]];
    if (p.length === 3) return [p[0], p[1], p[2], p[1]];
    return p.slice(0, 4);
  }
  function join4(a) {
    const u = a.map((x) => (x === 0 ? '0' : r1(x) + 'px'));
    if (a[0] === a[1] && a[1] === a[2] && a[2] === a[3]) return u[0];
    if (a[0] === a[2] && a[1] === a[3]) return `${u[0]} ${u[1]}`;
    if (a[1] === a[3]) return `${u[0]} ${u[1]} ${u[2]}`;
    return u.join(' ');
  }
  function lengthPx(v, parentW) {
    if (!v || v === 'auto' || v === 'none' || v === 'normal') return null;
    if (v.endsWith('px')) return px(v);
    if (v.endsWith('%')) {
      const pct = parseFloat(v);
      if (!Number.isFinite(pct) || !parentW) return null;
      return (parentW * pct) / 100;
    }
    const n = parseFloat(v);
    return Number.isFinite(n) ? n : null;
  }
  function lineHeightOf(v, fontSize) {
    if (!v || v === 'normal') return 'normal';
    const n = px(v), f = px(fontSize);
    if (f > 0) {
      const ratio = Math.round((n / f) * 100) / 100;
      if (ratio > 0.5 && ratio < 6 && Math.abs(ratio * f - n) < 0.8) return String(ratio);
    }
    return r1(n) + 'px';
  }
  function nInherit(p, v, st) {
    switch (p) {
      case 'font-size': return r1(px(v)) + 'px';
      case 'line-height': return lineHeightOf(v, st['font-size']);
      case 'color': return colorOf(v) || 'inherit';
      case 'font-weight': return String(parseInt(v, 10) || 400);
      case 'letter-spacing': case 'word-spacing':
        return px(v) === 0 ? 'normal' : r1(px(v)) + 'px';
      case 'text-indent':
        return px(v) === 0 ? '0' : r1(px(v)) + 'px';
      default: return v;
    }
  }

  // ---------- 选定内容根 ----------
  function visible(el) {
    const cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden';
  }
  function textLen(el) { return (el.innerText || '').length; }
  function autodetect() {
    const bodyL = textLen(document.body) || 1;
    let best = document.body, bestDepth = 0;
    const walk = (el, depth) => {
      if (!visible(el)) return;
      if (textLen(el) >= bodyL * 0.92 && depth > bestDepth) { best = el; bestDepth = depth; }
      for (const c of el.children) walk(c, depth + 1);
    };
    for (const c of document.body.children) walk(c, 1);
    return best;
  }

  let root = null;
  let rootMode = 'auto';
  if (opts.rootSelector) {
    root = document.querySelector(opts.rootSelector);
    rootMode = root ? 'selector' : 'selector-miss';
    if (!root) { notes.push(`选择器 ${opts.rootSelector} 没匹配到元素，退回自动识别`); root = autodetect(); rootMode = 'auto-fallback'; }
  } else {
    root = autodetect();
  }

  // ---------- 预览壳（.phone/.hint 那套）识别 ----------
  function hasChrome(el) {
    const cls = (el.getAttribute && el.getAttribute('class')) || '';
    return S.PREVIEW_CHROME.dropClasses.some((c) => cls.split(/\s+/).includes(c));
  }
  function looksLikeMock(el) {
    const cls = (el.getAttribute('class') || '').split(/\s+/);
    const named = S.PREVIEW_CHROME.rootClasses.some((c) => cls.includes(c));
    const chromeNearby = [...document.body.querySelectorAll('*')].some(hasChrome);
    return named && chromeNearby;
  }

  let unwrap = false;
  if (opts.preset !== 'raw' && opts.preset !== 'none') {
    if (opts.preset === 'preview' || (opts.preset === 'auto' && looksLikeMock(root))) unwrap = true;
  }
  if (unwrap) {
    for (const sel of opts.dropSelectors || []) {
      for (const n of root.querySelectorAll(sel)) { n.remove(); bump(droppedTags, 'chrome:' + sel); }
    }
    for (const c of S.PREVIEW_CHROME.dropClasses) {
      for (const n of root.querySelectorAll('.' + c)) { n.remove(); bump(droppedTags, 'chrome:.' + c); }
    }
  }

  // ---------- 样式合成 ----------
  const ROOT_NOISE = new Set(['normal', 'none', '400', 'nowrap', 'start', 'left', 'visible', '0']);
  const BORING = {
    'transition-property': new Set(['all']),
    'writing-mode': new Set(['horizontal-tb']),
    'background-clip': new Set(['border-box', 'border-box,border-box']),
    'overflow': new Set(['visible', 'visible auto', 'auto']),
    'text-overflow': new Set(['clip', 'ellipsis']),
    'z-index': new Set(['auto']),
    'column-count': new Set(['auto']),
    'column-gap': new Set(['normal']),
    'position': new Set(['static']),
    'float': new Set(['none']),
  };

  function buildStyle(st, u, ctx, tagName, extra) {
    const decls = [];
    const next = Object.assign({}, ctx.inherited);
    const isRoot = !!extra.isRoot;
    const typographyOnly = !!extra.typographyOnly;
    const parentW = ctx.parentContentWidth || 0;

    // --- 可继承属性：和父级一致就不写 ---
    for (const p of inheritProps) {
      const v = nInherit(p, st[p], st);
      next[p] = v;
      if (!isRoot && v === ctx.inherited[p]) continue;
      if (isRoot && (p === 'visibility' || ROOT_NOISE.has(v))) continue;
      if (isRoot && p === 'color' && v === '#000') continue;
      decls.push([p, v]);
    }

    // --- 字体：页面用了奇怪的字体族就换成微信能渲染的系统栈 ---
    const fam = String(st['font-family'] || '');
    if (!/PingFang|YaHei|system-ui|-apple-system|Helvetica/i.test(fam) && fam) {
      decls.unshift(['font-family', S.FONT_STACK]);
    }

    if (typographyOnly) {
      const box = {};
      for (const [k, v] of decls) box[k] = v;
      return { box, next, props: decls };
    }

    // --- 显示模式 ---
    const disp = st['display'];
    if (disp !== u['display'] && !extra.isImg) {
      let d = disp;
      if (d === 'grid' || d === 'inline-grid') { d = 'block'; bump(droppedProps, 'display:grid→block'); }
      else if (d === 'inline-flex') d = 'inline-block';
      if (d !== u['display']) decls.push(['display', d]);
    }
    const rowLike = /flex/.test(disp);

    // --- margin / padding ---
    const m = box4(st['margin']), um = box4(u['margin']);
    const sameM = m.every((x, i) => Math.abs(x - um[i]) < 0.05);
    if (!sameM || forceMargin.has(tagName)) decls.push(['margin', join4(m)]);
    const pd = box4(st['padding']), upd = box4(u['padding']);
    const sameP = pd.every((x, i) => Math.abs(x - upd[i]) < 0.05);
    if (!sameP || forcePad.has(tagName)) decls.push(['padding', join4(pd)]);

    // --- 边框（四边一致时合成简写）---
    const sides = SIDES.map((s) => ({
      w: px(st['border-' + s + '-width']),
      sty: st['border-' + s + '-style'],
      c: colorOf(st['border-' + s + '-color']),
    }));
    const live = sides.map((s) => s.w > 0 && s.sty !== 'none' && s.sty !== 'hidden');
    const allSame = sides.every((x) => x.w === sides[0].w && x.sty === sides[0].sty && x.c === sides[0].c);
    if (allSame) {
      if (live[0]) decls.push(['border', `${r1(sides[0].w)}px ${sides[0].sty} ${sides[0].c || '#000'}`]);
    } else {
      SIDES.forEach((side, i) => {
        if (live[i]) decls.push(['border-' + side, `${r1(sides[i].w)}px ${sides[i].sty} ${sides[i].c || '#000'}`]);
      });
    }

    const br = box4(String(st['border-radius'] || '').split('/')[0].trim());
    if (br.some((x) => x > 0)) decls.push(['border-radius', join4(br)]);

    // --- 背景 / 阴影 ---
    const bg = colorOf(st['background-color']);
    if (bg) decls.push(['background-color', bg]);
    if (st['background-image'] && st['background-image'] !== 'none') bump(droppedProps, 'background-image');
    const shadow = st['box-shadow'];
    if (shadow && shadow !== 'none') decls.push(['box-shadow', shadow.replace(/\s+/g, ' ').replace(/(\d)px/g, '$1px')]);
    const tshadow = st['text-shadow'];
    if (tshadow && tshadow !== 'none') decls.push(['text-shadow', tshadow]);
    const op = parseFloat(st['opacity']);
    if (Number.isFinite(op) && op < 1) decls.push(['opacity', r1(op)]);

    // --- 尺寸：撑满父容器的宽度不写，交给微信自适应 ---
    if (!extra.isImg) {
      const w = lengthPx(st['width'], parentW);
      const blockish = /^(block|flex|list-item|table|grid|flow-root)$/.test(disp);
      const inlineLevel = /^inline/.test(disp);
      // 用 border-box 宽 + 左右外边距判断「自然撑满」：/li/blockquote/ul 这类带内边距的也要认出来，
      // 否则会把容器宽度写死，换到窄一点的机型就溢出。
      const outerW = extra.rect ? extra.rect.width + m[1] + m[3] : null;
      const fillsParent = parentW > 0 && outerW != null && Math.abs(outerW - parentW) < 2.5;
      const isTable = disp === 'table' || disp === 'inline-table';
      const tableInternal = /^table-(row|cell|column|header|footer)/.test(disp);
      // 最外层容器永远交给微信自适应：它没有父级可比，写死宽度会在窄机型上溢出
      if (isRoot) {
        // 什么都不写
      } else if (isTable && fillsParent) {
        // 表格不会自动撑满，得显式给 100%
        decls.push(['width', '100%']);
      } else if (w != null && w > 0 && !inlineLevel && !(blockish && fillsParent) && !tableInternal) {
        // 行内/行内块是 shrink-to-fit，宽度由内容决定：写死反而是 bug（换个字体就换行）
        decls.push(['width', r1(w) + 'px']);
        const hasPad = pd.some((x) => x > 0), hasBor = sides.some((x) => x.w > 0);
        if ((hasPad || hasBor) && st['box-sizing'] === 'border-box') decls.push(['box-sizing', 'border-box']);
      }
    }
    const mwRaw = st['max-width'];
    if (!isRoot && mwRaw && mwRaw !== 'none' && !mwRaw.endsWith('%')) {
      const mw = lengthPx(mwRaw, parentW);
      if (mw != null && mw > 0 && (!parentW || mw < parentW - 1)) decls.push(['max-width', r1(mw) + 'px']);
    }
    const mh = lengthPx(st['min-height'], parentW);
    if (mh != null && mh > 0) decls.push(['min-height', r1(mh) + 'px']);

    const va = st['vertical-align'];
    if (va && va !== 'baseline' && String(st['display']).startsWith('inline')) decls.push(['vertical-align', va]);
    const td = st['text-decoration-line'];
    if (td && td !== 'none' && !/^(inline-)?block$/.test(disp)) decls.push(['text-decoration', td]);

    if (rowLike) {
      for (const p of ['flex-direction', 'flex-wrap', 'justify-content', 'align-items', 'gap']) {
        const v = st[p];
        if (!v) continue;
        if (p === 'flex-direction' && v === 'row') continue;
        if (p === 'flex-wrap' && v === 'nowrap') continue;
        if (p === 'justify-content' && v === 'normal') continue;
        if (p === 'align-items' && v === 'normal') continue;
        if (p === 'gap' && px(v) === 0) continue;
        decls.push([p, v]);
      }
    }
    if (/^(inline-)?table$/.test(disp) && st['border-collapse'] === 'collapse') decls.push(['border-collapse', 'collapse']);
    if (tagName === 'img' && st['object-fit'] && st['object-fit'] !== 'fill') decls.push(['object-fit', st['object-fit']]);

    // --- 微信明确不支持的属性：记账不写 ---
    for (const p of dropProps) {
      const v = st[p];
      if (!v || BORING[p] && BORING[p].has(v)) continue;
      if (v === 'none' || v === '0' || v === 'auto') continue;
      bump(droppedProps, p);
    }

    const box = {};
    for (const [k, v] of decls) box[k] = v;
    return { box, next, props: decls };
  }

  function styleAttr(props) {
    if (!props.length) return '';
    return ' style="' + props.map(([k, v]) => k + ':' + v).join(';') + '"';
  }

  // ---------- 序列化 ----------
  function contentWidthOf(el) {
    const st = getComputedStyle(el);
    const pad = box4(st['padding']);
    const bor = px(st['border-left-width']) + px(st['border-right-width']);
    return Math.max(0, el.clientWidth - pad[1] - pad[3] - bor);
  }

  function pseudoText(el, which) {
    const cs = getComputedStyle(el, which);
    const content = cs.getPropertyValue('content');
    if (!content || content === 'none' || content === 'normal') return null;
    if (/url\(|attr\(|counter\(|image-set\(/.test(content)) return { unsupported: true };
    const m = /^"([\s\S]*)"$/.exec(content) || /^'([\s\S]*)'$/.exec(content);
    if (!m) return null;
    const text = m[1].replace(/\\([0-9a-fA-F]{1,6})\s?/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
      .replace(/\\(.)/g, '$1');
    return { text, cs };
  }

  function readPropsOf(el) {
    const cs = getComputedStyle(el);
    const o = {};
    for (const p of readProps) o[p] = cs.getPropertyValue(p);
    return o;
  }

  function serImg(el, st, ctx) {
    const src = el.currentSrc || el.getAttribute('src') || '';
    if (!src) return '';
    const rect = el.getBoundingClientRect();
    const alt = el.getAttribute('alt') || '';
    const pw = ctx.parentContentWidth;
    const props = [];
    props.push(['display', 'block']);
    if (pw > 0 && rect.width >= pw * 0.9) {
      props.push(['width', '100%']);
      props.push(['height', 'auto']);
    } else if (rect.width > 0) {
      props.push(['width', r1(rect.width) + 'px']);
      props.push(['height', 'auto']);
    }
    const m = box4(st['margin']);
    if (m.some((x) => x !== 0)) props.push(['margin', join4(m)]);
    const br = box4(String(st['border-radius'] || '').split('/')[0].trim());
    if (br.some((x) => x > 0)) props.push(['border-radius', join4(br)]);
    images.push({
      src,
      alt,
      cssWidth: Math.round(rect.width),
      naturalWidth: el.naturalWidth || 0,
      naturalHeight: el.naturalHeight || 0,
    });
    return '<img' + styleAttr(props) + ' src="' + esc(src) + '"' +
      (alt ? ' alt="' + esc(alt) + '"' : '') + '>';
  }

  function ser(node, ctx) {
    if (node.nodeType === 3) {
      const t = node.nodeValue;
      if (!t) return '';
      // 只折叠 ASCII 空白：全角空格（U+3000）在中文排版里是有效缩进，不能动
      if (!t.replace(/[ \t\n\r\f]+/g, '')) return '';
      return esc(t.replace(/[ \t\n\r\f]+/g, ' '));
    }
    if (node.nodeType !== 1) return '';
    const tag0 = node.tagName.toLowerCase();
    if (drop.has(tag0)) { bump(droppedTags, tag0); return ''; }
    const st = readPropsOf(node);
    if (st['display'] === 'none') { bump(droppedTags, tag0 + '(hidden)'); return ''; }
    const u = ua(tag0);

    if (tag0 === 'img') return serImg(node, st, ctx);
    if (tag0 === 'br') return '<br>';
    if (tag0 === 'hr') {
      const bl = String(st['border-top'] || '');
      return '<hr style="border:none;border-top:' + (r1(px(st['border-top-width'])) || 1) + 'px solid ' +
        (colorOf(st['border-top-color']) || '#e5e5e5') + ';margin:' + join4(box4(st['margin'])) + '">';
    }

    const mapped = tagMap[tag0];
    const outTag = mapped || (keep.has(tag0) ? tag0 : 'section');
    if (!mapped && !keep.has(tag0)) bump(droppedTags, tag0 + '→section');
    bump(tagCounts, outTag);

    const built = buildStyle(st, u, ctx, tag0, {
      isRoot: ctx.top === true, isImg: false,
      rect: node.getBoundingClientRect(),
    });
    const selfW = contentWidthOf(node);
    const childCtx = {
      inherited: built.next,
      parentContentWidth: selfW > 0 ? selfW : ctx.parentContentWidth,
      depth: ctx.depth + 1,
      top: false,
    };

    const decls = built.props.slice();
    const pre = pseudoText(node, '::before');
    if (pre && pre.unsupported) bump(droppedProps, 'pseudo:url');
    const post = pseudoText(node, '::after');
    if (post && post.unsupported) bump(droppedProps, 'pseudo:url');
    if (outTag === 'li') {
      const v = st['list-style-type'];
      if (v && v !== u['list-style-type']) decls.push(['list-style-type', v]);
      if (st['list-style-position'] === 'inside') decls.push(['list-style-position', 'inside']);
    }

    const attrs = [];
    if (outTag === 'a') {
      const href = node.getAttribute('href');
      if (href) attrs.push(['href', href]);
      const title = node.getAttribute('title');
      if (title) attrs.push(['title', title]);
    }
    if (outTag === 'td' || outTag === 'th') {
      for (const a of ['colspan', 'rowspan']) {
        const v = node.getAttribute(a);
        if (v && v !== '1') attrs.push([a, v]);
      }
    }
    if (outTag === 'ol') {
      const s = node.getAttribute('start');
      if (s) attrs.push(['start', s]);
    }

    let inner = '';
    if (pre && pre.text) inner += '<span' + styleAttr(pseudoStyle(pre, built.next)) + '>' + esc(pre.text) + '</span>';
    for (const c of node.childNodes) inner += ser(c, childCtx);
    if (post && post.text) inner += '<span' + styleAttr(pseudoStyle(post, built.next)) + '>' + esc(post.text) + '</span>';

    const tagOpen = '<' + outTag + styleAttr(decls) +
      attrs.map(([k, v]) => ' ' + k + '="' + esc(String(v)) + '"').join('') + '>';
    return tagOpen + inner + '</' + outTag + '>';
  }

  function pseudoStyle(p, inherited) {
    const cs = p.cs;
    const props = [];
    const fs = cs.getPropertyValue('font-size');
    if (fs) props.push(['font-size', r1(px(fs)) + 'px']);
    const fw = cs.getPropertyValue('font-weight');
    if (fw) props.push(['font-weight', String(parseInt(fw, 10) || 400)]);
    const c = colorOf(cs.getPropertyValue('color'));
    if (c) props.push(['color', c]);
    const ls = cs.getPropertyValue('letter-spacing');
    if (px(ls)) props.push(['letter-spacing', r1(px(ls)) + 'px']);
    const bg = colorOf(cs.getPropertyValue('background-color'));
    const mg = box4(cs.getPropertyValue('margin'));
    const pdg = box4(cs.getPropertyValue('padding'));
    const hasBox = bg || mg.some((x) => x) || pdg.some((x) => x) ||
      px(cs.getPropertyValue('border-top-width')) > 0;
    if (hasBox) {
      props.unshift(['display', 'inline-block']);
      if (mg.some((x) => x)) props.push(['margin', join4(mg)]);
      if (pdg.some((x) => x)) props.push(['padding', join4(pdg)]);
      if (bg) props.push(['background-color', bg]);
      const bw = px(cs.getPropertyValue('border-top-width'));
      if (bw > 0) props.push(['border', `${r1(bw)}px ${cs.getPropertyValue('border-top-style')} ${colorOf(cs.getPropertyValue('border-top-color')) || '#000'}`]);
      const br = box4(String(cs.getPropertyValue('border-radius')).split('/')[0].trim());
      if (br.some((x) => x > 0)) props.push(['border-radius', join4(br)]);
      const va = cs.getPropertyValue('vertical-align');
      if (va && va !== 'baseline') props.push(['vertical-align', va]);
    }
    return props;
  }

  // ---------- 输出外壳 ----------
  const rootSt = readPropsOf(root);
  const uRoot = ua(root.tagName.toLowerCase());
  let html = '';
  let rootStyle = '';

  if (unwrap) {
    // 预览壳：只取它的排版基线，壳本身（灰底/阴影/圆角/宽度/padding）不进正文
    const fakeCtx = { inherited: {}, parentContentWidth: 0, depth: 0 };
    const baseline = buildStyle(rootSt, uRoot, fakeCtx, root.tagName.toLowerCase(), {
      isRoot: true, typographyOnly: true,
    });
    rootStyle = styleAttr(baseline.props);
    const childCtx = {
      inherited: baseline.next,
      parentContentWidth: contentWidthOf(root) || root.clientWidth,
      depth: 1,
      top: false,
    };
    for (const c of root.childNodes) html += ser(c, childCtx);
    notes.push('识别为预览壳（手机壳/灰底/提示条），已只取正文内容');
  } else {
    html = ser(root, { inherited: {}, parentContentWidth: 0, depth: 0, top: true });
  }

  const wrapperOpen = '<section' + rootStyle + '>';
  const out = wrapperOpen + html + '</section>';

  // 文本量统计（给上限检查用）
  const tmp = document.createElement('div');
  tmp.innerHTML = out;
  const textChars = (tmp.innerText || '').length;

  ifr.remove();

  return {
    html: out,
    root: {
      mode: rootMode,
      tag: root.tagName.toLowerCase(),
      cls: root.getAttribute('class') || '',
      unwrapped: unwrap,
      textLen: textLen(root),
      bodyTextLen: textLen(document.body),
    },
    images,
    tagCounts,
    droppedTags,
    droppedProps,
    notes,
    stats: {
      chars: out.length,
      textChars,
      elementCount: Object.values(tagCounts).reduce((a, b) => a + b, 0),
    },
    title: document.title || '',
    h1: (document.querySelector('h1') || {}).innerText || '',
    metaDescription: (document.querySelector('meta[name="description"]') || {}).content || '',
  };
}
