// KOLOPOLY sign-up credit tests. The free ₦200 for a new account,
// claimed once per account from a capped pot, granted into the
// play-credit book. From there the existing roads carry it: the Pay
// button spends it on a Lagos seat with no Paystack charge, a seat
// whose game never starts returns it as credit (never a cash
// refund), and a game won with it settles the full real prize.
// The pot is shrunk by env (KP_SIGNUP_POOL_NAIRA=400, two claims) so
// the empty-pot road is provable. Paystack is a local stub.
// Run: node test-signup-claim.mjs
import WebSocket from 'ws';
import { spawn } from 'child_process';
import http from 'http';
import crypto from 'crypto';
import fs from 'fs';

const PORT = 4237;
const STUB_PORT = 4241;
const BASE = 'ws://127.0.0.1:' + PORT;
const HTTP = 'http://127.0.0.1:' + PORT;
const TOKEN = 'signup-claim-test-token';
const STUB_SECRET = '<redacted>';
const FILES = {
  retention: '/tmp/kolopoly-retention-' + PORT + '.json',
  competition: '/tmp/kolopoly-competition-' + PORT + '.json',
  prizes: '/tmp/kolopoly-prizes-' + PORT + '.json',
  payments: '/tmp/kolopoly-payments-' + PORT + '.json',
  playCredit: '/tmp/kolopoly-playcredit-' + PORT + '.json'
};
for (const f of Object.values(FILES)) { try { fs.unlinkSync(f); } catch (e) { /* first run */ } }

let checks = 0;
let failures = 0;
function check(name, cond, extra) {
  checks += 1;
  if (cond) console.log('  ok ' + checks + ' - ' + name);
  else { failures += 1; console.log('  FAIL ' + checks + ' - ' + name + (extra ? ' :: ' + extra : '')); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const stubPaid = new Set();
const stub = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    if (req.url === '/transaction/initialize') {
      const b = JSON.parse(body || '{}');
      res.end(JSON.stringify({ status: true, data: { authorization_url: 'http://127.0.0.1:' + STUB_PORT + '/pay/' + b.reference, access_code: 'stub', reference: b.reference } }));
      return;
    }
    const m = /^\/transaction\/verify\/(.+)$/.exec(req.url || '');
    if (m) {
      const ref = decodeURIComponent(m[1]);
      res.end(JSON.stringify({ status: true, data: { status: stubPaid.has(ref) ? 'success' : 'failed', amount: 20000, reference: ref } }));
      return;
    }
    res.statusCode = 404; res.end('{}');
  });
});
await new Promise((r) => stub.listen(STUB_PORT, '127.0.0.1', r));

const server = spawn(process.execPath, ['server.js'], {
  cwd: new URL('.', import.meta.url).pathname,
  env: {
    ...process.env, PORT: String(PORT), KP_TEST: '1', KP_ADMIN_TOKEN: TOKEN, KP_PAYMENTS: 'paystack',
    PAYSTACK_SECRET_KEY: STUB_SECRET, PAYSTACK_API_BASE: 'http://127.0.0.1:' + STUB_PORT,
    KP_AUTH_SECRET: 'signup-claim-suite-secret', KP_SWEEP_INTERVAL_MS: '400', KP_SWEEP_AGE_MS: '800',
    KP_SIGNUP_POOL_NAIRA: '400',
    KP_RETENTION_FILE: FILES.retention, KP_COMPETITION_FILE: FILES.competition,
    KP_PRIZES_FILE: FILES.prizes, KP_PAYMENTS_FILE: FILES.payments, KP_PLAY_CREDIT_FILE: FILES.playCredit
  },
  stdio: ['ignore', 'pipe', 'pipe']
});
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d; });
server.stderr.on('data', (d) => { serverLog += d; });
await new Promise((res) => server.stdout.on('data', (d) => { if (String(d).includes('listening')) res(); }));

class Client {
  constructor(name) { this.name = name; this.state = null; this.playerId = null; this.errors = []; }
  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(BASE);
      this.ws.on('open', resolve);
      this.ws.on('error', reject);
      this.ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'joined') { this.playerId = msg.playerId; this.code = msg.code; }
        if (msg.type === 'state') this.state = msg.room;
        if (msg.type === 'error') this.errors.push(msg.message);
      });
    });
  }
  send(type, obj) { this.ws.send(JSON.stringify(Object.assign({ type }, obj || {}))); }
  async waitFor(pred, label, ms) {
    const end = Date.now() + (ms || 9000);
    while (Date.now() < end) {
      if (this.state && pred(this.state)) return this.state;
      await sleep(60);
    }
    throw new Error('timeout waiting for: ' + label + ' (client ' + this.name + ')');
  }
  close() { try { this.ws.close(); } catch (e) { /* gone */ } }
}

async function signIn(email) {
  const r = await fetch(HTTP + '/api/auth/request', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) });
  const rb = await r.json();
  const v = await fetch(HTTP + '/api/auth/verify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, code: rb.devCode }) });
  return (await v.json());
}
async function creditStatus(token) {
  const res = await fetch(HTTP + '/api/credit', { headers: token ? { Authorization: 'Bearer ' + token } : {} });
  return { status: res.status, body: await res.json() };
}
async function claimCredit(token) {
  const res = await fetch(HTTP + '/api/credit/claim', { method: 'POST', headers: { Authorization: 'Bearer ' + token } });
  return { status: res.status, body: await res.json() };
}
async function profile(token) {
  const res = await fetch(HTTP + '/api/profile', { headers: { Authorization: 'Bearer ' + token } });
  return (await res.json());
}
async function initialize(token, roomCode) {
  const res = await fetch(HTTP + '/api/payments/initialize', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ roomCode }) });
  return { status: res.status, body: await res.json() };
}
async function paymentStatus(reference) {
  const res = await fetch(HTTP + '/api/payments/status?reference=' + encodeURIComponent(reference));
  return { status: res.status, body: await res.json() };
}
async function prizes() {
  const res = await fetch(HTTP + '/ops/prizes', { headers: { Authorization: 'Bearer ' + TOKEN } });
  return { status: res.status, body: await res.json() };
}

try {
  const ada = await signIn('ada@claim.example');
  const bola = await signIn('bola@claim.example');
  const caro = await signIn('caro@claim.example');
  check('three accounts signed in', !!(ada.token && bola.token && caro.token));

  console.log('S1: the claim is one per account, from the one pot');
  {
    const anon = await creditStatus('');
    check('credit status refuses a stranger', anon.status === 401, JSON.stringify(anon));
    const before = await creditStatus(ada.token);
    check('a new account starts unclaimed, the test pot reads ₦400', before.body.claimed === false && before.body.amount === 200 && before.body.poolRemaining === 400 && before.body.open === true, JSON.stringify(before.body));
    const claimed = await claimCredit(ada.token);
    check('the claim lands in the play-credit book', claimed.status === 200 && claimed.body.claimed === true && claimed.body.balanceKobo === 20000, JSON.stringify(claimed.body));
    check('the pot drops by exactly one claim', claimed.body.poolRemaining === 200, JSON.stringify(claimed.body));
    const prof = await profile(ada.token);
    check('the profile wallet shows the ₦200 credit', prof.creditKobo === 20000 && prof.signupCredit && prof.signupCredit.claimed === true, JSON.stringify({ creditKobo: prof.creditKobo, sc: prof.signupCredit }));
    const again = await claimCredit(ada.token);
    check('a second claim is refused', again.status === 400 && again.body.error === 'claimed', JSON.stringify(again.body));
    const bClaim = await claimCredit(bola.token);
    check('the second account takes the last of the test pot', bClaim.status === 200 && bClaim.body.poolRemaining === 0, JSON.stringify(bClaim.body));
    const cClaim = await claimCredit(caro.token);
    check('the third account meets an empty pot', cClaim.status === 400 && cClaim.body.error === 'pool', JSON.stringify(cClaim.body));
    const book = JSON.parse(fs.readFileSync(FILES.playCredit, 'utf8'));
    const adaRow = book.accounts[ada.accountId];
    check('the book carries the claim as a signup grant', !!adaRow && adaRow.entries.some((e) => e.id === 'signup:' + ada.accountId && e.kobo === 20000), JSON.stringify(adaRow));
  }

  console.log('S2: the Pay button spends the claim, and a win settles the real prize');
  {
    const host = new Client('Ada');
    await host.connect();
    host.send('create_room', { name: 'Ada', token: 'danfo', mode: 'online', cityId: 'lagos', authToken: ada.token, settings: { gameMode: 'classic' } });
    await host.waitFor((s) => s.status === 'lobby', 'claim lobby');
    const code = host.state.code;
    const guest = new Client('Caro');
    await guest.connect();
    guest.send('join_room', { code, name: 'Caro', token: 'keke', authToken: caro.token });
    await guest.waitFor((s) => s.players.length === 2, 'claim guest joined');

    const initA = await initialize(ada.token, code);
    check('the credit covers the seat, no Paystack charge', initA.status === 200 && initA.body.credited === true && initA.body.balanceKobo === 0, JSON.stringify(initA.body));
    await host.waitFor((s) => s.players.find((p) => p.id === host.playerId).paidSeat === true, 'credit seat paid');
    check('the credit seat reads paid', true);

    const initC = await initialize(caro.token, code);
    check('the account with no credit goes to Paystack', initC.status === 200 && !!initC.body.authorizationUrl, JSON.stringify(initC.body));
    stubPaid.add(initC.body.reference);
    const settled = await paymentStatus(initC.body.reference);
    check('the cash seat settles by verify', settled.body.status === 'paid', JSON.stringify(settled.body));
    await host.waitFor((s) => s.paid && s.paid.allPaid === true, 'claim table all paid');

    host.send('start_game', {});
    await host.waitFor((s) => s.status === 'playing', 'claim game started');
    guest.send('resign', {});
    await host.waitFor((s) => s.status === 'ended' && !!s.prize, 'claim game settled');
    check('the prize is the full Lagos prize', host.state.prize.pot === 400 && host.state.prize.winner === 360 && host.state.prize.house === 40, JSON.stringify(host.state.prize));
    const led = await prizes();
    const prizeEntry = led.body.entries.find((e) => e.kind === 'prize' && e.roomCode === code);
    check('the ledger prize belongs to the credit player', !!prizeEntry && prizeEntry.amount === 360 && prizeEntry.accountId === ada.accountId, JSON.stringify(prizeEntry));
    const prof = await profile(ada.token);
    check('after the game the credit is spent, the claim stays claimed', prof.creditKobo === 0 && prof.signupCredit.claimed === true, JSON.stringify({ creditKobo: prof.creditKobo }));
    host.close(); guest.close();
  }

  console.log('S3: a credit seat whose game never starts gets the credit back, never cash');
  {
    const host = new Client('Bola');
    await host.connect();
    host.send('create_room', { name: 'Bola', token: 'danfo', mode: 'online', cityId: 'lagos', authToken: bola.token, settings: { gameMode: 'classic' } });
    await host.waitFor((s) => s.status === 'lobby', 'refund lobby');
    const code = host.state.code;
    const guest = new Client('Ada');
    await guest.connect();
    guest.send('join_room', { code, name: 'Ada', token: 'keke', authToken: ada.token });
    await guest.waitFor((s) => s.players.length === 2, 'refund guest joined');

    const initB = await initialize(bola.token, code);
    check('the second claim spends the same way', initB.status === 200 && initB.body.credited === true, JSON.stringify(initB.body));
    const initA = await initialize(ada.token, code);
    stubPaid.add(initA.body.reference);
    await paymentStatus(initA.body.reference);
    await host.waitFor((s) => s.paid && s.paid.allPaid === true, 'refund table all paid');

    host.send('leave', {});
    await sleep(250);
    guest.send('leave', {});
    await sleep(400);
    const led = await prizes();
    const refunds = led.body.entries.filter((e) => e.kind === 'refund-due' && e.roomCode === code);
    check('only the cash seat gets a refund-due entry', refunds.length === 1 && refunds[0].amount === 200 && refunds[0].accountId === ada.accountId, JSON.stringify(refunds));
    const prof = await profile(bola.token);
    check('the credit came back to its account in the book', prof.creditKobo === 20000, JSON.stringify({ creditKobo: prof.creditKobo }));
    host.close(); guest.close();
  }
} finally {
  server.kill();
  stub.close();
}

console.log('---');
console.log('checks: ' + checks + ', failures: ' + failures);
if (failures) { console.log(serverLog.slice(-1500)); process.exit(1); }
