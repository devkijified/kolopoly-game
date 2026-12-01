'use strict';
// When to offer "Install Kolopoly", and the small landing chip that does it.
// Desktop stays quiet. A live match and training stay quiet. The chip never
// covers the Play buttons: it sits under them in the page.
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.KPInstall = api;
  if (root && root !== window) root.KPInstall = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;
  const FIRST_WAIT_MS = 20000;
  const LATER_WAIT_MS = 1000;
  const SNOOZE_KEY = 'kolopolyInstallLater';
  const GAMES_KEY = 'kolopolyInstallGames';
  const LANDED_KEY = 'kolopolyInstallLanded';
  const SEEN_KEY = 'kolopolyInstallSeen';
  const DAY_KEY = 'kolopolyInstallDay';
  const VISITS_KEY = 'kolopolyInstallVisits';
  const COUNTED_KEY = 'kolopolyInstallCounted';
  const PENDING_KEY = 'kolopolyInstallMoment';
  const HELLO_KEY = 'kolopolyHomeHello';
  // Set only while this storage partition is actually running standalone.
  // iOS keeps the Home Screen app's localStorage separate from Safari, so a
  // Safari tab usually cannot see this flag. When it is missing, the chip
  // stays on its normal path. There is no "open in the app" control: iOS
  // cannot hand a link to the Home Screen app.
  const SAW_APP_KEY = 'kolopolySawStandalone';

  const ANDROID_INAPP = /WhatsApp|Instagram|FBAN|FBAV|TikTok|musical_ly|MicroMessenger|Snapchat|Line\//;

  function device(ua, opts) {
    ua = String(ua || '');
    opts = opts || {};
    const ipad = /iPad/.test(ua) || (opts.platform === 'MacIntel' && (opts.maxTouchPoints || 0) > 1);
    const iphone = /iPhone|iPod/.test(ua);
    const ios = ipad || iphone;
    const android = /Android/i.test(ua) && !ios;
    if (!ios && !android) return 'desktop';
    if (android) return ANDROID_INAPP.test(ua) ? 'android-inapp' : 'android';
    const inApp = /FBAN|FBAV|Instagram|Line\/|TikTok|musical_ly|Snapchat|Twitter|MicroMessenger|GSA\/|CriOS|FxiOS|EdgiOS|OPiOS/.test(ua);
    const safari = /Safari/.test(ua) && !inApp;
    return safari ? 'ios' : 'ios-inapp';
  }

  function lagosDay(now) {
    try {
      return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now || Date.now()));
    } catch (e) {
      return new Date(now || Date.now()).toISOString().slice(0, 10);
    }
  }

  function installed(env) {
    if (!env) return false;
    if (env.standalone === true || env.navigatorStandalone === true) return true;
    const mode = env.displayMode || '';
    return mode === 'standalone' || mode === 'fullscreen' || mode === 'minimal-ui';
  }

  function decide(env) {
    env = env || {};
    const kind = env.kind || device(env.ua, env);
    if (kind === 'desktop') return { show: false, reason: 'desktop' };
    if (installed(env)) return { show: false, reason: 'installed' };
    if (env.seenStandalone) return { show: false, reason: 'seen-standalone' };
    if (env.inGame || env.inTraining) return { show: false, reason: 'busy' };
    if (!env.onLanding) return { show: false, reason: 'away' };
    if (env.snoozeUntil && env.now < env.snoozeUntil) return { show: false, reason: 'snooze' };
    if (env.sessionShown && !env.chipOpen) return { show: false, reason: 'session' };
    const waited = (env.now || 0) - (env.landedAt || 0);
    const need = (env.gamesPlayed || 0) >= 1 ? LATER_WAIT_MS : FIRST_WAIT_MS;
    if (waited < need) return { show: false, reason: 'early' };
    if (kind === 'android' && !env.hasPrompt) return { show: false, reason: 'no-prompt' };
    return { show: true, kind: kind };
  }

  // The popup moment: the same gates as decide(), minus the waited and
  // per-session rules (a finished game or a return visit has already
  // earned the moment), plus the once-a-day stamp. In-app kinds never
  // need the browser prompt event: their sheet carries the copy-link
  // step instead.
  function moment(env) {
    env = env || {};
    const kind = env.kind || device(env.ua, env);
    if (kind === 'desktop') return { show: false, reason: 'desktop' };
    if (installed(env)) return { show: false, reason: 'installed' };
    if (env.seenStandalone) return { show: false, reason: 'seen-standalone' };
    if (env.inGame || env.inTraining) return { show: false, reason: 'busy' };
    if (!env.onLanding) return { show: false, reason: 'away' };
    if (env.snoozeUntil && env.now < env.snoozeUntil) return { show: false, reason: 'snooze' };
    if (env.shownToday) return { show: false, reason: 'today' };
    if (kind === 'android' && !env.hasPrompt) return { show: false, reason: 'no-prompt' };
    return { show: true, kind: kind };
  }

  function snoozeUntil(now) { return (now || 0) + SNOOZE_MS; }

  // Manifest scope is the whole origin. Invite links (?join=) and room
  // links (/room/CODE) both sit under /, so Android can capture them.
  function linkInScope(url) {
    let u;
    try { u = new URL(String(url || '')); } catch (e) { return false; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    const host = u.hostname;
    if (host !== 'kolopoly.fun' && host !== 'localhost' && host !== '127.0.0.1') return false;
    return u.pathname === '/' || u.pathname.charAt(0) === '/';
  }

  // navigate-existing loads the link in the open window. If the browser
  // only focuses that window, this is the same-origin path to follow.
  function sameScopeLaunch(target, here) {
    let next, current;
    try {
      next = new URL(String(target || ''));
      current = new URL(String(here || ''));
    } catch (e) { return null; }
    if (next.origin !== current.origin) return null;
    if (next.pathname.charAt(0) !== '/') return null;
    if (next.pathname + next.search === current.pathname + current.search) return null;
    return next.pathname + next.search + next.hash;
  }

  const ICON_SHARE = '<svg class="install-ico" viewBox="0 0 24 24" width="28" height="28" aria-hidden="true"><path d="M12 3v9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M8.2 6.6L12 3l3.8 3.6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M7 10H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7a2 2 0 0 0-2-2h-1" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
  const ICON_PLUS = '<svg class="install-ico" viewBox="0 0 24 24" width="28" height="28" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 8v8M8 12h8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

  let deferred = null;
  let chipOpen = false;
  let sheetOpen = false;

  function storage(kind) {
    try { return kind === 'session' ? sessionStorage : localStorage; } catch (e) { return null; }
  }
  function readEnv(now) {
    if (typeof window === 'undefined' || !window.document) return null;
    if (window.__kpInstallPreview) return Object.assign({ now: now }, window.__kpInstallPreview, { chipOpen: chipOpen });
    const box = storage('local');
    const ses = storage('session');
    let displayMode = 'browser';
    try {
      if (window.matchMedia('(display-mode: standalone)').matches) displayMode = 'standalone';
      else if (window.matchMedia('(display-mode: fullscreen)').matches) displayMode = 'fullscreen';
    } catch (e) { /* matchMedia can be missing */ }
    const inApp = displayMode === 'standalone' || displayMode === 'fullscreen' || navigator.standalone === true;
    let seenStandalone = !!(box && (box.getItem(SAW_APP_KEY) === '1' || box.getItem('kp_installed') === '1'));
    if (inApp) {
      seenStandalone = true;
      if (box) { try { box.setItem(SAW_APP_KEY, '1'); } catch (e) { /* private mode */ } }
    }
    const landing = document.getElementById('view-landing');
    const game = document.getElementById('view-game');
    const onLanding = !!(landing && landing.classList.contains('active'));
    const inGame = !!(game && game.classList.contains('active'));
    const inTraining = document.body.classList.contains('train-on') || document.body.classList.contains('train-gate');
    let landedAt = 0;
    if (ses) {
      landedAt = Number(ses.getItem(LANDED_KEY) || 0);
      if (onLanding && !inGame && !inTraining && !landedAt) {
        landedAt = now;
        try { ses.setItem(LANDED_KEY, String(now)); } catch (e) { /* private mode */ }
      }
    }
    return {
      ua: navigator.userAgent || '',
      platform: navigator.platform,
      maxTouchPoints: navigator.maxTouchPoints || 0,
      standalone: displayMode !== 'browser' || navigator.standalone === true,
      displayMode: displayMode,
      navigatorStandalone: navigator.standalone === true,
      now: now,
      snoozeUntil: box ? Number(box.getItem(SNOOZE_KEY) || 0) : 0,
      sessionShown: !!(ses && ses.getItem(SEEN_KEY) === '1'),
      shownToday: box ? box.getItem(DAY_KEY) === lagosDay(now) : false,
      landedAt: landedAt || now,
      gamesPlayed: box ? Number(box.getItem(GAMES_KEY) || 0) : 0,
      inGame: inGame,
      inTraining: inTraining,
      onLanding: onLanding,
      hasPrompt: !!deferred,
      chipOpen: chipOpen,
      seenStandalone: seenStandalone
    };
  }

  function slot() {
    let el = document.getElementById('installSlot');
    if (el) return el;
    const play = document.getElementById('quickBtn');
    if (!play || !play.parentNode) return null;
    el = document.createElement('div');
    el.id = 'installSlot';
    el.hidden = true;
    play.parentNode.insertBefore(el, play.nextSibling);
    return el;
  }

  function backdrop() {
    let el = document.getElementById('installBackdrop');
    if (el) return el;
    el = document.createElement('div');
    el.id = 'installBackdrop';
    el.className = 'install-backdrop';
    el.hidden = true;
    document.body.appendChild(el);
    return el;
  }

  function hideChip() {
    chipOpen = false;
    const el = document.getElementById('installSlot');
    if (el) { el.hidden = true; el.innerHTML = ''; el.dataset.kind = ''; el.dataset.sheet = ''; }
  }

  function hide() {
    hideChip();
    closeSheet();
  }

  function markSeen() {
    const ses = storage('session');
    if (ses) { try { ses.setItem(SEEN_KEY, '1'); } catch (e) { /* private mode */ } }
  }

  function dismiss(now) {
    const box = storage('local');
    if (box) { try { box.setItem(SNOOZE_KEY, String(snoozeUntil(now || Date.now()))); } catch (e) { /* still close */ } }
    markSeen();
    hide();
  }

  // ---- The game-feel sheet -------------------------------------------
  // One sticker sheet for every kind, rendered into #installBackdrop.
  // sheetState: { variant, mode: 'ask' | 'celebrate', reason }.
  let sheetState = null;
  let celebrateTimer = 0;
  let lastInteract = Date.now();
  let helloArmed = false;

  const CONFETTI_COLORS = ['#FFB800', '#FF5C8A', '#39C2D7', '#FFF3D6', '#7BD88F'];

  function burstHtml() {
    let coins = '';
    for (let i = 0; i < 10; i++) {
      const ang = (i / 10) * Math.PI * 2 + 0.35;
      const dist = 54 + (i % 3) * 18;
      const tx = Math.round(Math.cos(ang) * dist);
      const ty = Math.round(Math.sin(ang) * dist * 0.72) - 10;
      coins += '<span class="kp-inst-coin" style="--tx:' + tx + 'px;--ty:' + ty + 'px;--cd:' + (i * 45) + 'ms"></span>';
    }
    let confetti = '';
    for (let i = 0; i < 8; i++) {
      confetti += '<span class="kp-inst-confetti" style="left:' + (6 + i * 12) + '%;--rot:' + ((i * 67) % 160 - 80) + 'deg;--cd:' + (140 + i * 70) + 'ms;background:' + CONFETTI_COLORS[i % CONFETTI_COLORS.length] + '"></span>';
    }
    return '<span class="kp-inst-burst" aria-hidden="true">' + coins + confetti + '</span>';
  }

  // The iOS mini-guide: one phone mock, three beats on a 6.4s CSS loop.
  // No :has, no container queries, so iOS 16 Safari runs it as-is. The
  // static list beside it only shows under prefers-reduced-motion.
  function guideHtml() {
    let apps = '';
    for (let i = 0; i < 12; i++) {
      apps += i === 5
        ? '<span class="kp-ig-app kp-ig-app-kolo"><img src="/icons/icon-192.png" alt=""></span>'
        : '<span class="kp-ig-app"></span>';
    }
    return '<div class="kp-inst-guide" aria-hidden="true">' +
      '<div class="kp-ig-phone">' +
        '<div class="kp-ig-notch"></div>' +
        '<div class="kp-ig-home">' + apps + '</div>' +
        '<div class="kp-ig-browser">' +
          '<div class="kp-ig-page"><span class="kp-ig-line"></span><span class="kp-ig-line short"></span><span class="kp-ig-block"></span></div>' +
          '<div class="kp-ig-menu">' +
            '<div class="kp-ig-row"><span class="kp-ig-rico"></span><span class="kp-ig-rline"></span></div>' +
            '<div class="kp-ig-row kp-ig-row-hot">' + ICON_PLUS + '<span>Add to Home Screen</span></div>' +
            '<div class="kp-ig-row"><span class="kp-ig-rico"></span><span class="kp-ig-rline"></span></div>' +
          '</div>' +
          '<div class="kp-ig-toolbar">' +
            '<span class="kp-ig-tool"></span>' +
            '<span class="kp-ig-tool kp-ig-share">' + ICON_SHARE + '<span class="kp-ig-arrowwrap"><span class="kp-ig-arrow"></span></span></span>' +
            '<span class="kp-ig-tool"></span>' +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div class="kp-ig-caps"><span class="kp-ig-cap kp-ig-cap1">Tap Share</span><span class="kp-ig-cap kp-ig-cap2">Tap Add to Home Screen</span><span class="kp-ig-cap kp-ig-cap3">Kolopoly lands on your home screen</span></div>' +
    '</div>' +
    '<ol class="kp-inst-guide-static">' +
      '<li><span class="kp-inst-num">1</span>' + ICON_SHARE + '<span>Tap Share in Safari\'s toolbar</span></li>' +
      '<li><span class="kp-inst-num">2</span>' + ICON_PLUS + '<span>Tap Add to Home Screen</span></li>' +
      '<li><span class="kp-inst-num">3</span><img src="/icons/icon-192.png" alt="" width="28" height="28"><span>Open Kolopoly from your home screen</span></li>' +
    '</ol>';
  }

  function sheetHtml(variant, mode) {
    const party = mode === 'celebrate';
    let title, line, body = '', primary = '', later = true;
    if (party) {
      title = "You're in!";
      line = 'Kolopoly now lives on your home screen.';
      primary = '<button type="button" class="kp-inst-primary" data-act="play">Play</button>';
      later = false;
    } else if (variant === 'ios-inapp' || variant === 'android-inapp') {
      title = variant === 'ios-inapp' ? 'Open in Safari to install' : 'Open in Chrome to install';
      line = 'Install only works in the full browser.';
      primary = '<button type="button" class="kp-inst-primary" data-act="copy">COPY LINK</button>';
    } else if (variant === 'ios') {
      title = 'Put Kolopoly on your home screen';
      line = "One tap to play. Full screen. Get a ping when it's your turn.";
      body = guideHtml();
      primary = '<button type="button" class="kp-inst-primary" data-act="got">Got it</button>';
    } else {
      title = 'Put Kolopoly on your home screen';
      line = "One tap to play. Full screen. Get a ping when it's your turn.";
      primary = deferred
        ? '<button type="button" class="kp-inst-primary" data-act="install">ADD TO HOME SCREEN</button>'
        : '<p class="kp-inst-hint">Open the Chrome menu and tap <b>Install app</b>.</p>';
    }
    return '<div class="kp-inst-sheet' + (party ? ' kp-inst-party' : '') + '" role="dialog" aria-modal="true" aria-label="' + title + '">' +
      '<div class="kp-inst-grab"></div>' +
      '<div class="kp-inst-iconwrap"><img class="kp-inst-icon" src="/icons/icon-192.png" alt="" width="76" height="76">' + burstHtml() + '</div>' +
      '<h2 class="kp-inst-title">' + title + '</h2>' +
      '<p class="kp-inst-line">' + line + '</p>' +
      body +
      primary +
      (later ? '<button type="button" class="kp-inst-later" data-act="later">Maybe later</button>' : '') +
    '</div>';
  }

  function tapSfx(kind) {
    try { if (typeof window !== 'undefined' && typeof window.__kpUiTap === 'function') window.__kpUiTap(kind); } catch (e) { /* silent is fine */ }
  }

  function playCashSfx() {
    try {
      if (typeof window !== 'undefined' && typeof window.playCash === 'function') { window.playCash(0.9); return; }
    } catch (e) { /* fall through to the raw file */ }
    try {
      const a = new Audio('/sfx/cash.mp3');
      if (a && typeof a.play === 'function') {
        const p = a.play();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    } catch (e) { /* silent is fine */ }
  }

  function renderSheet(variant, mode, reason) {
    const bg = backdrop();
    if (!bg) return false;
    sheetState = { variant: variant, mode: mode, reason: reason || '' };
    sheetOpen = true;
    bg.classList.add('kp-inst-on');
    bg.innerHTML = sheetHtml(variant, mode);
    bg.hidden = false;
    wireSheet(bg);
    if (mode === 'celebrate' && variant !== 'welcome') {
      playCashSfx();
      clearTimeout(celebrateTimer);
      celebrateTimer = setTimeout(() => {
        if (sheetState && sheetState.mode === 'celebrate') closeSheet();
      }, 2400);
    }
    return true;
  }

  function wireSheet(bg) {
    // The backdrop dismisses on pointerdown on the backdrop itself,
    // never on a press that starts inside the sheet.
    bg.onpointerdown = (ev) => { if (ev.target === bg) closeSheet(); };
    const primary = bg.querySelector('.kp-inst-primary');
    if (primary) primary.addEventListener('click', () => onPrimary(primary));
    const later = bg.querySelector('.kp-inst-later');
    if (later) later.addEventListener('click', () => { tapSfx('small'); dismiss(Date.now()); });
  }

  function onPrimary(btn) {
    if (!sheetState) return;
    const act = btn.getAttribute('data-act');
    tapSfx('big');
    if (act === 'play' || act === 'got') { closeSheet(); return; }
    if (act === 'copy') { copySiteLink(btn); return; }
    if (act === 'install') {
      const ev = deferred;
      deferred = null;
      if (!ev || typeof ev.prompt !== 'function') { closeSheet(); return; }
      try { ev.prompt(); } catch (e) { closeSheet(); return; }
      const done = (choice) => {
        if (!sheetState || sheetState.variant !== 'android' || sheetState.mode !== 'ask') return;
        if (choice && choice.outcome === 'accepted') renderSheet('android', 'celebrate', 'install');
        else closeSheet();
      };
      if (ev.userChoice && typeof ev.userChoice.then === 'function') ev.userChoice.then(done, () => closeSheet());
      else closeSheet();
    }
  }

  function copySiteLink(btn) {
    const url = (typeof location !== 'undefined' && location.origin ? location.origin : 'https://kolopoly.fun') + '/';
    const flip = () => {
      const old = btn.textContent;
      btn.textContent = 'Copied';
      btn.classList.add('kp-inst-copied');
      setTimeout(() => { btn.textContent = old; btn.classList.remove('kp-inst-copied'); }, 1600);
    };
    const fallback = () => {
      try {
        const ta = document.createElement('textarea');
        ta.value = url;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        flip();
      } catch (e) { /* nothing else to offer */ }
    };
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(url).then(flip, fallback);
    } else fallback();
  }

  function closeSheet() {
    sheetState = null;
    sheetOpen = false;
    clearTimeout(celebrateTimer);
    const bg = typeof document !== 'undefined' ? document.getElementById('installBackdrop') : null;
    if (bg) {
      bg.hidden = true;
      bg.innerHTML = '';
      bg.classList.remove('kp-inst-on');
      bg.onpointerdown = null;
    }
  }

  // Manual open (the chip's How button, the retention guide, tests).
  // False on desktop or when the app is already installed.
  function openSheet(reason) {
    if (typeof document === 'undefined') return false;
    if (sheetState) return true;
    const env = readEnv(Date.now());
    if (!env) return false;
    const kind = env.kind || device(env.ua, env);
    if (kind === 'desktop') return false;
    if (installed(env)) return false;
    return renderSheet(kind, 'ask', reason || 'manual');
  }

  // A finished game (or a win) arms a moment; the sheet itself opens
  // from the tick once the player is back on the landing.
  function celebrate(kind) {
    noteGame();
    const ses = storage('session');
    if (ses) { try { ses.setItem(PENDING_KEY, kind === 'win' ? 'win' : 'finish'); } catch (e) { /* private mode */ } }
  }

  function stampDay(now) {
    const box = storage('local');
    if (box) { try { box.setItem(DAY_KEY, lagosDay(now)); } catch (e) { /* private mode */ } }
  }

  function sheetTriggers(env) {
    if (sheetState) return;
    const now = env.now || Date.now();
    const box = storage('local');
    const ses = storage('session');
    if (!box || !ses) return;
    // Standalone welcome: the first launch from the home screen icon
    // gets one celebration, once ever. The flag is set up front so a
    // crash or a fast exit never repeats it.
    if (installed(env)) {
      if (!helloArmed && box.getItem(HELLO_KEY) !== '1') {
        try { box.setItem(HELLO_KEY, '1'); } catch (e) { /* private mode */ }
        helloArmed = true;
      }
      if (helloArmed && env.onLanding && now - lastInteract >= 1200) {
        helloArmed = false;
        renderSheet('welcome', 'celebrate', 'welcome');
      }
      return;
    }
    // Count this browser session's landing visit, once per session.
    if (env.onLanding && ses.getItem(COUNTED_KEY) !== '1') {
      try { ses.setItem(COUNTED_KEY, '1'); } catch (e) { /* private mode */ }
      let visits = Number(box.getItem(VISITS_KEY) || 0);
      if (!(visits >= 0)) visits = 0;
      try { box.setItem(VISITS_KEY, String(visits + 1)); } catch (e) { /* private mode */ }
    }
    // A finished game or a win is waiting for its moment.
    const pending = ses.getItem(PENDING_KEY);
    if (pending) {
      const m = moment(env);
      if (m.show) {
        try { ses.removeItem(PENDING_KEY); } catch (e) { /* ignore */ }
        stampDay(now);
        renderSheet(m.kind, 'ask', pending === 'win' ? 'win' : 'finish');
        return;
      }
      // Busy or away keeps the moment; every other gate ends it.
      if (m.reason !== 'busy' && m.reason !== 'away') {
        try { ses.removeItem(PENDING_KEY); } catch (e) { /* ignore */ }
      }
    }
    // Second visit: the landing has settled, offer once a day.
    if (Number(box.getItem(VISITS_KEY) || 0) >= 2 && env.onLanding && now - lastInteract >= 1500) {
      const m2 = moment(env);
      if (m2.show) {
        stampDay(now);
        renderSheet(m2.kind, 'ask', 'visit');
      }
    }
  }

  function paint(choice, now) {
    const el = slot();
    if (!el) return;
    if (!choice.show) { hideChip(); return; }
    if (el.dataset.kind === choice.kind && !el.hidden) return;
    markSeen();
    chipOpen = true;
    el.dataset.kind = choice.kind;
    el.dataset.sheet = '';
    const inApp = choice.kind === 'ios-inapp' || choice.kind === 'android-inapp';
    const title = choice.kind === 'ios-inapp' ? 'Open in Safari' : (choice.kind === 'android-inapp' ? 'Open in Chrome' : 'Install Kolopoly');
    const sub = inApp ? 'Install only works there' : 'Plays full screen, opens faster';
    const action = choice.kind === 'ios' ? 'How' : (choice.kind === 'android' ? 'Install' : '');
    el.hidden = false;
    el.innerHTML = '<div class="install-chip">' +
      '<div class="install-top">' +
      '<img src="/icons/icon-192.png" alt="" width="36" height="36">' +
      '<b>' + title + '</b>' +
      (action ? '<button type="button" class="install-go install-chip-go">' + action + '</button>' : '') +
      '<button type="button" class="install-x" aria-label="Not now">×</button></div>' +
      '<small>' + sub + '</small></div>';
    const go = el.querySelector('.install-chip-go');
    const ex = el.querySelector('.install-x');
    if (ex) ex.addEventListener('click', () => dismiss(now));
    if (go) go.addEventListener('click', () => {
      if (choice.kind === 'android' && deferred && typeof deferred.prompt === 'function') {
        const ev = deferred;
        deferred = null;
        try { ev.prompt(); } catch (e) { /* the browser sheet owns the rest */ }
        dismiss(now);
        return;
      }
      if (choice.kind === 'ios') openSheet('chip');
    });
  }

  function tick(now) {
    if (typeof document === 'undefined') return { show: false, reason: 'no-dom' };
    const env = readEnv(now || Date.now());
    const choice = decide(env);
    paint(choice, env.now);
    sheetTriggers(env);
    return choice;
  }

  function noteGame() {
    const box = storage('local');
    if (box) { try { box.setItem(GAMES_KEY, '1'); } catch (e) { /* private mode */ } }
  }

  function notePrompt(event) {
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    deferred = event;
    tick(Date.now());
  }

  function followLaunch(params) {
    if (typeof location === 'undefined') return;
    const target = params && params.targetURL;
    const next = sameScopeLaunch(target, location.href);
    if (next) location.assign(next);
  }

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    window.addEventListener('beforeinstallprompt', notePrompt);
    window.addEventListener('appinstalled', () => {
      deferred = null;
      // The sheet was open for this install: swap it to the party.
      if (sheetState && sheetState.variant === 'android' && sheetState.mode === 'ask') {
        renderSheet('android', 'celebrate', 'installed');
        return;
      }
      hide();
    });
    const bumpInteract = () => { lastInteract = Date.now(); };
    window.addEventListener('pointerdown', bumpInteract, { passive: true });
    window.addEventListener('keydown', bumpInteract);
    window.addEventListener('scroll', bumpInteract, { passive: true });
    if (window.launchQueue && typeof window.launchQueue.setConsumer === 'function') {
      try { window.launchQueue.setConsumer(followLaunch); } catch (e) { /* the browser navigates on its own */ }
    }
    const boot = () => {
      tick(Date.now());
      setInterval(() => tick(Date.now()), 1000);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
  }

  return {
    device: device,
    decide: decide,
    moment: moment,
    installed: installed,
    snoozeUntil: snoozeUntil,
    linkInScope: linkInScope,
    sameScopeLaunch: sameScopeLaunch,
    SNOOZE_MS: SNOOZE_MS,
    FIRST_WAIT_MS: FIRST_WAIT_MS,
    noteGame: noteGame,
    notePrompt: notePrompt,
    celebrate: celebrate,
    openSheet: openSheet,
    tick: tick,
    hide: hide
  };
});
