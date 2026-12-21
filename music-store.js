'use strict';
/* Admin-controlled ambient music, shared by Kolopoly and Whot.
   One custom track per game, stored by content hash in the game's
   persistent data dir. Players only ever fetch from our own server. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const https = require('https');
const dns = require('dns').promises;
const net = require('net');

const MAX_BYTES = 20 * 1024 * 1024;
const PAGE_MSG = 'That link is a web page, not an audio file. Paste a direct link ending in .mp3, .m4a or .wav, or upload the file.';
const SIZE_MSG = 'Max 20 MB.';
const FORMAT_MSG = "iPhone can't play this format. Use mp3, m4a or wav.";
const TYPES = { mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/mp4', wav: 'audio/wav' };

function fail(status, message) { return Object.assign(new Error(message), { status, message }); }
function extOf(name) {
  const m = String(name || '').toLowerCase().match(/\.([a-z0-9]+)(?:\?.*)?$/);
  return m ? m[1] : '';
}
function sniff(buf) {
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WAVE') return 'wav';
  if (buf.length >= 8 && buf.toString('ascii', 4, 8) === 'ftyp') return 'm4a';
  if (buf.length >= 3 && buf.toString('ascii', 0, 3) === 'ID3') return 'mp3';
  if (buf.length >= 2 && buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return 'mp3';
  if (buf.length >= 4 && buf.toString('ascii', 0, 4) === 'OggS') return 'ogg';
  if (buf.length >= 4 && buf.toString('ascii', 0, 4) === 'fLaC') return 'flac';
  if (buf.length >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'webm';
  return null;
}
function validate(buf, name, contentType, isUpload) {
  const ext = extOf(name);
  if (['ogg', 'oga', 'webm', 'flac', 'opus'].includes(ext)) throw fail(400, FORMAT_MSG);
  const kind = sniff(buf);
  if (kind && !TYPES[kind]) throw fail(400, FORMAT_MSG);
  if (!kind) {
    const ct = String(contentType || '').toLowerCase();
    if (isUpload) throw fail(400, 'That file is not an audio file. Use mp3, m4a or wav.');
    throw fail(400, PAGE_MSG);
  }
  return kind === 'aac' ? 'm4a' : kind;
}
function durationSec(buf, kind) {
  try {
    if (kind === 'wav' && buf.length > 44) {
      const byteRate = buf.readUInt32LE(28);
      if (byteRate > 0) return Math.round((buf.length - 44) / byteRate);
    }
    if (kind === 'm4a') {
      const i = buf.indexOf('mvhd');
      if (i > 0 && buf.length > i + 24) {
        const version = buf[i + 4];
        const scale = version === 1 ? buf.readUInt32BE(i + 24) : buf.readUInt32BE(i + 16);
        const dur = version === 1 ? Number(buf.readBigUInt64BE(i + 28)) : buf.readUInt32BE(i + 20);
        if (scale > 0) return Math.round(dur / scale);
      }
    }
    if (kind === 'mp3') return mp3Duration(buf);
  } catch (e) { /* length is a nicety */ }
  return null;
}

const MP3_BITRATES = [0,32,40,48,56,64,80,96,112,128,160,192,224,256,320,0];
const MP3_RATES = [44100,48000,32000,0];
const MP3_BITRATES_LSF = [0,8,16,24,32,40,48,56,64,80,96,112,128,144,160,0];
function mp3Duration(buf) {
  let off = 0;
  if (buf.length > 10 && buf.toString('ascii',0,3) === 'ID3') {
    off = 10 + ((buf[6]&127)<<21 | (buf[7]&127)<<14 | (buf[8]&127)<<7 | (buf[9]&127));
  }
  let frames = 0, rate = 0, totalSamples = 0;
  while (off + 4 <= buf.length) {
    if (buf[off] !== 0xff || (buf[off+1] & 0xe0) !== 0xe0) { off++; continue; }
    const ver = (buf[off+1] >> 3) & 3, layer = (buf[off+1] >> 1) & 3;
    const brIdx = buf[off+2] >> 4, srIdx = (buf[off+2] >> 2) & 3, pad = (buf[off+2] >> 1) & 1;
    if (ver === 1 || layer !== 1 || !MP3_RATES[srIdx]) { off++; continue; }
    const table = ver === 3 ? MP3_BITRATES : MP3_BITRATES_LSF;
    if (!table[brIdx]) { off++; continue; }
    const br = table[brIdx] * 1000;
    rate = MP3_RATES[srIdx] / (ver === 3 ? 1 : ver === 2 ? 2 : 4);
    const samples = ver === 3 ? 1152 : 576;
    const frameLen = Math.floor((ver === 3 ? 144 : 72) * br / rate) + pad;
    if (frameLen < 24) { off++; continue; }
    if (frames === 0) {
      const head = buf.toString('ascii', off, Math.min(buf.length, off + 200));
      const xi = Math.max(head.indexOf('Xing'), head.indexOf('Info'));
      if (xi >= 0 && off + xi + 16 <= buf.length) {
        const flags = buf.readUInt32BE(off + xi + 4);
        if (flags & 1) return Math.round(buf.readUInt32BE(off + xi + 8) * samples / rate);
      }
      const vi = head.indexOf('VBRI');
      if (vi >= 0 && off + vi + 18 <= buf.length) {
        return Math.round(buf.readUInt32BE(off + vi + 14) * samples / rate);
      }
    }
    frames++; totalSamples += samples; off += frameLen;
  }
  return rate && frames ? Math.round(totalSamples / rate) : null;
}
function isPrivateIp(ip) {
  const low = String(ip).toLowerCase().replace(/^\[|\]$/g, '');
  // IPv6 mapped / NAT64: judge the embedded IPv4.
  const mapped = low.match(/^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mapped) {
    const hi = parseInt(mapped[1], 16), lo = parseInt(mapped[2], 16);
    return isPrivateIp([hi >> 8, hi & 255, lo >> 8, lo & 255].join('.'));
  }
  const mappedDotted = low.match(/^(?:::ffff:|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/);
  if (mappedDotted) return isPrivateIp(mappedDotted[1]);
  if (net.isIPv4(low)) {
    const p = low.split('.').map(Number);
    return p[0] === 10 || p[0] === 127 || p[0] === 0 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
      (p[0] === 192 && p[1] === 168) || (p[0] === 169 && p[1] === 254) || p[0] >= 224 ||
      (p[0] === 100 && p[1] >= 64 && p[1] <= 127);
  }
  return low === '::' || low === '::1' || low.startsWith('fe80') || low.startsWith('fc') || low.startsWith('fd');
}
async function download(urlText, redirects) {
  let url;
  try { url = new URL(urlText); } catch (e) { throw fail(400, PAGE_MSG); }
  if (url.protocol !== 'https:') throw fail(400, PAGE_MSG);
  const host = url.hostname.toLowerCase();
  if (/(^|\.)(youtube\.com|youtu\.be|spotify\.com|audiomack\.com|soundcloud\.com)$/.test(host)) throw fail(400, PAGE_MSG);
  let pinned = null;
  if (net.isIP(host)) { if (isPrivateIp(host)) throw fail(400, PAGE_MSG); pinned = { address: host, family: net.isIP(host) }; }
  else {
    let addrs;
    try { addrs = await dns.lookup(host, { all: true }); } catch (e) { throw fail(400, 'That link could not be reached. Check it and try again.'); }
    if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) throw fail(400, PAGE_MSG);
    pinned = addrs[0];
  }
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: 30000, servername: host,
      lookup: (h, opts, cb) => { if (opts && opts.all) cb(null, [pinned]); else cb(null, pinned.address, pinned.family); }, headers: { 'User-Agent': 'KolopolyMusic/1.0', Accept: 'audio/*' } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if ((redirects || 0) >= 3) { reject(fail(400, PAGE_MSG)); return; }
        download(new URL(res.headers.location, url).toString(), (redirects || 0) + 1).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) { res.resume(); reject(fail(400, PAGE_MSG)); return; }
      const declared = Number(res.headers['content-length'] || 0);
      if (declared > MAX_BYTES) { res.resume(); reject(fail(413, SIZE_MSG)); return; }
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_BYTES) { req.destroy(); reject(fail(413, SIZE_MSG)); return; }
        chunks.push(chunk);
      });
      res.on('end', () => resolve({ buf: Buffer.concat(chunks), contentType: res.headers['content-type'] || '', finalUrl: url.toString() }));
      res.on('error', () => reject(fail(400, PAGE_MSG)));
    });
    req.on('timeout', () => { req.destroy(); reject(fail(400, 'That link took too long. Try again, or upload the file.')); });
    req.on('error', () => reject(fail(400, PAGE_MSG)));
  });
}

function createMusicStore(opts) {
  const dir = path.join(opts.dataDir, 'music');
  const settingFile = path.join(opts.dataDir, 'music.json');
  const broadcast = opts.broadcast || (() => {});
  let setting = null;
  try {
    const parsed = JSON.parse(fs.readFileSync(settingFile, 'utf8'));
    if (parsed && (!parsed.file || fs.existsSync(path.join(dir, parsed.file)))) setting = parsed;
  } catch (e) { setting = null; }
  function save() {
    fs.mkdirSync(opts.dataDir, { recursive: true });
    const tmp = settingFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(setting || {}, null, 2));
    fs.renameSync(tmp, settingFile);
  }
  function publicInfo() {
    if (!setting || !setting.file) return { ok: true, custom: false, url: null, volume: setting && setting.volume != null ? setting.volume : 60, version: setting ? setting.updatedAt || 0 : 0 };
    return { ok: true, custom: true, name: setting.name || 'Custom track', url: '/music/' + setting.file, volume: setting.volume == null ? 60 : setting.volume, version: setting.updatedAt || 0 };
  }
  function adminInfo() {
    const pub = publicInfo();
    return Object.assign(pub, {
      name: setting && setting.file ? setting.name : 'Default',
      source: setting && setting.file ? setting.source : 'Built in',
      sizeBytes: setting && setting.file ? setting.sizeBytes : null,
      durationSec: setting && setting.file ? setting.durationSec : null,
      updatedAt: setting ? setting.updatedAt : null
    });
  }
  function prune() {
    try {
      const keep = new Set([setting && setting.file, setting && setting.previous].filter(Boolean));
      for (const name of fs.readdirSync(dir)) {
        if (!keep.has(name)) fs.unlinkSync(path.join(dir, name));
      }
    } catch (e) { /* prune is best effort */ }
  }
  function install(buf, name, source, contentType, isUpload) {
    if (buf.length > MAX_BYTES) throw fail(413, SIZE_MSG);
    if (!buf.length) throw fail(400, PAGE_MSG);
    const kind = validate(buf, name, contentType, isUpload);
    const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
    const file = hash + '.' + kind;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, file), buf);
    setting = {
      file, hash, ext: kind,
      name: String(name || file).slice(0, 120),
      source: String(source || '').slice(0, 300),
      volume: setting && setting.volume != null ? setting.volume : 60,
      sizeBytes: buf.length,
      durationSec: durationSec(buf, kind),
      updatedAt: Date.now(),
      previous: setting ? setting.file : null
    };
    if (setting.previous === file) setting.previous = null;
    save();
    prune();
    broadcast(publicInfo());
    return adminInfo();
  }
  async function setFromUrl(urlText) {
    const got = await download(String(urlText || '').trim(), 0);
    const name = decodeURIComponent(new URL(got.finalUrl).pathname.split('/').pop() || 'track');
    return install(got.buf, name, got.finalUrl, got.contentType);
  }
  function upload(req, name) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      let done = false;
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_BYTES && !done) { done = true; chunks.length = 0; req.pause(); reject(fail(413, SIZE_MSG)); return; }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (done) return;
        try { resolve(install(Buffer.concat(chunks), name, 'Upload', req.headers['content-type'], true)); }
        catch (e) { reject(e); }
      });
      req.on('error', () => { if (!done) reject(fail(400, PAGE_MSG)); });
    });
  }
  function setVolume(volume) {
    const v = Math.max(10, Math.min(100, Math.round(Number(volume) || 60)));
    if (!setting) setting = { volume: v, updatedAt: Date.now() };
    else { setting.volume = v; setting.updatedAt = Date.now(); }
    save();
    broadcast(publicInfo());
    return adminInfo();
  }
  function reset() {
    const previous = setting ? setting.file : null;
    setting = { volume: 60, updatedAt: Date.now(), previous };
    save();
    try {
      for (const name of fs.readdirSync(dir)) if (name !== previous) fs.unlinkSync(path.join(dir, name));
    } catch (e) { /* best effort */ }
    broadcast(publicInfo());
    return adminInfo();
  }
  function serve(req, res, pathname) {
    const name = path.basename(pathname);
    if (!/^[a-f0-9]{16}\.(mp3|m4a|wav)$/.test(name)) return false;
    const file = path.join(dir, name);
    let stat;
    try { stat = fs.statSync(file); } catch (e) { return false; }
    const ext = name.split('.').pop();
    const headers = {
      'Content-Type': TYPES[ext] || 'application/octet-stream',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff'
    };
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
    if (range && (range[1] || range[2])) {
      let start = range[1] ? Number(range[1]) : Math.max(0, stat.size - Number(range[2]));
      let end = range[1] && range[2] ? Number(range[2]) : stat.size - 1;
      if (start > end || start >= stat.size) {
        res.writeHead(416, Object.assign(headers, { 'Content-Range': 'bytes */' + stat.size }));
        res.end();
        return true;
      }
      end = Math.min(end, stat.size - 1);
      res.writeHead(206, Object.assign(headers, {
        'Content-Range': 'bytes ' + start + '-' + end + '/' + stat.size,
        'Content-Length': end - start + 1
      }));
      fs.createReadStream(file, { start, end }).pipe(res);
      return true;
    }
    res.writeHead(200, Object.assign(headers, { 'Content-Length': stat.size }));
    fs.createReadStream(file).pipe(res);
    return true;
  }
  return { publicInfo, adminInfo, setFromUrl, upload, setVolume, reset, serve, install };
}
module.exports = { createMusicStore, PAGE_MSG, SIZE_MSG, FORMAT_MSG, MAX_BYTES, isPrivateIp, mp3Duration };
