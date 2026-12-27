import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const CONFIG_DIR = path.join(os.homedir(), '.wxpub');
export const CONFIG_PATH = path.join(CONFIG_DIR, 'config.json');
export const CONFIG_HINT = CONFIG_PATH;

const DEFAULTS = {
  appid: '', secret: '', author: '', selector: '', preset: 'auto',
  defaultSource: '', publishPermitted: null,
};

export function loadConfig() {
  let file = {};
  try { file = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch { /* 首次运行没有配置 */ }
  const cfg = { ...DEFAULTS, ...file };
  cfg.appid = process.env.WXPUB_APPID || cfg.appid || '';
  cfg.secret = process.env.WXPUB_SECRET || cfg.secret || '';
  cfg.author = process.env.WXPUB_AUTHOR || cfg.author || '';
  return cfg;
}

export function saveConfig(patch) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  let file = {};
  try { file = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch { /* ignore */ }
  const next = { ...file, ...patch };
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2), { mode: 0o600 });
  try { fs.chmodSync(CONFIG_PATH, 0o600); } catch { /* ignore */ }
  return next;
}

export function requireCredentials() {
  const cfg = loadConfig();
  if (!cfg.appid || !cfg.secret) {
    throw new Error(
      '还没有配置公众号凭据。\n' +
      '  公众平台 → 设置与开发 → 基本配置，拿 AppID 和 AppSecret，然后：\n' +
      '    wxpub config set appid=wxxxxxxxxxxxxxxxx secret=xxxxxxxx\n' +
      '  或临时用环境变量：WXPUB_APPID=xx WXPUB_SECRET=yy wxpub push a.html\n' +
      '  （只推草稿不需要登录态；不配凭据也能用 wxpub build / wxpub preview 走剪贴板路径）'
    );
  }
  return cfg;
}
