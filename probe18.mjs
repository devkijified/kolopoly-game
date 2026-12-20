// probe18: measure the re-engineered first screen at 390 and 360.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
const require2 = createRequire('/home/hatch/workspace/mobile-rig/package.json');
const puppeteer = require2('puppeteer-core');
const CHROME = '/home/hatch/workspace/mobile-rig/browsers/chrome/linux-155.0.8059.84/chrome-linux64/chrome';
const PORT = 4231;
const srv = spawn('node', ['server.js'], { cwd: '/home/hatch/workspace/kolopoly-game' }, { env: { ...process.env, PORT: String(PORT), KP_TEST: '1' }, stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 900));
const browser = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox', '--ignore-certificate-errors', '--use-gl=swiftshader', '--disable-crashpad', '--disable-dev-shm-usage', '--user-data-dir=/tmp/kphome/profile'] });
async function measure(w) {
  const page = await browser.newPage();
  await page.emulate({ viewport: { width: w, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' });
  await page.goto('http://127.0.0.1:' + PORT + '/', { waitUntil: 'networkidle0' });
  await new Promise((r) => setTimeout(r, 700));
  const out = await page.evaluate(() => {
    const r = (id) => { const el = document.getElementById(id); if (!el) return null; const b = el.getBoundingClientRect(); return [Math.round(b.top), Math.round(b.bottom)]; };
    const mb = document.querySelector('#gameModeRow .mode-pick').getBoundingClientRect();
    const tg = document.getElementById('tokenGrid').getBoundingClientRect();
    return { name: r('nameIn'), code: r('codeIn'), join: r('joinBtn'), quick: r('quickBtn'), create: r('createBtn'), modeBottom: Math.round(mb.bottom), token: [Math.round(tg.top), Math.round(tg.bottom)], settings: r('settingsToggle'), card: r('joinCard') };
  });
  console.log(w + 'px:', JSON.stringify(out));
  await page.close();
}
await measure(390);
await measure(360);
await browser.close();
srv.kill();
