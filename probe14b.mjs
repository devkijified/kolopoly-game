// Throwaway probe: landing geometry measurements.
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
const require2 = createRequire('/home/hatch/workspace/mobile-rig/package.json');
const puppeteer = require2('puppeteer-core');
const CHROME = '/home/hatch/workspace/mobile-rig/browsers/chrome/linux-155.0.8059.84/chrome-linux64/chrome';
const PORT = 4214;
const server = spawn('node', ['server.js'], { cwd: '/home/hatch/workspace/kolopoly-game', env: { ...process.env, PORT: String(PORT), KP_TEST: '1' }, stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 900));
const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--ignore-certificate-errors'] });
const ctx = await browser.createBrowserContext();
const page = await ctx.newPage();
await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
await page.setUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1');
await page.goto('http://127.0.0.1:' + PORT, { waitUntil: 'networkidle0' });
await new Promise((r) => setTimeout(r, 1500));
const m = await page.evaluate(() => {
  const r = (el) => { const b = el.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom), h: Math.round(b.height), w: Math.round(b.width) }; };
  const row = document.getElementById('gameModeRow');
  const picks = [...document.querySelectorAll('#gameModeRow .mode-pick')];
  const cs = getComputedStyle(row);
  const labels = [...document.querySelectorAll('#joinCard > label, #joinCard > div > label, #hostOptions > label')].map((l) => ({ t: l.textContent.slice(0, 22), mt: getComputedStyle(l).marginTop }));
  const tl = [...document.querySelectorAll('.tagline .tl')].map((s) => ({ text: s.textContent.slice(0, 20), h: Math.round(s.getBoundingClientRect().height), w: Math.round(s.getBoundingClientRect().width) }));
  return {
    rowDisplay: cs.display, rowAlign: cs.alignItems, rowRect: r(row),
    picks: picks.map((p) => ({ cls: p.className, rect: r(p), h100: getComputedStyle(p).height, alignSelf: getComputedStyle(p).alignSelf })),
    labels, tl,
    taglineFont: getComputedStyle(document.querySelector('.tagline')).fontSize,
    presetLabelMt: getComputedStyle(document.querySelector('#presetRow label')).marginTop,
    chips: r(document.querySelector('.phase-chips'))
  };
});
console.log(JSON.stringify(m, null, 1));
await browser.close();
server.kill();
process.exit(0);
