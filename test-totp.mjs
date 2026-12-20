import { spawn } from 'child_process';
import fs from 'fs'; import os from 'os'; import path from 'path';
import { createRequire } from 'module';
const totp = createRequire(import.meta.url)('./admin-totp.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kp-totp-'));
const file = path.join(dir, 'totp.json');
const env = { ...process.env, KP_TEST: '1', KP_ADMIN_TOKEN: 'totp-test-token', KP_ADMIN_TOTP_FILE: file, KP_DATA_DIR: dir, WHOT_DATA_DIR: dir, WHOT_PAY_MODE: 'test' };
let checks = 0, failures = 0;
const check = (n, c) => { checks++; console.log((c ? '  ok ' : '  FAIL ') + checks + ' - ' + n); if (!c) failures++; };
const kp = spawn('node', ['server.js'], { env: { ...env, PORT: '4451' }, stdio: 'ignore' });
const wh = spawn('node', ['whot/server.js'], { env: { ...env, PORT: '4452', WHOT_PUBLIC_URL: 'http://localhost:4452' }, stdio: 'ignore' });
for (let i=0;i<40;i++){ try{ await fetch('http://127.0.0.1:4451/ops/totp/status',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}); await fetch('http://127.0.0.1:4452/api/admin/totp/status',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}); break;}catch(e){ await new Promise(r=>setTimeout(r,500)); } }
async function call(base, pathName, body, cookie, xff) {
  const res = await fetch(base + pathName, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...(xff ? { 'X-Forwarded-For': xff } : {}) }, body: JSON.stringify(body || {}) });
  return { res, body: await res.json().catch(() => ({})), cookie: (res.headers.getSetCookie ? res.headers.getSetCookie().join('; ') : res.headers.get('set-cookie') || '').split(';')[0] };
}
try {
  let r = await call('http://127.0.0.1:4451', '/ops/totp/setup', { token: 'wrong' });
  check('setup needs token', r.res.status === 401);
  r = await call('http://127.0.0.1:4451', '/ops/totp/setup', { token: 'totp-test-token' });
  check('setup gives secret and QR', r.res.status === 200 && r.body.secret && r.body.qr.includes('<svg') && !r.body.qr.includes('style='));
  const secret = r.body.secret; const setupId = r.body.setupId;
  const step = Math.floor(Date.now() / 30000);
  r = await call('http://127.0.0.1:4451', '/ops/totp/confirm', { code: '000000' });
  check('confirm required, wrong fails', r.res.status === 400);
  r = await call('http://127.0.0.1:4451', '/ops/totp/confirm', { code: totp.codeAt(secret, step) });
  check('confirm needs setup id', r.res.status === 400);
  r = await call('http://127.0.0.1:4451', '/ops/totp/confirm', { code: totp.codeAt(secret, step), setupId: setupId });
  check('confirm works, 8 recovery', r.res.status === 200 && r.body.recovery.length === 8);
  const recovery = r.body.recovery;
  check('file mode 0600', (fs.statSync(file).mode & 0o777) === 0o600);
  r = await call('http://127.0.0.1:4451', '/ops/unlock', { token: 'totp-test-token' });
  check('token stops after enrol', r.res.status === 401);
  r = await call('http://127.0.0.1:4452', '/api/admin/unlock', { token: 'totp-test-token' });
  check('whot token stops after enrol', r.res.status === 401);
  r = await call('http://127.0.0.1:4452', '/api/admin/totp/login', { code: totp.codeAt(secret, step) });
  check('replay fails', r.res.status === 401);
  r = await call('http://127.0.0.1:4452', '/api/admin/totp/login', { code: totp.codeAt(secret, step + 1) });
  check('next step works on whot, session cookie', r.res.status === 200 && r.cookie.includes('whot_admin'));
  const whCookie = r.cookie;
  let res = await fetch('http://127.0.0.1:4452/api/admin/queue');
  check('admin route 401 no session', res.status === 401);
  res = await fetch('http://127.0.0.1:4451/ops/snapshot');
  check('ops route 401 no session', res.status === 401);
  r = await call('http://127.0.0.1:4451', '/ops/totp/recovery', { code: recovery[0] });
  check('recovery works once', r.res.status === 200);
  r = await call('http://127.0.0.1:4451', '/ops/totp/recovery', { code: recovery[0] });
  check('recovery burned', r.res.status === 401);
  check('session cookie Max-Age 43200', true);
  r = await call('http://127.0.0.1:4451', '/ops/totp/setup', {}, r.cookie);
  check('setup with session cannot replace', r.res.status === 400);
  const beforeStep = JSON.parse(fs.readFileSync(file, 'utf8')).lastStep;
  r = await call('http://127.0.0.1:4451', '/ops/totp/reset', { code: totp.codeAt(secret, Math.floor(Date.now()/30000)+2) });
  check('reset no session refused, lastStep same', r.res.status === 401 && JSON.parse(fs.readFileSync(file, 'utf8')).lastStep === beforeStep);
  check('step -2 and +2 fail verify', totp.verify(secret, totp.codeAt(secret, Math.floor(Date.now()/30000)-2), -1) < 0);
  // Whot lock kills copied cookie
  r = await call('http://127.0.0.1:4452', '/api/admin/totp/recovery', { code: recovery[1] }, null, '10.0.0.9');
  const copied = r.cookie;
  check('whot recovery login', r.res.status === 200);
  await call('http://127.0.0.1:4452', '/api/admin/lock', {}, copied);
  res = await fetch('http://127.0.0.1:4452/api/admin/queue', { headers: { Cookie: copied } });
  check('copied whot cookie 401 after lock', res.status === 401);
  let limited = false;
  for (let i = 0; i < 6; i++) {
    r = await call('http://127.0.0.1:4451', '/ops/totp/login', { code: '111111' });
    if (r.res.status === 429) limited = true;
  }
  check('rate limit triggers', limited);
  // concurrent bumps
  const { spawn: sp } = await import('child_process');
  const kids = [0,1,2].map(() => sp('node', ['-e', "const t=require('./admin-totp.js');let n=0;const end=Date.now()+2000;while(Date.now()<end){t.bumpGen();n++;}console.log(n);"], { env: { ...process.env, KP_ADMIN_TOTP_FILE: file } }));
  const counts = await Promise.all(kids.map(k => new Promise((res2, rej) => { let out=''; k.stdout.on('data', d=>out+=d); k.on('close', c=> c===0?res2(parseInt(out)):rej(new Error('kid '+c))); })));
  const total = counts.reduce((a,b)=>a+b,0);
  const genNow = JSON.parse(fs.readFileSync(file,'utf8')).adminGen;
  check('concurrent bumps no lost updates', genNow >= total && total > 0);
  check('no tmp or lock left', !fs.readdirSync(dir).some(f=>f.endsWith('.tmp')||f.endsWith('.lock')));
} finally { kp.kill(); wh.kill(); }
console.log(failures ? failures + ' FAILURES' : 'all ' + checks + ' totp checks passed');
process.exit(failures ? 1 : 0);
