import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { exec } from 'node:child_process';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.svg': 'image/svg+xml',
};

export function servePreview(rootDir, opts = {}) {
  const root = path.resolve(rootDir);
  if (!fs.existsSync(root)) throw new Error('目录不存在：' + root);
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        const url = decodeURIComponent((req.url || '/').split('?')[0]);
        let file = path.join(root, url === '/' ? 'preview.html' : url);
        if (!path.resolve(file).startsWith(root)) { res.writeHead(403).end('forbidden'); return; }
        if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'preview.html');
        if (!fs.existsSync(file)) { res.writeHead(404).end('not found: ' + url); return; }
        res.writeHead(200, { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' });
        fs.createReadStream(file).pipe(res);
      } catch (err) {
        res.writeHead(500).end(String(err.message));
      }
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      const url = `http://127.0.0.1:${port}/`;
      console.log(`\n预览已启动：${url}`);
      console.log('（本地预览服务提供安全上下文，页面里的「复制正文」按钮才能直接用）');
      console.log('按 Ctrl+C 结束。\n');
      if (opts.open !== false) {
        const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start ""' : 'xdg-open';
        exec(`${cmd} ${url}`, () => {});
      }
      resolve({ url, server });
    });
  });
}
