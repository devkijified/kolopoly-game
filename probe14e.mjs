// Throwaway probe: B1's first two turns, sampling the alert card text.
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
const require2 = createRequire('/home/hatch/workspace/mobile-rig/package.json');
const puppeteer = require2('puppeteer-core');
const CHROME = '/home/hatch/workspace/mobile-rig/browsers/chrome/linux-155.0.8059.84/chrome-linux64/chrome';
const PORT = 4218;
const server = spawn('node', ['server.js'], { cwd: '/home/hatch/workspace/kolopoly-game', env: { ...process.env, PORT: String(PORT), KP_TEST: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((res) => server.stdout.on('data', (d) => { if (String(d).includes('listening')) res(); }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage', '--ignore-certificate-errors'] });
async function newPage(tag) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  await page.setUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1');
  page.on('pageerror', (e) => console.log('PAGEERROR', tag, e.message));
  return page;
}
const S = (p) => p.evaluate(() => window.__kolopolyState());
const send = (p, t, o) => p.evaluate((tt, oo) => window.__kolopolySend(tt, oo), t, o || {});
async function waitState(p, pred, label, ms) {
  const src = pred.toString();
  await p.waitForFunction((s) => { const st = window.__kolopolyState(); return st && eval(s)(st); }, { timeout: ms || 12000, polling: 200 }, src).catch(() => { throw new Error('waitState ' + label); });
}
async function clickId(p, id) {
  for (let i = 0; i < 14; i++) { const ok = await p.evaluate((x) => { const el = document.getElementById(x); if (!el) return false; el.click(); return true; }, id); if (ok) return; await sleep(400); }
  throw new Error('clickId ' + id);
}
const A = await newPage('A'); const B = await newPage('B');
await A.goto('http://127.0.0.1:' + PORT, { waitUntil: 'networkidle0' });
await A.type('#nameIn', 'Ada');
await A.click('#gameModeRow [data-gmode="classic"]');
await A.click('#createBtn');
await waitState(A, (s) => s.status === 'lobby', 'A lobby');
const code = (await S(A)).code;
await B.goto('http://127.0.0.1:' + PORT + '/?join=' + code, { waitUntil: 'networkidle0' });
await B.type('#nameIn', 'Bola');
await B.click('#joinBtn');
await waitState(B, (s) => s.status === 'lobby' && s.players.length === 2, 'B joined');
await A.click('#startBtn');
await waitState(A, (s) => s.status === 'playing', 'playing', 15000);
const pages = [A, B];
const ids = (await S(A)).players.map((p) => p.id);
const turnPage = async () => pages[ids.indexOf((await S(A)).turnPlayerId)];
let tp = await turnPage();
await send(tp, 'test_dice', { rolls: [[1, 2]] });
await clickId(tp, 'abRoll');
await waitState(tp, (s) => s.phase === 'buy' && s.buySpace === 3, 'buy offered');
await clickId(tp, 'abBuy');
await waitState(tp, (s) => s.props[3].o === s.turnPlayerId, 'bought');
console.log('turn1 bought ok');
const tb = (await S(tp)).turnPlayerId;
await clickId(tp, 'abEnd');
{ const end = Date.now() + 9000; while (Date.now() < end) { if ((await S(tp)).turnPlayerId !== tb) break; await sleep(200); } }
tp = await turnPage();
const tpId = (await S(tp)).turnPlayerId;
await send(tp, 'test_set_position', { playerId: tpId, space: 38 });
await send(tp, 'test_dice', { rolls: [[2, 3]] });
await clickId(tp, 'abRoll');
console.log('turn2 rolled; sampling alerts for 6s');
for (let i = 0; i < 12; i++) {
  const txt = await tp.evaluate(() => {
    const el = document.querySelector('.alert-card');
    const all = [...document.querySelectorAll('.alert-card')].map((e) => e.className);
    return { txt: el ? el.textContent.replace(/\s+/g, ' ').slice(0, 110) : '(none)', all };
  });
  console.log('t+' + i * 500 + 'ms', JSON.stringify(txt));
  await sleep(500);
}
const st = await S(tp);
console.log('final phase', st.phase, 'turn', st.turnPlayerId, 'sfxlog', JSON.stringify(await tp.evaluate(() => window.__kpSfxLog.slice(-8))));
await browser.close();
server.kill();
process.exit(0);
