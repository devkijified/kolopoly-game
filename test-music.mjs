// Admin ambient music: auth, upload, rejects, range, volume, reset, restart.
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const TOKEN = 'kp-music-test-token';
const PORT = 4421;
const BASE = 'http://127.0.0.1:' + PORT;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kp-music-'));
let checks = 0, failures = 0;
function check(name, cond, extra) {
  checks += 1;
  if (cond) console.log('  ok ' + checks + ' - ' + name);
  else { failures += 1; console.log('  FAIL ' + checks + ' - ' + name + (extra ? ' :: ' + extra : '')); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function boot() {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: new URL('.', import.meta.url).pathname,
    env: { ...process.env, PORT: String(PORT), KP_TEST: '1', KP_ADMIN_TOKEN: TOKEN, KP_DATA_DIR: dataDir, KP_ADMIN_TOTP_FILE: dataDir + '/totp.json' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  return new Promise((resolve) => {
    child.stdout.on('data', (d) => { if (String(d).includes('Kolopoly listening')) resolve(child); });
    setTimeout(() => resolve(child), 8000);
  });
}
const mp3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(2000, 7)]);
let child = await boot();
try {
  let res = await fetch(BASE + '/api/music');
  let body = await res.json();
  check('public music default', res.status === 200 && body.custom === false && body.volume === 60);

  for (const [method, route] of [['GET', '/ops/music'], ['POST', '/ops/music/url'], ['POST', '/ops/music/upload'], ['POST', '/ops/music/volume'], ['POST', '/ops/music/reset']]) {
    res = await fetch(BASE + route, { method, headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: method === 'POST' ? '{}' : undefined });
    check('auth required ' + route, res.status === 401 || res.status === 403, String(res.status));
  }

  res = await fetch(BASE + '/ops/unlock', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ token: TOKEN })
  });
  const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
  check('unlock cookie', res.status === 200 && cookie.includes('kp_ops='));
  const auth = { Cookie: cookie, Accept: 'application/json' };

  res = await fetch(BASE + '/ops/music/upload', {
    method: 'POST', headers: { ...auth, 'Content-Type': 'audio/mpeg', 'x-file-name': 'lagos-night.mp3' }, body: mp3
  });
  body = await res.json();
  check('upload mp3 works', res.status === 200 && body.custom === true && body.name === 'lagos-night.mp3', JSON.stringify(body));
  const trackUrl = body.url;

  res = await fetch(BASE + '/api/music');
  body = await res.json();
  check('public reflects custom', body.custom === true && body.url === trackUrl);

  res = await fetch(BASE + trackUrl, { headers: { Range: 'bytes=0-99' } });
  check('range 206', res.status === 206 && (res.headers.get('content-range') || '').includes('/2003'));
  check('audio content type', (res.headers.get('content-type') || '').includes('audio/mpeg'));

  res = await fetch(BASE + '/ops/music/upload', {
    method: 'POST', headers: { ...auth, 'Content-Type': 'audio/ogg', 'x-file-name': 'x.ogg' },
    body: Buffer.concat([Buffer.from('OggS'), Buffer.alloc(100)])
  });
  body = await res.json();
  check('ogg rejected', res.status === 400 && body.message.includes("iPhone can't play"), JSON.stringify(body));

  res = await fetch(BASE + '/ops/music/upload', {
    method: 'POST', headers: { ...auth, 'Content-Type': 'text/html', 'x-file-name': 'x.mp3' },
    body: Buffer.from('<html>not audio</html>')
  });
  body = await res.json();
  check('non-audio rejected', res.status === 400 && body.message.includes('not an audio file'), JSON.stringify(body));

  res = await fetch(BASE + '/ops/music/url', {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'https://www.youtube.com/watch?v=abc' })
  });
  body = await res.json();
  check('youtube rejected', res.status === 400 && body.message.includes('not an audio file'), JSON.stringify(body));

  const big = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(20 * 1024 * 1024 + 10, 1)]);
  res = await fetch(BASE + '/ops/music/upload', {
    method: 'POST', headers: { ...auth, 'Content-Type': 'audio/mpeg', 'x-file-name': 'big.mp3' }, body: big
  }).catch((e) => ({ status: 0, json: async () => ({ message: String(e) }) }));
  body = await res.json().catch(() => ({}));
  check('oversize rejected', res.status === 413 && String(body.message).includes('Max 20 MB'), res.status + ' ' + JSON.stringify(body));

  res = await fetch(BASE + '/ops/music/volume', {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ volume: 35 })
  });
  body = await res.json();
  check('volume set', res.status === 200 && body.volume === 35);
  res = await fetch(BASE + '/api/music');
  body = await res.json();
  check('public volume', body.volume === 35 && body.custom === true);

  child.kill(); await sleep(600);
  child = await boot();
  res = await fetch(BASE + '/api/music');
  body = await res.json();
  check('survives restart', body.custom === true && body.url === trackUrl && body.volume === 35, JSON.stringify(body));

  res = await fetch(BASE + '/ops/unlock', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ token: TOKEN })
  });
  const cookie2 = (res.headers.get('set-cookie') || '').split(';')[0];
  res = await fetch(BASE + '/ops/music/reset', {
    method: 'POST', headers: { Cookie: cookie2, 'Content-Type': 'application/json', Accept: 'application/json' }, body: '{}'
  });
  body = await res.json();
  check('reset to default', res.status === 200 && body.custom === false);
  res = await fetch(BASE + '/api/music');
  body = await res.json();
  check('public default after reset', body.custom === false);
} finally {
  child.kill();
}
{
  const { createRequire } = await import('module');
  const store = createRequire(import.meta.url)('./music-store.js');
  const real = fs.readFileSync(new URL('./public/sfx/ambient-highlife.mp3', import.meta.url));
  const dur = store.mp3Duration(real);
  check('mp3 duration computed', dur >= 14 && dur <= 18, String(dur));
  check('ipv6 mapped loopback blocked', store.isPrivateIp('::ffff:7f00:1') === true);
  check('ipv6 mapped 10 blocked', store.isPrivateIp('::ffff:a00:1') === true);
  check('nat64 loopback blocked', store.isPrivateIp('64:ff9b::7f00:1') === true);
  check('unspecified blocked', store.isPrivateIp('::') === true);
  check('cgnat blocked', store.isPrivateIp('100.64.0.1') === true);
  check('public ip allowed', store.isPrivateIp('8.8.8.8') === false);
}
console.log(failures ? failures + ' FAILURES' : 'all ' + checks + ' music checks passed');
process.exit(failures ? 1 : 0);
