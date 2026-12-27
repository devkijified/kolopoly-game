// Auto withdrawal mail truth: Paystack answers pending, then success
// on verify (the ₦2,000 instant transfer). Player gets ONE mail saying
// sent, never a processing mail, and house gets no queued mail.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFakePaystack } from './fake-paystack.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = 4591;
const FAKE_PORT = 4592;
const BASE = 'http://127.0.0.1:' + PORT;
const SECRET = 'sk_test_fake_local_only';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'whot-wd-mail-'));
let child = null;
let fake = null;
let adminCookie = '';

async function api(method, route, body, { token, cookie } = {}) {
  const headers = {};
  if (body != null) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = 'Bearer ' + token;
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(BASE + route, { method, headers, body: body == null ? undefined : JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => ({})), setCookie: res.headers.get('set-cookie') || '' };
}
const adm = (m, r, b) => api(m, r, b, { cookie: adminCookie });

before(async () => {
  fake = await startFakePaystack(FAKE_PORT);
  child = spawn(process.execPath, ['whot/server.js'], {
    cwd: root,
    env: Object.assign({}, process.env, {
      PORT: String(PORT), KP_TEST: '1', WHOT_PAY_MODE: 'redirect', WHOT_DATA_DIR: dataDir,
      WHOT_PUBLIC_URL: BASE, KP_AUTH_SECRET: 'whot-wd-mail-secret', KP_ADMIN_TOKEN: 'whot-wd-mail-token',
      KP_ADMIN_TOTP_FILE: path.join(dataDir, 'totp.json'),
      PAYSTACK_SECRET_KEY: SECRET, PAYSTACK_API_BASE: 'http://127.0.0.1:' + FAKE_PORT,
      RESEND_API_KEY: ''
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', () => {});
  child.stderr.on('data', (d) => { process.stderr.write(d); });
  const deadline = Date.now() + 15000;
  for (;;) {
    try { const r = await fetch(BASE + '/api/health'); if (r.ok) break; } catch (e) {}
    if (Date.now() > deadline) throw new Error('server did not start');
    await new Promise((r) => setTimeout(r, 120));
  }
  const unlock = await api('POST', '/api/admin/unlock', { token: 'whot-wd-mail-token' });
  assert.equal(unlock.status, 200);
  adminCookie = unlock.setCookie.split(';')[0];
});
after(() => {
  if (child) child.kill('SIGTERM');
  if (fake) fake.server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

let seq = 0;
async function player() {
  seq += 1;
  const email = 'wdmail' + seq + '@example.com';
  const name = 'Mail Player ' + seq;
  const r1 = await api('POST', '/api/auth/request', { name, email });
  const r2 = await api('POST', '/api/auth/verify', { name, email, code: r1.data.devCode });
  assert.equal(r2.status, 200, JSON.stringify(r2.data));
  const p = { id: r2.data.player.id, token: r2.data.token, email };
  await adm('POST', '/api/admin/wallet/adjust', { accountId: p.id, direction: 'credit', bucket: 'winnings', amountKobo: 300000, reason: 'Seed' });
  const b = await api('POST', '/api/bank', { bankCode: '058', accountNumber: '0123456789' }, { token: p.token });
  assert.equal(b.status, 200, JSON.stringify(b.data));
  return p;
}
async function mail() {
  const r = await api('GET', '/api/test/alerts');
  return r.data.mail || [];
}

test('pending then success on verify: one sent mail, no processing or queued mail', async () => {
  fake.state.successOnVerify = true;
  const p = await player();
  const beforeMail = (await mail()).length;
  const r = await api('POST', '/api/balance/withdraw', { amountNaira: 2000 }, { token: p.token });
  fake.state.successOnVerify = false;
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.message, /sent to your bank/);
  const fresh = (await mail()).slice(beforeMail);
  const playerMail = fresh.filter((m) => m.to === p.email);
  assert.equal(playerMail.length, 1, JSON.stringify(fresh));
  assert.match(playerMail[0].subject, /withdrawal sent/);
  assert.match(playerMail[0].text, /sent to your bank: ₦2,000/);
  assert.ok(!fresh.some((m) => /processing|queued/.test(m.subject + m.text)), JSON.stringify(fresh));
});

test('still pending after verify waits: no player mail yet, final mail on webhook success', async () => {
  const p = await player();
  const beforeMail = (await mail()).length;
  const r = await api('POST', '/api/balance/withdraw', { amountNaira: 500 }, { token: p.token });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.message, /processing at Paystack/);
  let fresh = (await mail()).slice(beforeMail);
  assert.equal(fresh.filter((m) => m.to === p.email).length, 0, 'no early player mail: ' + JSON.stringify(fresh));
  assert.ok(!fresh.some((m) => /queued/.test(m.subject)), 'no house queued mail');

  const ref = [...fake.state.transfers.keys()].pop();
  const raw = JSON.stringify({ event: 'transfer.success', data: { reference: ref, amount: 50000 } });
  const sig = crypto.createHmac('sha512', SECRET).update(raw).digest('hex');
  const res = await fetch(BASE + '/api/paystack/webhook', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-paystack-signature': sig }, body: raw
  });
  assert.equal(res.status, 200);
  fresh = (await mail()).slice(beforeMail);
  const playerMail = fresh.filter((m) => m.to === p.email);
  assert.equal(playerMail.length, 1, JSON.stringify(fresh));
  assert.match(playerMail[0].subject, /withdrawal sent/);
});
