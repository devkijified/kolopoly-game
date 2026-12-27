import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFakePaystack } from './fake-paystack.mjs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = 4581;
const FAKE_PORT = 4582;
const BASE = 'http://127.0.0.1:' + PORT;
const SECRET = 'sk_test_fake_local_only';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'whot-ps-payout-'));
let child = null;
let fake = null;
let adminCookie = '';

async function waitUp(url) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try { const r = await fetch(url); if (r.ok) return; } catch (e) {}
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error('server did not start');
}

before(async () => {
  fake = await startFakePaystack(FAKE_PORT);
  child = spawn(process.execPath, ['whot/server.js'], {
    cwd: root,
    env: Object.assign({}, process.env, {
      PORT: String(PORT), KP_TEST: '1', WHOT_PAY_MODE: 'test', WHOT_DATA_DIR: dataDir,
      WHOT_PUBLIC_URL: BASE, KP_AUTH_SECRET: 'whot-ps-test-secret', KP_ADMIN_TOKEN: 'whot-ps-test-token',
      KP_ADMIN_TOTP_FILE: path.join(dataDir, 'totp.json'),
      PAYSTACK_SECRET_KEY: SECRET, PAYSTACK_API_BASE: 'http://127.0.0.1:' + FAKE_PORT
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', () => {});
  child.stderr.on('data', (d) => { process.stderr.write(d); });
  await waitUp(BASE + '/api/health');
  const unlock = await api('POST', '/api/admin/unlock', { token: 'whot-ps-test-token' });
  assert.equal(unlock.status, 200);
  adminCookie = unlock.setCookie.split(';')[0];
});

after(() => {
  if (child) child.kill('SIGTERM');
  if (fake) fake.server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

async function api(method, route, body, { token, cookie, origin } = {}) {
  const headers = {};
  if (body != null) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = 'Bearer ' + token;
  if (cookie) headers.Cookie = cookie;
  if (origin) headers.Origin = origin;
  const res = await fetch(BASE + route, { method, headers, body: body == null ? undefined : JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => ({})), setCookie: res.headers.get('set-cookie') || '' };
}
const adm = (m, r, b, o = {}) => api(m, r, b, Object.assign({ cookie: adminCookie }, o));

let seq = 0;
async function player(name, { bankCode = '058', accountNumber = '0123456789', winnings = 300000 } = {}) {
  seq += 1;
  const email = 'pstest' + seq + '@example.com';
  const r1 = await api('POST', '/api/auth/request', { name, email });
  const r2 = await api('POST', '/api/auth/verify', { name, email, code: r1.data.devCode });
  const p = { id: r2.data.player.id, token: r2.data.token };
  await adm('POST', '/api/admin/wallet/adjust', { accountId: p.id, direction: 'credit', bucket: 'winnings', amountKobo: winnings, reason: 'Seed winnings' });
  const b = await api('POST', '/api/bank', { bankCode, accountNumber }, { token: p.token });
  assert.equal(b.status, 200);
  return p;
}
async function withdraw(p, naira) {
  const r = await api('POST', '/api/balance/withdraw', { amountNaira: naira }, { token: p.token });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data.withdrawalId;
}
async function wdRow(id) {
  const r = await adm('GET', '/api/admin/withdrawals');
  return r.data.withdrawals.find((w) => w.id === id);
}
async function winnings(p) {
  const d = await adm('GET', '/api/admin/players/' + encodeURIComponent(p.id));
  return d.data.player.withdrawableKobo;
}
function referenceOf(id) {
  return 'kpwd_' + crypto.createHash('sha256').update('whot-withdrawal:' + id).digest('hex').slice(0, 30);
}
async function webhook(event, data, { badSig = false } = {}) {
  const raw = JSON.stringify({ event, data });
  const sig = crypto.createHmac('sha512', badSig ? 'wrong' : SECRET).update(raw).digest('hex');
  const res = await fetch(BASE + '/api/paystack/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-paystack-signature': sig }, body: raw });
  return res.status;
}
const transferCalls = () => fake.state.calls.filter((c) => c.method === 'POST' && c.path === '/transfer').length;

test('bank and name matching handles fintechs and name order', () => {
  const { createAdminPayouts } = require('../admin-payouts.js');
  const m = createAdminPayouts({ DATA_DIR: dataDir, balancesStore: { doc: {} }, appendAudit() {}, naira: String });
  const banks = [
    { code: '999992', name: 'OPay Digital Services Limited (OPay)' },
    { code: '999991', name: 'PalmPay' },
    { code: '058', name: 'Guaranty Trust Bank' },
    { code: '50211', name: 'Kuda Bank' }
  ];
  assert.equal(m.matchBank('OPay', banks).code, '999992');
  assert.equal(m.matchBank('OPay Digital Services Limited (OPay)', banks).code, '999992');
  assert.equal(m.matchBank('PalmPay', banks).code, '999991');
  assert.equal(m.matchBank('GTBank', banks).code, '058');
  assert.equal(m.matchBank('Kuda', banks).code, '50211');
  assert.equal(m.namesMatch('Ada Obi', 'OBI ADA NGOZI'), true);
  assert.equal(m.namesMatch('TEST WINNER', 'TEST WINNER'), true);
  assert.equal(m.namesMatch('Ada Obi', 'CHIDI OKAFOR'), false);
  assert.equal(m.namesMatch('Ada Obi', 'ADA OKAFOR'), false);
});

test('payout routes need admin auth and same origin; balance shows on dashboard', async () => {
  const noAuth = await api('POST', '/api/admin/withdrawals/wd_x/paystack/send', {});
  assert.equal(noAuth.status, 401);
  const csrf = await adm('POST', '/api/admin/withdrawals/wd_x/paystack/send', {}, { origin: 'https://evil.example' });
  assert.equal(csrf.status, 403);
  const dash = await adm('GET', '/api/admin/dashboard');
  assert.equal(dash.status, 200);
  assert.equal(dash.data.paystackBalance.ok, true);
  assert.equal(dash.data.paystackBalance.balanceKobo, fake.state.balanceKobo);
  const wds = await adm('GET', '/api/admin/withdrawals');
  assert.equal(wds.data.paystackBalance.balanceKobo, fake.state.balanceKobo);
});

test('send via Paystack, then transfer.success webhook marks paid once', async () => {
  const p = await player('Success Player');
  const id = await withdraw(p, 1000);
  const pv = await adm('POST', '/api/admin/withdrawals/' + id + '/paystack/preview', {});
  assert.equal(pv.status, 200, JSON.stringify(pv.data));
  assert.equal(pv.data.preview.storedName, 'TEST WINNER');
  assert.equal(pv.data.preview.resolvedName, 'TEST WINNER');
  assert.equal(pv.data.preview.amountKobo, 100000);
  const before = transferCalls();
  const s = await adm('POST', '/api/admin/withdrawals/' + id + '/paystack/send', { amountKobo: 1 });
  assert.equal(s.status, 200, JSON.stringify(s.data));
  assert.equal(s.data.state, 'processing');
  assert.equal(transferCalls(), before + 1);
  const call = fake.state.calls.filter((c) => c.method === 'POST' && c.path === '/transfer').pop();
  assert.equal(call.body.amount, 100000, 'amount comes from the server record, not the client');
  assert.equal(call.body.source, 'balance');
  const ref = referenceOf(id);
  assert.equal(call.body.reference, ref);
  assert.match(ref, /^[a-z0-9_-]{16,50}$/);
  let row = await wdRow(id);
  assert.equal(row.status, 'processing');
  assert.equal(row.paystack.state, 'processing');
  // Manual actions are blocked while Paystack works on it.
  const manual = await adm('POST', '/api/admin/withdrawals/' + id + '/status', { status: 'paid' });
  assert.equal(manual.status, 409);
  // Wrong amount ignored.
  await webhook('transfer.success', { reference: ref, amount: 5 });
  row = await wdRow(id);
  assert.equal(row.status, 'processing');
  // Bad signature ignored.
  assert.equal(await webhook('transfer.success', { reference: ref, amount: 100000 }, { badSig: true }), 401);
  row = await wdRow(id);
  assert.equal(row.status, 'processing');
  await webhook('transfer.success', { reference: ref, amount: 100000 });
  await webhook('transfer.success', { reference: ref, amount: 100000 });
  row = await wdRow(id);
  assert.equal(row.status, 'paid');
  assert.equal(row.paystack.state, 'paid');
  assert.equal(await winnings(p), 200000);
  const again = await adm('POST', '/api/admin/withdrawals/' + id + '/paystack/send', {});
  assert.equal(again.status, 409);
  assert.equal(transferCalls(), before + 1);
});

test('duplicate clicks and parallel sends make one transfer', async () => {
  const p = await player('Double Click');
  const id = await withdraw(p, 500);
  fake.state.transferDelayMs = 300;
  const before = transferCalls();
  const rs = await Promise.all([1, 2, 3, 4].map(() => adm('POST', '/api/admin/withdrawals/' + id + '/paystack/send', {})));
  fake.state.transferDelayMs = 0;
  assert.equal(rs.filter((r) => r.status === 200).length, 1, JSON.stringify(rs.map((r) => r.status)));
  assert.equal(transferCalls(), before + 1);
  const ref = referenceOf(id);
  await webhook('transfer.success', { reference: ref, amount: 50000 });
  assert.equal((await wdRow(id)).status, 'paid');
  // Recipient is cached per account: a second withdrawal reuses it.
  const rcBefore = fake.state.recipients;
  const id2 = await withdraw(p, 500);
  await adm('POST', '/api/admin/withdrawals/' + id2 + '/paystack/send', {});
  assert.equal(fake.state.recipients, rcBefore);
});

test('transfer.failed and transfer.reversed return the money once', async () => {
  const p = await player('Fail Player');
  const id = await withdraw(p, 1000);
  assert.equal(await winnings(p), 200000);
  await adm('POST', '/api/admin/withdrawals/' + id + '/paystack/send', {});
  const ref = referenceOf(id);
  fake.state.transfers.get(ref).status = 'failed';
  await webhook('transfer.failed', { reference: ref, amount: 100000 });
  await webhook('transfer.failed', { reference: ref, amount: 100000 });
  await webhook('transfer.reversed', { reference: ref, amount: 100000 });
  const row = await wdRow(id);
  assert.equal(row.status, 'failed');
  assert.match(row.paystack.failReason, /failed/);
  assert.equal(await winnings(p), 300000);
  const ret = await adm('POST', '/api/admin/withdrawals/' + id + '/status', { status: 'returned', reason: 'Try again' });
  assert.equal(ret.status, 200);
  assert.equal(await winnings(p), 300000, 'manual return cannot refund twice');

  const id2 = await withdraw(p, 1000);
  await adm('POST', '/api/admin/withdrawals/' + id2 + '/paystack/send', {});
  const ref2 = referenceOf(id2);
  await webhook('transfer.success', { reference: ref2, amount: 100000 });
  assert.equal(await winnings(p), 200000);
  await webhook('transfer.reversed', { reference: ref2, amount: 100000 });
  await webhook('transfer.reversed', { reference: ref2, amount: 100000 });
  assert.equal((await wdRow(id2)).status, 'failed');
  assert.equal(await winnings(p), 300000);
  const mine = await api('GET', '/api/balance', null, { token: p.token });
  const w2 = (mine.data.withdrawals || []).find((w) => w.id === id2);
  if (w2) assert.equal(w2.statusLabel, 'Returned to wallet');
});

test('OTP path: otp status, wrong otp refused, resend, correct otp, then paid', async () => {
  fake.state.otpMode = true;
  const p = await player('Otp Player');
  const id = await withdraw(p, 700);
  const s = await adm('POST', '/api/admin/withdrawals/' + id + '/paystack/send', {});
  fake.state.otpMode = false;
  assert.equal(s.status, 200);
  assert.equal(s.data.state, 'otp');
  assert.equal((await wdRow(id)).paystack.state, 'otp');
  const bad = await adm('POST', '/api/admin/withdrawals/' + id + '/paystack/otp', { otp: '000000' });
  assert.equal(bad.status, 400);
  assert.match(bad.data.message, /OTP is invalid/);
  const rs = await adm('POST', '/api/admin/withdrawals/' + id + '/paystack/resend-otp', {});
  assert.equal(rs.status, 200);
  const ok = await adm('POST', '/api/admin/withdrawals/' + id + '/paystack/otp', { otp: '123456' });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal((await wdRow(id)).paystack.state, 'processing');
  await webhook('transfer.success', { reference: referenceOf(id), amount: 70000 });
  assert.equal((await wdRow(id)).status, 'paid');
});

test('insufficient balance leaves the withdrawal queued, no money moved', async () => {
  const saved = fake.state.balanceKobo;
  fake.state.balanceKobo = 100;
  const p = await player('Poor Balance');
  const id = await withdraw(p, 1000);
  const before = transferCalls();
  const s = await adm('POST', '/api/admin/withdrawals/' + id + '/paystack/send', {});
  assert.equal(s.status, 502);
  assert.match(s.data.message, /balance is not enough/);
  const row = await wdRow(id);
  assert.equal(row.status, 'requested');
  assert.equal(row.paystack.state, 'queued');
  assert.equal(await winnings(p), 200000);
  assert.equal(transferCalls(), before + 1);
  fake.state.balanceKobo = saved;
  // Retry after top-up works, same reference.
  const s2 = await adm('POST', '/api/admin/withdrawals/' + id + '/paystack/send', {});
  assert.equal(s2.status, 200, JSON.stringify(s2.data));
  assert.equal((await wdRow(id)).paystack.reference, referenceOf(id));
});

test('name mismatch is refused before any transfer', async () => {
  const p = await player('Mismatch Player', { accountNumber: '5555555555' });
  fake.state.resolveNames['5555555555'] = 'SOMEBODY ELSE ENTIRELY';
  const id = await withdraw(p, 1000);
  const before = transferCalls();
  const pv = await adm('POST', '/api/admin/withdrawals/' + id + '/paystack/preview', {});
  assert.equal(pv.status, 409);
  assert.equal(pv.data.error, 'name-mismatch');
  const s = await adm('POST', '/api/admin/withdrawals/' + id + '/paystack/send', {});
  assert.equal(s.status, 409);
  assert.equal(transferCalls(), before);
  assert.equal((await wdRow(id)).status, 'requested');
});

test('check status settles a missed webhook', async () => {
  const p = await player('Check Player');
  const id = await withdraw(p, 800);
  await adm('POST', '/api/admin/withdrawals/' + id + '/paystack/send', {});
  const ref = referenceOf(id);
  let c = await adm('POST', '/api/admin/withdrawals/' + id + '/paystack/check', {});
  assert.equal(c.status, 200);
  assert.equal(c.data.state, 'processing');
  fake.state.transfers.get(ref).status = 'success';
  c = await adm('POST', '/api/admin/withdrawals/' + id + '/paystack/check', {});
  assert.equal(c.data.state, 'paid');
  assert.equal((await wdRow(id)).status, 'paid');

  const id2 = await withdraw(p, 800);
  await adm('POST', '/api/admin/withdrawals/' + id2 + '/paystack/send', {});
  fake.state.transfers.get(referenceOf(id2)).status = 'reversed';
  c = await adm('POST', '/api/admin/withdrawals/' + id2 + '/paystack/check', {});
  assert.equal(c.data.state, 'failed');
  c = await adm('POST', '/api/admin/withdrawals/' + id2 + '/paystack/check', {});
  assert.equal(await winnings(p), 220000 - 80000 + 80000);
});

test('existing Paystack recipient is reused (found on a later page), none created', async () => {
  // Pad the saved list so the match sits on page 2.
  for (let i = 0; i < 55; i++) fake.state.savedRecipients.unshift({ recipient_code: 'RCP_pad' + i, type: 'nuban', active: true, is_deleted: false, details: { account_number: '10000000' + String(i).padStart(2, '0'), bank_code: '058' } });
  const p = await player('Reuse Player', { accountNumber: '0999888777' });
  const id = await withdraw(p, 600);
  const createdBefore = fake.state.recipients;
  const s = await adm('POST', '/api/admin/withdrawals/' + id + '/paystack/send', {});
  assert.equal(s.status, 200, JSON.stringify(s.data));
  assert.equal(fake.state.recipients, createdBefore, 'no new recipient created');
  const t = fake.state.calls.filter((c) => c.method === 'POST' && c.path === '/transfer').pop();
  assert.equal(t.body.recipient, 'RCP_existing_opay');
  const pages = fake.state.calls.filter((c) => c.method === 'GET' && c.path === '/transferrecipient');
  assert.ok(pages.length >= 2, 'recipient lookup paginates');
});

test('audit log records payout attempts and results, never the key', async () => {
  const aud = await adm('GET', '/api/admin/audit?limit=300');
  const actions = aud.data.entries.map((e) => e.action);
  for (const a of ['withdrawal.paystack.send', 'withdrawal.paystack.result', 'withdrawal.paystack.paid', 'withdrawal.paystack.failed', 'withdrawal.paystack.refused', 'withdrawal.paystack.check', 'withdrawal.paystack.otp']) {
    assert.ok(actions.includes(a), 'missing audit ' + a);
  }
  const text = fs.readFileSync(path.join(dataDir, 'admin-audit.jsonl'), 'utf8');
  assert.ok(!text.includes(SECRET));
});

test('no-OTP auto release: otp-parked transfer finalizes itself on send and on check', async () => {
  fake.state.otpMode = true;
  fake.state.otpOffFinalize = true;
  const p = await player('Auto Release');
  const id = await withdraw(p, 600);
  const s = await adm('POST', '/api/admin/withdrawals/' + id + '/paystack/send', {});
  fake.state.otpMode = false;
  assert.equal(s.status, 200, JSON.stringify(s.data));
  assert.equal(s.data.state, 'processing', 'released without any OTP');
  const fin = fake.state.calls.filter((c) => c.path === '/transfer/finalize_transfer' && c.body.otp == null);
  assert.ok(fin.length >= 1, 'finalize called with no otp field');
  await webhook('transfer.success', { reference: referenceOf(id), amount: 60000 });
  assert.equal((await wdRow(id)).status, 'paid');

  // Held row from before the fix: parked at otp, Check status releases it.
  fake.state.otpMode = true;
  fake.state.otpOffFinalize = false;
  const p2 = await player('Held Row');
  const id2 = await withdraw(p2, 500);
  const s2 = await adm('POST', '/api/admin/withdrawals/' + id2 + '/paystack/send', {});
  assert.equal(s2.data.state, 'otp', 'still held while Paystack refuses no-otp finalize');
  fake.state.otpMode = false;
  fake.state.otpOffFinalize = true;
  const chk = await adm('POST', '/api/admin/withdrawals/' + id2 + '/paystack/check', {});
  fake.state.otpOffFinalize = false;
  assert.equal(chk.status, 200, JSON.stringify(chk.data));
  assert.equal(chk.data.state, 'processing', 'check status auto-released the held transfer');
  await webhook('transfer.success', { reference: referenceOf(id2), amount: 50000 });
  assert.equal((await wdRow(id2)).status, 'paid');
});
