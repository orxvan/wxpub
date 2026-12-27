// 微信公众平台正文（草稿箱 content）兼容性规范。
// 原则：公众号编辑器不吃外部 CSS，只认元素上的 style=""；且会剥离一批标签/属性。
// 这里把「哪些保留、哪些映射、哪些丢弃」集中成一份可审计的清单。

export const KEEP_TAGS = new Set([
  'p', 'span', 'strong', 'b', 'em', 'i', 'u', 's', 'del', 'ins', 'sub', 'sup',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'section', 'blockquote', 'ul', 'ol', 'li',
  'img', 'a', 'br', 'hr', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th',
  'code', 'pre',
]);

// 标签降级：微信会丢掉这些，统一折叠成它认的容器/段落
export const TAG_MAP = {
  div: 'section', article: 'section', main: 'section', header: 'section',
  footer: 'section', aside: 'section', nav: 'section', figure: 'section',
  figcaption: 'p', dl: 'section', dt: 'p', dd: 'p', center: 'section',
  address: 'p', details: 'section', summary: 'p', fieldset: 'section',
  form: 'section', label: 'span', picture: 'section', small: 'span',
  mark: 'span', abbr: 'span', cite: 'span', q: 'span', time: 'span',
  dfn: 'span', var: 'span', samp: 'span', kbd: 'span', tbody_: 'tbody',
};

// 直接删除的标签（微信必然剥离，留着只会让载荷变脏）
export const DROP_TAGS = new Set([
  'script', 'style', 'link', 'meta', 'title', 'head', 'noscript', 'template',
  'iframe', 'embed', 'object', 'param', 'applet', 'frame', 'frameset',
  'svg', 'canvas', 'map', 'area', 'audio', 'video', 'source', 'track',
  'form', 'input', 'textarea', 'select', 'option', 'button', 'datalist',
  'output', 'progress', 'meter', 'dialog', 'menu',
]);

// 可继承属性：只有和父级计算值不同时才写，省字符
export const INHERIT_PROPS = [
  'color', 'font-size', 'font-weight', 'font-style', 'line-height',
  'letter-spacing', 'word-spacing', 'text-align', 'text-indent',
  'text-transform', 'white-space', 'visibility',
];

// 非继承属性：和浏览器默认值不同时才写（margin/padding 对块级标签强制写）
export const BOX_PROPS = [
  'display', 'margin', 'padding', 'border-radius', 'background-color',
  'background-image', 'box-shadow', 'opacity', 'width', 'height',
  'min-width', 'max-width', 'min-height', 'max-height', 'vertical-align',
  'text-decoration-line', 'text-shadow', 'float', 'position', 'overflow',
  'transform', 'filter', 'animation-name', 'transition-property', 'z-index',
  'object-fit', 'flex-direction', 'flex-wrap', 'justify-content', 'align-items',
  'align-self', 'flex-grow', 'flex-shrink', 'flex-basis', 'order', 'gap',
  'column-count', 'column-gap', 'writing-mode', 'table-layout', 'border-collapse',
  'border-spacing', 'caption-side', 'background-clip', 'text-overflow',
];

// 边框逐边读，便于合成 border / border-left 简写
export const SIDE_PROPS = [];
for (const side of ['top', 'right', 'bottom', 'left']) {
  SIDE_PROPS.push(`border-${side}-width`, `border-${side}-style`, `border-${side}-color`);
}

export const ALL_READ_PROPS = [...new Set([
  ...INHERIT_PROPS, ...BOX_PROPS, ...SIDE_PROPS,
  'font-family', 'box-sizing', 'list-style-position', 'list-style-type',
  'text-decoration-style', 'text-decoration-color',
])];

// 这些块级标签的 margin 一律显式写死，避免依赖微信 UA 默认样式
export const FORCE_BOX_TAGS = new Set([
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'section', 'blockquote',
  'ul', 'ol', 'li', 'figure', 'table', 'pre', 'hr',
]);
// 列表在微信里默认 padding 会被吃掉，必须显式给
export const FORCE_PAD_TAGS = new Set(['ul', 'ol', 'li']);

// 微信不支持的属性：读到就丢，并在报告里记一笔
export const DROP_PROPS = new Set([
  'float', 'position', 'transform', 'filter', 'animation-name', 'z-index',
  'column-count', 'writing-mode', 'background-image', 'text-overflow',
]);

export const FONT_STACK =
  '-apple-system,BlinkMacSystemFont,"PingFang SC","Helvetica Neue","Microsoft YaHei",sans-serif';

// 预览壳（样稿预览那套 .phone/.hint 模板）的识别特征
export const PREVIEW_CHROME = {
  rootClasses: ['phone', 'mobile', 'screen', 'card', 'frame', 'page'],
  dropClasses: ['hint', 'kicker'],
};

export const LIMITS = {
  titleChars: 64,
  authorChars: 16,
  digestChars: 120,
  contentChars: 20000,
  contentBytes: 1024 * 1024,
  coverBytes: 10 * 1024 * 1024,
};

/** 转成可穿过 puppeteer 序列化的纯 JSON（Set 会变成 {}） */
export function toJsonSpec() {
  return {
    KEEP_TAGS: [...KEEP_TAGS],
    TAG_MAP,
    DROP_TAGS: [...DROP_TAGS],
    INHERIT_PROPS,
    BOX_PROPS,
    SIDE_PROPS,
    ALL_READ_PROPS,
    FORCE_BOX_TAGS: [...FORCE_BOX_TAGS],
    FORCE_PAD_TAGS: [...FORCE_PAD_TAGS],
    DROP_PROPS: [...DROP_PROPS],
    FONT_STACK,
    PREVIEW_CHROME,
    LIMITS,
  };
}
