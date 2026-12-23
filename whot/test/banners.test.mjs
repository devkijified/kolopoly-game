import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = 4583;
const BASE = 'http://127.0.0.1:' + PORT;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'whot-banners-test-'));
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
      KP_AUTH_SECRET: 'whot-banners-test-secret',
      KP_ADMIN_TOKEN: 'whot-banners-test-token',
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
  const unlock = await api('POST', '/api/admin/unlock', { token: 'whot-banners-test-token' });
  assert.equal(unlock.status, 200, 'admin unlock should succeed: ' + log);
  adminCookie = unlock.setCookie.split(';')[0];
});

after(() => {
  if (child) child.kill('SIGTERM');
  fs.rmSync(dataDir, { recursive: true, force: true });
});

async function api(method, route, body, { cookie, origin } = {}) {
  const headers = {};
  if (body != null) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  if (origin) headers.Origin = origin;
  const res = await fetch(BASE + route, {
    method,
    headers,
    body: body != null ? JSON.stringify(body) : undefined
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json, setCookie: res.headers.get('set-cookie') || '' };
}

test('default seed returns only the Weekly Cup auto-banner using real cup settings', async () => {
  const res = await api('GET', '/api/banners');
  assert.equal(res.status, 200);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.banners.length, 1, 'should seed only the Weekly Cup banner');
  const cup = res.json.banners[0];
  assert.equal(cup.id, 'auto-weekly-cup');
  assert.equal(cup.auto, true);
  assert.equal(cup.title, 'Weekly Cup');
  assert.equal(cup.buttonText, 'See the table');
  assert.equal(cup.destination, 'cup');
  assert.match(cup.line, /badge/i, 'should not invent cash prizes when rewards are off');
  assert.doesNotMatch(cup.line, /₦/, 'no ₦ prize when rewards are off');

  // Enable real rewards on Weekly Cup and verify banner reflects real prize pool
  const cupUpdate = await api('PUT', '/api/admin/cup', {
    enabled: true,
    name: 'Lagos Whot Cup',
    window: { startDay: 1 },
    placesShown: 10,
    qualifyingGames: 'free',
    rewards: { enabled: true, place1Kobo: 500000, place2Kobo: 300000, place3Kobo: 200000 }
  }, { cookie: adminCookie });
  assert.equal(cupUpdate.status, 200);

  const res2 = await api('GET', '/api/banners');
  assert.equal(res2.json.banners.length, 1);
  assert.equal(res2.json.banners[0].title, 'Lagos Whot Cup');
  assert.match(res2.json.banners[0].line, /₦10,000/);
  assert.equal(res2.json.banners[0].highlight, '₦10,000');

  // Hide Weekly Cup banner via admin toggle
  const hideRes = await api('PUT', '/api/admin/banners/settings', { showWeeklyCup: false }, { cookie: adminCookie });
  assert.equal(hideRes.status, 200);
  const res3 = await api('GET', '/api/banners');
  assert.equal(res3.json.banners.length, 0);

  // Restore toggle
  await api('PUT', '/api/admin/banners/settings', { showWeeklyCup: true }, { cookie: adminCookie });
});

test('admin banner routes enforce auth and CSRF same-origin', async () => {
  const unauthGet = await api('GET', '/api/admin/banners');
  assert.equal(unauthGet.status, 401);

  const unauthPost = await api('POST', '/api/admin/banners', {
    title: 'Test', line: 'Line', buttonText: 'Go', destination: 'cup'
  });
  assert.equal(unauthPost.status, 401);

  const evilOrigin = await api('POST', '/api/admin/banners', {
    title: 'Test', line: 'Line', buttonText: 'Go', destination: 'cup'
  }, { cookie: adminCookie, origin: 'https://evil.example' });
  assert.equal(evilOrigin.status, 403);
  assert.equal(evilOrigin.json.error, 'origin');
});

test('validation rejects overly long text, unsafe destinations, and invalid windows', async () => {
  const longTitle = await api('POST', '/api/admin/banners', {
    title: 'A'.repeat(41), line: 'Short line', buttonText: 'Go', destination: 'cup'
  }, { cookie: adminCookie });
  assert.equal(longTitle.status, 400);

  const longLine = await api('POST', '/api/admin/banners', {
    title: 'Valid title', line: 'B'.repeat(71), buttonText: 'Go', destination: 'cup'
  }, { cookie: adminCookie });
  assert.equal(longLine.status, 400);

  const longBtn = await api('POST', '/api/admin/banners', {
    title: 'Valid title', line: 'Valid line', buttonText: 'C'.repeat(19), destination: 'cup'
  }, { cookie: adminCookie });
  assert.equal(longBtn.status, 400);

  const jsDest = await api('POST', '/api/admin/banners', {
    title: 'Valid title', line: 'Valid line', buttonText: 'Go', destination: 'javascript:alert(1)'
  }, { cookie: adminCookie });
  assert.equal(jsDest.status, 400);

  const dataDest = await api('POST', '/api/admin/banners', {
    title: 'Valid title', line: 'Valid line', buttonText: 'Go', destination: 'data:text/html,hi'
  }, { cookie: adminCookie });
  assert.equal(dataDest.status, 400);

  const badWindow = await api('POST', '/api/admin/banners', {
    title: 'Valid title', line: 'Valid line', buttonText: 'Go', destination: 'cup',
    startAt: '2026-12-25T10:00', endAt: '2026-12-24T10:00'
  }, { cookie: adminCookie });
  assert.equal(badWindow.status, 400);
});

test('public API filters by window and enabled flag, and CRUD + reorder + audit work', async () => {
  // Hide cup banner so we test campaign banners cleanly
  await api('PUT', '/api/admin/banners/settings', { showWeeklyCup: false }, { cookie: adminCookie });

  const now = Date.now();
  const active1 = await api('POST', '/api/admin/banners', {
    title: 'Weekend Top-Up Bonus',
    line: 'Fund your wallet and jump into ₦500 tables.',
    highlight: '₦500',
    buttonText: 'Top up',
    destination: 'topup',
    illustration: 'coins',
    accent: 'gold',
    startAt: now - 3600_000,
    endAt: now + 3600_000,
    enabled: true
  }, { cookie: adminCookie });
  assert.equal(active1.status, 201);

  const active2 = await api('POST', '/api/admin/banners', {
    title: 'Quick Match Night',
    line: 'Fast 2-player tables are filling up now.',
    highlight: '2-player',
    buttonText: 'Play now',
    destination: 'quick-match',
    illustration: 'bolt',
    accent: 'cream',
    enabled: true
  }, { cookie: adminCookie });
  assert.equal(active2.status, 201);

  // Scheduled (future)
  const scheduled = await api('POST', '/api/admin/banners', {
    title: 'Future Event',
    line: 'Starts tomorrow.',
    buttonText: 'Soon',
    destination: 'cup',
    startAt: now + 86_400_000,
    endAt: now + 172_800_000,
    enabled: true
  }, { cookie: adminCookie });
  assert.equal(scheduled.status, 201);

  // Expired (past)
  const expired = await api('POST', '/api/admin/banners', {
    title: 'Old Event',
    line: 'Ended yesterday.',
    buttonText: 'Done',
    destination: 'cup',
    startAt: now - 172_800_000,
    endAt: now - 86_400_000,
    enabled: true
  }, { cookie: adminCookie });
  assert.equal(expired.status, 201);

  // Turned off
  const off = await api('POST', '/api/admin/banners', {
    title: 'Disabled Banner',
    line: 'Should not show.',
    buttonText: 'Hidden',
    destination: 'wallet',
    enabled: false
  }, { cookie: adminCookie });
  assert.equal(off.status, 201);

  const pub1 = await api('GET', '/api/banners');
  assert.equal(pub1.json.banners.length, 2);
  assert.equal(pub1.json.banners[0].id, active1.json.banner.id);
  assert.equal(pub1.json.banners[1].id, active2.json.banner.id);

  // Reorder: move active2 up
  const move = await api('POST', '/api/admin/banners/' + active2.json.banner.id + '/move', { direction: 'up' }, { cookie: adminCookie });
  assert.equal(move.status, 200);
  const pub2 = await api('GET', '/api/banners');
  assert.equal(pub2.json.banners[0].id, active2.json.banner.id);
  assert.equal(pub2.json.banners[1].id, active1.json.banner.id);

  // Update active2
  const upd = await api('PUT', '/api/admin/banners/' + active2.json.banner.id, {
    title: 'Updated Night',
    line: 'Join table KOLO7 right now.',
    highlight: 'KOLO7',
    buttonText: 'Join table',
    destination: 'table:kolo7',
    illustration: 'cards',
    accent: 'felt',
    enabled: true
  }, { cookie: adminCookie });
  assert.equal(upd.status, 200);
  assert.equal(upd.json.banner.destination, 'table:KOLO7');

  // Delete active1
  const del = await api('DELETE', '/api/admin/banners/' + active1.json.banner.id, null, { cookie: adminCookie });
  assert.equal(del.status, 200);
  const pub3 = await api('GET', '/api/banners');
  assert.equal(pub3.json.banners.length, 1);
  assert.equal(pub3.json.banners[0].title, 'Updated Night');

  // Verify banners.json persisted on disk
  const raw = JSON.parse(fs.readFileSync(path.join(dataDir, 'banners.json'), 'utf8'));
  assert.equal(raw.showWeeklyCup, false);
  assert.ok(raw.banners.some((b) => b.title === 'Updated Night'));

  // Verify audit log captured banner actions
  const auditRes = await api('GET', '/api/admin/audit?limit=50', null, { cookie: adminCookie });
  const actions = auditRes.json.entries.map((e) => e.action);
  assert.ok(actions.includes('banner.create'));
  assert.ok(actions.includes('banner.reorder'));
  assert.ok(actions.includes('banner.update'));
  assert.ok(actions.includes('banner.delete'));
});

test('image upload validates magic bytes and serves safely', async () => {
  // Reject SVG / non-image
  const badRes = await fetch(BASE + '/api/admin/banners/upload', {
    method: 'POST',
    headers: { Cookie: adminCookie, 'x-file-name': 'xss.svg' },
    body: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
  });
  assert.equal(badRes.status, 400);

  // Minimal valid 1x1 PNG
  const pngBytes = Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
    'hex'
  );
  const okRes = await fetch(BASE + '/api/admin/banners/upload', {
    method: 'POST',
    headers: { Cookie: adminCookie, 'x-file-name': 'badge.png' },
    body: pngBytes
  });
  assert.equal(okRes.status, 200);
  const okJson = await okRes.json();
  assert.match(okJson.url, /^\/banner-assets\/[a-f0-9]{32}\.png$/);

  const assetRes = await fetch(BASE + okJson.url);
  assert.equal(assetRes.status, 200);
  assert.equal(assetRes.headers.get('content-type'), 'image/png');
  assert.equal(assetRes.headers.get('x-content-type-options'), 'nosniff');
});
