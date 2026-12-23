import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFakePaystack } from './fake-paystack.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = 4467;
const FAKE_PORT = 4468;
const BASE = 'http://127.0.0.1:' + PORT;
const ADMIN_TOKEN = 'test-dva-admin-token-123456';
const SECRET = 'sk_test_fake_dva_secret';
const AUTH_SECRET = 'dva-test-auth-secret-only';

let child, fake, dataDir, adminCookie;

async function req(method, route, body, headers = {}) {
  const res = await fetch(BASE + route, {
    method,
    headers: Object.assign(body != null ? { 'Content-Type': 'application/json' } : {}, headers),
    body: body != null ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch (e) { data = text; }
  return { status: res.status, data, setCookie: res.headers.get('set-cookie') || '' };
}

function signWebhook(raw) {
  return crypto.createHmac('sha512', SECRET).update(raw).digest('hex');
}

async function signIn(email, name) {
  const s = await req('POST', '/api/auth/request', { email, name });
  assert.equal(s.status, 200, JSON.stringify(s));
  const v = await req('POST', '/api/auth/verify', { email, code: s.data.devCode, name });
  assert.equal(v.status, 200, JSON.stringify(v));
  return { token: v.data.token, id: v.data.player.id, email };
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'whot-dva-test-'));
  fake = await startFakePaystack(FAKE_PORT);
  // Seed Kiji's existing DVA in fake Paystack so startup adoption can read it (GET only).
  fake.state.dvaById.set(51418585, {
    id: 51418585,
    bank: { name: 'Wema Bank', slug: 'wema-bank' },
    account_name: 'KIJITECH/OLANIYAN BOLUWATIFE',
    account_number: '9790425143',
    customer: { customer_code: 'CUS_3tqmlywn71nx545', email: 'kijified@gmail.com' }
  });
  // Seed an existing customer for reuse test.
  fake.state.customers.set('existing@example.com', {
    customer_code: 'CUS_existing_999',
    email: 'existing@example.com',
    first_name: 'Ada',
    last_name: 'Okafor'
  });

  const env = Object.assign({}, process.env, {
    PORT: String(PORT),
    WHOT_DATA_DIR: dataDir,
    KP_TEST: '1',
    WHOT_PAY_MODE: 'test',
    KP_AUTH_SECRET: AUTH_SECRET,
    KP_ADMIN_TOKEN: ADMIN_TOKEN,
    KP_ADMIN_TOTP_FILE: path.join(dataDir, 'totp.json'),
    WHOT_PUBLIC_URL: BASE,
    PAYSTACK_SECRET_KEY: SECRET,
    PAYSTACK_API_BASE: 'http://127.0.0.1:' + FAKE_PORT,
    WHOT_DVA_SWEEP_MS: '600000'
  });
  delete env.RESEND_API_KEY;
  child = spawn(process.execPath, [path.join(HERE, '..', 'server.js')], { env, stdio: 'pipe' });
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(BASE + '/api/health');
      if (r.ok) break;
    } catch (e) {}
    await new Promise((r) => setTimeout(r, 100));
  }
  // Allow startup adoptKiji async GET to finish.
  await new Promise((r) => setTimeout(r, 250));
  const unlock = await req('POST', '/api/admin/unlock', { token: ADMIN_TOKEN });
  assert.equal(unlock.status, 200, JSON.stringify(unlock));
  adminCookie = unlock.setCookie.split(';')[0];
});

after(async () => {
  if (child) child.kill('SIGTERM');
  if (fake && fake.server) await new Promise((r) => fake.server.close(r));
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (e) {}
});

test('1. Startup adopts Kiji existing DVA read-only without POSTing', async () => {
  const dvaFile = JSON.parse(fs.readFileSync(path.join(dataDir, 'dva.json'), 'utf8'));
  const kiji = dvaFile.accounts['a_f134af1458fc3b1594a8'];
  assert.ok(kiji, 'Kiji DVA should be adopted on startup');
  assert.equal(kiji.accountNumber, '9790425143');
  assert.equal(kiji.customerCode, 'CUS_3tqmlywn71nx545');
  assert.equal(kiji.bankName, 'Wema Bank');
  assert.equal(kiji.accountName, 'KIJITECH/OLANIYAN BOLUWATIFE');
  const postCalls = fake.state.calls.filter((c) => c.method === 'POST' && c.path === '/dedicated_account');
  assert.equal(postCalls.length, 0, 'Startup adoption must never POST');
});

test('2. Guests are refused on GET and POST /api/wallet/dva', async () => {
  const g1 = await req('GET', '/api/wallet/dva');
  assert.equal(g1.status, 401);
  const g2 = await req('POST', '/api/wallet/dva', { email: 'guest@example.com' });
  assert.equal(g2.status, 401);
});

test('3. Create account, idempotent second call, reuse existing customer, and fallback bank', async () => {
  // 3a. New customer -> creates customer + wema-bank DVA
  const p1 = await signIn('chidi@example.com', 'Chidi Eze');
  const c1 = await req('POST', '/api/wallet/dva', {}, { Authorization: 'Bearer ' + p1.token });
  assert.equal(c1.status, 200, JSON.stringify(c1));
  assert.equal(c1.data.dva.bankName, 'Wema Bank');
  assert.match(c1.data.dva.accountNumber, /^\d{10}$/);

  // Idempotent second call returns same account without calling Paystack POST again
  const postsBefore = fake.state.calls.filter((c) => c.method === 'POST' && c.path === '/dedicated_account').length;
  const c1Again = await req('POST', '/api/wallet/dva', {}, { Authorization: 'Bearer ' + p1.token });
  assert.equal(c1Again.status, 200);
  assert.equal(c1Again.data.dva.accountNumber, c1.data.dva.accountNumber);
  const postsAfter = fake.state.calls.filter((c) => c.method === 'POST' && c.path === '/dedicated_account').length;
  assert.equal(postsAfter, postsBefore);

  // 3b. Reuse existing customer (existing@example.com)
  const p2 = await signIn('existing@example.com', 'Ada Okafor');
  const custPostsBefore = fake.state.calls.filter((c) => c.method === 'POST' && c.path === '/customer').length;
  const c2 = await req('POST', '/api/wallet/dva', {}, { Authorization: 'Bearer ' + p2.token });
  assert.equal(c2.status, 200, JSON.stringify(c2));
  assert.equal(c2.data.dva.customerCode, 'CUS_existing_999');
  const custPostsAfter = fake.state.calls.filter((c) => c.method === 'POST' && c.path === '/customer').length;
  assert.equal(custPostsAfter, custPostsBefore, 'Must reuse existing Paystack customer');

  // 3c. Fallback bank: wema-bank fails -> titan-paystack succeeds
  fake.state.dvaFailBanks.add('wema-bank');
  const p3 = await signIn('fallback@example.com', 'Tunde Bakare');
  const c3 = await req('POST', '/api/wallet/dva', {}, { Authorization: 'Bearer ' + p3.token });
  fake.state.dvaFailBanks.delete('wema-bank');
  assert.equal(c3.status, 200, JSON.stringify(c3));
  assert.equal(c3.data.dva.bankName, 'Paystack-Titan');
});

test('4. Paystack error surfaces friendly message and rate-limits repeated creation tries', async () => {
  fake.state.dvaForceError = 'Customer phone number is required';
  const p4 = await signIn('phoneerr@example.com', 'Bola Ade');
  const r1 = await req('POST', '/api/wallet/dva', {}, { Authorization: 'Bearer ' + p4.token });
  assert.equal(r1.status, 502);
  assert.match(r1.data.message, /phone number/i);
  assert.match(r1.data.message, /card top-up/i);

  // Trigger rate limit (5 tries allowed in 10 min, 6th returns 429)
  for (let i = 0; i < 4; i++) {
    await req('POST', '/api/wallet/dva', {}, { Authorization: 'Bearer ' + p4.token });
  }
  const r6 = await req('POST', '/api/wallet/dva', {}, { Authorization: 'Bearer ' + p4.token });
  assert.equal(r6.status, 429);
  fake.state.dvaForceError = null;
});

test('5. Webhook credits FUNDED balance once, ignores duplicate, ignores bad signature, refuses amount mismatch, logs unknown customer', async () => {
  const p = await signIn('webhookuser@example.com', 'Funmi Bello');
  const created = await req('POST', '/api/wallet/dva', {}, { Authorization: 'Bearer ' + p.token });
  assert.equal(created.status, 200);
  const custCode = created.data.dva.customerCode;

  // 5a. Bad signature -> 401, no credit
  const ref1 = 'dva_ref_ok_1';
  fake.state.transactions.set(ref1, {
    reference: ref1,
    status: 'success',
    amount: 250000, // ₦2,500
    currency: 'NGN',
    channel: 'dedicated_nuban',
    customer: { customer_code: custCode, email: 'webhookuser@example.com' }
  });
  const payload1 = JSON.stringify({
    event: 'charge.success',
    data: {
      reference: ref1,
      status: 'success',
      amount: 250000,
      currency: 'NGN',
      channel: 'dedicated_nuban',
      customer: { customer_code: custCode, email: 'webhookuser@example.com' }
    }
  });
  const badSig = await req('POST', '/api/paystack/webhook', payload1, { 'x-paystack-signature': 'deadbeef' });
  assert.equal(badSig.status, 401);

  let bal = await req('GET', '/api/balance', null, { Authorization: 'Bearer ' + p.token });
  assert.equal(bal.data.balanceKobo, 0);

  // 5b. Valid signature -> credits FUNDED balance (250000), withdrawable stays 0
  const ok1 = await req('POST', '/api/paystack/webhook', payload1, { 'x-paystack-signature': signWebhook(payload1) });
  assert.equal(ok1.status, 200);
  bal = await req('GET', '/api/balance', null, { Authorization: 'Bearer ' + p.token });
  assert.equal(bal.data.balanceKobo, 250000);
  assert.equal(bal.data.fundedKobo, 250000);
  assert.equal(bal.data.withdrawableKobo, 0);

  // 5c. Duplicate webhook -> ignored, no double credit
  const dup = await req('POST', '/api/paystack/webhook', payload1, { 'x-paystack-signature': signWebhook(payload1) });
  assert.equal(dup.status, 200);
  bal = await req('GET', '/api/balance', null, { Authorization: 'Bearer ' + p.token });
  assert.equal(bal.data.balanceKobo, 250000);

  // Check payments.json recorded purpose 'dva'
  const paymentsList = JSON.parse(fs.readFileSync(path.join(dataDir, 'payments.json'), 'utf8'));
  const payRec = paymentsList.find((r) => r.reference === ref1);
  assert.ok(payRec);
  assert.equal(payRec.purpose, 'dva');
  assert.equal(payRec.status, 'paid');

  // 5d. Amount mismatch on verify -> refused, no credit
  const refMismatch = 'dva_ref_mismatch_1';
  fake.state.transactions.set(refMismatch, {
    reference: refMismatch,
    status: 'success',
    amount: 100000, // Paystack verify says ₦1,000
    currency: 'NGN',
    channel: 'dedicated_nuban',
    customer: { customer_code: custCode, email: 'webhookuser@example.com' }
  });
  const payloadMismatch = JSON.stringify({
    event: 'charge.success',
    data: {
      reference: refMismatch,
      status: 'success',
      amount: 500000, // Webhook claims ₦5,000
      currency: 'NGN',
      channel: 'dedicated_nuban',
      customer: { customer_code: custCode, email: 'webhookuser@example.com' }
    }
  });
  await req('POST', '/api/paystack/webhook', payloadMismatch, { 'x-paystack-signature': signWebhook(payloadMismatch) });
  bal = await req('GET', '/api/balance', null, { Authorization: 'Bearer ' + p.token });
  assert.equal(bal.data.balanceKobo, 250000, 'Amount mismatch must not credit');
  fake.state.transactions.delete(refMismatch);

  // 5e. Unknown customer -> logged for admin review, not credited
  const refUnk = 'dva_ref_unknown_1';
  fake.state.transactions.set(refUnk, {
    reference: refUnk,
    status: 'success',
    amount: 150000,
    currency: 'NGN',
    channel: 'dedicated_nuban',
    customer: { customer_code: 'CUS_ghost_404', email: 'ghost@example.com' }
  });
  const payloadUnk = JSON.stringify({
    event: 'charge.success',
    data: {
      reference: refUnk,
      status: 'success',
      amount: 150000,
      currency: 'NGN',
      channel: 'dedicated_nuban',
      customer: { customer_code: 'CUS_ghost_404', email: 'ghost@example.com' }
    }
  });
  await req('POST', '/api/paystack/webhook', payloadUnk, { 'x-paystack-signature': signWebhook(payloadUnk) });
  const dvaFile = JSON.parse(fs.readFileSync(path.join(dataDir, 'dva.json'), 'utf8'));
  assert.ok(dvaFile.unmatched.some((u) => u.reference === refUnk), 'Unknown customer must be logged in unmatched');
});

test('6. Reconcile sweep credits missed dedicated_nuban transfer exactly once, and admin dashboard shows credits + unmatched', async () => {
  const p = await signIn('reconcileuser@example.com', 'Seyi Law');
  const created = await req('POST', '/api/wallet/dva', {}, { Authorization: 'Bearer ' + p.token });
  assert.equal(created.status, 200);
  const custCode = created.data.dva.customerCode;

  // Missed transfer in Paystack transaction list (webhook never arrived)
  const refMissed = 'dva_ref_missed_1';
  fake.state.transactions.set(refMissed, {
    reference: refMissed,
    status: 'success',
    amount: 300000, // ₦3,000
    currency: 'NGN',
    channel: 'dedicated_nuban',
    customer: { customer_code: custCode, email: 'reconcileuser@example.com' }
  });

  // Trigger reconcile via admin endpoint
  const rec1 = await req('POST', '/api/admin/dva/reconcile', {}, { Cookie: adminCookie });
  assert.equal(rec1.status, 200, JSON.stringify(rec1));
  assert.equal(rec1.data.credited, 1);

  let bal = await req('GET', '/api/balance', null, { Authorization: 'Bearer ' + p.token });
  assert.equal(bal.data.balanceKobo, 300000);
  assert.equal(bal.data.fundedKobo, 300000);
  assert.equal(bal.data.withdrawableKobo, 0);

  // Second reconcile does NOT double-credit
  const rec2 = await req('POST', '/api/admin/dva/reconcile', {}, { Cookie: adminCookie });
  assert.equal(rec2.status, 200);
  assert.equal(rec2.data.credited, 0);
  bal = await req('GET', '/api/balance', null, { Authorization: 'Bearer ' + p.token });
  assert.equal(bal.data.balanceKobo, 300000);

  // Admin dashboard includes dvaTopups (credits + unmatched) and players list includes DVA
  const dash = await req('GET', '/api/admin/dashboard', null, { Cookie: adminCookie });
  assert.equal(dash.status, 200);
  assert.ok(dash.data.dvaTopups.credits.some((c) => c.reference === refMissed));
  assert.ok(dash.data.dvaTopups.unmatched.some((u) => u.reference === 'dva_ref_unknown_1'));

  const players = await req('GET', '/api/admin/players', null, { Cookie: adminCookie });
  assert.equal(players.status, 200);
  const pRow = players.data.players.find((x) => x.accountId === p.id);
  assert.ok(pRow && pRow.dva && pRow.dva.accountNumber === created.data.dva.accountNumber);
});
