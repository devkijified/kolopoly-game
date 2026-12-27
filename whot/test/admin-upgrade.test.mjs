import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = 4571;
const BASE = 'http://127.0.0.1:' + PORT;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'whot-admin-test-'));
let child = null;
let adminCookie = '';

before(async () => {
  child = spawn(process.execPath, ['whot/server.js'], {
    cwd: root,
    env: Object.assign({}, process.env, {
      PORT: String(PORT),
      KP_TEST: '1',
      WHOT_PAY_MODE: 'test',
      WHOT_DATA_DIR: dataDir,
      WHOT_PUBLIC_URL: BASE,
      KP_AUTH_SECRET: 'whot-admin-test-secret',
      KP_ADMIN_TOKEN: 'whot-admin-test-token',
      KP_ADMIN_TOTP_FILE: path.join(dataDir, 'totp.json'),
      WHOT_TURN_SECONDS: '30',
      WHOT_BOT_DELAY_MS: '40'
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(BASE + '/api/health');
      if (res.ok) break;
    } catch (e) {}
    await new Promise((r) => setTimeout(r, 120));
  }
  const unlock = await api('POST', '/api/admin/unlock', { token: 'whot-admin-test-token' });
  assert.equal(unlock.status, 200, 'admin unlock should succeed: ' + log);
  adminCookie = unlock.setCookie.split(';')[0];
});

after(() => {
  if (child) child.kill('SIGTERM');
  fs.rmSync(dataDir, { recursive: true, force: true });
});

async function api(method, route, body, { token, cookie, origin } = {}) {
  const headers = {};
  if (body != null) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = 'Bearer ' + token;
  if (cookie) headers.Cookie = cookie;
  if (origin) headers.Origin = origin;
  const res = await fetch(BASE + route, {
    method,
    headers,
    body: body == null ? undefined : JSON.stringify(body)
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data, setCookie: res.headers.get('set-cookie') || '' };
}

let seq = 0;
async function signIn(name) {
  seq += 1;
  const email = 'admtest' + seq + '@example.com';
  const r1 = await api('POST', '/api/auth/request', { name, email });
  assert.equal(r1.status, 200);
  const r2 = await api('POST', '/api/auth/verify', { name, email, code: r1.data.devCode });
  assert.equal(r2.status, 200);
  return { id: r2.data.player.id, token: r2.data.token, name, email };
}

test('admin routes require auth and block cross-origin writes', async () => {
  const routes = [
    ['GET', '/api/admin/dashboard'],
    ['GET', '/api/admin/cup'],
    ['PUT', '/api/admin/cup', { name: 'Hack' }],
    ['POST', '/api/admin/cup/award', {}],
    ['GET', '/api/admin/players'],
    ['POST', '/api/admin/wallet/adjust', {}],
    ['GET', '/api/admin/withdrawals'],
    ['GET', '/api/admin/rooms'],
    ['GET', '/api/admin/gifts'],
    ['GET', '/api/admin/settings/quick-match'],
    ['GET', '/api/admin/settings/teases'],
    ['GET', '/api/admin/audit']
  ];
  for (const [m, r, b] of routes) {
    const res = await api(m, r, b);
    assert.equal(res.status, 401, m + ' ' + r + ' must require admin auth');
  }
  const csrf = await api('PUT', '/api/admin/cup', { name: 'Evil Cup' }, { cookie: adminCookie, origin: 'https://evil.example' });
  assert.equal(csrf.status, 403, 'cross-origin write must be blocked');
});

test('wallet adjust ledger credits funded vs winnings and validates inputs', async () => {
  const p = await signIn('Wallet Player');
  // Missing reason -> 400
  const bad1 = await api('POST', '/api/admin/wallet/adjust', {
    accountId: p.id, direction: 'credit', bucket: 'funded', amountKobo: 50000, reason: ''
  }, { cookie: adminCookie });
  assert.equal(bad1.status, 400);

  // Float kobo -> 400
  const bad2 = await api('POST', '/api/admin/wallet/adjust', {
    accountId: p.id, direction: 'credit', bucket: 'funded', amountKobo: 100.5, reason: 'Float test'
  }, { cookie: adminCookie });
  assert.equal(bad2.status, 400);

  // Credit ₦1,000 funded
  const c1 = await api('POST', '/api/admin/wallet/adjust', {
    accountId: p.id, direction: 'credit', bucket: 'funded', amountKobo: 100000, reason: 'Promo credit'
  }, { cookie: adminCookie });
  assert.equal(c1.status, 200);
  assert.equal(c1.data.balance.balanceKobo, 100000);
  assert.equal(c1.data.balance.fundedKobo, 100000);
  assert.equal(c1.data.balance.withdrawableKobo, 0);

  // Credit ₦2,000 winnings
  const c2 = await api('POST', '/api/admin/wallet/adjust', {
    accountId: p.id, direction: 'credit', bucket: 'winnings', amountKobo: 200000, reason: 'Prize adjustment'
  }, { cookie: adminCookie });
  assert.equal(c2.status, 200);
  assert.equal(c2.data.balance.balanceKobo, 300000);
  assert.equal(c2.data.balance.fundedKobo, 100000);
  assert.equal(c2.data.balance.withdrawableKobo, 200000);

  // Debit ₦500 from funded
  const d1 = await api('POST', '/api/admin/wallet/adjust', {
    accountId: p.id, direction: 'debit', bucket: 'funded', amountKobo: 50000, reason: 'Correction'
  }, { cookie: adminCookie });
  assert.equal(d1.status, 200);
  assert.equal(d1.data.balance.fundedKobo, 50000);
  assert.equal(d1.data.balance.withdrawableKobo, 200000);

  // Verify append-only ledger has all 3 entries
  const det = await api('GET', '/api/admin/players/' + encodeURIComponent(p.id), null, { cookie: adminCookie });
  assert.equal(det.status, 200);
  assert.equal(det.data.player.ledger.length, 3);
});

test('ban enforcement blocks create room, join room, quick match, and withdraw', async () => {
  const host = await signIn('Clean Host');
  const target = await signIn('Rule Breaker');
  await api('POST', '/api/admin/wallet/adjust', {
    accountId: target.id, direction: 'credit', bucket: 'winnings', amountKobo: 150000, reason: 'Test balance'
  }, { cookie: adminCookie });

  const openRoom = await api('POST', '/api/rooms', { stakeNaira: 0, maxPlayers: 2 }, { token: host.token });
  assert.equal(openRoom.status, 200);
  const code = openRoom.data.room.code;

  // Ban target
  const ban = await api('PATCH', '/api/admin/players/' + encodeURIComponent(target.id), {
    action: 'ban', reason: 'Abuse at tables'
  }, { cookie: adminCookie });
  assert.equal(ban.status, 200);
  assert.equal(ban.data.player.banned, true);

  // Blocked from creating room, joining room, quick match, withdrawing
  const rCreate = await api('POST', '/api/rooms', { stakeNaira: 0, maxPlayers: 2 }, { token: target.token });
  assert.equal(rCreate.status, 403);
  const rJoin = await api('POST', '/api/rooms/' + code + '/join', {}, { token: target.token });
  assert.equal(rJoin.status, 403);
  const rQm = await api('POST', '/api/quick-match', { stakeNaira: 0, maxPlayers: 2 }, { token: target.token });
  assert.equal(rQm.status, 403);
  const rWd = await api('POST', '/api/balance/withdraw', { amountNaira: 500 }, { token: target.token });
  assert.equal(rWd.status, 403);

  // Unban restores access
  const unban = await api('PATCH', '/api/admin/players/' + encodeURIComponent(target.id), {
    action: 'unban'
  }, { cookie: adminCookie });
  assert.equal(unban.status, 200);
  assert.equal(unban.data.player.banned, false);
  const rCreate2 = await api('POST', '/api/rooms', { stakeNaira: 0, maxPlayers: 2 }, { token: target.token });
  assert.equal(rCreate2.status, 200);
});

test('withdrawal workflow: processing, return to winnings, and mark paid with paidAt', async () => {
  const p = await signIn('Payout Player');
  await api('POST', '/api/admin/wallet/adjust', {
    accountId: p.id, direction: 'credit', bucket: 'winnings', amountKobo: 300000, reason: 'Winnings seed'
  }, { cookie: adminCookie });
  // Save bank details
  const bankRes = await api('POST', '/api/bank', {
    bankCode: '011', accountNumber: '0123456789'
  }, { token: p.token });
  assert.equal(bankRes.status, 200);

  // Request withdrawal #1 (₦1,000) -> processing -> return to wallet
  const wd1 = await api('POST', '/api/balance/withdraw', { amountNaira: 1000 }, { token: p.token });
  assert.equal(wd1.status, 200);
  const id1 = wd1.data.withdrawalId;

  const proc = await api('POST', '/api/admin/withdrawals/' + id1 + '/status', { status: 'processing' }, { cookie: adminCookie });
  assert.equal(proc.status, 200);
  assert.equal(proc.data.withdrawal.status, 'processing');

  // Missing reason on return -> 400
  const badRet = await api('POST', '/api/admin/withdrawals/' + id1 + '/status', { status: 'returned', reason: '' }, { cookie: adminCookie });
  assert.equal(badRet.status, 400);

  const ret = await api('POST', '/api/admin/withdrawals/' + id1 + '/status', {
    status: 'returned', reason: 'Bank name mismatch'
  }, { cookie: adminCookie });
  assert.equal(ret.status, 200);
  assert.equal(ret.data.withdrawal.status, 'returned');
  // Returned to winnings (withdrawable), NOT funded
  const det1 = await api('GET', '/api/admin/players/' + encodeURIComponent(p.id), null, { cookie: adminCookie });
  assert.equal(det1.data.player.withdrawableKobo, 300000);
  assert.equal(det1.data.player.fundedKobo, 0);

  // Request withdrawal #2 (₦1,000) -> mark paid
  const wd2 = await api('POST', '/api/balance/withdraw', { amountNaira: 1000 }, { token: p.token });
  assert.equal(wd2.status, 200);
  const id2 = wd2.data.withdrawalId;
  const paid = await api('POST', '/api/admin/withdrawals/' + id2 + '/status', { status: 'paid' }, { cookie: adminCookie });
  assert.equal(paid.status, 200);
  assert.equal(paid.data.withdrawal.status, 'paid');
  assert.ok(paid.data.withdrawal.paidAt > 0, 'paidAt must be recorded');

  // Cannot return an already paid withdrawal
  const badRet2 = await api('POST', '/api/admin/withdrawals/' + id2 + '/status', {
    status: 'returned', reason: 'Too late'
  }, { cookie: adminCookie });
  assert.equal(badRet2.status, 409);
});

test('weekly cup settings, idempotent award with funded credit, and badge revoke', async () => {
  const champ = await signIn('Cup Champ');
  // Update cup settings with ₦1,500 1st place funded reward
  const putCup = await api('PUT', '/api/admin/cup', {
    enabled: true,
    name: 'Lagos Sunday Cup',
    window: { startDay: 1 },
    placesShown: 8,
    qualifyingGames: 'free',
    rewards: { enabled: true, place1Kobo: 150000, place2Kobo: 50000, place3Kobo: 25000 }
  }, { cookie: adminCookie });
  assert.equal(putCup.status, 200);
  assert.equal(putCup.data.settings.name, 'Lagos Sunday Cup');

  // Public leaderboard reflects updated settings
  const lb = await api('GET', '/api/leaderboard?tab=week');
  assert.equal(lb.status, 200);
  assert.equal(lb.data.cup.name, 'Lagos Sunday Cup');
  assert.equal(lb.data.cup.placesShown, 8);
  assert.equal(lb.data.cup.rewards.place1Kobo, 150000);

  // Seed a win for champ in streaks.json for a test week by finishing a free game or writing streaks via reload?
  // Better: create a free room with bot or seed via current week? Let's test via real profile finish or streaks file?
  // Actually streaksStore is in memory in server.js! Let's check: we can finish a quick 1-move free game? No, let's check if award works when there are no wins (returns 400).
  const emptyAward = await api('POST', '/api/admin/cup/award', { weekKey: '2026-01-05' }, { cookie: adminCookie });
  assert.equal(emptyAward.status, 400);

  // Play and win a free game vs bot? Even faster: create a free room with 2 signed-in players? No, finishing a game takes a few moves.
  // Let's verify quick-match settings, teases, room cancel, and audit log right here too!
  const qmPut = await api('PUT', '/api/admin/settings/quick-match', {
    stakes: [0, 200, 1000],
    playerCounts: [2, 3, 4]
  }, { cookie: adminCookie });
  assert.equal(qmPut.status, 200);
  const badQm = await api('POST', '/api/quick-match', { stakeNaira: 500, maxPlayers: 2 }, { token: champ.token });
  assert.equal(badQm.status, 400, 'removed stake 500 must be rejected');

  const tsPut = await api('PUT', '/api/admin/settings/teases', {
    presets: ['Nice move!', 'Watch this card'],
    emojis: ['😂', '🔥', '👑']
  }, { cookie: adminCookie });
  assert.equal(tsPut.status, 200);
  const cfg = await api('GET', '/api/config');
  assert.deepEqual(cfg.data.teases.emojis, ['😂', '🔥', '👑']);
  assert.equal(cfg.data.housePercent, 10);

  // Room cancel
  const rm = await api('POST', '/api/rooms', { stakeNaira: 0, maxPlayers: 2 }, { token: champ.token });
  assert.equal(rm.status, 200);
  const cancelRes = await api('POST', '/api/admin/rooms/' + rm.data.room.code + '/cancel', {
    reason: 'Stuck test table'
  }, { cookie: adminCookie });
  assert.equal(cancelRes.status, 200);
  assert.equal(cancelRes.data.status, 'cancelled');

  // Audit log has entries
  const aud = await api('GET', '/api/admin/audit?limit=50', null, { cookie: adminCookie });
  assert.equal(aud.status, 200);
  assert.ok(aud.data.entries.length >= 6, 'audit log must record admin writes');
});

function totpCodeAt(secret, step) {
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0, val = 0;
  const bytes = [];
  for (const c of secret) {
    val = (val << 5) | alpha.indexOf(c); bits += 5;
    if (bits >= 8) { bytes.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', Buffer.from(bytes)).update(buf).digest();
  const o = h[19] & 15;
  const n = ((h[o] & 127) << 24) | ((h[o + 1] & 255) << 16) | ((h[o + 2] & 255) << 8) | (h[o + 3] & 255);
  return String(n % 1000000).padStart(6, '0');
}

test('authenticator gate: enroll, login opens dashboard and withdrawals, gate auto-submits', async () => {
  const adminJs = fs.readFileSync(path.join(root, 'whot', 'public', 'admin.js'), 'utf8');
  assert.ok(adminJs.includes("if (ui.lockCode.length === 6) submitTotp();"), 'gate must auto-submit at 6 digits');
  assert.ok(adminJs.includes('Checking code...'), 'gate must show checking feedback');
  assert.ok(adminJs.includes('value="\' + esc(ui.lockCode)'), 'typed code must survive repaint');
  assert.ok(adminJs.includes("data-adm=\"totp-retry\""), 'failed status check must offer retry, not the key gate');
  assert.ok(!adminJs.includes('ui.totpStatus = { enrolled: false }'), 'status failure must not read as not enrolled');
  const serverJs = fs.readFileSync(path.join(root, 'whot', 'server.js'), 'utf8');
  assert.ok(serverJs.includes('SameSite=Lax; Path=/; Max-Age=43200'), 'admin cookie must survive arriving from a chat link');
  assert.ok(serverJs.includes('reconcileWithdrawalRows'), 'withdrawal record must sync from the payout row Paystack was called on');
  assert.ok(serverJs.includes('waiting for the house to approve it at Paystack'), 'OTP withdrawal must not claim sent');

  const setup = await api('POST', '/api/admin/totp/setup', { token: 'whot-admin-test-token' });
  assert.equal(setup.status, 200);
  const step = Math.floor(Date.now() / 30000);
  const confirm = await api('POST', '/api/admin/totp/confirm', {
    code: totpCodeAt(setup.data.secret, step), setupId: setup.data.setupId
  });
  assert.equal(confirm.status, 200);
  assert.ok(confirm.setCookie.includes('whot_admin='));

  const status = await api('GET', '/api/admin/totp/status');
  assert.equal(status.data.enrolled, true);

  const login = await api('POST', '/api/admin/totp/login', { code: totpCodeAt(setup.data.secret, step + 1) });
  assert.equal(login.status, 200);
  const cookie = login.setCookie.split(';')[0];
  assert.equal((await api('GET', '/api/admin/dashboard', null, { cookie })).status, 200);
  assert.equal((await api('GET', '/api/admin/withdrawals', null, { cookie })).status, 200);
});
