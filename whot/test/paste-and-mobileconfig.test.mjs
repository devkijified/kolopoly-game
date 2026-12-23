import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { parseJoinCode, isValidTableCode } = require('../code-parse');
const { buildMobileconfigXml, PROFILE_UUID, WEBCLIP_UUID } = require('../mobileconfig');

test('parseJoinCode accepts valid 6-char table codes and whot.kolopoly.fun/r/ links', () => {
  assert.equal(parseJoinCode('8456YB'), '8456YB');
  assert.equal(parseJoinCode('  8456yb \n'), '8456YB');
  assert.equal(parseJoinCode('https://whot.kolopoly.fun/r/8456YB'), '8456YB');
  assert.equal(parseJoinCode('http://whot.kolopoly.fun/r/8456yb?utm=wa#top'), '8456YB');
  assert.equal(parseJoinCode('whot.kolopoly.fun/r/ABCDEF/'), 'ABCDEF');
  assert.equal(parseJoinCode('Come play Whot: https://whot.kolopoly.fun/r/2345GH!'), '2345GH');
  assert.equal(isValidTableCode('8456YB'), true);
});

test('parseJoinCode rejects empty, wrong length, invalid alphabet chars, and other URLs', () => {
  assert.equal(parseJoinCode(''), null);
  assert.equal(parseJoinCode('   '), null);
  assert.equal(parseJoinCode(null), null);
  assert.equal(parseJoinCode('8456Y'), null);
  assert.equal(parseJoinCode('8456YBA'), null);
  // I, L, O, 0, 1 are excluded from the server alphabet
  assert.equal(parseJoinCode('8456I0'), null);
  assert.equal(parseJoinCode('8456L1'), null);
  assert.equal(parseJoinCode('8456OB'), null);
  assert.equal(parseJoinCode('https://whot.kolopoly.fun/r/8456O1'), null);
  assert.equal(parseJoinCode('https://example.com/r/8456YB'), null);
  assert.equal(parseJoinCode('Just some random clipboard text'), null);
});

test('buildMobileconfigXml produces expected Web Clip plist fields', () => {
  const xml = buildMobileconfigXml({ publicUrl: 'https://whot.kolopoly.fun' });
  assert.match(xml, /<key>Label<\/key>\s*<string>Whot<\/string>/);
  assert.match(xml, /<key>URL<\/key>\s*<string>https:\/\/whot\.kolopoly\.fun\/\?src=profile<\/string>/);
  assert.match(xml, /<key>FullScreen<\/key>\s*<true\/>/);
  assert.match(xml, /<key>IsRemovable<\/key>\s*<true\/>/);
  assert.match(xml, /<key>PayloadOrganization<\/key>\s*<string>Kolopoly<\/string>/);
  assert.match(xml, new RegExp(PROFILE_UUID));
  assert.match(xml, new RegExp(WEBCLIP_UUID));
  assert.match(xml, /<key>Icon<\/key>\s*<data>/);
});

test('HTTP routes serve /install/ios.mobileconfig, manifest link capture, and /r/CODE', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'whot-mc-test-'));
  const port = 4390 + Math.floor(Math.random() * 400);
  const signedPath = path.join(dataDir, 'ios.mobileconfig.signed');

  const child = spawn(process.execPath, ['whot/server.js'], {
    cwd: path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..'),
    env: {
      ...process.env,
      PORT: String(port),
      WHOT_HOST: '127.0.0.1',
      WHOT_DATA_DIR: dataDir,
      WHOT_PUBLIC_URL: 'https://whot.kolopoly.fun',
      WHOT_MOBILECONFIG_SIGNED_PATH: signedPath,
      KP_TEST: '1',
      WHOT_PAY_MODE: 'test',
      KP_AUTH_SECRET: 'test-only-secret',
      RESEND_API_KEY: '',
      PAYSTACK_SECRET_KEY: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  t.after(() => {
    try { child.kill('SIGTERM'); } catch (e) {}
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(base + '/api/health');
      if (r.ok) break;
    } catch (e) {}
    await new Promise((r) => setTimeout(r, 100));
  }

  // 1. Unsigned XML fallback
  const r1 = await fetch(base + '/install/ios.mobileconfig');
  assert.equal(r1.status, 200);
  assert.equal(r1.headers.get('content-type'), 'application/x-apple-aspen-config');
  const body1 = await r1.text();
  assert.match(body1, /<plist version="1\.0">/);
  assert.match(body1, /https:\/\/whot\.kolopoly\.fun\/\?src=profile/);

  // 2. Signed DER file takes precedence when present
  const fakeDer = Buffer.from([0x30, 0x82, 0x01, 0x0a, 0x06, 0x09, 0x2a, 0x86]);
  fs.writeFileSync(signedPath, fakeDer);
  const r2 = await fetch(base + '/install/ios.mobileconfig');
  assert.equal(r2.status, 200);
  assert.equal(r2.headers.get('content-type'), 'application/x-apple-aspen-config');
  const buf2 = Buffer.from(await r2.arrayBuffer());
  assert.deepEqual(buf2, fakeDer);

  // 3. Manifest has link capture fields
  const rMan = await fetch(base + '/manifest.webmanifest');
  assert.equal(rMan.status, 200);
  const man = await rMan.json();
  assert.equal(man.scope, '/');
  assert.equal(man.start_url, '/');
  assert.equal(man.handle_links, 'preferred');
  assert.deepEqual(man.launch_handler, { client_mode: ['navigate-existing', 'auto'] });

  // 4. /r/CODE serves HTML shell
  const rRoom = await fetch(base + '/r/8456YB');
  assert.equal(rRoom.status, 200);
  assert.match(rRoom.headers.get('content-type') || '', /text\/html/);
});
