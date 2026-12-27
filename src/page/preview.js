const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function renderPreview({ content, meta, data, report }) {
  const payload = JSON.stringify(content).replace(/</g, '\\u003c');
  const plain = JSON.stringify(content.replace(/<[^>]+>/g, '').replace(/\n{3,}/g, '\n\n')).replace(/</g, '\\u003c');
  const dropped = Object.entries(report.droppedProps).filter(([k]) => k !== 'display:grid→block');
  const chars = report.limits.contentCharsAfterUpload;

  return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>wxpub 预览 · ${esc(meta.title)}</title>
<style>
  :root { --ink:#1c1c1e; --sub:#8a8a8e; --line:#e8e8ea; --bg:#f2f2f4; --accent:#0a7cff; --ok:#1a8f4c; --warn:#b26a00; }
  * { box-sizing:border-box; }
  body { margin:0; background:var(--bg); color:var(--ink);
         font:14px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC","Helvetica Neue",sans-serif; }
  .bar { position:sticky; top:0; z-index:10; background:rgba(255,255,255,.92); backdrop-filter:saturate(180%) blur(12px);
         border-bottom:1px solid var(--line); padding:10px 16px; display:flex; gap:14px; align-items:center; flex-wrap:wrap; }
  .bar h1 { font-size:14px; margin:0; font-weight:600; max-width:44vw; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .badges { display:flex; gap:6px; flex-wrap:wrap; }
  .badge { font-size:11px; padding:2px 7px; border-radius:99px; background:#eef1f5; color:#4a5563; white-space:nowrap; }
  .badge.ok { background:#e7f6ed; color:var(--ok); }
  .badge.warn { background:#fdf3e2; color:var(--warn); }
  .grow { flex:1; }
  button { font:inherit; font-size:13px; padding:7px 14px; border-radius:8px; border:1px solid var(--line);
           background:#fff; color:var(--ink); cursor:pointer; }
  button.primary { background:var(--accent); border-color:var(--accent); color:#fff; font-weight:600; }
  button:active { transform:translateY(1px); }
  .stage { padding:26px 12px 60px; display:flex; justify-content:center; }
  .phone { width:390px; max-width:100%; background:#fff; border-radius:16px; box-shadow:0 10px 40px rgba(0,0,0,.12); overflow:hidden; }
  .notch { height:22px; display:flex; align-items:center; justify-content:center; }
  .notch i { width:64px; height:5px; border-radius:99px; background:#e6e6e8; }
  .screen { padding:6px 16px 40px; }
  .screen img { max-width:100%; }
  .toast { position:fixed; left:50%; bottom:34px; transform:translate(-50%,20px); background:#1c1c1e; color:#fff;
           padding:10px 18px; border-radius:10px; font-size:13px; opacity:0; pointer-events:none; transition:.2s; z-index:50; }
  .toast.on { opacity:1; transform:translate(-50%,0); }
  .side { position:fixed; right:18px; bottom:18px; font-size:12px; color:var(--sub); text-align:right; }
  details { max-width:640px; margin:0 auto 40px; background:#fff; border:1px solid var(--line); border-radius:12px; padding:12px 16px; }
  summary { cursor:pointer; font-weight:600; font-size:13px; }
  details ul { margin:10px 0 0; padding-left:20px; color:#4a5563; font-size:12.5px; }
  code { background:#f3f4f6; padding:1px 5px; border-radius:4px; font-size:12px; }
</style></head>
<body>
<div class="bar">
  <h1>${esc(meta.title)}</h1>
  <div class="badges">
    <span class="badge">${report.stats.elementCount} 个元素</span>
    <span class="badge">${report.stats.images} 张图</span>
    <span class="badge ${chars > 20000 ? 'warn' : 'ok'}">${chars} / 20000 字符</span>
    ${dropped.length ? `<span class="badge warn">改写 ${dropped.length} 类属性</span>` : ''}
  </div>
  <div class="grow"></div>
  <button class="primary" id="copy">复制正文到公众号</button>
  <button id="copyPlain">只复制文字</button>
</div>

<div class="stage">
  <div class="phone"><div class="notch"><i></i></div>
    <div class="screen" id="article">${content}</div>
  </div>
</div>

<details>
  <summary>这次转换做了什么</summary>
  <ul>
    <li>内容根：<code>${esc(report.root.tag)}${report.root.cls ? '.' + esc(report.root.cls.split(/\s+/).join('.')) : ''}</code>（${esc(report.root.mode)}${report.root.unwrapped ? '，已剥离手机壳/提示条' : ''}）</li>
    <li>所有 CSS 已算成内联 <code>style</code>：类名、媒体查询、CSS 变量全部消失，微信编辑器不会再丢样式</li>
    ${dropped.length ? `<li>按微信规则改写：${dropped.map(([k, v]) => `<code>${esc(k)}</code>×${v}`).join('、')}</li>` : ''}
    <li>图片已内联为 data URI：复制进编辑器时微信会自动转存到自己的图床</li>
    <li>载荷 ${report.limits.contentChars} 字符（含图）· 上传图片后约 ${chars} 字符</li>
  </ul>
</details>

<div class="toast" id="toast"></div>
<div class="side">wxpub · 本地预览</div>

<script>
  const PAYLOAD = ${payload};
  const PLAIN = ${plain};
  const toast = (msg) => {
    const t = document.getElementById('toast');
    t.textContent = msg; t.classList.add('on');
    clearTimeout(t._timer); t._timer = setTimeout(() => t.classList.remove('on'), 1800);
  };
  async function copyRich() {
    const html = PAYLOAD, text = PLAIN;
    try {
      if (navigator.clipboard && window.ClipboardItem) {
        await navigator.clipboard.write([new ClipboardItem({
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob([text], { type: 'text/plain' }),
        })]);
        toast('已复制，去公众号编辑器里 Ctrl/Cmd+V 粘贴');
        return;
      }
    } catch (e) { /* 落到下一个方案 */ }
    // 兜底：选中临时节点后 execCommand
    const box = document.createElement('div');
    box.setAttribute('contenteditable', 'true');
    box.innerHTML = html;
    box.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.appendChild(box);
    const range = document.createRange();
    range.selectNodeContents(box);
    const sel = getSelection();
    sel.removeAllRanges(); sel.addRange(range);
    const ok = document.execCommand('copy');
    sel.removeAllRanges();
    box.remove();
    toast(ok ? '已复制，去公众号编辑器里粘贴' : '浏览器拦了自动复制，请手动全选正文复制');
  }
  document.getElementById('copy').addEventListener('click', copyRich);
  document.getElementById('copyPlain').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(PLAIN); toast('已复制纯文字'); }
    catch { toast('复制失败，请手动选择'); }
  });
</script>
</body></html>`;
}
