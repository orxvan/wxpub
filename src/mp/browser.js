import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { findChrome } from '../chrome.js';

export const DEFAULT_PROFILE = path.join(os.homedir(), '.wxpub', 'mp-profile');
export const MP_HOME = 'https://mp.weixin.qq.com/';

/**
 * 用独立 profile 起一个带界面的 Chrome：第一次扫码登录后，登录态留在 profile 里，
 * 之后每次都能直接进后台，不需要再扫。
 */
export async function launchPersistent({ profileDir = DEFAULT_PROFILE, chrome, headless = false } = {}) {
  const executablePath = findChrome(chrome);
  if (!executablePath) throw new Error('没找到 Chrome。装一个 Google Chrome，或 export CHROME_PATH=...');
  fs.mkdirSync(profileDir, { recursive: true });
  const browser = await puppeteer.launch({
    executablePath,
    headless,
    userDataDir: profileDir,
    defaultViewport: null,
    args: [
      '--no-sandbox',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-blink-features=AutomationControlled',
      '--window-size=1440,960',
      '--lang=zh-CN',
    ],
    ignoreDefaultArgs: ['--enable-automation'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  // 后台偶尔弹原生 confirm/alert，默认会卡住整个流程，这里记一笔并放行
  page.on('dialog', async (d) => {
    console.log(`  \x1b[33m!\x1b[0m 页面弹窗（${d.type()}）：${d.message().slice(0, 80)} → 自动确认`);
    await d.accept().catch(() => {});
  });
  return { browser, page };
}

const LOGIN_MARKERS = {
  // 出现这些 → 还没登录
  out: ['扫码登录', '请使用微信扫描二维码', 'login__type__container', 'js_qrcode', 'qrcode'],
  // 出现这些 → 已经登录
  in: ['cgi-bin/home', 'account__nickname', 'js_mp_name', 'weui-desktop-menu', 'token='],
};

export async function loginState(page) {
  const url = page.url();
  if (/\/cgi-bin\/home/.test(url)) return 'in';
  const probe = await page.evaluate(() => {
    const html = document.documentElement ? document.documentElement.outerHTML : '';
    const text = document.body ? document.body.innerText.slice(0, 4000) : '';
    return {
      hasQr: !!document.querySelector('#js_qrcode, .login__type__container, img[src*="qrcode"]'),
      hasNav: !!document.querySelector('a[href*="token="], .weui-desktop-menu, .weui-desktop-account__nickname'),
      text,
    };
  }).catch(() => ({ hasQr: false, hasNav: false, text: '' }));
  if (probe.hasNav && !probe.hasQr) return 'in';
  if (probe.hasQr) return 'out';
  if (/扫码登录|请使用微信扫描/.test(probe.text)) return 'out';
  return 'unknown';
}

/** 等登录完成。浏览器是带界面的，让用户扫码即可。 */
export async function waitForLogin(page, { timeoutMs = 300000, say = () => {} } = {}) {
  const start = Date.now();
  let announced = false;
  say('等你扫码登录（登录一次，之后会自动复用登录态）…');
  while (Date.now() - start < timeoutMs) {
    const state = await loginState(page);
    if (state === 'in') {
      say('登录成功 ✓');
      return true;
    }
    if (state === 'out' && !announced) {
      announced = true;
      say('请用微信扫浏览器里的二维码；扫完后脚本会自动继续。');
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  return false;
}

/** 从后台页面里的链接扒出 token（新建图文要用） */
export async function findToken(page) {
  const token = await page.evaluate(() => {
    const a = document.querySelector('a[href*="token="]');
    if (a) {
      const m = /token=(\d+)/.exec(a.getAttribute('href') || '');
      if (m) return m[1];
    }
    try {
      const v = window.localStorage.getItem('token');
      if (v && /^\d+$/.test(v)) return v;
    } catch { /* ignore */ }
    return '';
  }).catch(() => '');
  return token || '';
}

/** 后台把 token/ticket 等塞在 window.wx.commonData 里，直接读比解析 HTML 稳 */
export async function readCommonData(page) {
  return page.evaluate(() => {
    const d = window.wx && window.wx.commonData && window.wx.commonData.data;
    if (!d) return null;
    return { token: d.t || '', ticket: d.ticket || '', userName: d.user_name || '', svrTime: d.time || '' };
  }).catch(() => null);
}

export async function goHome(page) {
  await page.goto(MP_HOME, { waitUntil: 'domcontentloaded', timeout: 40000 });
  await new Promise((r) => setTimeout(r, 1200));
}
