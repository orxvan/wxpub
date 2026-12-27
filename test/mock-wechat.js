// 假的微信后端：只为验证 wxpub 的调用顺序、multipart 形态、载荷字段。
import http from 'node:http';

export function startMock({ port = 0, fail } = {}) {
  const state = { uploads: [], materials: [], drafts: [], publishes: [], calls: [] };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      const send = (code, obj) => {
        res.writeHead(code, { 'content-type': 'application/json' });
        res.end(JSON.stringify(obj));
      };
      state.calls.push({ path: url.pathname, method: req.method, bytes: raw.length });
      if (url.pathname === '/__state') return send(200, state);
      if (fail) return send(200, { errcode: fail.errcode, errmsg: fail.errmsg });
      const token = url.searchParams.get('access_token');
      if (url.pathname !== '/cgi-bin/token' && token !== 'MOCK_TOKEN') {
        return send(200, { errcode: 40001, errmsg: 'invalid credential' });
      }
      switch (url.pathname) {
        case '/cgi-bin/token':
          return send(200, { access_token: 'MOCK_TOKEN', expires_in: 7200 });
        case '/cgi-bin/media/uploadimg': {
          const isMultipart = /multipart\/form-data/.test(req.headers['content-type'] || '');
          const hasField = raw.includes(Buffer.from('name="media"'));
          state.uploads.push({ isMultipart, hasField, bytes: raw.length });
          const id = String(state.uploads.length).padStart(2, '0');
          return send(200, { url: `https://mmbiz.qpic.cn/mock/img${id}.jpg` });
        }
        case '/cgi-bin/material/add_material': {
          const mediaId = 'PERM_MEDIA_' + (state.materials.length + 1);
          state.materials.push({ mediaId, bytes: raw.length });
          return send(200, { media_id: mediaId, url: 'https://mmbiz.qpic.cn/mock/cover.jpg' });
        }
        case '/cgi-bin/draft/add': {
          const body = JSON.parse(raw.toString('utf8'));
          state.drafts.push(body);
          return send(200, { media_id: 'DRAFT_' + state.drafts.length });
        }
        case '/cgi-bin/freepublish/submit': {
          state.publishes.push(JSON.parse(raw.toString('utf8')));
          return send(200, { publish_id: 'PUB_MOCK_1' });
        }
        case '/cgi-bin/freepublish/get':
          return send(200, { publish_status: 0, article_id: 'ART_MOCK' });
        case '/cgi-bin/draft/batchget':
          return send(200, { item: [] });
        default:
          return send(404, { errcode: 404, errmsg: 'no such endpoint' });
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      const { port: p } = server.address();
      resolve({ server, state, base: `http://127.0.0.1:${p}`, close: () => new Promise((r) => server.close(r)) });
    });
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const m = await startMock({ port: Number(process.env.PORT || 8099) });
  console.log('mock wechat listening on', m.base);
}
