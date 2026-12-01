// Landing kolo pot: the shelf strip is a sticker widget that fills
// piece by piece, shows the streak flame, an optional ticket, and a
// CLAIM chip that uses the same v2 claim as the header. Tapping the
// pot opens the shelf. Run: node test-kolo-pot.mjs
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

let puppeteer;
try { puppeteer = (await import('puppeteer-core')).default; } catch (e) { console.log('SKIP: puppeteer-core missing'); process.exit(0); }
const CHROME = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/opt/google/chrome/chrome'].find((p) => fs.existsSync(p));
if (!CHROME) { console.log('SKIP: Chrome missing'); process.exit(0); }

const PORT = 4297;
const BASE = 'http://127.0.0.1:' + PORT;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kp-kolo-'));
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
    KP_AUTH_SECRET: 'kolo-pot-secret'
  }),
  stdio: ['ignore', 'pipe', 'pipe']
});
let log = '';
server.stdout.on('data', (d) => { log += d; });
server.stderr.on('data', (d) => { log += d; });

function v2view(extra) {
  const base = {
    ok: true, v: 2, day: '2026-12-01', canClaim: false, claimCount: 0,
    kolo: { pieces: 0, piecesNeeded: 7, ticket: null, complete: false, full: false },
    streak: { week: 0, count: 0, lastDay: null }
  };
  const out = Object.assign({}, base, extra || {});
  if (extra && extra.kolo) out.kolo = Object.assign({}, base.kolo, extra.kolo);
  if (extra && extra.streak) out.streak = Object.assign({}, base.streak, extra.streak);
  return out;
}

async function openPage(browser, view, width) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: width || 360, height: 640, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  await page.evaluateOnNewDocument(() => {
    try {
      localStorage.setItem('kolopolyName', 'Kiji');
      localStorage.setItem('kolopolyToken', 'big-man');
      localStorage.setItem('kolopolyTraining', JSON.stringify({ seen: true, done: true }));
      localStorage.setItem('kolopolyClientId', 'kolo-pot-test-client');
    } catch (e) { }
  });
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const u = req.url();
    if (u.includes('/api/retention')) {
      const isV2 = /[?&]v=2(?:&|$)/.test(u);
      const body = isV2 ? view : { ok: true, day: view.day, canClaim: !!view.canClaim };
      req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
      return;
    }
    req.continue();
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE + '/', { waitUntil: 'networkidle0' });
  await page.evaluate(() => {
    const signin = document.getElementById('view-signin');
    const landing = document.getElementById('view-landing');
    if (signin) signin.classList.remove('active');
    if (landing) landing.classList.add('active');
    document.body.classList.add('on-landing');
    ['trainOffer', 'trainSheet', 'installSheet', 'retentionSheet'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) { el.hidden = true; el.classList.add('hidden'); }
    });
    if (typeof document.querySelector === 'function') {
      const no = document.getElementById('trainOfferNo');
      if (no) no.click();
    }
  });
  await page.waitForFunction(() => {
    const s = document.getElementById('shelfStrip');
    return s && !s.classList.contains('hidden') && s.querySelector('.kolo-pot-main');
  }, { timeout: 8000 });
  await sleep(200);
  return { ctx, page, errors };
}

const readStrip = () => {
  const s = document.getElementById('shelfStrip');
  const main = document.getElementById('koloPotOpen');
  const claim = document.getElementById('koloPotClaim');
  const art = s && s.querySelector('.kolo-pot-art');
  const flame = s && s.querySelector('.kolo-flame');
  const ticket = s && s.querySelector('.kolo-ticket');
  const num = s && s.querySelector('.kolo-pot-num');
  const lab = s && s.querySelector('.kolo-flame-lab');
  const coins = s ? Array.from(s.querySelectorAll('.kolo-coin')) : [];
  const r = s ? s.getBoundingClientRect() : null;
  const mainR = main ? main.getBoundingClientRect() : null;
  const claimR = claim ? claim.getBoundingClientRect() : null;
  const quick = document.getElementById('welcomeQuick') || document.getElementById('quickBtn');
  const q = quick ? quick.getBoundingClientRect() : null;
  return {
    hidden: !s || s.classList.contains('hidden'),
    classes: s ? s.className : '',
    num: num ? num.textContent : '',
    flameLab: lab ? lab.textContent : '',
    flameClass: flame ? flame.className : '',
    artClass: art ? art.className : '',
    filled: coins.filter((c) => c.classList.contains('is-in')).length,
    empty: coins.filter((c) => c.classList.contains('is-empty')).length,
    ticket: !!(ticket && ticket.getClientRects().length),
    ticketText: ticket ? ticket.textContent.trim() : '',
    claim: !!(claim && !claim.classList.contains('hidden')),
    claimText: claim ? claim.textContent.replace(/\s+/g, ' ').trim() : '',
    mainH: mainR ? Math.round(mainR.height) : 0,
    claimH: claimR ? Math.round(claimR.height) : 0,
    claimW: claimR ? Math.round(claimR.width) : 0,
    stripH: r ? Math.round(r.height) : 0,
    stripW: r ? Math.round(r.width) : 0,
    overflow: document.documentElement.scrollWidth - window.innerWidth,
    spills: r && (r.left < -1 || r.right > window.innerWidth + 1),
    quickOnScreen: !!(q && q.top >= 0 && q.bottom <= window.innerHeight + 1 && q.height > 0),
    marketOpen: !!(document.getElementById('marketCard') && document.getElementById('marketCard').classList.contains('market-open')),
    aria: main ? main.getAttribute('aria-label') : ''
  };
};

const browser = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox', '--disable-dev-shm-usage', '--no-proxy-server'] });
try {
  for (let i = 0; i < 100 && !log.includes('listening'); i++) await sleep(50);
  check('server is listening', log.includes('listening'), log.slice(-200));

  {
    const { ctx, page, errors } = await openPage(browser, v2view({ kolo: { pieces: 0 }, streak: { week: 0 } }), 360);
    const m = await page.evaluate(readStrip);
    check('0/7 and 0d: the pot is empty and the count reads 0/7', m.num === '0/7' && m.filled === 0 && m.empty === 7, JSON.stringify(m));
    check('0/7 and 0d: the flame is unlit with Claim to light', /kolo-flame-off/.test(m.flameClass) && m.flameLab === 'Claim to light', JSON.stringify(m));
    check('0/7 and 0d: no ticket or CLAIM chip', m.ticket === false && m.claim === false, JSON.stringify(m));
    check('0/7 and 0d: the main control is at least 44px tall and the bar does not overflow at 360', m.mainH >= 44 && m.overflow <= 0 && m.spills !== true, JSON.stringify(m));
    check('0/7 and 0d: QUICK PLAY stays in the first screen', m.quickOnScreen === true, JSON.stringify(m));
    check('0/7 and 0d: no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  {
    const { ctx, page, errors } = await openPage(browser, v2view({ kolo: { pieces: 3 }, streak: { week: 4 } }), 360);
    const m = await page.evaluate(readStrip);
    check('3/7 and 4d: three coins are in and the count reads 3/7', m.num === '3/7' && m.filled === 3 && m.empty === 4, JSON.stringify(m));
    check('3/7 and 4d: the flame is lit and reads 4 days', /kolo-flame-mid/.test(m.flameClass) && /is-lit/.test(m.flameClass) && m.flameLab === '4 days', JSON.stringify(m));
    check('3/7 and 4d: no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  {
    const { ctx, page, errors } = await openPage(browser, v2view({ kolo: { pieces: 7, full: true }, streak: { week: 12 } }), 390);
    const m = await page.evaluate(readStrip);
    check('7/7: the pot is full and glowing', m.num === '7/7' && m.filled === 7 && /kolo-pot-full/.test(m.classes) && /is-full/.test(m.artClass), JSON.stringify(m));
    check('7/7: the flame is at the high blaze and reads 12 days', /kolo-flame-blaze/.test(m.flameClass) && m.flameLab === '12 days', JSON.stringify(m));
    check('7/7: no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  {
    const ticket = { kind: 'entry', table: 'Lagos', tableFee: 200 };
    const { ctx, page, errors } = await openPage(browser, v2view({ kolo: { pieces: 2, ticket }, streak: { week: 2 } }), 360);
    const m = await page.evaluate(readStrip);
    check('a held ticket shows a Ticket sticker', m.ticket === true && /Ticket/.test(m.ticketText), JSON.stringify(m));
    check('the ticket bar still fits at 360', m.overflow <= 0 && m.spills !== true, JSON.stringify(m));
    check('ticket: no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  {
    const { ctx, page, errors } = await openPage(browser, v2view({ canClaim: true, kolo: { pieces: 7, full: true }, streak: { week: 12 } }), 360);
    const m = await page.evaluate(readStrip);
    check('claimable: a CLAIM chip is visible with a 44px target', m.claim === true && m.claimText === 'CLAIM' && m.claimH >= 44 && m.claimW >= 44, JSON.stringify(m));
    check('claimable 7/7 at 360 does not overflow', m.overflow <= 0 && m.spills !== true, JSON.stringify(m));
    await page.evaluate(() => document.getElementById('koloPotOpen').click());
    await sleep(200);
    const opened = await page.evaluate(() => {
      const card = document.getElementById('marketCard');
      const strip = document.getElementById('shelfStrip');
      return {
        open: !!(card && card.classList.contains('market-open')),
        stripHidden: !strip || strip.classList.contains('hidden') || getComputedStyle(strip).display === 'none'
      };
    });
    check('tapping the pot opens the kolo shelf', opened.open === true && opened.stripHidden === true, JSON.stringify(opened));
    check('claimable: no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }
} catch (e) {
  failures++;
  console.log('SUITE ERROR: ' + (e && e.stack || e));
} finally {
  await browser.close();
  server.kill();
}
console.log('checks: ' + checks + ', failures: ' + failures);
process.exit(failures ? 1 : 0);
