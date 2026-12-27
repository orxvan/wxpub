# wxpub

把**本地写好的 HTML** 变成公众号正文（内联样式、图片进微信图床），一条命令推进草稿箱——**个人号没有 API 权限也能自动建草稿**。

![对照图](docs/demo-compare.jpg)

<sub>左：原始 HTML（带手机壳）　右：转换后在微信语境（375px）下的样子</sub>

你现在的做法是：`预览.html` 排好版 → 复制粘贴进编辑器 → 小标题、图注、摘要框的样式全丢 → 手动重设。这个工具把那一步自动化掉。

```
预览.html ──wxpub──▶ content.html（内联样式）──▶ 草稿箱
                          └── assets/（图片）──▶ 微信图床
```

## 为什么需要转换

公众号编辑器**不吃任何外部 CSS**：`<style>`、`class`、媒体查询、CSS 变量、`::before` 全部会被剥掉，只认元素上写死的 `style="..."`。所以手工粘贴后，`.digest` 的左边框、`h2` 的绿色竖条、`figcaption` 的居中灰字都会消失。

wxpub 用真实 Chrome 打开你的 HTML，**逐个元素读「计算后的样式」**（浏览器已经算完的最终值：变量已解析、层叠已决定、单位已换算），再把它写成微信认识的内联样式。所以还原的是你在浏览器里看到的样子，不是源码里写的规则。

## 常用命令

```bash
git clone https://github.com/orxvan/wxpub.git && cd wxpub
npm install
alias wxpub="node $PWD/bin/wxpub.js"     # 想省事就加到 ~/.zshrc

wxpub build 你的文件.html          # 转换 + 生成预览，不联网
wxpub preview 你的文件.html        # 起本地预览页，点一下「复制正文到公众号」
wxpub mp 你的文件.html             # 个人号走这条：真浏览器替你填进编辑器并存草稿
wxpub push 你的文件.html           # 认证号走这条：上传图片 + 直接建草稿（需 AppID/AppSecret）
```

第一次用建议先 `wxpub doctor` 自检。

## 两条发布路径

| | 剪贴板路径 | API 路径 |
|---|---|---|
| 命令 | `wxpub preview` → 点按钮 → 编辑器里粘贴 | `wxpub push` |
| 需要什么 | 只要能登录公众平台 | **已认证**的订阅号/服务号 + AppID/AppSecret + IP 白名单 |
| 自动化程度 | 2 步手动（点复制、按粘贴） | 全自动，无人工 |
| 适合 | 个人号、未认证号、想先看一眼 | 有认证号、要批量、要定时 |
| 图片 | 微信在粘贴时自动转存到自己的图床 | 走 `media/uploadimg` 接口上传 |

两条路共用同一份 `content.html`，所以可以先用剪贴板路径验收，配好凭据后随时切 API。

## 个人号（未认证订阅号）怎么自动化

**官方 API 走不通**：`draft/add`、`material/add_material` 都要求「已认证」，个人订阅号调用拿到 `48001`。这是账号权限，不是代码问题。

能自动化的只有「用你自己的登录态去操作公众平台」。这里有两条实现，`wxpub mp` 默认走第一条：

| | 网页内部接口（默认） | 操作编辑器（`--editor`） |
|---|---|---|
| 做法 | 直接调编辑器自己发的两个请求：上传图片 + 建草稿 | 打开编辑页，填标题、往里注入正文、点 `#js_submit` 保存 |
| 稳定性 | 高：不依赖 DOM，后台改版基本不影响 | 中：依赖选择器，改版就得修 |
| 速度 | 快，每篇 1–2 秒 | 慢，每篇 5–10 秒 |
| 失败时 | 报错很具体（错误码已翻译成人话） | 最差也能留下「编辑器已开 + 正文在剪贴板里」 |

```bash
wxpub mp 你的文章.html          # 默认：内部接口直建草稿
wxpub mp 你的文章.html --editor # 兜底：走界面操作
```

### 为什么内部接口能做

参考了 [wechatsync/Wechatsync](https://github.com/wechatsync/Wechatsync)（MIT）的思路：公众号网页编辑器在保存草稿时，自己也是发两个普通请求——

1. `cgi-bin/filetransfer?action=upload_material`：把图片传给微信图床，返回 `cdn_url`
2. `cgi-bin/operate_appmsg?sub=create&type=77`：把 `title0 / author0 / digest0 / content0 / cdn_url0` 这些字段存成草稿，返回 `appMsgId`

所以只要拿到登录 cookie 和 `token`，就可以照做，完全不必去点按钮。`token` 和 `ticket` 就摆在后台页面的 `window.wx.commonData` 里。

首次运行还是要你扫一次码——登录态存在 `~/.wxpub/mp-profile`，之后免扫（后台会话一般能撑几天）。

### 建议的使用阶梯

| 命令 | 做到哪一步 |
|---|---|
| `wxpub mp --dry-run` | 不登录，只算给你看：每篇多少字符、几张图、摘要多长 |
| `wxpub mp` | 全自动建草稿，打印每篇的草稿链接 |
| `wxpub mp --open-draft` | 建完直接把第一篇草稿页打开给你看 |
| `wxpub mp --editor --manual` | 万一内部接口变了：开编辑器填好，你点保存 |
| `wxpub preview` | 连浏览器都不开，只给一个复制按钮 |

### 可靠性说明

- **内部接口不是官方 API**，字段可能变。变了会报 `-2 参数不对`，那时候切 `--editor`
- **封面是硬要求**：`64513` 就是没封面。默认拿正文第一张够大的图当封面，用 `--cover` 可指定
- **登录态过期**报 `200003`，重跑一次扫码即可
- 我只验证到「按 wechatsync 的字段签名把请求发对」这一层（本地 mock 后端 12/12 通过：上传→建草稿→字段→换图床→错误码），**没有你的号，真实后台那一下我没法替你试**。第一次请用 `--open-draft` 看一眼
- 提交后只进**草稿箱**，绝不点发表

## 参考的开源实现

这套东西不是凭空摸出来的，两块关键做法来自两个跑得比较久的项目：

**[wechatsync/Wechatsync](https://github.com/wechatsync/Wechatsync)**（MIT，浏览器扩展）
- 公众号网页编辑器保存草稿时，自己就是 POST `cgi-bin/operate_appmsg?sub=create&type=77`，图片走 `cgi-bin/filetransfer?action=upload_material` → 于是「不进编辑器、直接建草稿」这条路成立
- `token` / `ticket` / `user_name` 都在后台页面的 `window.wx.commonData` 里
- 它整理的一整套 `ret` 错误码含义（标题超长、摘要超长、必须选封面、外链非法、登录态过期…）成了本工具错误提示的来源

**[gitcoffee-os/postbot](https://github.com/gitcoffee-os/postbot)**（Apache-2.0，多平台同步扩展）
- 公众号编辑器的真实选择器：标题 `textarea#title`、正文 `div.ProseMirror[contenteditable="true"]`（用占位文案「从这里开始写正文」认出它）、保存草稿 `#js_submit button`、封面 `.js_imagedialog` + `.js_upload_btn_container input[type=file]`、新建页 URL 带 `createType=0`
- 正文注入方式：**构造 `ClipboardEvent('paste')` 并塞一个自建 `DataTransfer`，直接派发到编辑器**。编辑器自己处理 paste，所以不必碰系统剪贴板。我在本机实测过这条：对「自己处理 paste 的编辑器」有效，对裸 `contenteditable` 无效（浏览器只认可信事件）——公众号编辑器正好属于前者，所以成了主路
- 顺序也很关键：**先把正文图片传到图床、替换成 `cdn_url`，再注入**，而不是指望编辑器在粘贴时替你传图

两条路现在共用同一套图片上传；`--editor` 则是「合成粘贴失败 → 退回系统剪贴板真实粘贴」的两级兜底。

## 命令参考

```bash
wxpub build <file.html> [--out dir] [--selector css] [--drop css] [--verbose]
wxpub preview <file.html|目录>          # 起 127.0.0.1 本地预览（复制按钮需要安全上下文）
wxpub compare <file.html>               # 生成对照图：左边原始、右边转换后，肉眼验收
wxpub push <file.html> [--cover a.jpg] [--thumb media_id] [--dry-run]
wxpub push <file.html> --title "…" --digest "…" --author "…"   # 覆盖取到的元信息
wxpub publish <file.html> --yes         # 建草稿 + 直接发表（不可逆，需发表权限）
wxpub batch <目录> --out-root ./out     # 批量转换，每篇一个目录
wxpub doctor                            # 自检 Chrome / 凭据 / 连通性
wxpub config show                       # 看配置（Secret 打码）
wxpub config set appid=wx... secret=...
```

常用选项：

| 选项 | 作用 |
|---|---|
| `--selector ".phone"` | 指定正文根。默认自动识别「装文字最多的那个容器」 |
| `--preset preview\|raw` | `preview` 强制剥离手机壳/提示条；`raw` 原样保留 |
| `--drop ".kicker"` | 额外剔掉的元素，可重复 |
| `--out <dir>` | 输出目录，默认在源文件旁生成 `<篇名>.wechat/` |
| `--dry-run` | 只生成将要提交的 JSON，不调微信接口 |

每篇产物：

```
<篇名>.wechat/
├── content.html     微信正文载荷（内联样式 + 图片）
├── preview.html     本地预览页（带「复制正文」按钮）
├── assets/          抽出来的图片（API 上传用）
├── meta.json        标题/摘要/作者/图片清单
├── report.json      转换报告：丢了什么、改写什么、超没超限
└── compare.png      （wxpub compare 才生成）
```

## 它到底改了什么

**标签**：`div/figure/article/header…` → `<section>`，`figcaption/dt/dd` → `<p>`，`small/cite/mark` → `<span>`；`script/style/link/svg/canvas/iframe/video/form/*` 直接删。

**样式**：全部内联。可继承属性只在和父级不同时写（省字符）；`margin/padding` 对 `p/h*/section/ul/ol/li` 强制写死，不赌微信的默认样式；`line-height` 换算成无单位比例（比 px 更抗字号缩放）。

**微信会丢的**，按规则降级并记进报告：

| 原样式 | 处理 |
|---|---|
| `position / float / z-index / transform / filter / animation` | 丢弃 |
| `background-image: url()` | 丢弃（微信不支持背景图，图片必须用 `<img>`） |
| `display: grid` | 降级 `block` |
| `::before / ::after` 带文字 | 物化成 `<span>`，样式照抄 |
| `@media` 媒体查询 | 按 414px 视口取其中一支 |
| `var(--x)` | 已解析成最终值 |
| 自定义字体 | 换成微信能渲染的系统字体栈 |

**图片**：`<img>` 统一 `display:block`；宽度接近容器就写成 `width:100%;height:auto`（自适应不同机型），小图标保留原尺寸。本地路径、`data:`、`http(s)` 都会抽成真实文件放进 `assets/`，并按内容哈希去重——同一张图只上传一次。

**载荷**：`content.html` 里图片是 `data:` URI（粘贴到编辑器时微信会自动转存）。`push` 时换成 `mmbiz.qpic.cn` 直链。上限 2 万字符 / 1MB，超了直接报错而不是让微信静默截断。

## 常见坑（都是踩过的）

- **`40164`**：调用 IP 不在白名单。报错里会打印你的出口 IP，复制进「设置与开发 → 基本配置 → IP白名单」，等 1 分钟。
- **`48001`**：账号没开通草稿箱/素材接口权限（个人未认证号就是这样）。走剪贴板路径。
- **没有封面推不了草稿**：`thumb_media_id` 是硬要求。默认取正文第一张「够大」的图当封面，用 `--cover` 指定别的。
- **`45002`**：正文超 2 万字符。通常是内联样式太啰嗦——先看 `report.json` 的字符数，必要时用 `--drop` 去掉冗余容器。
- **preview 的复制按钮没反应**：`file://` 不是安全上下文，`navigator.clipboard` 不可用。用 `wxpub preview` 起的本地服务访问就有（页面里还有 `execCommand` 兜底）。
- **发表不可逆**：`wxpub publish` 必须显式 `--yes`，否则只建草稿。

## 接进你现有的流水线

一篇一篇手工跑很蠢，所以支持批量：给一个目录（或 zip），它递归找 HTML，每篇一个输出目录。

```bash
wxpub batch ./articles --out-root ./out     # 只转换
wxpub mp    ./articles                      # 转换 + 逐篇建草稿
```

生成 HTML 的那一步后面直接接上 `wxpub mp`，就是「写完即进草稿箱」。本仓库自带的 `fixtures/demo.html` 是完整可跑的样例：

```bash
node bin/wxpub.js compare fixtures/demo.html     # 出对照图，看还原度
node bin/wxpub.js mp fixtures/demo.html --dry-run
```

## 开发

```bash
npm test                  # 19 个用例：转换不变量 + mock 微信后端全链路 + 错误话术
node test/mp-test.js      # 7 个用例：自动化动作链（本地模拟编辑器）
node test/mock-wechat.js  # 单起 mock 后端
```

结构：`src/page/extract.js` 是在浏览器里跑的压平器（读 computed style → 生成 HTML），`src/convert.js` 编排落盘，`src/wechat/` 是接口层，`src/page/preview.js` 是预览页模板。改动集中在 `src/spec.js`——微信允许哪些标签、哪些属性该丢，都那张表。

## 致谢

这个工具的实现思路大量来自两个跑得比较久的开源项目：

- [gitcoffee-os/postbot](https://github.com/gitcoffee-os/postbot)（Apache-2.0）——公众号编辑器选择器、正文注入方式
- [wechatsync/Wechatsync](https://github.com/wechatsync/Wechatsync)（MIT）——网页内部接口建草稿、错误码含义

## 许可

MIT，见 [LICENSE](LICENSE)。
