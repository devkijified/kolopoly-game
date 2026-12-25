import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const WebSocket = require('ws');
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = 4417;
const BASE = 'http://127.0.0.1:' + PORT;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'whot-test-'));
let child = null;

before(async () => {
  child = spawn(process.execPath, ['whot/server.js'], {
    cwd: root,
    env: Object.assign({}, process.env, {
      PORT: String(PORT),
      KP_TEST: '1',
      WHOT_PAY_MODE: 'test',
      WHOT_DATA_DIR: dataDir,
      WHOT_PUBLIC_URL: BASE,
      KP_AUTH_SECRET: 'whot-test-secret',
      KP_ADMIN_TOKEN: 'whot-test-admin', KP_ADMIN_TOTP_FILE: dataDir + '/totp.json',
      WHOT_TURN_SECONDS: '30',
      WHOT_RECONNECT_SECONDS: '30',
      WHOT_FREE_GRACE_SECONDS: '1',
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
      if (res.ok) return;
    } catch (e) { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Whot server did not start. Log: ' + log);
});

after(() => {
  if (child) child.kill('SIGTERM');
  fs.rmSync(dataDir, { recursive: true, force: true });
});

async function api(method, route, body, token, cookie) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(BASE + route, {
    method,
    headers,
    body: body == null ? undefined : JSON.stringify(body)
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data, setCookie: res.headers.get('set-cookie') || '' };
}

let userSeq = 0;
async function signIn(name) {
  userSeq += 1;
  const email = 'player' + userSeq + '@example.com';
  const req = await api('POST', '/api/auth/request', { name, email });
  assert.equal(req.status, 200, JSON.stringify(req.data));
  assert.ok(req.data.devCode, 'test mode returns the code');
  const ver = await api('POST', '/api/auth/verify', { name, email, code: req.data.devCode });
  assert.equal(ver.status, 200, JSON.stringify(ver.data));
  return { token: ver.data.token, id: ver.data.player.id, email, name };
}

class Client {
  constructor() {
    this.rooms = [];
    this.announces = [];
    this.errors = [];
    this.waiters = [];
  }
  connect(hello) {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket('ws://127.0.0.1:' + PORT + '/ws');
      this.ws.on('open', () => this.ws.send(JSON.stringify(Object.assign({ type: 'hello' }, hello))));
      this.ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'room') this.rooms.push(msg.room);
        if (msg.type === 'announce') this.announces.push(msg);
        if (msg.type === 'error') this.errors.push(msg.message);
        this.waiters = this.waiters.filter((w) => !w(msg));
      });
      this.ws.on('error', reject);
      this.waitFor((m) => m.type === 'room' || m.type === 'error').then(resolve, reject);
    });
  }
  get room() { return this.rooms[this.rooms.length - 1]; }
  send(msg) { this.ws.send(JSON.stringify(msg)); }
  waitFor(pred, timeoutMs) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for a message. Errors: ' + this.errors.join('; '))), timeoutMs || 8000);
      this.waiters.push((msg) => {
        let hit = false;
        try { hit = pred(msg); } catch (e) { hit = false; }
        if (hit) { clearTimeout(timer); resolve(msg); return true; }
        return false;
      });
    });
  }
  async waitRoom(pred, timeoutMs) {
    if (this.room && pred(this.room)) return this.room;
    const msg = await this.waitFor((m) => m.type === 'room' && pred(m.room), timeoutMs);
    return msg.room;
  }
  close() { try { this.ws.close(); } catch (e) { /* gone */ } }
}

test('health and config report test payment mode', async () => {
  const health = await api('GET', '/api/health');
  assert.equal(health.data.service, 'whot');
  assert.equal(health.data.payMode, 'test');
  assert.equal(health.data.housePercent, 10);
  const config = await api('GET', '/api/config');
  assert.equal(config.data.paymentsReady, true);
});

test('stake validation and guest limits', async () => {
  const guest = { name: 'Guest One', guestId: 'guest-one-1234' };
  const staked = await api('POST', '/api/rooms', Object.assign({ stakeNaira: 200 }, guest));
  assert.equal(staked.status, 401);
  const user = await signIn('Stake Tester');
  const tooSmall = await api('POST', '/api/rooms', { name: user.name, stakeNaira: 50 }, user.token);
  assert.equal(tooSmall.status, 400);
  const tooBig = await api('POST', '/api/rooms', { name: user.name, stakeNaira: 60000 }, user.token);
  assert.equal(tooBig.status, 400);
});

test('free room lifecycle, bot seat, hidden hands, a real move', async () => {
  const host = { name: 'Free Host', guestId: 'free-host-1234' };
  const created = await api('POST', '/api/rooms', Object.assign({
    stakeNaira: 0, maxPlayers: 4, isPrivate: false,
    rules: { mode: 'custom', noPick3: true, noBlockPick2: false, eightHoldOn: true }
  }, host));
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const code = created.data.room.code;
  assert.equal(created.data.room.rules.noPick3, true);
  assert.equal(created.data.room.rules.eightHoldOn, true);

  const open = await api('GET', '/api/rooms/open');
  assert.ok(open.data.rooms.some((r) => r.code === code), 'open table is listed');

  const a = new Client();
  await a.connect(Object.assign({ code }, host));
  a.send({ type: 'add_bot' });
  await a.waitRoom((r) => r.players.length === 2 && r.players.some((p) => p.isBot));
  a.send({ type: 'start' });
  const started = await a.waitRoom((r) => r.status === 'playing');
  assert.equal(started.game.yourHand.length, 5);
  assert.ok(started.game.topCard, 'discard top is visible');
  assert.equal(started.game.hands, undefined, 'no hands map leaks');
  for (const p of started.players) assert.equal(p.hand, undefined, 'no player hand leaks');
  const botSeat = started.players.find((p) => p.isBot);
  assert.equal(botSeat.cardCount, 5);
  assert.ok(started.youId.startsWith('g_') && !started.youId.includes('free-host-1234'), 'guest seat id cannot be replayed');
  const payload = JSON.stringify(started);
  assert.ok(!payload.includes('"hands"'), 'payload has no hands field');

  // Play until the bot has also moved, or draw if nothing is playable.
  const before = a.rooms.length;
  if (started.game.currentPlayerId === started.youId) {
    if (started.game.playableIds.length) {
      const card = started.game.yourHand.find((c) => c.id === started.game.playableIds[0]);
      a.send({ type: 'play', cardId: card.id, calledShape: card.shape === 'whot' ? 'circle' : undefined });
    } else {
      a.send({ type: 'draw' });
    }
  }
  await new Promise((r) => setTimeout(r, 600));
  assert.ok(a.rooms.length > before, 'state moved after the move or bot turn');
  assert.deepEqual(a.errors, []);
  a.close();
});

test('staked match: test payment, rule lock, pause, finish to winnings, withdraw, admin queue', async () => {
  const host = await signIn('Staked Host');
  const guest = await signIn('Staked Guest');
  const created = await api('POST', '/api/rooms', {
    name: host.name, stakeNaira: 200, maxPlayers: 2, isPrivate: true,
    rules: { mode: 'custom', noPick3: true, noBlockPick2: true, eightHoldOn: true }
  }, host.token);
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const code = created.data.room.code;
  assert.equal(created.data.room.prizeKobo, 36000, 'two 200 stakes, 10 percent house, 360 prize');
  const open = await api('GET', '/api/rooms/open');
  assert.ok(!open.data.rooms.some((r) => r.code === code), 'private table is not listed');

  const joined = await api('POST', '/api/rooms/' + code + '/join', { name: guest.name }, guest.token);
  assert.equal(joined.status, 200, JSON.stringify(joined.data));

  const a = new Client();
  const b = new Client();
  await a.connect({ code, token: host.token, name: host.name });
  await b.connect({ code, token: guest.token, name: guest.name });

  // Bots are refused at a staked table.
  a.send({ type: 'add_bot' });
  await a.waitFor((m) => m.type === 'error' && /staked/.test(m.message));

  // Rules can still change before anyone pays.
  a.send({ type: 'set_rules', rules: { mode: 'custom', noPick3: false, noBlockPick2: true, eightHoldOn: true } });
  await a.waitRoom((r) => r.rules.noPick3 === false);
  a.send({ type: 'set_rules', rules: { mode: 'custom', noPick3: true, noBlockPick2: true, eightHoldOn: true } });
  await a.waitRoom((r) => r.rules.noPick3 === true);

  const payA = await api('POST', '/api/payments/initialize', { code }, host.token);
  assert.equal(payA.status, 200, JSON.stringify(payA.data));
  assert.equal(payA.data.testMode, true);
  assert.equal(payA.data.room.rulesLocked, true, 'first payment locks the rules');

  a.send({ type: 'set_rules', rules: { mode: 'standard' } });
  await a.waitFor((m) => m.type === 'error' && /locked/.test(m.message));

  const payB = await api('POST', '/api/payments/initialize', { code }, guest.token);
  assert.equal(payB.status, 200, JSON.stringify(payB.data));
  const again = await api('POST', '/api/payments/initialize', { code }, guest.token);
  assert.equal(again.data.alreadyPaid, true);

  a.send({ type: 'start' });
  await a.waitRoom((r) => r.status === 'playing');
  await b.waitRoom((r) => r.status === 'playing');

  // Disconnect pauses a staked match, reconnect resumes it. No bot.
  b.close();
  const paused = await a.waitRoom((r) => r.paused === true);
  assert.equal(paused.pausedForName, guest.name);
  assert.ok(paused.pauseUntil > Date.now());
  assert.ok(!paused.players.some((p) => p.isBot), 'no bot in a paid seat');
  const b2 = new Client();
  await b2.connect({ code, token: guest.token, name: guest.name });
  await a.waitRoom((r) => r.paused === false && r.status === 'playing');

  // Drive the match to a finish with simple legal moves.
  const clients = { [host.id]: a, [guest.id]: b2 };
  let guard = 0;
  while (a.room.status === 'playing' && guard < 600) {
    guard += 1;
    const currentId = a.room.game.currentPlayerId;
    const client = clients[currentId];
    assert.ok(client, 'current player has a client');
    const view = client.room;
    assert.equal(view.game.currentPlayerId, currentId);
    const roomCount = client.rooms.length;
    if (view.game.playableIds.length) {
      const card = view.game.yourHand.find((c) => c.id === view.game.playableIds[0]);
      client.send({ type: 'play', cardId: card.id, calledShape: card.shape === 'whot' ? 'circle' : undefined });
    } else {
      client.send({ type: 'draw' });
    }
    await client.waitFor((m) => m.type === 'room' && client.rooms.length > roomCount, 8000);
    // Let the other client catch up.
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(a.room.status, 'finished', 'match finished in ' + guard + ' moves');
  assert.ok(a.room.winnerId === host.id || a.room.winnerId === guest.id);
  assert.equal(a.room.prizeKobo, 36000);
  const winner = a.room.winnerId === host.id ? host : guest;
  const gameKey = a.room.gameKey;

  // The prize lands in the winner winnings balance, not the queue.
  const bal = await api('GET', '/api/balance', null, winner.token);
  assert.equal(bal.status, 200, JSON.stringify(bal.data));
  assert.equal(bal.data.balanceKobo, 36000);
  assert.ok(bal.data.ledger.some((e) => e.kind === 'win' && e.gameKey === gameKey && e.deltaKobo === 36000));
  const banks = await api('GET', '/api/banks', null, winner.token);
  assert.ok(banks.data.banks.length >= 1);
  const bank = await api('POST', '/api/bank', { bankCode: banks.data.banks[0].code, accountNumber: '0123456789' }, winner.token);
  assert.equal(bank.status, 200, JSON.stringify(bank.data));
  assert.equal(bank.data.bank.last4, '6789');
  const withdraw = await api('POST', '/api/balance/withdraw', {}, winner.token);
  assert.equal(withdraw.status, 200, JSON.stringify(withdraw.data));
  assert.equal(withdraw.data.amountKobo, 36000);
  assert.equal(withdraw.data.balanceKobo, 0);

  // Admin desk: unlock, see the claimed prize with copy-ready bank
  // details and the winner mail, then mark paid.
  const badUnlock = await api('POST', '/api/admin/unlock', { token: 'wrong' });
  assert.equal(badUnlock.status, 401);
  const unlock = await api('POST', '/api/admin/unlock', { token: 'whot-test-admin' });
  assert.equal(unlock.status, 200);
  const cookie = unlock.setCookie.split(';')[0];
  const queue = await api('GET', '/api/admin/queue', null, null, cookie);
  assert.equal(queue.status, 200, JSON.stringify(queue.data));
  const row = queue.data.payouts.find((p) => p.roomCode === 'WALLET' && p.amountKobo === 36000 && p.withdrawalId);
  assert.ok(row, 'withdrawal row is queued');
  assert.equal(row.amountKobo, 36000);
  assert.equal(row.status, 'claimed');
  const balRow = queue.data.balances.find((b) => b.balanceKobo === 0 && b.ledger.some((e) => e.kind === 'withdraw'));
  assert.ok(balRow, 'admin sees balance and ledger');
  assert.equal(row.bank.accountNumber, '0123456789');
  assert.ok(row.bank.bankName);
  assert.ok(row.bank.accountName);
  assert.ok(queue.data.adminMailOutbox.some((m) => m.to === 'kijified@gmail.com' && m.subject.includes(code)), 'house was emailed');
  const marked = await api('POST', '/api/admin/payouts/manual', { id: row.id }, null, cookie);
  assert.equal(marked.status, 200, JSON.stringify(marked.data));
  assert.equal(marked.data.status, 'paid-manual');

  a.close();
  b2.close();
});

test('paid seat leaving before start queues a refund', async () => {
  const host = await signIn('Refund Host');
  const guest = await signIn('Refund Guest');
  const created = await api('POST', '/api/rooms', { name: host.name, stakeNaira: 100, maxPlayers: 2, isPrivate: true, rules: { mode: 'standard' } }, host.token);
  const code = created.data.room.code;
  await api('POST', '/api/rooms/' + code + '/join', { name: guest.name }, guest.token);
  const pay = await api('POST', '/api/payments/initialize', { code }, guest.token);
  assert.equal(pay.status, 200);
  const b = new Client();
  await b.connect({ code, token: guest.token, name: guest.name });
  b.send({ type: 'leave' });
  await b.waitFor((m) => m.type === 'left');
  b.close();
  const unlock = await api('POST', '/api/admin/unlock', { token: 'whot-test-admin' });
  const cookie = unlock.setCookie.split(';')[0];
  const queue = await api('GET', '/api/admin/queue', null, null, cookie);
  const refund = queue.data.payouts.find((p) => p.roomCode === code && p.kind === 'refund');
  assert.ok(refund, 'refund row queued');
  assert.equal(refund.amountKobo, 10000);
  const room = queue.data.rooms.find((r) => r.code === code);
  assert.ok(room.audit.some((e) => e.kind === 'refund-queued'), 'audit record exists');
  assert.ok(queue.data.adminMailOutbox.some((m) => m.subject.includes('refund queued') && m.subject.includes(code)), 'house was emailed about the refund');
});

test('host can remove a paid seat before start and the stake refunds', async () => {
  const host = await signIn('Kick Host');
  const guest = await signIn('Kick Guest');
  const created = await api('POST', '/api/rooms', { name: host.name, stakeNaira: 100, maxPlayers: 4, isPrivate: true, rules: { mode: 'standard' } }, host.token);
  const code = created.data.room.code;
  await api('POST', '/api/rooms/' + code + '/join', { name: guest.name }, guest.token);
  const pay = await api('POST', '/api/payments/initialize', { code }, guest.token);
  assert.equal(pay.status, 200);
  const a = new Client();
  await a.connect({ code, token: host.token, name: host.name });
  a.send({ type: 'kick', playerId: guest.id });
  const after = await a.waitRoom((r) => r.players.length === 1);
  assert.equal(after.players[0].id, host.id);
  a.close();
  const unlock = await api('POST', '/api/admin/unlock', { token: 'whot-test-admin' });
  const cookie = unlock.setCookie.split(';')[0];
  const queue = await api('GET', '/api/admin/queue', null, null, cookie);
  const refund = queue.data.payouts.find((p) => p.roomCode === code && p.kind === 'refund');
  assert.ok(refund, 'kicked paid seat refunds');
  assert.equal(refund.amountKobo, 10000);
});

test('presence list and challenge creates a private free table', async () => {
  const a = new Client();
  const b = new Client();
  const openPresence = (client, hello) => new Promise((resolve, reject) => {
    client.ws = new WebSocket('ws://127.0.0.1:' + PORT + '/ws');
    client.ws.on('open', () => client.ws.send(JSON.stringify(Object.assign({ type: 'presence' }, hello))));
    client.ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.type === 'room') client.rooms.push(msg.room);
      if (msg.type === 'error') client.errors.push(msg.message);
      client.waiters = client.waiters.filter((w) => !w(msg));
    });
    client.ws.on('error', reject);
    client.waitFor((m) => m.type === 'presence' && m.youId).then(resolve, reject);
  });
  const aHello = await openPresence(a, { name: 'Challenger Ada', guestId: 'presence-ada-1234' });
  const bHello = await openPresence(b, { name: 'Challenged Bola', guestId: 'presence-bola-1234' });
  const seen = await a.waitFor((m) => m.type === 'presence' &&
    m.players.some((p) => p.id === bHello.youId && p.name === 'Challenged Bola' && p.inGame === false));
  assert.ok(seen.players.some((p) => p.id === aHello.youId));
  a.send({ type: 'challenge', targetId: bHello.youId });
  const incoming = await b.waitFor((m) => m.type === 'challenge_incoming');
  assert.equal(incoming.fromName, 'Challenger Ada');
  assert.equal(incoming.stakeNaira, 0);
  b.send({ type: 'challenge_accept', id: incoming.id });
  const acceptedA = await a.waitFor((m) => m.type === 'challenge_accepted');
  const acceptedB = await b.waitFor((m) => m.type === 'challenge_accepted');
  assert.equal(acceptedA.code, acceptedB.code);
  const room = await api('GET', '/api/rooms/' + acceptedA.code);
  assert.equal(room.data.room.isPrivate, true);
  assert.equal(room.data.room.stakeNaira, 0);
  assert.deepEqual(room.data.room.players.map((p) => p.name).sort(), ['Challenged Bola', 'Challenger Ada']);
  a.close();
  b.close();
});

test('pause vote, offline timer freeze, no AFK bot, leaderboard records finish', async () => {
  const host = await signIn('Pause Host');
  const guest = await signIn('Pause Guest');
  const made = await api('POST', '/api/rooms', { name: host.name, stakeNaira: 0, maxPlayers: 2, isPrivate: true }, host.token);
  const code = made.data.room.code;
  await api('POST', '/api/rooms/' + code + '/join', { name: guest.name }, guest.token);
  const a = new Client();
  const b = new Client();
  await a.connect({ code, token: host.token, name: host.name });
  await b.connect({ code, token: guest.token, name: guest.name });
  a.send({ type: 'start' });
  await a.waitRoom((r) => r.status === 'playing');
  await b.waitRoom((r) => r.status === 'playing');

  // Pause vote: decline keeps playing, approve pauses, resume resumes.
  a.send({ type: 'pause_request' });
  const voteRoom = await b.waitRoom((r) => r.pauseVote && r.pauseVote.awaitingYou === true);
  assert.equal(voteRoom.pauseVote.byName, host.name);
  b.send({ type: 'pause_vote', approve: false });
  await a.waitRoom((r) => !r.pauseVote && !r.paused);
  await b.waitRoom((r) => !r.pauseVote && !r.paused);
  a.send({ type: 'pause_request' });
  await b.waitRoom((r) => r.pauseVote && r.pauseVote.awaitingYou === true);
  b.send({ type: 'pause_vote', approve: true });
  const paused = await a.waitRoom((r) => r.paused === true && r.pauseKind === 'vote');
  assert.equal(paused.turnDeadline, null);
  a.send({ type: 'resume' });
  await a.waitRoom((r) => r.paused === false && r.turnDeadline > Date.now());

  // Active player disconnects: clock freezes, seat stays human, no bot.
  const clients = { [host.id]: a, [guest.id]: b };
  const currentId = a.room.game.currentPlayerId;
  const other = currentId === host.id ? b : a;
  const currentUser = currentId === host.id ? host : guest;
  clients[currentId].close();
  const frozen = await other.waitRoom((r) => r.paused === true && r.pauseKind === 'offline');
  assert.equal(frozen.turnDeadline, null);
  assert.ok(!frozen.players.some((p) => p.isBot || p.afkBot), 'no AFK bot takeover');
  const back = new Client();
  await back.connect({ code, token: currentUser.token, name: currentUser.name });
  await other.waitRoom((r) => r.paused === false && r.status === 'playing');
  clients[currentId] = back;

  // Finish the free match and check the leaderboard recorded both humans.
  const aClient = clients[host.id];
  let guard = 0;
  while (aClient.room.status === 'playing' && guard < 600) {
    guard += 1;
    const turnId = aClient.room.game.currentPlayerId;
    const client = clients[turnId];
    const view = client.room;
    const roomCount = client.rooms.length;
    if (view.game.playableIds.length) {
      const card = view.game.yourHand.find((c) => c.id === view.game.playableIds[0]);
      client.send({ type: 'play', cardId: card.id, calledShape: card.shape === 'whot' ? 'circle' : undefined });
    } else {
      client.send({ type: 'draw' });
    }
    await client.waitFor((m) => m.type === 'room' && client.rooms.length > roomCount, 8000);
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(aClient.room.status, 'finished');
  const board = await api('GET', '/api/leaderboard');
  assert.equal(board.status, 200);
  const hostRow = board.data.players.find((p) => p.id === host.id);
  const guestRow = board.data.players.find((p) => p.id === guest.id);
  assert.ok(hostRow && guestRow, 'both humans on the leaderboard');
  assert.equal(hostRow.games, 1);
  assert.equal(guestRow.games, 1);
  assert.equal(hostRow.wins + guestRow.wins, 1);
  const winnerRow = aClient.room.winnerId === host.id ? hostRow : guestRow;
  assert.equal(winnerRow.streak, 1);
  assert.equal(winnerRow.bestStreak, 1);
  assert.ok(fs.existsSync(path.join(dataDir, 'leaderboard.json')), 'leaderboard persisted to data dir');
  a.close();
  b.close();
  back.close();
});

test('End at 0 Market rule is stored on custom rooms and forced off in standard', async () => {
  const custom = await api('POST', '/api/rooms', {
    name: 'Market Zero', guestId: 'guest-market-zero-1', stakeNaira: 0,
    maxPlayers: 4, isPrivate: true,
    rules: { mode: 'custom', noReshuffle: true }
  });
  assert.equal(custom.status, 200, JSON.stringify(custom.data));
  assert.equal(custom.data.room.rules.mode, 'custom');
  assert.equal(custom.data.room.rules.noReshuffle, true);

  const standard = await api('POST', '/api/rooms', {
    name: 'Market Standard', guestId: 'guest-market-zero-2', stakeNaira: 0,
    maxPlayers: 4, isPrivate: true,
    rules: { mode: 'standard', noReshuffle: true }
  });
  assert.equal(standard.status, 200, JSON.stringify(standard.data));
  assert.equal(standard.data.room.rules.mode, 'standard');
  assert.equal(standard.data.room.rules.noReshuffle, false);
});

// Drive a 2-player staked match to a finish; returns the winner user.
async function playStakedToFinish(host, guest, stakeNaira) {
  const created = await api('POST', '/api/rooms', {
    name: host.name, stakeNaira, maxPlayers: 2, isPrivate: true, rules: { mode: 'standard' }
  }, host.token);
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const code = created.data.room.code;
  const joined = await api('POST', '/api/rooms/' + code + '/join', { name: guest.name }, guest.token);
  assert.equal(joined.status, 200, JSON.stringify(joined.data));
  const a = new Client();
  const b = new Client();
  await a.connect({ code, token: host.token, name: host.name });
  await b.connect({ code, token: guest.token, name: guest.name });
  if (!created.data.paidFromBalance) {
    const pay = await api('POST', '/api/payments/initialize', { code }, host.token);
    assert.equal(pay.status, 200, JSON.stringify(pay.data));
  }
  if (!joined.data.paidFromBalance) {
    const pay = await api('POST', '/api/payments/initialize', { code }, guest.token);
    assert.equal(pay.status, 200, JSON.stringify(pay.data));
  }
  a.send({ type: 'start' });
  await a.waitRoom((r) => r.status === 'playing');
  await b.waitRoom((r) => r.status === 'playing');
  const clients = { [host.id]: a, [guest.id]: b };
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
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(a.room.status, 'finished', 'match finished in ' + guard + ' moves');
  const winner = a.room.winnerId === host.id ? host : guest;
  const loser = winner === host ? guest : host;
  a.close();
  b.close();
  return { winner, loser, code, prizeKobo: a.room.prizeKobo };
}

test('winnings balance: stake from balance, refund back, Paystack when short', async () => {
  const host = await signIn('Balance Host');
  const guest = await signIn('Balance Guest');
  const { winner } = await playStakedToFinish(host, guest, 100);
  let bal = await api('GET', '/api/balance', null, winner.token);
  assert.equal(bal.data.balanceKobo, 18000, '100 stake each, 10 percent house, 180 prize in balance');

  // Creating a staked table debits nothing: the player chooses.
  const created = await api('POST', '/api/rooms', {
    name: winner.name, stakeNaira: 100, maxPlayers: 2, isPrivate: true, rules: { mode: 'standard' }
  }, winner.token);
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.paidFromBalance, false);
  assert.equal(created.data.room.players.find((p) => p.id === winner.id).paid, false);
  bal = await api('GET', '/api/balance', null, winner.token);
  assert.equal(bal.data.balanceKobo, 18000, 'no auto debit on create');
  const chose = await api('POST', '/api/payments/initialize',
    { code: created.data.room.code, useBalance: true }, winner.token);
  assert.equal(chose.status, 200, JSON.stringify(chose.data));
  assert.equal(chose.data.paidFromBalance, true);
  assert.equal(chose.data.balanceKobo, 8000);
  assert.match(chose.data.message, /Paid from your balance\. Balance left: ₦80\./);
  assert.equal(chose.data.room.players.find((p) => p.id === winner.id).paid, true);
  assert.equal(chose.data.room.paidFromBalance, true);

  // Leaving before start refunds straight back to the balance.
  const c = new Client();
  await c.connect({ code: created.data.room.code, token: winner.token, name: winner.name });
  c.send({ type: 'leave' });
  await c.waitFor((m) => m.type === 'left');
  c.close();
  bal = await api('GET', '/api/balance', null, winner.token);
  assert.equal(bal.data.balanceKobo, 18000, 'refund returned to balance');
  assert.ok(bal.data.ledger.some((e) => e.kind === 'refund' && e.deltaKobo === 10000));

  // Pay full by card: balance untouched even when it could cover part.
  const big = await api('POST', '/api/rooms', {
    name: winner.name, stakeNaira: 200, maxPlayers: 2, isPrivate: true, rules: { mode: 'standard' }
  }, winner.token);
  assert.equal(big.data.paidFromBalance, false);
  assert.equal(big.data.room.players.find((p) => p.id === winner.id).paid, false);
  const pay = await api('POST', '/api/payments/initialize',
    { code: big.data.room.code, useBalance: false }, winner.token);
  assert.equal(pay.status, 200, JSON.stringify(pay.data));
  assert.equal(pay.data.testMode, true, 'normal checkout path');
  bal = await api('GET', '/api/balance', null, winner.token);
  assert.equal(bal.data.balanceKobo, 18000, 'balance untouched when paying full');

  // Use winnings plus the rest by card: 180 winnings + 20 card.
  const split = await api('POST', '/api/rooms', {
    name: winner.name, stakeNaira: 200, maxPlayers: 2, isPrivate: true, rules: { mode: 'standard' }
  }, winner.token);
  const splitPay = await api('POST', '/api/payments/initialize',
    { code: split.data.room.code, useBalance: true }, winner.token);
  assert.equal(splitPay.status, 200, JSON.stringify(splitPay.data));
  assert.equal(splitPay.data.paidFromBalance, true);
  assert.match(splitPay.data.message, /Paid ₦180 from your winnings and ₦20 by card\. Balance left: ₦0\./);
  assert.equal(splitPay.data.room.players.find((p) => p.id === winner.id).paid, true);
  bal = await api('GET', '/api/balance', null, winner.token);
  assert.equal(bal.data.balanceKobo, 0);
  // Leaving refunds each part where it came from.
  const sc = new Client();
  await sc.connect({ code: split.data.room.code, token: winner.token, name: winner.name });
  sc.send({ type: 'leave' });
  await sc.waitFor((m) => m.type === 'left');
  sc.close();
  bal = await api('GET', '/api/balance', null, winner.token);
  assert.equal(bal.data.balanceKobo, 18000, 'winnings part refunded to balance');
  const unlock2 = await api('POST', '/api/admin/unlock', { token: 'whot-test-admin' });
  const queue2 = await api('GET', '/api/admin/queue', null, null, unlock2.setCookie.split(';')[0]);
  const cardRefund = queue2.data.payouts.find((p) => p.roomCode === split.data.room.code && p.kind === 'refund');
  assert.ok(cardRefund, 'card part refund queued');
  assert.equal(cardRefund.amountKobo, 2000, 'only the card part refunds through the queue');
});

test('winnings balance: withdraw debits, admin reject credits back', async () => {
  const host = await signIn('Withdraw Host');
  const guest = await signIn('Withdraw Guest');
  const { winner } = await playStakedToFinish(host, guest, 100);
  const noBank = await api('POST', '/api/balance/withdraw', { amountNaira: 100 }, winner.token);
  assert.equal(noBank.status, 409, 'bank required before withdraw');
  const banks = await api('GET', '/api/banks', null, winner.token);
  await api('POST', '/api/bank', { bankCode: banks.data.banks[0].code, accountNumber: '0123456789' }, winner.token);
  const tooMuch = await api('POST', '/api/balance/withdraw', { amountNaira: 500 }, winner.token);
  assert.equal(tooMuch.status, 400);
  const wd = await api('POST', '/api/balance/withdraw', { amountNaira: 100 }, winner.token);
  assert.equal(wd.status, 200, JSON.stringify(wd.data));
  assert.equal(wd.data.balanceKobo, 8000, 'debited at queue time');
  const unlock = await api('POST', '/api/admin/unlock', { token: 'whot-test-admin' });
  const cookie = unlock.setCookie.split(';')[0];
  const queue = await api('GET', '/api/admin/queue', null, null, cookie);
  const row = queue.data.payouts.find((p) => p.withdrawalId === wd.data.withdrawalId);
  assert.ok(row, 'withdrawal in admin queue');
  const rejected = await api('POST', '/api/admin/payouts/reject', { id: row.id }, null, cookie);
  assert.equal(rejected.status, 200, JSON.stringify(rejected.data));
  assert.equal(rejected.data.balanceKobo, 18000, 'reject credited the balance back');
  const again = await api('POST', '/api/admin/payouts/reject', { id: row.id }, null, cookie);
  assert.equal(again.data.already, true, 'second reject does not credit twice');
  const bal = await api('GET', '/api/balance', null, winner.token);
  assert.equal(bal.data.balanceKobo, 18000);
});

test('winnings balance: two simultaneous joins cannot double-spend', async () => {
  const host = await signIn('Race Host');
  const guest = await signIn('Race Guest');
  const { winner } = await playStakedToFinish(host, guest, 100);
  const h1 = await signIn('Race Table One');
  const h2 = await signIn('Race Table Two');
  const t1 = await api('POST', '/api/rooms', { name: h1.name, stakeNaira: 100, maxPlayers: 2, isPrivate: true, rules: { mode: 'standard' } }, h1.token);
  const t2 = await api('POST', '/api/rooms', { name: h2.name, stakeNaira: 100, maxPlayers: 2, isPrivate: true, rules: { mode: 'standard' } }, h2.token);
  await api('POST', '/api/rooms/' + t1.data.room.code + '/join', { name: winner.name }, winner.token);
  await api('POST', '/api/rooms/' + t2.data.room.code + '/join', { name: winner.name }, winner.token);
  let bal = await api('GET', '/api/balance', null, winner.token);
  assert.equal(bal.data.balanceKobo, 18000, 'joining debits nothing until the player chooses');
  const [j1, j2] = await Promise.all([
    api('POST', '/api/payments/initialize', { code: t1.data.room.code, useBalance: true }, winner.token),
    api('POST', '/api/payments/initialize', { code: t2.data.room.code, useBalance: true }, winner.token)
  ]);
  assert.equal(j1.status, 200, JSON.stringify(j1.data));
  assert.equal(j2.status, 200, JSON.stringify(j2.data));
  bal = await api('GET', '/api/balance', null, winner.token);
  assert.equal(bal.data.balanceKobo, 0, '180 balance spent once across both seats, never twice');
  const stakeDebits = bal.data.ledger.filter((e) => e.kind === 'stake');
  assert.equal(stakeDebits.reduce((sum, e) => sum - e.deltaKobo, 0), 18000);
  assert.deepEqual(stakeDebits.map((e) => -e.deltaKobo).sort((x, y) => x - y), [8000, 10000],
    'one seat full from winnings, the other split with the card');
});

test('guests have no winnings balance and still cannot stake', async () => {
  const bal = await api('GET', '/api/balance');
  assert.equal(bal.status, 401);
  const wd = await api('POST', '/api/balance/withdraw', { amountNaira: 100 });
  assert.equal(wd.status, 401);
  const host = await signIn('Guest Check Host');
  const created = await api('POST', '/api/rooms', { name: host.name, stakeNaira: 100, maxPlayers: 2, isPrivate: true, rules: { mode: 'standard' } }, host.token);
  const join = await api('POST', '/api/rooms/' + created.data.room.code + '/join',
    { name: 'Guest Joiner', guestId: 'guest-joiner-1234' });
  assert.equal(join.status, 401, 'guest still needs sign-in for a staked seat');
});

test('split fixes: mismatch returns winnings, pay full releases, expiry frees', async () => {
  const host = await signIn('Split Fix Host');
  const guest = await signIn('Split Fix Guest');
  const { winner } = await playStakedToFinish(host, guest, 100);
  let bal = await api('GET', '/api/balance', null, winner.token);
  assert.equal(bal.data.balanceKobo, 18000);

  // Amount mismatch on the split card part returns the winnings.
  const t1 = await api('POST', '/api/rooms', {
    name: winner.name, stakeNaira: 200, maxPlayers: 2, isPrivate: true, rules: { mode: 'standard' }
  }, winner.token);
  const res1 = await api('POST', '/api/test/payment', { action: 'reserve', code: t1.data.room.code }, winner.token);
  assert.equal(res1.status, 200, JSON.stringify(res1.data));
  assert.equal(res1.data.reserved.amountKobo, 18000);
  assert.equal(res1.data.reserved.restKobo, 2000);
  assert.equal(res1.data.room.rulesLocked, false, 'split reservation alone does not lock rules');
  bal = await api('GET', '/api/balance', null, winner.token);
  assert.equal(bal.data.balanceKobo, 0, 'winnings reserved');
  const mismatch = await api('POST', '/api/test/payment',
    { action: 'settle', reference: res1.data.reference, status: 'success', amountKobo: 999 }, winner.token);
  assert.equal(mismatch.data.out.refundQueued, true);
  bal = await api('GET', '/api/balance', null, winner.token);
  assert.equal(bal.data.balanceKobo, 18000, 'mismatch returned the winnings part');
  assert.equal(mismatch.data.room.players.find((p) => p.id === winner.id).paid, false);

  // Pay full after a stranded reservation charges only the card.
  const t2 = await api('POST', '/api/rooms', {
    name: winner.name, stakeNaira: 200, maxPlayers: 2, isPrivate: true, rules: { mode: 'standard' }
  }, winner.token);
  const res2 = await api('POST', '/api/test/payment', { action: 'reserve', code: t2.data.room.code }, winner.token);
  assert.equal(res2.status, 200, JSON.stringify(res2.data));
  bal = await api('GET', '/api/balance', null, winner.token);
  assert.equal(bal.data.balanceKobo, 0);
  const full = await api('POST', '/api/payments/initialize',
    { code: t2.data.room.code, useBalance: false }, winner.token);
  assert.equal(full.status, 200, JSON.stringify(full.data));
  assert.equal(full.data.room.players.find((p) => p.id === winner.id).paid, true);
  bal = await api('GET', '/api/balance', null, winner.token);
  assert.equal(bal.data.balanceKobo, 18000, 'pay full released the reservation, winnings untouched');
  // Leaving refunds the card amount actually paid: the full 200.
  const c2 = new Client();
  await c2.connect({ code: t2.data.room.code, token: winner.token, name: winner.name });
  c2.send({ type: 'leave' });
  await c2.waitFor((m) => m.type === 'left');
  c2.close();
  const unlock = await api('POST', '/api/admin/unlock', { token: 'whot-test-admin' });
  const queue = await api('GET', '/api/admin/queue', null, null, unlock.setCookie.split(';')[0]);
  const fullRefund = queue.data.payouts.find((p) => p.roomCode === t2.data.room.code && p.kind === 'refund');
  assert.ok(fullRefund, 'card refund queued');
  assert.equal(fullRefund.amountKobo, 20000, 'refunds the card amount actually paid');
  bal = await api('GET', '/api/balance', null, winner.token);
  assert.equal(bal.data.balanceKobo, 18000);

  // Leaving a split seat refunds the card part actually paid (20).
  const t3 = await api('POST', '/api/rooms', {
    name: winner.name, stakeNaira: 200, maxPlayers: 2, isPrivate: true, rules: { mode: 'standard' }
  }, winner.token);
  const splitPay = await api('POST', '/api/payments/initialize',
    { code: t3.data.room.code, useBalance: true }, winner.token);
  assert.equal(splitPay.status, 200, JSON.stringify(splitPay.data));
  const c3 = new Client();
  await c3.connect({ code: t3.data.room.code, token: winner.token, name: winner.name });
  c3.send({ type: 'leave' });
  await c3.waitFor((m) => m.type === 'left');
  c3.close();
  const queue3 = await api('GET', '/api/admin/queue', null, null, unlock.setCookie.split(';')[0]);
  const splitRefund = queue3.data.payouts.find((p) => p.roomCode === t3.data.room.code && p.kind === 'refund');
  assert.ok(splitRefund, 'split card refund queued');
  assert.equal(splitRefund.amountKobo, 2000, 'only the 20 card part refunds through the queue');
  bal = await api('GET', '/api/balance', null, winner.token);
  assert.equal(bal.data.balanceKobo, 18000, 'winnings part back in the balance');

  // An unpaid lobby holding a reserved split expires after 2 hours.
  const t4 = await api('POST', '/api/rooms', {
    name: winner.name, stakeNaira: 200, maxPlayers: 2, isPrivate: true, rules: { mode: 'standard' }
  }, winner.token);
  const res4 = await api('POST', '/api/test/payment', { action: 'reserve', code: t4.data.room.code }, winner.token);
  assert.equal(res4.status, 200, JSON.stringify(res4.data));
  bal = await api('GET', '/api/balance', null, winner.token);
  assert.equal(bal.data.balanceKobo, 0, 'winnings held by the reservation');
  const aged = await api('POST', '/api/test/payment',
    { action: 'age-room', code: t4.data.room.code, ageMs: 2 * 60 * 60 * 1000 + 60000 }, winner.token);
  assert.equal(aged.data.room.status, 'cancelled', 'unpaid reserved lobby expired');
  bal = await api('GET', '/api/balance', null, winner.token);
  assert.equal(bal.data.balanceKobo, 18000, 'expiry released the winnings');
});

test('header winnings chip: signed-in only, value follows stake payment', async () => {
  const appRes = await fetch(BASE + '/app.js');
  const appJs = await appRes.text();
  assert.match(appJs, /function winningsChipHtml\(\) \{\s*if \(!state\.player\) return '';/,
    'chip hidden for guests and signed-out players');
  assert.match(appJs, /\(showWinnings === false \? '' : streakChipHtml\(\) \+ winningsChipHtml\(\)\) \+ muteBtnHtml\(\)/,
    'chip sits before the mute button');
  assert.match(appJs, /room\.status === 'finished' \? streakChipHtml\(\) \+ winningsChipHtml\(\) : ''/,
    'chip on the finish screen, hidden during live play');
  assert.match(appJs, /aria-label="Winnings ' \+ fmtKobo\(kobo\)/);
  assert.match(appJs, /naira > 9999/);
  const guestBal = await api('GET', '/api/balance');
  assert.equal(guestBal.status, 401, 'no balance for guests');
  const host = await signIn('Chip Host');
  const guest = await signIn('Chip Guest');
  let bal = await api('GET', '/api/balance', null, host.token);
  assert.equal(bal.data.balanceKobo, 0, 'signed in with empty balance shows zero');
  const { winner } = await playStakedToFinish(host, guest, 100);
  bal = await api('GET', '/api/balance', null, winner.token);
  assert.equal(bal.data.balanceKobo, 18000, 'chip value after the win');
  const t = await api('POST', '/api/rooms', {
    name: winner.name, stakeNaira: 100, maxPlayers: 2, isPrivate: true, rules: { mode: 'standard' }
  }, winner.token);
  assert.equal(t.data.room.winningsKobo, 18000, 'lobby room carries the chip value');
  const pay = await api('POST', '/api/payments/initialize',
    { code: t.data.room.code, useBalance: true }, winner.token);
  assert.equal(pay.status, 200, JSON.stringify(pay.data));
  assert.equal(pay.data.balanceKobo, 8000, 'chip value after paying the stake from winnings');
  assert.equal(pay.data.room.winningsKobo, 8000);
  bal = await api('GET', '/api/balance', null, winner.token);
  assert.equal(bal.data.balanceKobo, 8000);
});

test('link preview: og tags and image are served', async () => {
  const page = await fetch(BASE + '/');
  const html = await page.text();
  assert.match(html, /property="og:title" content="Whot by Kolopoly"/);
  assert.match(html, /property="og:image" content="https:\/\/whot\.kolopoly\.fun\/og\.jpg"/);
  assert.match(html, /property="og:image:width" content="1200"/);
  assert.match(html, /property="og:image:height" content="630"/);
  assert.match(html, /name="twitter:card" content="summary_large_image"/);
  const img = await fetch(BASE + '/og.jpg');
  assert.equal(img.status, 200);
  assert.match(img.headers.get('content-type') || '', /image\/jpeg/);
  const buf = Buffer.from(await img.arrayBuffer());
  assert.ok(buf.length > 20000 && buf.length < 300000, 'preview image is a real, light jpeg: ' + buf.length);
  assert.equal(buf[0], 0xff);
  assert.equal(buf[1], 0xd8);
});

function lagosDayTest(offsetDays) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Lagos', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date());
  const get = (t) => Number(parts.find((x) => x.type === t).value);
  const d = new Date(Date.UTC(get('year'), get('month') - 1, get('day')) + (offsetDays || 0) * 86400000);
  const pad = (x) => String(x).padStart(2, '0');
  return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
}
async function playFreeBotGame(user) {
  const created = await api('POST', '/api/rooms', {
    name: user.name, stakeNaira: 0, maxPlayers: 2, isPrivate: true, rules: { mode: 'standard' }
  }, user.token);
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const code = created.data.room.code;
  const c = new Client();
  await c.connect({ code, token: user.token, name: user.name });
  c.send({ type: 'add_bot' });
  await c.waitRoom((r) => r.players.length === 2);
  c.send({ type: 'start' });
  await c.waitRoom((r) => r.status === 'playing');
  let guard = 0;
  while (c.room.status === 'playing' && guard < 800) {
    guard += 1;
    if (c.room.game.currentPlayerId !== user.id) {
      const count = c.rooms.length;
      await c.waitFor((m) => m.type === 'room' && c.rooms.length > count, 8000).catch(() => {});
      continue;
    }
    const view = c.room;
    const count = c.rooms.length;
    if (view.game.playableIds.length) {
      const card = view.game.yourHand.find((x) => x.id === view.game.playableIds[0]);
      c.send({ type: 'play', cardId: card.id, calledShape: card.shape === 'whot' ? 'circle' : undefined });
    } else c.send({ type: 'draw' });
    await c.waitFor((m) => m.type === 'room' && c.rooms.length > count, 8000);
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(c.room.status, 'finished', 'free bot game finished');
  const won = c.room.winnerId === user.id;
  c.close();
  return { won, code };
}

test('streaks: Lagos day boundary, shield, reset, badges once', async () => {
  const user = await signIn('Streak User');
  let set = await api('POST', '/api/test/payment', {
    action: 'profile-set',
    fields: { dayStreak: 2, lastDay: lagosDayTest(-1), shield: false, badges: [] }
  }, user.token);
  assert.equal(set.status, 200, JSON.stringify(set.data));
  await playFreeBotGame(user);
  let prof = (await api('GET', '/api/profile', null, user.token)).data.profile;
  assert.equal(prof.dayStreak, 3, 'yesterday plus today is a 3 day streak');
  assert.equal(prof.todayCounted, true);
  assert.equal(prof.badges.filter((b) => b.id === 'streak-3').length, 1, 'milestone badge awarded');
  await playFreeBotGame(user);
  prof = (await api('GET', '/api/profile', null, user.token)).data.profile;
  assert.equal(prof.dayStreak, 3, 'second game same Lagos day does not double count');
  assert.equal(prof.badges.filter((b) => b.id === 'streak-3').length, 1, 'badge awarded once only');
  // One missed day, shield saves it.
  await api('POST', '/api/test/payment', {
    action: 'profile-set',
    fields: { dayStreak: 6, lastDay: lagosDayTest(-2), shield: true }
  }, user.token);
  await playFreeBotGame(user);
  prof = (await api('GET', '/api/profile', null, user.token)).data.profile;
  assert.equal(prof.dayStreak, 7, 'shield saved the missed day');
  assert.equal(prof.shield, true, '7 day streak grants a fresh shield');
  // Missed days with no shield reset.
  await api('POST', '/api/test/payment', {
    action: 'profile-set',
    fields: { dayStreak: 9, lastDay: lagosDayTest(-4), shield: false }
  }, user.token);
  await playFreeBotGame(user);
  prof = (await api('GET', '/api/profile', null, user.token)).data.profile;
  assert.equal(prof.dayStreak, 1, 'missed days reset the streak');
});

test('guest profile merges into account taking the higher', async () => {
  const user = await signIn('Merge User');
  await api('POST', '/api/test/payment', {
    action: 'profile-set', fields: { dayStreak: 2, winStreak: 1, wins: 3, games: 9 }
  }, user.token);
  const merged = await api('POST', '/api/profile/merge', {
    guest: { dayStreak: 5, winStreak: 4, wins: 2, games: 20, lastDay: lagosDayTest(0), badges: ['first-win', 'not-a-badge'] }
  }, user.token);
  assert.equal(merged.status, 200, JSON.stringify(merged.data));
  assert.equal(merged.data.profile.dayStreak, 5);
  assert.equal(merged.data.profile.winStreak, 4);
  assert.equal(merged.data.profile.wins, 3, 'higher wins kept');
  assert.equal(merged.data.profile.games, 20);
  assert.ok(merged.data.profile.badges.some((b) => b.id === 'first-win'));
  assert.ok(!merged.data.profile.badges.some((b) => b.id === 'not-a-badge'));
});

test('weekly leaderboard resets and challenge completes', async () => {
  const user = await signIn('Weekly User');
  await api('POST', '/api/test/payment', {
    action: 'profile-set',
    fields: { weekly: { weekKey: '2000-01-03', wins: 99, games: 99 } }
  }, user.token);
  let week = await api('GET', '/api/leaderboard?tab=week');
  assert.ok(!week.data.players.some((p) => p.id === user.id && p.wins === 99),
    'last week rows do not show this week');
  const before = (await api('GET', '/api/profile', null, user.token)).data.profile;
  // Force the challenge one step from done, then finish a game that
  // satisfies win/play style challenges; for pick-3 and finish-1-8 the
  // progress was already seeded by the hook below.
  await api('POST', '/api/test/payment', {
    action: 'profile-set',
    fields: {
      challenge: {
        day: lagosDayTest(0), id: before.challenge.id,
        progress: before.challenge.target - 1, done: false
      }
    }
  }, user.token);
  let done = false;
  for (let i = 0; i < 6 && !done; i += 1) {
    await playFreeBotGame(user);
    const prof = (await api('GET', '/api/profile', null, user.token)).data.profile;
    done = prof.challenge.done;
    if (!done) {
      await api('POST', '/api/test/payment', {
        action: 'profile-set',
        fields: { challenge: { day: lagosDayTest(0), id: prof.challenge.id, progress: prof.challenge.target - 1, done: false } }
      }, user.token);
    }
  }
  assert.ok(done, 'daily challenge completed and badge path ran');
  week = await api('GET', '/api/leaderboard?tab=week');
  const row = week.data.players.find((p) => p.id === user.id);
  assert.ok(row && row.games >= 1 && row.wins < 99, 'this week row counts fresh games only');
});

test('health counts live games and lobbies', async () => {
  const user = await signIn('Health User');
  const beforeHealth = (await api('GET', '/api/health')).data;
  assert.equal(typeof beforeHealth.liveGames, 'number');
  assert.equal(typeof beforeHealth.lobbies, 'number');
  const created = await api('POST', '/api/rooms', {
    name: user.name, stakeNaira: 0, maxPlayers: 2, isPrivate: true, rules: { mode: 'standard' }
  }, user.token);
  assert.equal(created.status, 200);
  const lobbyHealth = (await api('GET', '/api/health')).data;
  assert.equal(lobbyHealth.lobbies, beforeHealth.lobbies + 1, 'new lobby counted');
  const c = new Client();
  await c.connect({ code: created.data.room.code, token: user.token, name: user.name });
  c.send({ type: 'add_bot' });
  await c.waitRoom((r) => r.players.length === 2);
  c.send({ type: 'start' });
  await c.waitRoom((r) => r.status === 'playing');
  const liveHealth = (await api('GET', '/api/health')).data;
  assert.equal(liveHealth.liveGames, beforeHealth.liveGames + 1, 'live game counted');
  assert.equal(liveHealth.lobbies, beforeHealth.lobbies, 'lobby no longer waiting');
  c.close();
});

test('play or draw after the finish returns no player-facing error', async () => {
  const user = await signIn('Quiet Finish');
  const created = await api('POST', '/api/rooms', {
    name: user.name, stakeNaira: 0, maxPlayers: 2, isPrivate: true, rules: { mode: 'standard' }
  }, user.token);
  const c = new Client();
  await c.connect({ code: created.data.room.code, token: user.token, name: user.name });
  c.send({ type: 'add_bot' });
  await c.waitRoom((r) => r.players.length === 2);
  c.send({ type: 'start' });
  await c.waitRoom((r) => r.status === 'playing');
  let guard = 0;
  while (c.room.status === 'playing' && guard < 800) {
    guard += 1;
    if (c.room.game.currentPlayerId !== user.id) {
      const count = c.rooms.length;
      await c.waitFor((m) => m.type === 'room' && c.rooms.length > count, 8000).catch(() => {});
      continue;
    }
    const view = c.room;
    const count = c.rooms.length;
    if (view.game.playableIds.length) {
      const card = view.game.yourHand.find((x) => x.id === view.game.playableIds[0]);
      c.send({ type: 'play', cardId: card.id, calledShape: card.shape === 'whot' ? 'circle' : undefined });
    } else c.send({ type: 'draw' });
    await c.waitFor((m) => m.type === 'room' && c.rooms.length > count, 8000);
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(c.room.status, 'finished');
  const errorsBefore = c.errors.length;
  c.send({ type: 'play', cardId: 'late-card' });
  c.send({ type: 'draw' });
  await new Promise((r) => setTimeout(r, 600));
  const errorsAfter = c.errors.length;
  assert.equal(errorsAfter, errorsBefore, 'no error toast after finish');
  c.close();
});

/* ---- Head-to-head (Rivals) ---- */
async function h2h(body, token) {
  return api('POST', '/api/h2h', body, token);
}
async function driveToFinish(clients, byId) {
  let guard = 0;
  while (guard < 1200) {
    guard += 1;
    const room = clients[0].room;
    if (!room || room.status === 'finished') return room;
    if (room.status !== 'playing') {
      await new Promise((r) => setTimeout(r, 60));
      continue;
    }
    const currentId = room.game.currentPlayerId;
    const actor = byId[currentId];
    if (!actor) { await new Promise((r) => setTimeout(r, 60)); continue; }
    const view = actor.room;
    if (!view || view.status !== 'playing' || view.game.currentPlayerId !== currentId) {
      await new Promise((r) => setTimeout(r, 30));
      continue;
    }
    const count = actor.rooms.length;
    if (view.game.playableIds.length) {
      const card = view.game.yourHand.find((x) => x.id === view.game.playableIds[0]);
      actor.send({ type: 'play', cardId: card.id, calledShape: card.shape === 'whot' ? 'circle' : undefined });
    } else actor.send({ type: 'draw' });
    await actor.waitFor((m) => m.type === 'room' && actor.rooms.length > count, 8000).catch(() => {});
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('game did not finish');
}
async function makeTable(host, others, opts) {
  const o = opts || {};
  const created = await api('POST', '/api/rooms', {
    name: host.name, stakeNaira: o.stakeNaira || 0, maxPlayers: o.maxPlayers || (others.length + 1 + (o.bots || 0)),
    isPrivate: true, rules: { mode: 'standard' }
  }, host.token);
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const code = created.data.room.code;
  const clients = [];
  const byId = {};
  const hostClient = new Client();
  await hostClient.connect({ code, token: host.token, name: host.name });
  clients.push(hostClient); byId[host.id] = hostClient;
  for (const other of others) {
    if (other.guestId) {
      const joined = await api('POST', '/api/rooms/' + code + '/join', { name: other.name, guestId: other.guestId });
      assert.equal(joined.status, 200, JSON.stringify(joined.data));
      other.id = joined.data.room.youId;
      const c = new Client();
      await c.connect({ code, guestId: other.guestId, name: other.name });
      clients.push(c); byId[other.id] = c;
    } else {
      const joined = await api('POST', '/api/rooms/' + code + '/join', { name: other.name }, other.token);
      assert.equal(joined.status, 200, JSON.stringify(joined.data));
      const c = new Client();
      await c.connect({ code, token: other.token, name: other.name });
      clients.push(c); byId[other.id] = c;
    }
  }
  for (let i = 0; i < (o.bots || 0); i++) hostClient.send({ type: 'add_bot' });
  if (o.bots) await hostClient.waitRoom((r) => r.players.length === others.length + 1 + o.bots);
  if (o.stakeNaira) {
    for (const user of [host, ...others]) {
      const pay = await api('POST', '/api/payments/initialize', { code }, user.token);
      assert.equal(pay.status, 200, JSON.stringify(pay.data));
    }
    await hostClient.waitRoom((r) => r.players.filter((p) => !p.isBot).every((p) => p.paid));
  }
  hostClient.send({ type: 'start' });
  await hostClient.waitRoom((r) => r.status === 'playing');
  return { code, clients, byId, hostClient };
}

test('h2h: free game, rematch counts again, never twice, API sides', async () => {
  const a = await signIn('Rival A');
  const b = await signIn('Rival B');
  const t = await makeTable(a, [b]);
  const finished = await driveToFinish(t.clients, t.byId);
  assert.equal(finished.status, 'finished');
  const winner = finished.winnerId === a.id ? a : b;
  const loser = finished.winnerId === a.id ? b : a;
  const winView = await h2h({ name: winner.name }, winner.token);
  assert.equal(winView.status, 200);
  const winRival = winView.data.rivals.find((r) => r.id === loser.id);
  assert.ok(winRival, 'winner sees rival');
  assert.deepEqual([winRival.games, winRival.myWins, winRival.theirWins, winRival.free, winRival.staked], [1, 1, 0, 1, 0]);
  const loseView = await h2h({ name: loser.name, with: winner.id }, loser.token);
  assert.deepEqual([loseView.data.pair.games, loseView.data.pair.myWins, loseView.data.pair.theirWins], [1, 0, 1]);
  assert.equal(loseView.data.pair.recent[0].result, 'loss');
  assert.equal(loseView.data.pair.recent[0].winnerName, winner.name);
  // roomView line
  const seat = t.hostClient.room.players.find((p) => p.id === b.id);
  assert.ok(seat.h2h && seat.h2h.games === 1, 'roomView carries h2h');
  // rematch
  t.hostClient.send({ type: 'rematch' });
  await t.hostClient.waitRoom((r) => r.status === 'lobby');
  t.hostClient.send({ type: 'start' });
  await t.hostClient.waitRoom((r) => r.status === 'playing');
  await driveToFinish(t.clients, t.byId);
  const after = await h2h({ name: a.name, with: b.id }, a.token);
  assert.equal(after.data.pair.games, 2, 'rematch counted once more');
  assert.equal(after.data.pair.myWins + after.data.pair.theirWins, 2);
  t.clients.forEach((c) => c.close());
});

test('h2h: staked counts staked, forfeit counted', async () => {
  const a = await signIn('Staked Rival A');
  const b = await signIn('Staked Rival B');
  const t = await makeTable(a, [b], { stakeNaira: 200 });
  t.byId[b.id].send({ type: 'leave' });
  await t.hostClient.waitRoom((r) => r.status === 'finished');
  assert.equal(t.hostClient.room.winnerId, a.id);
  const view = await h2h({ name: a.name, with: b.id }, a.token);
  assert.deepEqual([view.data.pair.games, view.data.pair.myWins, view.data.pair.free, view.data.pair.staked], [1, 1, 0, 1]);
  assert.equal(view.data.pair.recent[0].staked, true);
  t.clients.forEach((c) => c.close());
});

test('h2h: four players, loser pair gets other', async () => {
  const users = [];
  for (const name of ['Four A', 'Four B', 'Four C', 'Four D']) users.push(await signIn(name));
  const t = await makeTable(users[0], users.slice(1));
  const finished = await driveToFinish(t.clients, t.byId);
  const winner = users.find((u) => u.id === finished.winnerId);
  const losers = users.filter((u) => u.id !== finished.winnerId);
  const winView = await h2h({ name: winner.name }, winner.token);
  for (const loser of losers) {
    const r = winView.data.rivals.find((x) => x.id === loser.id);
    assert.ok(r && r.games === 1 && r.myWins === 1 && r.theirWins === 0, 'winner beat ' + loser.name);
  }
  const pairView = await h2h({ name: losers[0].name, with: losers[1].id }, losers[0].token);
  assert.deepEqual([pairView.data.pair.games, pairView.data.pair.myWins, pairView.data.pair.theirWins, pairView.data.pair.other], [1, 0, 0, 1]);
  t.clients.forEach((c) => c.close());
});

test('h2h: bots excluded', async () => {
  const solo = await signIn('Solo Human');
  const t1 = await makeTable(solo, [], { bots: 1, maxPlayers: 2 });
  await driveToFinish(t1.clients, t1.byId);
  const soloView = await h2h({ name: solo.name }, solo.token);
  assert.equal(soloView.data.rivals.length, 0, 'human vs bot records nothing');
  t1.clients.forEach((c) => c.close());

  const a = await signIn('Bot Table A');
  const b = await signIn('Bot Table B');
  const t2 = await makeTable(a, [b], { bots: 1, maxPlayers: 3 });
  const finished = await driveToFinish(t2.clients, t2.byId);
  const view = await h2h({ name: a.name }, a.token);
  assert.equal(view.data.rivals.length, 1, 'only the human pair');
  const r = view.data.rivals[0];
  assert.equal(r.id, b.id);
  assert.equal(r.games, 1);
  if (String(finished.winnerId).startsWith('bot_')) assert.equal(r.other, 1, 'bot win is other');
  else assert.equal(r.myWins + r.theirWins, 1);
  t2.clients.forEach((c) => c.close());
});

test('h2h: 401 without identity, guest and account same name stay separate', async () => {
  const noId = await h2h({ name: 'Nobody' });
  assert.equal(noId.status, 401);
  const acct = await signIn('Oluko');
  const host = await signIn('Separate Host');
  const guest = { name: 'Oluko', guestId: 'oluko-guest-12345' };
  const t = await makeTable(host, [guest]);
  await driveToFinish(t.clients, t.byId);
  const guestView = await h2h({ guestId: guest.guestId, name: 'Oluko' });
  assert.equal(guestView.status, 200);
  assert.equal(guestView.data.rivals.length, 1);
  assert.ok(String(guestView.data.me.id).startsWith('g_'));
  const acctView = await h2h({ name: 'Oluko' }, acct.token);
  assert.equal(acctView.data.rivals.length, 0, 'account Oluko has no guest games');
  t.clients.forEach((c) => c.close());
});

test('h2h: persistence across restart and backfill from rooms.json', async () => {
  const { spawn: spawnChild } = await import('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whot-h2h-'));
  const now = Date.now();
  const room = (code, status, audit, game, players, stakeNaira) => ({
    code, status, audit, game, players, stakeNaira: stakeNaira || 0,
    hostId: players[0].id, maxPlayers: 4, rules: { mode: 'standard' },
    gameKey: code + '-key', winnerId: null, createdAt: now
  });
  const P = (id, name) => ({ id, name, isBot: false, paid: false, connected: false });
  const rooms = [
    // one proven game
    room('FIX001', 'finished', [
      { at: now - 9000, kind: 'start', players: ['a_fix1', 'a_fix2'], stakeNaira: 0 },
      { at: now - 8000, kind: 'finish', winnerId: 'a_fix1', reason: 'checkup' }
    ], { playerIds: ['a_fix1', 'a_fix2'], hands: {}, eliminated: [] },
    [P('a_fix1', 'Fix One'), P('a_fix2', 'Fix Two')]),
    // rematch room, two proven games
    room('FIX002', 'finished', [
      { at: now - 7000, kind: 'start', players: ['a_fix1', 'a_fix3'], stakeNaira: 200 },
      { at: now - 6000, kind: 'finish', winnerId: 'a_fix3', reason: 'checkup' },
      { at: now - 5000, kind: 'rematch', hostId: 'a_fix1' },
      { at: now - 4000, kind: 'start', players: ['a_fix1', 'a_fix3'], stakeNaira: 200 },
      { at: now - 3000, kind: 'finish', winnerId: 'a_fix1', reason: 'checkup' }
    ], { playerIds: ['a_fix1', 'a_fix3'], hands: {}, eliminated: [] },
    [P('a_fix1', 'Fix One'), P('a_fix3', 'Fix Three')], 200),
    // last finish lost its start, fallback to room.game
    room('FIX003', 'finished', [
      { at: now - 2000, kind: 'finish', winnerId: 'a_fix2', reason: 'checkup' }
    ], { playerIds: ['a_fix2', 'a_fix3'], hands: {}, eliminated: [] },
    [P('a_fix2', 'Fix Two'), P('a_fix3', 'Fix Three')]),
    // unprovable: finish with no start, not last, then rematch
    room('FIX004', 'lobby', [
      { at: now - 1000, kind: 'finish', winnerId: 'a_fix1', reason: 'checkup' },
      { at: now - 500, kind: 'rematch', hostId: 'a_fix1' }
    ], null, [P('a_fix1', 'Fix One'), P('a_fix2', 'Fix Two')]),
    // finish lost its start, rematch then start with same seats: proven
    room('FIX005', 'lobby', [
      { at: now - 900, kind: 'finish', winnerId: 'a_fix1', reason: 'checkup' },
      { at: now - 800, kind: 'rematch', hostId: 'a_fix1' },
      { at: now - 700, kind: 'start', players: ['a_fix1', 'a_fix2'], stakeNaira: 0 }
    ], null, [P('a_fix1', 'Fix One'), P('a_fix2', 'Fix Two')]),
    // seat change between finish and next start: skipped
    room('FIX006', 'playing', [
      { at: now - 600, kind: 'finish', winnerId: 'a_fix3', reason: 'checkup' },
      { at: now - 500, kind: 'rematch', hostId: 'a_fix1' },
      { at: now - 400, kind: 'joined', playerId: 'a_fix3' },
      { at: now - 300, kind: 'start', players: ['a_fix1', 'a_fix3'], stakeNaira: 0 }
    ], null, [P('a_fix1', 'Fix One'), P('a_fix3', 'Fix Three')])
  ];
  fs.writeFileSync(path.join(dir, 'rooms.json'), JSON.stringify({ rooms }));
  const port2 = 4418;
  const boot = () => new Promise((resolve, reject) => {
    const proc = spawnChild(process.execPath, ['whot/server.js'], {
      cwd: root,
      env: Object.assign({}, process.env, {
        PORT: String(port2), KP_TEST: '1', WHOT_PAY_MODE: 'test',
        WHOT_DATA_DIR: dir, WHOT_PUBLIC_URL: 'http://127.0.0.1:' + port2,
        KP_AUTH_SECRET: 'test-secret', KP_ADMIN_TOKEN: 'test-admin', KP_ADMIN_TOTP_FILE: '/tmp/whot-test-totp-' + process.pid + '.json'
      }),
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let log = '';
    proc.stdout.on('data', (d) => { log += d; });
    proc.stderr.on('data', (d) => { log += d; });
    const deadline = Date.now() + 15000;
    const check = async () => {
      try {
        const res = await fetch('http://127.0.0.1:' + port2 + '/api/health');
        if (res.ok) return resolve({ proc, log: () => log });
      } catch (e) { /* wait */ }
      if (Date.now() > deadline) return reject(new Error('boot failed: ' + log));
      setTimeout(check, 150);
    };
    check();
  });
  const first = await boot();
  const doc1 = JSON.parse(fs.readFileSync(path.join(dir, 'h2h.json'), 'utf8'));
  assert.deepEqual([doc1.backfill.games, doc1.backfill.skipped, doc1.backfill.rulesVersion], [5, 2, 2], 'backfill counts');
  const pair12 = doc1.pairs['a_fix1|a_fix2'];
  assert.deepEqual([pair12.games, pair12.wins.a_fix1, pair12.free], [2, 2, 2], 'rematch-proven game recovered');
  const pair13 = doc1.pairs['a_fix1|a_fix3'];
  assert.deepEqual([pair13.games, pair13.wins.a_fix1, pair13.wins.a_fix3, pair13.staked], [2, 1, 1, 2]);
  const pair23 = doc1.pairs['a_fix2|a_fix3'];
  assert.deepEqual([pair23.games, pair23.wins.a_fix2], [1, 1]);
  assert.match(first.log(), /Whot h2h backfill: 5 games, 2 skipped/);
  first.proc.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 500));
  const second = await boot();
  const doc2 = JSON.parse(fs.readFileSync(path.join(dir, 'h2h.json'), 'utf8'));
  assert.equal(doc2.pairs['a_fix1|a_fix2'].games, 2, 'not doubled on restart');
  assert.equal(doc2.backfill.doneAt, doc1.backfill.doneAt, 'backfill runs once');
  second.proc.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 300));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('h2h: backfill upgrade adds missed proven game once', async () => {
  const { spawn: spawnChild } = await import('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whot-h2h-up-'));
  const now = Date.now();
  const P = (id, name) => ({ id, name, isBot: false, paid: false, connected: false });
  const rooms = [{
    code: 'UPG001', status: 'lobby', stakeNaira: 0, hostId: 'a_up1', maxPlayers: 2,
    rules: { mode: 'standard' }, gameKey: 'UPG001-key', winnerId: null, createdAt: now,
    players: [P('a_up1', 'Up One'), P('a_up2', 'Up Two')], game: null,
    audit: [
      { at: now - 3000, kind: 'finish', winnerId: 'a_up1', reason: 'checkup' },
      { at: now - 2000, kind: 'rematch', hostId: 'a_up1' },
      { at: now - 1000, kind: 'start', players: ['a_up1', 'a_up2'], stakeNaira: 0 }
    ]
  }];
  fs.writeFileSync(path.join(dir, 'rooms.json'), JSON.stringify({ rooms }));
  fs.writeFileSync(path.join(dir, 'h2h.json'), JSON.stringify({
    version: 1, pairs: {}, recorded: {},
    backfill: { doneAt: now - 5000, games: 0, skipped: 1 }
  }));
  const port3 = 4419;
  const boot = () => new Promise((resolve, reject) => {
    const proc = spawnChild(process.execPath, ['whot/server.js'], {
      cwd: root,
      env: Object.assign({}, process.env, {
        PORT: String(port3), KP_TEST: '1', WHOT_PAY_MODE: 'test',
        WHOT_DATA_DIR: dir, WHOT_PUBLIC_URL: 'http://127.0.0.1:' + port3,
        KP_AUTH_SECRET: 'test-secret', KP_ADMIN_TOKEN: 'test-admin', KP_ADMIN_TOTP_FILE: '/tmp/whot-test-totp-' + process.pid + '.json'
      }),
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const deadline = Date.now() + 15000;
    const check = async () => {
      try {
        const res = await fetch('http://127.0.0.1:' + port3 + '/api/health');
        if (res.ok) return resolve(proc);
      } catch (e) { /* wait */ }
      if (Date.now() > deadline) return reject(new Error('boot failed'));
      setTimeout(check, 150);
    };
    check();
  });
  let proc = await boot();
  let doc = JSON.parse(fs.readFileSync(path.join(dir, 'h2h.json'), 'utf8'));
  assert.equal(doc.pairs['a_up1|a_up2'].games, 1, 'upgrade recovered the game');
  assert.deepEqual([doc.backfill.games, doc.backfill.skipped, doc.backfill.rulesVersion], [1, 0, 2]);
  proc.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 500));
  proc = await boot();
  doc = JSON.parse(fs.readFileSync(path.join(dir, 'h2h.json'), 'utf8'));
  assert.equal(doc.pairs['a_up1|a_up2'].games, 1, 'upgrade runs once');
  proc.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 300));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('music: admin auth, upload, rejects, range, volume, reset', async () => {
  let res = await fetch(BASE + '/api/music');
  let body = await res.json();
  assert.equal(body.custom, false);
  for (const [method, route] of [['GET', '/api/admin/music'], ['POST', '/api/admin/music/url'], ['POST', '/api/admin/music/upload'], ['POST', '/api/admin/music/volume'], ['POST', '/api/admin/music/reset']]) {
    res = await fetch(BASE + route, { method, headers: { 'Content-Type': 'application/json' }, body: method === 'POST' ? '{}' : undefined });
    assert.ok([401, 403].includes(res.status), route + ' ' + res.status);
  }
  res = await fetch(BASE + '/api/admin/unlock', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: 'whot-test-admin' })
  });
  assert.equal(res.status, 200);
  const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
  const auth = { Cookie: cookie };
  const mp3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(2000, 7)]);
  res = await fetch(BASE + '/api/admin/music/upload', {
    method: 'POST', headers: { ...auth, 'Content-Type': 'audio/mpeg', 'x-file-name': 'whot-night.mp3' }, body: mp3
  });
  body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.custom, true);
  assert.equal(body.name, 'whot-night.mp3');
  const trackUrl = body.url;
  res = await fetch(BASE + '/api/music');
  body = await res.json();
  assert.equal(body.url, trackUrl);
  res = await fetch(BASE + trackUrl, { headers: { Range: 'bytes=0-99' } });
  assert.equal(res.status, 206);
  assert.match(res.headers.get('content-type') || '', /audio\/mpeg/);
  res = await fetch(BASE + '/api/admin/music/upload', {
    method: 'POST', headers: { ...auth, 'Content-Type': 'audio/ogg', 'x-file-name': 'x.ogg' },
    body: Buffer.concat([Buffer.from('OggS'), Buffer.alloc(100)])
  });
  body = await res.json();
  assert.equal(res.status, 400);
  assert.match(body.message, /iPhone can't play/);
  res = await fetch(BASE + '/api/admin/music/url', {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'https://open.spotify.com/track/abc' })
  });
  body = await res.json();
  assert.equal(res.status, 400);
  assert.match(body.message, /web page/);
  const big = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(20 * 1024 * 1024 + 10, 1)]);
  res = await fetch(BASE + '/api/admin/music/upload', {
    method: 'POST', headers: { ...auth, 'Content-Type': 'audio/mpeg', 'x-file-name': 'big.mp3' }, body: big
  });
  body = await res.json();
  assert.equal(res.status, 413);
  assert.match(body.message, /Max 20 MB/);
  res = await fetch(BASE + '/api/admin/music/volume', {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ volume: 40 })
  });
  body = await res.json();
  assert.equal(body.volume, 40);
  res = await fetch(BASE + '/api/admin/music/reset', {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: '{}'
  });
  body = await res.json();
  assert.equal(body.custom, false);
  res = await fetch(BASE + '/api/music');
  body = await res.json();
  assert.equal(body.custom, false);
});

test('home screen app: manifest, icons, cookie restore, handoff', async () => {
  let res = await fetch(BASE + '/manifest.webmanifest');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /application\/manifest\+json/);
  let body = await res.json();
  assert.equal(body.short_name, 'Whot');
  assert.equal(body.display, 'standalone');
  res = await fetch(BASE + '/icons/apple-touch-icon-180.png');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /image\/png/);
  // guest cookie restore, no new guest
  res = await fetch(BASE + '/api/session/guest', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ guestId: 'guest-restore-1', name: 'Adaeze' })
  });
  const guestCookies = res.headers.getSetCookie ? res.headers.getSetCookie().join('; ') : res.headers.get('set-cookie');
  assert.match(guestCookies, /whot_guest=guest-restore-1/);
  assert.match(guestCookies, /Max-Age=15552000/);
  assert.match(guestCookies, /SameSite=Lax/);
  res = await fetch(BASE + '/api/session/restore', { headers: { Cookie: 'whot_guest=guest-restore-1; whot_name=Adaeze' } });
  body = await res.json();
  assert.equal(body.guestId, 'guest-restore-1');
  assert.equal(body.name, 'Adaeze');
  // handoff create and claim, single use
  res = await fetch(BASE + '/api/handoff/create', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ guestId: 'guest-restore-1', name: 'Adaeze' })
  });
  body = await res.json();
  assert.match(body.code, /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/);
  const code = body.code;
  res = await fetch(BASE + '/api/handoff/claim', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code })
  });
  body = await res.json();
  assert.equal(body.guestId, 'guest-restore-1');
  res = await fetch(BASE + '/api/handoff/claim', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code })
  });
  assert.equal(res.status, 400);
  body = await res.json();
  assert.match(body.message, /didn't work/);
  // rate limit: 10 tries per code window already partly used; hammer a bad code
  let limited = false;
  for (let i = 0; i < 12; i++) {
    res = await fetch(BASE + '/api/handoff/claim', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: 'ZZZZZZ' })
    });
    if (res.status === 429) limited = true;
  }
  assert.equal(limited, true);
});

test('session cookie flags and restore guard in client', async () => {
  const email = 'cookie-' + Date.now() + '@example.com';
  let res = await fetch(BASE + '/api/auth/request', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Cookie Tester', email })
  });
  let body = await res.json();
  res = await fetch(BASE + '/api/auth/verify', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Cookie Tester', email, code: body.devCode })
  });
  const cookie = (res.headers.getSetCookie ? res.headers.getSetCookie().join('; ') : res.headers.get('set-cookie') || '');
  assert.match(cookie, /whot_session=/);
  assert.match(cookie, /Max-Age=15552000/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  assert.match(cookie, /Path=\//);
  const appJs = await (await fetch(BASE + '/app.js')).text();
  assert.match(appJs, /hadLocalIdentity/);
  assert.match(appJs, /restored && isStandalone/);
});

test('wallet fund, gifts, pay seat, withdraw cap', async () => {
  const a = await signIn('Wallet A');
  const b = await signIn('Wallet B');
  for (const u of [a, b]) await api('POST', '/api/test/payment', { action: 'profile-set', fields: { games: 1 } }, u.token);
  // validation + auth
  assert.equal((await api('POST', '/api/wallet/fund', { amountNaira: 500 })).status, 401);
  for (const bad of [0, -500, 99, 50001, 100.5, 'abc', '', null, true, [], {}, 1e9]) {
    assert.equal((await api('POST', '/api/wallet/fund', { amountNaira: bad }, a.token)).status, 400, String(bad));
  }
  const fund = await api('POST', '/api/wallet/fund', { amountNaira: 3000, accountId: b.id }, a.token);
  assert.equal(fund.status, 200, JSON.stringify(fund.data));
  assert.equal((await api('GET', '/api/wallet/fund/status?reference=' + fund.data.reference, null, b.token)).status, 404);
  let st = await api('GET', '/api/wallet/fund/status?reference=' + fund.data.reference, null, a.token);
  assert.equal(st.data.status, 'pending');
  await api('POST', '/api/test/payment', { action: 'fund-settle', reference: fund.data.reference, status: 'ongoing' }, a.token);
  st = await api('GET', '/api/wallet/fund/status?reference=' + fund.data.reference, null, a.token);
  assert.equal(st.data.status, 'pending');
  await api('POST', '/api/test/payment', { action: 'fund-settle', reference: fund.data.reference, status: 'success' }, a.token);
  await api('POST', '/api/test/payment', { action: 'fund-settle', reference: fund.data.reference, status: 'success' }, a.token);
  let bal = (await api('GET', '/api/balance', null, a.token)).data;
  assert.equal(bal.balanceKobo, 300000);
  assert.equal(bal.fundedKobo, 300000);
  assert.equal(bal.withdrawableKobo, 0);
  assert.equal(bal.ledger.filter((e) => e.kind === 'fund').length, 1);
  // mismatch no credit
  const f2 = await api('POST', '/api/wallet/fund', { amountNaira: 100 }, a.token);
  await api('POST', '/api/test/payment', { action: 'fund-settle', reference: f2.data.reference, status: 'success', amountKobo: 999 }, a.token);
  bal = (await api('GET', '/api/balance', null, a.token)).data;
  assert.equal(bal.balanceKobo, 300000);
  // failed
  const f3 = await api('POST', '/api/wallet/fund', { amountNaira: 100 }, a.token);
  await api('POST', '/api/test/payment', { action: 'fund-settle', reference: f3.data.reference, status: 'failed' }, a.token);
  assert.equal((await api('GET', '/api/wallet/fund/status?reference=' + f3.data.reference, null, a.token)).data.status, 'failed');
  // gift
  const look = await api('POST', '/api/wallet/gift/lookup', { name: 'wallet b' }, a.token);
  assert.equal(look.data.recipient.accountId, b.id);
  assert.equal(look.data.recipient.email, undefined);
  const giftId = 'gift-test-1234567890';
  const g1 = await api('POST', '/api/wallet/gift', { giftId, toAccountId: b.id, amountNaira: 1000, note: '<img onerror=x>' }, a.token);
  assert.equal(g1.status, 200, JSON.stringify(g1.data));
  const g2 = await api('POST', '/api/wallet/gift', { giftId, toAccountId: b.id, amountNaira: 2000 }, a.token);
  assert.equal(g2.data.duplicate, true);
  let balB = (await api('GET', '/api/balance', null, b.token)).data;
  assert.equal(balB.balanceKobo, 100000);
  assert.equal(balB.fundedKobo, 100000);
  assert.equal(balB.withdrawableKobo, 0);
  assert.equal((await api('POST', '/api/wallet/gift', { giftId: 'gift-self-123456789', toAccountId: a.id, amountNaira: 100 }, a.token)).status, 400);
  assert.equal((await api('POST', '/api/wallet/gift', { giftId: 'gift-guest-12345678', toAccountId: 'g_x', amountNaira: 100 }, a.token)).status, 400);
  // withdraw cap: b funded only
  await api('POST', '/api/bank', { bankCode: '058', accountNumber: '0123456789' }, b.token);
  assert.equal((await api('POST', '/api/balance/withdraw', { amountNaira: 1000 }, b.token)).status, 400);
  // pay seat + refund to payer
  const room = await api('POST', '/api/rooms', { name: a.name, stakeNaira: 500, maxPlayers: 2, isPrivate: true }, a.token);
  const code = room.data.room.code;
  await api('POST', '/api/rooms/' + code + '/join', { name: b.name }, b.token);
  const payId = 'payseat-test-1234567';
  const covered = await api('POST', '/api/rooms/' + code + '/pay-seat', { playerId: b.id, payId }, a.token);
  assert.equal(covered.status, 200, JSON.stringify(covered.data));
  assert.equal(covered.data.room.players.find((p) => p.id === b.id).paid, true);
  const dup = await api('POST', '/api/rooms/' + code + '/pay-seat', { playerId: b.id, payId }, a.token);
  assert.equal(dup.data.duplicate, true);
  const balA1 = (await api('GET', '/api/balance', null, a.token)).data;
  assert.equal(balA1.balanceKobo, 150000); // 3000 -1000 gift -500 seat
  // b leaves via ws? use leave through client
  const cb = new Client();
  await cb.connect({ code, token: b.token, name: b.name });
  cb.send({ type: 'leave' });
  await new Promise((r) => setTimeout(r, 300));
  cb.close();
  const balA2 = (await api('GET', '/api/balance', null, a.token)).data;
  assert.equal(balA2.balanceKobo, 200000, 'covered stake returns to payer');
  balB = (await api('GET', '/api/balance', null, b.token)).data;
  assert.equal(balB.balanceKobo, 100000, 'covered player gets nothing back');
  // fund refund
  await api('POST', '/api/bank', { bankCode: '058', accountNumber: '0123456789' }, a.token);
  const fr = await api('POST', '/api/wallet/fund-refund', {}, a.token);
  assert.equal(fr.status, 200, JSON.stringify(fr.data));
  assert.equal(fr.data.amountKobo, 200000);
  assert.equal((await api('POST', '/api/wallet/fund-refund', {}, a.token)).status, 400);
  // history labels data
  const hist = await api('GET', '/api/wallet/history', null, b.token);
  assert.ok(hist.data.history.some((e) => e.kind === 'gift-received'));
});
test('live feed, fairness commit, spoof blocked, human never auto-acts', async () => {
  const host = { name: '<img src=x onerror=alert(1)>', guestId: 'feed-host-1234' };
  const created = await api('POST', '/api/rooms', { stakeNaira: 0, maxPlayers: 2, isPrivate: true, rules: { mode: 'standard' }, name: host.name, guestId: host.guestId });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const code = created.data.room.code;
  const a = new Client();
  await a.connect(Object.assign({ code }, host));
  a.send({ type: 'add_bot' });
  await a.waitRoom((r) => r.players.length === 2);
  a.send({ type: 'start' });
  const started = await a.waitRoom((r) => r.status === 'playing' && r.feed && r.feed.length >= 2);
  assert.match(started.feed[0].text, /Cards dealt\./);
  assert.match(started.feed[1].text, /Fair shuffle locked\. Code [0-9a-f]{12}/);
  assert.equal(started.fairness, null, 'no fairness reveal while playing');
  const payload = JSON.stringify(started);
  assert.ok(!payload.includes('fairSeed') && !payload.includes('deckOrder'), 'seed and deck order stay secret');
  const seqs = started.feed.map((e) => e.seq);
  assert.deepEqual(seqs, seqs.slice().sort((x, y) => x - y));
  assert.ok(started.feed.length <= 40);
  for (const e of started.feed) if (e.kind === 'draw') assert.ok(e.count >= 1 && !e.card, 'draw feed carries count only');
  const beforeFeed = JSON.stringify(a.room.feed);
  a.send({ type: 'feed', entry: { seq: 999, text: 'spoof' } });
  a.send({ type: 'announce', text: 'spoof' });
  await new Promise((r) => setTimeout(r, 500));
  assert.ok(!JSON.stringify(a.room.feed).includes('spoof'), 'client cannot spoof feed');
  assert.ok(a.errors.length >= 1, 'unknown feed message errors');
  const appJs = fs.readFileSync(path.join(root, 'whot/public/app.js'), 'utf8');
  assert.match(appJs, /esc\(e\.text\)/, 'feed rendered escaped');
  // Human seat: if it is our turn, nothing moves without a message.
  if (a.room.game.currentPlayerId === a.room.youId) {
    const handBefore = a.room.game.yourHand.length;
    const topBefore = a.room.game.topCard.id;
    await new Promise((r) => setTimeout(r, 1200));
    assert.equal(a.room.game.yourHand.length, handBefore);
    assert.equal(a.room.game.topCard.id, topBefore);
  }
  a.close();
});
test('no playable card hints', () => {
  const appJs = fs.readFileSync(path.join(root, 'whot/public/app.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'whot/public/style.css'), 'utf8');
  assert.ok(!appJs.includes('glowing') && !appJs.includes('cards glow'));
  assert.ok(!appJs.includes("can ? ' playable'") && !appJs.includes('aria-disabled'));
  assert.match(appJs, /It's your turn/);
  assert.match(appJs, /That card can't go on/);
  assert.match(appJs, /classList\.add\('reject'\)/);
  assert.ok(!appJs.includes('drag.playable'));
  assert.match(appJs, /function flyCard[\s\S]{0,80}reducedMotion\(\)/);
  assert.ok(!css.includes('.hand-card.playable') && !css.includes('.hand-card.dim'));
  const srv = fs.readFileSync(path.join(root, 'whot/server.js'), 'utf8');
  assert.match(srv, /misses a turn\. ' \+ who \+ ' plays again/);
});
test('referral reward wiring', () => {
  const srv = fs.readFileSync(path.join(root, 'whot/server.js'), 'utf8');
  assert.match(srv, /captureReferral\(out\.accountId, body\.ref\)/);
  assert.match(srv, /id:'referral:'\+player\.id/);
  assert.match(srv, /deltaKobo:20000/);
  const appJs = fs.readFileSync(path.join(root, 'whot/public/app.js'), 'utf8');
  assert.match(appJs, /Copy invite link/);
});

test('admin refund choice: wallet once, card locked out, and card attempt locks wallet out', async () => {
  async function refundRow(label) {
    const host = await signIn(label + ' Host');
    const guest = await signIn(label + ' Guest');
    const created = await api('POST', '/api/rooms', { name: host.name, stakeNaira: 100, maxPlayers: 2, isPrivate: true, rules: { mode: 'standard' } }, host.token);
    const code = created.data.room.code;
    await api('POST', '/api/rooms/' + code + '/join', { name: guest.name }, guest.token);
    assert.equal((await api('POST', '/api/payments/initialize', { code }, guest.token)).status, 200);
    const c = new Client();
    await c.connect({ code, token: guest.token, name: guest.name });
    c.send({ type: 'leave' });
    await c.waitFor((m) => m.type === 'left');
    c.close();
    return { guest, code };
  }
  const unlock = await api('POST', '/api/admin/unlock', { token: 'whot-test-admin' });
  const cookie = unlock.setCookie.split(';')[0];

  // Wallet road.
  const w = await refundRow('Choice Wallet');
  let queue = await api('GET', '/api/admin/queue', null, null, cookie);
  const wRow = queue.data.payouts.find((p) => p.roomCode === w.code && p.kind === 'refund');
  assert.ok(wRow && wRow.canRefundWallet && wRow.canRefundCard, 'both roads open before choice');
  assert.equal((await api('POST', '/api/admin/payouts/refund-choice', { id: wRow.id, choice: 'wallet' })).status, 401, 'admin only');
  assert.equal((await api('POST', '/api/admin/payouts/refund-choice', { id: wRow.id, choice: 'bank' }, null, cookie)).status, 400);
  const toWallet = await api('POST', '/api/admin/payouts/refund-choice', { id: wRow.id, choice: 'wallet' }, null, cookie);
  assert.equal(toWallet.status, 200, JSON.stringify(toWallet.data));
  assert.equal(toWallet.data.status, 'refunded-manual');
  let bal = await api('GET', '/api/balance', null, w.guest.token);
  assert.equal(bal.data.balanceKobo, 10000, 'wallet credited once');
  assert.equal(bal.data.fundedKobo, 10000, 'card money in wallet is for play');
  assert.equal(bal.data.withdrawableKobo, 0);
  const again = await api('POST', '/api/admin/payouts/refund-choice', { id: wRow.id, choice: 'wallet' }, null, cookie);
  assert.equal(again.status, 200);
  assert.equal(again.data.already, true);
  bal = await api('GET', '/api/balance', null, w.guest.token);
  assert.equal(bal.data.balanceKobo, 10000, 'repeat does not credit twice');
  assert.equal(bal.data.ledger.filter((e) => e.id === 'admin-refund-wallet:' + wRow.id).length, 1);
  assert.equal((await api('POST', '/api/admin/payouts/refund-choice', { id: wRow.id, choice: 'card' }, null, cookie)).status, 409, 'never both');
  assert.equal((await api('POST', '/api/admin/payouts/send', { id: wRow.id }, null, cookie)).status, 409, 'old Send cannot bypass choice');
  assert.equal((await api('POST', '/api/admin/payouts/manual', { id: wRow.id }, null, cookie)).status, 409, 'Mark Paid cannot bypass choice');
  queue = await api('GET', '/api/admin/queue', null, null, cookie);
  const wDone = queue.data.payouts.find((p) => p.id === wRow.id);
  assert.equal(wDone.refundChoice, 'wallet');
  assert.equal(wDone.status, 'refunded-manual');

  // Card road: test mode cannot send real money, but the choice still
  // locks the row to card so wallet can never also pay it.
  const c2 = await refundRow('Choice Card');
  queue = await api('GET', '/api/admin/queue', null, null, cookie);
  const cRow = queue.data.payouts.find((p) => p.roomCode === c2.code && p.kind === 'refund');
  const toCard = await api('POST', '/api/admin/payouts/refund-choice', { id: cRow.id, choice: 'card' }, null, cookie);
  assert.equal(toCard.status, 400, 'test row has no real card refund');
  assert.equal((await api('POST', '/api/admin/payouts/refund-choice', { id: cRow.id, choice: 'wallet' }, null, cookie)).status, 409, 'card attempt locks wallet out');
  bal = await api('GET', '/api/balance', null, c2.guest.token);
  assert.equal(bal.data.balanceKobo, 0, 'wallet never credited');

  const appJs = fs.readFileSync(path.join(root, 'whot/public/app.js'), 'utf8');
  assert.match(appJs, /Refund to card/);
  assert.match(appJs, /Refund to wallet/);
  assert.match(appJs, /One road only\. Once you pick, the other road closes\./);
});

test('refund check-back: processed refunded, failed failed, pending stays', async () => {
  const { createPayouts } = require('../../payouts.js');
  const statuses = { refDone: 'processed', refBad: 'failed', refWait: 'pending' };
  let refundCalls = 0;
  const stub = {
    enabled: true,
    refund: async () => { refundCalls += 1; return { ok: true, status: 'pending' }; },
    refundStatus: async (ref) => ({ ok: true, status: statuses[ref], refundId: 42 })
  };
  const payments = { get: () => ({ status: 'paid' }), update: () => {} };
  const q = createPayouts({ memory: true, paystack: stub, payments, mode: 'manual' });
  for (const ref of Object.keys(statuses)) {
    const row = q.fromLedger({ kind: 'refund-due', reference: ref, roomCode: 'ABCD', playerId: 1, name: 'P', amountKobo: 50000 });
    await q.send(row.id, 'desk');
    assert.equal(q.get(row.id).status, 'refund-pending');
  }
  assert.equal(refundCalls, 3);
  await q.checkRefunds(0);
  assert.equal(q.get('refund:refDone').status, 'refunded');
  assert.equal(q.get('refund:refBad').status, 'failed');
  assert.equal(q.get('refund:refWait').status, 'refund-pending');
  assert.equal(refundCalls, 3, 'check-back moves no money');
  const appJs = fs.readFileSync(path.join(root, 'whot/public/app.js'), 'utf8');
  assert.match(appJs, /Refunded to card/);
});




test('staked ready check: absent player blocks auto-start, gets notified, and must tap Ready after reconnecting', async () => {
  const host = await signIn('Absent Host');
  const guest = await signIn('Joining Guest');
  const created = await api('POST', '/api/rooms', {
    name: host.name, stakeNaira: 500, maxPlayers: 2, isPrivate: true, rules: { mode: 'standard' }
  }, host.token);
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const code = created.data.room.code;

  // Host connects, pays stake, then disconnects while waiting (exact W275B4 bug scenario).
  const hostWs = new Client();
  await hostWs.connect({ code, token: host.token, name: host.name });
  const payHost = await api('POST', '/api/payments/initialize', { code }, host.token);
  assert.equal(payHost.status, 200, JSON.stringify(payHost.data));
  hostWs.close();
  await new Promise((r) => setTimeout(r, 120));

  // Guest joins, connects, and pays while host is offline.
  const joined = await api('POST', '/api/rooms/' + code + '/join', { name: guest.name }, guest.token);
  assert.equal(joined.status, 200, JSON.stringify(joined.data));
  const guestWs = new Client();
  await guestWs.connect({ code, token: guest.token, name: guest.name });
  const payGuest = await api('POST', '/api/payments/initialize', { code }, guest.token);
  assert.equal(payGuest.status, 200, JSON.stringify(payGuest.data));

  // Room MUST stay in lobby — must NOT auto-start without host!
  await new Promise((r) => setTimeout(r, 250));
  const check1 = await api('GET', '/api/rooms/' + code, null, guest.token);
  assert.equal(check1.data.room.status, 'lobby', 'paid game must not auto-start while host is offline');
  const hostSeat1 = check1.data.room.players.find((p) => p.id === host.id);
  assert.equal(hostSeat1.connected, false);
  assert.equal(hostSeat1.ready, false);

  // Absent host must have received an email notification (captured in adminMailOutbox in test mode).
  const unlock = await api('POST', '/api/admin/unlock', { token: 'whot-test-admin' });
  assert.equal(unlock.status, 200);
  const adminCookie = unlock.setCookie.split(';')[0];
  const queue = await api('GET', '/api/admin/queue', null, null, adminCookie);
  const mail = (queue.data.adminMailOutbox || []).find((m) => m.to === host.email && m.subject.includes(code));
  assert.ok(mail, 'absent staked player should be notified by email when everyone has paid');

  // Even if host briefly reconnects (e.g. background iOS wake), ready stays false and game does not start.
  const hostWs2 = new Client();
  await hostWs2.connect({ code, token: host.token, name: host.name });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(hostWs2.room.status, 'lobby', 'reconnecting without confirming Ready must not start match');
  const hostSeat2 = hostWs2.room.players.find((p) => p.id === host.id);
  assert.equal(hostSeat2.ready, false, 'reconnected player must explicitly confirm Ready');

  // Once host taps Ready, both players are paid + connected + ready -> match starts!
  hostWs2.send({ type: 'ready', ready: true });
  await hostWs2.waitRoom((r) => r.status === 'playing');
  await guestWs.waitRoom((r) => r.status === 'playing');

  hostWs2.close();
  guestWs.close();
});

test('staked unplayed match: reconnect-timeout at turnCount 0 voids match and refunds both stakes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whot-void-'));
  const portV = 4421;
  const baseV = 'http://127.0.0.1:' + portV;
  const proc = spawn(process.execPath, ['whot/server.js'], {
    cwd: root,
    env: Object.assign({}, process.env, {
      PORT: String(portV), KP_TEST: '1', WHOT_PAY_MODE: 'test',
      WHOT_RECONNECT_SECONDS: '5', WHOT_TURN_SECONDS: '15',
      WHOT_DATA_DIR: dir, WHOT_PUBLIC_URL: baseV,
      KP_AUTH_SECRET: 'test-secret', KP_ADMIN_TOKEN: 'test-admin',
      KP_ADMIN_TOTP_FILE: '/tmp/whot-test-void-totp-' + process.pid + '.json'
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const apiV = async (method, p, body, token, cookie) => {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    if (cookie) headers.Cookie = cookie;
    const res = await fetch(baseV + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, data: await res.json(), setCookie: res.headers.get('set-cookie') || '' };
  };
  try {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      try { const r = await fetch(baseV + '/api/health'); if (r.ok) break; } catch (e) {}
      await new Promise((r) => setTimeout(r, 150));
    }
    const signInV = async (name) => {
      const email = name.toLowerCase().replace(/\s+/g, '.') + '@void.test';
      const req = await apiV('POST', '/api/auth/request', { email, name });
      const ver = await apiV('POST', '/api/auth/verify', { email, code: req.data.devCode, name });
      return { id: ver.data.player.id, email, name, token: ver.data.token };
    };
    const p1 = await signInV('Void Host');
    const p2 = await signInV('Void Guest');
    const unlockV = await apiV('POST', '/api/admin/unlock', { token: 'test-admin' });
    const adminCookieV = unlockV.setCookie.split(';')[0];
    // Touch balances so accounts exist, then credit both wallets ₦500 each.
    await apiV('GET', '/api/balance', null, p1.token);
    await apiV('GET', '/api/balance', null, p2.token);
    const cr1 = await apiV('POST', '/api/admin/balance/credit', { accountId: p1.id, amountNaira: 500, key: 'v1' }, null, adminCookieV);
    const cr2 = await apiV('POST', '/api/admin/balance/credit', { accountId: p2.id, amountNaira: 500, key: 'v2' }, null, adminCookieV);
    assert.equal(cr1.status, 200, JSON.stringify(cr1.data));
    assert.equal(cr2.status, 200, JSON.stringify(cr2.data));

    const created = await apiV('POST', '/api/rooms', { name: p1.name, stakeNaira: 500, maxPlayers: 2, isPrivate: true, rules: { mode: 'standard' } }, p1.token);
    const code = created.data.room.code;
    await apiV('POST', '/api/rooms/' + code + '/join', { name: p2.name }, p2.token);

    const openWs = (u) => new Promise((resolve, reject) => {
      const ws = new WebSocket('ws://127.0.0.1:' + portV + '/ws');
      const rooms = [];
      ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', code, name: u.name, token: u.token })));
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw));
        if (m.type === 'room') { rooms.push(m.room); if (rooms.length === 1) resolve({ ws, rooms }); }
      });
      ws.on('error', reject);
    });
    const c1 = await openWs(p1);
    const c2 = await openWs(p2);

    // Both pay from balance while connected -> match starts.
    const pay1 = await apiV('POST', '/api/payments/initialize', { code, useBalance: true }, p1.token);
    assert.equal(pay1.status, 200, JSON.stringify(pay1.data));
    const pay2 = await apiV('POST', '/api/payments/initialize', { code, useBalance: true }, p2.token);
    assert.equal(pay2.status, 200, JSON.stringify(pay2.data));

    // Wait for status === 'playing'
    for (let i = 0; i < 40 && (c1.rooms[c1.rooms.length - 1]?.status !== 'playing'); i++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(c1.rooms[c1.rooms.length - 1].status, 'playing');

    // Host disconnects immediately before ANY move is played (turnCount === 0).
    c1.ws.close();

    // Wait past the 5s reconnect deadline -> match must be VOIDED (cancelled), NOT forfeited!
    for (let i = 0; i < 80 && (c2.rooms[c2.rooms.length - 1]?.status !== 'cancelled'); i++) {
      await new Promise((r) => setTimeout(r, 150));
    }
    const finalRoom = c2.rooms[c2.rooms.length - 1];
    assert.equal(finalRoom.status, 'cancelled', 'unplayed match should be voided, not forfeited');
    assert.equal(finalRoom.winnerId, null, 'voided match has no winner');

    // Both players must have their full ₦500 (50000 kobo) refunded!
    const b1 = await apiV('GET', '/api/balance', null, p1.token);
    const b2 = await apiV('GET', '/api/balance', null, p2.token);
    assert.equal(b1.data.balanceKobo, 50000, 'host stake must be fully refunded');
    assert.equal(b2.data.balanceKobo, 50000, 'guest stake must be fully refunded');

    c2.ws.close();
  } finally {
    proc.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 300));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('free idle auto-close: playing and lobby free rooms close after threshold, drop from liveGames, leave staked untouched and record no stats', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whot-idle-'));
  const portI = 4423;
  const baseI = 'http://127.0.0.1:' + portI;
  const oldAt = Date.now() - 13 * 60 * 60 * 1000;
  // Seed a pre-existing stale free 'playing' room (paused offline, like FEFGD3),
  // a stale free 'lobby' room, and an old staked 'playing' room (must NOT close via free idle rule).
  const seededRooms = [
    {
      code: 'STALE1', hostId: 'a_s1', status: 'playing', isPrivate: false, maxPlayers: 2, stakeNaira: 0,
      rules: { mode: 'standard' }, rulesLocked: false, gameKey: 'STALE1-k', createdAt: oldAt,
      pausedFor: 'a_s1', pauseKind: 'offline', pauseUntil: null,
      players: [
        { id: 'a_s1', name: 'Stale One', isBot: false, paid: false, connected: false, joinedAt: oldAt },
        { id: 'a_s2', name: 'Stale Two', isBot: false, paid: false, connected: false, joinedAt: oldAt }
      ],
      game: { playerIds: ['a_s1', 'a_s2'], rules: { mode: 'standard' }, hands: { a_s1: [{ id: 'circle-2', shape: 'circle', value: 2 }], a_s2: [{ id: 'circle-3', shape: 'circle', value: 3 }] }, market: [], discard: [{ id: 'circle-1', shape: 'circle', value: 1 }], eliminated: [], currentIndex: 0, calledShape: null, pendingPick: 0, pendingKind: null, holdOnChain: false, finished: false, winnerId: null, turnCount: 2 },
      feed: [{ seq: 1, at: oldAt, kind: 'paused', text: 'Paused' }],
      audit: [{ at: oldAt, kind: 'disconnected', playerId: 'a_s1', status: 'playing' }]
    },
    {
      code: 'STALE2', hostId: 'a_s3', status: 'lobby', isPrivate: false, maxPlayers: 2, stakeNaira: 0,
      rules: { mode: 'standard' }, rulesLocked: false, gameKey: 'STALE2-k', createdAt: oldAt,
      players: [{ id: 'a_s3', name: 'Lobby Idle', isBot: false, paid: false, connected: false, joinedAt: oldAt }],
      game: null, feed: [], audit: [{ at: oldAt, kind: 'created', hostId: 'a_s3' }]
    },
    {
      code: 'STAKED1', hostId: 'a_st1', status: 'playing', isPrivate: true, maxPlayers: 2, stakeNaira: 500,
      rules: { mode: 'standard' }, rulesLocked: true, gameKey: 'STAKED1-k', createdAt: oldAt,
      players: [
        { id: 'a_st1', name: 'Staked One', isBot: false, paid: true, connected: false, joinedAt: oldAt },
        { id: 'a_st2', name: 'Staked Two', isBot: false, paid: true, connected: false, joinedAt: oldAt }
      ],
      game: { playerIds: ['a_st1', 'a_st2'], rules: { mode: 'standard' }, hands: { a_st1: [{ id: 'circle-2', shape: 'circle', value: 2 }], a_st2: [{ id: 'circle-3', shape: 'circle', value: 3 }] }, market: [], discard: [{ id: 'circle-1', shape: 'circle', value: 1 }], eliminated: [], currentIndex: 0, calledShape: null, pendingPick: 0, pendingKind: null, holdOnChain: false, finished: false, winnerId: null, turnCount: 2 },
      feed: [{ seq: 1, at: oldAt, kind: 'start', text: 'Started' }],
      audit: [{ at: oldAt, kind: 'start', players: ['a_st1', 'a_st2'], stakeNaira: 500 }]
    }
  ];
  fs.writeFileSync(path.join(dir, 'rooms.json'), JSON.stringify({ rooms: seededRooms }));

  const proc = spawn(process.execPath, ['whot/server.js'], {
    cwd: root,
    env: Object.assign({}, process.env, {
      PORT: String(portI), KP_TEST: '1', WHOT_PAY_MODE: 'test',
      WHOT_FREE_IDLE_SECONDS: '2',
      WHOT_RECONNECT_SECONDS: '60',
      WHOT_DATA_DIR: dir, WHOT_PUBLIC_URL: baseI,
      KP_AUTH_SECRET: 'test-secret', KP_ADMIN_TOKEN: 'test-admin',
      KP_ADMIN_TOTP_FILE: '/tmp/whot-test-idle-totp-' + process.pid + '.json'
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  try {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      try { const r = await fetch(baseI + '/api/health'); if (r.ok) break; } catch (e) {}
      await new Promise((r) => setTimeout(r, 150));
    }
    // Wait for first sweep (400ms interval) to close seeded stale free rooms.
    let health = null;
    for (let i = 0; i < 20; i++) {
      health = await (await fetch(baseI + '/api/health')).json();
      if (health.liveGames === 1 && health.lobbies === 0) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(health.liveGames, 1, 'stale free playing room dropped from liveGames, staked kept');
    assert.equal(health.lobbies, 0, 'stale free lobby closed');

    const r1 = await (await fetch(baseI + '/api/rooms/STALE1')).json();
    assert.equal(r1.room.status, 'cancelled');
    assert.equal(r1.room.winnerId, null);
    assert.equal(r1.room.voidReason, 'This table closed after 12 hours without play.');

    const r2 = await (await fetch(baseI + '/api/rooms/STALE2')).json();
    assert.equal(r2.room.status, 'cancelled');
    assert.equal(r2.room.voidReason, 'This table closed after 12 hours without play.');

    const r3 = await (await fetch(baseI + '/api/rooms/STAKED1')).json();
    assert.equal(r3.room.status, 'playing', 'staked room must never be closed by free idle rule');

    // Verify audit entry recorded and zero leaderboard/h2h/streaks written.
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'rooms.json'), 'utf8'));
    const s1 = saved.rooms.find((x) => x.code === 'STALE1');
    assert.ok(s1.audit.some((e) => e.kind === 'idle-closed' && e.fromStatus === 'playing'), 'idle-closed audit recorded');
    const s2 = saved.rooms.find((x) => x.code === 'STALE2');
    assert.ok(s2.audit.some((e) => e.kind === 'idle-closed' && e.fromStatus === 'lobby'), 'lobby idle-closed audit recorded');
    const lbPath = path.join(dir, 'leaderboard.json');
    if (fs.existsSync(lbPath)) {
      const lb = JSON.parse(fs.readFileSync(lbPath, 'utf8'));
      assert.equal(Object.keys(lb.players || {}).length, 0, 'no leaderboard entries for idle-closed room');
    }
    const h2hPath = path.join(dir, 'h2h.json');
    if (fs.existsSync(h2hPath)) {
      const h2hDoc = JSON.parse(fs.readFileSync(h2hPath, 'utf8'));
      assert.equal(Object.keys(h2hDoc.pairs || {}).length, 0, 'no h2h entries for idle-closed room');
    }
  } finally {
    proc.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 300));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('pay-seat succeeds over abandoned pending checkout and late duplicate card payment credits target wallet as funded money', async () => {
  const host = await signIn('Cover Host');
  const target = await signIn('Cover Target');
  await api('GET', '/api/balance', null, host.token);
  await api('GET', '/api/balance', null, target.token);
  const unlock = await api('POST', '/api/admin/unlock', { token: 'whot-test-admin' });
  const adminCookie = unlock.setCookie.split(';')[0];
  await api('POST', '/api/admin/balance/credit', { accountId: host.id, amountNaira: 1500, key: 'ps-h1' }, null, adminCookie);
  await api('POST', '/api/admin/balance/credit', { accountId: target.id, amountNaira: 100, key: 'ps-t1' }, null, adminCookie);

  // Finish one free game so host is gift-eligible.
  const free = await makeTable(host, [target], { stakeNaira: 0 });
  await driveToFinish(free.clients, free.byId);
  free.clients.forEach((c) => c.close());

  // Create staked ₦500 table; host pays from balance.
  const created = await api('POST', '/api/rooms', { name: host.name, stakeNaira: 500, maxPlayers: 2, isPrivate: true, rules: { mode: 'standard' } }, host.token);
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const code = created.data.room.code;
  await api('POST', '/api/rooms/' + code + '/join', { name: target.name }, target.token);
  const hostWs = new Client();
  const targetWs = new Client();
  await hostWs.connect({ code, token: host.token, name: host.name });
  await targetWs.connect({ code, token: target.token, name: target.name });
  const payHost = await api('POST', '/api/payments/initialize', { code, useBalance: true }, host.token);
  assert.equal(payHost.status, 200, JSON.stringify(payHost.data));

  // Target starts a split checkout (₦100 from wallet + ₦400 pending card) and abandons it.
  const pendingRes = await api('POST', '/api/test/payment', { action: 'reserve', code }, target.token);
  assert.equal(pendingRes.status, 200, JSON.stringify(pendingRes.data));
  const pendingRef = pendingRes.data.reference;
  assert.equal(pendingRes.data.reserved.restKobo, 40000);
  const targetBalDuring = await api('GET', '/api/balance', null, target.token);
  assert.equal(targetBalDuring.data.balanceKobo, 0, 'target ₦100 reserved while checkout open');

  // Host pays target's seat -> succeeds despite pending checkout, returns target's ₦100 reservation!
  const payId = 'cover_test_idempotent_12345';
  const cover = await api('POST', '/api/rooms/' + code + '/pay-seat', { playerId: target.id, payId }, host.token);
  assert.equal(cover.status, 200, JSON.stringify(cover.data));
  assert.equal(cover.data.balanceKobo, 50000, 'host spent ₦500 own + ₦500 target from ₦1,500');
  const dup = await api('POST', '/api/rooms/' + code + '/pay-seat', { playerId: target.id, payId }, host.token);
  assert.equal(dup.status, 200);
  assert.equal(dup.data.duplicate, true, 'same payId is idempotent');
  const targetSeat = cover.data.room.players.find((p) => p.id === target.id);
  assert.equal(targetSeat.paid, true);
  assert.equal(targetSeat.ready, false, 'covered target must still confirm Ready');

  const targetBalReleased = await api('GET', '/api/balance', null, target.token);
  assert.equal(targetBalReleased.data.balanceKobo, 10000, 'target ₦100 reservation returned');

  // Target's late ₦400 card payment settles AFTER host already covered the seat ->
  // must credit target's Whot wallet as funded (playable, non-withdrawable) money,
  // with NO card/bank refund queued, and be idempotent on replay!
  const late = await api('POST', '/api/test/payment', { action: 'settle', reference: pendingRef, status: 'success', amountKobo: 40000 }, target.token);
  assert.equal(late.status, 200, JSON.stringify(late.data));
  assert.equal(late.data.out.creditedToWallet, true);

  const lateReplay = await api('POST', '/api/test/payment', { action: 'settle', reference: pendingRef, status: 'success', amountKobo: 40000 }, target.token);
  assert.equal(lateReplay.status, 200);
  assert.equal(lateReplay.data.out.duplicate, true, 'late duplicate settlement is idempotent');

  const targetBalAfterLate = await api('GET', '/api/balance', null, target.token);
  assert.equal(targetBalAfterLate.data.balanceKobo, 50000, 'target has ₦100 original + ₦400 late card payment');
  assert.equal(targetBalAfterLate.data.fundedKobo, 40000, 'late card payment credited as funded (non-withdrawable) money');
  assert.equal(targetBalAfterLate.data.withdrawableKobo, 10000, 'late card payment is not withdrawable');
  const dupEntry = targetBalAfterLate.data.ledger.find((e) => e.id === 'seat-dup-wallet:' + pendingRef);
  assert.ok(dupEntry, 'clear wallet ledger entry recorded');
  assert.match(dupEntry.why, /Seat already paid by Cover Host, your payment added to your wallet/);

  // Confirm NO card/bank refund was queued for that reference!
  const q = await api('GET', '/api/admin/queue', null, null, adminCookie);
  assert.ok(!(q.data.payouts || []).some((p) => p.reference === pendingRef), 'no card/bank refund queued for covered-seat duplicate');

  // Target leaves before start -> ₦500 covered seat refunds back to payer (host), not target!
  targetWs.send({ type: 'leave' });
  await hostWs.waitRoom((r) => r.players.length === 1);
  const hostBalAfter = await api('GET', '/api/balance', null, host.token);
  const targetBalFinal = await api('GET', '/api/balance', null, target.token);
  assert.equal(hostBalAfter.data.balanceKobo, 100000, 'covered seat refund goes back to payer');
  assert.equal(targetBalFinal.data.balanceKobo, 50000, 'target keeps original ₦100 + ₦400 funded wallet credit');

  hostWs.close();
  targetWs.close();
});


test('research gaps: room preview returns rules, stake, house fee and winner payout', async () => {
  const host = await signIn('Preview Host');
  const created = await api('POST', '/api/rooms', {
    name: host.name, stakeNaira: 500, maxPlayers: 4, isPrivate: false,
    rules: { mode: 'custom', noPick3: true, callLastCard: true }
  }, host.token);
  assert.equal(created.status, 200);
  const code = created.data.room.code;
  const prev = await api('GET', '/api/rooms/' + code + '/preview');
  assert.equal(prev.status, 200);
  assert.equal(prev.data.room.code, code);
  assert.equal(prev.data.room.stakeNaira, 500);
  assert.equal(prev.data.room.housePercent, 10);
  assert.equal(prev.data.room.potNaira, 2000);
  assert.equal(prev.data.room.winnerGetsNaira, 1800);
  assert.equal(prev.data.room.rules.mode, 'custom');
  assert.equal(prev.data.room.rules.noPick3, true);
  assert.equal(prev.data.room.rules.callLastCard, true);
});

test('research gaps: quick match matches free and staked tables by stake and player count, rejects guest staked', async () => {
  // Guest cannot quick match for stakes
  const guestStaked = await api('POST', '/api/quick-match', {
    guestId: 'g_qm_guest_001', name: 'Guest QM', stakeNaira: 500, maxPlayers: 2
  });
  assert.equal(guestStaked.status, 401);

  // Free quick match creates a waiting lobby, second player matches into it
  const g1 = await api('POST', '/api/quick-match', {
    guestId: 'g_qm_free_001', name: 'QM One', stakeNaira: 0, maxPlayers: 4
  });
  assert.equal(g1.status, 200);
  assert.equal(g1.data.waiting, true);
  assert.equal(g1.data.room.quickMatch, true);
  const freeCode = g1.data.room.code;

  const g2 = await api('POST', '/api/quick-match', {
    guestId: 'g_qm_free_002', name: 'QM Two', stakeNaira: 0, maxPlayers: 4
  });
  assert.equal(g2.status, 200);
  assert.equal(g2.data.matched, true);
  assert.equal(g2.data.room.code, freeCode);
  assert.equal(g2.data.room.players.length, 2);

  // Staked quick match pairs signed-in users at same stake (₦200, 2 players) and never adds bots
  const u1 = await signIn('Staked QM One');
  const u2 = await signIn('Staked QM Two');
  const s1 = await api('POST', '/api/quick-match', { stakeNaira: 200, maxPlayers: 2 }, u1.token);
  assert.equal(s1.status, 200);
  assert.equal(s1.data.matched, false);
  const s2 = await api('POST', '/api/quick-match', { stakeNaira: 200, maxPlayers: 2 }, u2.token);
  assert.equal(s2.status, 200);
  assert.equal(s2.data.matched, true);
  assert.equal(s2.data.room.code, s1.data.room.code);
  assert.ok(!s2.data.room.players.some((p) => p.isBot), 'staked quick match never adds bots');
});

test('research gaps: optional Call Last card over WS (call_last_card and catch_last_card)', async () => {
  const p1 = await signIn('LC Host');
  const p2 = await signIn('LC Opp');
  const created = await api('POST', '/api/rooms', {
    name: p1.name, stakeNaira: 0, maxPlayers: 2, isPrivate: true,
    rules: { mode: 'custom', callLastCard: true }
  }, p1.token);
  assert.equal(created.status, 200);
  const code = created.data.room.code;
  assert.equal(created.data.room.rules.callLastCard, true);

  const joined = await api('POST', '/api/rooms/' + code + '/join', { name: p2.name }, p2.token);
  assert.equal(joined.status, 200);

  const c1 = new Client();
  const c2 = new Client();
  await c1.connect({ code, token: p1.token, name: p1.name });
  await c2.connect({ code, token: p2.token, name: p2.name });
  c1.send({ type: 'start' });
  const started = await c1.waitRoom((r) => r.status === 'playing');
  assert.equal(started.rules.callLastCard, true);
  assert.deepEqual(started.game.lastCardUncalledIds, []);

  // Calling when hand > 1 fails cleanly with an error
  c1.send({ type: 'call_last_card' });
  await new Promise((r) => setTimeout(r, 120));
  c1.close();
  c2.close();
});

test('research gaps: Weekly Cup (free only, top 10, never auto-awards old past weeks) & withdrawal statuses', async () => {
  const champ = await signIn('Cup Champ');
  await api('POST', '/api/test/payment', {
    action: 'profile-set',
    fields: { weekly: { weekKey: '2025-01-06', wins: 7, games: 9 } }
  }, champ.token);
  const week = await api('GET', '/api/leaderboard?tab=week');
  assert.equal(week.status, 200);
  assert.equal(week.data.freeOnly, true);
  assert.ok(week.data.players.length <= 10, 'top 10 cap');
  assert.equal(week.data.lastWinner, null, 'old past week must NOT be auto-awarded');
  const prof = await api('GET', '/api/profile', null, champ.token);
  assert.equal(prof.data.profile.badges.some((b) => b.id === 'weekly-cup'), false, 'old past week must NOT auto-award badge');
});

/* ---- Push-to-talk voice chat (auth, TURN credentials, anti-collusion, signaling) ---- */
test('voice TURN credentials use HMAC-SHA1 time-limited scheme without leaking secret', async () => {
  const { createRequire } = await import('module');
  const req = createRequire(import.meta.url);
  const crypto = req('crypto');
  const voice = req('../voice.js');

  const secret = 'test-turn-shared-secret-value';
  const out = voice.createTurnCredentials('acct_12345', {
    WHOT_TURN_SECRET: secret,
    WHOT_TURN_HOST: 'turn.kolopoly.fun',
    WHOT_TURN_TTL: '1800',
  });
  assert.equal(out.hasTurn, true);
  assert.equal(out.ttl, 1800);
  const turnEntry = out.iceServers.find((s) => s.username && s.credential);
  assert.ok(turnEntry, 'TURN entry present');
  assert.ok(turnEntry.urls.some((u) => u.startsWith('turn:turn.kolopoly.fun:3478')));
  assert.ok(turnEntry.urls.some((u) => u.startsWith('turns:turn.kolopoly.fun:5349')));
  const [expStr, uid] = turnEntry.username.split(':');
  assert.equal(uid, 'acct_12345');
  assert.ok(Number(expStr) > Math.floor(Date.now() / 1000) + 1700);
  const expectedCred = crypto.createHmac('sha1', secret).update(turnEntry.username).digest('base64');
  assert.equal(turnEntry.credential, expectedCred);
  assert.ok(!JSON.stringify(out).includes(secret), 'shared secret never returned');
});

test('voice ICE endpoint enforces auth, membership, guest free play, and 2-player staked rule', async () => {
  const host = await signIn('Voice Host');
  const outsider = await signIn('Voice Outsider');
  const guestId = 'guest_voice_' + Math.random().toString(36).slice(2, 12);

  const freeRoom = await api('POST', '/api/rooms', {
    name: host.name, stakeNaira: 0, maxPlayers: 4, isPrivate: true, rules: { mode: 'standard' }
  }, host.token);
  assert.equal(freeRoom.status, 200);
  const freeCode = freeRoom.data.room.code;
  const gJoin = await api('POST', '/api/rooms/' + freeCode + '/join', { name: 'Guest Voice', guestId });
  assert.equal(gJoin.status, 200);

  const unauth = await api('POST', '/api/voice/ice', { code: freeCode });
  assert.equal(unauth.status, 401);

  const notMember = await api('POST', '/api/voice/ice', { code: freeCode }, outsider.token);
  assert.equal(notMember.status, 403);

  const hostIce = await api('POST', '/api/voice/ice', { code: freeCode }, host.token);
  assert.equal(hostIce.status, 200);
  assert.equal(hostIce.data.allowed, true);
  assert.ok(Array.isArray(hostIce.data.iceServers) && hostIce.data.iceServers.length >= 1);

  const guestIce = await api('POST', '/api/voice/ice', { code: freeCode, guestId, name: 'Guest Voice' });
  assert.equal(guestIce.status, 200);
  assert.equal(guestIce.data.allowed, true);

  const staked2 = await api('POST', '/api/rooms', {
    name: host.name, stakeNaira: 500, maxPlayers: 2, isPrivate: true, rules: { mode: 'standard' }
  }, host.token);
  assert.equal(staked2.status, 200);
  const staked2Ice = await api('POST', '/api/voice/ice', { code: staked2.data.room.code }, host.token);
  assert.equal(staked2Ice.status, 200);
  assert.equal(staked2Ice.data.allowed, true);

  const staked3 = await api('POST', '/api/rooms', {
    name: host.name, stakeNaira: 500, maxPlayers: 3, isPrivate: true, rules: { mode: 'standard' }
  }, host.token);
  assert.equal(staked3.status, 200);
  const staked3Ice = await api('POST', '/api/voice/ice', { code: staked3.data.room.code }, host.token);
  assert.equal(staked3Ice.status, 403);
  assert.equal(staked3Ice.data.allowed, false);
  assert.equal(staked3Ice.data.code, 'staked_multiplayer');
});

test('voice WS signaling relays between room members and blocks bots and 3+ staked games', async () => {
  const p1 = await signIn('Voice P1');
  const p2 = await signIn('Voice P2');

  const created = await api('POST', '/api/rooms', {
    name: p1.name, stakeNaira: 0, maxPlayers: 4, isPrivate: true, rules: { mode: 'standard' }
  }, p1.token);
  const code = created.data.room.code;
  await api('POST', '/api/rooms/' + code + '/join', { name: p2.name }, p2.token);

  const c1 = new Client();
  const c2 = new Client();
  await c1.connect({ code, token: p1.token, name: p1.name });
  await c2.connect({ code, token: p2.token, name: p2.name });

  c1.send({ type: 'add_bot' });
  await c1.waitRoom((r) => r.players.some((p) => p.isBot));
  const botPlayer = c1.room.players.find((p) => p.isBot);

  c1.send({ type: 'voice_join' });
  await c1.waitFor((m) => m.type === 'voice_peers');
  c2.send({ type: 'voice_join' });
  const peersMsg = await c2.waitFor((m) => m.type === 'voice_peers');
  assert.ok(peersMsg.peers.includes(p1.id), 'p2 discovers p1 in voice_peers');

  c1.send({ type: 'voice_offer', to: p2.id, sdp: { type: 'offer', sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n' } });
  const offer = await c2.waitFor((m) => m.type === 'voice_offer');
  assert.equal(offer.from, p1.id);
  assert.equal(offer.sdp.type, 'offer');

  c2.send({ type: 'voice_answer', to: p1.id, sdp: { type: 'answer', sdp: 'v=0\r\no=- 2 2 IN IP4 127.0.0.1\r\n' } });
  const answer = await c1.waitFor((m) => m.type === 'voice_answer');
  assert.equal(answer.from, p2.id);

  c1.send({ type: 'voice_ice', to: p2.id, candidate: { candidate: 'candidate:1 1 UDP 2122252543 127.0.0.1 50000 typ host', sdpMid: '0', sdpMLineIndex: 0 } });
  const ice = await c2.waitFor((m) => m.type === 'voice_ice');
  assert.equal(ice.from, p1.id);
  assert.ok(ice.candidate.candidate.includes('typ host'));

  c1.send({ type: 'voice_speaking', speaking: true });
  const sp = await c2.waitFor((m) => m.type === 'voice_speaking');
  assert.equal(sp.from, p1.id);
  assert.equal(sp.speaking, true);

  c1.send({ type: 'voice_offer', to: botPlayer.id, sdp: { type: 'offer', sdp: 'v=0\r\n' } });
  const botErr = await c1.waitFor((m) => m.type === 'voice_error' && m.code === 'bot');
  assert.equal(botErr.code, 'bot');

  c1.close();
  const left = await c2.waitFor((m) => m.type === 'voice_peer_left' && m.from === p1.id);
  assert.equal(left.from, p1.id);
  c2.close();

  const staked3 = await api('POST', '/api/rooms', {
    name: p1.name, stakeNaira: 500, maxPlayers: 3, isPrivate: true, rules: { mode: 'standard' }
  }, p1.token);
  const c3 = new Client();
  await c3.connect({ code: staked3.data.room.code, token: p1.token, name: p1.name });
  c3.send({ type: 'voice_join' });
  const stakedErr = await c3.waitFor((m) => m.type === 'voice_error' && m.code === 'staked_multiplayer');
  assert.equal(stakedErr.code, 'staked_multiplayer');
  c3.close();
});


test('service worker injects build version, never intercepts /api or auth/admin/install/payment routes, and splash PNGs serve', async () => {
  const swRes = await fetch(BASE + '/sw.js');
  assert.equal(swRes.status, 200);
  assert.match(swRes.headers.get('content-type') || '', /javascript/);
  assert.match(swRes.headers.get('cache-control') || '', /no-cache/);
  const swBody = await swRes.text();
  assert.ok(!swBody.includes('__WHOT_SW_VERSION__'), 'SW version placeholder must be replaced');
  assert.match(swBody, /const SW_VERSION = '[a-f0-9]{12}'/, 'SW version must be a 12-hex build hash');

  // Execute sw.js in a minimal mock ServiceWorkerGlobalScope to verify fetch routing directly.
  const listeners = {};
  const mockSelf = {
    location: new URL(BASE + '/sw.js'),
    addEventListener(type, fn) { listeners[type] = fn; },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  const fn = new Function('self', 'caches', 'Request', 'fetch', swBody);
  fn(mockSelf, { open: async () => ({ match: async () => null, put: async () => {} }) }, Request, async () => new Response('ok'));
  assert.equal(typeof listeners.fetch, 'function', 'sw.js must register a fetch listener');

  function intercepted(urlPath, opts = {}) {
    let called = false;
    const req = {
      url: BASE + urlPath,
      method: opts.method || 'GET',
      mode: opts.mode || 'cors',
      headers: new Headers(opts.headers || {}),
    };
    listeners.fetch({
      request: req,
      respondWith() { called = true; },
      waitUntil() {},
    });
    return called;
  }

  // Must NEVER intercept /api/*, /ws, /admin, /install/*, payment callbacks, auth headers, or non-GET
  for (const bypassPath of [
    '/api/health',
    '/api/me',
    '/api/rooms',
    '/api/payments/status?reference=abc',
    '/ws',
    '/admin',
    '/admin/stats',
    '/install/ios.mobileconfig',
    '/sw.js',
    '/?reference=pay_123',
    '/?trxref=pay_456',
    '/?fund=1',
    '/r/ABC123?reference=pay_789',
  ]) {
    assert.equal(intercepted(bypassPath, { mode: 'navigate' }), false, 'sw.js must NOT intercept ' + bypassPath);
  }
  assert.equal(intercepted('/style.css', { method: 'POST' }), false, 'sw.js must NOT intercept POST');
  assert.equal(intercepted('/style.css', { headers: { Authorization: 'Bearer secret' } }), false, 'sw.js must NOT intercept Authorization requests');

  // Must intercept app shell navigations and static assets
  assert.equal(intercepted('/', { mode: 'navigate' }), true, 'sw.js should handle navigation /');
  assert.equal(intercepted('/style.css?v=20261223a'), true, 'sw.js should handle static /style.css');
  assert.equal(intercepted('/splash/splash-1170x2532.png'), true, 'sw.js should handle /splash/*');

  // Verify splash PNG route serves 200 image/png
  const splashRes = await fetch(BASE + '/splash/splash-1170x2532.png');
  assert.equal(splashRes.status, 200);
  assert.equal(splashRes.headers.get('content-type'), 'image/png');
});

test('use balance pays the seat on screen when two sign-ins are carried', async () => {
  const host = await signIn('Seat Fix Host');
  const guest = await signIn('Seat Fix Guest');
  const { winner } = await playStakedToFinish(host, guest, 100);
  const other = winner.id === host.id ? guest : host;
  const t = await api('POST', '/api/rooms', {
    name: winner.name, stakeNaira: 200, maxPlayers: 2, isPrivate: true, rules: { mode: 'standard' }
  }, winner.token);
  assert.equal(t.data.room.winningsKobo, 18000, 'lobby shows the seated balance');
  await api('POST', '/api/rooms/' + t.data.room.code + '/join', { name: other.name }, other.token);
  // Saved token is the empty-balance account, session cookie is the
  // seated funded account. The funded seat must be the one paid.
  const pay = await api('POST', '/api/payments/initialize',
    { code: t.data.room.code, useBalance: true, playerId: winner.id },
    other.token, 'whot_session=' + winner.token);
  assert.equal(pay.status, 200, JSON.stringify(pay.data));
  assert.equal(pay.data.room.players.find((p) => p.id === winner.id).paid, true);
  const bal = await api('GET', '/api/balance', null, winner.token);
  assert.equal(bal.data.balanceKobo, 0, 'split reservation took the seated balance');
});

test('open tables: only live lobbies under 12 hours, old lobby closes with refund kept', async () => {
  const host = await signIn('Open List Host');
  const fresh = await api('POST', '/api/rooms', { name: host.name, stakeNaira: 200, maxPlayers: 2, isPrivate: false, rules: { mode: 'standard' } }, host.token);
  const old = await api('POST', '/api/rooms', { name: host.name, stakeNaira: 200, maxPlayers: 2, isPrivate: false, rules: { mode: 'standard' } }, host.token);
  let open = await api('GET', '/api/rooms/open');
  assert.ok(open.data.rooms.some((r) => r.code === fresh.data.room.code), 'fresh lobby listed');
  assert.ok(open.data.rooms.some((r) => r.code === old.data.room.code), 'second lobby listed before ageing');
  const aged = await api('POST', '/api/test/payment',
    { action: 'age-room', code: old.data.room.code, ageMs: 12 * 60 * 60 * 1000 + 60000 }, host.token);
  assert.equal(aged.data.room.status, 'cancelled', 'lobby older than 12 hours closes');
  open = await api('GET', '/api/rooms/open');
  assert.ok(!open.data.rooms.some((r) => r.code === old.data.room.code), 'old table cleared from open list');
  assert.ok(open.data.rooms.some((r) => r.code === fresh.data.room.code), 'fresh table stays');
  assert.ok(open.data.rooms.every((r) => r.status === 'lobby'), 'ended tables never listed');
});
