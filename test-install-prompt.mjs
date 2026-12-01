// Install chip: phone only, not during a game, not on the first second,
// and a dismiss stays quiet for 7 days.
import fs from 'fs';
import vm from 'vm';

const context = { window: {}, document: undefined, URL, setInterval() {}, setTimeout() {} };
context.globalThis = context;
vm.createContext(context);
vm.runInContext(fs.readFileSync(new URL('./public/install-prompt.js', import.meta.url), 'utf8'), context);
const IP = context.KPInstall;

let n = 0, fail = 0;
function check(name, cond) {
  n += 1;
  if (cond) console.log('  ok ' + n + ' - ' + name);
  else { fail += 1; console.log('  FAIL ' + n + ' - ' + name); }
}

const android = 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
const safari = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
const instagram = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 320.0.0.0.0';
const chromeIos = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0.6099.119 Mobile/15E148 Safari/604.1';
const desktop = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

check('android is android', IP.device(android) === 'android');
check('iphone safari is ios', IP.device(safari) === 'ios');
check('instagram is an in-app browser', IP.device(instagram) === 'ios-inapp');
check('chrome on iphone is not treated as safari', IP.device(chromeIos) === 'ios-inapp');
check('desktop is desktop', IP.device(desktop) === 'desktop');

const androidWhatsapp = 'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36 WhatsApp/2.24.1.5';
const androidInstagram = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36 Instagram 320.0.0.0.0';
const androidTiktok = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36 musical_ly_202340';
check('android whatsapp is an in-app browser', IP.device(androidWhatsapp) === 'android-inapp');
check('android instagram is an in-app browser', IP.device(androidInstagram) === 'android-inapp');
check('android tiktok is an in-app browser', IP.device(androidTiktok) === 'android-inapp');

const base = {
  ua: android, onLanding: true, hasPrompt: true, now: 100000, landedAt: 100000 - 21000,
  gamesPlayed: 0, snoozeUntil: 0, sessionShown: false, inGame: false, inTraining: false
};
check('android chip after 20 seconds on the landing page', IP.decide(base).show === true && IP.decide(base).kind === 'android');
check('android stays quiet in the first second', IP.decide(Object.assign({}, base, { landedAt: base.now - 500 })).show === false);
check('android can show a second after a finished game', IP.decide(Object.assign({}, base, { gamesPlayed: 1, landedAt: base.now - 1500, hasPrompt: true })).show === true);
check('android without the browser prompt stays quiet', IP.decide(Object.assign({}, base, { hasPrompt: false })).show === false);
check('a live match hides the chip', IP.decide(Object.assign({}, base, { inGame: true })).show === false);
check('training hides the chip', IP.decide(Object.assign({}, base, { inTraining: true })).show === false);
check('standalone hides the chip', IP.decide(Object.assign({}, base, { standalone: true })).show === false);
check('display-mode standalone hides the chip', IP.decide(Object.assign({}, base, { displayMode: 'standalone' })).show === false);
check('a dismiss waits 7 days', IP.decide(Object.assign({}, base, { snoozeUntil: base.now + IP.SNOOZE_MS - 1000 })).show === false);
check('after 7 days it can return', IP.decide(Object.assign({}, base, { snoozeUntil: base.now - 1, sessionShown: false })).show === true);
check('one show per session', IP.decide(Object.assign({}, base, { sessionShown: true, chipOpen: false })).show === false);
check('the open chip is not immediately hidden by the session flag', IP.decide(Object.assign({}, base, { sessionShown: true, chipOpen: true })).show === true);
check('desktop never shows it', IP.decide(Object.assign({}, base, { ua: desktop })).show === false);
check('ios safari gets the chip', IP.decide(Object.assign({}, base, { ua: safari, hasPrompt: false })).kind === 'ios');
check('an in-app browser is told to use safari instead of the share steps', IP.decide(Object.assign({}, base, { ua: instagram, hasPrompt: false })).kind === 'ios-inapp');
check('a phone that has opened the installed app stays quiet', IP.decide(Object.assign({}, base, { ua: safari, hasPrompt: false, seenStandalone: true })).show === false);
check('without that flag, safari keeps the normal chip', IP.decide(Object.assign({}, base, { ua: safari, hasPrompt: false, seenStandalone: false })).show === true);
check('an in-app android chip needs no browser prompt', IP.decide(Object.assign({}, base, { ua: androidWhatsapp, hasPrompt: false })).show === true && IP.decide(Object.assign({}, base, { ua: androidWhatsapp, hasPrompt: false })).kind === 'android-inapp');

const mBase = {
  ua: android, onLanding: true, hasPrompt: true, now: 200000, landedAt: 200000,
  gamesPlayed: 0, snoozeUntil: 0, sessionShown: true, inGame: false, inTraining: false, shownToday: false
};
check('a moment needs no wait and no fresh session', IP.moment(mBase).show === true && IP.moment(mBase).kind === 'android');
check('a snoozed moment stays quiet', IP.moment(Object.assign({}, mBase, { snoozeUntil: mBase.now + 1000 })).show === false);
check('a moment already shown today stays quiet', IP.moment(Object.assign({}, mBase, { shownToday: true })).show === false);
check('an installed phone has no moment', IP.moment(Object.assign({}, mBase, { standalone: true })).show === false);
check('desktop has no moment', IP.moment(Object.assign({}, mBase, { ua: desktop })).show === false);
check('a moment never lands mid-game', IP.moment(Object.assign({}, mBase, { inGame: true })).show === false);
check('a moment never lands in training', IP.moment(Object.assign({}, mBase, { inTraining: true })).show === false);
check('a moment needs the landing', IP.moment(Object.assign({}, mBase, { onLanding: false })).show === false);
check('an android moment still needs the browser prompt', IP.moment(Object.assign({}, mBase, { hasPrompt: false })).show === false);
check('an in-app moment needs no browser prompt', IP.moment(Object.assign({}, mBase, { ua: androidWhatsapp, hasPrompt: false })).show === true && IP.moment(Object.assign({}, mBase, { ua: androidWhatsapp, hasPrompt: false })).kind === 'android-inapp');
check('an ios moment needs no browser prompt', IP.moment(Object.assign({}, mBase, { ua: safari, hasPrompt: false })).show === true);

check('the snooze is 7 days', IP.snoozeUntil(1000) - 1000 === 7 * 24 * 60 * 60 * 1000);
check('an invite link is inside the app scope', IP.linkInScope('https://kolopoly.fun/?join=ABCD') === true);
check('a room link is inside the app scope', IP.linkInScope('https://kolopoly.fun/room/ABCD') === true);
check('another site is outside the app', IP.linkInScope('https://example.com/?join=ABCD') === false);
check('a launch for another room stays on this origin', IP.sameScopeLaunch('https://kolopoly.fun/room/WXYZ', 'https://kolopoly.fun/') === '/room/WXYZ');
check('a launch for the page already open does nothing', IP.sameScopeLaunch('https://kolopoly.fun/?join=ABCD', 'https://kolopoly.fun/?join=ABCD') === null);
check('a launch for another site is ignored', IP.sameScopeLaunch('https://example.com/room/ABCD', 'https://kolopoly.fun/') === null);

const manifest = JSON.parse(fs.readFileSync(new URL('./public/manifest.webmanifest', import.meta.url), 'utf8'));
check('the manifest scope covers the whole site', manifest.scope === '/' && manifest.start_url === '/' && manifest.id === '/');
check('Android is asked to capture links into the open window', manifest.handle_links === 'preferred' && Array.isArray(manifest.launch_handler.client_mode) && manifest.launch_handler.client_mode[0] === 'navigate-existing' && manifest.launch_handler.client_mode[1] === 'auto');

console.log(fail ? fail + ' failed' : 'all ' + n + ' passed');
process.exit(fail ? 1 : 0);
