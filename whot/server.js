'use strict';
// Whot HTTP + WebSocket service. A separate process from Kolopoly and
// Onile, on its own port with its own data directory. Sign-in, mail,
// Paystack and the payout queue are the same shared modules the game
// uses, so one email is one account everywhere. The engine is
// server-authoritative: clients send moves, never state, and no
// payload ever carries another player's hand. Secrets stay in the
// environment.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const { createAuth } = require('../auth');
const { createMailer } = require('../mailer');
const { createPaystack, createPaymentStore } = require('../paystack');
const { createPayProvider } = require('../pay-provider');
const { createPayouts } = require('../payouts');
const engine = require('./engine');
const bot = require('./bot');
const { createMusicStore } = require('../music-store');
const voice = require('./voice');
const { buildMobileconfigXml, readSignedProfile } = require('./mobileconfig');
const { createAdminOps } = require('./admin-ops');
const { createAdminPayouts } = require('./admin-payouts');
const { MIN_WITHDRAWAL_KOBO, transferFeeKobo, withdrawalLimitResponse } = require('./withdrawal-limit');
const { createDva, extractChannel } = require('./dva');
const { createPush } = require('./push');
const { createBannersStore } = require('./banners');

const PUBLIC = path.join(__dirname, 'public');
function computeSwVersion() {
  const hash = crypto.createHash('sha256');
  const files = [
    'index.html', 'style.css', 'gaps.css', 'voice.css', 'banners.css',
    'app.js', 'gaps.js', 'voice.js', 'banners.js', 'push.js', 'manifest.webmanifest', 'sw.js'
  ];
  for (const f of files) {
    try {
      const p = path.join(PUBLIC, f);
      const st = fs.statSync(p);
      hash.update(f + ':' + st.size + ':' + Math.floor(st.mtimeMs) + '|');
      hash.update(fs.readFileSync(p));
    } catch (e) { /* optional */ }
  }
  for (const dir of ['icons', 'splash', 'vendor']) {
    try {
      const names = fs.readdirSync(path.join(PUBLIC, dir)).sort();
      for (const n of names) {
        const st = fs.statSync(path.join(PUBLIC, dir, n));
        hash.update(dir + '/' + n + ':' + st.size + '|');
      }
    } catch (e) { /* optional */ }
  }
  return hash.digest('hex').slice(0, 12);
}
const SW_VERSION = computeSwVersion();
const FONT_DIR = path.join(__dirname, '..', 'public', 'fonts');
const DATA_DIR = process.env.WHOT_DATA_DIR || path.join(__dirname, '..', 'data', 'whot');
const PORT = Number(process.env.PORT) || 4380;
const HOST = process.env.WHOT_HOST || '0.0.0.0';
const PUBLIC_URL = String(process.env.WHOT_PUBLIC_URL || 'https://whot.kolopoly.fun').replace(/\/+$/, '');
const HOUSE = clampPercent(process.env.WHOT_HOUSE_PERCENT == null || process.env.WHOT_HOUSE_PERCENT === '' ? 10 : process.env.WHOT_HOUSE_PERCENT);
const ADMIN_EMAIL = cleanEmail(process.env.WHOT_ADMIN_EMAIL) || 'kijified@gmail.com';
const TURN_MS = Math.max(3, Number(process.env.WHOT_TURN_SECONDS) || 30) * 1000;
const RECONNECT_MS = Math.max(5, Number(process.env.WHOT_RECONNECT_SECONDS) || 120) * 1000;
const READY_FRESH_MS = Math.max(5, Number(process.env.WHOT_READY_FRESH_SECONDS) || 90) * 1000;
const FREE_IDLE_MS = Math.max(1, Number(process.env.WHOT_FREE_IDLE_SECONDS) || 12 * 60 * 60) * 1000;
const BOT_DELAY_FIXED = process.env.WHOT_BOT_DELAY_MS != null && process.env.WHOT_BOT_DELAY_MS !== '';
const BOT_DELAY_MS = Math.max(50, Number(process.env.WHOT_BOT_DELAY_MS) || 900);
const TEST = process.env.KP_TEST === '1';
const MAX_STAKE_NAIRA = 50000;
const MIN_STAKE_NAIRA = 100;
const FUND_MIN_KOBO = 10000;
const FUND_MAX_KOBO = 5000000;
const GIFT_MIN_KOBO = 10000;
const GIFT_MAX_KOBO = 2000000;
const GIFT_SEND_DAY_KOBO = 5000000;
const GIFT_RECV_DAY_KOBO = 5000000;
// DVA is enabled whenever Paystack is configured (unless explicitly disabled with WHOT_DVA=0).
const BOT_NAMES = ['Ada Bot', 'Tunde Bot', 'Funmi Bot', 'Chidi Bot', 'Bola Bot'];

function clampPercent(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 10;
  return Math.min(50, Math.max(0, Math.round(n)));
}
function cleanEmail(v) {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s) && s.length <= 120 ? s : null;
}
function displayName(v) {
  const t = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  if (t.length < 2 || t.length > 40 || /[\u0000-\u001f]/.test(t)) return null;
  return t;
}
function naira(kobo) {
  const whole = Math.floor(Math.abs(Math.round(Number(kobo) || 0)) / 100);
  return '₦' + String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

let musicBroadcast = () => {};
const adminTotp = require('../admin-totp');
const musicStore = createMusicStore({ dataDir: DATA_DIR, broadcast: (info) => musicBroadcast(info) });
const auth = createAuth({});
const mailer = createMailer({});
if (auth.ephemeral) console.log('Whot sign-in uses a boot secret. Set KP_AUTH_SECRET so a Kolopoly account is the same person here.');
if (mailer.testMode) console.log('Sign-in mail uses the test transport. Set RESEND_API_KEY to send real codes.');

const paystack = createPaystack({});
const payMode = ['test', 'redirect', 'off'].includes(process.env.WHOT_PAY_MODE)
  ? process.env.WHOT_PAY_MODE
  : (TEST ? 'test' : (paystack.enabled ? 'redirect' : 'off'));
const payProvider = createPayProvider({ mode: payMode, delayMs: 60 });
const payments = createPaymentStore({ file: path.join(DATA_DIR, 'payments.json') });
const payouts = createPayouts({
  file: path.join(DATA_DIR, 'payouts.json'),
  paystack,
  payments,
  mode: process.env.KP_PAYOUT_MODE || 'manual'
});

// ---- small JSON stores in the Whot data dir ---------------------------
function jsonStore(file, fallback) {
  let doc = fallback;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && typeof parsed === 'object') doc = parsed;
  } catch (e) { /* first boot */ }
  return {
    get doc() { return doc; },
    save() {
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const tmp = file + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(doc));
        fs.renameSync(tmp, file);
        return true;
      } catch (e) {
        console.log('Whot store could not be saved: ' + path.basename(file));
        return false;
      }
    }
  };
}
const namesStore = jsonStore(path.join(DATA_DIR, 'names.json'), { names: {} });
const detailsStore = jsonStore(path.join(DATA_DIR, 'payout-details.json'), { accounts: {} });
const roomsStore = jsonStore(path.join(DATA_DIR, 'rooms.json'), { rooms: [] });
const leaderboardStore = jsonStore(path.join(DATA_DIR, 'leaderboard.json'), { players: {} });
const streaksStore = jsonStore(path.join(DATA_DIR, 'streaks.json'), { accounts: {} });
const h2hStore = jsonStore(path.join(DATA_DIR, 'h2h.json'), { version: 1, pairs: {}, recorded: {}, backfill: null });
const balancesStore = jsonStore(
  path.join(DATA_DIR, payMode === 'test' ? 'balances-test.json' : 'balances.json'),
  { accounts: {}, movedPayouts: {}, withdrawals: {} });

// ---- winnings balance ---------------------------------------------------
// Unwithdrawn prizes live here, tied to the signed-in account, never a
// guest. Every change is one ledger entry with a unique id tied to the
// room code or gameKey, so the same money can never be counted twice.
// All amounts are kobo. Debits are check-and-write in one synchronous
// step under a single lock chain, so two tabs cannot spend one
// balance twice.
let balanceLock = Promise.resolve();
function withBalanceLock(fn) {
  const run = balanceLock.then(() => fn());
  balanceLock = run.then(() => {}, () => {});
  return run;
}
function balanceAccount(accountId, name, email) {
  const doc = balancesStore.doc;
  if (!doc.accounts || typeof doc.accounts !== 'object') doc.accounts = {};
  if (!doc.movedPayouts || typeof doc.movedPayouts !== 'object') doc.movedPayouts = {};
  if (!doc.withdrawals || typeof doc.withdrawals !== 'object') doc.withdrawals = {};
  if (!doc.gifts || typeof doc.gifts !== 'object') doc.gifts = {};
  if (!Array.isArray(doc.giftAudit)) doc.giftAudit = [];
  if (!doc.refundDecisions || typeof doc.refundDecisions !== 'object') doc.refundDecisions = {};
  let acct = doc.accounts[accountId];
  if (!acct) {
    acct = { accountId, name: name || '', email: email || null, balanceKobo: 0, fundedKobo: 0, firstSeenAt: Date.now(), ledger: [] };
    doc.accounts[accountId] = acct;
  }
  if (name) acct.name = name;
  if (email) acct.email = email;
  if (!Array.isArray(acct.ledger)) acct.ledger = [];
  if (!(acct.fundedKobo >= 0)) acct.fundedKobo = 0;
  acct.fundedKobo = Math.min(Math.max(0, Math.round(acct.fundedKobo) || 0), Math.max(0, acct.balanceKobo || 0));
  if (!acct.firstSeenAt) {
    const old = acct.ledger.length > 0 || ((streaksStore.doc.accounts || {})[accountId] || {}).games > 0;
    acct.firstSeenAt = old ? Date.now() - 25 * 60 * 60 * 1000 : Date.now();
  }
  return acct;
}
function balanceOf(accountId) {
  if (!accountId || String(accountId).startsWith('g_')) return 0;
  const acct = balancesStore.doc.accounts && balancesStore.doc.accounts[accountId];
  return acct ? Math.max(0, Math.round(acct.balanceKobo) || 0) : 0;
}
function fundedOf(accountId) {
  const a = balancesStore.doc.accounts && balancesStore.doc.accounts[accountId];
  if (!a) return 0;
  return Math.min(Math.max(0, Math.round(a.fundedKobo) || 0), balanceOf(accountId));
}
function adjustFunded(accountId, delta) {
  const a = balancesStore.doc.accounts[accountId] || balanceAccount(accountId);
  a.fundedKobo = Math.min(Math.max(0, (a.fundedKobo || 0) + delta), Math.max(0, a.balanceKobo || 0));
  balancesStore.save();
  return a.fundedKobo;
}
function spendFundedFirst(accountId, amountKobo) {
  const part = Math.min(fundedOf(accountId), amountKobo);
  return part;
}
function validWholeNaira(v, minKobo, maxKobo) {
  if (typeof v === 'boolean' || v == null || Array.isArray(v) || typeof v === 'object') return null;
  if (typeof v === 'string' && !/^\d+$/.test(v.trim())) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || !Number.isInteger(n)) return null;
  const kobo = n * 100;
  if (kobo < minKobo || kobo > maxKobo) return null;
  return kobo;
}
function giftAuditPush(row) {
  const doc = balancesStore.doc;
  if (!Array.isArray(doc.giftAudit)) doc.giftAudit = [];
  if (!doc.refundDecisions || typeof doc.refundDecisions !== 'object') doc.refundDecisions = {};
  doc.giftAudit.push(Object.assign({ at: Date.now() }, row));
  if (doc.giftAudit.length > 5000) doc.giftAudit = doc.giftAudit.slice(-5000);
  balancesStore.save();
}
function giftDayTotals(accountId) {
  const today = lagosDay();
  let sent = 0, received = 0;
  for (const g of balancesStore.doc.giftAudit || []) {
    if (g.refused || lagosDay(g.at) !== today) continue;
    if (g.from === accountId) sent += g.amountKobo || 0;
    if (g.to === accountId) received += g.amountKobo || 0;
  }
  return { sent, received };
}
function giftEligible(accountId) {
  const a = balanceAccount(accountId);
  if (Date.now() - (a.firstSeenAt || Date.now()) >= 24 * 60 * 60 * 1000) return true;
  const p = (streaksStore.doc.accounts || {})[accountId];
  return !!(p && p.games >= 1);
}
function referralCodeFor(accountId){const a=balanceAccount(accountId);if(!a.referralCode){a.referralCode=crypto.createHash('sha256').update('whot-ref:'+accountId).digest('hex').slice(0,8).toUpperCase();balancesStore.save();}return a.referralCode;}
function referralStats(accountId){const code=referralCodeFor(accountId);let count=0,rewardKobo=0;for(const a of Object.values(balancesStore.doc.accounts||{})){if(a.referredBy===accountId){count++;if(a.referralRewarded)rewardKobo+=20000;}}return{code,link:PUBLIC_URL+'/?ref='+code,count,rewardKobo};}
function captureReferral(accountId,code){if(!code||!accountId||String(accountId).startsWith('g_'))return;const a=balanceAccount(accountId);if(a.referredBy||a.ledger.length)return;const c=String(code).trim().toUpperCase();for(const o of Object.values(balancesStore.doc.accounts||{})){if(o.accountId!==accountId&&referralCodeFor(o.accountId)===c){a.referredBy=o.accountId;a.referredAt=Date.now();balancesStore.save();return;}}}
function rewardReferrals(room){if(!(room.stakeNaira>0))return;for(const player of room.players){if(player.isBot||String(player.id).startsWith('g_'))continue;const a=balanceAccount(player.id);if(!a.referredBy||a.referralRewarded)continue;const entry=ledgerMove(a.referredBy,{id:'referral:'+player.id,kind:'referral',deltaKobo:20000,roomCode:room.code,why:'Referral reward, '+player.name+' finished first paid game',otherName:player.name});if(entry){adjustFunded(a.referredBy,20000);a.referralRewarded=true;balancesStore.save();}}}
// One ledger entry. Returns the entry, or the existing entry when the
// id was already recorded, or null when a debit cannot be covered.
function ledgerMove(accountId, entry) {
  if (!accountId || String(accountId).startsWith('g_')) return null;
  const acct = balanceAccount(accountId, entry.name, entry.email);
  const existing = acct.ledger.find((e) => e.id === entry.id);
  if (existing) return existing;
  const delta = Math.round(entry.deltaKobo) || 0;
  if (delta < 0 && acct.balanceKobo + delta < 0) return null;
  acct.balanceKobo += delta;
  const row = {
    id: entry.id,
    kind: entry.kind,
    deltaKobo: delta,
    balanceAfterKobo: acct.balanceKobo,
    roomCode: entry.roomCode || null,
    gameKey: entry.gameKey || null,
    why: entry.why || null,
    fundedPartKobo: entry.fundedPartKobo || 0,
    otherName: entry.otherName || null,
    note: entry.note || null,
    at: Date.now()
  };
  acct.ledger.push(row);
  if (!balancesStore.save()) {
    acct.ledger.pop();
    acct.balanceKobo -= delta;
    return null;
  }
  return row;
}

// House refund choice: one row, one road. The decision is saved before
// any money moves, so card and wallet can never both pay one refund.
// A failed card attempt stays locked to card and can be retried there:
// Paystack may have taken it even when the answer was lost.
function refundDecision(id) {
  const doc = balancesStore.doc;
  if (!doc.refundDecisions || typeof doc.refundDecisions !== 'object') doc.refundDecisions = {};
  return doc.refundDecisions[id] || null;
}
const REFUND_DONE = ['refunded', 'refunded-manual', 'paid', 'paid-manual'];
function movablePrizes(accountId) {
  const moved = balancesStore.doc.movedPayouts || {};
  return payouts.mine(accountId).payouts.filter((p) =>
    p.kind === 'prize' && !p.testMode &&
    ['awaiting-bank', 'ready', 'claimed', 'failed'].includes(p.status) &&
    !String(p.gameKey || '').startsWith('withdraw-') &&
    !moved[p.id]);
}
function balanceView(accountId) {
  const acct = balanceAccount(accountId);
  const mine = payouts.mine(accountId);
  const details = bankDetailsFor(accountId);
  return {
    ok: true,
    balanceKobo: Math.max(0, acct.balanceKobo || 0),
    fundedKobo: fundedOf(accountId),
    withdrawableKobo: Math.max(0, (acct.balanceKobo || 0) - fundedOf(accountId)),
    fundLimits: { minNaira: 100, maxNaira: 50000, presetsNaira: [500, 1000, 2000, 5000] },
    dva: !!(dva && dva.enabled),
    dvaAccount: dva ? dva.getForAccount(accountId) : null,
    referral: referralStats(accountId),
    ledger: acct.ledger.slice(-30).reverse(),
    bank: mine.bank ? { bankName: mine.bank.bankName, accountName: mine.bank.accountName, last4: mine.bank.last4 }
      : (details ? { bankName: details.bankName, accountName: details.accountName, last4: details.accountNumber.slice(-4) } : null),
    movablePrizes: movablePrizes(accountId),
    withdrawals: Object.values(balancesStore.doc.withdrawals || {})
      .filter((w) => w.accountId === accountId)
      .sort((a, b) => b.at - a.at).slice(0, 10)
      .map((w) => {
        const p = w.payoutId ? payouts.get(w.payoutId) : null;
        const pStatus = p ? p.status : null;
        let uiStatus = 'requested';
        let statusLabel = 'Requested';
        if (w.status === 'rejected' || w.status === 'failed') {
          uiStatus = 'rejected';
          statusLabel = 'Returned to wallet';
        } else if (w.status === 'paid' || pStatus === 'paid' || pStatus === 'paid-manual') {
          uiStatus = 'paid';
          statusLabel = 'Paid';
        } else if (w.status === 'sent' || w.status === 'processing' || ['sending', 'ongoing', 'processing'].includes(pStatus)) {
          uiStatus = 'processing';
          statusLabel = 'Processing';
        }
        const updatedAt = w.updatedAt || (p && p.updatedAt) || w.at;
        const paidAt = uiStatus === 'paid' ? (w.paidAt || updatedAt) : null;
        return {
          id: w.id,
          amountKobo: w.amountKobo,
          payoutId: w.payoutId || null,
          status: uiStatus,
          statusLabel,
          rawStatus: w.status,
          at: w.at,
          requestedAt: w.at,
          updatedAt,
          paidAt
        };
      })
  };
}

// Full account numbers for the house desk only, same pattern as Onile:
// the shared payout queue keeps bank, verified name and last four; the
// full number lives here and the admin API is the only reader.
function rememberBank(accountId, bank) {
  const accountNumber = String((bank && bank.accountNumber) || '').replace(/\s+/g, '');
  if (!accountId || !/^\d{10}$/.test(accountNumber)) return;
  detailsStore.doc.accounts[accountId] = {
    bankName: String(bank.bankName || '').slice(0, 80),
    accountName: String(bank.accountName || '').slice(0, 80),
    accountNumber,
    at: Date.now()
  };
  detailsStore.save();
}
function bankDetailsFor(accountId) {
  const row = detailsStore.doc.accounts[String(accountId || '')];
  return row && /^\d{10}$/.test(row.accountNumber || '') ? row : null;
}

// ---- rooms -------------------------------------------------------------
const rooms = new Map(); // code -> room
const sockets = new Map(); // code -> Set of {ws, playerId}
const pendingNames = new Map();
const presence = new Map(); // playerId -> Set of rec {ws, presenceId, presenceName}
const challenges = new Map(); // id -> {id, fromId, fromName, toId, expiresAt}
const adminOps = createAdminOps({
  DATA_DIR, HOUSE, FREE_IDLE_MS, payMode,
  rooms, sockets, presence,
  namesStore, detailsStore, leaderboardStore, streaksStore, balancesStore, payouts,
  balanceAccount, balanceOf, fundedOf, adjustFunded, ledgerMove, withBalanceLock,
  bankDetailsFor, referralStats, displayName, naira,
  lagosDay, dayNumber, awardBadge,
  voidStakedRoom: (...a) => voidStakedRoom(...a),
  queueRefund: (...a) => queueRefund(...a),
  releaseBalanceStake: (...a) => releaseBalanceStake(...a),
  closeIdleFreeRoom: (...a) => closeIdleFreeRoom(...a),
  roomLastActivityAt: (...a) => roomLastActivityAt(...a),
  persistRooms: (...a) => persistRooms(...a),
  broadcast: (...a) => broadcast(...a),
  auditRoom: (...a) => audit(...a),
  announceRoom: (...a) => announce(...a),
  adminToken: (...a) => adminToken(...a),
  adminOk: (...a) => adminOk(...a),
  clientIp: (...a) => clientIp(...a),
  allow: (...a) => allow(...a),
  readJson: (...a) => readJson(...a),
  json: (...a) => json(...a),
  moneyView: (...a) => moneyView(...a),
  playerById: (...a) => playerById(...a),
  dva: {
    getForAccount: (...a) => dva.getForAccount(...a),
    recentSummary: (...a) => dva.recentSummary(...a),
    reconcile: (...a) => dva.reconcile(...a)
  },
  adminPayouts: {
    enabled: !!String(process.env.PAYSTACK_SECRET_KEY || '').trim(),
    balance: (...a) => adminPayouts.balance(...a),
    preview: (...a) => adminPayouts.preview(...a),
    send: (...a) => adminPayouts.send(...a),
    check: (...a) => adminPayouts.check(...a),
    finalizeOtp: (...a) => adminPayouts.finalizeOtp(...a),
    resendOtp: (...a) => adminPayouts.resendOtp(...a),
    payoutView: (...a) => adminPayouts.payoutView(...a),
    inFlight: (...a) => adminPayouts.inFlight(...a)
  }
});
const adminPayouts = createAdminPayouts({
  DATA_DIR, payMode, balancesStore, detailsStore, payouts,
  bankDetailsFor, balanceOf, adjustFunded, ledgerMove, withBalanceLock,
  appendAudit: (...a) => adminOps.appendAudit(...a), naira
});
const dva = createDva({
  DATA_DIR, payments, namesStore,
  balanceAccount, balanceOf, adjustFunded, ledgerMove, withBalanceLock,
  presenceSend: (...a) => presenceSend(...a),
  appendAudit: (...a) => adminOps.appendAudit(...a), naira,
  notifyTopup: (info) => notifyTopup(info)
});
const bannersStore = createBannersStore({
  DATA_DIR, adminOps, identity, readJson, json, naira, adminToken, adminOk, allow, clientIp
});
function presenceList() {
  const out = [];
  for (const [id, set] of presence) {
    const rec = [...set][0];
    if (!rec || !rec.presenceName) continue;
    let inGame = false;
    for (const room of rooms.values()) {
      if (room.status === 'playing' && room.players.some((p) => p.id === id && !p.isBot)) { inGame = true; break; }
    }
    out.push({ id, name: rec.presenceName, inGame });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
function broadcastPresence() {
  const msg = { type: 'presence', players: presenceList() };
  for (const set of presence.values()) for (const rec of set) sendTo(rec, msg);
}
function presenceSend(playerId, msg) {
  const set = presence.get(playerId);
  if (set) for (const rec of set) sendTo(rec, msg);
}
const adminMailOutbox = [];
// General Whot mail (wallet alerts). Same transports as the other Whot
// mail: Resend when RESEND_API_KEY is set, otherwise the test outbox.
async function sendPlayerMail(to, subject, text) {
  const key = String(process.env.RESEND_API_KEY || '').trim();
  if (!key) {
    adminMailOutbox.push({ to, subject, text, at: Date.now(), test: true });
    if (TEST && process.env.WHOT_TEST_MAIL_FAIL === '1') throw new Error('mail down');
    return { ok: TEST, test: true };
  }
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: process.env.KP_MAIL_FROM || 'onboarding@resend.dev', to: [to], subject, text })
    });
    return { ok: !!res.ok };
  } catch (e) { return { ok: false }; }
}

const pushStore = createPush({ DATA_DIR, test: TEST });
function pushEvent(accountId, key, payload) {
  try { return pushStore.notify(accountId, key, payload, pushTestLog); } catch (e) { return false; }
}
// Withdrawal status watcher: catches every path that marks a winnings
// withdrawal paid, failed or rejected (desk, Paystack send, webhook, check).
function withdrawalOutcome(status) {
  const s = String(status || '');
  if (s === 'paid' || s === 'paid-manual') return 'paid';
  if (s === 'failed' || s === 'rejected' || s === 'returned') return 'failed';
  return null;
}
function isWinningsWithdrawal(w) {
  if (!w || !w.id) return false;
  if (w.payoutId) {
    try { const row = payouts.get(w.payoutId); if (row && String(row.gameKey || '').startsWith('fund-refund-')) return false; } catch (e) {}
  }
  return !String(w.id).startsWith('fr');
}
function withdrawalReturned(w) {
  try {
    const a = (balancesStore.doc.accounts || {})[w.accountId];
    return !!(a && (a.ledger || []).some((e) => e.id === 'withdraw-reject:' + w.id));
  } catch (e) { return false; }
}
function watchWithdrawals() {
  try {
    const all = balancesStore.doc.withdrawals || {};
    const prev = pushStore.wdState();
    const next = {};
    for (const w of Object.values(all)) if (w && w.id) next[w.id] = String(w.status || 'queued');
    if (!prev) { pushStore.setWdState(next); return; } // first run: learn, never alert old rows
    for (const w of Object.values(all)) {
      if (!w || !w.id) continue;
      const outcome = withdrawalOutcome(w.status);
      if (!outcome || withdrawalOutcome(prev[w.id]) === outcome) continue;
      if (prev[w.id] === undefined && withdrawalOutcome(w.status) && w.at && Date.now() - w.at > 7 * 24 * 3600 * 1000) continue;
      if (!isWinningsWithdrawal(w)) continue;
      const amount = naira(w.amountKobo);
      if (outcome === 'paid') {
        pushEvent(w.accountId, 'wd-paid:' + w.id, { title: 'Withdrawal paid', body: amount + ' sent to your bank', url: '/', tag: 'whot-wd-' + w.id });
      } else {
        pushEvent(w.accountId, 'wd-failed:' + w.id, {
          title: 'Withdrawal not completed',
          body: 'Your ' + amount + " withdrawal didn't go through. " + (withdrawalReturned(w) ? 'The money is back in your wallet.' : 'Check your wallet.'),
          url: '/', tag: 'whot-wd-' + w.id
        });
      }
    }
    pushStore.setWdState(next);
  } catch (e) { /* never affects payouts */ }
}
const pushTestLog = TEST ? [] : null;
if (!pushStore.enabled) console.log('Whot Web Push is off until VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT are set.');

function lagosTime(ms) {
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Lagos', day: 'numeric', month: 'short', year: 'numeric',
      hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(ms || Date.now())).replace(/\b(am|pm)\b/i, (m) => m.toUpperCase()) + ' (Lagos time)';
  } catch (e) { return new Date(ms || Date.now()).toISOString(); }
}

// Push + email for a newly credited wallet top-up. Fire-and-forget:
// never throws, never delays or undoes the credit.
function notifyTopup(info) {
  try {
    const acctId = info && info.accountId;
    if (!acctId) return;
    const amount = naira(info.amountKobo);
    const method = info.method === 'card' ? 'card top-up' : 'bank transfer';
    const bal = naira(info.balanceKobo);
    const payload = {
      title: 'Wallet topped up',
      body: amount + ' ' + method + ' added. Balance ' + bal + '.',
      url: '/',
      tag: 'whot-topup-' + String(info.reference || '')
    };
    Promise.resolve().then(() => pushStore.sendToAccount(acctId, payload, pushTestLog))
      .catch((e) => console.log('Whot top-up push failed: ' + (e && e.message)));
    const email = String(info.email || ((balancesStore.doc.accounts || {})[acctId] || {}).email || '').trim();
    if (email && email.includes('@')) {
      const subject = amount + ' added to your Whot wallet';
      const text = [
        'Hi,',
        '',
        amount + ' was added to your Whot wallet by ' + method + '.',
        '',
        'New balance: ' + bal,
        'Method: ' + (method === 'card' ? 'Card top-up' : 'Bank transfer'),
        'Reference: ' + String(info.reference || ''),
        'Time: ' + lagosTime(info.at),
        '',
        'Open your wallet: ' + PUBLIC_URL + '/',
        '',
        'Whot by Kolopoly'
      ].join('\n');
      Promise.resolve().then(() => sendPlayerMail(email, subject, text))
        .then((r) => { if (r && !r.ok) console.log('Whot top-up email was not sent.'); })
        .catch((e) => console.log('Whot top-up email failed: ' + (e && e.message)));
    }
  } catch (e) { console.log('Whot top-up alert failed: ' + (e && e.message)); }
}

function newCode() {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  for (let tries = 0; tries < 50; tries++) {
    let code = '';
    for (let i = 0; i < 6; i++) code += alphabet[crypto.randomInt(alphabet.length)];
    if (!rooms.has(code)) return code;
  }
  return crypto.randomBytes(4).toString('hex').toUpperCase();
}
function audit(room, kind, detail) {
  room.audit.push(Object.assign({ at: Date.now(), kind }, detail || {}));
  if (room.audit.length > 200) room.audit = room.audit.slice(-200);
}
function persistRooms() {
  roomsStore.doc.rooms = [...rooms.values()].map(serializeRoom);
  roomsStore.save();
}
function serializeRoom(room) {
  const copy = Object.assign({}, room);
  delete copy.botDueAt;
  delete copy.pauseVote;
  return copy;
}
function loadRooms() {
  for (const room of roomsStore.doc.rooms || []) {
    if (!room || !room.code) continue;
    for (const p of room.players || []) {
      p.connected = false;
      p.afkBot = false;
      if (room.status === 'playing' && !p.isBot) p.disconnectedAt = Date.now();
    }
    if (room.pausedFor && !room.pauseKind) room.pauseKind = room.stakeNaira > 0 ? 'reconnect' : 'offline';
    room.botDueAt = 0;
    if (!Array.isArray(room.feed)) room.feed = [];
    if (!room.feedSeq) room.feedSeq = room.feed.length;
    if (room.fairSeed && room.game) attachFairRng(room);
    if (room.status === 'playing' && room.stakeNaira > 0) {
      // A restart must never crown a winner: hold the match until at
      // least one player is back, then run the normal countdown.
      room.bootHold = true;
      if (!room.pausedFor) {
        const away = (room.players || []).find((pl) => !pl.isBot);
        if (away) room.pausedFor = away.id;
      }
      if (room.pausedFor) {
        room.pauseUntil = Date.now() + RECONNECT_MS;
        room.turnRemainingMs = room.turnRemainingMs || TURN_MS;
        room.turnDeadline = null;
      }
    }
    rooms.set(room.code, room);
  }
}
// ---- head-to-head records (Rivals) ------------------------------------
// For fun only. Never touches money, stakes or prizes.
function h2hDoc() {
  const doc = h2hStore.doc;
  if (!doc || typeof doc !== 'object') return { version: 1, pairs: {}, recorded: {}, backfill: null };
  if (!doc.pairs || typeof doc.pairs !== 'object') doc.pairs = {};
  if (!doc.recorded || typeof doc.recorded !== 'object') doc.recorded = {};
  if (!('backfill' in doc)) doc.backfill = null;
  doc.version = 1;
  return doc;
}
function h2hPairKey(a, b) { return a < b ? a + '|' + b : b + '|' + a; }
function h2hHumans(ids, room) {
  const seen = new Set();
  const out = [];
  for (const id of ids || []) {
    if (!id || seen.has(id) || String(id).startsWith('bot_')) continue;
    const p = room ? playerById(room, id) : null;
    if (p && p.isBot) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}
function h2hApplyGame(humans, winnerId, stakeNaira, at, nameOf) {
  if (humans.length < 2) return false;
  const doc = h2hDoc();
  const staked = stakeNaira > 0;
  for (let i = 0; i < humans.length; i++) {
    for (let j = i + 1; j < humans.length; j++) {
      const a = humans[i] < humans[j] ? humans[i] : humans[j];
      const b = humans[i] < humans[j] ? humans[j] : humans[i];
      const key = a + '|' + b;
      let pair = doc.pairs[key];
      if (!pair || typeof pair !== 'object') {
        pair = { a, b, names: {}, games: 0, wins: {}, other: 0, free: 0, staked: 0, lastPlayedAt: 0, recent: [] };
        doc.pairs[key] = pair;
      }
      if (!pair.names || typeof pair.names !== 'object') pair.names = {};
      if (!pair.wins || typeof pair.wins !== 'object') pair.wins = {};
      if (!Array.isArray(pair.recent)) pair.recent = [];
      pair.a = a; pair.b = b;
      pair.games = (pair.games || 0) + 1;
      if (staked) pair.staked = (pair.staked || 0) + 1;
      else pair.free = (pair.free || 0) + 1;
      if (winnerId === a || winnerId === b) pair.wins[winnerId] = (pair.wins[winnerId] || 0) + 1;
      else pair.other = (pair.other || 0) + 1;
      for (const id of [a, b]) {
        const name = nameOf ? nameOf(id) : '';
        if (name) pair.names[id] = name;
      }
      pair.lastPlayedAt = Math.max(pair.lastPlayedAt || 0, at);
      pair.recent.unshift({ at, winner: winnerId || null, staked });
      pair.recent = pair.recent.slice(0, 10);
    }
  }
  return true;
}
function h2hPruneRecorded(now) {
  const doc = h2hDoc();
  const cutoff = now - 60 * 24 * 60 * 60 * 1000;
  for (const key of Object.keys(doc.recorded)) {
    if (!(doc.recorded[key] > cutoff)) delete doc.recorded[key];
  }
}
function recordHeadToHead(room) {
  try {
    if (room.h2hRecorded) return;
    room.h2hRecorded = true;
    const doc = h2hDoc();
    if (!room.gameKey || doc.recorded[room.gameKey]) return;
    const humans = h2hHumans(room.game && room.game.playerIds, room);
    const now = Date.now();
    const counted = h2hApplyGame(humans, room.winnerId, room.stakeNaira, now, (id) => {
      const p = playerById(room, id);
      return p ? p.name : '';
    });
    doc.recorded[room.gameKey] = now;
    h2hPruneRecorded(now);
    h2hStore.save();
  } catch (e) {
    console.log('Whot h2h could not be recorded: ' + (e && e.message ? e.message : e));
  }
}
const H2H_SEAT_CHANGES = new Set(['joined', 'left-lobby', 'kicked', 'bot-added']);
function h2hBackfillScan() {
  const doc = h2hDoc();
  let games = 0;
  let skipped = 0;
  for (const room of rooms.values()) {
    const auditLog = Array.isArray(room.audit) ? room.audit : [];
    const finishIndexes = [];
    auditLog.forEach((entry, idx) => { if (entry && entry.kind === 'finish') finishIndexes.push(idx); });
    const lastFinishIdx = finishIndexes.length ? finishIndexes[finishIndexes.length - 1] : -1;
    let pendingStart = null;
    for (let idx = 0; idx < auditLog.length; idx++) {
      const entry = auditLog[idx];
      if (!entry) continue;
      if (entry.kind === 'start') { pendingStart = entry; continue; }
      if (entry.kind === 'rematch') { pendingStart = null; continue; }
      if (entry.kind !== 'finish') continue;
      const key = room.code + ':' + entry.at;
      if (doc.recorded[key]) { pendingStart = null; continue; }
      let players = null;
      let stakeNaira = 0;
      if (pendingStart && Array.isArray(pendingStart.players)) {
        players = pendingStart.players;
        stakeNaira = pendingStart.stakeNaira || 0;
      } else {
        // A rematch keeps the same seats. If the next start or finish
        // ahead is a start, a rematch sits between, and no seat changed
        // between, that start proves who played this finish.
        let sawRematch = false;
        let seatChanged = false;
        for (let j = idx + 1; j < auditLog.length; j++) {
          const ahead = auditLog[j];
          if (!ahead) continue;
          if (ahead.kind === 'rematch') sawRematch = true;
          if (H2H_SEAT_CHANGES.has(ahead.kind)) seatChanged = true;
          if (ahead.kind === 'start' || ahead.kind === 'finish') {
            if (ahead.kind === 'start' && sawRematch && !seatChanged && Array.isArray(ahead.players)) {
              players = ahead.players;
              stakeNaira = ahead.stakeNaira || 0;
            }
            break;
          }
        }
        if (!players && idx === lastFinishIdx && room.status === 'finished' &&
          !auditLog.slice(idx + 1).some((e) => e && e.kind === 'rematch') &&
          room.game && Array.isArray(room.game.playerIds)) {
          players = room.game.playerIds;
          stakeNaira = room.stakeNaira || 0;
        }
      }
      pendingStart = null;
      if (!players) { skipped += 1; continue; }
      const humans = h2hHumans(players, room);
      if (humans.length < 2) { doc.recorded[key] = entry.at || Date.now(); continue; }
      const counted = h2hApplyGame(humans, entry.winnerId, stakeNaira, entry.at || Date.now(), (id) => {
        const p = playerById(room, id);
        return p ? p.name : (namesStore.doc.names[id] || '');
      });
      doc.recorded[key] = entry.at || Date.now();
      if (counted) games += 1;
    }
  }
  for (const pair of Object.values(doc.pairs)) {
    if (pair && Array.isArray(pair.recent)) {
      pair.recent = pair.recent.slice().sort((x, y) => (y.at || 0) - (x.at || 0)).slice(0, 10);
    }
  }
  return { games, skipped };
}
function backfillHeadToHead() {
  try {
    const doc = h2hDoc();
    if (doc.backfill && doc.backfill.doneAt && (doc.backfill.rulesVersion || 0) >= 2) return;
    const upgrading = !!(doc.backfill && doc.backfill.doneAt);
    const scan = h2hBackfillScan();
    if (upgrading) {
      doc.backfill = {
        doneAt: doc.backfill.doneAt,
        games: (doc.backfill.games || 0) + scan.games,
        skipped: scan.skipped,
        rulesVersion: 2
      };
    } else {
      doc.backfill = { doneAt: Date.now(), games: scan.games, skipped: scan.skipped, rulesVersion: 2 };
    }
    h2hPruneRecorded(Date.now());
    h2hStore.save();
    console.log('Whot h2h backfill: ' + doc.backfill.games + ' games, ' + doc.backfill.skipped + ' skipped');
  } catch (e) {
    console.log('Whot h2h could not be recorded: ' + (e && e.message ? e.message : e));
  }
}
function h2hNameFor(id, pair) {
  if (pair && pair.names && pair.names[id]) return pair.names[id];
  if (namesStore.doc.names && namesStore.doc.names[id]) return namesStore.doc.names[id];
  const row = leaderboardStore.doc.players && leaderboardStore.doc.players[id];
  if (row && row.name) return row.name;
  return 'Player';
}
function h2hPairView(pair, meId) {
  const otherId = pair.a === meId ? pair.b : pair.a;
  return {
    id: otherId,
    name: h2hNameFor(otherId, pair),
    games: pair.games || 0,
    myWins: (pair.wins && pair.wins[meId]) || 0,
    theirWins: (pair.wins && pair.wins[otherId]) || 0,
    other: pair.other || 0,
    free: pair.free || 0,
    staked: pair.staked || 0,
    lastPlayedAt: pair.lastPlayedAt || 0
  };
}
function h2hForViewer(meId, withId) {
  const doc = h2hDoc();
  const rivals = [];
  for (const pair of Object.values(doc.pairs)) {
    if (!pair || (pair.a !== meId && pair.b !== meId)) continue;
    rivals.push(h2hPairView(pair, meId));
  }
  rivals.sort((x, y) => (y.games - x.games) || (y.lastPlayedAt - x.lastPlayedAt));
  let pair = null;
  if (withId) {
    const found = doc.pairs[h2hPairKey(meId, withId)];
    if (found) {
      pair = h2hPairView(found, meId);
      pair.recent = (found.recent || []).slice().sort((x, y) => (y.at || 0) - (x.at || 0)).slice(0, 10).map((r) => ({
        at: r.at,
        result: r.winner === meId ? 'win' : (r.winner === withId ? 'loss' : 'other'),
        winnerName: r.winner ? h2hNameFor(r.winner, found) : 'Someone else',
        staked: !!r.staked
      }));
    }
  }
  return { rivals: rivals.slice(0, 50), pair };
}

loadRooms();
backfillHeadToHead();

function stakeKobo(room) { return room.stakeNaira * 100; }
function paidHumans(room) { return room.players.filter((p) => !p.isBot && p.paid); }
function moneyView(room) {
  const expected = Math.min(room.maxPlayers, Math.max(2, paidHumans(room).length, room.players.filter((p) => !p.isBot).length));
  const potKobo = room.stakeNaira > 0 ? stakeKobo(room) * expected : 0;
  const houseKobo = Math.round(potKobo * HOUSE / 100);
  return { potKobo, houseKobo, prizeKobo: potKobo - houseKobo };
}
function playerById(room, id) { return room.players.find((p) => p.id === id) || null; }

// ---- streaks, badges, daily challenge ----------------------------------
// Fun only. Streaks and badges never pay money or touch balances.
const BADGE_DEFS = [
  { id: 'first-win', name: 'First win', icon: '🏆' },
  { id: 'wins-5', name: '5 wins', icon: '⭐' },
  { id: 'wins-25', name: '25 wins', icon: '🌟' },
  { id: 'wins-100', name: '100 wins', icon: '👑' },
  { id: 'last-card-king', name: 'Last card king', icon: '🃏' },
  { id: 'comeback', name: 'Comeback', icon: '🔥' },
  { id: 'market-sweeper', name: 'Market sweeper', icon: '🧹' },
  { id: 'streak-3', name: '3 day streak', icon: '🔥' },
  { id: 'streak-7', name: '7 day streak', icon: '🔥' },
  { id: 'streak-14', name: '14 day streak', icon: '🔥' },
  { id: 'streak-30', name: '30 day streak', icon: '🔥' },
  { id: 'streak-100', name: '100 day streak', icon: '🔥' },
  { id: 'challenge', name: 'Daily challenge', icon: '🎯' },
  { id: 'weekly-cup', name: 'Weekly Cup winner', icon: '🏆' }
];
const CHALLENGES = [
  { id: 'win-1', text: 'Win a game', target: 1 },
  { id: 'pick-3', text: 'Play a Pick 3', target: 1 },
  { id: 'finish-1-8', text: 'Finish with a 1 or 8', target: 1 },
  { id: 'play-3', text: 'Play 3 games', target: 3 }
];
function lagosDay(ts) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Lagos', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date(ts || Date.now()));
  const get = (t) => parts.find((x) => x.type === t).value;
  return get('year') + '-' + get('month') + '-' + get('day');
}
function dayNumber(day) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ''));
  if (!m) return null;
  return Math.round(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86400000);
}
function lagosWeekKey(ts) {
  const day = lagosDay(ts);
  const n = dayNumber(day);
  const dow = new Date(n * 86400000).getUTCDay(); // 0 Sunday
  const monday = n - ((dow + 6) % 7);
  const d = new Date(monday * 86400000);
  const pad = (x) => String(x).padStart(2, '0');
  return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
}
function challengeForDay(day) {
  const n = dayNumber(day) || 0;
  return CHALLENGES[Math.abs(n) % CHALLENGES.length];
}
function profileRecord(accountId, name) {
  const doc = streaksStore.doc;
  if (!doc.accounts || typeof doc.accounts !== 'object') doc.accounts = {};
  let p = doc.accounts[accountId];
  if (!p) {
    p = {
      accountId, name: name || '', dayStreak: 0, lastDay: null, shield: false,
      winStreak: 0, bestWinStreak: 0, wins: 0, games: 0, badges: [],
      weekly: { weekKey: lagosWeekKey(), wins: 0, games: 0 },
      challenge: { day: null, id: null, progress: 0, done: false },
      lastMilestone: null, returning: false, updatedAt: 0
    };
    doc.accounts[accountId] = p;
  }
  if (name) p.name = name;
  return p;
}
function awardBadge(p, id) {
  if (!p.badges.some((b) => b.id === id)) {
    p.badges.push({ id, at: Date.now() });
    return true;
  }
  return false;
}
function topBadgeOf(p) {
  if (!p || !p.badges || !p.badges.length) return null;
  const order = BADGE_DEFS.map((b) => b.id);
  const best = p.badges.slice().sort((a, b) => order.indexOf(b.id) - order.indexOf(a.id))[0];
  return BADGE_DEFS.find((b) => b.id === best.id) || null;
}
function publicProfile(p) {
  const today = lagosDay();
  const ch = challengeForDay(today);
  const mine = p.challenge && p.challenge.day === today ? p.challenge : { day: today, id: ch.id, progress: 0, done: false };
  return {
    dayStreak: p.dayStreak, lastDay: p.lastDay, shield: !!p.shield,
    todayCounted: p.lastDay === today,
    winStreak: p.winStreak, bestWinStreak: p.bestWinStreak,
    wins: p.wins, games: p.games,
    badges: p.badges.map((b) => {
      const def = BADGE_DEFS.find((d) => d.id === b.id) || { id: b.id, name: b.id, icon: '🏅' };
      return { id: def.id, name: def.name, icon: def.icon, at: b.at };
    }),
    badgeDefs: BADGE_DEFS,
    topBadge: topBadgeOf(p),
    challenge: { id: ch.id, text: ch.text, target: ch.target, progress: Math.min(mine.progress || 0, ch.target), done: !!mine.done },
    returning: !!p.returning,
    lastMilestone: p.lastMilestone || null
  };
}
function finalizeWeeklyCup() {
  // Never auto-award past weeks or backfill. Only awards the week that just ended
  // if the owner explicitly enabled "Award automatically when the week ends".
  return adminOps.maybeAutoAwardJustEndedWeek();
}
function recordProfileFinish(room) {
  if (room.profileRecorded) return;
  room.profileRecorded = true;
  const today = lagosDay();
  const cupCfg = adminOps.getSettings().weeklyCup;
  const weekKey = adminOps.cupWeekKey();
  finalizeWeeklyCup(weekKey);
  const qualifiesForCup = cupCfg.enabled && (
    cupCfg.qualifyingGames === 'all' ? true
      : cupCfg.qualifyingGames === 'staked' ? (room.stakeNaira > 0)
      : !(room.stakeNaira > 0)
  );
  const ch = challengeForDay(today);
  for (const player of room.players) {
    if (player.isBot || String(player.id).startsWith('g_')) continue;
    const p = profileRecord(player.id, player.name);
    const stats = (room.stats && room.stats[player.id]) || {};
    const won = player.id === room.winnerId;
    // Daily streak in Lagos days, one shield saves one missed day.
    if (p.lastDay !== today) {
      const diff = p.lastDay ? dayNumber(today) - dayNumber(p.lastDay) : null;
      p.returning = diff != null && diff >= 2;
      if (diff === 1) p.dayStreak += 1;
      else if (diff === 2 && p.shield) { p.shield = false; p.dayStreak += 1; }
      else p.dayStreak = 1;
      p.lastDay = today;
      if ([3, 7, 14, 30, 100].includes(p.dayStreak)) {
        awardBadge(p, 'streak-' + p.dayStreak);
        p.lastMilestone = { days: p.dayStreak, day: today };
      }
      if (p.dayStreak > 0 && p.dayStreak % 7 === 0) p.shield = true;
    }
    p.games += 1;
    if (qualifiesForCup) {
      if (!p.weekly || p.weekly.weekKey !== weekKey) p.weekly = { weekKey, wins: 0, games: 0 };
      p.weekly.games += 1;
      if (!p.weeklyHistory || typeof p.weeklyHistory !== 'object') p.weeklyHistory = {};
      if (!p.weeklyHistory[weekKey]) p.weeklyHistory[weekKey] = { wins: 0, games: 0, updatedAt: Date.now() };
      p.weeklyHistory[weekKey].games += 1;
      p.weeklyHistory[weekKey].updatedAt = Date.now();
    }
    if (won) {
      p.wins += 1;
      if (qualifiesForCup) {
        p.weekly.wins += 1;
        p.weeklyHistory[weekKey].wins += 1;
        p.weeklyHistory[weekKey].updatedAt = Date.now();
      }
      p.winStreak += 1;
      p.bestWinStreak = Math.max(p.bestWinStreak, p.winStreak);
      awardBadge(p, 'first-win');
      if (p.wins >= 5) awardBadge(p, 'wins-5');
      if (p.wins >= 25) awardBadge(p, 'wins-25');
      if (p.wins >= 100) awardBadge(p, 'wins-100');
      if (stats.finalCardValue === 2 || stats.finalCardValue === 3) awardBadge(p, 'last-card-king');
      if ((stats.maxHand || 0) >= 8) awardBadge(p, 'comeback');
      if (room.game && room.game.finishReason === 'count') awardBadge(p, 'market-sweeper');
    } else {
      p.winStreak = 0;
    }
    if (!p.challenge || p.challenge.day !== today) {
      p.challenge = { day: today, id: ch.id, progress: 0, done: false };
    }
    if (!p.challenge.done) {
      let add = 0;
      if (ch.id === 'win-1' && won) add = 1;
      else if (ch.id === 'pick-3') add = stats.pick3 || 0;
      else if (ch.id === 'finish-1-8' && won && (stats.finalCardValue === 1 || stats.finalCardValue === 8)) add = 1;
      else if (ch.id === 'play-3') add = 1;
      p.challenge.progress = Math.min(ch.target, (p.challenge.progress || 0) + add);
      if (p.challenge.progress >= ch.target) {
        p.challenge.done = true;
        awardBadge(p, 'challenge');
      }
    }
    p.updatedAt = Date.now();
  }
  streaksStore.save();
}

function roomView(room, viewerId) {
  const money = moneyView(room);
  const game = room.game ? engine.publicState(room.game, viewerId) : null;
  if (game) game.lastEvent = room.lastEvent || null;
  const winner = room.winnerId ? playerById(room, room.winnerId) : null;
  let bank = null;
  let payoutStatus = null;
  if (viewerId && !String(viewerId).startsWith('g_')) {
    const mine = payouts.mine(viewerId);
    bank = mine.bank ? { bankName: mine.bank.bankName, accountName: mine.bank.accountName, last4: mine.bank.last4 } : null;
    const row = (mine.payouts || []).find((p) => p.gameKey === room.gameKey);
    payoutStatus = row ? row.status : null;
  }
  return {
    code: room.code,
    status: room.status,
    hostId: room.hostId,
    youId: viewerId || null,
    isPrivate: !!room.isPrivate,
    quickMatch: !!room.quickMatch,
    maxPlayers: room.maxPlayers,
    stakeNaira: room.stakeNaira,
    potKobo: money.potKobo,
    housePercent: HOUSE,
    houseKobo: money.houseKobo,
    prizeKobo: room.prizeKobo != null ? room.prizeKobo : money.prizeKobo,
    rules: room.rules,
    rulesLocked: !!room.rulesLocked,
    players: room.players.map((p) => ({
      id: p.id,
      name: p.name,
      isBot: !!p.isBot,
      paid: !!p.paid,
      connected: !!p.connected,
      ready: isReadyNow(p),
      afkBot: !!p.afkBot,
      cardCount: room.game && room.game.hands[p.id] ? room.game.hands[p.id].length : 0,
      lastCard: !!(room.game && room.game.hands[p.id] && room.game.hands[p.id].length === 1 && room.status === 'playing'),
      eliminated: !!(room.game && (room.game.eliminated || []).includes(p.id)),
      isTurn: !!(room.game && room.status === 'playing' && engine.currentPlayerId(room.game) === p.id),
      isHost: room.hostId === p.id,
      timeoutCount: p.timeoutCount || 0,
      joinedAt: p.joinedAt || null,
      winStreak: (!p.isBot && !String(p.id).startsWith('g_') && streaksStore.doc.accounts && streaksStore.doc.accounts[p.id])
        ? streaksStore.doc.accounts[p.id].winStreak : 0,
      topBadge: (!p.isBot && !String(p.id).startsWith('g_') && streaksStore.doc.accounts && streaksStore.doc.accounts[p.id])
        ? topBadgeOf(streaksStore.doc.accounts[p.id]) : null,
      h2h: (() => {
        if (!viewerId || p.isBot || p.id === viewerId) return null;
        const pair = h2hDoc().pairs[h2hPairKey(viewerId, p.id)];
        if (!pair || !(pair.games > 0)) return null;
        return { games: pair.games || 0, myWins: (pair.wins && pair.wins[viewerId]) || 0, theirWins: (pair.wins && pair.wins[p.id]) || 0 };
      })()
    })),
    game,
    feed: Array.isArray(room.feed) ? room.feed.slice(-40) : [],
    fairness: room.status === 'finished' && room.fairCommit ? { commit: room.fairCommit, seed: room.fairSeed || null, deckOrder: room.fairDeckOrder || [] } : null,
    paused: !!room.pausedFor,
    pauseKind: room.pausedFor ? (room.pauseKind || 'reconnect') : null,
    pauseUntil: room.pauseUntil || null,
    pausedForName: room.pausedFor ? ((playerById(room, room.pausedFor) || {}).name || 'A player') : null,
    pauseVote: room.pauseVote ? {
      byId: room.pauseVote.byId,
      byName: room.pauseVote.byName,
      mine: room.pauseVote.byId === viewerId,
      awaitingYou: room.pauseVote.needed.includes(viewerId) && !room.pauseVote.approvals.includes(viewerId),
      approvals: room.pauseVote.approvals.length,
      needed: room.pauseVote.needed.length,
      expiresAt: room.pauseVote.expiresAt
    } : null,
    turnDeadline: room.turnDeadline || null,
    serverNow: Date.now(),
    winnerId: room.winnerId || null,
    winnerName: winner ? winner.name : null,
    voidReason: room.voidReason || null,
    gameKey: room.gameKey,
    payoutStatus,
    bank,
    winningsKobo: viewerId && !String(viewerId).startsWith('g_') ? balanceOf(viewerId) : 0,
    paidFromBalance: !!(viewerId && playerById(room, viewerId) && playerById(room, viewerId).paidFromBalance),
    paidBalanceKobo: viewerId && playerById(room, viewerId) ? (playerById(room, viewerId).balanceStakeKobo || 0) : 0,
    payMode
  };
}

function sendTo(socketRec, msg) {
  try { if (socketRec.ws.readyState === 1) socketRec.ws.send(JSON.stringify(msg)); } catch (e) { /* gone */ }
}
function broadcast(room) {
  const set = sockets.get(room.code);
  if (!set) return;
  for (const rec of set) sendTo(rec, { type: 'room', room: roomView(room, rec.playerId) });
}
function pushFeed(room, kind, text, playerId) {
  if (!Array.isArray(room.feed)) room.feed = [];
  room.feedSeq = (room.feedSeq || 0) + 1;
  const entry = { seq: room.feedSeq, at: Date.now(), kind, playerId: playerId || null, text };
  room.feed.push(entry);
  if (room.feed.length > 40) room.feed = room.feed.slice(-40);
  const set = sockets.get(room.code);
  if (set) for (const rec of set) sendTo(rec, { type: 'feed', entry });
  return entry;
}
const FEED_ANNOUNCE = new Set(['paused','resumed','reclaim','timeout','forfeit','finished','away','pause-declined','kicked']);
function announce(room, kind, text, playerId, opts) {
  room.lastEvent = { kind, text, playerId: playerId || null, at: Date.now() };
  if (!(opts && opts.noFeed) && FEED_ANNOUNCE.has(kind)) pushFeed(room, kind, text, playerId);
  const set = sockets.get(room.code);
  if (set) for (const rec of set) sendTo(rec, { type: 'announce', kind, text, playerId: playerId || null });
}
function fairRng(room) {
  return function () {
    room.fairCounter = (room.fairCounter || 0) + 1;
    const h = crypto.createHmac('sha256', Buffer.from(room.fairSeed, 'hex')).update(String(room.fairCounter)).digest();
    return h.readUInt32BE(0) / 4294967296;
  };
}
function attachFairRng(room) {
  if (!room.game || !room.fairSeed) return;
  Object.defineProperty(room.game, 'rng', { value: fairRng(room), writable: true, enumerable: false, configurable: true });
}
function botDelayFor(room) {
  if (BOT_DELAY_FIXED) return BOT_DELAY_MS;
  const currentId = room.game ? engine.currentPlayerId(room.game) : null;
  const current = currentId ? playerById(room, currentId) : null;
  if (!current || !current.isBot) return BOT_DELAY_MS;
  let lo = 900, hi = 2200;
  try {
    const move = bot.chooseMove(room.game, currentId, () => 0.5);
    if (!move || move.type === 'draw') { lo = 1000; hi = 2000; }
    else {
      const card = (room.game.hands[currentId] || []).find((c) => c.id === move.cardId);
      if (card && [1,2,5,8,14,20].includes(card.value)) { lo = 1400; hi = 2800; }
    }
  } catch (e) {}
  let delay = lo + Math.random() * (hi - lo);
  if (room.game && room.game.turnCount === 0) delay = Math.max(1500, delay);
  return Math.round(delay);
}

// ---- identity ----------------------------------------------------------
function bearerOf(req) {
  const m = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization || ''));
  return m ? m[1] : '';
}
function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch (e) { /* skip */ }
  }
  return out;
}
function accountCandidates(req, token) {
  const seen = [];
  const out = [];
  for (const c of [token, bearerOf(req), cookies(req).whot_session]) {
    if (!c || seen.includes(c)) continue;
    seen.push(c);
    const acct = auth.verifyToken(c);
    if (acct && !out.some((a) => a.accountId === acct.accountId)) out.push(acct);
  }
  return out;
}
function accountOf(req, token) {
  // Try every credential the request carries. A stale Bearer token left in
  // localStorage must not hide a still-valid HttpOnly session cookie.
  const seen = [];
  for (const c of [token, bearerOf(req), cookies(req).whot_session]) {
    if (c && !seen.includes(c)) seen.push(c);
  }
  for (const c of seen) {
    const acct = auth.verifyToken(c);
    if (acct) return acct;
  }
  return null;
}
// The valid session token on this request (for refreshing the cookie), preferring the caller's own.
function validSessionToken(req, token) {
  for (const c of [token, bearerOf(req), cookies(req).whot_session]) {
    if (c && auth.verifyToken(c)) return c;
  }
  return '';
}
// Sliding session: hand back a fresh 180-day token, so an active player is never
// signed out by the token's own expiry. Falls back to the current token.
function renewToken(acct, current) {
  try {
    if (acct && typeof auth.issueToken === 'function') return auth.issueToken(acct.email) || current;
  } catch (e) {}
  return current;
}
function clearSessionCookie() {
  const secure = PUBLIC_URL.startsWith('https://') ? '; Secure' : '';
  return 'whot_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0' + secure;
}
function identity(req, body) {
  const acct = accountOf(req, body && body.token);
  if (acct) {
    const name = displayName(body && body.name) || namesStore.doc.names[acct.accountId] || '';
    return { id: acct.accountId, email: acct.email, name, account: true };
  }
  const guestId = String((body && body.guestId) || cookies(req).whot_guest || '');
  if (/^[A-Za-z0-9_-]{8,64}$/.test(guestId)) {
    return { id: 'g_' + crypto.createHash('sha256').update(guestId).digest('hex').slice(0, 24), email: null, name: displayName(body && body.name) || '', account: false };
  }
  return null;
}
function sessionCookie(token) {
  const secure = PUBLIC_URL.startsWith('https://') ? '; Secure' : '';
  return 'whot_session=' + token + '; HttpOnly; SameSite=Lax; Path=/; Max-Age=15552000' + secure;
}

function guestCookie(guestId, name) {
  const secure = PUBLIC_URL.startsWith('https://') ? '; Secure' : '';
  const out = ['whot_guest=' + encodeURIComponent(guestId) + '; SameSite=Lax; Path=/; Max-Age=15552000' + secure];
  if (name) out.push('whot_name=' + encodeURIComponent(name) + '; SameSite=Lax; Path=/; Max-Age=15552000' + secure);
  return out;
}
const HANDOFFS = new Map();
const HANDOFF_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function handoffCode() {
  let code = '';
  for (let i = 0; i < 6; i++) code += HANDOFF_ALPHABET[crypto.randomInt(HANDOFF_ALPHABET.length)];
  return code;
}
function codeHash(code) { return crypto.createHash('sha256').update(String(code).toUpperCase().trim()).digest('hex'); }

// ---- admin -------------------------------------------------------------
function adminToken() { return String(process.env.KP_ADMIN_TOKEN || '').trim() || null; }
function tokenMatches(given) {
  const secret = adminToken() || '';
  const a = crypto.createHash('sha256').update(secret, 'utf8').digest();
  const b = crypto.createHash('sha256').update(String(given == null ? '' : given), 'utf8').digest();
  return !!secret && crypto.timingSafeEqual(a, b);
}
function adminKey() { return crypto.createHash('sha256').update(adminToken() || '', 'utf8').digest(); }
function adminCookie() {
  const body = Buffer.from(JSON.stringify({ exp: Date.now() + 12 * 60 * 60 * 1000, v: 1, g: (adminTotp.load() || {}).adminGen || 0 })).toString('base64url');
  const sig = crypto.createHmac('sha256', adminKey()).update(body).digest('base64url');
  return body + '.' + sig;
}
function adminOk(req) {
  if (!adminToken()) return false;
  const raw = cookies(req).whot_admin;
  if (!raw || !raw.includes('.')) return false;
  const i = raw.indexOf('.');
  const body = raw.slice(0, i);
  const sig = raw.slice(i + 1);
  const expected = crypto.createHmac('sha256', adminKey()).update(body).digest('base64url');
  const a = Buffer.from(expected);
  const b = Buffer.from(sig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  try { const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); return p.exp > Date.now() && p.g === ((adminTotp.load() || {}).adminGen || 0); } catch (e) { return false; }
}
function adminSetCookie() {
  return 'whot_admin=' + adminCookie() + '; HttpOnly; SameSite=Lax; Path=/; Max-Age=43200' + (PUBLIC_URL.startsWith('https://') ? '; Secure' : '');
}

// ---- rate limits -------------------------------------------------------
const LIMITS = new Map();
const ADMIN_FAILS = new Map();
const BANK_TRIES = new Map();
function allow(key, max, windowMs) {
  const t = Date.now();
  const prev = (LIMITS.get(key) || []).filter((x) => t - x < windowMs);
  if (prev.length >= max) { LIMITS.set(key, prev); return false; }
  prev.push(t);
  LIMITS.set(key, prev);
  return true;
}
function clientIp(req) {
  const sock = String((req.socket && req.socket.remoteAddress) || '').replace(/^::ffff:/, '');
  // Behind Caddy on this box every socket is loopback; only then trust
  // the forwarded address, so rate limits stay per person.
  if (sock === '127.0.0.1' || sock === '::1') {
    const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (/^[0-9a-fA-F.:]{3,45}$/.test(fwd)) return fwd.slice(0, 64);
  }
  return sock.slice(0, 64) || 'unknown';
}

// ---- game flow ---------------------------------------------------------
// Freeze the turn clock and remember how much was left. Kinds:
// 'reconnect' staked pause with a forfeit deadline, 'offline' free
// table freeze while the active player is away, 'vote' agreed pause.
function freezeTurn(room, playerId, kind) {
  room.pausedFor = playerId;
  room.pauseKind = kind;
  room.pauseUntil = kind === 'reconnect' ? Date.now() + RECONNECT_MS : null;
  room.turnRemainingMs = room.turnDeadline
    ? Math.max(1000, room.turnDeadline - Date.now())
    : (room.turnRemainingMs || TURN_MS);
  room.turnDeadline = null;
}
function resumeTurn(room) {
  room.pausedFor = null;
  room.pauseKind = null;
  room.pauseUntil = null;
  room.turnDeadline = Date.now() + (room.turnRemainingMs || TURN_MS);
  room.turnRemainingMs = null;
  room.botDueAt = Date.now() + botDelayFor(room);
}
function setTurnClock(room) {
  if (room.status !== 'playing' || room.pausedFor) return;
  const current = room.game ? playerById(room, engine.currentPlayerId(room.game)) : null;
  if (current && !current.isBot && !current.connected && room.stakeNaira === 0) {
    // Active player is offline on a free table: hold their clock
    // exactly where it is until they reconnect.
    room.turnDeadline = null;
    freezeTurn(room, current.id, 'offline');
    announce(room, 'paused', current.name + ' is offline. Their turn timer is frozen until they reconnect.', current.id);
    return;
  }
  room.turnDeadline = Date.now() + TURN_MS;
  room.botDueAt = Date.now() + botDelayFor(room);
}
function shapeLabel(shape) {
  return { circle: 'Circle', triangle: 'Triangle', cross: 'Cross', square: 'Square', star: 'Star', whot: 'Whot' }[shape] || shape;
}
function cardLabel(card) {
  if (!card) return 'a card';
  return card.shape === 'whot' ? 'Whot 20' : shapeLabel(card.shape) + ' ' + card.value;
}
function eventText(room, ev) {
  const who = (playerById(room, ev.playerId) || {}).name || 'A player';
  switch (ev.kind) {
    case 'play': return who + ' played ' + cardLabel(ev.card);
    case 'hold-on': return 'Hold On! ' + who + ' plays again';
    case 'pick-two': return ev.pendingPick > 2 ? 'Blocked! ' + who + ' played ' + cardLabel(ev.card) + '. Pick ' + ev.pendingPick + ' moves on' : 'Pick Two! ' + who + ' played ' + cardLabel(ev.card);
    case 'pick-three': return 'Pick Three! ' + who + ' played ' + cardLabel(ev.card);
    case 'suspension': {
      const alive = room.players.filter((x) => !x.finished);
      if (alive.length === 2) { const opp = alive.find((x) => x.id !== ev.playerId); return 'Suspension! ' + ((opp || {}).name || 'Opponent') + ' misses a turn. ' + who + ' plays again'; }
      return 'Suspension! ' + who + ' skipped the next player';
    }
    case 'general-market': return 'General Market! ' + who + ' played ' + cardLabel(ev.card) + '. Everyone else draws 1';
    case 'whot-called': return 'Whot! ' + who + ' asks for ' + shapeLabel(ev.calledShape || room.game.calledShape);
    case 'draw': return who + ' drew ' + (ev.count || 1) + ' from the Market';
    case 'reshuffle': return 'The Market was reshuffled';
    case 'last-card': return 'Last card! ' + who + ' has 1 card left';
    case 'check-up': return 'Check up! ' + who + ' wins';
    case 'count-finish': return 'The Market ran out. Lowest hand wins';
    case 'forfeit': return who + ' left the game';
    case 'win': return who + ' wins';
    default: return who + ' moved';
  }
}
function feedLines(room, events) {
  const lines = [];
  const list = events || [];
  for (let i = 0; i < list.length; i++) {
    const ev = list[i];
    const next = list[i + 1];
    if (ev.kind === 'play' && next && next.playerId === ev.playerId && ['hold-on','pick-two','pick-three','suspension','general-market','whot-called','check-up'].includes(next.kind)) {
      lines.push({ kind: next.kind, playerId: ev.playerId, text: eventText(room, next), card: ev.card || next.card || null, count: next.count || null, draws: next.draws || null });
      i++;
    } else {
      lines.push({ kind: ev.kind, playerId: ev.playerId || null, text: eventText(room, ev), card: ev.card || null, count: ev.count || null, draws: ev.draws || null });
    }
  }
  return lines;
}
function applyEvents(room, events) {
  if (!room.stats) room.stats = {};
  for (const ev of events || []) {
    if (ev.playerId) {
      const st = room.stats[ev.playerId] || (room.stats[ev.playerId] = { maxHand: 0, pick3: 0, finalCardValue: null });
      if (ev.kind === 'pick-three') st.pick3 += 1;
      if (ev.card && ev.card.value != null) st.finalCardValue = ev.card.value;
    }
    audit(room, 'event', { eventKind: ev.kind, playerId: ev.playerId || null });
  }
  for (const line of feedLines(room, events)) {
    const entry = pushFeed(room, line.kind, line.text, line.playerId);
    entry.card = line.card ? { shape: line.card.shape, value: line.card.value } : null;
    entry.count = line.count;
    entry.draws = line.draws;
    announce(room, line.kind, line.text, line.playerId, { noFeed: true });
  }
  if (room.game && room.game.hands) {
    for (const pid of Object.keys(room.game.hands)) {
      const st = room.stats[pid] || (room.stats[pid] = { maxHand: 0, pick3: 0, finalCardValue: null });
      st.maxHand = Math.max(st.maxHand, room.game.hands[pid].length);
    }
  }
  if (room.game && room.game.finished && room.status === 'playing') {
    finishRoom(room);
    return;
  }
  setTurnClock(room);
  persistRooms();
  broadcast(room);
}
function doPlay(room, playerId, cardId, calledShape) {
  const out = engine.playCard(room.game, playerId, cardId, calledShape);
  if (!out.ok) return out;
  applyEvents(room, out.events);
  return out;
}
function doDraw(room, playerId) {
  const out = engine.drawCards(room.game, playerId);
  if (!out.ok) return out;
  applyEvents(room, out.events && out.events.length ? out.events : [{ kind: 'draw', playerId }]);
  return out;
}
function doForfeit(room, playerId, why) {
  if (!room.game || room.game.finished) return { ok: false };
  audit(room, 'forfeit', { playerId, why });
  const out = engine.forfeit(room.game, playerId);
  if (room.pausedFor === playerId) { room.pausedFor = null; room.pauseUntil = null; }
  if (out && out.events && out.events.length) applyEvents(room, out.events);
  else applyEvents(room, [{ kind: 'forfeit', playerId }]);
  return out;
}
function startGame(room) {
  room.feed = [];
  room.feedSeq = 0;
  room.fairSeed = crypto.randomBytes(32).toString('hex');
  room.fairCounter = 0;
  room.game = engine.createGame({ playerIds: room.players.map((p) => p.id), rules: room.rules, rng: fairRng(room) });
  attachFairRng(room);
  const dealt = [];
  for (const p of room.players) for (const c of room.game.hands[p.id] || []) dealt.push(cardLabel(c));
  if (room.game.discard[0]) dealt.push(cardLabel(room.game.discard[0]));
  for (const c of room.game.market) dealt.push(cardLabel(c));
  room.fairDeckOrder = dealt;
  room.fairCommit = crypto.createHash('sha256').update(room.fairSeed + ':' + dealt.join(',')).digest('hex');
  room.status = 'playing';
  room.startedAt = Date.now();
  room.voidReason = null;
  room.readyAlertedKey = null;
  room.winnerId = null;
  room.prizeKobo = null;
  room.pausedFor = null;
  room.pauseUntil = null;
  for (const p of room.players) { p.timeoutCount = 0; p.afkBot = false; p.acted = false; }
  for (const p of room.players) {
    if (p.paidFromBalance && (p.balanceStakeRef || p.paymentRef)) {
      ledgerMove(p.id, {
        id: 'consumed:' + (p.balanceStakeRef || p.paymentRef), kind: 'stake-consumed', deltaKobo: 0,
        roomCode: room.code, gameKey: room.gameKey, why: 'Stake locked into the match'
      });
    }
  }
  audit(room, 'start', { players: room.players.map((p) => p.id), stakeNaira: room.stakeNaira, rules: room.rules });
  const first = playerById(room, engine.currentPlayerId(room.game));
  pushFeed(room, 'start', 'Cards dealt. ' + (first ? first.name : 'First player') + ' starts.', first ? first.id : null);
  pushFeed(room, 'fairness', 'Fair shuffle locked. Code ' + room.fairCommit.slice(0, 12), null);
  announce(room, 'start', 'The game has started. Good luck.', null, { noFeed: true });
  if (room.stakeNaira > 0) {
    notifyStakedAlert(room, room.players.filter((p) => !p.isBot), 'started');
  }
  setTurnClock(room);
  persistRooms();
  broadcast(room);
}
function recordLeaderboard(room) {
  if (room.leaderboardRecorded) return;
  const humans = room.players.filter((p) => !p.isBot);
  if (!humans.length) return;
  room.leaderboardRecorded = true;
  const doc = leaderboardStore.doc;
  if (!doc.players || typeof doc.players !== 'object') doc.players = {};
  for (const p of humans) {
    const row = doc.players[p.id] || {
      id: p.id, name: p.name, games: 0, wins: 0, streak: 0, bestStreak: 0, wonKobo: 0, updatedAt: 0
    };
    row.name = p.name;
    row.games += 1;
    if (p.id === room.winnerId) {
      row.wins += 1;
      row.streak += 1;
      row.bestStreak = Math.max(row.bestStreak, row.streak);
      if (room.stakeNaira > 0 && !room.stakeTestMode) row.wonKobo += room.prizeKobo || 0;
    } else {
      row.streak = 0;
    }
    row.updatedAt = Date.now();
    doc.players[p.id] = row;
  }
  leaderboardStore.save();
}
function finishRoom(room) {
  room.status = 'finished';
  voice.onVoiceRoomEnd(room, { sockets, sendTo });
  room.winnerId = room.game.winnerId;
  room.turnDeadline = null;
  room.pauseVote = null;
  room.pausedFor = null;
  room.pauseKind = null;
  room.pauseUntil = null;
  const winner = playerById(room, room.winnerId);
  audit(room, 'finish', { winnerId: room.winnerId, reason: room.game.finishReason });
  if (room.stakeNaira > 0 && winner && !winner.isBot) {
    const potKobo = stakeKobo(room) * paidHumans(room).length;
    const houseKobo = Math.round(potKobo * HOUSE / 100);
    room.potKoboFinal = potKobo;
    room.houseKoboFinal = houseKobo;
    room.prizeKobo = potKobo - houseKobo;
    if (!String(winner.id).startsWith('g_')) {
      // The prize lands in the winner's winnings balance. They can
      // stake from it at once or withdraw it to their bank.
      const entry = ledgerMove(winner.id, {
        id: 'win:' + room.gameKey,
        kind: 'win',
        deltaKobo: room.prizeKobo,
        roomCode: room.code,
        gameKey: room.gameKey,
        name: winner.name,
        email: winner.email || null,
        why: 'Won table ' + room.code
      });
      room.payoutId = null;
      room.prizeToBalance = true;
      audit(room, 'prize-to-balance', { prizeKobo: room.prizeKobo, potKobo, houseKobo, balanceKobo: entry ? entry.balanceAfterKobo : null });
    } else {
      const row = payouts.fromLedger({
        kind: 'prize',
        roomCode: room.code,
        gameKey: room.gameKey,
        playerId: room.players.indexOf(winner) + 1,
        name: winner.name,
        accountId: winner.id,
        email: winner.email || null,
        amountKobo: room.prizeKobo,
        testMode: !!room.stakeTestMode,
        why: 'Whot winner, table ' + room.code
      });
      room.payoutId = row ? row.id : null;
      audit(room, 'prize-queued', { payoutId: room.payoutId, prizeKobo: room.prizeKobo, potKobo, houseKobo });
    }
    sendAdminMail(room).catch(() => {});
  } else {
    room.prizeKobo = 0;
  }
  recordLeaderboard(room);
  recordProfileFinish(room);
  rewardReferrals(room);
  recordHeadToHead(room);
  announce(room, 'finished', winner ? winner.name + ' wins the table.' : 'The match is finished.', room.winnerId);
  persistRooms();
  broadcast(room);
}
function refundBalancePart(room, player, why) {
  if (!player || !player.balanceStakeRef || !(player.balanceStakeKobo > 0)) return null;
  const targetId = player.coveredBy || player.id;
  if (String(targetId).startsWith('g_')) return null;
  const existed = (balanceAccount(targetId).ledger || []).some((e) => e.id === 'refund:' + player.balanceStakeRef);
  const entry = ledgerMove(targetId, {
    id: 'refund:' + player.balanceStakeRef,
    kind: 'refund',
    deltaKobo: player.balanceStakeKobo,
    roomCode: room.code,
    gameKey: room.gameKey,
    name: namesStore.doc.names[targetId] || player.name,
    email: player.coveredBy ? null : (player.email || null),
    fundedPartKobo: player.balanceFundedKobo || player.coveredFundedKobo || 0,
    why
  });
  if (entry && !existed) adjustFunded(targetId, player.balanceFundedKobo || player.coveredFundedKobo || 0);
  audit(room, 'refund-to-balance', { playerId: player.id, reference: player.balanceStakeRef, why, amountKobo: player.balanceStakeKobo, balanceKobo: entry ? entry.balanceAfterKobo : null });
  return entry;
}
function queueRefund(room, player, reference, why, amountKobo) {
  if (!reference) return null;
  if ((String(reference).startsWith('bal_') || String(reference).startsWith('cover_')) && player && !String(player.coveredBy || player.id).startsWith('g_')) {
    const targetId = player.coveredBy || player.id;
    const existed = (balanceAccount(targetId).ledger || []).some((e) => e.id === 'refund:' + reference);
    const entry = ledgerMove(targetId, {
      id: 'refund:' + reference,
      kind: 'refund',
      deltaKobo: amountKobo || player.balanceStakeKobo || stakeKobo(room),
      roomCode: room.code,
      gameKey: room.gameKey,
      name: namesStore.doc.names[targetId] || player.name,
      email: player.coveredBy ? null : (player.email || null),
      fundedPartKobo: player.balanceFundedKobo || player.coveredFundedKobo || 0,
      why
    });
    if (entry && !existed) adjustFunded(targetId, player.balanceFundedKobo || player.coveredFundedKobo || 0);
    audit(room, 'refund-to-balance', { playerId: player.id, reference, why, balanceKobo: entry ? entry.balanceAfterKobo : null });
    return entry;
  }
  // A split stake refunds each part where it came from: winnings
  // part back to the balance, card part back through Paystack.
  const balancePart = player && player.paid ? (player.balanceStakeKobo || 0) : 0;
  if (balancePart > 0 && amountKobo == null) refundBalancePart(room, player, why);
  const cardPart = player && player.cardPaidKobo != null
    ? player.cardPaidKobo : stakeKobo(room) - balancePart;
  const refundKobo = amountKobo != null ? amountKobo : cardPart;
  if (!(refundKobo > 0)) return null;
  const row = payouts.fromLedger({
    kind: 'refund-due',
    roomCode: room.code,
    gameKey: room.gameKey,
    playerId: Math.max(1, room.players.indexOf(player) + 1),
    name: player ? player.name : 'Player',
    accountId: player ? player.id : null,
    email: player ? player.email : null,
    amountKobo: refundKobo,
    reference,
    testMode: !!room.stakeTestMode,
    why
  });
  sendHouseMail('Whot: refund queued · ' + room.code + ' · ' + naira(refundKobo),
    ['Table ' + room.code + ': a refund of ' + naira(refundKobo) + ' is queued.',
     'Player: ' + (player ? player.name : 'Unknown'),
     'Reason: ' + why,
     'Open the Whot desk: ' + PUBLIC_URL + '/admin']).catch(() => {});
  audit(room, 'refund-queued', { playerId: player && player.id, reference, why, payoutId: row && row.id });
  return row;
}

// ---- admin mail --------------------------------------------------------
async function sendMailTo(to, subject, lines) {
  const key = String(process.env.RESEND_API_KEY || '').trim();
  if (!key) {
    adminMailOutbox.push({ to, subject, text: lines.join('\n'), at: Date.now(), test: true });
    return { ok: TEST, test: true };
  }
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: process.env.KP_MAIL_FROM || 'onboarding@resend.dev', to: [to], subject, text: lines.join('\n') })
    });
    return { ok: !!res.ok };
  } catch (e) { return { ok: false }; }
}
function sendHouseMail(subject, lines) { return sendMailTo(ADMIN_EMAIL, subject, lines); }
async function sendAdminMail(room) {
  if (room.adminMailed) return { ok: true, already: true };
  const winner = playerById(room, room.winnerId);
  const subject = 'Whot: staked match finished · ' + room.code + ' · ' + naira(room.prizeKobo);
  const lines = [
    'Table ' + room.code + ' finished.',
    'Stake each: ' + naira(stakeKobo(room)),
    'Players: ' + room.players.map((p) => p.name).join(', '),
    'Winner: ' + (winner ? winner.name : 'Unknown'),
    'Pot: ' + naira(room.potKoboFinal || 0),
    'House cut (' + HOUSE + '%): ' + naira(room.houseKoboFinal || 0),
    'Prize to pay: ' + naira(room.prizeKobo),
    'Open the Whot desk: ' + PUBLIC_URL + '/admin'
  ];
  const key = String(process.env.RESEND_API_KEY || '').trim();
  if (!key) {
    adminMailOutbox.push({ to, subject, text: lines.join('\n'), at: Date.now(), test: true });
    room.adminMail = { to: ADMIN_EMAIL, at: Date.now(), ok: TEST, test: true };
    if (TEST) room.adminMailed = true;
    persistRooms();
    if (!TEST) console.log('Whot winner mail not sent for ' + room.code + ': no RESEND_API_KEY.');
    return { ok: TEST, test: true };
  }
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: process.env.KP_MAIL_FROM || 'onboarding@resend.dev', to: [to], subject, text: lines.join('\n') })
    });
    room.adminMail = { to: ADMIN_EMAIL, at: Date.now(), ok: !!res.ok };
    if (res.ok) room.adminMailed = true;
    persistRooms();
    return { ok: !!res.ok };
  } catch (e) {
    room.adminMail = { to: ADMIN_EMAIL, at: Date.now(), ok: false };
    persistRooms();
    return { ok: false };
  }
}

// ---- payments ----------------------------------------------------------
// Return a reserved winnings part found in the ledger when the room
// record itself is gone, so a split stake can never strand winnings.
function returnStrandedReservation(accountId, roomCode, why, name, email) {
  if (!accountId || String(accountId).startsWith('g_')) return null;
  const acct = balancesStore.doc.accounts && balancesStore.doc.accounts[accountId];
  if (!acct || !Array.isArray(acct.ledger)) return null;
  let returned = null;
  for (const e of acct.ledger) {
    if (e.kind !== 'stake' || e.roomCode !== roomCode || !(e.deltaKobo < 0)) continue;
    const reference = String(e.id || '').replace(/^stake:/, '');
    if (!reference.startsWith('bal_') && !reference.startsWith('cover_')) continue;
    const settled = acct.ledger.some((x) =>
      x.id === 'refund:' + reference || x.id === 'consumed:' + reference);
    if (settled) continue;
    returned = ledgerMove(accountId, {
      id: 'refund:' + reference,
      kind: 'refund',
      deltaKobo: -e.deltaKobo,
      roomCode,
      gameKey: e.gameKey || null,
      name: name || acct.name,
      email: email || acct.email || null,
      fundedPartKobo: e.fundedPartKobo || 0,
      why
    });
    if (returned) adjustFunded(accountId, e.fundedPartKobo || 0);
  }
  return returned;
}
function settlePayment(rec, outcome, via) {
  // One reference settles once. Concurrent witnesses (webhook plus
  // verify plus sweep) must never refund a seat they just paid for.
  if (rec.status === 'paid') return { ok: true, duplicate: true };
  const room = rooms.get(rec.roomCode);
  if (!room) {
    if (outcome.status === 'success') {
      payments.update(rec.reference, { status: 'paid', seat: 'refund-due' }, { kind: 'settled-refund', via });
      returnStrandedReservation(rec.accountId, rec.roomCode,
        'Table record no longer exists, winnings part returned', null, rec.email);
      payouts.fromLedger({
        kind: 'refund-due', roomCode: rec.roomCode, playerId: 1, name: 'Player',
        accountId: rec.accountId, email: rec.email, amountKobo: rec.amountKobo,
        reference: rec.reference, testMode: false, why: 'Payment for a table record that no longer exists'
      });
      sendHouseMail('Whot: refund queued · ' + rec.roomCode + ' · ' + naira(rec.amountKobo),
        ['A payment landed for a table record that no longer exists.',
         'Refund of ' + naira(rec.amountKobo) + ' is queued.',
         'Open the Whot desk: ' + PUBLIC_URL + '/admin']).catch(() => {});
      return { ok: true, refundQueued: true };
    }
    return { ok: false, error: 'unknown-room' };
  }
  const player = playerById(room, rec.accountId);
  if (player && player.paid && player.paymentRef === rec.reference) {
    payments.update(rec.reference, { status: 'paid', seat: 'held' }, { kind: 'settled', via });
    return { ok: true, duplicate: true };
  }
  const amountOk = Number(outcome.amountKobo) === Number(rec.amountKobo) && String(outcome.currency || 'NGN').toUpperCase() === 'NGN';
  if (outcome.status !== 'success') {
    const terminal = ['failed', 'abandoned', 'reversed'].includes(String(outcome.status || ''));
    if (!terminal) {
      // Bank transfers sit at ongoing or pending before they land.
      // Keep the record pending so verify and the sweep ask again.
      payments.touch(rec.reference);
      audit(room, 'payment-pending', { reference: rec.reference, playerId: rec.accountId, via, status: outcome.status });
      persistRooms();
      return { ok: false, error: 'pending', status: outcome.status };
    }
    payments.update(rec.reference, { status: 'failed' }, { kind: 'rejected', via, status: outcome.status });
    if (player && !player.paid) {
      refundBalancePart(room, player, 'Card payment did not go through, winnings part returned');
      player.balanceStakeKobo = 0;
      player.balanceStakeRef = null;
    }
    audit(room, 'payment-rejected', { reference: rec.reference, playerId: rec.accountId, via });
    persistRooms();
    return { ok: false, error: 'rejected' };
  }
  if (amountOk && player && player.paid && player.coveredBy && !String(player.id).startsWith('g_')) {
    const payerSeat = playerById(room, player.coveredBy);
    const payerName = (namesStore.doc.names && namesStore.doc.names[player.coveredBy]) || (payerSeat && payerSeat.name) || 'another player';
    const why = 'Seat already paid by ' + payerName + ', your payment added to your wallet';
    const ledgerId = 'seat-dup-wallet:' + rec.reference;
    const existed = (balanceAccount(player.id).ledger || []).some((e) => e.id === ledgerId);
    const entry = ledgerMove(player.id, {
      id: ledgerId,
      kind: 'fund',
      deltaKobo: rec.amountKobo,
      roomCode: room.code,
      gameKey: room.gameKey,
      name: player.name,
      email: player.email || rec.email || null,
      otherName: payerName,
      fundedPartKobo: rec.amountKobo,
      why
    });
    if (entry && !existed) adjustFunded(player.id, rec.amountKobo);
    payments.update(rec.reference, { status: 'paid', seat: 'credited-wallet' }, { kind: 'settled-to-wallet', via });
    audit(room, 'payment-to-wallet', { reference: rec.reference, playerId: player.id, coveredBy: player.coveredBy, amountKobo: rec.amountKobo, via });
    persistRooms();
    broadcast(room);
    return { ok: true, creditedToWallet: true, balanceKobo: balanceOf(player.id) };
  }
  if (!amountOk || !player || room.status !== 'lobby' || player.paid) {
    payments.update(rec.reference, { status: 'paid', seat: 'refund-due' }, { kind: 'settled-refund', via });
    if (player && !player.paid) {
      // Any refund reason (mismatch, left, started) returns the
      // reserved winnings part too, never stranding it on the seat.
      refundBalancePart(room, player, 'Stake payment sent to refund, winnings part returned');
      player.balanceStakeKobo = 0;
      player.balanceStakeRef = null;
    } else if (!player) {
      returnStrandedReservation(rec.accountId, rec.roomCode,
        'Paid after leaving the table, winnings part returned', null, rec.email);
    }
    queueRefund(room, player || { id: rec.accountId, name: 'Player', email: rec.email }, rec.reference,
      !amountOk ? 'Paid amount did not match the stake'
        : !player ? 'Paid after leaving the table'
        : player.paid ? 'Second payment for one seat' : 'Paid after the match started',
      rec.amountKobo);
    persistRooms();
    broadcast(room);
    return { ok: true, refundQueued: true };
  }
  player.paid = true;
  player.paymentRef = rec.reference;
  player.cardPaidKobo = Number(rec.amountKobo) || 0;
  player.paidFromBalance = (player.balanceStakeKobo || 0) > 0;
  player.ready = !!player.connected;
  player.readyAt = player.ready ? Date.now() : 0;
  room.rulesLocked = true;
  if (paidHumans(room).length === 1) room.stakeTestMode = payMode === 'test';
  audit(room, 'payment', { reference: rec.reference, playerId: player.id, via, amountKobo: rec.amountKobo, balanceKobo: player.balanceStakeKobo || 0 });
  // Room first, payment record second: a crash between the two is
  // healed by the same-reference guard above, never by a refund.
  persistRooms();
  payments.update(rec.reference, { status: 'paid', seat: 'held' }, { kind: 'settled', via });
  announce(room, 'paid', player.name + ' has paid the stake.', player.id);
  maybeAutoStart(room);
  broadcast(room);
  return { ok: true, paid: true };
}
function settleFund(rec, outcome, via) {
  if (rec.status === 'paid') return { ok: true, duplicate: true };
  if (outcome.status !== 'success') {
    const terminal = ['failed', 'abandoned', 'reversed'].includes(String(outcome.status || ''));
    if (!terminal) { payments.touch(rec.reference); return { ok: false, error: 'pending', status: outcome.status }; }
    payments.update(rec.reference, { status: 'failed' }, { kind: 'rejected', via, status: outcome.status });
    return { ok: false, error: 'rejected', status: 'failed' };
  }
  const amountOk = Number(outcome.amountKobo) === Number(rec.amountKobo) && String(outcome.currency || 'NGN').toUpperCase() === 'NGN';
  if (!amountOk || !rec.accountId || String(rec.accountId).startsWith('g_')) {
    payments.update(rec.reference, { status: 'paid', seat: 'refund-due' }, { kind: 'settled-refund', via });
    payouts.fromLedger({ kind: 'refund-due', roomCode: 'WALLET', gameKey: 'fund-refund-' + rec.reference, playerId: 1,
      name: namesStore.doc.names[rec.accountId] || 'Player', accountId: rec.accountId, email: rec.email,
      amountKobo: rec.amountKobo, reference: rec.reference, testMode: payMode === 'test', why: 'Funded money refund: amount did not match' });
    return { ok: true, refundQueued: true };
  }
  const existed = (balanceAccount(rec.accountId).ledger || []).some((e) => e.id === 'fund:' + rec.reference);
  const entry = ledgerMove(rec.accountId, { id: 'fund:' + rec.reference, kind: 'fund', deltaKobo: rec.amountKobo,
    roomCode: 'WALLET', email: rec.email, why: 'Wallet top-up' });
  if (entry && !existed) adjustFunded(rec.accountId, rec.amountKobo);
  payments.update(rec.reference, { status: 'paid', seat: 'held' }, { kind: 'settled', via });
  if (entry && !existed) {
    notifyTopup({ accountId: rec.accountId, email: rec.email, amountKobo: rec.amountKobo, method: 'card',
      reference: rec.reference, balanceKobo: balanceOf(rec.accountId), at: Date.now() });
  }
  return { ok: true, paid: true, balanceKobo: balanceOf(rec.accountId) };
}
async function confirmReference(reference, via) {
  const rec = payments.get(reference);
  if (!rec) return { ok: false, error: 'unknown' };
  if (rec.status === 'paid') return { ok: true, duplicate: true };
  if (!paystack.enabled) return { ok: false, error: 'not-set-up' };
  payments.touch(reference);
  const v = await paystack.verify(reference);
  if (!v.ok) return { ok: false, error: 'verify' };
  return rec.purpose === 'fund' ? settleFund(rec, v, via) : settlePayment(rec, v, via);
}
// The player chooses how to pay a stake: winnings, winnings plus the
// rest by card, or the full stake by card. Nothing is debited until
// they choose. Reserving debits the winnings part in one synchronous
// check-and-write under the balance lock, so one balance can never be
// spent twice. If the card part fails, the winnings part goes back.
function reserveBalanceStake(room, player) {
  if (!player || player.isBot || String(player.id).startsWith('g_')) return null;
  if (room.stakeNaira <= 0 || player.paid || room.status !== 'lobby') return null;
  if (player.balanceStakeRef && player.balanceStakeKobo > 0) {
    return {
      reference: player.balanceStakeRef,
      amountKobo: player.balanceStakeKobo,
      restKobo: stakeKobo(room) - player.balanceStakeKobo,
      balanceKobo: balanceOf(player.id),
      paid: false,
      alreadyReserved: true
    };
  }
  const amountKobo = Math.min(balanceOf(player.id), stakeKobo(room));
  if (!(amountKobo > 0)) return null;
  const reference = 'bal_' + crypto.randomBytes(8).toString('hex');
  const fundedPart = spendFundedFirst(player.id, amountKobo);
  const entry = ledgerMove(player.id, {
    id: 'stake:' + reference,
    kind: 'stake',
    deltaKobo: -amountKobo,
    roomCode: room.code,
    gameKey: room.gameKey,
    name: player.name,
    email: player.email || null,
    fundedPartKobo: fundedPart,
    why: 'Stake for table ' + room.code
  });
  if (!entry) return null;
  adjustFunded(player.id, -fundedPart);
  player.balanceFundedKobo = fundedPart;
  player.balanceStakeKobo = amountKobo;
  player.balanceStakeRef = reference;
  const restKobo = stakeKobo(room) - amountKobo;
  if (restKobo === 0) {
    room.rulesLocked = true;
    player.paid = true;
    player.paidFromBalance = true;
    player.paymentRef = reference;
    player.ready = !!player.connected;
    player.readyAt = player.ready ? Date.now() : 0;
    if (paidHumans(room).length === 1) room.stakeTestMode = payMode === 'test';
    announce(room, 'paid', player.name + ' has paid the stake from winnings.', player.id);
  }
  if (restKobo === 0) maybeAutoStart(room);
  audit(room, 'stake-from-balance', { playerId: player.id, reference, amountKobo, restKobo, balanceKobo: entry.balanceAfterKobo });
  persistRooms();
  broadcast(room);
  return { reference, amountKobo, restKobo, balanceKobo: entry.balanceAfterKobo, paid: restKobo === 0 };
}
function releaseBalanceStake(room, player, why) {
  if (!player || player.paid) return;
  refundBalancePart(room, player, why || 'Winnings part returned');
  player.balanceStakeKobo = 0;
  player.balanceStakeRef = null;
  persistRooms();
}
async function initializePayment(room, who, useBalance) {
  const player = playerById(room, who.id);
  if (!player) return { status: 403, body: { ok: false, error: 'player', message: 'You are not at this table.' } };
  if (room.stakeNaira <= 0) return { status: 400, body: { ok: false, error: 'free', message: 'This is a free table. No stake to pay.' } };
  if (player.paid) return { status: 200, body: { ok: true, alreadyPaid: true, room: roomView(room, who.id) } };
  if (room.status !== 'lobby') return { status: 400, body: { ok: false, error: 'state', message: 'This match has already started.' } };

  // A card payment already open for this seat is finished or fails
  // first; a second choice never debits the balance again.
  if (payMode === 'redirect') {
    const existing = payments.findPending(room.code, who.id);
    if (existing && existing.authorizationUrl) {
      if (Date.now() - existing.createdAt > 20000) {
        await confirmReference(existing.reference, 'reopen');
        const fresh = payments.get(existing.reference);
        if (fresh && fresh.status === 'paid') {
          return { status: 200, body: { ok: true, alreadyPaid: true, room: roomView(room, who.id) } };
        }
        if (player.paid) return { status: 200, body: { ok: true, alreadyPaid: true, room: roomView(room, who.id) } };
        if (fresh && fresh.status === 'pending' && Date.now() - existing.createdAt < 20 * 60 * 1000) {
          return { status: 200, body: { ok: true, reference: existing.reference, authorizationUrl: existing.authorizationUrl } };
        }
        if (fresh && fresh.status === 'pending') {
          payments.update(existing.reference, { status: 'failed' }, { kind: 'replaced', via: 'reopen' });
          releaseBalanceStake(room, player, 'Old card payment replaced, winnings part returned');
        }
      } else {
        return { status: 200, body: { ok: true, reference: existing.reference, authorizationUrl: existing.authorizationUrl } };
      }
    }
  }

  if (!useBalance && player.balanceStakeRef && !player.paid) {
    // Pay full by card never charges the winnings too: a stranded
    // reservation with no open checkout goes back first.
    releaseBalanceStake(room, player, 'Paying full by card, winnings part returned');
  }
  let reserved = null;
  if (useBalance) {
    reserved = await withBalanceLock(() => reserveBalanceStake(room, player));
    if (!reserved) {
      const bal = balanceOf(player.id);
      return { status: 400, body: { ok: false, error: 'balance', balanceKobo: bal,
        message: bal > 0
          ? 'Your balance is ' + naira(bal) + ', but it could not be used for this seat. Refresh the table and try again.'
          : 'Your balance is empty. Pay the full stake by card.',
        room: roomView(room, who.id) } };
    }
    if (reserved.paid) {
      return { status: 200, body: {
        ok: true, paidFromBalance: true, reference: reserved.reference,
        balanceKobo: reserved.balanceKobo,
        message: 'Paid from your balance. Balance left: ' + naira(reserved.balanceKobo) + '.',
        room: roomView(room, who.id)
      } };
    }
  }
  const restKobo = reserved ? reserved.restKobo : stakeKobo(room);
  if (payMode === 'off') {
    if (reserved) releaseBalanceStake(room, player, 'Card payments are not set up, winnings part returned');
    return { status: 503, body: { ok: false, error: 'not-set-up', message: 'Payments are not set up on this host yet.' } };
  }
  if (payMode === 'test') {
    const out = await payProvider.paySeat({ amount: restKobo / 100, roomCode: room.code, playerId: who.id });
    if (!out.ok) {
      if (reserved) releaseBalanceStake(room, player, 'Test payment did not confirm, winnings part returned');
      return { status: 502, body: { ok: false, error: 'test', message: 'Test payment did not confirm.' } };
    }
    const rec = payments.create({
      reference: out.ref, roomCode: room.code, playerId: room.players.indexOf(player) + 1,
      accountId: who.id, email: who.email, amountKobo: restKobo, via: 'test'
    });
    settlePayment(rec, { status: 'success', amountKobo: restKobo, currency: 'NGN' }, 'test');
    return { status: 200, body: {
      ok: true, testMode: true, reference: out.ref,
      paidFromBalance: !!reserved,
      balanceKobo: balanceOf(who.id),
      message: reserved
        ? 'Paid ' + naira(reserved.amountKobo) + ' from your winnings and ' + naira(restKobo) + ' by card. Balance left: ' + naira(balanceOf(who.id)) + '.'
        : undefined,
      room: roomView(room, who.id)
    } };
  }
  const reference = 'whot' + Date.now().toString(36) + crypto.randomBytes(6).toString('hex');
  const init = await paystack.initialize({
    email: who.email,
    amountKobo: restKobo,
    reference,
    callbackUrl: PUBLIC_URL + '/r/' + room.code,
    metadata: { product: 'whot', code: room.code, playerId: who.id, balanceKobo: reserved ? reserved.amountKobo : 0 }
  });
  if (!init.ok) {
    if (reserved) releaseBalanceStake(room, player, 'Card payment could not open, winnings part returned');
    return { status: 502, body: { ok: false, error: 'initialize', message: init.message || 'Paystack could not open the payment.' } };
  }
  payments.create({
    reference, roomCode: room.code, playerId: room.players.indexOf(player) + 1,
    accountId: who.id, email: who.email, amountKobo: restKobo,
    authorizationUrl: init.authorizationUrl
  });
  room.rulesLocked = true;
  audit(room, 'payment-opened', { reference, playerId: who.id, amountKobo: restKobo, balanceKobo: reserved ? reserved.amountKobo : 0 });
  persistRooms();
  broadcast(room);
  return { status: 200, body: {
    ok: true, reference, authorizationUrl: init.authorizationUrl,
    paidFromBalance: !!reserved,
    message: reserved
      ? 'Using ' + naira(reserved.amountKobo) + ' from your winnings. Pay the remaining ' + naira(restKobo) + ' by card.'
      : undefined
  } };
}

// ---- room lifecycle ----------------------------------------------------
function createRoom(who, body) {
  const ban = adminOps.isBanned(who.id);
  if (ban) return { status: 403, body: { ok: false, error: 'banned', message: 'Your account is suspended and cannot create tables.' } };
  const stakeNaira = Math.round(Number(body.stakeNaira) || 0);
  if (stakeNaira !== 0 && (stakeNaira < MIN_STAKE_NAIRA || stakeNaira > MAX_STAKE_NAIRA)) {
    return { status: 400, body: { ok: false, error: 'stake', message: 'Stake must be free, or between ₦100 and ₦50,000.' } };
  }
  if (stakeNaira > 0 && !who.account) {
    return { status: 401, body: { ok: false, error: 'auth', message: 'Sign in with your email to open a staked table.' } };
  }
  if (!who.name) return { status: 400, body: { ok: false, error: 'name', message: 'Enter a display name (2 to 40 characters).' } };
  const maxPlayers = Math.min(6, Math.max(2, Math.round(Number(body.maxPlayers) || 2)));
  const room = {
    code: newCode(),
    hostId: who.id,
    status: 'lobby',
    isPrivate: !!body.isPrivate,
    quickMatch: !!body.quickMatch,
    maxPlayers,
    stakeNaira,
    rules: engine.normalizeRules(body.rules || {}),
    rulesLocked: false,
    players: [{ id: who.id, name: who.name, email: who.email || null, isBot: false, paid: false, connected: false, ready: false, readyAt: 0, acted: false, afkBot: false, timeoutCount: 0, joinedAt: Date.now() }],
    game: null,
    gameKey: null,
    winnerId: null,
    prizeKobo: null,
    pausedFor: null,
    pauseUntil: null,
    turnDeadline: null,
    turnRemainingMs: null,
    lastEvent: null,
    feed: [],
    feedSeq: 0,
    audit: [],
    createdAt: Date.now(),
    adminMailed: false
  };
  room.gameKey = room.code + '-' + crypto.randomBytes(4).toString('hex');
  rooms.set(room.code, room);
  audit(room, 'created', { hostId: who.id, stakeNaira, maxPlayers, rules: room.rules });
  persistRooms();
  return { status: 200, body: {
    ok: true,
    paidFromBalance: false,
    balanceKobo: balanceOf(who.id),
    room: roomView(room, who.id)
  }, room };
}
function joinRoom(room, who) {
  const ban = adminOps.isBanned(who.id);
  if (ban) return { status: 403, body: { ok: false, error: 'banned', message: 'Your account is suspended and cannot join tables.' } };
  if (!who.name) return { status: 400, body: { ok: false, error: 'name', message: 'Enter a display name (2 to 40 characters).' } };
  const seated = playerById(room, who.id);
  if (seated) {
    seated.name = who.name;
    if (who.email) seated.email = who.email;
    persistRooms();
    return { status: 200, body: { ok: true, room: roomView(room, who.id) } };
  }
  if (room.status !== 'lobby') return { status: 400, body: { ok: false, error: 'state', message: 'This match has already started.' } };
  if (room.players.length >= room.maxPlayers) return { status: 400, body: { ok: false, error: 'full', message: 'This table is full.' } };
  if (room.stakeNaira > 0 && !who.account) {
    return { status: 401, body: { ok: false, error: 'auth', message: 'Sign in with your email to join a staked table.' } };
  }
  const seat = { id: who.id, name: who.name, email: who.email || null, isBot: false, paid: false, connected: false, ready: false, readyAt: 0, acted: false, afkBot: false, timeoutCount: 0, joinedAt: Date.now() };
  room.players.push(seat);
  audit(room, 'joined', { playerId: who.id });
  persistRooms();
  broadcast(room);
  return { status: 200, body: {
    ok: true,
    paidFromBalance: false,
    balanceKobo: balanceOf(who.id),
    room: roomView(room, who.id)
  } };
}
function leaveRoom(room, playerId, explicit) {
  const player = playerById(room, playerId);
  if (!player) return { ok: false, message: 'You are not at this table.' };
  if (room.status === 'lobby') {
    if (player.paid && player.paymentRef) queueRefund(room, player, player.paymentRef, 'Left before the match started');
    else releaseBalanceStake(room, player, 'Left before the match started, winnings part returned');
    room.players = room.players.filter((p) => p.id !== playerId);
    audit(room, 'left-lobby', { playerId, explicit: !!explicit });
    if (!room.players.some((p) => !p.isBot)) {
      for (const p of room.players) {
        if (p.paid && p.paymentRef) queueRefund(room, p, p.paymentRef, 'Table closed before the match started');
        else releaseBalanceStake(room, p, 'Table closed before the match started, winnings part returned');
      }
      room.status = 'cancelled';
    } else if (room.hostId === playerId) {
      room.hostId = room.players.find((p) => !p.isBot).id;
    }
    persistRooms();
    broadcast(room);
    return { ok: true };
  }
  if (room.status === 'playing') {
    if (room.stakeNaira > 0) {
      doForfeit(room, playerId, 'left-staked-match');
      return { ok: true, forfeited: true };
    }
    player.connected = false;
    player.disconnectedAt = Date.now();
    announce(room, 'away', player.name + ' stepped away. The seat stays theirs.', playerId);
    setTurnClock(room);
    persistRooms();
    broadcast(room);
    return { ok: true };
  }
  return { ok: true };
}
function isReadyNow(p, now) {
  if (!p || p.isBot) return true;
  if (!p.paid || !p.connected || !p.ready) return false;
  if (p.readyAt && (now || Date.now()) - p.readyAt > READY_FRESH_MS) return false;
  return true;
}
function notifyStakedAlert(room, targets, kind) {
  const now = Date.now();
  const list = (targets || []).filter((p) => p && !p.isBot);
  if (!list.length) return;
  if (kind === 'started') {
    for (const p of list) {
      presenceSend(p.id, {
        type: 'staked_started',
        code: room.code,
        stakeNaira: room.stakeNaira,
        message: 'Table ' + room.code + ' (' + naira(stakeKobo(room)) + ') has started. Your cards are dealt.'
      });
      pushEvent(p.id, 'started:' + (room.gameKey || room.code) + ':' + p.id, {
        title: 'Your table has started',
        body: 'Table ' + room.code + ' (' + naira(stakeKobo(room)) + ') has started. Your cards are dealt.',
        url: '/r/' + room.code,
        tag: 'whot-table-' + room.code
      });
    }
    return;
  }
  const names = list.map((p) => p.name).join(', ');
  const alertKey = room.gameKey + ':' + list.map((p) => p.id).sort().join(',');
  if (room.readyAlertedKey !== alertKey) {
    room.readyAlertedKey = alertKey;
    announce(room, 'ready-check', 'Everyone has paid. Waiting for ' + names + ' to be at the table and tap Ready.', null);
  }
  for (const p of list) {
    if (p.readyNotifiedAt && now - p.readyNotifiedAt < 2 * 60 * 1000) continue;
    p.readyNotifiedAt = now;
    pushEvent(p.id, 'ready:' + alertKey + ':' + p.id + ':' + now, {
      title: 'Everyone has paid',
      body: 'Everyone has paid on table ' + room.code + '. Open it and tap Ready.',
      url: '/r/' + room.code,
      tag: 'whot-table-' + room.code
    });
    presenceSend(p.id, {
      type: 'staked_ready',
      code: room.code,
      stakeNaira: room.stakeNaira,
      message: 'Everyone has paid on table ' + room.code + '. Open the table and tap Ready to start.'
    });
    if (p.email) {
      sendMailTo(
        p.email,
        'Whot: Everyone has paid · Table ' + room.code,
        [
          'Everyone has paid the ' + naira(stakeKobo(room)) + ' stake on table ' + room.code + '.',
          'The match will not start without you. Open the table and tap "I\'m ready" when you are back:',
          PUBLIC_URL + '/r/' + room.code
        ]
      ).catch(() => {});
    }
  }
}
function voidStakedRoom(room, reasonText, auditWhy, actorId) {
  if (!room || room.status !== 'playing' || !room.game || room.game.finished) return;
  room.status = 'cancelled';
  room.voidReason = reasonText;
  room.game.finished = true;
  room.game.finishReason = 'voided';
  room.game.winnerId = null;
  room.winnerId = null;
  room.prizeKobo = 0;
  room.turnDeadline = null;
  room.pauseVote = null;
  room.pausedFor = null;
  room.pauseKind = null;
  room.pauseUntil = null;
  for (const p of room.players) {
    if (p.isBot) continue;
    if (p.paid && p.paymentRef) queueRefund(room, p, p.paymentRef, reasonText);
    else releaseBalanceStake(room, p, reasonText);
  }
  audit(room, 'voided', { why: auditWhy, playerId: actorId || null });
  announce(room, 'voided', reasonText, actorId || null);
  persistRooms();
  broadcast(room);
}
function maybeAutoStart(room) {
  if (room.status !== 'lobby' || room.stakeNaira <= 0) return;
  if (room.players.length < 2 || room.players.length < room.maxPlayers) return;
  if (room.players.some((p) => p.isBot || !p.paid)) return;
  const now = Date.now();
  const notReady = room.players.filter((p) => !isReadyNow(p, now));
  if (notReady.length) {
    let changed = false;
    for (const p of notReady) {
      if (p.ready && !isReadyNow(p, now)) { p.ready = false; p.readyAt = 0; changed = true; }
    }
    notifyStakedAlert(room, notReady, 'ready');
    if (changed) { persistRooms(); broadcast(room); }
    return;
  }
  announce(room, 'starting', 'Everyone is paid and ready. Game starting now.', null);
  startGame(room);
}
function tryStart(room, playerId) {
  if (room.hostId !== playerId) return { ok: false, message: 'Only the host can start the game.' };
  if (room.status !== 'lobby') return { ok: false, message: 'This match has already started.' };
  if (room.players.length < 2) return { ok: false, message: 'You need at least 2 players. Invite a friend or add a bot.' };
  if (room.stakeNaira > 0) {
    if (room.players.some((p) => p.isBot)) return { ok: false, message: 'Bots cannot sit at a staked table.' };
    const unpaid = room.players.filter((p) => !p.paid);
    if (unpaid.length) return { ok: false, message: 'Waiting for payment from: ' + unpaid.map((p) => p.name).join(', ') + '.' };
    const away = room.players.filter((p) => !p.connected);
    if (away.length) {
      notifyStakedAlert(room, away, 'ready');
      return { ok: false, message: 'Waiting for: ' + away.map((p) => p.name).join(', ') + ' to reconnect and confirm Ready.' };
    }
    const host = playerById(room, playerId);
    if (host && host.connected && host.paid) { host.ready = true; host.readyAt = Date.now(); }
    const now = Date.now();
    const notReady = room.players.filter((p) => !isReadyNow(p, now));
    if (notReady.length) {
      for (const p of notReady) { if (p.ready && !isReadyNow(p, now)) { p.ready = false; p.readyAt = 0; } }
      notifyStakedAlert(room, notReady, 'ready');
      persistRooms();
      broadcast(room);
      return { ok: false, message: 'Waiting for: ' + notReady.map((p) => p.name).join(', ') + ' to confirm Ready.' };
    }
  }
  startGame(room);
  return { ok: true };
}
function rematch(room, playerId) {
  if (room.hostId !== playerId) return { ok: false, message: 'Only the host can set up a rematch.' };
  if (room.status !== 'finished' && room.status !== 'cancelled') return { ok: false, message: 'Finish this match first.' };
  room.status = 'lobby';
  room.game = null;
  room.feed = [];
  room.feedSeq = 0;
  room.fairSeed = null;
  room.fairCommit = null;
  room.fairDeckOrder = null;
  room.winnerId = null;
  room.prizeKobo = null;
  room.potKoboFinal = null;
  room.houseKoboFinal = null;
  room.payoutId = null;
  room.rulesLocked = false;
  room.adminMailed = false;
  room.adminMail = null;
  room.leaderboardRecorded = false;
  room.h2hRecorded = false;
  room.pausedFor = null;
  room.pauseKind = null;
  room.pauseUntil = null;
  room.pauseVote = null;
  room.testClaimed = false;
  room.testPaid = false;
  room.prizeToBalance = false;
  room.stakeTestMode = false;
  room.createdAt = Date.now();
  room.gameKey = room.code + '-' + crypto.randomBytes(4).toString('hex');
  room.readyAlertedKey = null;
  room.startedAt = null;
  room.voidReason = null;
  for (const p of room.players) { p.paid = false; p.paymentRef = null; p.paidFromBalance = false; p.balanceStakeKobo = 0; p.balanceStakeRef = null; p.balanceFundedKobo = 0; p.coveredBy = null; p.coveredRef = null; p.coveredFundedKobo = 0; p.cardPaidKobo = null; p.ready = false; p.readyAt = 0; p.readyNotifiedAt = 0; p.acted = false; p.afkBot = false; p.timeoutCount = 0; }
  audit(room, 'rematch', { hostId: playerId });
  announce(room, 'rematch', 'Rematch table is open. ' + (room.stakeNaira > 0 ? 'Pay the stake to play again.' : 'The host can start when ready.'), null);
  persistRooms();
  broadcast(room);
  return { ok: true };
}

// Crash windows between the balance store, the room store and the
// payout queue are healed at boot from the ledger, which is written
// first and carries unique ids.
function reconcileBalances() {
  const doc = balancesStore.doc;
  if (!doc.accounts) doc.accounts = {};
  if (!doc.movedPayouts) doc.movedPayouts = {};
  if (!doc.withdrawals) doc.withdrawals = {};
  let changed = false;
  for (const acct of Object.values(doc.accounts)) {
    for (const entry of acct.ledger || []) {
      if (entry.kind === 'move-prize' && entry.id.startsWith('move:')) {
        const payoutId = entry.id.slice(5);
        if (!doc.movedPayouts[payoutId]) {
          doc.movedPayouts[payoutId] = { accountId: acct.accountId, amountKobo: entry.deltaKobo, at: entry.at, reconciled: true };
          changed = true;
        }
      }
      if (entry.kind === 'withdraw' && entry.id.startsWith('withdraw:')) {
        const withdrawalId = entry.id.slice(9);
        if (!doc.withdrawals[withdrawalId]) {
          const row = payouts.fromLedger({
            kind: 'prize', roomCode: 'WALLET', gameKey: 'withdraw-' + withdrawalId,
            playerId: 1, name: acct.name || 'Player', accountId: acct.accountId,
            email: acct.email || null, amountKobo: -entry.deltaKobo,
            testMode: payMode === 'test', why: 'Whot winnings withdrawal'
          });
          doc.withdrawals[withdrawalId] = {
            id: withdrawalId, accountId: acct.accountId, amountKobo: -entry.deltaKobo,
            payoutId: row ? row.id : null, status: 'queued', at: entry.at, reconciled: true
          };
          changed = true;
        }
      }
      if (entry.kind === 'stake' && (entry.id.startsWith('stake:bal_') || entry.id.startsWith('stake:cover_'))) {
        const reference = entry.id.slice(6);
        if ((acct.ledger || []).some((e) => e.id === 'consumed:' + reference)) continue;
        const room = entry.roomCode ? rooms.get(entry.roomCode) : null;
        const seat = room ? playerById(room, acct.accountId) : null;
        const seated = !!(seat && (seat.balanceStakeRef === reference || (seat.paid && seat.paymentRef === reference)));
        const consumed = !!(room && (room.status === 'playing' || room.status === 'finished') && seat && seat.paid);
        if (!seated && !consumed) {
          const back = ledgerMove(acct.accountId, {
            id: 'refund:' + reference, kind: 'refund', deltaKobo: -entry.deltaKobo,
            roomCode: entry.roomCode, gameKey: entry.gameKey, fundedPartKobo: entry.fundedPartKobo || 0,
            why: 'Stake refunded: the seat never landed'
          });
          if (back) adjustFunded(acct.accountId, entry.fundedPartKobo || 0);
        }
      }
    }
  }
  // A finished game whose room never flipped to finished still pays.
  for (const room of rooms.values()) {
    if (room.status === 'playing' && room.game && room.game.finished) finishRoom(room);
  }
  if (changed) balancesStore.save();
}
reconcileBalances();
setInterval(() => { try { reconcileBalances(); } catch (e) {} }, 5 * 60 * 1000);
watchWithdrawals();
const wdWatchTimer = setInterval(watchWithdrawals, 5000);
if (wdWatchTimer.unref) wdWatchTimer.unref();
setInterval(() => { try { for (const r of rooms.values()) maybeAutoStart(r); } catch (e) {} }, 10000);

// ---- HTTP --------------------------------------------------------------
function readRaw(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let n = 0;
    req.on('data', (c) => {
      n += c.length;
      if (n > limit) { reject(new Error('too-big')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req) {
  const raw = await readRaw(req, 32 * 1024);
  if (!raw.length) return {};
  return JSON.parse(raw.toString('utf8'));
}
function json(res, status, body, extra) {
  res.writeHead(status, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  }, extra || {}));
  res.end(JSON.stringify(body));
}
function contentType(file) {
  if (file.endsWith('.css')) return 'text/css; charset=utf-8';
  if (file.endsWith('.js')) return 'text/javascript; charset=utf-8';
  if (file.endsWith('.woff2')) return 'font/woff2';
  if (file.endsWith('.woff')) return 'font/woff';
  if (file.endsWith('.html')) return 'text/html; charset=utf-8';
  if (file.endsWith('.jpg') || file.endsWith('.jpeg')) return 'image/jpeg';
  if (file.endsWith('.png')) return 'image/png';
  if (file.endsWith('.webmanifest')) return 'application/manifest+json; charset=utf-8';
  if (file.endsWith('.svg')) return 'image/svg+xml';
  if (file.endsWith('.json')) return 'application/json; charset=utf-8';
  if (file.endsWith('.mp4')) return 'video/mp4';
  return 'application/octet-stream';
}
function sendFile(res, file, cache) {
  try {
    const buf = fs.readFileSync(file);
    res.writeHead(200, { 'Content-Type': contentType(file), 'Cache-Control': cache, 'X-Content-Type': 'nosniff' });
    res.end(buf);
  } catch (e) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
  }
}
function queryHasSecret(url) {
  return ['token', 'key', 'password', 'secret', 'kp_admin_token'].some((k) => url.searchParams.has(k));
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://localhost');
  if (queryHasSecret(url)) { json(res, 400, { ok: false, error: 'query', message: 'Put the desk key in the form, not the address.' }); return; }
  const pathname = url.pathname.length > 1 && url.pathname.endsWith('/') ? url.pathname.slice(0, -1) : url.pathname;
  const guard = (fn) => fn().catch((err) => { console.log('Whot request failed: ' + (err && err.stack ? err.stack.split('\n')[0] : err)); if (!res.headersSent) json(res, 500, { ok: false, error: 'server', message: 'Something went wrong. Try again.' }); });

  if (pathname === '/api/health' && req.method === 'GET') {
    let liveGames = 0;
    let lobbies = 0;
    for (const room of rooms.values()) {
      if (room.status === 'playing') liveGames += 1;
      else if (room.status === 'lobby') lobbies += 1;
    }
    json(res, 200, { ok: true, service: 'whot', payments: payMode !== 'off', payMode, payoutMode: process.env.KP_PAYOUT_MODE === 'auto' ? 'auto' : 'manual', housePercent: HOUSE, liveGames, lobbies });
    return;
  }
  if (pathname === '/api/config' && req.method === 'GET') {
    const s = adminOps.getSettings();
    json(res, 200, {
      ok: true, housePercent: HOUSE, payMode, paymentsReady: payMode !== 'off',
      payoutMode: process.env.KP_PAYOUT_MODE === 'auto' ? 'auto' : 'manual',
      quickMatch: s.quickMatch,
      teases: s.teases,
      weeklyCup: adminOps.publicCupMeta()
    });
    return;
  }
  if (pathname === '/api/me' && req.method === 'GET') {
    const acct = accountOf(req);
    if (!acct) { json(res, 401, { ok: false, error: 'auth', message: 'Sign in with your email first.' }); return; }
    const token = renewToken(acct, validSessionToken(req));
    json(res, 200, { ok: true, token, player: { id: acct.accountId, email: acct.email, name: namesStore.doc.names[acct.accountId] || '' } }, { 'Set-Cookie': sessionCookie(token) });
    return;
  }
  if (pathname === '/api/session/restore' && req.method === 'GET') {
    const acct = accountOf(req);
    const c = cookies(req);
    if (acct) {
      const token = renewToken(acct, validSessionToken(req));
      json(res, 200, { ok: true, token, player: { id: acct.accountId, email: acct.email, name: namesStore.doc.names[acct.accountId] || '' } }, { 'Set-Cookie': sessionCookie(token) });
      return;
    }
    if (c.whot_guest && /^[A-Za-z0-9_-]{8,64}$/.test(c.whot_guest)) {
      json(res, 200, { ok: true, guestId: c.whot_guest, name: displayName(c.whot_name) || '' }, { 'Set-Cookie': guestCookie(c.whot_guest, displayName(c.whot_name)) });
      return;
    }
    json(res, 200, { ok: true });
    return;
  }
  if (pathname === '/api/session/signout' && req.method === 'POST') {
    // Sign out must also drop the HttpOnly cookie, otherwise the next launch
    // would restore the account from it.
    json(res, 200, { ok: true }, { 'Set-Cookie': clearSessionCookie() });
    return;
  }
  if (pathname === '/api/session/guest' && req.method === 'POST') {
    guard(async () => {
      const body = await readJson(req).catch(() => ({}));
      const guestId = String(body.guestId || '');
      if (!/^[A-Za-z0-9_-]{8,64}$/.test(guestId)) { json(res, 400, { ok: false }); return; }
      json(res, 200, { ok: true }, { 'Set-Cookie': guestCookie(guestId, displayName(body.name)) });
    });
    return;
  }
  if (pathname === '/api/handoff/create' && req.method === 'POST') {
    guard(async () => {
      const body = await readJson(req).catch(() => ({}));
      const acct = accountOf(req, body.token);
      const guestId = String(body.guestId || cookies(req).whot_guest || '');
      if (!acct && !/^[A-Za-z0-9_-]{8,64}$/.test(guestId)) { json(res, 401, { ok: false, message: 'Sign in or play as guest first.' }); return; }
      const code = handoffCode();
      HANDOFFS.set(codeHash(code), {
        exp: Date.now() + 10 * 60 * 1000,
        token: acct ? (body.token || cookies(req).whot_session || '') : '',
        accountId: acct ? acct.accountId : null,
        email: acct ? acct.email : null,
        guestId: acct ? '' : guestId,
        name: displayName(body.name) || (acct ? namesStore.doc.names[acct.accountId] || '' : displayName(cookies(req).whot_name) || '')
      });
      json(res, 200, { ok: true, code, expiresAt: Date.now() + 10 * 60 * 1000 });
    });
    return;
  }
  if (pathname === '/api/handoff/claim' && req.method === 'POST') {
    guard(async () => {
      const body = await readJson(req).catch(() => ({}));
      const code = String(body.code || '').toUpperCase().trim();
      if (!allow('handoff-ip:' + clientIp(req), 10, 10 * 60 * 1000) || !allow('handoff-code:' + codeHash(code), 10, 10 * 60 * 1000)) {
        json(res, 429, { ok: false, message: "That code didn't work. Get a new one in Safari." }); return;
      }
      const rec = HANDOFFS.get(codeHash(code));
      if (!rec || rec.exp < Date.now()) { HANDOFFS.delete(codeHash(code)); json(res, 400, { ok: false, message: "That code didn't work. Get a new one in Safari." }); return; }
      HANDOFFS.delete(codeHash(code));
      if (rec.accountId) {
        json(res, 200, { ok: true, token: rec.token, player: { id: rec.accountId, email: rec.email, name: rec.name } }, { 'Set-Cookie': sessionCookie(rec.token) });
      } else {
        json(res, 200, { ok: true, guestId: rec.guestId, name: rec.name }, { 'Set-Cookie': guestCookie(rec.guestId, rec.name) });
      }
    });
    return;
  }
  if (pathname === '/api/auth/request' && req.method === 'POST') {
    guard(async () => {
      if (mailer.testMode && !TEST) { json(res, 503, { ok: false, error: 'mail', message: 'Sign-in mail is not set up yet. Nothing was sent.' }); return; }
      if (!allow('auth:' + clientIp(req), process.env.KP_TEST === '1' ? 10000 : 30, 60 * 60 * 1000)) { json(res, 429, { ok: false, error: 'rate', message: 'Too many sign-in codes from this network. Wait a bit.' }); return; }
      let body;
      try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false, error: 'body', message: 'That request was not valid.' }); return; }
      const name = displayName(body.name);
      if (!name) { json(res, 400, { ok: false, error: 'name', message: 'Enter a display name (2 to 40 characters).' }); return; }
      const out = auth.requestCode(body.email);
      if (!out.ok) { json(res, out.error === 'rate' ? 429 : 400, { ok: false, error: out.error, message: 'Check the email address and try again.' }); return; }
      pendingNames.set(out.email, { name, at: Date.now() });
      const sent = await mailer.sendCode(out.email, out.code, { product: 'Whot' });
      if (!sent.ok) { json(res, mailer.testMode ? 503 : 502, { ok: false, error: 'mail', message: 'The code did not send. Nothing was sent. Try again.' }); return; }
      const reply = { ok: true };
      if (TEST && mailer.testMode) reply.devCode = out.code;
      json(res, 200, reply);
    });
    return;
  }
  if (pathname === '/api/auth/verify' && req.method === 'POST') {
    guard(async () => {
      let body;
      try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false, error: 'body', message: 'That request was not valid.' }); return; }
      const email = auth.cleanEmail(body.email);
      const pending = email && pendingNames.get(email);
      const name = displayName(body.name) || (pending && Date.now() - pending.at < 10 * 60 * 1000 ? pending.name : null);
      if (!name) { json(res, 400, { ok: false, error: 'name', message: 'Enter a display name (2 to 40 characters).' }); return; }
      const out = auth.verifyCode(body.email, body.code);
      if (!out.ok) { json(res, 400, { ok: false, error: out.error, message: 'That code is not correct, or it has expired. Ask for a new code.' }); return; }
      captureReferral(out.accountId, body.ref);
      namesStore.doc.names[out.accountId] = name;
      namesStore.save();
      if (email) pendingNames.delete(email);
      json(res, 200, { ok: true, token: out.token, player: { id: out.accountId, email: out.email, name } }, { 'Set-Cookie': sessionCookie(out.token) });
    });
    return;
  }
  if (pathname === '/api/rooms/mine' && req.method === 'GET') {
    const who = identity(req, {});
    const mine = who ? [...rooms.values()]
      .filter((r) => (r.status === 'lobby' || r.status === 'playing') && r.players.some((p) => p.id === who.id))
      .sort((a, b) => b.createdAt - a.createdAt).slice(0, 10)
      .map((r) => ({ code: r.code, stakeNaira: r.stakeNaira, players: r.players.length, maxPlayers: r.maxPlayers, status: r.status,
        paid: !!(r.players.find((p) => p.id === who.id) || {}).paid })) : [];
    json(res, 200, { ok: true, rooms: mine });
    return;
  }
  if (pathname === '/api/rooms/open' && req.method === 'GET') {
    const open = [...rooms.values()]
      .filter((r) => r.status === 'lobby' && !r.isPrivate && r.players.length < r.maxPlayers
        && r.players.some((p) => !p.isBot)
        && Date.now() - (Number(r.createdAt) || 0) <= 12 * 60 * 60 * 1000)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 30)
      .map((r) => ({
        code: r.code,
        hostName: (playerById(r, r.hostId) || {}).name || 'Host',
        stakeNaira: r.stakeNaira,
        players: r.players.length,
        maxPlayers: r.maxPlayers,
        rules: r.rules,
        housePercent: HOUSE,
        quickMatch: !!r.quickMatch,
        status: r.status
      }));
    json(res, 200, { ok: true, rooms: open });
    return;
  }
  const previewRoute = pathname.match(/^\/api\/rooms\/([A-Za-z0-9]+)\/preview$/);
  if (previewRoute && req.method === 'GET') {
    const room = rooms.get(previewRoute[1].toUpperCase());
    if (!room) { json(res, 404, { ok: false, error: 'unknown', message: 'No table with that code.' }); return; }
    const potNaira = room.stakeNaira * room.maxPlayers;
    const winnerGetsNaira = Math.round(potNaira * (1 - HOUSE / 100));
    json(res, 200, {
      ok: true,
      room: {
        code: room.code,
        hostName: (playerById(room, room.hostId) || {}).name || 'Host',
        stakeNaira: room.stakeNaira,
        players: room.players.length,
        maxPlayers: room.maxPlayers,
        status: room.status,
        rules: room.rules,
        housePercent: HOUSE,
        potNaira,
        winnerGetsNaira
      }
    });
    return;
  }
  if (pathname === '/api/quick-match' && req.method === 'POST') {
    guard(async () => {
      let body;
      try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false, error: 'body', message: 'That request was not valid.' }); return; }
      const who = identity(req, body);
      if (!who) { json(res, 401, { ok: false, error: 'auth', message: 'Enter your name, or sign in with your email.' }); return; }
      if (adminOps.isBanned(who.id)) {
        json(res, 403, { ok: false, error: 'banned', message: 'Your account is suspended and cannot join tables.' });
        return;
      }
      const qmCfg = adminOps.getSettings().quickMatch;
      const stakeNaira = Math.round(Number(body.stakeNaira) || 0);
      const ALLOWED_QM_STAKES = qmCfg.stakes;
      if (!ALLOWED_QM_STAKES.includes(stakeNaira)) {
        json(res, 400, { ok: false, error: 'stake', message: 'Pick Free or one of the allowed stakes.' });
        return;
      }
      if (stakeNaira > 0 && !who.account) {
        json(res, 401, { ok: false, error: 'auth', message: 'Sign in with your email to quick match for stakes.' });
        return;
      }
      const reqCount = Number(body.maxPlayers) || qmCfg.playerCounts[0] || 2;
      const maxPlayers = qmCfg.playerCounts.includes(reqCount) ? reqCount : (qmCfg.playerCounts[0] || 2);
      const out = await withBalanceLock(() => {
        const existingMine = [...rooms.values()].find((r) =>
          r.status === 'lobby' && !r.isPrivate && r.stakeNaira === stakeNaira &&
          r.maxPlayers === maxPlayers && (!r.rules || r.rules.mode !== 'custom') &&
          r.players.some((p) => p.id === who.id)
        );
        if (existingMine) {
          return {
            status: 200,
            body: {
              ok: true,
              matched: existingMine.players.length > 1,
              waiting: existingMine.players.length < existingMine.maxPlayers,
              room: roomView(existingMine, who.id)
            }
          };
        }
        const candidates = [...rooms.values()]
          .filter((r) =>
            r.status === 'lobby' && !r.isPrivate &&
            r.stakeNaira === stakeNaira &&
            r.maxPlayers === maxPlayers &&
            (!r.rules || r.rules.mode !== 'custom') &&
            r.players.length < r.maxPlayers &&
            !r.players.some((p) => p.id === who.id) &&
            (stakeNaira === 0 || !r.players.some((p) => p.isBot))
          )
          .sort((a, b) => a.createdAt - b.createdAt);
        if (candidates.length) {
          const target = candidates[0];
          const joined = joinRoom(target, who);
          if (joined.status === 200) {
            return {
              status: 200,
              body: Object.assign({}, joined.body, {
                matched: true,
                waiting: target.players.length < target.maxPlayers
              })
            };
          }
          return joined;
        }
        const made = createRoom(who, {
          stakeNaira,
          maxPlayers,
          isPrivate: false,
          quickMatch: true,
          rules: { mode: 'standard' }
        });
        if (made.status === 200) {
          return {
            status: 200,
            body: Object.assign({}, made.body, { matched: false, waiting: true })
          };
        }
        return made;
      });
      json(res, out.status, out.body);
    });
    return;
  }
  if (pathname === '/api/rooms' && req.method === 'POST') {
    guard(async () => {
      if (!allow('create:' + clientIp(req), process.env.KP_TEST === '1' ? 10000 : 30, 60 * 60 * 1000)) { json(res, 429, { ok: false, error: 'rate', message: 'Too many tables from here. Wait a bit.' }); return; }
      let body;
      try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false, error: 'body', message: 'That request was not valid.' }); return; }
      const who = identity(req, body);
      if (!who) { json(res, 401, { ok: false, error: 'auth', message: 'Enter your name, or sign in with your email.' }); return; }
      const made = await withBalanceLock(() => createRoom(who, body));
      json(res, made.status, made.body);
    });
    return;
  }
  if (pathname === '/api/profile' && req.method === 'GET') {
    const acct = accountOf(req);
    if (!acct) { json(res, 401, { ok: false, error: 'auth', message: 'Sign in first.' }); return; }
    finalizeWeeklyCup(lagosWeekKey());
    const p = profileRecord(acct.accountId, namesStore.doc.names[acct.accountId] || '');
    json(res, 200, { ok: true, profile: publicProfile(p) });
    return;
  }
  if (pathname === '/api/profile/merge' && req.method === 'POST') {
    guard(async () => {
      const acct = accountOf(req);
      if (!acct) { json(res, 401, { ok: false, error: 'auth', message: 'Sign in first.' }); return; }
      let body;
      try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false }); return; }
      const guest = body.guest || {};
      const p = profileRecord(acct.accountId, namesStore.doc.names[acct.accountId] || '');
      p.dayStreak = Math.max(p.dayStreak, Math.min(1000, Math.round(Number(guest.dayStreak) || 0)));
      p.winStreak = Math.max(p.winStreak, Math.min(1000, Math.round(Number(guest.winStreak) || 0)));
      p.bestWinStreak = Math.max(p.bestWinStreak, p.winStreak);
      p.wins = Math.max(p.wins, Math.min(100000, Math.round(Number(guest.wins) || 0)));
      p.games = Math.max(p.games, Math.min(100000, Math.round(Number(guest.games) || 0)));
      if (guest.lastDay && (!p.lastDay || dayNumber(guest.lastDay) > dayNumber(p.lastDay))) p.lastDay = guest.lastDay;
      for (const id of Array.isArray(guest.badges) ? guest.badges : []) {
        if (BADGE_DEFS.some((d) => d.id === id)) awardBadge(p, id);
      }
      streaksStore.save();
      json(res, 200, { ok: true, profile: publicProfile(p) });
    });
    return;
  }
  if (pathname === '/api/h2h' && req.method === 'POST') {
    guard(async () => {
      if (!allow('h2h:' + clientIp(req), process.env.KP_TEST === '1' ? 10000 : 120, 60 * 60 * 1000)) { json(res, 429, { ok: false, error: 'rate', message: 'Too many requests. Wait a bit.' }); return; }
      let body;
      try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false, error: 'body', message: 'That request was not valid.' }); return; }
      const who = identity(req, body);
      if (!who) { json(res, 401, { ok: false, error: 'auth', message: 'Enter your name, or sign in with your email.' }); return; }
      const withId = body.with ? String(body.with).slice(0, 80) : null;
      const out = h2hForViewer(who.id, withId);
      json(res, 200, {
        ok: true,
        me: { id: who.id, name: who.name || h2hNameFor(who.id, null) },
        rivals: out.rivals,
        pair: out.pair
      });
    });
    return;
  }
  if (pathname === '/api/leaderboard' && req.method === 'GET') {
    if (url.searchParams.get('tab') === 'week') {
      const cupMeta = adminOps.publicCupMeta();
      const weekKey = adminOps.cupWeekKey();
      const lastWinner = finalizeWeeklyCup(weekKey);
      const weekly = cupMeta.enabled ? adminOps.cupStandingsForWeek(weekKey, cupMeta.placesShown) : [];
      json(res, 200, {
        ok: true,
        tab: 'week',
        weekKey,
        enabled: cupMeta.enabled,
        freeOnly: cupMeta.qualifyingGames === 'free',
        prizeNote: cupMeta.prizeNote,
        cup: cupMeta,
        lastWinner,
        players: weekly
      });
      return;
    }
    const players = Object.values(leaderboardStore.doc.players || {})
      .sort((a, b) => (b.wins - a.wins) || (b.wonKobo - a.wonKobo) || (a.games - b.games))
      .slice(0, 20)
      .map((r) => ({
        id: r.id, name: r.name, games: r.games, wins: r.wins,
        streak: r.streak, bestStreak: r.bestStreak, wonKobo: r.wonKobo
      }));
    json(res, 200, { ok: true, players });
    return;
  }
  const joinRoute = pathname.match(/^\/api\/rooms\/([A-Za-z0-9]+)\/join$/);
  if (joinRoute && req.method === 'POST') {
    guard(async () => {
      let body;
      try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false, error: 'body', message: 'That request was not valid.' }); return; }
      const room = rooms.get(joinRoute[1].toUpperCase());
      if (!room) { json(res, 404, { ok: false, error: 'unknown', message: 'No table with that code.' }); return; }
      const who = identity(req, body);
      if (!who) { json(res, 401, { ok: false, error: 'auth', message: 'Enter your name, or sign in with your email.' }); return; }
      const joined = await withBalanceLock(() => joinRoom(room, who));
      json(res, joined.status, joined.body);
    });
    return;
  }
  const roomRoute = pathname.match(/^\/api\/rooms\/([A-Za-z0-9]+)$/);
  if (roomRoute && req.method === 'GET') {
    const room = rooms.get(roomRoute[1].toUpperCase());
    if (!room) { json(res, 404, { ok: false, error: 'unknown', message: 'No table with that code.' }); return; }
    const who = identity(req, {});
    json(res, 200, { ok: true, room: roomView(room, who && who.id) });
    return;
  }
  if (pathname === '/api/payments/initialize' && req.method === 'POST') {
    guard(async () => {
      let body;
      try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false, error: 'body', message: 'That request was not valid.' }); return; }
      const candidates = accountCandidates(req, body.token);
      if (!candidates.length) { json(res, 401, { ok: false, error: 'auth', message: 'Sign in with your email to pay a stake.' }); return; }
      const room = rooms.get(String(body.code || '').toUpperCase());
      if (!room) { json(res, 404, { ok: false, error: 'unknown', message: 'No table with that code.' }); return; }
      // Pay the seat on screen. A request can carry two valid sign-ins
      // (saved token + session cookie); the first one is not always the
      // seated account with the balance, and picking it made a funded
      // lobby say "balance empty". Every candidate is credential-proven.
      const seated = candidates.filter((a) => playerById(room, a.accountId));
      const acct = seated.find((a) => a.accountId === body.playerId)
        || seated.find((a) => balanceOf(a.accountId) > 0)
        || seated[0] || candidates[0];
      if (!allow('pay:' + acct.accountId, 20, 60 * 60 * 1000)) { json(res, 429, { ok: false, error: 'rate', message: 'Too many payment attempts. Wait a bit.' }); return; }
      const who = { id: acct.accountId, email: acct.email, name: namesStore.doc.names[acct.accountId] || '', account: true };
      const out = await initializePayment(room, who, body.useBalance === true);
      json(res, out.status, out.body);
    });
    return;
  }
  if (TEST && pathname === '/api/test/payment' && req.method === 'POST') {
    // Test-only: strand a split reservation, settle a payment with a
    // chosen outcome, or age a lobby past expiry. Never live.
    guard(async () => {
      const acct = accountOf(req);
      if (!acct) { json(res, 401, { ok: false }); return; }
      let body;
      try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false }); return; }
      if (body.action === 'reserve') {
        const room = rooms.get(String(body.code || '').toUpperCase());
        const player = room && playerById(room, acct.accountId);
        if (!room || !player) { json(res, 404, { ok: false }); return; }
        const reserved = reserveBalanceStake(room, player);
        if (!reserved || reserved.paid) { json(res, 400, { ok: false, reserved }); return; }
        const reference = 'whottest' + crypto.randomBytes(6).toString('hex');
        payments.create({
          reference, roomCode: room.code, playerId: room.players.indexOf(player) + 1,
          accountId: acct.accountId, email: acct.email, amountKobo: reserved.restKobo, via: 'test-hook'
        });
        json(res, 200, { ok: true, reference, reserved, room: roomView(room, acct.accountId) });
        return;
      }
      if (body.action === 'fund-settle') {
        const rec = payments.get(String(body.reference || ''));
        if (!rec) { json(res, 404, { ok: false }); return; }
        const out = await withBalanceLock(() => settleFund(rec, { status: body.status || 'success',
          amountKobo: body.amountKobo == null ? rec.amountKobo : body.amountKobo, currency: 'NGN' }, 'test-hook'));
        json(res, 200, { ok: true, out, balance: balanceView(acct.accountId) });
        return;
      }
      if (body.action === 'settle') {
        const rec = payments.get(String(body.reference || ''));
        if (!rec) { json(res, 404, { ok: false }); return; }
        const out = settlePayment(rec, {
          status: body.status || 'success',
          amountKobo: body.amountKobo,
          currency: 'NGN'
        }, 'test-hook');
        const room = rooms.get(rec.roomCode);
        json(res, 200, { ok: true, out, room: room ? roomView(room, acct.accountId) : null });
        return;
      }
      if (body.action === 'profile-set') {
        const p = profileRecord(acct.accountId, '');
        for (const key of ['dayStreak', 'lastDay', 'shield', 'winStreak', 'wins', 'games', 'weekly', 'challenge', 'badges', 'returning']) {
          if (body.fields && key in body.fields) p[key] = body.fields[key];
        }
        streaksStore.save();
        json(res, 200, { ok: true, profile: publicProfile(p) });
        return;
      }
      if (body.action === 'age-room') {
        const room = rooms.get(String(body.code || '').toUpperCase());
        if (!room) { json(res, 404, { ok: false }); return; }
        room.createdAt = Date.now() - (Number(body.ageMs) || 0);
        tickRoom(room);
        json(res, 200, { ok: true, room: roomView(room, acct.accountId) });
        return;
      }
      json(res, 400, { ok: false });
    });
    return;
  }
  if (pathname === '/api/payments/status' && req.method === 'GET') {
    guard(async () => {
      const reference = url.searchParams.get('reference') || '';
      const rec = payments.get(reference);
      if (!rec) { json(res, 404, { ok: false, error: 'unknown', message: 'That payment is not one of ours.' }); return; }
      if (rec.status === 'pending' || rec.status === 'failed') await confirmReference(reference, 'verify');
      const fresh = payments.get(reference);
      const who = identity(req, {});
      const room = rooms.get(fresh.roomCode);
      json(res, 200, { ok: true, reference, status: fresh.status, room: room ? roomView(room, who && who.id) : null });
    });
    return;
  }
  if (pathname === '/api/paystack/webhook' && req.method === 'POST') {
    readRaw(req, 256 * 1024).then(async (raw) => {
      if (!paystack.verifySignature(raw, req.headers['x-paystack-signature'])) {
        json(res, 401, { ok: false, error: 'signature' });
        return;
      }
      let body;
      try { body = JSON.parse(raw.toString('utf8')); } catch (e) { json(res, 400, { ok: false, error: 'body' }); return; }
      const event = String((body && body.event) || '');
      if (event === 'charge.success' && body.data && body.data.reference) {
        const reference = String(body.data.reference);
        const rec = payments.get(reference);
        const ch = extractChannel(body.data);
        if (ch === 'dedicated_nuban' || (rec && rec.purpose === 'dva')) {
          await dva.processTransfer(body.data, 'webhook');
        } else if (rec && rec.status !== 'paid') {
          let outcome = { status: body.data.status, amountKobo: Number(body.data.amount) || 0, currency: body.data.currency };
          if (paystack.enabled) {
            const v = await paystack.verify(reference);
            if (v.ok) outcome = { status: v.status, amountKobo: v.amountKobo, currency: v.currency };
          }
          if (rec.purpose === 'fund') settleFund(rec, outcome, 'webhook'); else settlePayment(rec, outcome, 'webhook');
        }
      } else if (/^(transfer|refund)\./.test(event)) {
        const handledByDesk = /^transfer\./.test(event) && adminPayouts.onWebhook(event, body.data || {});
        if (!handledByDesk) payouts.onWebhook(event, body.data || {});
        try { reconcileWithdrawalRows(); } catch (e) { /* sweep retries */ }
      }
      if (!res.headersSent) json(res, 200, { ok: true });
    }).catch(() => { if (!res.headersSent) json(res, 400, { ok: false }); });
    return;
  }
  if (pathname === '/api/banks' && req.method === 'GET') {
    guard(async () => {
      const acct = accountOf(req);
      if (!acct) { json(res, 401, { ok: false, error: 'auth', message: 'Sign in first.' }); return; }
      if (payMode === 'test') {
        json(res, 200, { ok: true, banks: [{ code: '058', name: 'Test Bank' }, { code: '011', name: 'First Test Bank' }] });
        return;
      }
      if (!paystack.enabled) { json(res, 503, { ok: false, error: 'not-set-up', message: 'Payouts are not set up on this host yet.' }); return; }
      const out = await paystack.listBanks();
      if (!out.ok) { json(res, 502, { ok: false, error: 'banks', message: 'The bank list did not load. Try again.' }); return; }
      json(res, 200, { ok: true, banks: out.banks });
    });
    return;
  }
  if (pathname === '/api/bank' && req.method === 'POST') {
    guard(async () => {
      const acct = accountOf(req);
      if (!acct) { json(res, 401, { ok: false, error: 'auth', message: 'Sign in first.' }); return; }
      const t = BANK_TRIES.get(acct.accountId) || { n: 0, until: Date.now() + 10 * 60 * 1000 };
      if (Date.now() > t.until) { t.n = 0; t.until = Date.now() + 10 * 60 * 1000; }
      t.n += 1;
      BANK_TRIES.set(acct.accountId, t);
      if (t.n > 6) { json(res, 429, { ok: false, error: 'rate', message: 'Too many tries. Wait, then try again.' }); return; }
      let body;
      try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false, error: 'body', message: 'That request was not valid.' }); return; }
      if (payMode === 'test') {
        const accountNumber = String(body.accountNumber || '').replace(/\s+/g, '');
        if (!/^\d{10}$/.test(accountNumber)) { json(res, 400, { ok: false, error: 'account', message: 'Account number is 10 digits.' }); return; }
        const bank = { bankName: body.bankCode === '011' ? 'First Test Bank' : 'Test Bank', accountName: 'TEST WINNER', last4: accountNumber.slice(-4) };
        rememberBank(acct.accountId, { bankName: bank.bankName, accountName: bank.accountName, accountNumber });
        json(res, 200, { ok: true, bank, testMode: true });
        return;
      }
      const out = await payouts.setBank({ accountId: acct.accountId }, body || {});
      if (out.ok && out.bank) {
        const accountNumber = String(body.accountNumber || '').replace(/\s+/g, '');
        if (accountNumber.slice(-4) === out.bank.last4) {
          rememberBank(acct.accountId, { bankName: out.bank.bankName, accountName: out.bank.accountName, accountNumber });
        }
      }
      json(res, out.ok ? 200 : (out.status || 400),
        out.ok ? { ok: true, bank: { bankName: out.bank.bankName, accountName: out.bank.accountName, last4: out.bank.last4 } }
          : { ok: false, error: out.error, message: 'That bank account could not be verified. Check the bank and number.' });
    });
    return;
  }
  if (pathname === '/api/payouts/mine' && req.method === 'GET') {
    const acct = accountOf(req);
    if (!acct) { json(res, 401, { ok: false, error: 'auth', message: 'Sign in first.' }); return; }
    const mine = payouts.mine(acct.accountId);
    const details = bankDetailsFor(acct.accountId);
    json(res, 200, {
      ok: true,
      bank: mine.bank ? { bankName: mine.bank.bankName, accountName: mine.bank.accountName, last4: mine.bank.last4 }
        : (details ? { bankName: details.bankName, accountName: details.accountName, last4: details.accountNumber.slice(-4) } : null),
      payouts: mine.payouts
    });
    return;
  }
  if (pathname === '/api/payouts/collect' && req.method === 'POST') {
    guard(async () => {
      const acct = accountOf(req);
      if (!acct) { json(res, 401, { ok: false, error: 'auth', message: 'Sign in first.' }); return; }
      let body;
      try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false, error: 'body', message: 'That request was not valid.' }); return; }
      const room = rooms.get(String(body.code || '').toUpperCase());
      const gameKey = String(body.gameKey || (room && room.gameKey) || '');
      // In test mode the prize row is a test row and the shared queue
      // refuses collect; record the claim on the room instead so the
      // full flow can be exercised with no real money.
      if (payMode === 'test') {
        if (!room || room.winnerId !== acct.accountId) { json(res, 404, { ok: false, error: 'missing', message: 'No prize is queued for this table.' }); return; }
        if (!bankDetailsFor(acct.accountId)) { json(res, 409, { ok: false, error: 'bank', message: 'Add your bank, then collect again. The prize stays queued.' }); return; }
        room.testClaimed = true;
        audit(room, 'test-claim', { playerId: acct.accountId });
        persistRooms();
        broadcast(room);
        json(res, 200, { ok: true, status: 'claimed', testMode: true, message: 'Claimed. The house sends it to your bank soon. (Test mode: no real money.)' });
        return;
      }
      const targetRow = payouts.mine(acct.accountId).payouts.find((p) => p.gameKey === gameKey);
      if (String(gameKey).startsWith('withdraw-') || (targetRow && String(targetRow.gameKey || '').startsWith('withdraw-'))) {
        json(res, 409, { ok: false, error: 'withdrawal', message: 'Withdrawals are paid from the queue. There is nothing to collect.' });
        return;
      }
      if (targetRow && (balancesStore.doc.movedPayouts || {})[targetRow.id]) {
        json(res, 409, { ok: false, error: 'moved', message: 'This prize is already in your winnings balance.' });
        return;
      }
      const out = await payouts.collect(acct.accountId, { roomCode: String(body.code || '').toUpperCase(), gameKey });
      if (out.ok && room) { audit(room, 'collect', { playerId: acct.accountId, status: out.status }); persistRooms(); broadcast(room); }
      json(res, out.ok ? 200 : (out.status || 400), out.ok
        ? { ok: true, status: out.status, message: out.message || 'Claimed. The house sends it to your bank soon.' }
        : { ok: false, error: out.error, message: out.message || 'Collect did not go through.' });
    });
    return;
  }

  if (pathname === '/api/push/vapid' && req.method === 'GET') {
    json(res, 200, { ok: true, enabled: pushStore.enabled, publicKey: pushStore.publicKey });
    return;
  }
  if (pathname === '/api/push/subscribe' && req.method === 'POST') {
    guard(async () => {
      const acct = accountOf(req);
      if (!acct) { json(res, 401, { ok: false, error: 'auth', message: 'Sign in first.' }); return; }
      let body; try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false }); return; }
      if (!allow('push:' + acct.accountId, 30, 60 * 60 * 1000)) { json(res, 429, { ok: false, error: 'rate' }); return; }
      if (!pushStore.subscribe(acct.accountId, body && body.subscription)) { json(res, 400, { ok: false, error: 'subscription' }); return; }
      json(res, 200, { ok: true, subscribed: true });
    });
    return;
  }
  if (pathname === '/api/push/unsubscribe' && req.method === 'POST') {
    guard(async () => {
      const acct = accountOf(req);
      if (!acct) { json(res, 401, { ok: false, error: 'auth' }); return; }
      let body; try { body = await readJson(req); } catch (e) { body = {}; }
      pushStore.unsubscribe(acct.accountId, body && body.endpoint);
      json(res, 200, { ok: true, subscribed: false });
    });
    return;
  }
  if (TEST && pathname === '/api/test/alerts' && req.method === 'GET') {
    json(res, 200, { ok: true, pushes: pushTestLog, mail: adminMailOutbox.slice(-50) });
    return;
  }
  if (pathname === '/api/wallet/dva' && req.method === 'GET') {
    const acct = accountOf(req);
    if (!acct || String(acct.accountId).startsWith('g_') || String(acct.accountId).startsWith('bot_')) {
      json(res, 401, { ok: false, error: 'auth', message: 'Sign in with a Kolopoly account to view your bank transfer account.' });
      return;
    }
    const bal = balanceAccount(acct.accountId);
    json(res, 200, {
      ok: true,
      enabled: dva.enabled,
      dva: dva.getForAccount(acct.accountId),
      email: acct.email || bal.email || null
    });
    return;
  }
  if (pathname === '/api/wallet/dva' && req.method === 'POST') {
    guard(async () => {
      const acct = accountOf(req);
      if (!acct || String(acct.accountId).startsWith('g_') || String(acct.accountId).startsWith('bot_')) {
        json(res, 401, { ok: false, error: 'auth', message: 'Sign in with a Kolopoly account to get a bank transfer account.' });
        return;
      }
      if (adminOps.isBanned(acct.accountId)) {
        json(res, 403, { ok: false, error: 'banned', message: 'This account cannot open a bank transfer account.' });
        return;
      }
      const existingDva = dva.getForAccount(acct.accountId);
      if (existingDva) {
        json(res, 200, { ok: true, dva: existingDva, existing: true });
        return;
      }
      if (!allow('dva:' + acct.accountId, 5, 10 * 60 * 1000) || !allow('dva-ip:' + clientIp(req), 12, 10 * 60 * 1000)) {
        json(res, 429, { ok: false, error: 'rate', message: 'Too many tries. Wait a few minutes, then try again.' });
        return;
      }
      let body = {};
      try { body = await readJson(req); } catch (e) { body = {}; }
      const bal = balanceAccount(acct.accountId);
      const rawEmail = acct.email || bal.email || (body && body.email);
      const email = cleanEmail(rawEmail);
      if (!email) {
        json(res, 400, { ok: false, error: 'email_required', message: 'Enter a valid email address to get your bank transfer account.' });
        return;
      }
      if (!bal.email) { bal.email = email; balancesStore.save(); }
      const playerName = namesStore.doc.names[acct.accountId] || bal.name || acct.name || 'Player';
      const out = await dva.getOrCreateForAccount({ accountId: acct.accountId, name: playerName, email });
      if (!out.ok) {
        json(res, out.status || 502, { ok: false, error: out.error || 'dva', message: out.message });
        return;
      }
      json(res, 200, { ok: true, dva: out.dva });
    });
    return;
  }
  if (pathname === '/api/wallet/fund' && req.method === 'POST') {
    guard(async () => {
      const acct = accountOf(req);
      if (!acct) { json(res, 401, { ok: false, error: 'auth', message: 'Sign in to fund your wallet.' }); return; }
      let body; try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false, message: 'That request was not valid.' }); return; }
      const amountKobo = validWholeNaira(body.amountNaira, FUND_MIN_KOBO, FUND_MAX_KOBO);
      if (!amountKobo) { json(res, 400, { ok: false, error: 'amount', message: 'Enter a whole amount from ₦100 to ₦50,000.' }); return; }
      if (payMode === 'off') { json(res, 503, { ok: false, error: 'off', message: 'Top-ups are not available right now.' }); return; }
      if (!allow('fund:' + acct.accountId, 10, 60 * 60 * 1000) || !allow('fund-ip:' + clientIp(req), 30, 60 * 60 * 1000)) {
        json(res, 429, { ok: false, error: 'rate', message: 'Too many top-up attempts. Wait a bit.' }); return;
      }
      const existing = payments.findPending('WALLET', acct.accountId);
      if (existing && existing.purpose === 'fund' && existing.authorizationUrl && Date.now() - existing.createdAt < 20 * 60 * 1000) {
        json(res, 200, { ok: true, reference: existing.reference, authorizationUrl: existing.authorizationUrl, amountKobo: existing.amountKobo }); return;
      }
      const reference = 'whotfund' + Date.now().toString(36) + crypto.randomBytes(6).toString('hex');
      if (payMode === 'test') {
        payments.create({ reference, roomCode: 'WALLET', accountId: acct.accountId, email: acct.email, amountKobo, via: 'test' });
        payments.update(reference, { purpose: 'fund' });
        json(res, 200, { ok: true, reference, testMode: true, status: 'pending', amountKobo }); return;
      }
      const init = await paystack.initialize({ email: acct.email, amountKobo, reference,
        callbackUrl: PUBLIC_URL + '/?fund=1', metadata: { product: 'whot', purpose: 'fund', accountId: acct.accountId } });
      if (!init.ok) { json(res, 502, { ok: false, error: 'paystack', message: 'Payment could not start. Try again.' }); return; }
      payments.create({ reference, roomCode: 'WALLET', accountId: acct.accountId, email: acct.email, amountKobo, authorizationUrl: init.authorizationUrl });
      payments.update(reference, { purpose: 'fund' });
      json(res, 200, { ok: true, reference, authorizationUrl: init.authorizationUrl, amountKobo });
    });
    return;
  }
  if (pathname === '/api/wallet/fund/status' && req.method === 'GET') {
    guard(async () => {
      const acct = accountOf(req);
      const rec = payments.get(url.searchParams.get('reference') || '');
      if (!acct || !rec || rec.purpose !== 'fund' || rec.accountId !== acct.accountId) { json(res, 404, { ok: false, error: 'unknown', message: 'That payment is not one of ours.' }); return; }
      if (rec.status === 'pending') await confirmReference(rec.reference, 'verify');
      const fresh = payments.get(rec.reference);
      const view = balanceView(acct.accountId);
      json(res, 200, { ok: true, reference: rec.reference, status: fresh.status === 'paid' ? 'paid' : fresh.status === 'failed' ? 'failed' : 'pending',
        amountKobo: rec.amountKobo, balanceKobo: view.balanceKobo, fundedKobo: view.fundedKobo, withdrawableKobo: view.withdrawableKobo });
    });
    return;
  }
  if (pathname === '/api/wallet/history' && req.method === 'GET') {
    const acct = accountOf(req);
    if (!acct) { json(res, 401, { ok: false, error: 'auth', message: 'Sign in first.' }); return; }
    const view = balanceView(acct.accountId);
    const a = balanceAccount(acct.accountId);
    const pendingFunds = payments.list().filter((r) => r.purpose === 'fund' && r.accountId === acct.accountId && r.status === 'pending')
      .map((r) => ({ reference: r.reference, amountKobo: r.amountKobo, status: 'pending', at: r.createdAt }));
    json(res, 200, { ok: true, balanceKobo: view.balanceKobo, fundedKobo: view.fundedKobo, withdrawableKobo: view.withdrawableKobo,
      history: (a.ledger || []).filter((e) => e.deltaKobo !== 0).slice(-50).reverse(), pendingFunds, withdrawals: view.withdrawals });
    return;
  }
  if (pathname === '/api/wallet/fund-refund' && req.method === 'POST') {
    guard(async () => {
      const acct = accountOf(req);
      if (!acct) { json(res, 401, { ok: false, error: 'auth', message: 'Sign in first.' }); return; }
      if (!allow('fundrefund:' + acct.accountId, 3, 24 * 60 * 60 * 1000)) { json(res, 429, { ok: false, message: 'Too many refund requests. Wait a bit.' }); return; }
      const out = await withBalanceLock(() => {
        const view = balanceView(acct.accountId);
        if (!view.bank) return { status: 409, body: { ok: false, error: 'bank', message: 'Add your bank first, then refund.' } };
        const amountKobo = fundedOf(acct.accountId);
        if (!(amountKobo > 0)) return { status: 400, body: { ok: false, error: 'amount', message: 'No funded money is left to refund.' } };
        const refundId = 'fr_' + crypto.randomBytes(8).toString('hex');
        const entry = ledgerMove(acct.accountId, { id: 'fund-refund:' + refundId, kind: 'fund-refund', deltaKobo: -amountKobo,
          roomCode: 'WALLET', email: acct.email, why: 'Refund of unused funded money' });
        if (!entry) return { status: 400, body: { ok: false, message: 'Refund could not go through.' } };
        adjustFunded(acct.accountId, -amountKobo);
        const row = payouts.fromLedger({ kind: 'refund-due', roomCode: 'WALLET', gameKey: 'fund-refund-' + refundId, playerId: 1,
          name: namesStore.doc.names[acct.accountId] || 'Player', accountId: acct.accountId, email: acct.email,
          amountKobo, testMode: payMode === 'test', why: 'Funded money refund' });
        balancesStore.doc.withdrawals[refundId] = { id: refundId, accountId: acct.accountId, amountKobo,
          payoutId: row ? row.id : null, status: 'queued', at: Date.now(), fundedRestoreKobo: amountKobo };
        balancesStore.save();
        sendHouseMail('Whot: funded money refund queued · ' + naira(amountKobo),
          ['Refund of unused funded money: ' + naira(amountKobo), 'Open the Whot desk: ' + PUBLIC_URL + '/admin']).catch(() => {});
        return { status: 200, body: { ok: true, amountKobo, balanceKobo: balanceOf(acct.accountId), message: 'Refund queued. We pay it to your bank soon.' } };
      });
      json(res, out.status, out.body);
    });
    return;
  }
  if (pathname === '/api/wallet/gift/recent' && req.method === 'GET') {
    const acct = accountOf(req);
    if (!acct) { json(res, 401, { ok: false, message: 'Sign in to send gifts.' }); return; }
    const rivals = h2hForViewer(acct.accountId).rivals.filter((r) => !String(r.id).startsWith('g_')).slice(0, 10)
      .map((r) => ({ accountId: r.id, name: namesStore.doc.names[r.id] || r.name }));
    json(res, 200, { ok: true, rivals });
    return;
  }
  if (pathname === '/api/wallet/gift/lookup' && req.method === 'POST') {
    guard(async () => {
      const acct = accountOf(req);
      if (!acct) { json(res, 401, { ok: false, message: 'Sign in to send gifts.' }); return; }
      if (!allow('giftlookup:' + acct.accountId, 30, 10 * 60 * 1000)) { json(res, 429, { ok: false, message: 'Too many lookups. Wait a bit.' }); return; }
      let body; try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false }); return; }
      if (body.accountId) {
        const id = String(body.accountId);
        if (String(id).startsWith('g_') || !namesStore.doc.names[id]) { json(res, 404, { ok: false, message: 'No player with that name.' }); return; }
        json(res, 200, { ok: true, recipient: { accountId: id, name: namesStore.doc.names[id] } }); return;
      }
      const wanted = String(body.name || '').trim().toLowerCase();
      const hits = Object.entries(namesStore.doc.names).filter(([, n]) => String(n).trim().toLowerCase() === wanted);
      if (!hits.length) { json(res, 404, { ok: false, message: 'No player with that name.' }); return; }
      if (hits.length > 1) { json(res, 409, { ok: false, message: 'More than one player uses that name. Pick them from your recent opponents.' }); return; }
      json(res, 200, { ok: true, recipient: { accountId: hits[0][0], name: hits[0][1] } });
    });
    return;
  }
  if (pathname === '/api/wallet/gift' && req.method === 'POST') {
    guard(async () => {
      const acct = accountOf(req);
      if (!acct) { json(res, 401, { ok: false, message: 'Sign in to send gifts.' }); return; }
      let body; try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false }); return; }
      const giftId = String(body.giftId || '');
      const to = String(body.toAccountId || '');
      const note = String(body.note || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 60);
      const amountKobo = validWholeNaira(body.amountNaira, GIFT_MIN_KOBO, GIFT_MAX_KOBO);
      const refuse = (status, message) => {
        giftAuditPush({ kind: 'gift', refused: true, from: acct.accountId, to, amountKobo: amountKobo || 0, giftId, note, reason: message });
        json(res, status, { ok: false, message });
      };
      if (!/^[A-Za-z0-9_-]{16,64}$/.test(giftId)) { refuse(400, 'That gift could not be sent. Try again.'); return; }
      const prior = (balancesStore.doc.gifts || {})[acct.accountId + ':' + giftId];
      if (prior) { json(res, 200, { ok: true, duplicate: true, amountKobo: prior.amountKobo, balanceKobo: balanceOf(acct.accountId) }); return; }
      if (!amountKobo) { refuse(400, 'Enter a whole amount from ₦100 to ₦20,000.'); return; }
      if (to === acct.accountId) { refuse(400, 'You cannot send a gift to yourself.'); return; }
      if (!to || String(to).startsWith('g_') || !namesStore.doc.names[to]) { refuse(400, 'You can only send gifts to signed-in players.'); return; }
      if (!allow('gift:' + acct.accountId, 10, 10 * 60 * 1000)) { refuse(429, 'Too many gifts. Wait a bit.'); return; }
      const out = await withBalanceLock(() => {
        const again = (balancesStore.doc.gifts || {})[acct.accountId + ':' + giftId];
        if (again) return { status: 200, body: { ok: true, duplicate: true, amountKobo: again.amountKobo, balanceKobo: balanceOf(acct.accountId) } };
        if (!giftEligible(acct.accountId)) return { status: 403, body: { ok: false, message: 'Gifts unlock after your account is a day old or after you finish one game.' } };
        const totals = giftDayTotals(acct.accountId);
        if (totals.sent + amountKobo > GIFT_SEND_DAY_KOBO) return { status: 400, body: { ok: false, message: 'You can send ' + naira(Math.max(0, GIFT_SEND_DAY_KOBO - totals.sent)) + ' more in gifts today.' } };
        const recv = giftDayTotals(to);
        if (recv.received + amountKobo > GIFT_RECV_DAY_KOBO) return { status: 400, body: { ok: false, message: (namesStore.doc.names[to] || 'That player') + ' cannot receive more gifts today.' } };
        if (balanceOf(acct.accountId) < amountKobo) return { status: 400, body: { ok: false, message: 'Your wallet does not have enough for that gift.' } };
        const fromName = namesStore.doc.names[acct.accountId] || 'A player';
        const toName = namesStore.doc.names[to];
        const fundedPart = spendFundedFirst(acct.accountId, amountKobo);
        const debit = ledgerMove(acct.accountId, { id: 'gift-out:' + acct.accountId + ':' + giftId, kind: 'gift-sent',
          deltaKobo: -amountKobo, roomCode: 'WALLET', email: acct.email, otherName: toName, note, fundedPartKobo: fundedPart, why: 'Gift to ' + toName });
        if (!debit) return { status: 400, body: { ok: false, message: 'Your wallet does not have enough for that gift.' } };
        adjustFunded(acct.accountId, -fundedPart);
        const credit = ledgerMove(to, { id: 'gift-in:' + acct.accountId + ':' + giftId, kind: 'gift-received',
          deltaKobo: amountKobo, roomCode: 'WALLET', otherName: fromName, note, why: fromName + ' sent you ' + naira(amountKobo) });
        if (!credit) {
          ledgerMove(acct.accountId, { id: 'gift-undo:' + acct.accountId + ':' + giftId, kind: 'refund', deltaKobo: amountKobo, roomCode: 'WALLET', why: 'Gift could not land, returned' });
          adjustFunded(acct.accountId, fundedPart);
          return { status: 400, body: { ok: false, message: 'That gift could not be sent.' } };
        }
        adjustFunded(to, amountKobo);
        if (!balancesStore.doc.gifts) balancesStore.doc.gifts = {};
        balancesStore.doc.gifts[acct.accountId + ':' + giftId] = { from: acct.accountId, to, amountKobo, note, at: Date.now() };
        giftAuditPush({ kind: 'gift', from: acct.accountId, to, amountKobo, giftId, note });
        balancesStore.save();
        presenceSend(to, { type: 'gift', fromName, amountKobo, note });
        pushEvent(to, 'gift:' + acct.accountId + ':' + giftId, {
          title: 'Gift received',
          body: fromName + ' sent you ' + naira(amountKobo),
          url: '/',
          tag: 'whot-gift-' + acct.accountId + '-' + giftId
        });
        return { status: 200, body: { ok: true, amountKobo, balanceKobo: balanceOf(acct.accountId), message: 'You sent ' + naira(amountKobo) + ' to ' + toName + '. Balance: ' + naira(balanceOf(acct.accountId)) + '.' } };
      });
      if (out.status !== 200) giftAuditPush({ kind: 'gift', refused: true, from: acct.accountId, to, amountKobo, giftId, note, reason: out.body.message });
      json(res, out.status, out.body);
    });
    return;
  }
  const paySeatRoute = pathname.match(/^\/api\/rooms\/([A-Za-z0-9]+)\/pay-seat$/);
  if (paySeatRoute && req.method === 'POST') {
    guard(async () => {
      const acct = accountOf(req);
      if (!acct) { json(res, 401, { ok: false, message: 'Sign in to pay a seat.' }); return; }
      let body; try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false }); return; }
      const room = rooms.get(paySeatRoute[1].toUpperCase());
      const payId = String(body.payId || '');
      if (!room) { json(res, 404, { ok: false, message: 'No table with that code.' }); return; }
      if (!/^[A-Za-z0-9_-]{16,64}$/.test(payId)) { json(res, 400, { ok: false, message: 'That payment could not be sent. Try again.' }); return; }
      const targetIdReq = String(body.playerId || '');
      const existingPending = payments.findPending(room.code, targetIdReq);
      if (existingPending && paystack.enabled) {
        try { await confirmReference(existingPending.reference, 'pay-seat'); } catch (e) {}
      }
      const out = await withBalanceLock(() => {
        const payer = playerById(room, acct.accountId);
        const target = playerById(room, targetIdReq);
        const fail = (status, message) => {
          giftAuditPush({ kind: 'cover', refused: true, from: acct.accountId, to: target ? target.id : targetIdReq, amountKobo: stakeKobo(room), giftId: payId, reason: message });
          audit(room, 'seat-covered-refused', { from: acct.accountId, to: target && target.id, reason: message });
          return { status, body: { ok: false, message } };
        };
        if (target && target.paid && target.coveredRef === 'cover_' + payId) return { status: 200, body: { ok: true, duplicate: true, room: roomView(room, acct.accountId) } };
        if (!payer || payer.isBot) return fail(403, 'You are not seated at this table.');
        if (room.stakeNaira <= 0 || room.status !== 'lobby') return fail(400, 'This table is not taking seat payments.');
        if (!target || target.isBot || String(target.id).startsWith('g_') || target.id === acct.accountId) return fail(400, 'You can only pay for a signed-in player at this table.');
        if (target.paid) return fail(409, target.name + ' has already paid their seat.');
        // If target had an abandoned/unfinished checkout with a split wallet
        // reservation, return their reserved balance part before covering the seat.
        // Any late card settlement for that old checkout is auto-refunded by settlePayment.
        if (target.balanceStakeRef && target.balanceStakeKobo > 0) {
          releaseBalanceStake(room, target, 'Seat paid by another player, winnings part returned');
        }
        if (!giftEligible(acct.accountId)) return fail(403, 'Gifts unlock after your account is a day old or after you finish one game.');
        const amountKobo = stakeKobo(room);
        const totals = giftDayTotals(acct.accountId);
        if (totals.sent + amountKobo > GIFT_SEND_DAY_KOBO) return fail(400, 'You can send ' + naira(Math.max(0, GIFT_SEND_DAY_KOBO - totals.sent)) + ' more in gifts today.');
        if (giftDayTotals(target.id).received + amountKobo > GIFT_RECV_DAY_KOBO) return fail(400, target.name + ' cannot receive more gifts today.');
        if (balanceOf(acct.accountId) < amountKobo) return fail(400, 'Your wallet has ' + naira(balanceOf(acct.accountId)) + '. You need ' + naira(amountKobo) + ' to pay this seat.');
        const fundedPart = spendFundedFirst(acct.accountId, amountKobo);
        const entry = ledgerMove(acct.accountId, { id: 'stake:cover_' + payId, kind: 'stake', deltaKobo: -amountKobo,
          roomCode: room.code, gameKey: room.gameKey, email: acct.email, otherName: target.name, fundedPartKobo: fundedPart,
          why: 'Paid ' + target.name + "'s seat at table " + room.code });
        if (!entry) return fail(400, 'Your wallet does not have enough for that seat.');
        adjustFunded(acct.accountId, -fundedPart);
        target.paid = true; target.paidFromBalance = true; target.paymentRef = 'cover_' + payId;
        target.ready = false; target.readyAt = 0;
        target.balanceStakeKobo = amountKobo; target.balanceStakeRef = 'cover_' + payId;
        target.balanceFundedKobo = fundedPart; target.coveredBy = acct.accountId;
        target.coveredRef = 'cover_' + payId; target.coveredFundedKobo = fundedPart;
        room.rulesLocked = true;
        if (paidHumans(room).length === 1) room.stakeTestMode = payMode === 'test';
        giftAuditPush({ kind: 'cover', from: acct.accountId, to: target.id, amountKobo, giftId: payId });
        audit(room, 'seat-covered', { from: acct.accountId, to: target.id, amountKobo });
        announce(room, 'paid', (namesStore.doc.names[acct.accountId] || payer.name) + ' paid ' + target.name + "'s seat.", target.id);
        persistRooms(); maybeAutoStart(room); broadcast(room);
        return { status: 200, body: { ok: true, balanceKobo: balanceOf(acct.accountId), room: roomView(room, acct.accountId),
          message: 'You paid ' + target.name + "'s seat." } };
      });
      json(res, out.status, out.body);
    });
    return;
  }
  if (pathname === '/api/balance' && req.method === 'GET') {
    const acct = accountOf(req);
    if (!acct) { json(res, 401, { ok: false, error: 'auth', message: 'Sign in first.' }); return; }
    json(res, 200, balanceView(acct.accountId));
    return;
  }
  if (pathname === '/api/balance/withdraw' && req.method === 'POST') {
    guard(async () => {
      const acct = accountOf(req);
      if (!acct) { json(res, 401, { ok: false, error: 'auth', message: 'Sign in first.' }); return; }
      if (adminOps.isBanned(acct.accountId)) { json(res, 403, { ok: false, error: 'banned', message: 'Your account is suspended and cannot withdraw.' }); return; }
      let body;
      try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false, error: 'body', message: 'That request was not valid.' }); return; }
      // Check well before withdrawal (owner ruling 2026-12-27): bank
      // saved, amount inside withdrawable balance, and Paystack float
      // enough, all BEFORE any debit. A failed check moves nothing.
      if (payMode !== 'test') {
        const pre = balanceView(acct.accountId);
        const preBank = payouts.mine(acct.accountId).bank;
        if (!pre.bank || !preBank) { json(res, 409, { ok: false, error: 'bank', message: 'Add your bank first, then withdraw. Your money stays in your balance.' }); return; }
        const preFull = body.amountNaira == null || body.amountNaira === '';
        const preAmount = preFull ? pre.withdrawableKobo : Math.round(Number(body.amountNaira) * 100);
        if (Number.isFinite(preAmount) && preAmount > 0 && preAmount <= pre.withdrawableKobo) {
          const float = await adminPayouts.balance(true).catch(() => null);
          if (!float || !float.ok) { json(res, 503, { ok: false, error: 'float', message: 'We could not check the payout account just now. Nothing was taken from your balance. Try again in a minute.' }); return; }
          if (float.balanceKobo < preAmount + transferFeeKobo(preAmount)) {
            const current = balanceView(acct.accountId);
            json(res, 409, withdrawalLimitResponse(current.withdrawableKobo, float.balanceKobo));
            return;
          }
        }
      }
      const out = await withBalanceLock(() => {
        const view = balanceView(acct.accountId);
        const queueBank = payouts.mine(acct.accountId).bank;
        if (!view.bank || (payMode !== 'test' && !queueBank)) {
          return { status: 409, body: { ok: false, error: 'bank', message: 'Add your bank first, then withdraw. Your money stays in your balance.' } };
        }
        const full = body.amountNaira == null || body.amountNaira === '';
        const amountKobo = full ? view.withdrawableKobo : Math.round(Number(body.amountNaira) * 100);
        if (!Number.isFinite(amountKobo) || amountKobo <= 0) {
          return { status: 400, body: { ok: false, error: 'amount', message: 'Enter an amount to withdraw.' } };
        }
        if (!full && amountKobo < MIN_WITHDRAWAL_KOBO) {
          return { status: 400, body: { ok: false, error: 'amount', message: 'The smallest withdrawal is ₦100, or withdraw your full balance.' } };
        }
        if (amountKobo > view.withdrawableKobo) {
          return { status: 400, body: { ok: false, error: 'amount', message: 'You can withdraw ' + naira(view.withdrawableKobo) + '. Money you added with Fund account is for playing, and unused funded money can be refunded.' } };
        }
        const withdrawalId = 'wd_' + crypto.randomBytes(8).toString('hex');
        const entry = ledgerMove(acct.accountId, {
          id: 'withdraw:' + withdrawalId,
          kind: 'withdraw',
          deltaKobo: -amountKobo,
          roomCode: 'WALLET',
          gameKey: 'withdraw-' + withdrawalId,
          name: namesStore.doc.names[acct.accountId] || '',
          email: acct.email,
          why: 'Withdrawal to bank'
        });
        if (!entry) {
          return { status: 400, body: { ok: false, error: 'amount', message: 'That is more than your balance.' } };
        }
        const row = payouts.fromLedger({
          kind: 'prize',
          roomCode: 'WALLET',
          gameKey: 'withdraw-' + withdrawalId,
          playerId: 1,
          name: namesStore.doc.names[acct.accountId] || 'Player',
          accountId: acct.accountId,
          email: acct.email,
          amountKobo,
          testMode: payMode === 'test',
          why: 'Whot winnings withdrawal'
        });
        balancesStore.doc.withdrawals[withdrawalId] = {
          id: withdrawalId, accountId: acct.accountId, amountKobo,
          payoutId: row ? row.id : null, status: 'queued', at: Date.now(),
          // Auto path: one final player mail only, sent by reconcile
          // when Paystack reaches paid/failed. No queued mail.
          finalMailPending: payMode !== 'test' && !!(row && row.id),
          finalMailOwned: payMode !== 'test' && !!(row && row.id)
        };
        balancesStore.save();
        if (payMode === 'test' || !(row && row.id)) {
          sendHouseMail('Whot: withdrawal queued · ' + naira(amountKobo),
            ['A winnings withdrawal of ' + naira(amountKobo) + ' is queued.',
             'Player: ' + (namesStore.doc.names[acct.accountId] || 'Player'),
             'Open the Whot desk: ' + PUBLIC_URL + '/admin']).catch(() => {});
        }
        return { status: 200, payoutId: row ? row.id : null, withdrawalId, body: {
          ok: true, withdrawalId, amountKobo,
          balanceKobo: entry.balanceAfterKobo,
          message: 'Withdrawal queued. We pay it to your bank soon. Balance left: ' + naira(entry.balanceAfterKobo) + '.'
        } };
      });
      if (out.status === 200 && out.payoutId && payMode !== 'test') {
        try {
          const sent = await payouts.send(out.payoutId, 'auto-withdraw');
          // Paystack often answers pending, then success seconds
          // later. Verify a few times before answering or mailing,
          // so an instant transfer never gets a processing mail.
          for (const waitMs of [0, 600, 1200, 2400]) {
            reconcileWithdrawalRows();
            const cur = balancesStore.doc.withdrawals[out.withdrawalId];
            if (!cur || ['paid', 'failed', 'returned'].includes(cur.status)) break;
            if (waitMs) await new Promise((r) => setTimeout(r, waitMs));
            await payouts.check(out.payoutId).catch(() => null);
          }
          reconcileWithdrawalRows();
          const w = balancesStore.doc.withdrawals[out.withdrawalId];
          // Truth only: 'sent to your bank' means Paystack said success.
          // Pending is still moving, OTP has not moved at all, and a
          // failure puts the money back in the balance (reconcile did).
          if (w && w.status === 'paid') out.body.message = 'Withdrawal sent to your bank. Balance left: ' + naira(out.body.balanceKobo) + '.';
          else if (w && w.ps && w.ps.state === 'otp') out.body.message = 'Withdrawal is being released to your bank automatically. It has not reached your bank yet. Balance left: ' + naira(out.body.balanceKobo) + '.';
          else if (w && w.status === 'failed') { out.body.balanceKobo = balanceOf(acct.accountId); out.body.message = 'That withdrawal failed at Paystack, so the money is back in your balance: ' + naira(out.body.balanceKobo) + '.'; }
          else if (sent.ok) out.body.message = 'Withdrawal is processing at Paystack. We will email you when it reaches your bank. Balance left: ' + naira(out.body.balanceKobo) + '.';
        } catch (e) { /* stays queued, house mail already sent */ }
      }
      const finalW = out.withdrawalId ? balancesStore.doc.withdrawals[out.withdrawalId] : null;
      if (out.status === 200 && acct.email && !(finalW && finalW.finalMailOwned)) sendMailTo(acct.email, 'Whot withdrawal: ' + naira(out.body.amountKobo), [out.body.message, 'Table balance left: ' + naira(out.body.balanceKobo) + '.', PUBLIC_URL]).catch(() => {});
      json(res, out.status, out.body);
    });
    return;
  }
  if (pathname === '/api/balance/move-prize' && req.method === 'POST') {
    guard(async () => {
      const acct = accountOf(req);
      if (!acct) { json(res, 401, { ok: false, error: 'auth', message: 'Sign in first.' }); return; }
      let body;
      try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false, error: 'body', message: 'That request was not valid.' }); return; }
      const out = await withBalanceLock(() => {
        const prize = movablePrizes(acct.accountId).find((p) =>
          (body.payoutId && p.id === String(body.payoutId)) ||
          (body.gameKey && p.gameKey === String(body.gameKey)) ||
          (body.code && p.roomCode === String(body.code).toUpperCase()));
        if (!prize || !(prize.amountKobo > 0)) {
          return { status: 404, body: { ok: false, error: 'missing', message: 'No unpaid prize is waiting to move.' } };
        }
        const entry = ledgerMove(acct.accountId, {
          id: 'move:' + prize.id,
          kind: 'move-prize',
          deltaKobo: prize.amountKobo,
          roomCode: prize.roomCode,
          gameKey: prize.gameKey,
          name: namesStore.doc.names[acct.accountId] || '',
          email: acct.email,
          why: 'Moved unpaid prize from table ' + prize.roomCode + ' into winnings'
        });
        if (!entry) {
          return { status: 500, body: { ok: false, error: 'save', message: 'That move did not save. Try again.' } };
        }
        balancesStore.doc.movedPayouts[prize.id] = { accountId: acct.accountId, amountKobo: prize.amountKobo, at: Date.now() };
        balancesStore.save();
        return { status: 200, body: {
          ok: true, movedKobo: prize.amountKobo,
          balanceKobo: entry ? entry.balanceAfterKobo : balanceOf(acct.accountId),
          message: 'Moved ' + naira(prize.amountKobo) + ' into your winnings. Balance: ' + naira(entry ? entry.balanceAfterKobo : 0) + '.'
        } };
      });
      json(res, out.status, out.body);
    });
    return;
  }

  if (pathname === '/api/music' && req.method === 'GET') { json(res, 200, musicStore.publicInfo()); return; }
  if (pathname === '/api/voice/ice' && (req.method === 'GET' || req.method === 'POST')) {
    guard(() => voice.handleVoiceHttp(req, res, url, { rooms, identity, allow, readBody: readJson, json, env: process.env }));
    return;
  }
  if (pathname.startsWith('/music/') && req.method === 'GET') {
    if (musicStore.serve(req, res, pathname)) return;
    json(res, 404, { ok: false, error: 'not-found' }); return;
  }
  if (pathname.startsWith('/api/admin/music')) {
    guard(async () => {
      if (!adminToken()) { json(res, 503, { ok: false, error: 'locked', message: 'Admin is locked until KP_ADMIN_TOKEN is set.' }); return; }
      if (!adminOk(req)) { json(res, 401, { ok: false, error: 'auth', message: 'Open the desk first.' }); return; }
      try {
        if (pathname === '/api/admin/music' && req.method === 'GET') { json(res, 200, musicStore.adminInfo()); return; }
        if (pathname === '/api/admin/music/upload' && req.method === 'POST') {
          const name = decodeURIComponent(String(req.headers['x-file-name'] || 'track.mp3'));
          json(res, 200, await musicStore.upload(req, name)); return;
        }
        let body = {};
        try { body = await readJson(req); } catch (e) { body = {}; }
        if (pathname === '/api/admin/music/url' && req.method === 'POST') json(res, 200, await musicStore.setFromUrl(body.url));
        else if (pathname === '/api/admin/music/volume' && req.method === 'POST') json(res, 200, musicStore.setVolume(body.volume));
        else if (pathname === '/api/admin/music/reset' && req.method === 'POST') json(res, 200, musicStore.reset());
        else json(res, 405, { ok: false, error: 'method' });
      } catch (e) {
        json(res, e.status || 400, { ok: false, error: 'music', message: e.message || 'That track could not be used.' });
      }
    });
    return;
  }
  // ---- admin desk ------------------------------------------------------
  if (pathname.startsWith('/api/admin/totp/')) {
    guard(async () => {
      const action = pathname.slice('/api/admin/totp/'.length);
      const body = req.method === 'POST' ? await readJson(req).catch(() => ({})) : {};
      const out = adminTotp.handle(action, body, { tokenOk: tokenMatches(body.token || ''), sessionOk: adminOk(req), ip: clientIp(req) });
      json(res, out.status, out.body, out.issue ? { 'Set-Cookie': adminSetCookie() } : {});
    });
    return;
  }
  if (pathname === '/api/admin/lock' && req.method === 'POST') {
    const origin = req.headers.origin;
    if (origin) {
      let host = '';
      try { host = new URL(origin).host; } catch (e) { host = ''; }
      const expected = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
      if (!host || host.toLowerCase() !== expected.toLowerCase()) { json(res, 403, { ok: false, error: 'origin' }); return; }
    }
    if (adminOk(req)) { try { adminTotp.bumpGen(); } catch (e) { console.error('totp lock failed'); } }
    json(res, 200, { ok: true }, { 'Set-Cookie': 'whot_admin=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0' + (PUBLIC_URL.startsWith('https://') ? '; Secure' : '') });
    return;
  }
  if (pathname === '/api/admin/unlock' && req.method === 'POST') {
    if ((adminTotp.load() || {}).secret) { json(res, 401, { ok: false, message: 'Use your Authenticator code.' }); return; }
    guard(async () => {
      if (!adminToken()) { json(res, 503, { ok: false, error: 'locked', message: 'Admin is locked until KP_ADMIN_TOKEN is set.' }); return; }
      const ip = clientIp(req);
      const fail = ADMIN_FAILS.get(ip) || { n: 0, until: Date.now() + 15 * 60 * 1000 };
      if (Date.now() > fail.until) { fail.n = 0; fail.until = Date.now() + 15 * 60 * 1000; }
      if (fail.n >= 5) { json(res, 429, { ok: false, error: 'rate', message: 'Too many tries. Wait, then try again.' }); return; }
      let body;
      try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false, error: 'body' }); return; }
      if (!tokenMatches(body.token)) {
        fail.n += 1;
        ADMIN_FAILS.set(ip, fail);
        json(res, 401, { ok: false, error: 'auth', message: 'That key does not open the desk.' });
        return;
      }
      ADMIN_FAILS.delete(ip);
      json(res, 200, { ok: true }, { 'Set-Cookie': adminSetCookie() });
    });
    return;
  }
  if (bannersStore.handleRequest(req, res, pathname, url, guard)) return;
  if (adminOps.handleRequest(req, res, pathname, url, guard)) return;
  if (pathname === '/api/admin/queue' && req.method === 'GET') {
    if (!adminToken()) { json(res, 503, { ok: false, error: 'locked', message: 'Admin is locked until KP_ADMIN_TOKEN is set.' }); return; }
    if (!adminOk(req)) { json(res, 401, { ok: false, error: 'auth', message: 'Open the desk first.' }); return; }
    guard(async () => {
    await payouts.checkRefunds(0).catch(() => {});
    const view = payouts.view();
    const payoutRows = view.payouts.map((p) => {
      const details = p.accountId ? bankDetailsFor(p.accountId) : null;
      const masked = p.bank || p.claimedBank || null;
      const bank = masked || details ? {
        bankName: (masked && masked.bankName) || (details && details.bankName) || '',
        accountName: (masked && masked.accountName) || (details && details.accountName) || '',
        last4: (masked && masked.last4) || (details ? details.accountNumber.slice(-4) : ''),
        accountNumber: details && (!masked || details.accountNumber.slice(-4) === masked.last4) ? details.accountNumber : null
      } : null;
      return {
        id: p.id, kind: p.kind, roomCode: p.roomCode, amountKobo: p.amountKobo,
        status: p.status, name: p.name, why: p.why || null, email: p.email || null, note: p.note || null,
        testMode: !!p.testMode, bank, createdAt: p.createdAt, updatedAt: p.updatedAt,
        refundChoice: (refundDecision(p.id) || {}).choice || null,
        canRefundCard: p.kind === 'refund' && !!p.paymentRef && !REFUND_DONE.includes(p.status) &&
          !['sending', 'refund-pending'].includes(p.status) &&
          (!refundDecision(p.id) || refundDecision(p.id).choice === 'card'),
        canRefundWallet: p.kind === 'refund' && !!p.accountId && !String(p.accountId).startsWith('g_') &&
          !REFUND_DONE.includes(p.status) && !['sending', 'refund-pending'].includes(p.status) &&
          (!refundDecision(p.id) || refundDecision(p.id).choice === 'wallet')
      };
    });
    // Test-mode claims live on the room; surface them so the desk flow
    // can be proven end to end with no real money.
    for (const room of rooms.values()) {
      if (room.testClaimed && room.payoutId && !payoutRows.some((r) => r.id === room.payoutId && r.status === 'claimed')) {
        const row = payoutRows.find((r) => r.id === room.payoutId);
        if (row) row.status = 'claimed';
      }
    }
    for (const room of rooms.values()) {
      if (room.testPaid && room.payoutId) {
        const row = payoutRows.find((r) => r.id === room.payoutId);
        if (row) row.status = 'paid-manual';
      }
    }
    const moved = balancesStore.doc.movedPayouts || {};
    const withdrawalsByPayout = {};
    for (const w of Object.values(balancesStore.doc.withdrawals || {})) {
      if (w.payoutId) withdrawalsByPayout[w.payoutId] = w;
    }
    for (const row of payoutRows) {
      if (moved[row.id]) row.status = 'moved-to-balance';
      const w = withdrawalsByPayout[row.id];
      if (w) {
        row.withdrawalId = w.id;
        if (w.status === 'rejected') row.status = 'rejected';
        else if (w.status === 'paid') row.status = 'paid-manual';
        else if (row.status === 'test') row.status = 'claimed';
      }
    }
    const balanceRows = Object.values(balancesStore.doc.accounts || {})
      .sort((a, b) => (b.balanceKobo || 0) - (a.balanceKobo || 0))
      .map((a) => ({
        accountId: a.accountId, name: a.name || namesStore.doc.names[a.accountId] || '', email: a.email || null,
        balanceKobo: Math.max(0, a.balanceKobo || 0), joinedAt: a.firstSeenAt || null, referral: referralStats(a.accountId),
        ledger: (a.ledger || []).slice(-20).reverse()
      }));
    json(res, 200, {
      ok: true,
      housePercent: HOUSE,
      payoutMode: view.mode,
      payMode,
      balances: balanceRows,
      giftAudit: (balancesStore.doc.giftAudit || []).slice(-500).reverse(),
      payouts: payoutRows,
      rooms: [...rooms.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, 50).map((r) => ({
        code: r.code, status: r.status, stakeNaira: r.stakeNaira, rules: r.rules, rulesLocked: !!r.rulesLocked,
        players: r.players.map((p) => ({ name: p.name, isBot: !!p.isBot, paid: !!p.paid, connected: !!p.connected })),
        winnerName: r.winnerId ? ((playerById(r, r.winnerId) || {}).name || null) : null,
        prizeKobo: r.prizeKobo || 0,
        adminMail: r.adminMail || null,
        audit: r.audit.slice(-12),
        createdAt: r.createdAt
      })),
      adminMailOutbox: TEST ? adminMailOutbox.slice(-10) : undefined
    });
    });
    return;
  }
  if (pathname === '/api/admin/balance/credit' && req.method === 'POST') {
    guard(async () => {
      if (!adminOk(req)) { json(res, 401, { ok: false, error: 'auth', message: 'Open the desk first.' }); return; }
      let body; try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false, message: 'Bad request.' }); return; }
      const acct = balancesStore.doc.accounts && balancesStore.doc.accounts[body.accountId];
      const amountKobo = Math.round(Number(body.amountNaira) * 100);
      if (!acct || !(amountKobo > 0) || amountKobo > 5000000) { json(res, 400, { ok: false, message: 'Check account and amount.' }); return; }
      const entry = ledgerMove(body.accountId, { id: 'admin-credit:' + String(body.key || Date.now()), kind: 'admin-credit', deltaKobo: amountKobo, name: acct.name, email: acct.email || null, why: String(body.why || 'Admin credit to balance') });
      json(res, 200, { ok: true, balanceKobo: entry ? entry.balanceAfterKobo : balanceOf(body.accountId) });
    });
    return;
  }
  if (pathname === '/api/admin/payouts/manual' && req.method === 'POST') {
    guard(async () => {
      if (!adminOk(req)) { json(res, 401, { ok: false, error: 'auth', message: 'Open the desk first.' }); return; }
      let body;
      try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false, error: 'body' }); return; }
      const id = String(body.id || '');
      const manualRow = payouts.get(id);
      if (manualRow && manualRow.kind === 'refund') {
        json(res, 409, { ok: false, error: 'refund-choice', message: 'Use Refund to card or Refund to wallet for this row.' });
        return;
      }
      if ((balancesStore.doc.movedPayouts || {})[id]) {
        json(res, 409, { ok: false, error: 'moved', message: 'This prize was moved into the player winnings balance. Do not pay it again.' });
        return;
      }
      const withdrawal = Object.values(balancesStore.doc.withdrawals || {}).find((w) => w.payoutId === id);
      if (withdrawal && withdrawal.status === 'rejected') {
        json(res, 409, { ok: false, error: 'rejected', message: 'This withdrawal was rejected and credited back.' });
        return;
      }
      if (withdrawal && payMode === 'test') {
        withdrawal.status = 'paid';
        withdrawal.paidAt = Date.now();
        withdrawal.updatedAt = withdrawal.paidAt;
        balancesStore.save();
        json(res, 200, { ok: true, status: 'paid-manual', testMode: true });
        return;
      }
      const room = [...rooms.values()].find((r) => r.payoutId === id);
      if (payMode === 'test' && room && room.testClaimed) {
        room.testClaimed = false;
        room.testPaid = true;
        audit(room, 'test-mark-paid', {});
        persistRooms();
        json(res, 200, { ok: true, status: 'paid-manual', testMode: true });
        return;
      }
      const out = payouts.markManual(id, body.note || 'paid by hand');
      if (out.ok && withdrawal) {
        withdrawal.status = 'paid';
        withdrawal.paidAt = Date.now();
        withdrawal.updatedAt = withdrawal.paidAt;
        balancesStore.save();
      }
      json(res, out.ok ? 200 : 400, out.ok ? { ok: true, status: out.status } : { ok: false, error: out.error, message: out.message });
    });
    return;
  }
  if (pathname === '/api/admin/payouts/send' && req.method === 'POST') {
    guard(async () => {
      if (!adminOk(req)) { json(res, 401, { ok: false, error: 'auth', message: 'Open the desk first.' }); return; }
      let body;
      try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false, error: 'body' }); return; }
      const sendId = String(body.id || '');
      const sendRow = payouts.get(sendId);
      if (sendRow && sendRow.kind === 'refund') {
        json(res, 409, { ok: false, error: 'refund-choice', message: 'Use Refund to card or Refund to wallet for this row.' });
        return;
      }
      const sendWithdrawal = Object.values(balancesStore.doc.withdrawals || {}).find((w) => w.payoutId === sendId);
      if ((balancesStore.doc.movedPayouts || {})[sendId] || (sendWithdrawal && sendWithdrawal.status === 'rejected')) {
        json(res, 409, { ok: false, error: 'state', message: 'This payout is no longer payable from the queue.' });
        return;
      }
      const out = await payouts.send(sendId, 'desk');
      if (sendWithdrawal && ['paid', 'paid-manual'].includes(out.status)) {
        sendWithdrawal.status = 'paid';
        sendWithdrawal.paidAt = Date.now();
        sendWithdrawal.updatedAt = sendWithdrawal.paidAt;
        balancesStore.save();
      } else if (sendWithdrawal && ['sending', 'ongoing', 'pending', 'sent'].includes(out.status)) {
        sendWithdrawal.status = 'sent';
        sendWithdrawal.updatedAt = Date.now();
        balancesStore.save();
      }
      json(res, out.ok ? 200 : 400, out.ok ? { ok: true, status: out.status } : { ok: false, error: out.error, message: out.message });
    });
    return;
  }

  if (pathname === '/api/admin/payouts/reject' && req.method === 'POST') {
    guard(async () => {
      if (!adminOk(req)) { json(res, 401, { ok: false, error: 'auth', message: 'Open the desk first.' }); return; }
      let body;
      try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false, error: 'body' }); return; }
      const out = await withBalanceLock(() => {
        const id = String(body.id || '');
        const withdrawal = Object.values(balancesStore.doc.withdrawals || {})
          .find((w) => w.payoutId === id || w.id === id);
        if (!withdrawal) {
          return { status: 404, body: { ok: false, error: 'missing', message: 'Only a winnings withdrawal can be rejected back to the balance.' } };
        }
        if (withdrawal.status === 'rejected') {
          return { status: 200, body: { ok: true, status: 'rejected', already: true, balanceKobo: balanceOf(withdrawal.accountId) } };
        }
        if (withdrawal.status === 'paid') {
          return { status: 409, body: { ok: false, error: 'state', message: 'This withdrawal was already paid.' } };
        }
        const queueRow = withdrawal.payoutId ? payouts.get(withdrawal.payoutId) : null;
        if (queueRow && !['awaiting-bank', 'ready', 'claimed', 'failed', 'test'].includes(queueRow.status)) {
          return { status: 409, body: { ok: false, error: 'state', message: 'This withdrawal is already being paid (' + queueRow.status + '). It cannot be rejected back.' } };
        }
        withdrawal.status = 'rejected';
        withdrawal.rejectedAt = Date.now();
        withdrawal.note = String(body.note || '').slice(0, 200) || null;
        const entry = ledgerMove(withdrawal.accountId, {
          id: 'withdraw-reject:' + withdrawal.id,
          kind: 'withdraw-rejected',
          deltaKobo: withdrawal.amountKobo,
          roomCode: 'WALLET',
          gameKey: 'withdraw-' + withdrawal.id,
          why: 'Withdrawal rejected by the house, credited back'
        });
        if (withdrawal.fundedRestoreKobo) adjustFunded(withdrawal.accountId, withdrawal.fundedRestoreKobo);
        balancesStore.save();
        return { status: 200, body: {
          ok: true, status: 'rejected',
          balanceKobo: entry ? entry.balanceAfterKobo : balanceOf(withdrawal.accountId)
        } };
      });
      json(res, out.status, out.body);
    });
    return;
  }


  if (pathname === '/api/admin/payouts/refund-choice' && req.method === 'POST') {
    guard(async () => {
      if (!adminOk(req)) { json(res, 401, { ok: false, error: 'auth', message: 'Open the desk first.' }); return; }
      let body;
      try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false, error: 'body' }); return; }
      const id = String(body.id || '');
      const choice = String(body.choice || '');
      if (choice !== 'card' && choice !== 'wallet') {
        json(res, 400, { ok: false, error: 'choice', message: 'Pick card or wallet.' }); return;
      }
      // Decide and save first, under the balance lock, so two taps or
      // two admins can never send one refund down both roads.
      const decided = await withBalanceLock(() => {
        const row = payouts.get(id);
        if (!row) return { status: 404, body: { ok: false, error: 'missing', message: 'That payout is not in the queue.' } };
        if (row.kind !== 'refund') return { status: 400, body: { ok: false, error: 'kind', message: 'Only a refund row can go to card or wallet.' } };
        const existing = refundDecision(id);
        if (existing && existing.choice !== choice) {
          return { status: 409, body: { ok: false, error: 'already-chosen', choice: existing.choice,
            message: 'Already chosen: refund to ' + existing.choice + '. It cannot also go to ' + choice + '.' } };
        }
        if (!existing) {
          if (REFUND_DONE.includes(row.status)) {
            return { status: 409, body: { ok: false, error: 'state', message: 'This refund is already settled.' } };
          }
          if (['sending', 'refund-pending'].includes(row.status)) {
            return { status: 409, body: { ok: false, error: 'state', message: 'Paystack is already refunding this to the card.' } };
          }
          if (choice === 'wallet' && (!row.accountId || String(row.accountId).startsWith('g_'))) {
            return { status: 409, body: { ok: false, error: 'wallet', message: 'No wallet behind this refund. Refund to card.' } };
          }
          if (choice === 'card') {
            if (!row.paymentRef) {
              return { status: 409, body: { ok: false, error: 'card', message: 'No card payment behind this refund. Refund to wallet.' } };
            }
            const rec = payments.get(row.paymentRef);
            if (rec && Number(rec.amountKobo) !== Number(row.amountKobo)) {
              return { status: 409, body: { ok: false, error: 'amount', message: 'Card amount does not match this row. Refund to wallet, or check Paystack first.' } };
            }
            if (row.status === 'review') payouts.approve(id);
            if (!['ready', 'failed', 'test'].includes(payouts.get(id).status)) {
              return { status: 409, body: { ok: false, error: 'state', message: 'This refund cannot go to card now (' + payouts.get(id).status + ').' } };
            }
          }
          balancesStore.doc.refundDecisions[id] = {
            choice, at: Date.now(), amountKobo: row.amountKobo, accountId: row.accountId || null
          };
          balancesStore.save();
        }
        return { status: 200, row: payouts.get(id), decision: refundDecision(id), existed: !!existing };
      });
      if (!decided.row) { json(res, decided.status, decided.body); return; }
      const row = decided.row;
      if (choice === 'wallet') {
        const out = await withBalanceLock(() => {
          const decision = refundDecision(id);
          const entry = ledgerMove(row.accountId, {
            id: 'admin-refund-wallet:' + id,
            kind: 'refund',
            deltaKobo: row.amountKobo,
            roomCode: row.roomCode,
            name: row.name,
            email: row.email || null,
            why: 'Refund to wallet, house choice'
          });
          if (!entry) return { status: 500, body: { ok: false, error: 'wallet', message: 'Wallet credit did not land. Try again.' } };
          // Card money in the wallet is for play, like funded money.
          if (!decision.fundedApplied) {
            decision.fundedApplied = true;
            adjustFunded(row.accountId, row.amountKobo);
            balancesStore.save();
          }
          const fresh = payouts.get(id);
          let status = fresh.status;
          if (!REFUND_DONE.includes(status)) {
            const marked = payouts.markManual(id, 'Refund to wallet by house');
            if (!marked.ok) return { status: 409, body: { ok: false, error: 'state', message: marked.message || 'Wallet credited, row not closed. Tap again.' } };
            status = marked.status;
          }
          decision.status = status;
          balancesStore.save();
          return { status: 200, body: { ok: true, choice, status, already: !!decided.existed,
            balanceKobo: entry.balanceAfterKobo, message: 'Refunded to wallet.' } };
        });
        json(res, out.status, out.body);
        return;
      }
      // Card: the existing Paystack refund path. A retry after a
      // failed attempt goes to card again, never to wallet.
      if (REFUND_DONE.includes(row.status) || ['sending', 'refund-pending'].includes(row.status)) {
        json(res, 200, { ok: true, choice, status: row.status, already: true, message: 'Refund to card already started.' });
        return;
      }
      const sent = await payouts.send(id, 'desk-refund-card');
      const decision = refundDecision(id);
      if (decision) { decision.status = sent.status || payouts.get(id).status; balancesStore.save(); }
      json(res, sent.ok ? 200 : 400, {
        ok: !!sent.ok, choice, status: sent.status || payouts.get(id).status,
        message: sent.ok ? 'Refund sent to card.' : ((sent.message || 'Card refund failed.') + ' This row stays on card. Tap Refund to card to retry.')
      });
    });
    return;
  }

  if (pathname.startsWith('/fonts/')) {
    const base = path.basename(pathname);
    if (!/^[\w.-]+$/.test(base)) { res.writeHead(404); res.end(); return; }
    sendFile(res, path.join(FONT_DIR, base), 'public, max-age=604800');
    return;
  }
  if (pathname === '/manifest.webmanifest') {
    sendFile(res, path.join(PUBLIC, 'manifest.webmanifest'), 'public, max-age=86400');
    return;
  }
  if (pathname === '/install/ios.mobileconfig' && (req.method === 'GET' || req.method === 'HEAD')) {
    const signedPath = process.env.WHOT_MOBILECONFIG_SIGNED_PATH || path.join(DATA_DIR, 'ios.mobileconfig.signed');
    const signed = readSignedProfile(signedPath);
    const body = signed || Buffer.from(buildMobileconfigXml({ publicUrl: PUBLIC_URL }), 'utf8');
    res.writeHead(200, {
      'Content-Type': 'application/x-apple-aspen-config',
      'Content-Disposition': 'attachment; filename="Whot-Kolopoly.mobileconfig"',
      'Content-Length': body.length,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }
  if (pathname.startsWith('/icons/')) {
    const base = path.basename(pathname);
    if (!/^[\w.-]+$/.test(base)) { res.writeHead(404); res.end(); return; }
    sendFile(res, path.join(PUBLIC, 'icons', base), 'public, max-age=604800');
    return;
  }
  if (pathname.startsWith('/splash/')) {
    const base = path.basename(pathname);
    if (!/^[\w.-]+$/.test(base)) { res.writeHead(404); res.end(); return; }
    sendFile(res, path.join(PUBLIC, 'splash', base), 'public, max-age=604800');
    return;
  }
  if (pathname === '/sw.js') {
    try {
      const raw = fs.readFileSync(path.join(PUBLIC, 'sw.js'), 'utf8');
      const body = raw.replace(/__WHOT_SW_VERSION__/g, SW_VERSION);
      res.writeHead(200, {
        'Content-Type': 'text/javascript; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'Service-Worker-Allowed': '/',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(body);
    } catch (e) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
    }
    return;
  }
  if (pathname === '/style.css' || pathname === '/app.js' || pathname === '/gaps.css' || pathname === '/gaps.js' || pathname === '/voice.js' || pathname === '/voice.css' || pathname === '/install-guide.css' || pathname === '/install-guide.js' || pathname === '/admin.css' || pathname === '/admin.js' || pathname === '/banners.css' || pathname === '/banners.js' || pathname === '/admin-banners.js' || pathname === '/push.js') {
    sendFile(res, path.join(PUBLIC, pathname.slice(1)), 'no-cache');
    return;
  }
  if (pathname === '/install-guide.mp4') {
    const file = path.join(PUBLIC, 'install-guide.mp4');
    try {
      const stat = fs.statSync(file);
      const total = stat.size;
      const range = req.headers.range;
      const baseHeaders = {
        'Content-Type': 'video/mp4',
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'public, max-age=86400',
        'X-Content-Type': 'nosniff',
      };
      if (range && /^bytes=\d*-\d*$/.test(range)) {
        const [sStr, eStr] = range.replace(/^bytes=/, '').split('-');
        const start = sStr === '' ? Math.max(0, total - Number(eStr || 0)) : Number(sStr);
        const end = eStr === '' ? total - 1 : Math.min(total - 1, Number(eStr));
        if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= total) {
          res.writeHead(416, { 'Content-Range': 'bytes */' + total });
          res.end();
          return;
        }
        res.writeHead(206, Object.assign({}, baseHeaders, {
          'Content-Range': 'bytes ' + start + '-' + end + '/' + total,
          'Content-Length': String(end - start + 1),
        }));
        fs.createReadStream(file, { start, end }).pipe(res);
        return;
      }
      res.writeHead(200, Object.assign({}, baseHeaders, { 'Content-Length': String(total) }));
      fs.createReadStream(file).pipe(res);
    } catch (e) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
    }
    return;
  }
  if (pathname.startsWith('/vendor/')) {
    const base = path.basename(pathname);
    if (!/^[\w.-]+$/.test(base)) { res.writeHead(404); res.end(); return; }
    sendFile(res, path.join(PUBLIC, 'vendor', base), 'public, max-age=604800');
    return;
  }
  if (pathname === '/og.jpg') {
    sendFile(res, path.join(PUBLIC, 'og.jpg'), 'public, max-age=604800');
    return;
  }
  if (pathname.startsWith('/api/')) { json(res, 404, { ok: false, error: 'unknown' }); return; }
  const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Content-Type': 'nosniff' };
  if (pathname === '/admin') { headers['X-Robots-Tag'] = 'noindex'; headers['Cache-Control'] = 'no-store'; }
  res.writeHead(200, headers);
  res.end(fs.readFileSync(path.join(PUBLIC, 'index.html')));
});

// ---- WebSocket ---------------------------------------------------------
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024 });
musicBroadcast = (info) => {
  const msg = JSON.stringify(Object.assign({ type: 'music-changed' }, info));
  for (const client of wss.clients) { try { if (client.readyState === 1) client.send(msg); } catch (e) {} }
};
wss.on('connection', (ws) => {
  const rec = { ws, room: null, playerId: null };
  const helloTimer = setTimeout(() => { try { ws.close(4001, 'hello timeout'); } catch (e) { /* gone */ } }, 15000);
  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(String(raw)); } catch (e) { return; }
    if (msg.type === 'presence') {
      const who = identity({ headers: {} }, msg);
      if (!who) { sendTo(rec, { type: 'error', message: 'Enter your name first.' }); return; }
      clearTimeout(helloTimer);
      if (rec.presenceId && rec.presenceId !== who.id) {
        const old = presence.get(rec.presenceId);
        if (old) { old.delete(rec); if (!old.size) presence.delete(rec.presenceId); }
      }
      rec.presenceId = who.id;
      rec.presenceName = who.name || '';
      if (!presence.has(who.id)) presence.set(who.id, new Set());
      presence.get(who.id).add(rec);
      sendTo(rec, { type: 'presence', players: presenceList(), youId: who.id });
      broadcastPresence();
      return;
    }
    if (rec.presenceId && !rec.room) {
      if (msg.type === 'challenge') {
        const targetId = String(msg.targetId || '');
        const meName = rec.presenceName;
        if (!meName) { sendTo(rec, { type: 'error', message: 'Enter your name first.' }); return; }
        if (!targetId || targetId === rec.presenceId || !presence.has(targetId)) {
          sendTo(rec, { type: 'error', message: 'That player is not online now.' });
          return;
        }
        const target = presenceList().find((p) => p.id === targetId);
        if (!target || target.inGame) { sendTo(rec, { type: 'error', message: 'That player is in a game now.' }); return; }
        if (!allow('challenge:' + rec.presenceId, 10, 5 * 60 * 1000)) {
          sendTo(rec, { type: 'error', message: 'Too many challenges. Wait a bit.' });
          return;
        }
        const id = crypto.randomBytes(6).toString('hex');
        // Game settings picked by the challenger. A staked challenge links to a table the challenger already created.
        const maxPlayers = Math.min(6, Math.max(2, Math.round(Number(msg.maxPlayers) || 2)));
        const rules = engine.normalizeRules(msg.rules && typeof msg.rules === 'object' ? msg.rules : { mode: 'standard' });
        let code = null, stakeNaira = 0;
        if (msg.code) {
          const linked = rooms.get(String(msg.code).toUpperCase());
          if (!linked || linked.hostId !== rec.presenceId || linked.status !== 'lobby') {
            sendTo(rec, { type: 'error', message: 'That challenge table is not open.' });
            return;
          }
          if (linked.stakeNaira > 0 && String(targetId).startsWith('g_')) {
            sendTo(rec, { type: 'error', message: 'Guests cannot be challenged to a staked game. Send a free challenge instead.' });
            return;
          }
          code = linked.code;
          stakeNaira = linked.stakeNaira;
          challenges.set(id, { id, fromId: rec.presenceId, fromName: meName, toId: targetId, expiresAt: Date.now() + 120000, code, stakeNaira, maxPlayers: linked.maxPlayers, rules: linked.rules });
          presenceSend(targetId, { type: 'challenge_incoming', id, fromName: meName, stakeNaira, code, maxPlayers: linked.maxPlayers, rulesMode: linked.rules && linked.rules.mode === 'custom' ? 'custom' : 'standard' });
          sendTo(rec, { type: 'challenge_sent', id, toName: target.name });
          return;
        }
        challenges.set(id, { id, fromId: rec.presenceId, fromName: meName, toId: targetId, expiresAt: Date.now() + 30000, code: null, stakeNaira: 0, maxPlayers, rules });
        presenceSend(targetId, { type: 'challenge_incoming', id, fromName: meName, stakeNaira: 0, maxPlayers, rulesMode: rules && rules.mode === 'custom' ? 'custom' : 'standard' });
        sendTo(rec, { type: 'challenge_sent', id, toName: target.name });
        return;
      }
      if (msg.type === 'challenge_accept' || msg.type === 'challenge_decline') {
        const ch = challenges.get(String(msg.id || ''));
        if (!ch || ch.toId !== rec.presenceId) { sendTo(rec, { type: 'error', message: 'That challenge is no longer open.' }); return; }
        challenges.delete(ch.id);
        if (msg.type === 'challenge_decline' || Date.now() > ch.expiresAt) {
          presenceSend(ch.fromId, { type: 'challenge_declined', byName: rec.presenceName || 'That player' });
          return;
        }
        const hostRec = [...(presence.get(ch.fromId) || [])][0];
        if (!hostRec) { sendTo(rec, { type: 'error', message: 'The challenger went offline.' }); return; }
        const host = { id: ch.fromId, name: ch.fromName, email: null, account: !String(ch.fromId).startsWith('g_') };
        const guest = { id: rec.presenceId, name: rec.presenceName, email: null, account: !String(rec.presenceId).startsWith('g_') };
        if (ch.code) {
          // Staked (or linked) challenge: the table already exists. The challenged player joins it through the normal join path.
          const linked = rooms.get(ch.code);
          if (!linked || linked.status !== 'lobby') { sendTo(rec, { type: 'error', message: 'That challenge table is no longer open.' }); return; }
          presenceSend(ch.fromId, { type: 'challenge_accepted', code: linked.code });
          sendTo(rec, { type: 'challenge_accepted', code: linked.code });
          return;
        }
        const made = createRoom(host, { stakeNaira: 0, maxPlayers: ch.maxPlayers || 2, isPrivate: true, rules: ch.rules || { mode: 'standard' } });
        if (!made.room) { sendTo(rec, { type: 'error', message: 'The table could not be created.' }); return; }
        const joined = joinRoom(made.room, guest);
        if (joined.status !== 200) { sendTo(rec, { type: 'error', message: joined.body.message }); return; }
        presenceSend(ch.fromId, { type: 'challenge_accepted', code: made.room.code });
        sendTo(rec, { type: 'challenge_accepted', code: made.room.code });
        broadcastPresence();
        return;
      }
      sendTo(rec, { type: 'error', message: 'Unknown message.' });
      return;
    }
    if (!rec.room) {
      if (msg.type !== 'hello') { sendTo(rec, { type: 'error', message: 'Say hello first.' }); return; }
      clearTimeout(helloTimer);
      const room = rooms.get(String(msg.code || '').toUpperCase());
      if (!room) { sendTo(rec, { type: 'error', message: 'No table with that code.' }); return; }
      const who = identity({ headers: {} }, msg);
      if (!who || !who.name) { sendTo(rec, { type: 'error', message: 'Enter your name, or sign in with your email.' }); return; }
      const joined = joinRoom(room, who);
      if (joined.status !== 200) { sendTo(rec, { type: 'error', message: joined.body.message }); return; }
      rec.room = room;
      rec.playerId = who.id;
      if (!sockets.has(room.code)) sockets.set(room.code, new Set());
      sockets.get(room.code).add(rec);
      const player = playerById(room, who.id);
      player.connected = true;
      player.disconnectedAt = null;
      if (player.afkBot) {
        player.afkBot = false;
        announce(room, 'reclaim', player.name + ' is back and holding the seat again.', player.id);
      }
      room.bootHold = false;
      if (room.pausedFor === who.id && room.pauseKind !== 'vote') {
        resumeTurn(room);
        announce(room, 'resumed', player.name + ' reconnected. The match continues.', player.id);
      }
      if (room.status === 'playing' && !room.pausedFor && room.game) {
        if (room.stakeNaira > 0) {
          const away = room.players.find((pl) => !pl.isBot && !pl.connected && !(room.game.eliminated || []).includes(pl.id));
          if (away) {
            freezeTurn(room, away.id, 'reconnect');
            announce(room, 'paused', away.name + ' is still away. The match is paused for reconnect.', away.id);
          }
        } else {
          setTurnClock(room);
        }
      }
      audit(room, 'connected', { playerId: who.id });
      persistRooms();
      broadcastPresence();
      sendTo(rec, { type: 'room', room: roomView(room, who.id) });
      broadcast(room);
      return;
    }
    const room = rec.room;
    const playerId = rec.playerId;
    const fail = (message) => sendTo(rec, { type: 'error', message });
    if (voice.isVoiceMessage(msg.type)) {
      voice.handleVoiceSignal(rec, msg, { sockets, sendTo, allow });
      return;
    }
    switch (msg.type) {
      case 'tease': {
        const tCfg = adminOps.getSettings().teases;
        const EMOJIS = Array.isArray(tCfg.emojis) && tCfg.emojis.length ? tCfg.emojis : ['😂', '🔥', '👀', '😤', '👏'];
        const PRESETS = Array.isArray(tCfg.presets) ? tCfg.presets : [];
        const emoji = msg.e != null && Number.isInteger(msg.e) && msg.e >= 0 && msg.e < EMOJIS.length;
        const text = emoji ? EMOJIS[msg.e]
          : (msg.emoji && EMOJIS.includes(String(msg.emoji))) ? String(msg.emoji)
          : (Number.isInteger(msg.i) && msg.i >= 0 && msg.i < PRESETS.length ? PRESETS[msg.i] : '');
        if (!text) break;
        if (!allow('tease:' + playerId, 6, 30000)) break;
        const who = playerById(room, playerId);
        const out = JSON.stringify({ type: 'tease', from: who ? who.name : 'Player', fromId: playerId, text, emoji });
        for (const peer of (sockets.get(room.code) || [])) { try { peer.ws.send(out); } catch (e) {} }
        break;
      }
      case 'ready': {
        if (room.status !== 'lobby') { fail('This match has already started.'); break; }
        if (room.stakeNaira <= 0) break;
        const player = playerById(room, playerId);
        if (!player || player.isBot) break;
        if (!player.paid) { fail('Pay your stake first.'); break; }
        const wantReady = msg.ready !== false;
        player.ready = wantReady;
        player.readyAt = wantReady ? Date.now() : 0;
        audit(room, 'ready', { playerId, ready: wantReady });
        if (wantReady) announce(room, 'ready', player.name + ' is ready.', playerId);
        persistRooms();
        broadcast(room);
        if (wantReady) maybeAutoStart(room);
        break;
      }
      case 'start': {
        const out = tryStart(room, playerId);
        if (!out.ok) fail(out.message);
        break;
      }
      case 'add_bot': {
        if (room.hostId !== playerId) { fail('Only the host can add a bot.'); break; }
        if (room.stakeNaira > 0) { fail('Bots cannot sit at a staked table.'); break; }
        if (room.status !== 'lobby') { fail('The match has already started.'); break; }
        if (room.players.length >= room.maxPlayers) { fail('This table is full.'); break; }
        const used = new Set(room.players.map((p) => p.name));
        const name = BOT_NAMES.find((n) => !used.has(n)) || 'Bot ' + (room.players.length + 1);
        room.players.push({ id: 'bot_' + crypto.randomBytes(4).toString('hex'), name, email: null, isBot: true, paid: false, connected: true, afkBot: false, timeoutCount: 0 });
        audit(room, 'bot-added', { name });
        persistRooms();
        broadcast(room);
        break;
      }
      case 'call_last_card': {
        if (room.status !== 'playing' || !room.game || room.game.finished) { fail('The match is not running.'); break; }
        const out = engine.callLastCard(room.game, playerId);
        if (!out.ok) { fail(out.message); break; }
        const who = playerById(room, playerId);
        audit(room, 'call-last-card', { playerId });
        announce(room, 'last-card', (who ? who.name : 'Player') + ' called Last Card!', playerId);
        persistRooms();
        broadcast(room);
        break;
      }
      case 'catch_last_card': {
        if (room.status !== 'playing' || !room.game || room.game.finished) { fail('The match is not running.'); break; }
        const targetId = String(msg.targetId || '');
        const out = engine.catchLastCard(room.game, playerId, targetId);
        if (!out.ok) { fail(out.message); break; }
        const catcher = playerById(room, playerId);
        const target = playerById(room, targetId);
        audit(room, 'catch-last-card', { catcherId: playerId, targetId, drawn: out.drawn });
        announce(room, 'last-card-caught', (catcher ? catcher.name : 'Opponent') + ' caught ' + (target ? target.name : 'a player') + '! Pick ' + out.drawn + '.', playerId);
        if (room.game.finished) {
          finishRoom(room);
        } else {
          persistRooms();
          broadcast(room);
        }
        break;
      }
      case 'set_rules': {
        if (room.hostId !== playerId) { fail('Only the host can change the rules.'); break; }
        if (room.status !== 'lobby') { fail('The match has already started.'); break; }
        if (room.rulesLocked) { fail('Rules are locked. A stake has been paid at this table.'); break; }
        room.rules = engine.normalizeRules(msg.rules || {});
        audit(room, 'rules', { rules: room.rules });
        announce(room, 'rules', 'Table rules updated.', null);
        persistRooms();
        broadcast(room);
        break;
      }
      case 'play': {
        if (room.status === 'finished') break;
        if (room.status !== 'playing' || !room.game) { fail('The match is not running.'); break; }
        if (room.pausedFor) { fail('The match is paused.'); break; }
        const player = playerById(room, playerId);
        if (player && player.afkBot) player.afkBot = false;
        const out = doPlay(room, playerId, String(msg.cardId || ''), msg.calledShape ? String(msg.calledShape) : null);
        if (!out.ok) fail(out.message || 'That card cannot be played now.');
        else if (player) player.acted = true;
        break;
      }
      case 'draw': {
        if (room.status === 'finished') break;
        if (room.status !== 'playing' || !room.game) { fail('The match is not running.'); break; }
        if (room.pausedFor) { fail('The match is paused.'); break; }
        const player = playerById(room, playerId);
        if (player && player.afkBot) player.afkBot = false;
        const out = doDraw(room, playerId);
        if (!out.ok) fail(out.message || 'You cannot pick from the Market now.');
        else if (player) player.acted = true;
        break;
      }
      case 'pause_request': {
        if (room.status !== 'playing' || !room.game) { fail('The match is not running.'); break; }
        if (room.pausedFor) { fail('The match is already paused.'); break; }
        if (room.pauseVote) { fail('A pause request is already open.'); break; }
        const requester = playerById(room, playerId);
        const others = room.players.filter((p) => !p.isBot && p.id !== playerId && p.connected &&
          !(room.game.eliminated || []).includes(p.id));
        if (!others.length) {
          freezeTurn(room, playerId, 'vote');
          announce(room, 'paused', 'Game paused by ' + (requester ? requester.name : 'a player') + '.', playerId);
          persistRooms();
          broadcast(room);
          break;
        }
        room.pauseVote = {
          byId: playerId,
          byName: requester ? requester.name : 'A player',
          needed: others.map((p) => p.id),
          approvals: [],
          expiresAt: Date.now() + 20000
        };
        announce(room, 'pause-request', room.pauseVote.byName + ' wants to pause the game.', playerId);
        persistRooms();
        broadcast(room);
        break;
      }
      case 'pause_vote': {
        const vote = room.pauseVote;
        if (!vote) { fail('No pause request is open.'); break; }
        if (!vote.needed.includes(playerId)) { fail('This pause request is not waiting on you.'); break; }
        if (msg.approve !== true) {
          room.pauseVote = null;
          announce(room, 'pause-declined', 'Pause declined. Keep playing.', playerId);
          persistRooms();
          broadcast(room);
          break;
        }
        if (!vote.approvals.includes(playerId)) vote.approvals.push(playerId);
        if (vote.approvals.length >= vote.needed.length) {
          const byId = vote.byId;
          const byName = vote.byName;
          room.pauseVote = null;
          freezeTurn(room, byId, 'vote');
          announce(room, 'paused', 'Game paused. ' + byName + ' asked for the break.', byId);
        }
        persistRooms();
        broadcast(room);
        break;
      }
      case 'resume': {
        if (!room.pausedFor || room.pauseKind !== 'vote') { fail('The game is not on an agreed pause.'); break; }
        resumeTurn(room);
        announce(room, 'resumed', 'Game resumed. Good luck.', playerId);
        persistRooms();
        broadcast(room);
        break;
      }
      case 'reclaim': {
        const player = playerById(room, playerId);
        if (player && player.afkBot) {
          player.afkBot = false;
          announce(room, 'reclaim', player.name + ' is holding the seat again.', playerId);
          setTurnClock(room);
          persistRooms();
          broadcast(room);
        }
        break;
      }
      case 'kick': {
        if (room.hostId !== playerId) { fail('Only the host can remove a player.'); break; }
        if (room.status !== 'lobby') { fail('Players can only be removed before the match starts.'); break; }
        const targetId = String(msg.playerId || '');
        if (!targetId || targetId === playerId) { fail('Pick another player to remove.'); break; }
        const target = playerById(room, targetId);
        if (!target) { fail('That player is not at this table.'); break; }
        if (target.paid && target.paymentRef) queueRefund(room, target, target.paymentRef, 'Removed by the host before the match started');
        else releaseBalanceStake(room, target, 'Removed by the host, winnings part returned');
        room.players = room.players.filter((pl) => pl.id !== targetId);
        audit(room, 'kicked', { playerId: targetId, by: playerId });
        announce(room, 'kicked', target.name + ' was removed from the table.', targetId);
        persistRooms();
        broadcast(room);
        break;
      }
      case 'leave': {
        voice.onVoiceLeave(room, playerId, { sockets, sendTo });
        const out = leaveRoom(room, playerId, true);
        if (!out.ok) fail(out.message);
        else sendTo(rec, { type: 'left' });
        break;
      }
      case 'rematch': {
        const out = rematch(room, playerId);
        if (!out.ok) fail(out.message);
        break;
      }
      default:
        fail('Unknown message.');
    }
  });
  ws.on('close', () => {
    clearTimeout(helloTimer);
    if (rec.presenceId) {
      const set = presence.get(rec.presenceId);
      if (set) { set.delete(rec); if (!set.size) presence.delete(rec.presenceId); }
      broadcastPresence();
    }
    const room = rec.room;
    if (!room) return;
    const set = sockets.get(room.code);
    if (set) set.delete(rec);
    const stillHere = set && [...set].some((r) => r.playerId === rec.playerId);
    if (stillHere) return;
    voice.onVoiceLeave(room, rec.playerId, { sockets, sendTo });
    const player = playerById(room, rec.playerId);
    if (!player || player.isBot) return;
    player.connected = false;
    player.disconnectedAt = Date.now();
    if (room.status === 'lobby') { player.ready = false; player.readyAt = 0; }
    audit(room, 'disconnected', { playerId: rec.playerId, status: room.status });
    if (room.status === 'playing' && !room.pausedFor && room.game) {
      const isCurrent = engine.currentPlayerId(room.game) === rec.playerId;
      if (room.stakeNaira > 0) {
        freezeTurn(room, rec.playerId, 'reconnect');
        announce(room, 'paused', player.name + ' disconnected. The match is paused for reconnect.', rec.playerId);
      } else if (isCurrent) {
        freezeTurn(room, rec.playerId, 'offline');
        announce(room, 'paused', player.name + ' disconnected. Their turn timer is frozen until they reconnect.', rec.playerId);
      } else {
        announce(room, 'away', player.name + ' disconnected.', rec.playerId);
      }
    }
    persistRooms();
    broadcast(room);
  });
});

// ---- timers, bots, sweep ----------------------------------------------
function roomLastActivityAt(room) {
  let latest = Number(room.createdAt) || 0;
  const bump = (t) => { const n = Number(t); if (Number.isFinite(n) && n > latest) latest = n; };
  bump(room.lastActivityAt);
  bump(room.startedAt);
  if (room.lastEvent) bump(room.lastEvent.at);
  if (Array.isArray(room.audit) && room.audit.length) bump(room.audit[room.audit.length - 1].at);
  if (Array.isArray(room.feed) && room.feed.length) bump(room.feed[room.feed.length - 1].at);
  for (const p of room.players || []) bump(p.joinedAt);
  return latest;
}
function closeIdleFreeRoom(room, now) {
  if (!room || room.stakeNaira !== 0) return false;
  if (room.status !== 'playing' && room.status !== 'lobby') return false;
  const lastAt = roomLastActivityAt(room);
  if (!lastAt || now - lastAt <= FREE_IDLE_MS) return false;
  const fromStatus = room.status;
  const reason = 'This table closed after 12 hours without play.';
  room.status = 'cancelled';
  room.voidReason = reason;
  if (room.game) {
    room.game.finished = true;
    room.game.finishReason = 'idle-closed';
    room.game.winnerId = null;
  }
  room.winnerId = null;
  room.turnDeadline = null;
  room.pauseVote = null;
  room.pausedFor = null;
  room.pauseKind = null;
  room.pauseUntil = null;
  audit(room, 'idle-closed', { fromStatus, idleMs: now - lastAt });
  announce(room, 'idle-closed', reason, null);
  persistRooms();
  broadcast(room);
  return true;
}
function tickRoom(room) {
  const now = Date.now();
  if (room.status === 'lobby') {
    if (room.stakeNaira === 0) {
      closeIdleFreeRoom(room, now);
      return;
    }
    // A staked lobby nobody finished after 2 hours closes and refunds.
    // Any lobby older than 12 hours closes too, paid or not, so the open
    // list only ever shows tables that are really open. Refunds below
    // run the same either way; no money is dropped by the cleanup.
    const holdsMoney = paidHumans(room).length > 0 ||
      room.players.some((p) => !p.paid && p.balanceStakeRef && p.balanceStakeKobo > 0);
    if (room.stakeNaira > 0 && ((now - room.createdAt > 2 * 60 * 60 * 1000 && holdsMoney)
      || now - room.createdAt > 12 * 60 * 60 * 1000)) {
      for (const p of room.players) {
        if (p.paid && p.paymentRef) queueRefund(room, p, p.paymentRef, 'Table did not start in time');
        else releaseBalanceStake(room, p, 'Table did not start in time, winnings part returned');
      }
      room.status = 'cancelled';
      audit(room, 'lobby-expired', {});
      persistRooms();
      broadcast(room);
    }
    return;
  }
  if (room.status !== 'playing' || !room.game || room.game.finished) return;
  if (room.stakeNaira === 0 && closeIdleFreeRoom(room, now)) return;
  if (room.pauseVote && now > room.pauseVote.expiresAt) {
    const byName = room.pauseVote.byName;
    room.pauseVote = null;
    announce(room, 'pause-declined', 'Pause request from ' + byName + ' timed out. Keep playing.', null);
    persistRooms();
    broadcast(room);
  }
  if (room.pausedFor) {
    if (room.pauseKind === 'vote' || room.pauseKind === 'offline') return;
    if (room.bootHold) {
      if (!room.pauseUntil || now > room.pauseUntil) {
        room.pauseUntil = now + RECONNECT_MS;
        persistRooms();
        broadcast(room);
      }
      return;
    }
    if (room.pauseUntil && now > room.pauseUntil) {
      const gone = room.pausedFor;
      room.pausedFor = null;
      room.pauseUntil = null;
      const goneName = ((playerById(room, gone) || {}).name || 'A player');
      if (room.stakeNaira > 0 && room.game && (room.game.turnCount || 0) === 0) {
        voidStakedRoom(room, 'Match voided: ' + goneName + ' was absent at the start. All stakes have been refunded.', 'absent-at-start', gone);
        return;
      }
      announce(room, 'forfeit', goneName + ' did not reconnect in time.', gone);
      doForfeit(room, gone, 'reconnect-timeout');
      // Another staked player still away: pause again for them.
      if (room.status === 'playing' && room.stakeNaira > 0) {
        const away = room.players.find((p) => !p.isBot && !p.connected && !(room.game.eliminated || []).includes(p.id));
        if (away) {
          room.turnRemainingMs = TURN_MS;
          freezeTurn(room, away.id, 'reconnect');
          persistRooms();
          broadcast(room);
        }
      }
    }
    return;
  }
  // Automatic AFK bot takeover is off: human seats stay human, and an
  // offline active player's clock is frozen instead (see setTurnClock).
  const currentId = engine.currentPlayerId(room.game);
  const current = playerById(room, currentId);
  if (!current) return;
  if (!current.isBot && !current.connected && room.stakeNaira > 0) {
    freezeTurn(room, currentId, 'reconnect');
    announce(room, 'paused', current.name + ' is offline. The match is paused for reconnect.', currentId);
    persistRooms();
    broadcast(room);
    return;
  }
  if (!current.isBot && !current.connected && room.stakeNaira === 0) {
    freezeTurn(room, currentId, 'offline');
    announce(room, 'paused', current.name + ' is offline. Their turn timer is frozen until they reconnect.', currentId);
    persistRooms();
    broadcast(room);
    return;
  }
  const botControlled = current.isBot;
  if (botControlled) {
    if (room.botDueAt && now < room.botDueAt) return;
    const move = bot.chooseMove(room.game, currentId);
    if (move && move.type === 'play') {
      const out = doPlay(room, currentId, move.cardId, move.calledShape || null);
      if (!out.ok) doDraw(room, currentId);
    } else {
      doDraw(room, currentId);
    }
    return;
  }
  if (room.turnDeadline && now > room.turnDeadline) {
    if (room.stakeNaira === 0) {
      audit(room, 'turn-timeout', { playerId: currentId });
      announce(room, 'timeout', current.name + ' ran out of time and picks from the Market.', currentId);
      doDraw(room, currentId);
    } else {
      current.timeoutCount = (current.timeoutCount || 0) + 1;
      audit(room, 'turn-timeout', { playerId: currentId, count: current.timeoutCount });
      if (current.timeoutCount >= 3) {
        if (!current.acted && (room.game.turnCount || 0) <= 3) {
          voidStakedRoom(room, 'Match voided: ' + current.name + ' never played a turn. All stakes have been refunded.', 'never-acted', currentId);
          return;
        }
        announce(room, 'forfeit', current.name + ' timed out three times and forfeits the match.', currentId);
        doForfeit(room, currentId, 'three-timeouts');
      } else {
        announce(room, 'timeout', current.name + ' ran out of time and picks from the Market. Timeout ' + current.timeoutCount + ' of 3.', currentId);
        doDraw(room, currentId);
      }
    }
  }
}
// One truth for a withdrawal: the payout row Paystack was actually
// called on. Auto-withdraw sends through the payout queue (reference
// kpw_...), while the admin desk sends through admin-payouts
// (reference kpwd_...). Without this sync the withdrawal record knew
// nothing of the auto transfer, the admin Check status had nothing to
// check, and an admin Send could pay the same withdrawal a second
// time under the other reference. Syncing w.ps from the queue row
// makes Check status verify the real reference and blocks admin Send
// while Paystack holds it. A failed transfer returns the money to the
// balance once (same ledger id as manual return, so never twice).
function reconcileWithdrawalRows() {
  const all = balancesStore.doc.withdrawals || {};
  let changed = false;
  for (const w of Object.values(all)) {
    if (!w || !w.payoutId) continue;
    const row = payouts.get(w.payoutId);
    if (!row || !row.transferRef) continue;
    const attempted = (row.attempts || 0) > 0 || ['sending', 'otp', 'paid', 'failed'].includes(row.status);
    if (!attempted) continue;
    // Admin-desk transfers carry their own reference (kpwd_...). The
    // queue row is only a mirror then; never overwrite that reference
    // or drive status from the mirror, or later webhooks stop matching.
    if (w.ps && w.ps.reference && w.ps.reference !== row.transferRef) continue;
    if (!w.ps || w.ps.reference !== row.transferRef) {
      w.ps = Object.assign({}, w.ps || {}, { reference: row.transferRef, attempts: row.attempts || 1 });
      changed = true;
    }
    const before = w.status + '/' + (w.ps.state || '');
    if (row.status === 'paid' || row.status === 'paid-manual') {
      if (w.status !== 'paid') { w.status = 'paid'; w.paidAt = w.paidAt || Date.now(); }
      w.ps.state = 'paid';
      if (w.finalMailPending && !w.finalMailedAt) {
        w.finalMailedAt = Date.now(); w.finalMailPending = false; changed = true;
        const acct = (balancesStore.doc.accounts || {})[w.accountId];
        if (acct && acct.email) sendMailTo(acct.email, 'Whot withdrawal sent: ' + naira(w.amountKobo),
          ['Withdrawal sent to your bank: ' + naira(w.amountKobo) + '.',
           'Balance left: ' + naira(balanceOf(w.accountId)) + '.', PUBLIC_URL]).catch(() => {});
      }
    } else if (row.status === 'otp') {
      if (!['paid', 'returned', 'failed'].includes(w.status)) w.status = 'processing';
      w.ps.state = 'otp';
      if (!w.otpMailedAt) {
        w.otpMailedAt = Date.now();
        sendHouseMail('Whot: withdrawal held at Paystack · ' + naira(w.amountKobo),
          ['Paystack is holding a withdrawal of ' + naira(w.amountKobo) + '. It has not reached the bank.',
           'Auto release without OTP is being tried by the sweep. Use Check status in the desk to see the truth.',
           'Open the Whot desk: ' + PUBLIC_URL + '/admin']).catch(() => {});
      }
    } else if (row.status === 'sending') {
      if (!['paid', 'returned', 'failed'].includes(w.status)) w.status = 'processing';
      if (w.ps.state !== 'otp') w.ps.state = 'processing';
    } else if (row.status === 'failed') {
      if (!['paid', 'returned'].includes(w.status)) {
        w.status = 'failed'; w.failedAt = w.failedAt || Date.now();
        w.note = row.lastError || w.note || 'Transfer failed at Paystack.';
        w.ps.state = 'failed'; w.ps.failReason = w.note;
        if (!w.refundedAt) {
          ledgerMove(w.accountId, {
            id: 'withdraw-reject:' + w.id, kind: 'withdraw-rejected',
            deltaKobo: w.amountKobo, roomCode: 'WALLET', gameKey: 'withdraw-' + w.id,
            why: 'Withdrawal returned to winnings: ' + w.note
          });
          w.refundedAt = Date.now();
          if (w.finalMailPending) { w.finalMailedAt = Date.now(); w.finalMailPending = false; }
          sendHouseMail('Whot: withdrawal failed · ' + naira(w.amountKobo),
            ['A withdrawal of ' + naira(w.amountKobo) + ' failed at Paystack and returned to the player balance.',
             'Reason: ' + w.note,
             'Open the Whot desk: ' + PUBLIC_URL + '/admin']).catch(() => {});
          const acct = (balancesStore.doc.accounts || {})[w.accountId];
          if (acct && acct.email) sendMailTo(acct.email, 'Whot withdrawal returned: ' + naira(w.amountKobo),
            ['That withdrawal failed at Paystack, so ' + naira(w.amountKobo) + ' is back in your Whot balance.',
             'Balance: ' + naira(balanceOf(w.accountId)) + '.', PUBLIC_URL]).catch(() => {});
        }
      }
    }
    if (w.status + '/' + (w.ps.state || '') !== before) { w.updatedAt = Date.now(); changed = true; }
  }
  if (changed) balancesStore.save();
  return changed;
}
function sweep() {
  for (const room of rooms.values()) {
    try { tickRoom(room); } catch (e) { console.log('Whot tick failed for ' + room.code + '.'); }
    if (room.status === 'finished' && room.stakeNaira > 0 && !room.adminMailed && process.env.RESEND_API_KEY) {
      if (!room.adminMail || Date.now() - room.adminMail.at > 5 * 60 * 1000) sendAdminMail(room).catch(() => {});
    }
  }
}
const tickTimer = setInterval(sweep, 400);
if (tickTimer.unref) tickTimer.unref();
const moneyTimer = setInterval(() => {
  try { reconcileWithdrawalRows(); } catch (e) { /* next tick */ }
  if (!paystack.enabled) return;
  payments.pendingOlderThan(Number(process.env.KP_SWEEP_AGE_MS) || 60000).slice(0, 5).forEach((rec) => {
    confirmReference(rec.reference, 'sweep').catch(() => {});
  });
  payouts.sweep(Number(process.env.KP_SWEEP_AGE_MS) || 60000)
    .then(() => { try { reconcileWithdrawalRows(); } catch (e) { /* next tick */ } })
    .catch(() => {});
}, Number(process.env.KP_SWEEP_INTERVAL_MS) || 30000);
try { reconcileWithdrawalRows(); } catch (e) { /* first timer tick retries */ }
if (moneyTimer.unref) moneyTimer.unref();
const dvaTimer = setInterval(() => {
  if (dva.enabled) dva.reconcile().catch(() => {});
}, Number(process.env.WHOT_DVA_SWEEP_MS) || 10 * 60 * 1000);
if (dvaTimer.unref) dvaTimer.unref();
if (dva.enabled) dva.adoptKiji().catch(() => {});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log('Whot listening on ' + HOST + ':' + PORT + ' (house ' + HOUSE + '%, payments ' + payMode + ', payouts ' + (process.env.KP_PAYOUT_MODE === 'auto' ? 'auto' : 'manual') + ').');
    console.log(payMode === 'redirect'
      ? 'Paystack is set up. Payments settle from the signed webhook, verify calls, and the reconcile sweep.'
      : payMode === 'test'
        ? 'Payments run in test mode. No real money moves.'
        : 'Payments are not set up on this host. Free tables work; staked tables cannot collect.');
  });
}
module.exports = { server, rooms, roomView };
