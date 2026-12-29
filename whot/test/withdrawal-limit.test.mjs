// Withdrawal float check includes the Paystack transfer fee and reports the fee-aware maximum.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { startFakePaystack } from './fake-paystack.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = 4611;
const FAKE_PORT = 4612;
const BASE = 'http://127.0.0.1:' + PORT;
const SECRET = 'sk_test_fake_local_only';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'whot-wd-limit-'));
let child = null;
let fake = null;
let adminCookie = '';
const { transferFeeKobo, maxWithdrawalKobo, withdrawalLimitResponse } = createRequire(import.meta.url)('../withdrawal-limit.js');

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
    env: Object.assign({ PATH: process.env.PATH, HOME: process.env.HOME }, {
      PORT: String(PORT), KP_TEST: '1', WHOT_PAY_MODE: 'redirect', WHOT_DATA_DIR: dataDir,
      WHOT_PUBLIC_URL: BASE, KP_AUTH_SECRET: 'whot-wd-limit-secret', KP_ADMIN_TOKEN: 'whot-wd-limit-token',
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
  const unlock = await api('POST', '/api/admin/unlock', { token: 'whot-wd-limit-token' });
  assert.equal(unlock.status, 200);
  adminCookie = unlock.setCookie.split(';')[0];
});
after(() => {
  if (child) child.kill('SIGTERM');
  if (fake) fake.server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

let seq = 0;
async function player(winningsNaira) {
  seq += 1;
  const email = 'wdlimit' + seq + '@example.com';
  const name = 'Limit Player ' + seq;
  const r1 = await api('POST', '/api/auth/request', { name, email });
  const r2 = await api('POST', '/api/auth/verify', { name, email, code: r1.data.devCode });
  assert.equal(r2.status, 200, JSON.stringify(r2.data));
  const p = { id: r2.data.player.id, token: r2.data.token, email };
  const credit = await adm('POST', '/api/admin/wallet/adjust', { accountId: p.id, direction: 'credit', bucket: 'winnings', amountKobo: winningsNaira * 100, reason: 'Seed' });
  assert.equal(credit.status, 200, JSON.stringify(credit.data));
  const b = await api('POST', '/api/bank', { bankCode: '058', accountNumber: '0123456789' }, { token: p.token });
  assert.equal(b.status, 200, JSON.stringify(b.data));
  return p;
}

const withdraw = (p, amountNaira) => api('POST', '/api/balance/withdraw', amountNaira == null ? {} : { amountNaira }, { token: p.token });
const balance = async (p) => (await api('GET', '/api/balance', null, { token: p.token })).data;

async function refused(p, amountNaira, floatKobo, maxNaira, shown) {
  fake.state.balanceKobo = floatKobo;
  const beforeBalance = await balance(p);
  const transfers = fake.state.transfers.size;
  const r = await withdraw(p, amountNaira);
  assert.equal(r.status, 409, JSON.stringify(r.data));
  const message = shown
    ? 'Withdrawal limit exceeded. You can withdraw up to ₦' + shown + ' right now. Nothing was taken from your balance.'
    : 'Withdrawal limit exceeded. Please try again later. Nothing was taken from your balance.';
  assert.deepEqual(r.data, { ok: false, error: 'float', message, maxNaira });
  const afterBalance = await balance(p);
  assert.equal(afterBalance.balanceKobo, beforeBalance.balanceKobo);
  assert.equal(afterBalance.withdrawableKobo, beforeBalance.withdrawableKobo);
  assert.equal(fake.state.transfers.size, transfers);
}

test('transfer fee tiers and maximum whole-naira withdrawal', () => {
  assert.equal(transferFeeKobo(10000), 1000);
  assert.equal(transferFeeKobo(500000), 1000);
  assert.equal(transferFeeKobo(500100), 2500);
  assert.equal(transferFeeKobo(5000000), 2500);
  assert.equal(transferFeeKobo(5000100), 5000);

  assert.equal(maxWithdrawalKobo(300000, 218000), 217000);
  assert.equal(maxWithdrawalKobo(150099, 218000), 150000);
  assert.equal(maxWithdrawalKobo(10000000, 501000), 500000);
  assert.equal(maxWithdrawalKobo(10000000, 502599), 500000);
  assert.equal(maxWithdrawalKobo(10000000, 502600), 500100);
  assert.equal(maxWithdrawalKobo(10000000, 5002500), 5000000);
  assert.equal(maxWithdrawalKobo(10000000, 5005099), 5000000);
  assert.equal(maxWithdrawalKobo(10000000, 5005100), 5000100);
  assert.equal(maxWithdrawalKobo(300000, 0), 0);
  assert.equal(maxWithdrawalKobo(300000, -100), 0);

  // Check that each result is the largest amount that fits.
  for (const floatNaira of [0, 10, 11, 109, 110, 2180, 5010, 5015, 5026, 9000, 50025, 50040, 50051, 60000]) {
    const floatKobo = floatNaira * 100 + 37;
    const cap = 80000;
    const got = maxWithdrawalKobo(cap * 100, floatKobo) / 100;
    const fits = (n) => n * 100 + transferFeeKobo(n * 100) <= floatKobo;
    if (got > 0) assert.ok(fits(got), 'max fits for float ' + floatNaira);
    assert.ok(!fits(got + 1), 'next amount does not fit for float ' + floatNaira);
  }
  assert.equal(withdrawalLimitResponse(1000000, 0).maxNaira, 0);
});

test('withdrawal refused before debit when float cannot cover amount plus fee', async () => {
  const p = await player(3000);
  // Float covers the amount itself but not the ₦10 fee.
  await refused(p, 2240, 218000, 2170, '2,170');
  await refused(p, 2240, 224000, 2230, '2,230');
  await refused(p, 2240, 225000 - 1, 2239, '2,239');
  await refused(p, null, 218050, 2170, '2,170');
  // Below the ₦100 minimum, no amount is offered.
  await adm('POST', '/api/admin/wallet/adjust', { accountId: p.id, direction: 'credit', bucket: 'funded', amountKobo: 200000, reason: 'Funded seed' });
  await refused(p, 500, 11000, 100, '100');
  await refused(p, 500, 10999, 99, null);
  await refused(p, 500, 0, 0, null);

  // Exactly amount plus fee is allowed.
  fake.state.balanceKobo = 226000;
  fake.state.successOnVerify = true;
  const ok = await withdraw(p, 2250);
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  const afterBalance = await balance(p);
  assert.equal(afterBalance.withdrawableKobo, 75000);
});

test('higher transfer fee tiers are included in the withdrawal check', async () => {
  const p = await player(60000);
  await refused(p, 5000, 500999, 4999, '4,999');
  await refused(p, 5001, 501000, 5000, '5,000');
  await refused(p, 50000, 5002000, 49995, '49,995');
  await refused(p, 55000, 5500000, 54950, '54,950');
  await refused(p, 5000.5, 501050, 5000, '5,000');

  const q = await player(6000);
  fake.state.balanceKobo = 502600;
  fake.state.successOnVerify = true;
  const middle = await withdraw(q, 5001);
  assert.equal(middle.status, 200, JSON.stringify(middle.data));

  fake.state.balanceKobo = 6005000;
  const high = await withdraw(p, 60000);
  assert.equal(high.status, 200, JSON.stringify(high.data));
});

test('client shows the withdrawal server message unchanged', () => {
  const app = fs.readFileSync(path.join(root, 'whot/public/app.js'), 'utf8');
  const start = app.indexOf("if (action === 'withdraw-balance')");
  assert.ok(start >= 0);
  const block = app.slice(start, app.indexOf("if (action === 'move-prize')", start));
  assert.ok(block.includes('toast(e.message)'));
  assert.ok(app.includes('new Error(data.message || data.error ||'));
});
