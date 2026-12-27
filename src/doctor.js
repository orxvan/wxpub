import fs from 'node:fs';
import path from 'node:path';
import { findChrome } from './chrome.js';
import { loadConfig, CONFIG_PATH } from './config.js';
import { WeChatClient } from './wechat/client.js';

const ok = (s) => `  \x1b[32m✓\x1b[0m ${s}`;
const bad = (s) => `  \x1b[31m✗\x1b[0m ${s}`;
const info = (s) => `  \x1b[2m·\x1b[0m ${s}`;

export async function doctor(flags = {}) {
  const out = [];
  out.push('\x1b[1mwxpub 自检\x1b[0m\n');

  const nodeOk = Number(process.versions.node.split('.')[0]) >= 20;
  out.push(nodeOk ? ok(`Node ${process.versions.node}`) : bad(`Node ${process.versions.node}（需要 ≥ 20）`));

  const chrome = findChrome(flags.chrome);
  out.push(chrome ? ok(`Chrome：${chrome}`) : bad('没找到 Chrome：装一个，或 export CHROME_PATH=...'));

  try {
    fs.accessSync(process.cwd(), fs.constants.W_OK);
    out.push(ok(`当前目录可写：${process.cwd()}`));
  } catch {
    out.push(bad(`当前目录不可写：${process.cwd()}`));
  }

  const cfg = loadConfig();
  out.push('');
  out.push('\x1b[1m公众号凭据\x1b[0m');
  if (!cfg.appid || !cfg.secret) {
    out.push(info(`未配置（配置位置 ${CONFIG_PATH}）`));
    out.push(info('不配也能用：wxpub build / wxpub preview 走剪贴板路径'));
    out.push(info('要直推草稿箱：wxpub config set appid=wx... secret=...'));
  } else {
    out.push(ok(`AppID ${cfg.appid.slice(0, 6)}…（Secret 已设置）`));
    const client = new WeChatClient({ appid: cfg.appid, secret: cfg.secret, apiBase: flags.apiBase || cfg.apiBase });
    try {
      const t0 = Date.now();
      await client.token(true);
      out.push(ok(`access_token 获取成功（${Date.now() - t0}ms）`));
    } catch (err) {
      out.push(bad(err.message));
      if (err.errcode === 40164) {
        const ip = /(\d+\.\d+\.\d+\.\d+)/.exec(err.errmsg || '');
        if (ip) out.push(info(`要把 ${ip[1]} 加进 设置与开发 → 基本配置 → IP白名单`));
      }
    }
  }
  out.push('');
  console.log(out.join('\n'));
  return { text: out.join('\n') };
}
