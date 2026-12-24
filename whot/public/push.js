/* Whot by Kolopoly: Web Push opt-in for wallet top-up alerts. */
(function () {
  'use strict';
  function supported() {
    return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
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
      if (existing) return save(existing);
      if (silent && Notification.permission !== 'granted') return false;
      var perm = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
      if (perm !== 'granted') { refresh(); return false; }
      var v = await fetch('/api/push/vapid', { credentials: 'same-origin' }).then(function (r) { return r.json(); });
      if (!v || !v.enabled || !v.publicKey) return false;
      var sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(v.publicKey) });
      var ok = await save(sub);
      refresh();
      return ok;
    } catch (e) { return false; }
  }
  function shouldOffer() {
    return supported() && !!state.player && Notification.permission === 'default';
  }
  function offerHtml() {
    if (!shouldOffer()) return '';
    return '<button type="button" class="btn btn-sm btn-block" id="push-offer" data-action="push-enable" style="margin-top:10px">Get a phone alert when a top-up lands</button>';
  }
  function refresh() {
    var el = document.getElementById('push-offer');
    if (el && !shouldOffer()) el.remove();
  }
  window.WhotPush = { subscribe: subscribe, offerHtml: offerHtml, supported: supported };
  // Re-save on load when the player already allowed notifications.
  window.addEventListener('load', function () { setTimeout(function () { subscribe(true); }, 1500); });
})();
