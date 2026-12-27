// 公众号后台的「网页内部接口」。
// 参考 wechatsync/Wechatsync 的做法（MIT）：它不进编辑器点按钮，而是直接调用
// 编辑器自己发出的那两个请求 ——
//   1. cgi-bin/filetransfer   上传图片到微信图床
//   2. cgi-bin/operate_appmsg 建/改草稿
// 好处是：不依赖编辑器 DOM，不会因为改版而失效；用的是你自己的登录态 cookie。
// 代价是：这是网页内部接口，字段可能变。

const ERRORS = {
  64702: '标题超过 64 字上限',
  64703: '摘要超过 120 字上限',
  64513: '保存前必须选封面：在正文里放一张图，或用 --cover 指定',
  64507: '正文里不能有站外链接（只有公众号相关链接可以）',
  64562: '正文里不能有非 mp.weixin.qq.com 域名的链接',
  64508: '原文链接有风险，被拦了',
  64515: '这个草稿不是最新版本，重新打开再存',
  64705: '内容超出字数，需要精简',
  10806: '正文命中内容安全审核',
  10801: '标题命中内容安全审核',
  10804: '摘要命中内容安全审核',
  200003: '登录态过期，重跑一次扫码即可',
  220001: '"素材管理"存储已满，删点旧素材',
  220002: '图片库存储已满',
  412: '图文中含非法外链',
  420001: '封面不支持 GIF，换一张',
  '-1': '微信侧系统错误，稍后重试',
  '-2': '参数不对，可能是内部接口字段变了',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class MpWebApi {
  constructor({ base = 'https://mp.weixin.qq.com', cookies = [], token, ticket, userName, svrTime }) {
    this.base = base.replace(/\/$/, '');
    this.cookie = cookies.map((c) => `${c.name}=${c.value}`).join('; ');
    this.token = token;
    this.ticket = ticket;
    this.userName = userName;
    this.svrTime = svrTime;
  }

  async #call(path, init = {}) {
    const url = path.startsWith('http') ? path : `${this.base}${path}`;
    let res;
    try {
      res = await fetch(url, {
        ...init,
        headers: { cookie: this.cookie, referer: `${this.base}/`, 'user-agent': 'Mozilla/5.0', ...(init.headers || {}) },
        signal: AbortSignal.timeout(30000),
      });
    } catch (err) {
      throw new Error(`连不上公众号后台：${err.message}`);
    }
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); }
    catch { throw new Error(`后台返回非 JSON（HTTP ${res.status}）：${text.slice(0, 160)}`); }
    const ret = data?.base_resp?.ret ?? data?.ret ?? data?.errcode;
    if (ret !== undefined && Number(ret) !== 0) {
      const msg = data?.base_resp?.err_msg || data?.errmsg || `ret=${ret}`;
      const hint = ERRORS[String(ret)];
      const e = new Error(hint ? `${hint}（${msg}, ret=${ret}）` : `${msg}（ret=${ret}）`);
      e.ret = ret;
      throw e;
    }
    return data;
  }

  /** 图片上传到微信图床（编辑器用的就是这条），返回 cdn_url */
  async uploadImage(buf, filename, mime = 'image/jpeg') {
    const fd = new FormData();
    fd.append('type', mime);
    fd.append('id', String(Date.now()));
    fd.append('name', filename);
    fd.append('lastModifiedDate', new Date().toString());
    fd.append('size', String(buf.length));
    fd.append('file', new Blob([buf], { type: mime }), filename);
    const qs = new URLSearchParams({
      action: 'upload_material', f: 'json', scene: '8', writetype: 'doublewrite', groupid: '1',
      ticket_id: this.userName || '', ticket: this.ticket || '', svr_time: String(this.svrTime || ''),
      token: this.token, lang: 'zh_CN', seq: String(Date.now()), t: String(Math.random()),
    });
    const data = await this.#call(`/cgi-bin/filetransfer?${qs}`, { method: 'POST', body: fd });
    const url = data.cdn_url || data.url;
    if (!url) throw new Error('图片上传没返回 cdn_url：' + JSON.stringify(data).slice(0, 200));
    return { url, content: data.content || '' };
  }

  /** 建草稿。返回 appMsgId */
  async createDraft({ title, author = '', digest = '', content, sourceUrl = '', coverUrl = '', showCover = '0' }) {
    const body = new URLSearchParams({
      token: this.token,
      lang: 'zh_CN',
      f: 'json',
      ajax: '1',
      random: String(Math.random()),
      AppMsgId: '',
      count: '1',
      data_seq: '0',
      operate_from: 'Chrome',
      isnew: '0',
      title0: title,
      author0: author,
      writerid0: '0',
      fileid0: '',
      digest0: digest,
      auto_gen_digest0: digest ? '0' : '1',
      content0: content,
      sourceurl0: sourceUrl,
      need_open_comment0: '0',
      only_fans_can_comment0: '0',
      cdn_url0: coverUrl,
      cdn_235_1_url0: coverUrl,
      cdn_1_1_url0: coverUrl,
      cdn_url_back0: '',
      crop_list0: coverUrl ? '[]' : '',
      show_cover_pic0: showCover,
      is_video_recommend0: '-1',
      dot0: '{}',
      share_imageinfo0: '{"list":[]}',
      categories_list0: '[]',
      sections0: '[]',
      compose_info0: '{"list":[]}',
    });
    const qs = new URLSearchParams({ t: 'ajax-response', sub: 'create', type: '77', token: this.token, lang: 'zh_CN' });
    const data = await this.#call(`/cgi-bin/operate_appmsg?${qs}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
    });
    const appMsgId = data.appMsgId || data.app_msg_id;
    if (!appMsgId) throw new Error('建草稿没返回 appMsgId：' + JSON.stringify(data).slice(0, 240));
    return appMsgId;
  }

  draftUrl(appMsgId) {
    return `${this.base}/cgi-bin/appmsg?t=media/appmsg_edit&action=edit&type=77&appmsgid=${appMsgId}&token=${this.token}&lang=zh_CN`;
  }
}

export { ERRORS, sleep };
