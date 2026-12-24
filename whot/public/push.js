/* Whot by Kolopoly: Web Push opt-in and phone alert settings. */
(function () {
  'use strict';
  var DISMISS_KEY = 'whot_push_card_dismissed';
  function supported() {
    return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  }
  function isIOS() {
    var ua = navigator.userAgent || '';
    return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }
  function standalone() {
    try {
      if (navigator.standalone === true) return true;
      return !!(window.matchMedia && (window.matchMedia('(display-mode: standalone)').matches || window.matchMedia('(display-mode: fullscreen)').matches));
    } catch (e) { return false; }
  }
  var OFF_KEY = 'whot_push_off';
  var subState = null; // true/false once checked, null before
  function dismissed() { try { return localStorage.getItem(DISMISS_KEY) === '1'; } catch (e) { return false; } }
  function turnedOff() { try { return localStorage.getItem(OFF_KEY) === '1'; } catch (e) { return false; } }
  function checkSub() {
    if (!supported() || Notification.permission !== 'granted') { subState = false; return Promise.resolve(false); }
    return navigator.serviceWorker.ready.then(function (reg) { return reg.pushManager.getSubscription(); })
      .then(function (s) { subState = !!s && !turnedOff(); return subState; }).catch(function () { return false; });
  }
  function rerenderWallet() {
    try { if (!state.room && state.homeTab === 'wallet' && typeof renderHome === 'function') renderHome(); } catch (e) {}
  }
  function onHome() {
    try {
      if (state.room || state.demo) return false;
      if (location.pathname !== '/' ) return false;
      return !state.homeTab || state.homeTab === 'play';
    } catch (e) { return false; }
  }
  function b64ToBytes(b64) {
    var pad = '='.repeat((4 - (b64.length % 4)) % 4);
    var raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
    var out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }
  function headers() {
    var h = { 'Content-Type': 'application/json' };
    try { var t = state.token || localStorage.getItem('whot_token'); if (t && state.player) h.Authorization = 'Bearer ' + t; } catch (e) {}
    return h;
  }
  function save(sub) {
    return fetch('/api/push/subscribe', { method: 'POST', headers: headers(), credentials: 'same-origin',
      body: JSON.stringify({ subscription: sub.toJSON() }) }).then(function (r) { return r.ok; }).catch(function () { return false; });
  }
  // silent: only re-save an existing subscription / subscribe when already granted.
  async function subscribe(silent) {
    if (!supported() || !state.player) return false;
    // Ask first, inside the tap, so iOS keeps the user gesture.
    var ask = null;
    try { if (!silent && Notification.permission === 'default') ask = Notification.requestPermission(); } catch (e) { ask = null; }
    try {
      if (ask) { var got = await ask; if (got !== 'granted') { refresh(); return false; } }
      var reg = await navigator.serviceWorker.ready;
      var existing = await reg.pushManager.getSubscription();
      if (existing && (silent ? !turnedOff() : true)) { try { if (!silent) localStorage.removeItem(OFF_KEY); } catch (e) {} subState = !turnedOff(); var saved = subState ? await save(existing) : false; refresh(); rerenderWallet(); return saved; }
      if (existing && silent && turnedOff()) return false;
      if (existing) { try { await existing.unsubscribe(); } catch (e) {} }
      if (silent && Notification.permission !== 'granted') return false;
      var perm = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
      if (perm !== 'granted') { refresh(); return false; }
      var v = await fetch('/api/push/vapid', { credentials: 'same-origin' }).then(function (r) { return r.json(); });
      if (!v || !v.enabled || !v.publicKey) return false;
      var sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(v.publicKey) });
      try { localStorage.removeItem(OFF_KEY); } catch (e) {}
      subState = true;
      var ok = await save(sub);
      refresh();
      return ok;
    } catch (e) { refresh(); return false; }
  }
  async function turnOff() {
    try {
      var reg = await navigator.serviceWorker.ready;
      var sub = await reg.pushManager.getSubscription();
      if (sub) {
        await fetch('/api/push/unsubscribe', { method: 'POST', headers: headers(), credentials: 'same-origin',
          body: JSON.stringify({ endpoint: sub.endpoint }) }).catch(function () {});
        await sub.unsubscribe().catch(function () {});
      }
      try { localStorage.setItem(OFF_KEY, '1'); } catch (e) {}
      subState = false;
    } catch (e) {}
    rerenderWallet();
  }
  function canAsk() {
    if (!supported() || !state.player) return false;
    if (Notification.permission !== 'default') return false;
    if (isIOS() && !standalone()) return false;
    return true;
  }
  function showCard() { return canAsk() && !dismissed() && onHome(); }
  function cardHtml() {
    if (!showCard()) return '';
    return '<div class="push-card" id="push-card" role="region" aria-label="Phone alerts">' +
      '<span class="push-card-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="22" height="22"><path fill="currentColor" d="M12 2a6 6 0 0 0-6 6v3.6L4.3 14.3A1 1 0 0 0 5 16h14a1 1 0 0 0 .7-1.7L18 11.6V8a6 6 0 0 0-6-6zm0 20a2.5 2.5 0 0 0 2.45-2h-4.9A2.5 2.5 0 0 0 12 22z"/></svg></span>' +
      '<span class="push-card-copy"><b>Turn on phone alerts</b><small>Know when your table starts, a gift lands or money arrives.</small></span>' +
      '<button type="button" class="push-card-btn" data-action="push-enable">Turn on</button>' +
      '<button type="button" class="push-card-x" data-action="push-dismiss" aria-label="Dismiss phone alerts">\u00D7</button>' +
      '</div>';
  }
  // Wallet fallback toggle.
  function toggleHtml() {
    if (!state.player) return '';
    if (!supported() || (isIOS() && !standalone())) {
      if (isIOS() && !standalone()) return '<p class="small push-toggle-note">Phone alerts work in the Whot Home Screen app. Add Whot to your Home Screen to turn them on.</p>';
      return '';
    }
    var perm = Notification.permission;
    if (perm === 'denied') return '<p class="small push-toggle-note">Phone alerts are blocked for Whot. Allow notifications in your phone settings to turn them on.</p>';
    var on = perm === 'granted' && subState !== false && !turnedOff();
    return '<div class="push-toggle"><span class="grow"><b>Phone alerts</b><br><span class="small">' + (on ? 'On for this device' : 'Off for this device') + '</span></span>' +
      '<button type="button" class="btn btn-sm' + (on ? '' : ' btn-gold') + '" data-action="' + (on ? 'push-off' : 'push-enable') + '" aria-pressed="' + on + '">' + (on ? 'Turn off' : 'Turn on') + '</button></div>';
  }
  function refresh() {
    try {
      var card = document.getElementById('push-card');
      if (card && !showCard()) card.remove();
      if (!card && showCard() && window.WhotPushRerender) window.WhotPushRerender();
    } catch (e) {}
  }
  function dismiss() {
    try { localStorage.setItem(DISMISS_KEY, '1'); } catch (e) {}
    var card = document.getElementById('push-card');
    if (card) card.remove();
  }
  window.WhotPush = { subscribe: subscribe, turnOff: turnOff, dismiss: dismiss, cardHtml: cardHtml, toggleHtml: toggleHtml, supported: supported, refresh: refresh };
  window.addEventListener('load', function () {
    setTimeout(function () { checkSub().then(function () { refresh(); rerenderWallet(); return subscribe(true); }).then(function () { checkSub().then(refresh); }); }, 1500);
  });
})();
