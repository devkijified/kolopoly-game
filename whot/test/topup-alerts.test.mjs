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
const SECRET = 'sk_test_fake_alert_secret';
const ADMIN_TOKEN = 'test-alert-admin-token-123456';

function makeServer(port, fakePort, extraEnv = {}) {
  const base = 'http://127.0.0.1:' + port;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'whot-alert-test-'));
  const env = Object.assign({}, process.env, {
    PORT: String(port), WHOT_DATA_DIR: dataDir, KP_TEST: '1', WHOT_PAY_MODE: 'test',
    KP_AUTH_SECRET: 'alert-test-auth-secret', KP_ADMIN_TOKEN: ADMIN_TOKEN,
    KP_ADMIN_TOTP_FILE: path.join(dataDir, 'totp.json'), WHOT_PUBLIC_URL: base,
    PAYSTACK_SECRET_KEY: SECRET, PAYSTACK_API_BASE: 'http://127.0.0.1:' + fakePort,
    WHOT_DVA_SWEEP_MS: '600000'
  }, extraEnv);
  delete env.RESEND_API_KEY;
  const child = spawn(process.execPath, [path.join(HERE, '..', 'server.js')], { env, stdio: 'pipe' });
  async function req(method, route, body, headers = {}) {
    const res = await fetch(base + route, {
      method,
      headers: Object.assign(body != null ? { 'Content-Type': 'application/json' } : {}, headers),
      body: body != null ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined
    });
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch (e) { data = text; }
    return { status: res.status, data, setCookie: res.headers.get('set-cookie') || '' };
  }
  async function ready() {
    for (let i = 0; i < 80; i++) {
      try { const r = await fetch(base + '/api/health'); if (r.ok) break; } catch (e) {}
      await new Promise((r) => setTimeout(r, 100));
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  async function signIn(email, name) {
    const s = await req('POST', '/api/auth/request', { email, name });
    assert.equal(s.status, 200, JSON.stringify(s));
    const v = await req('POST', '/api/auth/verify', { email, code: s.data.devCode, name });
    assert.equal(v.status, 200, JSON.stringify(v));
    return { token: v.data.token, id: v.data.player.id, email, auth: { Authorization: 'Bearer ' + v.data.token } };
  }
  function stop() {
    child.kill('SIGTERM');
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (e) {}
  }
  return { base, dataDir, req, ready, signIn, stop };
}

function fakeSub(tag) {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    endpoint: 'https://push.example.invalid/whot/' + tag,
    keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') }
  };
}

const sign = (raw) => crypto.createHmac('sha512', SECRET).update(raw).digest('hex');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function alerts(srv) {
  const r = await srv.req('GET', '/api/test/alerts');
  assert.equal(r.status, 200);
  return r.data;
}
async function waitFor(fn, ms = 4000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) { last = await fn(); if (last) return last; await wait(100); }
  return last;
}

let fake;
let A; // normal server
let B; // mail failure server

before(async () => {
  fake = await startFakePaystack(4498);
  A = makeServer(4497, 4498);
  B = makeServer(4495, 4498, { WHOT_TEST_MAIL_FAIL: '1' });
  await Promise.all([A.ready(), B.ready()]);
});

after(async () => {
  if (A) A.stop();
  if (B) B.stop();
  if (fake && fake.server) await new Promise((r) => fake.server.close(r));
});

async function dvaFor(srv, p) {
  const created = await srv.req('POST', '/api/wallet/dva', {}, p.auth);
  assert.equal(created.status, 200, JSON.stringify(created));
  return created.data.dva.customerCode;
}
function transfer(ref, amount, cust, email) {
  const tx = { reference: ref, status: 'success', amount, currency: 'NGN', channel: 'dedicated_nuban',
    customer: { customer_code: cust, email } };
  fake.state.transactions.set(ref, tx);
  return JSON.stringify({ event: 'charge.success', data: tx });
}
async function subscribe(srv, p, tag) {
  const r = await srv.req('POST', '/api/push/subscribe', { subscription: fakeSub(tag) }, p.auth);
  assert.equal(r.status, 200, JSON.stringify(r));
}

test('push subscribe needs sign-in and a valid subscription; vapid key is served', async () => {
  const v = await A.req('GET', '/api/push/vapid');
  assert.equal(v.status, 200);
  assert.equal(v.data.enabled, true);
  assert.ok(v.data.publicKey);
  const anon = await A.req('POST', '/api/push/subscribe', { subscription: fakeSub('anon') });
  assert.equal(anon.status, 401);
  const p = await A.signIn('pushcheck@example.com', 'Push Check');
  const bad = await A.req('POST', '/api/push/subscribe', { subscription: { endpoint: 'http://x', keys: {} } }, p.auth);
  assert.equal(bad.status, 400);
});

test('bank transfer credit sends one push and one email; duplicate webhook and sweep send nothing extra', async () => {
  const p = await A.signIn('alertbank@example.com', 'Bank Alert');
  await subscribe(A, p, 'bank');
  const cust = await dvaFor(A, p);
  const ref = 'alert_dva_1';
  const payload = transfer(ref, 100000, cust, p.email);

  const ok = await A.req('POST', '/api/paystack/webhook', payload, { 'x-paystack-signature': sign(payload) });
  assert.equal(ok.status, 200);
  const got = await waitFor(async () => {
    const a = await alerts(A);
    return a.pushes.some((x) => x.accountId === p.id) && a.mail.some((m) => m.to === p.email) ? a : null;
  });
  assert.ok(got, 'push and email recorded');
  let pushes = got.pushes.filter((x) => x.accountId === p.id);
  let mails = got.mail.filter((m) => m.to === p.email);
  assert.equal(pushes.length, 1);
  assert.equal(mails.length, 1);
  assert.equal(pushes[0].payload.title, 'Wallet topped up');
  assert.equal(pushes[0].payload.body, '₦1,000 bank transfer added. Balance ₦1,000.');
  assert.equal(pushes[0].payload.url, '/');
  assert.equal(mails[0].subject, '₦1,000 added to your Whot wallet');
  assert.match(mails[0].text, /₦1,000 was added to your Whot wallet by bank transfer\./);
  assert.match(mails[0].text, /New balance: ₦1,000/);
  assert.match(mails[0].text, /Reference: alert_dva_1/);
  assert.match(mails[0].text, /Time: .*\(Lagos time\)/);

  // Duplicate webhook, then the reconcile sweep.
  await A.req('POST', '/api/paystack/webhook', payload, { 'x-paystack-signature': sign(payload) });
  const unlock = await A.req('POST', '/api/admin/unlock', { token: ADMIN_TOKEN });
  const cookie = unlock.setCookie.split(';')[0];
  await A.req('POST', '/api/admin/dva/reconcile', {}, { Cookie: cookie });
  await wait(600);
  const after = await alerts(A);
  assert.equal(after.pushes.filter((x) => x.accountId === p.id).length, 1, 'no extra push');
  assert.equal(after.mail.filter((m) => m.to === p.email).length, 1, 'no extra email');
  const bal = await A.req('GET', '/api/balance', null, p.auth);
  assert.equal(bal.data.balanceKobo, 100000);
});

test('reconcile sweep credit sends one push and one email; a later webhook sends nothing extra', async () => {
  const p = await A.signIn('alertsweep@example.com', 'Sweep Alert');
  await subscribe(A, p, 'sweep');
  const cust = await dvaFor(A, p);
  const ref = 'alert_dva_sweep_1';
  const payload = transfer(ref, 250000, cust, p.email);
  const unlock = await A.req('POST', '/api/admin/unlock', { token: ADMIN_TOKEN });
  const cookie = unlock.setCookie.split(';')[0];
  const rec = await A.req('POST', '/api/admin/dva/reconcile', {}, { Cookie: cookie });
  assert.equal(rec.status, 200);
  const got = await waitFor(async () => {
    const a = await alerts(A);
    return a.pushes.some((x) => x.accountId === p.id) && a.mail.some((m) => m.to === p.email) ? a : null;
  });
  assert.ok(got);
  assert.equal(got.pushes.find((x) => x.accountId === p.id).payload.body, '₦2,500 bank transfer added. Balance ₦2,500.');
  await A.req('POST', '/api/paystack/webhook', payload, { 'x-paystack-signature': sign(payload) });
  await A.req('POST', '/api/admin/dva/reconcile', {}, { Cookie: cookie });
  await wait(600);
  const after = await alerts(A);
  assert.equal(after.pushes.filter((x) => x.accountId === p.id).length, 1);
  assert.equal(after.mail.filter((m) => m.to === p.email).length, 1);
});

test('card top-up credit sends one push and one email; settling again sends nothing extra; no subscription skips push', async () => {
  const p = await A.signIn('alertcard@example.com', 'Card Alert');
  await subscribe(A, p, 'card');
  const f = await A.req('POST', '/api/wallet/fund', { amountNaira: 1500 }, p.auth);
  assert.equal(f.status, 200, JSON.stringify(f));
  const ref = f.data.reference;
  const s1 = await A.req('POST', '/api/test/payment', { action: 'fund-settle', reference: ref, status: 'success' }, p.auth);
  assert.equal(s1.status, 200, JSON.stringify(s1));
  const got = await waitFor(async () => {
    const a = await alerts(A);
    return a.pushes.some((x) => x.accountId === p.id) && a.mail.some((m) => m.to === p.email) ? a : null;
  });
  assert.ok(got);
  const push = got.pushes.filter((x) => x.accountId === p.id);
  const mail = got.mail.filter((m) => m.to === p.email);
  assert.equal(push.length, 1);
  assert.equal(mail.length, 1);
  assert.equal(push[0].payload.body, '₦1,500 card top-up added. Balance ₦1,500.');
  assert.match(mail[0].text, /by card top-up\./);
  await A.req('POST', '/api/test/payment', { action: 'fund-settle', reference: ref, status: 'success' }, p.auth);
  await A.req('GET', '/api/wallet/fund/status?reference=' + encodeURIComponent(ref), null, p.auth);
  await wait(600);
  const after = await alerts(A);
  assert.equal(after.pushes.filter((x) => x.accountId === p.id).length, 1);
  assert.equal(after.mail.filter((m) => m.to === p.email).length, 1);

  // Player without a push subscription: email only, credit still lands.
  const q = await A.signIn('alertnosub@example.com', 'No Sub');
  const cust = await dvaFor(A, q);
  const payload = transfer('alert_dva_nosub', 50000, cust, q.email);
  await A.req('POST', '/api/paystack/webhook', payload, { 'x-paystack-signature': sign(payload) });
  const m = await waitFor(async () => (await alerts(A)).mail.find((x) => x.to === q.email));
  assert.ok(m);
  await wait(300);
  assert.equal((await alerts(A)).pushes.filter((x) => x.accountId === q.id).length, 0);
  const bal = await A.req('GET', '/api/balance', null, q.auth);
  assert.equal(bal.data.balanceKobo, 50000);
});

test('a mailer failure still credits the top-up', async () => {
  const p = await B.signIn('alertmailfail@example.com', 'Mail Fail');
  await subscribe(B, p, 'mailfail');
  const cust = await dvaFor(B, p);
  const payload = transfer('alert_dva_mailfail', 100000, cust, p.email);
  const ok = await B.req('POST', '/api/paystack/webhook', payload, { 'x-paystack-signature': sign(payload) });
  assert.equal(ok.status, 200);
  const bal = await B.req('GET', '/api/balance', null, p.auth);
  assert.equal(bal.data.balanceKobo, 100000);
  assert.equal(bal.data.fundedKobo, 100000);
  const push = await waitFor(async () => (await alerts(B)).pushes.find((x) => x.accountId === p.id));
  assert.ok(push, 'push still attempted when mail fails');

  const f = await B.req('POST', '/api/wallet/fund', { amountNaira: 700 }, p.auth);
  const s = await B.req('POST', '/api/test/payment', { action: 'fund-settle', reference: f.data.reference, status: 'success' }, p.auth);
  assert.equal(s.status, 200);
  const bal2 = await B.req('GET', '/api/balance', null, p.auth);
  assert.equal(bal2.data.balanceKobo, 170000);
});
