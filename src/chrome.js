import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const MAC = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
];
const LINUX = ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium'];
const WIN = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];

export function findChrome(explicit) {
  const list = [explicit, process.env.CHROME_PATH, ...MAC, ...LINUX, ...WIN].filter(Boolean);
  for (const p of list) {
    try { if (fs.existsSync(p)) return p; } catch { /* ignore */ }
  }
  return null;
}

export async function launch(opts = {}) {
  const executablePath = findChrome(opts.chrome);
  if (!executablePath) {
    throw new Error(
      '没找到 Chrome/Chromium。请安装 Google Chrome，或用 CHROME_PATH=/path/to/chrome 指定可执行文件路径。'
    );
  }
  const browser = await puppeteer.launch({
    executablePath,
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--allow-file-access-from-files',
      '--font-render-hinting=none',
      '--hide-scrollbars',
    ],
    defaultViewport: null,
  });
  return browser;
}

/** 打开本地 HTML，等图片与字体就绪，然后跑 fn(page) */
export async function withPage(htmlPath, options, fn) {
  const width = options.viewportWidth || 414;
  const browser = await launch(options);
  try {
    const page = await browser.newPage();
    await page.setViewport({ width, height: 900, deviceScaleFactor: 2 });
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
    await page.goto(pathToFileURL(htmlPath).href, { waitUntil: 'load', timeout: 30000 });
    await page.evaluate(async () => {
      if (document.fonts && document.fonts.ready) { try { await document.fonts.ready; } catch {} }
      const imgs = [...document.images];
      await Promise.all(imgs.map((i) => (i.complete ? null : new Promise((r) => { i.onload = i.onerror = r; }))));
    });
    return await fn(page);
  } finally {
    await browser.close().catch(() => {});
  }
}
