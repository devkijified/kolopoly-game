// Landing header: the play-credit wallet and the daily CLAIM chip live
// in the top bar. The claim triggers the kolo drop, the balance updates
// after play credit lands, and the bar does not overflow at 360px.
// Run: node test-header-claim.mjs
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

let puppeteer;
try { puppeteer = (await import('puppeteer-core')).default; } catch (e) { console.log('SKIP: puppeteer-core missing'); process.exit(0); }
const CHROME = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/opt/google/chrome/chrome'].find((p) => fs.existsSync(p));
if (!CHROME) { console.log('SKIP: Chrome missing'); process.exit(0); }

const PORT = 4293;
const BASE = 'http://127.0.0.1:' + PORT;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kp-hud-'));
let checks = 0, failures = 0;
const check = (name, cond, extra) => {
  checks++;
  if (cond) console.log('  ok ' + checks + ' - ' + name);
  else { failures++; console.log('  FAIL ' + checks + ' - ' + name + (extra ? ' :: ' + extra : '')); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = spawn(process.execPath, ['server.js'], {
  cwd: new URL('.', import.meta.url).pathname,
  env: Object.assign({}, process.env, {
    PORT: String(PORT), KP_TEST: '1', KP_DATA_DIR: dir, KP_PERSIST_ROOMS: '',
    RESEND_API_KEY: '', SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '', KP_ADMIN_TOKEN: '',
    KP_AUTH_SECRET: 'header-claim-secret'
  }),
  stdio: ['ignore', 'pipe', 'pipe']
});
let log = '';
server.stdout.on('data', (d) => { log += d; });
server.stderr.on('data', (d) => { log += d; });

async function signIn(email) {
  const r = await fetch(BASE + '/api/auth/request', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) });
  const rb = await r.json();
  const v = await fetch(BASE + '/api/auth/verify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, code: rb.devCode }) });
  return v.json();
}

const measure = () => {
  const bar = document.querySelector('.topbar');
  const vw = window.innerWidth;
  const wallet = document.getElementById('hudWallet');
  const claim = document.getElementById('hudClaim');
  const wrap = document.getElementById('hudPlayer');
  const r = bar.getBoundingClientRect();
  const spills = [];
  if (r.left < -1 || r.right > vw + 1) spills.push('topbar ' + Math.round(r.left) + '..' + Math.round(r.right));
  [wrap, wallet, claim, ...bar.querySelectorAll('.iconbtn:not(.hidden)')].forEach((el) => {
    if (!el || el.classList.contains('hidden')) return;
    const b = el.getBoundingClientRect();
    if (b.left < -1 || b.right > vw + 1) spills.push((el.id || el.className) + ' ' + Math.round(b.left) + '..' + Math.round(b.right));
    if (b.top + 1 < r.top || b.bottom - 1 > r.bottom + 8) spills.push((el.id || el.className) + ' vertical');
  });
  const amt = wallet && wallet.querySelector('.hud-wallet-amt');
  return {
    vw,
    barWidth: Math.round(r.width),
    overflow: document.documentElement.scrollWidth - vw,
    spills,
    walletHidden: !wallet || wallet.classList.contains('hidden'),
    walletText: amt ? amt.textContent : '',
    claimHidden: !claim || claim.classList.contains('hidden'),
    claimClass: claim ? claim.className : '',
    claimText: claim ? claim.textContent.replace(/\s+/g, ' ').trim() : '',
    claimDisabled: claim ? !!claim.disabled : null,
    playerHidden: !wrap || wrap.classList.contains('hidden'),
    onLanding: document.body.classList.contains('on-landing')
  };
};

const browser = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox', '--disable-dev-shm-usage', '--no-proxy-server'] });
const errors = [];
try {
  for (let i = 0; i < 100 && !log.includes('listening'); i++) await sleep(50);
  check('server is listening', log.includes('listening'), log.slice(-200));

  const auth = await signIn('kiji@header.example');
  check('test account signed in', !!(auth && auth.ok && auth.token), JSON.stringify(auth));

  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: 360, height: 640, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.evaluateOnNewDocument((token, email) => {
    try {
      localStorage.setItem('kolopolyName', 'Kiji');
      localStorage.setItem('kolopolyToken', 'big-man');
      localStorage.setItem('kolopolyTraining', JSON.stringify({ seen: true, done: true }));
      localStorage.setItem('kolopolyAuthToken', token);
      localStorage.setItem('kolopolyAuthEmail', email);
    } catch (e) { }
  }, auth.token, auth.email);
  await page.goto(BASE + '/', { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => {
    const c = document.getElementById('hudClaim');
    return c && !c.classList.contains('hidden');
  }, { timeout: 8000 });
  await sleep(400);
  const m1 = await page.evaluate(measure);
  check('the wallet chip is visible for a signed-in player', m1.onLanding && !m1.walletHidden && /₦/.test(m1.walletText), JSON.stringify(m1));
  check('the CLAIM chip is visible and ready', !m1.claimHidden && /hud-claim-ready/.test(m1.claimClass) && /CLAIM/.test(m1.claimText), JSON.stringify(m1));
  check('the header does not overflow at 360', m1.overflow <= 0 && m1.spills.length === 0, JSON.stringify(m1));

  await page.evaluate(() => document.getElementById('hudClaim').click());
  await page.waitForFunction(() => {
    const c = document.getElementById('hudClaim');
    return c && /hud-claim-done/.test(c.className);
  }, { timeout: 8000 });
  const m2 = await page.evaluate(measure);
  check('tapping CLAIM claims the drop and shows the locked countdown', /hud-claim-done/.test(m2.claimClass) && m2.claimDisabled === true && /\d+h|\d+m/.test(m2.claimText), JSON.stringify(m2));
  const ids = await page.evaluate(() => ({ cid: localStorage.getItem('kolopolyClientId'), token: localStorage.getItem('kolopolyAuthToken') }));
  const view = await (await fetch(BASE + '/api/retention?v=2&clientId=' + encodeURIComponent(ids.cid || '') + '&authToken=' + encodeURIComponent(ids.token || ''))).json();
  check('the server recorded today\'s kolo claim', view && view.ok && view.canClaim === false && (view.claimCount || 0) >= 1, JSON.stringify({ canClaim: view && view.canClaim, claimCount: view && view.claimCount, kolo: view && view.kolo }));

  const before = m2.walletText;
  await page.evaluate(async () => {
    const token = localStorage.getItem('kolopolyAuthToken');
    await fetch('/api/credit/claim', { method: 'POST', headers: { Authorization: 'Bearer ' + token } });
    if (window.KPrefreshHudWallet) await window.KPrefreshHudWallet();
  });
  await page.waitForFunction((prev) => {
    const amt = document.querySelector('#hudWallet .hud-wallet-amt');
    return amt && amt.textContent !== prev && /₦200/.test(amt.textContent);
  }, { timeout: 8000 }, before);
  const m3 = await page.evaluate(measure);
  check('the wallet updates when play credit lands', m3.walletText === '₦200' && !m3.walletHidden, JSON.stringify({ before, after: m3.walletText }));
  check('the claimed header still fits at 360', m3.overflow <= 0 && m3.spills.length === 0, JSON.stringify(m3));

  const ctx2 = await browser.createBrowserContext();
  const guest = await ctx2.newPage();
  await guest.setViewport({ width: 360, height: 640, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  guest.on('pageerror', (e) => errors.push('guest: ' + e.message));
  await guest.evaluateOnNewDocument(() => {
    try {
      localStorage.setItem('kolopolyName', 'Guest');
      localStorage.setItem('kolopolyTraining', JSON.stringify({ seen: true, done: true }));
    } catch (e) { }
  });
  await guest.goto(BASE + '/', { waitUntil: 'networkidle0' });
  await guest.waitForFunction(() => document.getElementById('accountChip') && !document.getElementById('accountChip').classList.contains('hidden'), { timeout: 8000 });
  await sleep(300);
  const g = await guest.evaluate(measure);
  check('a guest with no wallet does not see a balance chip', g.walletHidden === true, JSON.stringify(g));
  check('a guest still sees the daily CLAIM chip', !g.claimHidden && /CLAIM/.test(g.claimText), JSON.stringify(g));
  check('the guest header does not overflow at 360', g.overflow <= 0 && g.spills.length === 0, JSON.stringify(g));
  await ctx2.close();
  await ctx.close();
  check('no page errors', errors.length === 0, errors.join(' | '));
} catch (e) {
  failures++;
  console.log('SUITE ERROR: ' + (e && e.stack || e));
} finally {
  await browser.close();
  server.kill();
}
console.log('checks: ' + checks + ', failures: ' + failures);
process.exit(failures ? 1 : 0);
