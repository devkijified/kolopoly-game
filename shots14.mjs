// Kolopoly KP14 frames: the upgraded landing at DSF 3 (iPhone class).
// Top of the landing (hero, slogan, glass join card) and a second frame
// scrolled to the mode cards, the centrepiece of the pass.
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
const require2 = createRequire('/home/hatch/workspace/mobile-rig/package.json');
const puppeteer = require2('puppeteer-core');
const CHROME = '/home/hatch/workspace/mobile-rig/browsers/chrome/linux-155.0.8059.84/chrome-linux64/chrome';
const PORT = 4213;
const BASE = 'http://127.0.0.1:' + PORT;
const SHOTS = '/home/hatch/workspace/kolopoly-game/shots/';
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const server = spawn('node', ['server.js'], { cwd: '/home/hatch/workspace/kolopoly-game', env: { ...process.env, PORT: String(PORT), KP_TEST: '1' }, stdio: 'ignore' });
await sleep(900);
const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--ignore-certificate-errors'] });
const ctx = await browser.createBrowserContext();
const page = await ctx.newPage();
await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
await page.setUserAgent(UA);
page.on('pageerror', (e) => console.log('PAGEERROR', String(e).slice(0, 200)));
await page.goto(BASE, { waitUntil: 'networkidle0' });
await sleep(3500); // fonts + the 3D landing scene settle
// KP14 re-engineer acceptance frame: the FIRST SCREEN, zero scroll.
// Name, join row, Quick Play, Create and the mode cards must all be in
// this frame.
await page.screenshot({ path: SHOTS + 'kp14-m390-landing.png' });
console.log('shot: kp14-m390-landing.png');
await page.click('#settingsToggle');
await sleep(500);
await page.evaluate(() => { const el = document.getElementById('roomSettings'); if (el) el.scrollIntoView({ block: 'start' }); });
await sleep(500);
await page.screenshot({ path: SHOTS + 'kp14-m390-landing-settings.png' });
console.log('shot: kp14-m390-landing-settings.png');
await browser.close();
server.kill();
process.exit(0);
