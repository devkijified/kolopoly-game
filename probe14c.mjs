// Throwaway probe: sweep tagline font size, report when each line fits.
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
const require2 = createRequire('/home/hatch/workspace/mobile-rig/package.json');
const puppeteer = require2('puppeteer-core');
const CHROME = '/home/hatch/workspace/mobile-rig/browsers/chrome/linux-155.0.8059.84/chrome-linux64/chrome';
const PORT = 4215;
const server = spawn('node', ['server.js'], { cwd: '/home/hatch/workspace/kolopoly-game', env: { ...process.env, PORT: String(PORT), KP_TEST: '1' }, stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 900));
const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--ignore-certificate-errors'] });
for (const W of [390, 360]) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: W, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await page.goto('http://127.0.0.1:' + PORT, { waitUntil: 'networkidle0' });
  await new Promise((r) => setTimeout(r, 600));
  const res = await page.evaluate(() => {
    const tag = document.querySelector('.tagline');
    const spans = [...document.querySelectorAll('.tagline .tl')];
    const out = [];
    for (const fs of [17, 16.5, 16, 15.5, 15, 14.5, 14]) {
      tag.style.fontSize = fs + 'px';
      const hs = spans.map((s) => Math.round(s.getBoundingClientRect().height));
      out.push({ fs, hs, fits: hs.every((h) => h <= 24) });
    }
    tag.style.fontSize = '';
    return out;
  });
  console.log('width', W, JSON.stringify(res));
  await ctx.close();
}
await browser.close();
server.kill();
process.exit(0);
