import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = 4487;
const BASE = 'http://127.0.0.1:' + PORT;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'whot-event-push-'));
let child;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, route, body, token, cookie) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(BASE + route, { method, headers, body: body == null ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data, setCookie: res.headers.get('set-cookie') || '' };
}
let seq = 0;
async function signIn(name) {
  seq += 1;
  const email = 'evt' + seq + '@example.com';
  const r = await api('POST', '/api/auth/request', { name, email });
  const v = await api('POST', '/api/auth/verify', { name, email, code: r.data.devCode });
  assert.equal(v.status, 200, JSON.stringify(v.data));
  return { token: v.data.token, id: v.data.player.id, email, name };
}
function fakeSub(tag) {
  const e = crypto.createECDH('prime256v1'); e.generateKeys();
  return { endpoint: 'https://push.example.invalid/evt/' + tag, keys: { p256dh: e.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') } };
}
async function subscribe(p, tag) {
  const r = await api('POST', '/api/push/subscribe', { subscription: fakeSub(tag) }, p.token);
  assert.equal(r.status, 200, JSON.stringify(r.data));
}
async function pushes(id) {
  const r = await api('GET', '/api/test/alerts');
  return (r.data.pushes || []).filter((x) => !id || x.accountId === id);
}
async function waitPush(id, pred, ms = 12000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const hit = (await pushes(id)).find(pred);
    if (hit) return hit;
    await wait(200);
  }
  return null;
}
class Client {
  constructor() { this.rooms = []; this.waiters = []; }
  connect(hello) {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket('ws://127.0.0.1:' + PORT + '/ws');
      this.ws.on('open', () => this.ws.send(JSON.stringify(Object.assign({ type: 'hello' }, hello))));
      this.ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'room') this.rooms.push(msg.room);
        this.waiters = this.waiters.filter((w) => !w(msg));
      });
      this.ws.on('error', reject);
      this.waitRoom(() => true).then(resolve, reject);
    });
  }
  get room() { return this.rooms[this.rooms.length - 1]; }
  send(m) { this.ws.send(JSON.stringify(m)); }
  waitFor(pred, ms = 8000) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('timeout')), ms);
      this.waiters.push((m) => { if (pred(m)) { clearTimeout(t); resolve(m); return true; } return false; });
    });
  }
  waitRoom(pred, ms = 8000) {
    if (this.room && pred(this.room)) return Promise.resolve(this.room);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('timeout')), ms);
      this.waiters.push((m) => { if (m.type === 'room' && pred(m.room)) { clearTimeout(t); resolve(m.room); return true; } return false; });
    });
  }
  close() { try { this.ws.close(); } catch (e) {} }
}
let adminCookie;
async function admin() {
  if (adminCookie) return adminCookie;
  const u = await api('POST', '/api/admin/unlock', { token: 'evt-admin-token' });
  adminCookie = u.setCookie.split(';')[0];
  return adminCookie;
}

before(async () => {
  const env = Object.assign({}, process.env, { PORT: String(PORT), WHOT_DATA_DIR: dataDir, KP_TEST: '1', WHOT_PAY_MODE: 'test',
    KP_AUTH_SECRET: 'evt-secret', KP_ADMIN_TOKEN: 'evt-admin-token', KP_ADMIN_TOTP_FILE: path.join(dataDir, 'totp.json'), WHOT_PUBLIC_URL: BASE });
  delete env.RESEND_API_KEY;
  child = spawn(process.execPath, [path.join(HERE, '..', 'server.js')], { env, stdio: 'ignore' });
  for (let i = 0; i < 80; i++) { try { if ((await fetch(BASE + '/api/health')).ok) break; } catch (e) {} await wait(100); }
});
after(() => { if (child) child.kill('SIGTERM'); try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (e) {} });

test('push store: once per key, never to bots or guests', async () => {
  const { createPush } = (await import('../push.js')).default || await import('../push.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whot-push-unit-'));
  const ps = createPush({ DATA_DIR: dir, test: true });
  ps.subscribe('a_human', fakeSub('unit'));
  ps.subscribe('bot_1234', fakeSub('bot'));
  const log = [];
  const payload = { title: 't', body: 'b' };
  assert.equal(ps.notify('a_human', 'k1', payload, log), true);
  assert.equal(ps.notify('a_human', 'k1', payload, log), false, 'same key only once');
  assert.equal(ps.notify('bot_1234', 'k2', payload, log), false, 'bots never');
  assert.equal(ps.notify('g_guest', 'k3', payload, log), false, 'guests never');
  assert.equal(ps.notify('a_nosub', 'k4', payload, log), false, 'no subscription, nothing');
  await wait(50);
  assert.equal(log.length, 1);
  const again = createPush({ DATA_DIR: dir, test: true });
  assert.equal(again.notify('a_human', 'k1', payload, log), false, 'key remembered across restart');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('ready check and table started push once each, with table tag and table link', async () => {
  const host = await signIn('Ready Host');
  const guest = await signIn('Ready Guest');
  await subscribe(host, 'readyhost');
  await subscribe(guest, 'readyguest');
  const created = await api('POST', '/api/rooms', { name: host.name, stakeNaira: 500, maxPlayers: 2, isPrivate: true, rules: { mode: 'standard' } }, host.token);
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const code = created.data.room.code;
  const hostWs = new Client();
  await hostWs.connect({ code, token: host.token, name: host.name });
  await api('POST', '/api/payments/initialize', { code }, host.token);
  hostWs.close();
  await wait(150);
  await api('POST', '/api/rooms/' + code + '/join', { name: guest.name }, guest.token);
  const guestWs = new Client();
  await guestWs.connect({ code, token: guest.token, name: guest.name });
  await api('POST', '/api/payments/initialize', { code }, guest.token);

  const ready = await waitPush(host.id, (x) => x.payload.title === 'Everyone has paid');
  assert.ok(ready, 'absent host gets a ready-check push');
  assert.equal(ready.payload.body, 'Everyone has paid on table ' + code + '. Open it and tap Ready.');
  assert.equal(ready.payload.tag, 'whot-table-' + code);
  assert.equal(ready.payload.url, '/r/' + code);

  // Reconnect within the 2-minute throttle: no second ready push.
  const hostWs2 = new Client();
  await hostWs2.connect({ code, token: host.token, name: host.name });
  await wait(400);
  hostWs2.send({ type: 'ready', ready: true });
  await hostWs2.waitRoom((r) => r.status === 'playing');
  const started = await waitPush(host.id, (x) => x.payload.title === 'Your table has started');
  assert.ok(started, 'host gets a started push');
  assert.equal(started.payload.body, 'Table ' + code + ' (₦500) has started. Your cards are dealt.');
  assert.equal(started.payload.url, '/r/' + code);
  assert.equal(started.payload.tag, 'whot-table-' + code);
  const gStarted = await waitPush(guest.id, (x) => x.payload.title === 'Your table has started');
  assert.ok(gStarted, 'guest gets a started push');
  await wait(800);
  const hostPushes = await pushes(host.id);
  assert.equal(hostPushes.filter((x) => x.payload.title === 'Everyone has paid').length, 1, 'ready push not repeated inside the throttle');
  assert.equal(hostPushes.filter((x) => x.payload.title === 'Your table has started').length, 1, 'started push once');
  assert.equal((await pushes(guest.id)).filter((x) => x.payload.title === 'Your table has started').length, 1);
  hostWs2.close(); guestWs.close();
});

test('gift received pushes the recipient once; a duplicate gift sends nothing extra', async () => {
  const a = await signIn('Gift Sender');
  const b = await signIn('Gift Getter');
  for (const u of [a, b]) await api('POST', '/api/test/payment', { action: 'profile-set', fields: { games: 1 } }, u.token);
  await subscribe(b, 'giftb');
  const fund = await api('POST', '/api/wallet/fund', { amountNaira: 3000 }, a.token);
  await api('POST', '/api/test/payment', { action: 'fund-settle', reference: fund.data.reference, status: 'success' }, a.token);
  const giftId = 'gift-evt-1234567890';
  const g1 = await api('POST', '/api/wallet/gift', { giftId, toAccountId: b.id, amountNaira: 500 }, a.token);
  assert.equal(g1.status, 200, JSON.stringify(g1.data));
  const hit = await waitPush(b.id, (x) => x.payload.title === 'Gift received');
  assert.ok(hit);
  assert.equal(hit.payload.body, 'Gift Sender sent you ₦500');
  const g2 = await api('POST', '/api/wallet/gift', { giftId, toAccountId: b.id, amountNaira: 500 }, a.token);
  assert.equal(g2.data.duplicate, true);
  await wait(500);
  assert.equal((await pushes(b.id)).filter((x) => x.payload.title === 'Gift received').length, 1);
  assert.equal((await pushes(a.id)).length, 0, 'sender gets no gift push');
});

async function winnerWithBank(label) {
  const host = await signIn(label + ' Host');
  const guest = await signIn(label + ' Guest');
  const created = await api('POST', '/api/rooms', { name: host.name, stakeNaira: 100, maxPlayers: 2, isPrivate: true, rules: { mode: 'standard' } }, host.token);
  const code = created.data.room.code;
  await api('POST', '/api/rooms/' + code + '/join', { name: guest.name }, guest.token);
  const a = new Client(); const b = new Client();
  await a.connect({ code, token: host.token, name: host.name });
  await b.connect({ code, token: guest.token, name: guest.name });
  await api('POST', '/api/payments/initialize', { code }, host.token);
  await api('POST', '/api/payments/initialize', { code }, guest.token);
  a.send({ type: 'start' });
  await a.waitRoom((r) => r.status === 'playing');
  const byId = { [host.id]: a, [guest.id]: b };
  const clients = byId;
  let guard = 0;
  while (a.room.status === 'playing' && guard < 600) {
    guard += 1;
    const currentId = a.room.game.currentPlayerId;
    const client = clients[currentId];
    const view = client.room;
    const roomCount = client.rooms.length;
    if (view.game.playableIds.length) {
      const card = view.game.yourHand.find((c) => c.id === view.game.playableIds[0]);
      client.send({ type: 'play', cardId: card.id, calledShape: card.shape === 'whot' ? 'circle' : undefined });
    } else {
      client.send({ type: 'draw' });
    }
    await client.waitFor((m) => m.type === 'room' && client.rooms.length > roomCount, 8000);
    await wait(10);
  }
  assert.equal(a.room.status, 'finished');
  const winnerId = a.room.winnerId;
  a.close(); b.close();
  const winner = winnerId === host.id ? host : guest;
  const banks = await api('GET', '/api/banks', null, winner.token);
  await api('POST', '/api/bank', { bankCode: banks.data.banks[0].code, accountNumber: '0123456789' }, winner.token);
  return winner;
}

test('withdrawal rejected pushes once and says the money is back; paid pushes once', async () => {
  const cookie = await admin();
  const w1 = await winnerWithBank('Reject');
  await subscribe(w1, 'wd1');
  const wd = await api('POST', '/api/balance/withdraw', { amountNaira: 100 }, w1.token);
  assert.equal(wd.status, 200, JSON.stringify(wd.data));
  const queue = await api('GET', '/api/admin/queue', null, null, cookie);
  const row = queue.data.payouts.find((p) => p.withdrawalId === wd.data.withdrawalId);
  assert.ok(row);
  const rej = await api('POST', '/api/admin/payouts/reject', { id: row.id }, null, cookie);
  assert.equal(rej.status, 200, JSON.stringify(rej.data));
  const hit = await waitPush(w1.id, (x) => x.payload.title === 'Withdrawal not completed');
  assert.ok(hit, 'rejected withdrawal push');
  assert.equal(hit.payload.body, "Your ₦100 withdrawal didn't go through. The money is back in your wallet.");
  await api('POST', '/api/admin/payouts/reject', { id: row.id }, null, cookie);
  await wait(6000);
  assert.equal((await pushes(w1.id)).filter((x) => x.payload.title === 'Withdrawal not completed').length, 1);

  const w2 = await winnerWithBank('Paid');
  await subscribe(w2, 'wd2');
  const wd2 = await api('POST', '/api/balance/withdraw', { amountNaira: 100 }, w2.token);
  assert.equal(wd2.status, 200, JSON.stringify(wd2.data));
  const q2 = await api('GET', '/api/admin/queue', null, null, cookie);
  const row2 = q2.data.payouts.find((p) => p.withdrawalId === wd2.data.withdrawalId);
  const paid = await api('POST', '/api/admin/payouts/manual', { id: row2.id }, null, cookie);
  assert.equal(paid.status, 200, JSON.stringify(paid.data));
  const ph = await waitPush(w2.id, (x) => x.payload.title === 'Withdrawal paid');
  assert.ok(ph, 'paid withdrawal push');
  assert.equal(ph.payload.body, '₦100 sent to your bank');
  await wait(6000);
  assert.equal((await pushes(w2.id)).filter((x) => x.payload.title === 'Withdrawal paid').length, 1);
});

test('no push goes to bots', async () => {
  const host = await signIn('Bot Host');
  const created = await api('POST', '/api/rooms', { name: host.name, stakeNaira: 0, maxPlayers: 2, isPrivate: true, rules: { mode: 'standard' } }, host.token);
  const code = created.data.room.code;
  const h = new Client();
  await h.connect({ code, token: host.token, name: host.name });
  h.send({ type: 'add-bot' });
  await wait(300);
  h.send({ type: 'start' });
  await wait(800);
  const all = await pushes();
  assert.equal(all.filter((x) => String(x.accountId).startsWith('bot_')).length, 0);
  assert.equal((await pushes(host.id)).filter((x) => /table has started/.test(x.payload.title)).length, 0, 'free tables send no started push');
  h.close();
});
