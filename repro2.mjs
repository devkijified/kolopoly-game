// Scratch repro 2: instrumented phase jump.
import { createRequire } from 'node:module';
import { spawn } from 'child_process';
const require2 = createRequire('/home/hatch/workspace/mobile-rig/package.json');
const puppeteer = require2('puppeteer-core');
const CHROME = '/home/hatch/workspace/mobile-rig/browsers/chrome/linux-155.0.8059.84/chrome-linux64/chrome';
const PORT = 4409;
const BASE = 'http://127.0.0.1:' + PORT;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let serverLog = '';
const server = spawn(process.execPath, ['server.js'], {
  cwd: new URL('.', import.meta.url).pathname,
  env: { ...process.env, PORT: String(PORT), KP_TEST: '1' },
  stdio: ['ignore', 'pipe', 'pipe']
});
server.stdout.on('data', (d) => { serverLog += d; });
server.stderr.on('data', (d) => { serverLog += '[ERR] ' + d; });
await new Promise((res) => server.stdout.on('data', (d) => { if (String(d).includes('listening')) res(); }));
const browser = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox', '--disable-dev-shm-usage', '--no-proxy-server', '--ignore-certificate-errors'] });
const errors = [];
try {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  await page.setUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1');
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  const S = () => page.evaluate(() => window.__kolopolyState());
  const send = (type, obj) => page.evaluate((t, o) => window.__kolopolySend(t, o), type, obj || {});
  await page.goto(BASE, { waitUntil: 'networkidle0' });
  await page.bringToFront();
  await page.evaluate(() => { document.getElementById('nameIn').value = ''; });
  await page.type('#nameIn', 'Ada');
  await page.click('#createBtn');
  await page.waitForFunction(() => { const s = window.__kolopolyState(); return s && s.status === 'lobby'; }, { timeout: 15000, polling: 200 });
  await page.click('#addBotBtn');
  await sleep(700);
  await page.click('#addBotBtn');
  await page.waitForFunction(() => { const s = window.__kolopolyState(); return s && s.players.length === 3; }, { timeout: 15000, polling: 200 });
  await page.click('#startBtn');
  await page.waitForFunction(() => { const s = window.__kolopolyState(); return s && s.status === 'playing' && !!s.inf; }, { timeout: 20000, polling: 200 });
  console.log('playing, phase', (await S()).inf.phase);
  await sleep(3500); // let countdown finish
  for (const ph of [2, 5]) {
    await send('test_phase', { phase: ph });
    for (let i = 0; i < 10; i++) {
      await sleep(700);
      const st = await S().catch(() => null);
      console.log('poll ph' + ph, i, st ? ('inf=' + (st.inf && st.inf.phase) + ' turnPhase=' + st.phase + ' status=' + st.status + ' paused=' + st.paused) : 'no state');
      if (st && st.inf && st.inf.phase === ph) break;
    }
    const snap = await page.evaluate(() => {
      const bar = document.getElementById('actionBar');
      return { barBtns: bar ? Array.from(bar.querySelectorAll('button')).map((b) => b.id) : [], barText: bar ? bar.textContent.trim().slice(0, 90) : '' };
    });
    console.log('after phase', ph, JSON.stringify(snap), 'errors:', errors.length ? errors.slice(0, 6) : 'none');
    await page.screenshot({ path: 'shots/repro2-phase' + ph + '.png' });
  }
} finally {
  await browser.close().catch(() => {});
  server.kill();
  console.log('PAGE ERRORS:', errors.length ? errors.slice(0, 12) : 'none');
  const errLines = serverLog.split('\n').filter((l) => l.includes('ERR') || /error|Error/i.test(l));
  console.log('SERVER ERRORS:', errLines.length ? errLines.slice(0, 12).join('\n') : 'none');
}
