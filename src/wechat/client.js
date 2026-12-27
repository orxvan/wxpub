import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const API_BASE = process.env.WXPUB_API_BASE || 'https://api.weixin.qq.com';
const TOKEN_PATH = path.join(os.homedir(), '.wxpub', 'tokens.json');
const TIMEOUT = 20000;

export class WeChatError extends Error {
  constructor({ errcode, errmsg, endpoint, hint }) {
    super(hint ? `${errmsg}（errcode ${errcode}）\n  ${hint}` : `${errmsg}（errcode ${errcode}）`);
    this.name = 'WeChatError';
    this.errcode = errcode;
    this.errmsg = errmsg;
    this.endpoint = endpoint;
    this.hint = hint;
  }
}

const HINTS = {
  '-1': '微信侧系统繁忙，稍等几分钟重试。',
  '40001': 'AppSecret 不对，或 access_token 已失效。去公众平台「设置与开发 → 基本配置」核对，或 wxpub config set secret=... 重新填。',
  '40013': 'AppID 格式不对，检查是否复制错了（应为 wx 开头的 18 位）。',
  '40007': 'media_id 无效：封面素材可能已被删除，或不是本账号上传的永久素材。换一张封面重试。',
  '40125': 'AppSecret 无效或已被重置。',
  '40164': '调用 IP 不在白名单。把这次报错里的 IP 加进「设置与开发 → 基本配置 → IP白名单」，保存后等 1 分钟重试。',
  '41002': 'AppID 为空。',
  '42001': 'access_token 过期（已自动重试过一次）。',
  '48001': '这个接口当前账号没有权限：草稿箱/素材接口需要「已认证」的订阅号或服务号。个人未认证号走不了 API，请用 wxpub preview 的剪贴板路径。',
  '45002': '正文超长：draft/add 的 content 上限是 2 万字符、1MB。拆成多篇，或精简排版样式。',
  '45003': '标题超长：微信标题上限 64 字。',
  '45004': '摘要超长：上限 120 字。',
  '45009': '接口调用频率超限（多数接口每天有配额），明天再试或减少批量。',
  '45028': '群发/发表额度已用完。',
  '45110': '一次提交的图片太多，分批上传。',
  '40009': '图片大小不合规：正文图 ≤1MB 且 ≤ 长宽限制，封面图 ≤10MB。压缩后再试。',
  '53404': '账号被限制，无法发表。去公众平台看站内信。',
  '61010': '已发表内容不能重复发表。',
  '45040': '需要开启「留言」功能才能设置评论参数。',
};

function hintFor(errcode, errmsg) {
  return HINTS[String(errcode)] || HINTS[String(errcode).slice(0, 5)];
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class WeChatClient {
  constructor({ appid, secret, apiBase } = {}) {
    this.appid = appid;
    this.secret = secret;
    this.base = (apiBase || API_BASE).replace(/\/$/, '');
    this._token = null;
  }

  // ---------- token ----------
  readTokenCache() {
    try {
      const all = JSON.parse(fs.readFileSync(TOKEN_PATH, 'utf8'));
      return all[this.appid] || null;
    } catch { return null; }
  }

  writeTokenCache(entry) {
    let all = {};
    try { all = JSON.parse(fs.readFileSync(TOKEN_PATH, 'utf8')); } catch { /* ignore */ }
    all[this.appid] = entry;
    fs.mkdirSync(path.dirname(TOKEN_PATH), { recursive: true });
    fs.writeFileSync(TOKEN_PATH, JSON.stringify(all, null, 2), { mode: 0o600 });
  }

  async token(force = false) {
    if (!force && this._token) return this._token;
    const cached = this.readTokenCache();
    if (!force && cached && cached.expiresAt > Date.now() + 5 * 60 * 1000) {
      this._token = cached.token;
      return this._token;
    }
    const url = `${this.base}/cgi-bin/token?grant_type=client_credential&appid=${encodeURIComponent(this.appid)}&secret=${encodeURIComponent(this.secret)}`;
    const data = await this.rawCall(url, { method: 'GET' }, 'cgi-bin/token');
    this._token = data.access_token;
    this.writeTokenCache({ token: data.access_token, expiresAt: Date.now() + (data.expires_in || 7200) * 1000 });
    return this._token;
  }

  async rawCall(url, init = {}, endpoint = '') {
    let res;
    try {
      res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT) });
    } catch (err) {
      throw new Error(`连不上微信接口（${endpoint}）：${err.message}\n  检查网络/代理；如果是自建代理，确认它转发到 api.weixin.qq.com。`);
    }
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); }
    catch {
      throw new Error(`微信返回了非 JSON 响应（${endpoint}，HTTP ${res.status}）：${text.slice(0, 200)}`);
    }
    if (data && data.errcode) {
      throw new WeChatError({
        errcode: data.errcode,
        errmsg: data.errmsg || '微信接口报错',
        endpoint,
        hint: hintFor(data.errcode, data.errmsg),
      });
    }
    return data;
  }

  async call(endpoint, { method = 'POST', query = {}, body, form, retryOnToken = true } = {}) {
    const token = await this.token();
    const qs = new URLSearchParams({ access_token: token, ...query }).toString();
    const url = `${this.base}/${endpoint}?${qs}`;
    const init = { method };
    if (form) init.body = form;
    else if (body !== undefined) {
      init.headers = { 'content-type': 'application/json' };
      init.body = JSON.stringify(body);
    }
    try {
      return await this.rawCall(url, init, endpoint);
    } catch (err) {
      const stale = err instanceof WeChatError && ['40001', '42001', '40014'].includes(String(err.errcode));
      if (stale && retryOnToken) {
        await this.token(true);
        return this.call(endpoint, { method, query, body, form, retryOnToken: false });
      }
      if (err instanceof WeChatError && String(err.errcode) === '-1' && retryOnToken) {
        await sleep(1500);
        return this.call(endpoint, { method, query, body, form, retryOnToken: false });
      }
      throw err;
    }
  }

  // ---------- 素材 ----------
  /** 正文内图片上传：返回 mmbiz.qpic.cn 直链，不占永久素材额度 */
  async uploadContentImage(buf, filename, mime = 'image/jpeg') {
    const fd = new FormData();
    fd.append('media', new Blob([buf], { type: mime }), filename);
    const data = await this.call('cgi-bin/media/uploadimg', { form: fd });
    if (!data.url) throw new Error('uploadimg 没有返回 url：' + JSON.stringify(data).slice(0, 200));
    return data.url;
  }

  /** 永久图片素材：封面（thumb_media_id）必须来自这里 */
  async addImageMaterial(buf, filename, mime = 'image/jpeg') {
    const fd = new FormData();
    fd.append('media', new Blob([buf], { type: mime }), filename);
    const data = await this.call('cgi-bin/material/add_material', { query: { type: 'image' }, form: fd });
    if (!data.media_id) throw new Error('add_material 没有返回 media_id：' + JSON.stringify(data).slice(0, 200));
    return { mediaId: data.media_id, url: data.url };
  }

  // ---------- 草稿 / 发表 ----------
  async createDraft(article) {
    const data = await this.call('cgi-bin/draft/add', { body: { articles: [article] } });
    if (!data.media_id) throw new Error('draft/add 没有返回 media_id：' + JSON.stringify(data).slice(0, 200));
    return data.media_id;
  }

  async submitPublish(mediaId) {
    const data = await this.call('cgi-bin/freepublish/submit', { body: { media_id: mediaId } });
    return data;
  }

  async publishStatus(publishId) {
    return this.call('cgi-bin/freepublish/get', { body: { publish_id: publishId } });
  }

  async listDrafts({ offset = 0, count = 10 } = {}) {
    return this.call('cgi-bin/draft/batchget', { body: { offset, count, no_content: 1 } });
  }

  async deleteDraft(mediaId) {
    return this.call('cgi-bin/draft/delete', { body: { media_id: mediaId } });
  }
}
