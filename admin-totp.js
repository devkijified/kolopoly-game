'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const qrcode = require('./vendor-qrcode.js');

function totpFile() { return process.env.KP_ADMIN_TOTP_FILE || '/var/lib/kolopoly-admin/totp.json'; }
function load() {
  try { return JSON.parse(fs.readFileSync(totpFile(), 'utf8')); } catch (e) { return null; }
}
function save(doc) {
  const file = totpFile();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + '.' + process.pid + '.' + crypto.randomBytes(6).toString('hex') + '.tmp';
  try {
    const fd = fs.openSync(tmp, 'w', 0o600);
    try { fs.writeSync(fd, JSON.stringify(doc)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
    try { fs.chmodSync(file, 0o600); } catch (e) {}
  } catch (e) { try { fs.unlinkSync(tmp); } catch (x) {} throw e; }
}
function withLock(fn) {
  const file = totpFile();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const lock = file + '.lock';
  const start = Date.now();
  let fd = null;
  while (fd === null) {
    try { fd = fs.openSync(lock, 'wx', 0o600); }
    catch (e) {
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 10000) { fs.unlinkSync(lock); continue; } } catch (x) {}
      if (Date.now() - start > 2000) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  try { return fn(); }
  finally { try { fs.closeSync(fd); } catch (e) {} try { fs.unlinkSync(lock); } catch (e) {} }
}
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32(buf) {
  let bits = 0, val = 0, out = '';
  for (const b of buf) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
function unbase32(text) {
  let bits = 0, val = 0; const out = [];
  for (const ch of String(text).toUpperCase().replace(/=+$/, '')) {
    const i = B32.indexOf(ch); if (i < 0) continue;
    val = (val << 5) | i; bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
function codeAt(secret, step) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', unbase32(secret)).update(msg).digest();
  const off = h[h.length - 1] & 15;
  const n = ((h[off] & 127) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(n % 1000000).padStart(6, '0');
}
function verify(secret, code, lastStep, nowMs) {
  const given = String(code || '').trim();
  if (!/^\d{6}$/.test(given)) return -1;
  const step = Math.floor((nowMs || Date.now()) / 30000);
  for (const s of [step - 1, step, step + 1]) {
    if (s <= (lastStep == null ? -1 : lastStep)) continue;
    const expected = codeAt(secret, s);
    if (crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(given))) return s;
  }
  return -1;
}
function hashCode(code) { return crypto.createHash('sha256').update(String(code).toUpperCase().replace(/[^A-Z0-9]/g, '')).digest('hex'); }
function qrSvg(text) {
  const qr = qrcode(0, 'M');
  qr.addData(text); qr.make();
  const n = qr.getModuleCount(), cell = 6, size = n * cell;
  let rects = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) rects += '<rect x="' + c * cell + '" y="' + r * cell + '" width="' + cell + '" height="' + cell + '"/>';
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + size + ' ' + size + '" width="240" height="240"><g fill="#10201c">' + rects + '</g></svg>';
}
function rateOk(ip) {
  const doc = load() || {};
  const now = Date.now();
  const list = ((doc.fails || {})[ip] || []).filter((t) => now - t < 15 * 60 * 1000);
  return list.length < 5;
}
function noteFail(ip) {
  const doc = load() || {};
  const now = Date.now();
  doc.fails = doc.fails || {};
  for (const k of Object.keys(doc.fails)) {
    doc.fails[k] = doc.fails[k].filter((t) => now - t < 15 * 60 * 1000);
    if (!doc.fails[k].length) delete doc.fails[k];
  }
  doc.fails[ip] = (doc.fails[ip] || []).concat(now);
  save(doc);
}
function bumpGen() {
  return withLock(() => {
    const doc = load() || {};
    doc.adminGen = (doc.adminGen || 0) + 1;
    save(doc);
    return doc.adminGen;
  });
}

// action: status|setup|confirm|login|recovery|reset
// opts: { tokenOk, ip, issue(res) -> headers object }
function handle(action, body, opts) {
  try { return withLock(() => handleLocked(action, body, opts)); }
  catch (e) { console.error('totp write failed'); return { status: 200, body: { ok: false, message: 'Try again.' } }; }
}
function handleLocked(action, body, opts) {
  const doc = load();
  if (action === 'status') return { status: 200, body: { ok: true, enrolled: !!(doc && doc.secret) } };
  if (action === 'setup') {
    if (doc && doc.secret) return { status: 400, body: { ok: false, message: 'Authenticator is already set up. Use Reset Authenticator.' } };
    if (!rateOk(opts.ip)) return { status: 429, body: { ok: false, message: 'Too many tries. Wait 15 minutes.' } };
    if (!opts.tokenOk) { noteFail(opts.ip); return { status: 401, body: { ok: false, message: 'That token did not work.' } }; }
    const secret = base32(crypto.randomBytes(20));
    const setupId = crypto.randomBytes(16).toString('hex');
    save({ pending: { secret, idHash: hashCode(setupId), exp: Date.now() + 10 * 60 * 1000 }, adminGen: (doc && doc.adminGen) || 0, fails: (doc && doc.fails) || {} });
    const url = 'otpauth://totp/Kolopoly%20Admin?secret=' + secret + '&issuer=Kolopoly&digits=6&period=30';
    return { status: 200, body: { ok: true, secret, setupId, qr: qrSvg(url) } };
  }
  if (action === 'confirm') {
    if (!rateOk(opts.ip)) return { status: 429, body: { ok: false, message: 'Too many tries. Wait 15 minutes.' } };
    const pending = doc && doc.pending;
    if (!pending || pending.exp < Date.now() || !body.setupId || hashCode(body.setupId) !== pending.idHash) {
      noteFail(opts.ip);
      return { status: 400, body: { ok: false, message: 'Setup timed out. Start again.' } };
    }
    const step = verify(pending.secret, body.code, -1);
    if (step < 0) { noteFail(opts.ip); return { status: 400, body: { ok: false, message: "That code didn't work. Check the time on your phone and try again." } }; }
    const recovery = [];
    const hashes = [];
    for (let i = 0; i < 8; i++) {
      const raw = crypto.randomBytes(5).toString('hex').toUpperCase();
      const code = raw.slice(0, 5) + '-' + raw.slice(5);
      recovery.push(code); hashes.push(hashCode(code));
    }
    const wasEnrolled = !!(doc && doc.secret);
    save({ secret: pending.secret, recovery: hashes, lastStep: step, createdAt: Date.now(), adminGen: ((doc && doc.adminGen) || 0) + (wasEnrolled ? 1 : 0), fails: (doc && doc.fails) || {} });
    return { status: 200, body: { ok: true, recovery }, issue: true, resetConfirmed: wasEnrolled };
  }
  if (!doc || !doc.secret) return { status: 400, body: { ok: false, message: 'Set up Authenticator first.' } };
  if (action === 'reset' && !opts.sessionOk) return { status: 401, body: { ok: false, message: 'Sign in first.' } };
  if (!rateOk(opts.ip)) return { status: 429, body: { ok: false, message: 'Too many tries. Wait 15 minutes.' } };
  if (action === 'reset' && !opts.sessionOk) return { status: 401, body: { ok: false, message: 'Sign in first.' } };
  if (action === 'login' || action === 'reset') {
    const step = verify(doc.secret, body.code, doc.lastStep);
    if (step < 0) { noteFail(opts.ip); return { status: 401, body: { ok: false, message: "That code didn't work. Check the time on your phone and try again." } }; }
    doc.lastStep = step; save(doc);
    if (action === 'reset') {
      const secret = base32(crypto.randomBytes(20));
      const setupId = crypto.randomBytes(16).toString('hex');
      doc.pending = { secret, idHash: hashCode(setupId), exp: Date.now() + 10 * 60 * 1000 };
      save(doc);
      const url = 'otpauth://totp/Kolopoly%20Admin?secret=' + secret + '&issuer=Kolopoly&digits=6&period=30';
      return { status: 200, body: { ok: true, secret, setupId, qr: qrSvg(url) } };
    }
    return { status: 200, body: { ok: true }, issue: true };
  }
  if (action === 'recovery') {
    const h = hashCode(body.code || '');
    const i = (doc.recovery || []).indexOf(h);
    if (i < 0) { noteFail(opts.ip); return { status: 401, body: { ok: false, message: "That code didn't work. Check the time on your phone and try again." } }; }
    doc.recovery.splice(i, 1); save(doc);
    return { status: 200, body: { ok: true }, issue: true };
  }
  return { status: 404, body: { ok: false } };
}
module.exports = { handle, load, save, bumpGen, codeAt, base32, verify, totpFile };
