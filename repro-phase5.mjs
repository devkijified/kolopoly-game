// Scratch repro: Inflation game, jump to phases 5/6/7, watch the action bar.
import { createRequire } from 'node:module';
import { spawn } from 'child_process';
import fs from 'fs';

const RIG_PKG = '/home/hatch/workspace/mobile-rig/package.json';
const RIG_CHROME = '/home/hatch/workspace/mobile-rig/browsers/chrome/linux-155.0.8059.84/chrome-linux64/chrome';
const require2 = createRequire(RIG_PKG);
const puppeteer = require2('puppeteer-core');
const PORT = 4407;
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

const browser = await puppeteer.launch({
  executablePath: RIG_CHROME,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--no-proxy-server', '--ignore-certificate-errors']
});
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
  async function waitState(pred, label, ms) {
    await page.waitForFunction((s) => {
      const st = window.__kolopolyState();
      if (!st) return false;
      return eval(s)(st);
    }, { timeout: ms || 15000, polling: 200 }, pred.toString()).catch(() => { throw new Error('waitState timeout: ' + label); });
  }

  await page.goto(BASE, { waitUntil: 'networkidle0' });
  await page.bringToFront().catch(() => {});
  await page.evaluate(() => { document.getElementById('nameIn').value = ''; });
  await page.type('#nameIn', 'Ada');
  // Default mode is Inflation (landing default). Create, add 2 bots, start.
  await page.click('#createBtn');
  await waitState((s) => s.status === 'lobby', 'lobby');
  await page.click('#addBotBtn');
  await sleep(600);
  await page.click('#addBotBtn');
  await waitState((s) => s.players.length === 3, '3 players');
  await page.click('#startBtn');
  await waitState((s) => s.status === 'playing', 'playing');
  console.log('game started, inf phase', (await S()).inf.phase);
  await sleep(3500); // countdown finishes
  console.log('errors after start:', errors.length ? errors.slice(0, 5) : 'none');

  async function snapshot(tag) {
    const snap = await page.evaluate(() => {
      const st = window.__kolopolyState();
      const bar = document.getElementById('actionBar');
      const sec = document.getElementById('secondaryBar');
      const btns = bar ? Array.from(bar.querySelectorAll('button')).map((b) => b.id) : [];
      const secBtns = sec ? Array.from(sec.querySelectorAll('button')).map((b) => b.id) : [];
      const me = st ? st.players.find((p) => p.id === st.turnPlayerId) : null;
      return {
        infPhase: st && st.inf ? st.inf.phase : null,
        turnPhase: st ? st.phase : null,
        status: st ? st.status : null,
        turnPlayer: me ? me.name : null,
        pendingBill: !!st.pendingBill,
        debt: !!st.debt,
        auction: !!st.auction,
        hustle: !!st.hustle,
        barBtns: btns,
        barText: bar ? bar.textContent.trim().slice(0, 80) : '(no bar)',
        secBtns
      };
    });
    console.log(tag, JSON.stringify(snap));
    return snap;
  }

  async function playWindow(seconds, label) {
    const t0 = Date.now();
    let sawMyControls = false;
    let turnsSeen = new Set();
    while (Date.now() - t0 < seconds * 1000) {
      const st = await S().catch(() => null);
      if (!st) { await sleep(500); continue; }
      turnsSeen.add(st.turnPlayerId + ':' + st.phase);
      const clicked = await page.evaluate(() => {
        const ids = ['abRoll', 'abEnd', 'abBuy', 'abDecline', 'abJailRoll', 'abJailPay', 'abTaxFlat'];
        for (const id of ids) {
          const el = document.getElementById(id);
          if (el && !el.disabled) { el.click(); return id; }
        }
        // Lifeline / bill sheet buttons, if a sheet is open with visible buttons
        const sheetBtns = Array.from(document.querySelectorAll('.sheet:not(.hidden) button, .modal:not(.hidden) button'));
        const vis = sheetBtns.find((b) => b.offsetParent !== null && !b.disabled);
        if (vis) { const t = vis.id || vis.textContent.trim().slice(0, 30); vis.click(); return 'sheet:' + t; }
        return null;
      });
      if (clicked) {
        sawMyControls = true;
        console.log(label, 'clicked', clicked);
      }
      await sleep(1200);
    }
    const snap = await snapshot(label + ' end');
    console.log(label, 'distinct turn states seen:', turnsSeen.size, 'human controls clicked:', sawMyControls);
    return snap;
  }

  for (const ph of [5, 6, 7]) {
    await send('test_phase', { phase: ph });
    for (let i = 0; i < 25; i++) {
      const st = await S().catch(() => null);
      if (st && st.inf && st.inf.phase === ph) break;
      if (i === 24) throw new Error('phase jump never landed: ' + ph);
      await sleep(600);
    }
    console.log('=== PHASE', ph, '===');
    await snapshot('phase' + ph + ' start');
    await page.screenshot({ path: 'shots/repro-phase' + ph + '.png' });
    await playWindow(ph === 5 ? 45 : 25, 'phase' + ph);
    await page.screenshot({ path: 'shots/repro-phase' + ph + '-end.png' });
  }

  console.log('PAGE ERRORS:', errors.length ? errors.slice(0, 20) : 'none');
} finally {
  await browser.close().catch(() => {});
  server.kill();
  const errLines = serverLog.split('\n').filter((l) => l.includes('ERR') || /error|Error|throw/i.test(l));
  console.log('SERVER LOG (errors only):', errLines.length ? errLines.slice(0, 20).join('\n') : 'none');
}
