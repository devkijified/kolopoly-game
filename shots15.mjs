// KP14 game frame: DSF 3 iPhone class with the full device class
// presented to the Best View probe (8 cores stubbed in), a dressed
// two-player game a few turns in, at 390x844. Run: node shots15.mjs
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
const require2 = createRequire('/home/hatch/workspace/mobile-rig/package.json');
const puppeteer = require2('puppeteer-core');
const CHROME = '/home/hatch/workspace/mobile-rig/browsers/chrome/linux-155.0.8059.84/chrome-linux64/chrome';
const PORT = 4217;
const server = spawn('node', ['server.js'], { cwd: '/home/hatch/workspace/kolopoly-game', env: { ...process.env, PORT: String(PORT), KP_TEST: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((res) => server.stdout.on('data', (d) => { if (String(d).includes('listening')) res(); }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage', '--ignore-certificate-errors'] });
const ctx = await browser.createBrowserContext();
const page = await ctx.newPage();
await page.emulate({
  viewport: { width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
});
await page.evaluateOnNewDocument(() => {
  try { Object.defineProperty(navigator, 'hardwareConcurrency', { value: 8, configurable: true }); } catch (e) { }
});
const S = () => page.evaluate(() => window.__kolopolyState());
const send = (type, obj) => page.evaluate((t, o) => window.__kolopolySend(t, o), type, obj || {});
async function waitState(pred, label, ms) {
  const src = pred.toString();
  await page.waitForFunction((s) => { const st = window.__kolopolyState(); return st && eval(s)(st); }, { timeout: ms || 15000, polling: 200 }, src)
    .catch(() => { throw new Error('waitState: ' + label); });
}
async function clickId(id) {
  for (let i = 0; i < 14; i++) {
    const ok = await page.evaluate((x) => { const el = document.getElementById(x); if (!el) return false; el.click(); return true; }, id);
    if (ok) return;
    await sleep(400);
  }
  throw new Error('clickId ' + id);
}
await page.goto('http://127.0.0.1:' + PORT, { waitUntil: 'networkidle0' });
await page.evaluate(() => { document.getElementById('nameIn').value = ''; });
await page.type('#nameIn', 'Tife');
await page.click('#createBtn');
await waitState((s) => s.status === 'lobby', 'lobby');
await clickId('botAdd1');
await waitState((s) => s.players.length === 2, 'bot seated');
await page.click('#startBtn');
await waitState((s) => s.status === 'playing', 'playing', 20000);
await sleep(2600); // countdown + settle
// Dress the board: give the turn player a street and a roll in flight.
const st = await S();
await send('test_give', { playerId: st.turnPlayerId, space: 5 });
await send('test_give', { playerId: st.turnPlayerId, space: 7 });
await send('test_dice', { rolls: [[3, 4]] });
await clickId('abRoll');
await sleep(2400); // dice settle + hops + landing
const dbg = await page.evaluate(() => {
  const d = window.KP3D.debug();
  return { profile: d.profile, startCap: d.startCap, pixelRatio: d.pixelRatio, probe: { dpr: d.probe.dpr, cores: d.probe.cores, gl: String(d.probe.gl).slice(0, 60) }, fit: window.KP3D.boardProbePx(), tierTitle: document.getElementById('tierBtn').title };
});
console.log('KP14 game frame state:', JSON.stringify(dbg));
await page.screenshot({ path: 'shots/kp14-m390-game.png' });
console.log('shot: kp14-m390-game.png');
await browser.close();
server.kill();
process.exit(0);
