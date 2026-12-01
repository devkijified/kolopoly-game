// Landing Daily board: the old sideways daily cards strip is now a
// two-column sticker grid. At 360px and 390px no tile, title, status
// or action spills past the screen or its own tile, the page never
// scrolls sideways, a used spin shows a lock and a countdown, a
// collected week sticker shows Collected, and the home view carries
// the read-only event.claimed and nextEvent fields the board paints.
// Run: node test-daily-board.mjs
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';

let puppeteer;
try { puppeteer = (await import('puppeteer-core')).default; } catch (e) { console.log('SKIP: puppeteer-core missing'); process.exit(0); }
const CHROME = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/opt/google/chrome/chrome'].find((p) => fs.existsSync(p));
if (!CHROME) { console.log('SKIP: Chrome missing'); process.exit(0); }

const require = createRequire(import.meta.url);
const PORT = 4281;
const BASE = 'http://127.0.0.1:' + PORT;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kp-db-'));
let checks = 0, failures = 0;
const check = (name, cond, extra) => {
  checks++;
  if (cond) console.log('  ok ' + checks + ' - ' + name);
  else { failures++; console.log('  FAIL ' + checks + ' - ' + name + (extra ? ' :: ' + extra : '')); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Pure: the next event is a real event that starts on a Monday after this week.
const events = require('./events.js');
const up = events.upcoming('2026-12-01', 'lagos');
check('upcoming() names next week\'s event and its Monday', !!up && up.starts === '2026-12-07' && events.EVENTS.some((e) => e.id === up.id), JSON.stringify(up));
check('event blurbs are plain English', events.EVENTS.every((e) => e.blurb && !/\b(don|dey|wey|oya)\b/i.test(e.blurb)), events.EVENTS.map((e) => e.blurb).join(' | '));

const server = spawn(process.execPath, ['server.js'], {
  cwd: new URL('.', import.meta.url).pathname,
  env: Object.assign({}, process.env, {
    PORT: String(PORT), KP_TEST: '1', KP_DATA_DIR: dir, KP_PERSIST_ROOMS: '',
    RESEND_API_KEY: '', SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '', KP_ADMIN_TOKEN: '',
    KP_AUTH_SECRET: 'daily-board-secret'
  }),
  stdio: ['ignore', 'pipe', 'pipe']
});
let log = '';
server.stdout.on('data', (d) => { log += d; });
server.stderr.on('data', (d) => { log += d; });

const browser = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox', '--disable-dev-shm-usage', '--no-proxy-server'] });
const errors = [];
const measure = () => {
  const rail = document.getElementById('dailyRail');
  const vw = window.innerWidth;
  const tiles = Array.from(rail.querySelectorAll('.db-tile')).filter((t) => !t.classList.contains('hidden'));
  const spills = [];
  tiles.forEach((t) => {
    const r = t.getBoundingClientRect();
    if (r.left < 0 || r.right > vw) spills.push(t.id + ' tile ' + Math.round(r.left) + '..' + Math.round(r.right));
    t.querySelectorAll('.daily-title, .db-status, .db-act').forEach((el) => {
      const e = el.getBoundingClientRect();
      if (e.left < r.left - 1 || e.right > r.right + 1) spills.push(t.id + ' ' + el.className + ' outside its tile');
      if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).textOverflow !== 'ellipsis') spills.push(t.id + ' ' + el.className + ' clipped');
    });
  });
  return {
    display: getComputedStyle(rail).display,
    overflowX: getComputedStyle(rail).overflowX,
    cols: getComputedStyle(rail).gridTemplateColumns.split(' ').length,
    railOverflow: rail.scrollWidth - rail.clientWidth,
    docOverflow: document.documentElement.scrollWidth - vw,
    tiles: tiles.length,
    spills,
    spin: document.getElementById('spinBtn').className,
    spinStatus: document.getElementById('spinStatus').textContent,
    spinAct: document.getElementById('spinAct').textContent,
    sticker: (document.getElementById('stickerTile') || {}).className || '',
    stickerText: (document.getElementById('stickerTile') || {}).textContent || '',
    eventText: document.getElementById('eventBanner').textContent
  };
};
try {
  for (let i = 0; i < 100 && !log.includes('listening'); i++) await sleep(50);
  for (const [w, h] of [[360, 640], [390, 844]]) {
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    await page.setViewport({ width: w, height: h, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    page.on('pageerror', (e) => errors.push(w + ': ' + e.message));
    await page.evaluateOnNewDocument(() => { try { localStorage.setItem('kolopolyName', 'Tife'); } catch (e) { } });
    await page.goto(BASE + '/', { waitUntil: 'networkidle0' });
    await page.waitForFunction(() => {
      const b = document.getElementById('spinBtn');
      return b && /db-(ready|locked)/.test(b.className) && !document.getElementById('eventBanner').classList.contains('hidden');
    }, { timeout: 8000 });
    // The first-visit training offer sheet sits over the page; answer it.
    if (await page.$('#trainOfferNo')) { await page.evaluate(() => document.getElementById('trainOfferNo').click()); await sleep(300); }
    const m = await page.evaluate(measure);
    check(w + ': the daily board is a two-column grid, not a sideways strip', m.display === 'grid' && m.cols === 2 && m.overflowX === 'visible', JSON.stringify(m));
    check(w + ': no horizontal overflow on the board or the page', m.railOverflow <= 8 && m.docOverflow <= 0, JSON.stringify({ rail: m.railOverflow, doc: m.docOverflow }));
    check(w + ': every tile, title, status and action stays inside the screen and its tile', m.spills.length === 0, m.spills.join('; '));
    check(w + ': a fresh player sees the spin ready and the week sticker to collect', /db-ready/.test(m.spin) && m.spinAct === 'SPIN' && /db-ready/.test(m.sticker) && /COLLECT/.test(m.stickerText), JSON.stringify(m));
    check(w + ': the week event tile keeps its name (Toll Holiday detection reads it)', m.eventText.length > 0 && /days? left/.test(m.eventText), m.eventText);
    if (w === 390) {
      await page.evaluate(() => document.querySelector('#spinBtn').click());
      await page.waitForSelector('#spinGo');
      await page.evaluate(() => document.querySelector('#spinGo').click());
      await page.waitForFunction(() => /db-locked/.test(document.getElementById('spinBtn').className), { timeout: 8000 });
      await page.evaluate(() => document.querySelector('#spinClose').click());
      await page.evaluate(() => document.querySelector('#eventClaim').click());
      await page.waitForFunction(() => /db-done/.test(document.getElementById('stickerTile').className), { timeout: 8000 });
      await sleep(900);
      const m2 = await page.evaluate(measure);
      check('after the spin the tile is locked with a countdown, not a sentence', /db-locked/.test(m2.spin) && /^Next spin in (\d+h )?\d+m$/.test(m2.spinStatus) && /LOCKED/.test(m2.spinAct), JSON.stringify(m2));
      check('after Collect the sticker tile shows Collected', /db-done/.test(m2.sticker) && /Collected/.test(m2.stickerText), m2.stickerText);
      check('the done and locked board still fits the width', m2.spills.length === 0 && m2.docOverflow <= 0, m2.spills.join('; '));
      const cid = await page.evaluate(() => localStorage.getItem('kolopolyClientId'));
      const view = await (await fetch(BASE + '/api/retention?clientId=' + encodeURIComponent(cid))).json();
      check('the home view marks the collected week sticker and names next week\'s event', view.event && view.event.claimed === true && view.nextEvent && !!view.nextEvent.starts, JSON.stringify({ event: view.event, next: view.nextEvent }));
      await page.reload({ waitUntil: 'networkidle0' });
      await page.waitForFunction(() => /db-done/.test((document.getElementById('stickerTile') || {}).className || ''), { timeout: 8000 }).catch(() => {});
      const m3 = await page.evaluate(measure);
      check('a reload keeps the sticker Collected and the spin locked', /db-done/.test(m3.sticker) && /db-locked/.test(m3.spin), JSON.stringify(m3));
    }
    await ctx.close();
  }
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
