'use strict';
// Web Push for Whot wallet alerts. Reuses the Kolopoly VAPID/RFC 8291
// sender (push-crypto.js). Subscriptions are kept per signed-in account
// in DATA_DIR/push.json, several devices per account.
const fs = require('fs');
const path = require('path');
const { loadVapid, sendWebPush } = require('../push-crypto');

function normalizeSub(s) {
  if (!s || typeof s !== 'object') return null;
  const endpoint = String(s.endpoint || '');
  if (!/^https:\/\//.test(endpoint) || endpoint.length > 2000) return null;
  const keys = s.keys || {};
  const p256dh = String(keys.p256dh || '');
  const auth = String(keys.auth || '');
  if (!/^[A-Za-z0-9_-]{16,200}$/.test(p256dh)) return null;
  if (!/^[A-Za-z0-9_-]{10,100}$/.test(auth)) return null;
  return { endpoint, keys: { p256dh, auth } };
}

function createPush(opts) {
  opts = opts || {};
  const vapid = opts.vapid || loadVapid(process.env, !!opts.test);
  const send = opts.sendWebPush || sendWebPush;
  const file = path.join(opts.DATA_DIR, 'push.json');
  let doc = { accounts: {}, sent: {}, wdSeen: null };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && parsed.accounts && typeof parsed.accounts === 'object') doc.accounts = parsed.accounts;
    if (parsed && parsed.sent && typeof parsed.sent === 'object') doc.sent = parsed.sent;
    if (parsed && parsed.wdSeen && typeof parsed.wdSeen === 'object') doc.wdSeen = parsed.wdSeen;
  } catch (e) { /* first boot */ }
  // Records an event key once. Returns true the first time only.
  function claim(key) {
    if (!key) return true;
    if (doc.sent[key]) return false;
    doc.sent[key] = Date.now();
    const keys = Object.keys(doc.sent);
    if (keys.length > 3000) {
      keys.sort((a, b) => doc.sent[a] - doc.sent[b]).slice(0, keys.length - 2500).forEach((k) => delete doc.sent[k]);
    }
    save();
    return true;
  }
  function isHuman(id) {
    id = String(id || '');
    return !!id && !id.startsWith('bot_') && !id.startsWith('g_');
  }
  function save() {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(doc));
      fs.renameSync(tmp, file);
    } catch (e) { console.log('Whot push subscriptions could not be saved.'); }
  }
  function subscribe(accountId, raw) {
    const sub = normalizeSub(raw);
    if (!accountId || !sub) return false;
    // One endpoint belongs to one account: drop it elsewhere first.
    for (const [id, list] of Object.entries(doc.accounts)) {
      if (id !== accountId && Array.isArray(list)) doc.accounts[id] = list.filter((s) => s.endpoint !== sub.endpoint);
    }
    const list = Array.isArray(doc.accounts[accountId]) ? doc.accounts[accountId] : [];
    const rest = list.filter((s) => s.endpoint !== sub.endpoint);
    rest.push(Object.assign({ at: Date.now() }, sub));
    doc.accounts[accountId] = rest.slice(-5);
    save();
    return true;
  }
  function unsubscribe(accountId, endpoint) {
    const list = doc.accounts[accountId];
    if (!Array.isArray(list)) return;
    doc.accounts[accountId] = list.filter((s) => s.endpoint !== String(endpoint || ''));
    save();
  }
  function count(accountId) {
    return Array.isArray(doc.accounts[accountId]) ? doc.accounts[accountId].length : 0;
  }
  // Sends to every device of the account. Never throws. Returns sent count.
  async function sendToAccount(accountId, payload, log) {
    const list = Array.isArray(doc.accounts[accountId]) ? doc.accounts[accountId].slice() : [];
    if (!list.length) return { sent: 0, reason: 'nosub' };
    if (!vapid.enabled) return { sent: 0, reason: 'nokeys' };
    let sent = 0;
    let changed = false;
    for (const sub of list) {
      try {
        if (log) log.push({ accountId, endpoint: sub.endpoint, payload, at: Date.now() });
        const r = await send({ endpoint: sub.endpoint, keys: sub.keys }, payload, vapid);
        if (r && r.sent) sent += 1;
        if (r && (r.status === 404 || r.status === 410)) {
          doc.accounts[accountId] = (doc.accounts[accountId] || []).filter((s) => s.endpoint !== sub.endpoint);
          changed = true;
        }
      } catch (e) { /* a failed push never matters to the wallet */ }
    }
    if (changed) save();
    return { sent };
  }
  // Fire-and-forget event push to one human account, once per key.
  function notify(accountId, key, payload, log) {
    try {
      if (!isHuman(accountId)) return false;
      if (!count(accountId)) return false;
      if (!claim(key)) return false;
      Promise.resolve().then(() => sendToAccount(accountId, payload, log))
        .catch((e) => console.log('Whot push failed: ' + (e && e.message)));
      return true;
    } catch (e) { return false; }
  }
  function wdState() { return doc.wdSeen; }
  function setWdState(map) { doc.wdSeen = map; save(); }
  return { enabled: !!vapid.enabled, publicKey: vapid.enabled ? vapid.publicKey : null, subscribe, unsubscribe, count, sendToAccount, notify, claim, wdState, setWdState };
}

module.exports = { createPush, normalizeSub };
