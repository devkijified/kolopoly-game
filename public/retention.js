'use strict';
// Daily market shelf, home-screen install, and whisper opt-in.
// The ask waits for a win or the first Claim. Nothing here subscribes
// on a cold landing. Sound-off and the shelf switch can mute whispers.
// A phone that already refused permission is not asked again.
(function () {
  const SNOOZE_MS = 14 * 24 * 60 * 60 * 1000;
  let deferredInstall = null;
  let pushEnabled = false;
  let publicKey = null;
  let subscribed = false;
  let serverMuted = false;
  let serverDenied = false;
  let asking = false;
  let syncing = false;
  let deviceHasSub = false;
  let installShown = false;
  let refreshed = false;
  let winPending = false;
  let claimPending = false;

  function clientId() {
    try { return localStorage.getItem('kolopolyClientId') || ''; } catch (e) { return ''; }
  }
  function seatToken() {
    try {
      const raw = localStorage.getItem('kolopolySeatLS') || sessionStorage.getItem('kolopolySeat');
      const seat = JSON.parse(raw || 'null');
      return seat && seat.token ? seat.token : '';
    } catch (e) { return ''; }
  }
  function playerName() {
    try { return localStorage.getItem('kolopolyName') || ''; } catch (e) { return ''; }
  }
  function localMuted() {
    try { return localStorage.getItem('kolopolyWhisperMuted') === '1'; } catch (e) { return false; }
  }
  function setLocalMuted(on) {
    try {
      if (on) localStorage.setItem('kolopolyWhisperMuted', '1');
      else localStorage.removeItem('kolopolyWhisperMuted');
    } catch (e) { /* storage can be closed */ }
  }
  function snoozed() {
    try { return Number(localStorage.getItem('kolopolyRetentionLater') || 0) > Date.now(); }
    catch (e) { return false; }
  }
  function standalone() {
    return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  }
  function ios() {
    const ua = navigator.userAgent || '';
    return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }
  function $(id) { return document.getElementById(id); }
  function setLine(text) { const el = $('marketLine'); if (el) el.textContent = text || ''; }

  function authToken() {
    try { return localStorage.getItem('kolopolyAuthToken') || ''; } catch (e) { return ''; }
  }
  function identityBody() {
    const body = { clientId: clientId(), token: seatToken(), name: playerName() };
    const t = authToken();
    if (t) body.authToken = t;
    return body;
  }
  async function post(url, extra) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.assign(identityBody(), extra || {}))
    });
    return res.json();
  }

  function renderShelf() {
    const shelf = $('marketShelf');
    if (!shelf) return;
    if (window.KPRewards && window.KPRewards.current) window.KPRewards.paintShelf(window.KPRewards.current);
  }
  function paintShelfBtn(view) {
    const b = $('shelfBtn');
    if (!b) return;
    const landing = document.getElementById('view-landing');
    const onLanding = !!(landing && landing.classList.contains('active'));
    if (!onLanding || !clientId()) { b.classList.add('hidden'); return; }
    b.classList.remove('hidden', 'ready');
    b.setAttribute('aria-label', claimableOf(view) ? "Market shelf, today's drop is ready" : 'Market shelf');
    if (!b.dataset.drawn) {
      b.dataset.drawn = '1';
      b.innerHTML = '<svg width="18" height="18" viewBox="0 0 32 32" aria-hidden="true"><ellipse cx="16" cy="18" rx="10" ry="7" fill="none" stroke="currentColor" stroke-width="2"/><path d="M10 17c2 2 10 2 12 0" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>';
    }
  }
  function setShelfOpen(on) {
    const card = $('marketCard');
    const close = $('shelfClose');
    if (card) card.classList.toggle('market-open', !!on);
    if (close) close.classList.toggle('hidden', !on);
    paintStrip();
  }
  function claimableOf(view) {
    if (v2view && typeof v2view.canClaim === 'boolean') return !!v2view.canClaim;
    return !!(view && view.canClaim);
  }
  function renderClaim(view) {
    const btn = $('claimBtn');
    if (!btn || !view) return;
    const can = claimableOf(view);
    if (can) {
      btn.disabled = false;
      btn.classList.remove('hidden');
      btn.classList.add('claim-live');
      tileState(btn, 'ready');
      setDailyTitle(btn, 'Claim your drop');
      setLine('');
    } else {
      btn.classList.remove('claim-live');
      btn.classList.add('hidden');
      btn.disabled = true;
      setLine('');
    }
    renderShelf();
    paintShelfBtn(view);
    paintSpin(view);
    paintEvent(view);
    paintRematch(view);
    layoutBoard();
    window.__kpRivalries = (view && view.rivalries) || [];
    lastView = view;
    paintStrip();
    paintHudClaim(view);
    if (window.KPpaintAccountChip) window.KPpaintAccountChip(v2view);
  }

  // The landing carries ONE compact shelf strip fed by the v2 view:
  // kolo pieces, streak, and a held ticket. The old "Postcards 0/12"
  // cell was the board-card album, not the sticker book, so it left
  // the strip. The sticker album lives on the cash sheet.
  let v2view = null;
  let lastView = null;
  async function refreshV2() {
    const id = clientId();
    if (!id) return;
    try {
      const res = await fetch('/api/retention?v=2&clientId=' + encodeURIComponent(id) + (authToken() ? '&authToken=' + encodeURIComponent(authToken()) : ''));
      const v = await res.json();
      if (!v || !v.ok) return;
      v2view = v;
      paintStrip();
      if (lastView) renderClaim(lastView);
      else paintHudClaim(v);
      if (window.KPpaintAccountChip) window.KPpaintAccountChip(v2view);
      if (window.KPrefreshHudWallet) window.KPrefreshHudWallet();
    } catch (e) { /* the strip can wait for the next open */ }
  }
  const KOLO_COIN_SLOTS = [
    [20.5, 45], [28, 47], [35.5, 45],
    [20.5, 37.2], [28, 38.6], [35.5, 37.2],
    [28, 30.2]
  ];
  const KOLO_DROP_SVG = '<svg viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="7" fill="#FFD34D" stroke="#101010" stroke-width="1.8"/><circle cx="9" cy="9" r="3.6" fill="none" stroke="#101010" stroke-width="1.2"/></svg>';
  function koloJarSvg(have, need) {
    const n = Math.max(1, need || 7);
    const filled = Math.max(0, Math.min(n, have || 0));
    const full = filled >= n;
    let coins = '';
    for (let i = 0; i < n && i < KOLO_COIN_SLOTS.length; i++) {
      const p = KOLO_COIN_SLOTS[i];
      const on = i < filled;
      if (on) {
        coins += '<circle class="kolo-coin is-in" cx="' + p[0] + '" cy="' + p[1] + '" r="3.35" fill="#FFD34D" stroke="#101010" stroke-width="1.55"/>';
        coins += '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="1.55" fill="none" stroke="#C98A10" stroke-width="0.85"/>';
        coins += '<circle cx="' + (p[0] - 0.95) + '" cy="' + (p[1] - 1) + '" r="0.85" fill="#FFF3B0"/>';
      } else {
        coins += '<circle class="kolo-coin is-empty" cx="' + p[0] + '" cy="' + p[1] + '" r="3.35" fill="#8A4218" stroke="#101010" stroke-width="1.45"/>';
        coins += '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="1.55" fill="' + (full ? '#E39A3A' : '#C6743A') + '"/>';
      }
    }
    const cracks = full
      ? '<path d="M16.2 31 L19.6 36.5 L17.4 43" fill="none" stroke="#101010" stroke-width="1.55" stroke-linecap="round"/>'
        + '<path d="M17 32 L19.6 36.5" fill="none" stroke="#FFD27A" stroke-width="0.8" stroke-linecap="round" opacity="0.85"/>'
        + '<path d="M39.8 29.5 L37.2 36 L40.2 43" fill="none" stroke="#101010" stroke-width="1.55" stroke-linecap="round"/>'
        + '<path d="M39 30.5 L37.2 36" fill="none" stroke="#FFD27A" stroke-width="0.8" stroke-linecap="round" opacity="0.85"/>'
      : '';
    const body = full ? '#E39A3A' : '#C6743A';
    const shine = full ? '#FFD27A' : '#E8A45C';
    return '<svg class="kolo-jar" viewBox="0 0 56 56" width="48" height="48" aria-hidden="true">'
      + '<ellipse cx="28" cy="52" rx="15" ry="2.6" fill="#101010" opacity="0.28"/>'
      + '<path d="M15 20 C13 23 11 30 13 40 C15 50 20 53.5 28 53.5 C36 53.5 41 50 43 40 C45 30 43 23 41 20 Z" fill="' + body + '" stroke="#101010" stroke-width="2.6" stroke-linejoin="round"/>'
      + '<path d="M19 28 C18 36 21 46 28 48" fill="none" stroke="' + shine + '" stroke-width="2.2" stroke-linecap="round" opacity="0.9"/>'
      + '<path d="M18.5 20 C18.5 16.2 22.5 14 28 14 C33.5 14 37.5 16.2 37.5 20" fill="#D8894A" stroke="#101010" stroke-width="2.6" stroke-linejoin="round"/>'
      + '<ellipse cx="28" cy="15.2" rx="7.2" ry="2.5" fill="#101010"/>'
      + '<ellipse cx="28" cy="13.8" rx="7.2" ry="2.3" fill="#E39A4A" stroke="#101010" stroke-width="2.2"/>'
      + coins + cracks
      + '</svg>';
  }
  function koloFlameSvg(days) {
    const lit = days > 0;
    const outer = lit ? '#FF7A1A' : '#6A736F';
    const mid = lit ? '#FFB02A' : '#8B938E';
    const inner = lit ? '#FFE48A' : '#AEB6B1';
    return '<svg class="kolo-flame-ico" viewBox="0 0 28 36" width="26" height="32" aria-hidden="true">'
      + '<path d="M14 3 C16 10 22 13 22 20 C22 28 18.5 33 14 33 C9.5 33 6 28 6 20 C6 13 11 10 14 3 Z" fill="' + outer + '" stroke="#101010" stroke-width="2.4" stroke-linejoin="round"/>'
      + '<path d="M14 13 C15.4 17 19 19 19 23.5 C19 27.5 16.8 30 14 30 C11.2 30 9 27.5 9 23.5 C9 19 12.2 17 14 13 Z" fill="' + mid + '" stroke="#101010" stroke-width="1.5" stroke-linejoin="round"/>'
      + (lit ? '<path d="M14 20 C14.8 22 17 23 16.4 26 C15.6 28 14 28.5 14 28.5 C13 27.8 12.2 26.4 12.4 24.6 C12.6 22.6 13.4 21.4 14 20 Z" fill="' + inner + '"/>' : '')
      + '</svg>';
  }
  function koloTicketSvg() {
    return '<svg viewBox="0 0 36 24" width="28" height="20" aria-hidden="true">'
      + '<path d="M3 4 H25 L33 12 L25 20 H3 C3 16 6 14 6 12 C6 10 3 8 3 4 Z" fill="#FFD34D" stroke="#101010" stroke-width="2.2" stroke-linejoin="round"/>'
      + '<path d="M11 7 V17" fill="none" stroke="#101010" stroke-width="1.5" stroke-dasharray="1.8 1.6"/>'
      + '<circle cx="20" cy="12" r="2.2" fill="#101010"/>'
      + '</svg>';
  }
  function flameKind(days) {
    if (days <= 0) return 'off';
    if (days <= 2) return 'low';
    if (days <= 6) return 'mid';
    if (days <= 11) return 'hot';
    return 'blaze';
  }
  function prefersReduceMotion() {
    try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return false; }
  }
  function animateKoloDrop() {
    if (prefersReduceMotion()) return;
    const art = document.querySelector('#shelfStrip .kolo-pot-art');
    const flame = document.querySelector('#shelfStrip .kolo-flame');
    if (flame) {
      flame.classList.remove('kolo-flame-flick');
      void flame.offsetWidth;
      flame.classList.add('kolo-flame-flick');
      setTimeout(() => flame.classList.remove('kolo-flame-flick'), 600);
    }
    if (!art || !art.getBoundingClientRect) return;
    const r = art.getBoundingClientRect();
    if (!r.width) return;
    const coin = document.createElement('div');
    coin.className = 'kolo-drop-coin';
    coin.innerHTML = KOLO_DROP_SVG;
    coin.style.left = (r.left + r.width / 2 - 9) + 'px';
    coin.style.top = (r.top - 26) + 'px';
    document.body.appendChild(coin);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      coin.style.transform = 'translateY(' + (r.height * 0.42 + 18) + 'px) scale(0.55)';
      coin.style.opacity = '0.15';
    }));
    setTimeout(() => {
      coin.remove();
      art.classList.add('kolo-pot-catch');
      setTimeout(() => art.classList.remove('kolo-pot-catch'), 420);
    }, 520);
  }
  function paintStrip() {
    const strip = $('shelfStrip');
    if (!strip) return;
    const card = $('marketCard');
    if (!v2view || (card && card.classList.contains('market-open'))) { strip.classList.add('hidden'); return; }
    const kolo = v2view.kolo || { pieces: 0, piecesNeeded: 7, ticket: null };
    const need = kolo.piecesNeeded || 7;
    const have = Math.max(0, Math.min(need, Number(kolo.pieces) || 0));
    const days = (v2view.streak && typeof v2view.streak.week === 'number') ? v2view.streak.week : 0;
    const can = claimableOf(lastView);
    const full = have >= need;
    const kind = flameKind(days);
    const flameLabel = days <= 0
      ? (can ? '' : 'Claim to light')
      : (days === 1 ? '1 day' : days + ' days');
    const aria = 'Your kolo, ' + have + ' of ' + need + ' pieces, '
      + (days <= 0 ? 'streak unlit' : (days === 1 ? '1 day streak' : days + ' day streak'))
      + (kolo.ticket ? ', entry ticket in hand' : '')
      + '. Open your shelf.';
    strip.classList.add('kolo-pot');
    strip.classList.toggle('kolo-pot-full', full);
    strip.classList.toggle('kolo-pot-claimable', can);
    let html = '<button type="button" class="kolo-pot-main" id="koloPotOpen" aria-label="' + esc(aria) + '">'
      + '<span class="kolo-pot-art' + (full ? ' is-full' : '') + '" aria-hidden="true">' + koloJarSvg(have, need) + '</span>'
      + '<span class="kolo-pot-count"><span class="kolo-pot-num">' + have + '/' + need + '</span><span class="kolo-pot-word">Kolo</span></span>'
      + '<span class="kolo-flame kolo-flame-' + kind + (days <= 0 ? ' is-off' : ' is-lit') + '" aria-hidden="true">'
      + koloFlameSvg(days)
      + (flameLabel ? '<span class="kolo-flame-lab">' + esc(flameLabel) + '</span>' : '')
      + '</span>';
    if (kolo.ticket) {
      html += '<span class="kolo-ticket" aria-hidden="true">' + koloTicketSvg() + '<span class="kolo-ticket-lab">Ticket</span></span>';
    }
    html += '</button>';
    if (can) {
      html += '<button type="button" class="kolo-pot-claim" id="koloPotClaim" aria-label="Claim today\'s drop">'
        + '<span class="kolo-pot-claim-dot" aria-hidden="true"></span>CLAIM</button>';
    }
    strip.innerHTML = html;
    strip.classList.remove('hidden');
  }
  // The phone rig can force a permission or a missing push stack when it
  // is proving the opt-in states. A real visit never sets these.
  function notificationPermission() {
    try { if (typeof window.__kpForcePerm === 'string') return window.__kpForcePerm; } catch (e) { /* use the browser */ }
    if (typeof Notification === 'undefined') return 'unsupported';
    return Notification.permission;
  }
  function browserCanPush() {
    try { if (window.__kpForcePush === 'off') return false; } catch (e) { /* use the browser */ }
    return typeof Notification !== 'undefined' && 'serviceWorker' in navigator && typeof window.PushManager === 'function';
  }
  function iosNeedsIcon() {
    return ios() && !standalone() && notificationPermission() !== 'granted';
  }
  function pushDenied() {
    const perm = notificationPermission();
    if (perm === 'denied') return true;
    if (perm === 'granted') return false;
    return !!serverDenied;
  }
  function iosNeedsHome() {
    return ios() && !standalone();
  }
  function whispersOn() {
    if (iosNeedsHome()) return false;
    if (!browserCanPush() || pushDenied()) return false;
    // The server is the witness once this phone is subscribed. A stale
    // mute bit on the phone, or the game sound being off, does not put
    // the switch back to Muted after the owner turned whispers on.
    if (subscribed && !serverMuted) return true;
    if (localMuted() || serverMuted) return false;
    if (deviceHasSub) return true;
    return notificationPermission() === 'granted' && subscribed;
  }
  function canAskWhisper() {
    if (!pushEnabled || !browserCanPush()) return false;
    if (pushDenied() || whispersOn()) return false;
    if (localMuted() || serverMuted) return false;
    if (iosNeedsIcon()) return false;
    return true;
  }
  function renderSwitch() {
    const box = $('optWhisper');
    const cap = $('whisperCap');
    const row = box ? box.closest('.whisper-row') : null;
    if (!box) return;
    syncing = true;
    const denied = pushDenied();
    const on = whispersOn();
    const canBrowser = browserCanPush();
    const muted = !on && !denied && (localMuted() || serverMuted);
    box.checked = on;
    box.disabled = !clientId() || !pushEnabled || !canBrowser || denied;
    let state = '';
    if (cap) {
      if (iosNeedsHome()) { cap.textContent = 'Add to Home Screen to get alerts'; state = 'ios'; box.checked = false; box.disabled = false; }
      else if (!pushEnabled) { cap.textContent = 'Off'; state = 'off'; }
      else if (!canBrowser) { cap.textContent = 'Unavailable'; state = 'unavailable'; }
      else if (denied) { cap.textContent = 'Blocked'; state = 'blocked'; }
      else if (muted) { cap.textContent = 'Muted'; state = 'muted'; }
      else if (on) { cap.textContent = 'On'; state = 'on'; }
      else cap.textContent = '';
      cap.dataset.state = state;
    }
    if (row) row.classList.toggle('is-on', on);
    syncing = false;
    paintSheet();
  }
  function paintSheet() {
    const sheet = $('retentionSheet');
    if (!sheet || sheet.classList.contains('hidden')) return;
    const reason = sheet.dataset.reason || '';
    const canInstall = !standalone() && (!!deferredInstall || ios());
    const ask = canAskWhisper();
    const on = whispersOn();
    const denied = pushDenied();
    const muted = !on && (localMuted() || serverMuted);
    const perm = notificationPermission();
    const title = $('retentionTitle');
    const body = $('retentionBody');
    const iosLine = $('retentionIos');
    const installBtn = $('retentionInstall');
    const whisperBtn = $('retentionWhisper');
    const later = $('retentionLater');
    const live = $('retentionLive');
    const status = $('retentionStatus');
    const close = $('retentionClose');
    if (title) title.textContent = reason === 'win' ? 'The table remembers a landlord' : 'The market knows your shelf';
    if (iosLine) {
      iosLine.textContent = ios() && !standalone()
        ? 'On iPhone, tap Share, then Add to Home Screen. Whispers only arrive from that icon.'
        : '';
    }
    let statusText = '';
    if (on) {
      if (body) body.textContent = canInstall
        ? 'Whispers are on. Add Kolopoly to your home screen so the table stays one tap away.'
        : 'Whispers are on. The table will tap you when the pot swells, your seat is held, or the next drop is ready.';
    } else if (denied) {
      statusText = 'Whispers blocked';
      if (body) body.textContent = 'This phone already refused whispers. Turn them on in the phone settings if you change your mind. The shelf still works.';
    } else if (!browserCanPush()) {
      statusText = 'Whispers unavailable';
      if (body) body.textContent = 'This phone cannot take whispers. The shelf still works.';
    } else if (!pushEnabled) {
      statusText = 'Whispers off';
      if (body) body.textContent = 'Whispers are not turned on for this server yet. Your packs still dey your shelf.';
    } else if (iosNeedsIcon()) {
      if (body) body.textContent = 'Add Kolopoly to your home screen so the table stays one tap away. Whispers only arrive from that icon.';
    } else if (muted) {
      statusText = 'Whispers muted';
      if (body) body.textContent = 'Whispers are quiet on this phone. Turn them back on when you want the table to tap you.';
    } else if (perm === 'granted') {
      if (body) body.textContent = 'This phone already allowed whispers. One tap finishes it. The table will tap you when the pot swells, your seat is held, or the next drop is ready.';
    } else if (body) {
      body.textContent = 'Add Kolopoly to your home screen so the table stays one tap away. Whispers fit tell you when the Owambe pot swells, when your seat dey held, or when the next drop is ready.';
    }
    if (status) {
      status.textContent = statusText;
      status.classList.toggle('hidden', !statusText);
    }
    if (live) live.classList.toggle('hidden', !on);
    if (installBtn) installBtn.classList.toggle('hidden', !canInstall || (ios() && !deferredInstall));
    const showWhisperBtn = (ask || (muted && !denied && browserCanPush() && pushEnabled && !iosNeedsIcon()));
    if (whisperBtn) whisperBtn.classList.toggle('hidden', !showWhisperBtn);
    // "Not now" is the decline. It stays only while the ask is still open.
    // Once the phone has allowed whispers, or already refused them, it goes.
    const showLater = !on && perm !== 'granted' && !denied && browserCanPush() && pushEnabled && !muted && (ask || iosNeedsIcon());
    if (later) later.classList.toggle('hidden', !showLater);
    if (close) close.classList.toggle('hidden', showLater);
  }

  async function refresh() {
    const id = clientId();
    if (!id) {
      const btn = $('claimBtn');
      if (btn) btn.disabled = true;
      setLine('This phone is not keeping a shelf yet.');
      return;
    }
    try {
      const res = await fetch('/api/retention?clientId=' + encodeURIComponent(id) + (authToken() ? '&authToken=' + encodeURIComponent(authToken()) : ''));
      const view = await res.json();
      if (!view || !view.ok) return;
      if (view.rewards && window.KPRewards) window.KPRewards.paintShelf(view.rewards);
      pushEnabled = !!(view.push && view.push.enabled);
      publicKey = view.push ? view.push.publicKey : null;
      subscribed = !!(view.push && view.push.subscribed);
      serverMuted = !!(view.push && view.push.muted);
      serverDenied = !!(view.push && view.push.denied);
      renderClaim(view);
      refreshV2();
      if (subscribed && !serverMuted && localMuted()) setLocalMuted(false);
      if (view && view.installed) accountInstalled = true;
      else if (localInstalled() && authToken()) rememberInstalled();
      renderSwitch();
      paintInstallButton();
      refreshed = true;
      adoptDeviceSubscription().then(() => { renderSwitch(); }).catch(() => {});
      if (winPending) maybeAsk('win');
      else if (claimPending) maybeAsk('claim');
    } catch (e) { /* the shelf can wait for the next open */ }
  }

  function deviceSubscription() {
    if (!browserCanPush() || !('serviceWorker' in navigator)) return Promise.resolve(null);
    const ready = navigator.serviceWorker.ready;
    if (!ready || typeof ready.then !== 'function') return Promise.resolve(null);
    return Promise.race([
      ready.then((reg) => (reg && reg.pushManager ? reg.pushManager.getSubscription() : null)).catch(() => null),
      new Promise((resolve) => setTimeout(() => resolve(null), 1500))
    ]);
  }
  async function adoptDeviceSubscription() {
    if (iosNeedsHome()) return;
    const sub = await deviceSubscription();
    if (!sub || !sub.endpoint) return;
    deviceHasSub = true;
    if (localMuted() || serverMuted) return;
    if (subscribed && !serverMuted) return;
    try {
      const out = await post('/api/push/subscribe', { subscription: sub.toJSON() });
      if (out && out.ok) {
        subscribed = true;
        serverMuted = false;
        serverDenied = false;
      }
    } catch (e) { /* the toggle still follows the phone */ }
  }

  function b64urlToBytes(s) {
    const pad = '='.repeat((4 - (s.length % 4)) % 4);
    const b64 = (s + pad).replace(/-/g, '+').replace(/_/g, '/');
    const raw = atob(b64);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }

  async function enableWhispers() {
    if (!pushEnabled || !publicKey) {
      setLine('Whispers are not turned on for this server yet. Your packs still dey your shelf.');
      renderSwitch();
      return false;
    }
    if (notificationPermission() === 'denied') {
      serverDenied = true;
      try { await post('/api/push/denied', {}); } catch (e) { /* local denial still stands */ }
      renderSwitch();
      return false;
    }
    if (ios() && !standalone()) {
      setLine('On iPhone, add Kolopoly to your Home Screen first. Whispers only arrive from that icon.');
      renderSwitch();
      return false;
    }
    if (!browserCanPush()) {
      setLine('This phone cannot take whispers. The shelf still works.');
      renderSwitch();
      return false;
    }
    let perm = notificationPermission();
    if (perm !== 'granted') perm = await Notification.requestPermission();
    try { if (perm === 'granted') window.__kpForcePerm = 'granted'; } catch (e) { /* the browser permission still stands */ }
    if (perm !== 'granted') {
      if (perm === 'denied') {
        serverDenied = true;
        try { await post('/api/push/denied', {}); } catch (e) { /* recorded locally */ }
      }
      renderSwitch();
      return false;
    }
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: b64urlToBytes(publicKey)
      });
    }
    const json = sub.toJSON();
    const out = await post('/api/push/subscribe', { subscription: json });
    if (!out || !out.ok) {
      setLine('The table could not keep this whisper. Try the switch again.');
      renderSwitch();
      return false;
    }
    subscribed = true;
    serverMuted = false;
    serverDenied = false;
    setLocalMuted(false);
    renderSwitch();
    return true;
  }

  async function muteWhispers(on) {
    setLocalMuted(!!on);
    if (clientId()) {
      try {
        const out = await post('/api/push/mute', { muted: !!on });
        if (out && out.ok) serverMuted = !!out.muted;
      } catch (e) { /* the local mute still holds */ }
    }
    renderSwitch();
  }

  function hideSheet() {
    const sheet = $('retentionSheet');
    if (sheet) sheet.classList.add('hidden');
  }
  function maybeAsk(reason) {
    if (asking || snoozed()) return;
    const canInstall = !standalone() && (!!deferredInstall || ios());
    // A phone that already answered, with nothing left to install, stays
    // quiet. The shelf switch is the on, blocked, or muted state.
    if (!canInstall && !canAskWhisper()) return;
    const sheet = $('retentionSheet');
    if (!sheet) return;
    asking = true;
    sheet.dataset.reason = reason || '';
    sheet.classList.remove('hidden');
    paintSheet();
  }

  function nextDropLine() {
    const lagos = Date.now() + 3600000;
    const ms = 86400000 - (lagos % 86400000);
    const mins = Math.max(1, Math.ceil(ms / 60000));
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return (h ? h + 'h ' : '') + m + 'm';
  }
  const HUD_TICK = '<span class="hud-claim-tick" aria-hidden="true">✓</span>';
  let hudClaimTimer = 0;
  function paintHudClaim(view) {
    const b = $('hudClaim');
    if (!b) return;
    const landing = $('view-landing');
    const onLanding = !!(landing && landing.classList.contains('active'));
    if (!onLanding || !clientId()) { b.classList.add('hidden'); return; }
    const can = claimableOf(view);
    b.classList.remove('hidden', 'hud-claim-ready', 'hud-claim-done', 'hud-claim-busy');
    if (hudClaimTimer) { clearInterval(hudClaimTimer); hudClaimTimer = 0; }
    if (can) {
      b.disabled = false;
      b.classList.add('hud-claim-ready');
      b.innerHTML = '<span class="hud-claim-dot" aria-hidden="true"></span><span class="hud-claim-lab">CLAIM</span>';
      b.setAttribute('aria-label', "Claim today's drop");
    } else {
      b.disabled = true;
      b.classList.add('hud-claim-done');
      const left = nextDropLine();
      b.innerHTML = HUD_TICK + '<span class="hud-claim-cd">' + left + '</span>';
      b.setAttribute('aria-label', "Today's drop is claimed. Next drop in " + left);
      hudClaimTimer = setInterval(() => {
        if (claimableOf(lastView || v2view)) { clearInterval(hudClaimTimer); hudClaimTimer = 0; return; }
        const cd = b.querySelector('.hud-claim-cd');
        const line = nextDropLine();
        if (cd) cd.textContent = line;
        b.setAttribute('aria-label', "Today's drop is claimed. Next drop in " + line);
      }, 30000);
    }
  }
  async function onClaim() {
    const btn = $('claimBtn');
    const hud = $('hudClaim');
    const stripClaim = $('koloPotClaim');
    if (!clientId()) return;
    if (btn) btn.disabled = true;
    if (hud) {
      hud.disabled = true;
      hud.classList.add('hud-claim-busy');
      hud.classList.remove('hud-claim-ready');
    }
    if (stripClaim) stripClaim.disabled = true;
    try {
      const out = await post('/api/retention/claim', { v: 2 });
      if (!out || !out.ok) {
        if (btn) btn.disabled = false;
        if (hud) { hud.disabled = false; hud.classList.remove('hud-claim-busy'); }
        if (stripClaim) stripClaim.disabled = false;
        setLine('The market did not answer. Try the claim again.');
        return;
      }
      if (out.v === 2) v2view = out;
      if (out.rewards && window.KPRewards) window.KPRewards.paintShelf(out.rewards);
      renderClaim(out);
      if (out.granted) animateKoloDrop();
      const landed = $('marketLanded');
      if (landed) {
        landed.textContent = out.granted ? (out.line || 'Big Daddy dropped your pack.') : '';
      }
      if (out.granted && window.KPBigDaddy) window.KPBigDaddy.show('drop');
      if (window.KPrefreshHudWallet) window.KPrefreshHudWallet();
      if (out.first) {
        claimPending = true;
        if (refreshed) maybeAsk('claim');
      }
    } catch (e) {
      if (btn) btn.disabled = false;
      if (hud) { hud.disabled = false; hud.classList.remove('hud-claim-busy'); }
      if (stripClaim) stripClaim.disabled = false;
      setLine('The market did not answer. Try the claim again.');
    }
  }

  function placeMarket() {
    const market = $('marketCard');
    const welcome = $('welcomeCard');
    const join = $('joinCard');
    if (!market || !welcome || !join) return;
    // Landing order: the shelf card sits directly under whichever home
    // card is showing (the welcome card for a remembered player, the
    // join card otherwise), above the token rail.
    const home = !welcome.classList.contains('hidden') ? welcome : join;
    const rail = $('dailyRail');
    if (home.parentNode) {
      if (rail) home.parentNode.insertBefore(rail, home.nextSibling);
      home.parentNode.insertBefore(market, rail ? rail.nextSibling : home.nextSibling);
    }
    paintStrip();
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstall = e;
    sawInstallPrompt = true;
    androidAssumed = false;
    paintInstallButton();
  });
  window.addEventListener('appinstalled', () => {
    deferredInstall = null;
    rememberInstalled();
  });

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  const claimBtn = $('claimBtn');
  if (claimBtn) claimBtn.addEventListener('click', onClaim);
  const hudClaim = $('hudClaim');
  if (hudClaim) hudClaim.addEventListener('click', onClaim);
  const shelfBtn = $('shelfBtn');
  if (shelfBtn) shelfBtn.addEventListener('click', () => {
    const card = $('marketCard');
    setShelfOpen(!(card && card.classList.contains('market-open')));
  });
  const shelfClose = $('shelfClose');
  if (shelfClose) shelfClose.addEventListener('click', () => setShelfOpen(false));
  const shelfStrip = $('shelfStrip');
  if (shelfStrip) shelfStrip.addEventListener('click', (ev) => {
    const claim = ev.target && ev.target.closest ? ev.target.closest('#koloPotClaim, .kolo-pot-claim') : null;
    if (claim) {
      ev.preventDefault();
      ev.stopPropagation();
      onClaim();
      return;
    }
    setShelfOpen(true);
  });
  const box = $('optWhisper');
  if (box) box.addEventListener('change', () => {
    if (syncing) return;
    if (iosNeedsHome()) {
      box.checked = false;
      showInstallSheet('alerts');
      return;
    }
    if (box.checked) enableWhispers().then((ok) => { if (!ok) renderSwitch(); });
    else { deviceHasSub = false; muteWhispers(true); }
  });
  function dismissSheet() {
    try { localStorage.setItem('kolopolyRetentionLater', String(Date.now() + SNOOZE_MS)); } catch (e) { /* still close */ }
    hideSheet();
  }
  const later = $('retentionLater');
  if (later) later.addEventListener('click', dismissSheet);
  const closeBtn = $('retentionClose');
  if (closeBtn) closeBtn.addEventListener('click', dismissSheet);
  const offBtn = $('retentionOff');
  if (offBtn) offBtn.addEventListener('click', () => { muteWhispers(true); });
  const installBtn = $('retentionInstall');
  if (installBtn) installBtn.addEventListener('click', async () => {
    if (deferredInstall) {
      deferredInstall.prompt();
      try { await deferredInstall.userChoice; } catch (e) { /* the sheet can stay */ }
      deferredInstall = null;
      installBtn.classList.add('hidden');
      return;
    }
    const iosLine = $('retentionIos');
    if (iosLine) iosLine.textContent = 'On iPhone, tap Share, then Add to Home Screen. Whispers only arrive from that icon.';
  });
  const whisperBtn = $('retentionWhisper');
  if (whisperBtn) whisperBtn.addEventListener('click', () => { enableWhispers(); });

  placeMarket();
  refresh();

  // -------------------------------------------------------------------
  // Inflation record (cosmetic only, docs/INFLATION-7.md section 5).
  // A finished Inflation game leaves a small local record: games, wins,
  // best phase reached, best final net worth, clean wins, a rematch
  // chain, and the milestone badges earned. No cash, no goods, nothing
  // promised as money. The app only calls this for a seated player
  // whose game reached the end without them resigning, so quitting
  // early and farming Hustle earn nothing here.
  // -------------------------------------------------------------------
  const INF_RECORD_KEY = 'kolopolyInfRecord';
  const INF_CHAIN_MS = 10 * 60 * 1000;
  const INF_BADGES = [
    ['first', 'First Reckoning'],
    ['heat', 'Heat Survivor'],
    ['crisis', 'Crisis Survivor'],
    ['final', 'Final Reckoning'],
    ['landlord', 'Landlord of the Reckoning'],
    ['clean', 'Clean Hands'],
    ['iron', 'Iron Tenant']
  ];
  function infDefault() {
    return { games: 0, wins: 0, cleanWins: 0, bestPhase: 0, bestNetWorth: 0, chain: 0, lastEndAt: 0, lastGameKey: '', badges: [], iron: false };
  }
  function infLoad() {
    try {
      const raw = JSON.parse(localStorage.getItem(INF_RECORD_KEY) || 'null');
      if (!raw || typeof raw !== 'object') return infDefault();
      return Object.assign(infDefault(), raw);
    } catch (e) { return infDefault(); }
  }
  function infSave(p) {
    try { localStorage.setItem(INF_RECORD_KEY, JSON.stringify(p)); } catch (e) { /* storage can be closed */ }
  }
  function infBadgeEarned(p, id) {
    switch (id) {
      case 'first': return p.games >= 1;
      case 'heat': return p.bestPhase >= 3;
      case 'crisis': return p.bestPhase >= 5;
      case 'final': return p.bestPhase >= 7;
      case 'landlord': return p.wins >= 1;
      case 'clean': return p.cleanWins >= 1;
      case 'iron': return !!p.iron;
      default: return false;
    }
  }
  function infBadgeLabels(p, onlyIds) {
    return INF_BADGES.filter(([id]) => (!onlyIds || onlyIds.includes(id)) && (onlyIds ? true : p.badges.includes(id))).map(([, label]) => label);
  }
  // summary: { gameKey, phaseReached, won, netWorth, lifelineUsed,
  // hustledTimes, topHalf }. Returns the standing profile plus the
  // badges this game newly earned, or null for a bad summary.
  function recordInflationGame(summary) {
    if (!summary || !summary.gameKey) return null;
    const p = infLoad();
    if (p.lastGameKey === summary.gameKey) {
      // The same finished game seen again (a refresh on the end
      // screen): report the standing record, count nothing twice.
      return { profile: p, newBadges: [], badges: infBadgeLabels(p) };
    }
    const before = INF_BADGES.filter(([id]) => infBadgeEarned(p, id)).map(([id]) => id);
    p.games += 1;
    if (summary.won) {
      p.wins += 1;
      if (!summary.lifelineUsed) p.cleanWins += 1;
    }
    if (summary.phaseReached > p.bestPhase) p.bestPhase = summary.phaseReached;
    if (summary.netWorth > p.bestNetWorth) p.bestNetWorth = summary.netWorth;
    if (summary.topHalf && (summary.hustledTimes || 0) >= 1) p.iron = true;
    const nowMs = Date.now();
    // A rematch chain is games finished back to back at one sitting:
    // the next finish lands within 20 minutes of the last one.
    p.chain = (p.lastEndAt && nowMs - p.lastEndAt <= INF_CHAIN_MS) ? (p.chain || 1) + 1 : 1;
    p.lastEndAt = nowMs;
    p.lastGameKey = summary.gameKey;
    const earned = INF_BADGES.filter(([id]) => infBadgeEarned(p, id)).map(([id]) => id);
    p.badges = earned;
    infSave(p);
    return {
      profile: p,
      newBadges: infBadgeLabels(p, earned.filter((id) => !before.includes(id))),
      badges: infBadgeLabels(p, earned)
    };
  }

  const INSTALL_SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;
  const INSTALLED_KEY = 'kp_installed';
  let accountInstalled = false;
  let sawInstallPrompt = false;
  let androidAssumed = false;
  function installSnoozed() {
    try { return Number(localStorage.getItem('kolopolyInstallLater') || 0) > Date.now(); } catch (e) { return false; }
  }
  function snoozeInstall() {
    try { localStorage.setItem('kolopolyInstallLater', String(Date.now() + INSTALL_SNOOZE_MS)); } catch (e) { /* still close */ }
  }
  function localInstalled() {
    try { return localStorage.getItem(INSTALLED_KEY) === '1'; } catch (e) { return false; }
  }
  function deviceKind() {
    const ua = navigator.userAgent || '';
    if (/iPad/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return 'ipad';
    if (/iPhone|iPod/.test(ua)) return 'iphone';
    if (/Android/i.test(ua)) return 'android';
    return 'other';
  }
  function installCta() {
    const k = deviceKind();
    if (k === 'iphone') return 'Install on your iPhone';
    if (k === 'ipad') return 'Install on your iPad';
    if (k === 'android') return 'Install on your Android';
    return 'Install Kolopoly';
  }
  function installGuideTitle() {
    const k = deviceKind();
    if (k === 'ipad') return 'Install Kolopoly on your iPad';
    return 'Install Kolopoly on your iPhone';
  }
  function knownInstalled() {
    return standalone() || localInstalled() || accountInstalled || (deviceKind() === 'android' && androidAssumed);
  }
  function installMode() {
    // A phone that already runs, or has run, the installed app stays on
    // the normal page. iOS cannot open that Home Screen app from a Safari
    // tab, so there is no "open in the app" note.
    if (standalone()) return 'hidden';
    if (localInstalled() || accountInstalled) return 'hidden';
    if (deviceKind() === 'android' && androidAssumed) return 'hidden';
    return 'prompt';
  }
  function rememberInstalled() {
    try { localStorage.setItem(INSTALLED_KEY, '1'); } catch (e) { /* storage can be closed */ }
    accountInstalled = true;
    const sheet = $('installSheet');
    if (sheet) sheet.classList.add('hidden');
    paintInstallButton();
    const t = authToken();
    if (!t) return;
    fetch('/api/account/installed', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t },
      body: JSON.stringify(identityBody())
    }).catch(() => {});
  }
  function shareIcon() {
    return '<svg class="ig-share" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 3.2l4.2 4.2-1.4 1.4L13 6.9V15h-2V6.9L9.2 8.8 7.8 7.4 12 3.2zM5 13h2v6h10v-6h2v8H5v-8z"/></svg>';
  }
  function ensureInstallSheet() {
    let sheet = $('installSheet');
    if (sheet) return sheet;
    sheet = document.createElement('div');
    sheet.id = 'installSheet';
    sheet.className = 'install-sheet hidden';
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-labelledby', 'installTitle');
    document.body.appendChild(sheet);
    return sheet;
  }
  function showIosGuide() {
    if (standalone() || installMode() !== 'prompt') return;
    // The game-feel sheet is the front door when it is available; the
    // plain guide below stays as the fallback.
    if (window.KPInstall && typeof window.KPInstall.openSheet === 'function' && window.KPInstall.openSheet('guide')) return;
    const sheet = ensureInstallSheet();
    sheet.innerHTML = '<h2 class="title" id="installTitle">' + installGuideTitle() + '</h2>' +
      '<div class="install-guide">' +
        '<div class="ig-step ig-1"><div class="ig-bar"><span class="ig-arrow" aria-hidden="true"></span>' + shareIcon() + '</div><p>Tap Safari\'s share icon</p></div>' +
        '<div class="ig-step ig-2"><div class="ig-row"><span class="ig-plus" aria-hidden="true">+</span><span>Add to Home Screen</span></div></div>' +
      '</div>' +
      '<button class="btn ghost block mt8" type="button" id="installLater">Not now</button>';
    const later = $('installLater');
    if (later) later.addEventListener('click', () => { snoozeInstall(); sheet.classList.add('hidden'); });
    sheet.classList.remove('hidden');
  }
  async function fireAndroidInstall() {
    if (!deferredInstall) return false;
    const ev = deferredInstall;
    deferredInstall = null;
    try { ev.prompt(); await ev.userChoice; } catch (e) { /* the browser sheet can close itself */ }
    paintInstallButton();
    return true;
  }
  function showInstallSheet() {
    if (installMode() !== 'prompt') return;
    if (ios()) { showIosGuide(); return; }
    fireAndroidInstall();
  }
  function paintInstallButton() {
    const b = $('lobbyInstallBtn');
    const mode = installMode();
    if (b) {
      b.textContent = installCta();
      b.classList.toggle('hidden', mode !== 'prompt');
      if (!b.dataset.wired) {
        b.dataset.wired = '1';
        b.addEventListener('click', () => showInstallSheet());
      }
    }
    const note = $('lobbyInstallNote');
    if (note) note.remove();
    const card = $('endInstall');
    if (card && mode !== 'prompt') card.remove();
  }
  function maybeInstall(reason) {
    paintInstallButton();
    if (installMode() !== 'prompt' || installShown || installSnoozed()) return;
    if (reason !== 'end' && reason !== 'lobby') return;
    installShown = true;
    if (ios()) showIosGuide();
  }
  async function detectAndroidInstall() {
    if (deviceKind() !== 'android' || standalone()) return;
    try {
      if (typeof navigator.getInstalledRelatedApps === 'function') {
        const apps = await navigator.getInstalledRelatedApps();
        if (Array.isArray(apps) && apps.some((a) => a && (a.platform === 'webapp' || a.url))) {
          rememberInstalled();
          return;
        }
      }
    } catch (e) { /* the prompt event is the other witness */ }
    setTimeout(() => {
      if (!sawInstallPrompt && !deferredInstall && !localInstalled()) {
        androidAssumed = true;
        paintInstallButton();
      }
    }, 3000);
  }
  if (standalone()) rememberInstalled();
  else detectAndroidInstall();
  paintInstallButton();

  function setDailyTitle(btn, text) {
    if (!btn) return;
    const title = btn.querySelector('.daily-title');
    if (title) title.textContent = text;
    else btn.textContent = text;
  }
  function esc(t) {
    return String(t == null ? '' : t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function daysLeft(ends) {
    const end = Date.parse(String(ends || '') + 'T23:59:59Z');
    if (!end) return '';
    const days = Math.max(0, Math.ceil((end - Date.now()) / 86400000));
    if (days <= 1) return '1 day left';
    return days + ' days left';
  }
  function daysUntil(starts) {
    const at = Date.parse(String(starts || '') + 'T00:00:00+01:00');
    if (!at) return '';
    const days = Math.max(1, Math.ceil((at - Date.now()) / 86400000));
    return days === 1 ? 'Starts tomorrow' : 'Starts in ' + days + ' days';
  }
  // Daily board: every tile is a sticker with one art, one title, one
  // status line and one action. State lives in a class: db-ready (glow,
  // pulse, badge), db-done (dimmed, tick), db-locked (greyed, countdown).
  function tileState(el, state) {
    if (!el) return;
    el.classList.remove('db-ready', 'db-done', 'db-locked', 'db-live');
    if (state) state.split(' ').forEach((c) => el.classList.add('db-' + c));
  }
  const TICK_SVG = '<svg class="db-ico" viewBox="0 0 20 20" aria-hidden="true"><path d="M4 10.5 L8.2 14.5 L16 5.5" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const LOCK_SVG = '<svg class="db-ico" viewBox="0 0 20 20" aria-hidden="true"><rect x="4" y="9" width="12" height="9" rx="2" fill="currentColor"/><path d="M6.5 9 V6.5 a3.5 3.5 0 0 1 7 0 V9" fill="none" stroke="currentColor" stroke-width="2.4"/></svg>';
  // A toll gate whose boom lifts while the holiday is live.
  const GATE_SVG = '<svg class="db-gate" viewBox="0 0 64 56" aria-hidden="true">' +
    '<rect x="4" y="50" width="56" height="5" rx="2" fill="#101010"/>' +
    '<rect x="6" y="16" width="14" height="35" rx="3" fill="#fff" stroke="#101010" stroke-width="3"/>' +
    '<rect x="9" y="21" width="8" height="7" rx="1.5" fill="#3FA7FF" stroke="#101010" stroke-width="2"/>' +
    '<circle cx="13" cy="11" r="5" fill="#FFB800" stroke="#101010" stroke-width="3"/>' +
    '<g class="db-boom"><rect x="13" y="33" width="47" height="7" rx="3.5" fill="#fff" stroke="#101010" stroke-width="3"/>' +
    '<path d="M24 34 V39 M36 34 V39 M48 34 V39" stroke="#FF5C8A" stroke-width="5"/>' +
    '<rect x="13" y="33" width="47" height="7" rx="3.5" fill="none" stroke="#101010" stroke-width="3"/></g>' +
    '<circle cx="13" cy="36.5" r="3.2" fill="#101010"/>' +
    '</svg>';
  const EVENT_LINE = {
    'toll-free': 'Free tolls all week',
    'pot-double': 'Kolo pot pays double',
    'lights-out': 'One street goes dark',
    banner: 'Marina lights up'
  };
  function eventArt(ev) {
    if (ev.effect === 'toll-free' || ev.id === 'toll-holiday') return GATE_SVG;
    return '<img class="db-event-img" alt="" width="960" height="540" decoding="async" src="/events/' + encodeURIComponent(ev.id) + '.webp?v=__KOLOPOLY_BUILD__">';
  }
  function playTap() {
    try { if (typeof window.__kpUiTap === 'function') window.__kpUiTap('big'); } catch (e) { /* quiet */ }
  }
  function flyToShelf(img) {
    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const target = $('shelfStrip') && !$('shelfStrip').classList.contains('hidden') ? $('shelfStrip') : $('shelfBtn');
    if (reduce || !img || !target || !img.getBoundingClientRect) return;
    const from = img.getBoundingClientRect();
    const to = target.getBoundingClientRect();
    if (!from.width || !to.width) return;
    const ghost = img.cloneNode(true);
    ghost.className = 'db-fly';
    ghost.style.left = from.left + 'px';
    ghost.style.top = from.top + 'px';
    ghost.style.width = from.width + 'px';
    ghost.style.height = from.height + 'px';
    document.body.appendChild(ghost);
    const dx = (to.left + to.width / 2) - (from.left + from.width / 2);
    const dy = (to.top + to.height / 2) - (from.top + from.height / 2);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      ghost.style.transform = 'translate(' + dx + 'px,' + dy + 'px) scale(0.3) rotate(-20deg)';
      ghost.style.opacity = '0.2';
    }));
    setTimeout(() => {
      ghost.remove();
      target.classList.add('db-catch');
      setTimeout(() => target.classList.remove('db-catch'), 500);
    }, 720);
  }
  function paintEvent(view) {
    const el = $('eventBanner');
    const st = $('stickerTile');
    if (!el) return;
    const ev = view && view.event;
    if (!ev) {
      el.innerHTML = '';
      if (st) { st.classList.add('hidden'); st.innerHTML = ''; }
      const next = view && view.nextEvent;
      if (!next) { el.classList.add('hidden'); return; }
      // Locked: this week has no event here; show the next one.
      el.classList.remove('hidden');
      tileState(el, 'locked');
      el.innerHTML =
        '<span class="db-art" aria-hidden="true">' + eventArt(next) + '</span>' +
        '<span class="daily-copy"><span class="daily-title">' + esc(next.name) + '</span>' +
        '<span class="db-status">Next week\'s event</span></span>' +
        '<span class="db-act db-tag">' + LOCK_SVG + '<span>' + daysUntil(next.starts) + '</span></span>';
      return;
    }
    el.classList.remove('hidden');
    tileState(el, 'live');
    const left = daysLeft(ev.ends);
    el.innerHTML =
      '<span class="db-badge db-live-badge">LIVE</span>' +
      '<span class="db-art" aria-hidden="true">' + eventArt(ev) + '</span>' +
      '<span class="daily-copy"><span class="daily-title">' + esc(ev.name) + '</span>' +
      '<span class="db-status">' + esc(EVENT_LINE[ev.effect] || ev.blurb || 'This week only') + '</span></span>' +
      '<span class="db-act db-tag count-chip">' + esc(left) + '</span>';
    if (!st) return;
    st.classList.remove('hidden');
    const sticker = '/stickers/' + encodeURIComponent(ev.sticker.id) + '.webp?v=__KOLOPOLY_BUILD__';
    const paintSticker = (done) => {
      tileState(st, done ? 'done' : 'ready');
      st.innerHTML =
        (done ? '' : '<span class="db-badge db-dot" aria-hidden="true"></span>') +
        '<span class="db-art db-sticker-art" aria-hidden="true"><img alt="" width="512" height="512" decoding="async" src="' + sticker + '"><i class="db-shine"></i></span>' +
        '<span class="daily-copy"><span class="daily-title">Week sticker</span>' +
        '<span class="db-status">' + esc(ev.sticker.name) + '</span></span>' +
        (done
          ? '<span class="db-act db-tag db-done-tag">' + TICK_SVG + '<span>Collected</span></span>'
          : '<button type="button" class="btn gold db-act db-act-btn" id="eventClaim">COLLECT</button>');
      const b = $('eventClaim');
      if (b) b.addEventListener('click', async (evClick) => {
        evClick.stopPropagation();
        b.disabled = true;
        let out = null;
        try { out = await post('/api/events/claim', {}); } catch (e) { out = null; }
        if (out && out.ok) {
          setLine(ev.sticker.name + ' is in your album.');
          if (out.rewards && window.KPRewards) window.KPRewards.paintShelf(out.rewards);
          flyToShelf(st.querySelector('.db-sticker-art img'));
          if (window.KPPreviewSfx) window.KPPreviewSfx('buy');
          ev.claimed = true;
          setTimeout(() => paintSticker(true), 380);
          return;
        }
        if (out && out.error === 'spent') { ev.claimed = true; paintSticker(true); return; }
        setLine((out && out.message) || 'That sticker did not land. Try again.');
        b.disabled = false;
      });
    };
    paintSticker(!!ev.claimed);
  }
  function liveScore(view, row) {
    const live = (view && view.rivalries || []).find((r) => r && row && r.id && r.id === row.to);
    return {
      wins: live ? (live.wins || 0) : ((row && row.wins) || 0),
      losses: live ? (live.losses || 0) : ((row && row.losses) || 0)
    };
  }
  function paintRematch(view) {
    const el = $('rematchBanner');
    if (!el) return;
    const row = view && view.rematch;
    if (!row) { el.classList.add('hidden'); el.innerHTML = ''; return; }
    el.classList.remove('hidden');
    tileState(el, 'ready');
    const rawName = row.name || 'Your person';
    const name = esc(rawName);
    const letter = rawName.trim().charAt(0).toUpperCase() || '?';
    const token = (row.token && window.tokenArt) ? window.tokenArt(row.token, 48) : ('<span class="payback-letter">' + esc(letter) + '</span>');
    const score = liveScore(view, row);
    el.innerHTML =
      '<span class="db-art db-payback-art" aria-hidden="true"><img class="payback-daddy" alt="" width="256" height="320" decoding="async" src="/mascot/daddy-money.webp?v=__KOLOPOLY_BUILD__"><span class="payback-token">' + token + '</span></span>' +
      '<span class="daily-copy"><span class="daily-title">Pay them back</span>' +
      '<span class="db-status payback-score"><b>' + score.wins + '–' + score.losses + '</b> vs <strong>' + name + '</strong></span></span>' +
      '<button type="button" class="btn gold db-act db-act-btn" id="rematchGo">REMATCH</button>';
    const go = $('rematchGo');
    if (go) go.addEventListener('click', () => {
      const welcome = $('welcomeCard');
      const quick = welcome && !welcome.classList.contains('hidden') ? $('welcomeQuick') : $('quickBtn');
      if (quick) quick.click();
    });
  }
  // The spin resets at Lagos midnight (UTC+1, no daylight saving).
  function nextSpinLine() {
    const lagos = Date.now() + 3600000;
    const ms = 86400000 - (lagos % 86400000);
    const mins = Math.max(1, Math.ceil(ms / 60000));
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return 'Next spin in ' + (h ? h + 'h ' : '') + m + 'm';
  }
  let spinReady = null;
  let spinTimer = 0;
  function paintSpin(view) {
    const b = $('spinBtn');
    if (!b) return;
    const ready = !!(view && view.spin && view.spin.canSpin);
    spinReady = ready;
    b.disabled = !ready;
    setDailyTitle(b, 'Big Daddy spin');
    tileState(b, ready ? 'ready' : 'locked');
    const status = $('spinStatus');
    const act = $('spinAct');
    if (status) status.textContent = ready ? '1 free spin' : nextSpinLine();
    if (act) act.innerHTML = ready ? 'SPIN' : LOCK_SVG + '<span>LOCKED</span>';
    b.setAttribute('aria-label', ready ? 'Big Daddy spin, 1 free spin' : 'Big Daddy spin. ' + nextSpinLine());
    if (!ready && !spinTimer) {
      spinTimer = setInterval(() => {
        if (spinReady) { clearInterval(spinTimer); spinTimer = 0; return; }
        const s2 = $('spinStatus');
        if (s2) s2.textContent = nextSpinLine();
      }, 30000);
    }
  }
  // Two columns; an odd tile out takes the full row so the board never
  // shows a hole. No :has() so iOS 16 Safari lays it out the same.
  function layoutBoard() {
    const rail = $('dailyRail');
    if (!rail) return;
    const tiles = Array.prototype.filter.call(rail.children, (el) => el.classList.contains('db-tile') && !el.classList.contains('hidden'));
    Array.prototype.forEach.call(rail.children, (el) => el.classList.remove('db-wide'));
    if (tiles.length % 2 === 1) tiles[tiles.length - 1].classList.add('db-wide');
    rail.classList.toggle('hidden', tiles.length === 0);
  }
  const SPIN_ART = {
    pack: '/mascot/daddy-clap.webp?v=__KOLOPOLY_BUILD__',
    card: '/cards/double.webp?v=__KOLOPOLY_BUILD__',
    sticker: '/stickers/eko-atlantic.webp?v=__KOLOPOLY_BUILD__',
    look: '/mascot/daddy-deed.webp?v=__KOLOPOLY_BUILD__',
    wink: '/mascot/daddy-stand.webp?v=__KOLOPOLY_BUILD__'
  };
  function wheelFace(segs) {
    const colors = ['#9c2b3a', '#1f7a45', '#e8a317', '#2f6f8f', '#c4552a'];
    const slice = 360 / Math.max(1, segs.length);
    const stops = segs.map((s, i) => colors[i % colors.length] + ' ' + (i * slice) + 'deg ' + ((i + 1) * slice) + 'deg').join(', ');
    const icons = segs.map((s, i) => {
      const ang = ((i + 0.5) * slice - 90) * Math.PI / 180;
      const x = 50 + Math.cos(ang) * 33;
      const y = 50 + Math.sin(ang) * 33;
      const src = SPIN_ART[s.id] || SPIN_ART.pack;
      return '<img class="wheel-prize" alt="" style="left:' + x.toFixed(1) + '%;top:' + y.toFixed(1) + '%" src="' + src + '">';
    }).join('');
    return '<div class="spin-wheel" id="spinWheel" style="background:conic-gradient(' + stops + ')">' + icons + '</div>';
  }
  function spinMarkup(segs) {
    const face = wheelFace(segs);
    let bulbs = '';
    for (let i = 0; i < 12; i++) bulbs += '<i style="transform:rotate(' + (i * 30) + 'deg) translateY(-104px)"></i>';
    return '<div class="spin-card"><p class="pack-kicker">BIG DADDY</p><h2>Spin the wheel</h2>' +
      '<div class="wheel-row">' +
        '<img class="wheel-daddy" alt="" width="256" height="320" decoding="async" src="/mascot/daddy-stand.webp?v=__KOLOPOLY_BUILD__">' +
        '<div class="rim">' +
          '<div class="bulbs" aria-hidden="true">' + bulbs + '</div>' +
          '<div class="spin-pointer" aria-hidden="true"></div>' +
          face +
          '<button type="button" class="spin-hub" id="spinGo">SPIN</button>' +
        '</div>' +
      '</div>' +
      '<div class="spin-result" id="spinResult"><p>One free spin a day.</p></div>' +
      '<button type="button" class="btn ghost block" id="spinClose">Close</button></div>';
  }
  function burstConfetti(stage) {
    const box = document.createElement('div');
    box.className = 'confetti';
    const colors = ['#ffc857', '#f4ecdc', '#e23d3d', '#3ecf8e', '#7eb6ff'];
    for (let i = 0; i < 18; i++) {
      const bit = document.createElement('i');
      bit.style.left = (8 + Math.random() * 84) + '%';
      bit.style.background = colors[i % colors.length];
      bit.style.animationDelay = (Math.random() * 0.25) + 's';
      box.appendChild(bit);
    }
    // A burst of kolo coins out of the hub when the wheel lands.
    const rim = stage.querySelector('.rim');
    const rr = rim ? rim.getBoundingClientRect() : null;
    for (let i = 0; i < 12; i++) {
      const coin = document.createElement('b');
      coin.className = 'db-coin';
      const ang = (i / 12) * Math.PI * 2;
      coin.style.setProperty('--dx', Math.round(Math.cos(ang) * (90 + Math.random() * 60)) + 'px');
      coin.style.setProperty('--dy', Math.round(Math.sin(ang) * (90 + Math.random() * 60) - 40) + 'px');
      coin.style.animationDelay = (Math.random() * 0.12) + 's';
      if (rr && rr.width) { coin.style.left = (rr.left + rr.width / 2) + 'px'; coin.style.top = (rr.top + rr.height / 2) + 'px'; }
      box.appendChild(coin);
    }
    stage.appendChild(box);
    setTimeout(() => { if (box.parentNode) box.remove(); }, 1600);
  }
  function tickWheel() {
    const gaps = [70, 85, 100, 120, 150, 190, 240, 310, 400, 520, 680];
    let at = 80;
    gaps.forEach((gap) => {
      at += gap;
      setTimeout(() => { if (window.KPPreviewSfx) window.KPPreviewSfx('auctionTick'); }, at);
    });
  }
  function openSpin() {
    let stage = $('spinStage');
    if (stage) stage.remove();
    stage = document.createElement('div');
    stage.id = 'spinStage';
    stage.className = 'spin-scrim';
    const preview = [
      { id: 'pack', label: 'A fresh pack' },
      { id: 'card', label: 'A power card' },
      { id: 'sticker', label: 'A rare sticker' },
      { id: 'look', label: 'A new look' },
      { id: 'wink', label: 'Big Daddy wink' }
    ];
    stage.innerHTML = spinMarkup(preview);
    document.body.appendChild(stage);
    stage.querySelector('#spinClose').addEventListener('click', () => stage.remove());
    const go = stage.querySelector('#spinGo');
    go.addEventListener('click', async () => {
      go.disabled = true;
      let out = null;
      try { out = await post('/api/rewards/spin', {}); } catch (e) { out = null; }
      if (!out || !out.segments) {
        go.disabled = false;
        const result = stage.querySelector('#spinResult');
        if (result) result.innerHTML = '<p>The wheel did not answer. Try again.</p>';
        return;
      }
      if (!out.ok) {
        paintSpin({ spin: out.spin });
        const result = stage.querySelector('#spinResult');
        if (result) result.innerHTML = '<p>You already spun today. Next spin at midnight.</p>';
        return;
      }
      const segs = out.segments;
      const slice = 360 / segs.length;
      const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const turns = reduce ? 0 : 5;
      const landing = turns * 360 + (360 - (out.index * slice) - slice / 2);
      const wheel = stage.querySelector('#spinWheel');
      wheel.outerHTML = wheelFace(segs);
      const live = stage.querySelector('#spinWheel');
      const finish = () => {
        const prize = out.prize || {};
        const src = SPIN_ART[prize.id] || SPIN_ART.pack;
        const result = stage.querySelector('#spinResult');
        if (result) {
          result.innerHTML = '<article class="prize-card"><img alt="" src="' + src + '"><h3>' +
            (prize.label || 'Something landed') + '</h3><p>' + (prize.line || '') + '</p></article>';
        }
        go.textContent = 'Nice';
        burstConfetti(stage);
        if (out.rewards && window.KPRewards) window.KPRewards.paintShelf(out.rewards);
        paintSpin({ spin: out.spin });
        if (window.KPrefreshHudWallet) window.KPrefreshHudWallet();
        if (window.KPBigDaddy) window.KPBigDaddy.show('drop', { force: true, line: prize.line || 'The spin landed!' });
        if (window.KPPreviewSfx) window.KPPreviewSfx('cheer');
      };
      if (reduce) { finish(); return; }
      tickWheel();
      requestAnimationFrame(() => { live.style.transform = 'rotate(' + landing + 'deg)'; });
      setTimeout(finish, 3400);
    });
  }
  const spinBtn = $('spinBtn');
  if (spinBtn) spinBtn.addEventListener('click', () => openSpin());
  window.KPRetention = {
    recordInflationGame,
    infProfile() { return infLoad(); },
    onWin(won) {
      if (!won) return;
      winPending = true;
      if (refreshed) maybeAsk('win');
    },
    placeMarket,
    muteFromSound() { /* sound and whispers are separate switches */ },
    maybeInstall,
    showInstall: showInstallSheet,
    endInstallHtml() {
      // The install offer lives on the landing chip, not on the final table.
      return '';
    },
    bindEndInstall() {
      const later = $('endInstallLater');
      if (later) later.addEventListener('click', () => {
        snoozeInstall();
        const card = $('endInstall');
        if (card) card.remove();
      });
      const go = $('endInstallGo');
      if (go) go.addEventListener('click', () => showInstallSheet('end'));
    },
    refresh,
    paintRematch,
    claim: onClaim,
    paintHudClaim
  };
})();
