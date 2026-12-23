import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('Guided iOS install assets and Range-capable MP4 guide video are served', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'whot-ig-test-'));
  const port = 4500 + Math.floor(Math.random() * 400);
  const child = spawn(process.execPath, ['whot/server.js'], {
    cwd: path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..'),
    env: {
      ...process.env,
      PORT: String(port),
      WHOT_HOST: '127.0.0.1',
      WHOT_DATA_DIR: dataDir,
      WHOT_PAY_MODE: 'test',
      KP_TEST: '1',
      KP_AUTH_SECRET: 'local-review-only',
      WHOT_PUBLIC_URL: `http://127.0.0.1:${port}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => {
    try { child.kill('SIGTERM'); } catch {}
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
  });

  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }

  const [htmlRes, jsRes, cssRes, mp4Full, mp4Range] = await Promise.all([
    fetch(`${base}/`),
    fetch(`${base}/install-guide.js`),
    fetch(`${base}/install-guide.css`),
    fetch(`${base}/install-guide.mp4`),
    fetch(`${base}/install-guide.mp4`, { headers: { Range: 'bytes=0-1023' } }),
  ]);

  assert.equal(htmlRes.status, 200);
  const html = await htmlRes.text();
  assert.match(html, /install-guide\.css/);
  assert.match(html, /install-guide\.js/);

  assert.equal(jsRes.status, 200);
  const jsText = await jsRes.text();
  assert.match(jsText, /webkitSetPresentationMode/);
  assert.match(jsText, /requestPictureInPicture/);
  assert.match(jsText, /Show guide again/);
  assert.doesNotMatch(jsText, /Monopoly/i);

  assert.equal(cssRes.status, 200);

  assert.equal(mp4Full.status, 200);
  assert.equal(mp4Full.headers.get('content-type'), 'video/mp4');
  assert.equal(mp4Full.headers.get('accept-ranges'), 'bytes');
  const fullBuf = Buffer.from(await mp4Full.arrayBuffer());
  assert.ok(fullBuf.length > 10000, 'mp4 should be non-empty');

  assert.equal(mp4Range.status, 206);
  assert.equal(mp4Range.headers.get('content-type'), 'video/mp4');
  assert.match(mp4Range.headers.get('content-range') || '', /^bytes 0-1023\/\d+$/);
  const rangeBuf = Buffer.from(await mp4Range.arrayBuffer());
  assert.equal(rangeBuf.length, 1024);
});
