'use strict';
/* Whot home banner carousel store, Weekly Cup auto-banner, image uploads,
   public filtered API, and admin CRUD endpoints. */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_TITLE = 40;
const MAX_LINE = 70;
const MAX_HIGHLIGHT = 30;
const MAX_BUTTON = 18;
const MAX_URL = 300;
const MAX_BANNERS = 25;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024; // 2 MB

const BUILT_IN_ART = [
  { id: 'trophy', label: 'Weekly Cup Trophy' },
  { id: 'cards', label: 'Whot Cards Fan' },
  { id: 'coins', label: 'Gold Winnings' },
  { id: 'bolt', label: 'Quick Match Bolt' },
  { id: 'crown', label: 'Champion Crown' },
  { id: 'gift', label: 'Gift Box' }
];
const BUILT_IN_ART_SET = new Set(BUILT_IN_ART.map((a) => a.id));
const ACCENTS = new Set(['felt', 'gold', 'cream']);
const SIMPLE_DESTS = new Set(['cup', 'wallet', 'topup', 'quick-match']);
const ASSET_PATH_RE = /^\/banner-assets\/([a-f0-9]{16,64})\.(png|jpg|webp|gif)$/;
const MIME_BY_EXT = {
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif'
};

function cleanText(v, maxLen) {
  const s = String(v == null ? '' : v)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return s.length > maxLen ? s.slice(0, maxLen).trim() : s;
}

function parseLagosDateTime(val) {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'number') {
    if (!Number.isFinite(val) || val < 0) return { error: 'Invalid date/time.' };
    return Math.round(val);
  }
  const s = String(val).trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(s)) {
    const withSec = s.length === 16 ? s + ':00' : s;
    const ms = Date.parse(withSec + '+01:00');
    if (!Number.isFinite(ms)) return { error: 'Invalid Lagos date/time.' };
    return ms;
  }
  const ms = Date.parse(s);
  if (!Number.isFinite(ms)) return { error: 'Invalid date/time.' };
  return ms;
}

function validateDestination(raw) {
  const s = String(raw == null ? '' : raw).replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!s) return { error: 'Pick a destination for the button.' };
  if (SIMPLE_DESTS.has(s)) return { value: s };
  const tableMatch = s.match(/^table:([A-Za-z0-9]{4,8})$/);
  if (tableMatch) return { value: 'table:' + tableMatch[1].toUpperCase() };
  if (s.length > MAX_URL) return { error: 'Link is too long (max ' + MAX_URL + ' characters).' };
  let u;
  try { u = new URL(s); } catch (e) { return { error: 'Destination must be an in-app screen or a valid https:// link.' }; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    return { error: 'Only http:// and https:// links are allowed.' };
  }
  return { value: u.toString() };
}

function validateIllustration(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return { value: 'cards' };
  if (BUILT_IN_ART_SET.has(s)) return { value: s };
  if (ASSET_PATH_RE.test(s)) return { value: s };
  return { error: 'Choose one of the built-in illustrations or upload a valid image.' };
}

function validateBannerInput(body) {
  if (!body || typeof body !== 'object') return { error: 'Banner data is required.' };
  const rawTitle = String(body.title == null ? '' : body.title).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  const rawLine = String(body.line == null ? '' : body.line).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  const rawHighlight = String(body.highlight == null ? '' : body.highlight).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  const rawButton = String(body.buttonText == null ? '' : body.buttonText).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();

  if (!rawTitle) return { error: 'Title is required.' };
  if (rawTitle.length > MAX_TITLE) return { error: 'Title must be ' + MAX_TITLE + ' characters or fewer.' };
  if (!rawLine) return { error: 'Short line is required.' };
  if (rawLine.length > MAX_LINE) return { error: 'Short line must be ' + MAX_LINE + ' characters or fewer.' };
  if (rawHighlight.length > MAX_HIGHLIGHT) return { error: 'Highlight must be ' + MAX_HIGHLIGHT + ' characters or fewer.' };
  if (!rawButton) return { error: 'Button text is required.' };
  if (rawButton.length > MAX_BUTTON) return { error: 'Button text must be ' + MAX_BUTTON + ' characters or fewer.' };

  const dest = validateDestination(body.destination);
  if (dest.error) return { error: dest.error };

  const art = validateIllustration(body.illustration);
  if (art.error) return { error: art.error };

  const accent = ACCENTS.has(body.accent) ? body.accent : 'felt';
  const startAt = parseLagosDateTime(body.startAt);
  if (startAt && typeof startAt === 'object' && startAt.error) return { error: 'Start time: ' + startAt.error };
  const endAt = parseLagosDateTime(body.endAt);
  if (endAt && typeof endAt === 'object' && endAt.error) return { error: 'End time: ' + endAt.error };
  if (startAt !== null && endAt !== null && endAt <= startAt) {
    return { error: 'End date/time must be after start date/time.' };
  }

  return {
    value: {
      title: rawTitle,
      line: rawLine,
      highlight: rawHighlight,
      buttonText: rawButton,
      destination: dest.value,
      illustration: art.value,
      accent,
      startAt,
      endAt,
      enabled: body.enabled !== false
    }
  };
}

function sniffImage(buf) {
  if (!buf || buf.length < 12) return null;
  // PNG
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
      buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) return 'png';
  // JPEG
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  // WebP
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  // GIF
  const g = buf.toString('ascii', 0, 6);
  if (g === 'GIF87a' || g === 'GIF89a') return 'gif';
  return null;
}

function formatTimeLeftInWeek(weekKey, nowMs) {
  if (!weekKey || !/^\d{4}-\d{2}-\d{2}$/.test(weekKey)) return '';
  const startMs = Date.parse(weekKey + 'T00:00:00+01:00');
  if (!Number.isFinite(startMs)) return '';
  const endMs = startMs + 7 * 24 * 60 * 60 * 1000;
  const diff = endMs - (nowMs || Date.now());
  if (diff <= 0) return 'Ends soon';
  const totalMins = Math.floor(diff / 60000);
  const days = Math.floor(totalMins / (24 * 60));
  const hours = Math.floor((totalMins % (24 * 60)) / 60);
  const mins = totalMins % 60;
  if (days >= 1) return hours > 0 ? days + 'd ' + hours + 'h left' : days + 'd left';
  if (hours >= 1) return hours + 'h left';
  if (mins >= 1) return mins + 'm left';
  return 'Ends soon';
}

function createBannersStore(ctx) {
  const {
    DATA_DIR,
    adminOps,
    identity,
    readJson,
    json,
    naira,
    adminToken,
    adminOk,
    allow,
    clientIp
  } = ctx;

  function requireAdminRead(req, res) {
    if (!adminToken()) {
      json(res, 503, { ok: false, error: 'locked', message: 'Admin is locked until KP_ADMIN_TOKEN is set.' });
      return false;
    }
    if (!adminOk(req)) {
      json(res, 401, { ok: false, error: 'auth', message: 'Open the desk first.' });
      return false;
    }
    return true;
  }

  function requireAdminWrite(req, res) {
    if (!requireAdminRead(req, res)) return false;
    if (adminOps && typeof adminOps.checkOrigin === 'function' && !adminOps.checkOrigin(req)) {
      json(res, 403, { ok: false, error: 'origin', message: 'Cross-origin admin write blocked.' });
      return false;
    }
    const ip = clientIp ? clientIp(req) : 'unknown';
    if (allow && !allow('admin-write:' + ip, 60, 60 * 1000)) {
      json(res, 429, { ok: false, error: 'rate', message: 'Too many admin writes. Wait a moment and try again.' });
      return false;
    }
    return true;
  }

  const bannersFile = path.join(DATA_DIR, 'banners.json');
  const assetsDir = path.join(DATA_DIR, 'banner-assets');

  let doc = { showWeeklyCup: true, banners: [] };

  function load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(bannersFile, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        doc = {
          showWeeklyCup: parsed.showWeeklyCup !== false,
          banners: Array.isArray(parsed.banners) ? parsed.banners.filter((b) => b && typeof b === 'object' && b.id) : []
        };
      }
    } catch (e) {
      doc = { showWeeklyCup: true, banners: [] };
    }
    return doc;
  }

  function save() {
    fs.mkdirSync(path.dirname(bannersFile), { recursive: true });
    const tmp = bannersFile + '.' + process.pid + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(doc, null, 2), 'utf8');
    fs.renameSync(tmp, bannersFile);
    return true;
  }

  load();

  function isWithinWindow(b, nowMs) {
    if (!b || !b.enabled) return false;
    if (b.startAt != null && nowMs < b.startAt) return false;
    if (b.endAt != null && nowMs > b.endAt) return false;
    return true;
  }

  function toPublicBanner(b) {
    return {
      id: String(b.id),
      version: String(b.updatedAt || b.createdAt || 1),
      auto: false,
      title: cleanText(b.title, MAX_TITLE),
      line: cleanText(b.line, MAX_LINE),
      highlight: cleanText(b.highlight || '', MAX_HIGHLIGHT),
      buttonText: cleanText(b.buttonText, MAX_BUTTON),
      destination: b.destination,
      illustration: b.illustration,
      accent: ACCENTS.has(b.accent) ? b.accent : 'felt'
    };
  }

  function buildWeeklyCupBanner(nowMs, accountId) {
    if (!adminOps || typeof adminOps.publicCupMeta !== 'function') return null;
    const cup = adminOps.publicCupMeta();
    if (!cup || !cup.enabled) return null;

    const weekKey = typeof adminOps.cupWeekKey === 'function' ? adminOps.cupWeekKey(nowMs) : '';
    const timeLeft = formatTimeLeftInWeek(weekKey, nowMs);

    // Check player's own rank if signed in (non-guest)
    let myRank = null;
    if (accountId && !String(accountId).startsWith('g_') && typeof adminOps.cupStandingsForWeek === 'function') {
      const standings = adminOps.cupStandingsForWeek(weekKey, 500) || [];
      const mine = standings.find((r) => r && r.id === accountId);
      if (mine && mine.rank) myRank = mine.rank;
    }

    const rw = cup.rewards || {};
    const p1 = rw.enabled ? (Number(rw.place1Kobo) || 0) : 0;
    const p2 = rw.enabled ? (Number(rw.place2Kobo) || 0) : 0;
    const p3 = rw.enabled ? (Number(rw.place3Kobo) || 0) : 0;
    const totalKobo = p1 + p2 + p3;
    const paidPlaces = [p1, p2, p3].filter((v) => v > 0).length;

    let line = '';
    let highlight = '';
    const suffix = timeLeft ? ' · ' + timeLeft : '';

    if (totalKobo > 0) {
      const poolText = naira(totalKobo);
      highlight = poolText;
      if (myRank) {
        const base = "You're #" + myRank + ' · ' + poolText + ' prize pool' + suffix;
        line = base.length <= MAX_LINE ? base : ("You're #" + myRank + ' · ' + poolText + suffix);
      } else {
        const topLabel = paidPlaces === 1 ? 'Top player wins ' : ('Top ' + paidPlaces + ' share ');
        const base = topLabel + poolText + ' this week' + suffix;
        line = base.length <= MAX_LINE ? base : (topLabel + poolText + suffix);
      }
    } else {
      const bp = [0, 1, 3].includes(Number(cup.badgePlaces)) ? Number(cup.badgePlaces) : 3;
      if (myRank) {
        highlight = '#' + myRank;
        const goal = bp === 3 ? 'Top 3 win a badge' : bp === 1 ? '#1 wins the badge' : 'Climb the table';
        const base = "You're #" + myRank + ' · ' + goal + suffix;
        line = base.length <= MAX_LINE ? base : ("You're #" + myRank + suffix);
      } else if (bp === 3) {
        highlight = 'Top 3';
        const base = 'Top 3 this week win a badge' + suffix;
        line = base.length <= MAX_LINE ? base : ('Top 3 win a badge' + suffix);
      } else if (bp === 1) {
        highlight = 'Cup badge';
        const base = 'Top player this week wins the Cup badge' + suffix;
        line = base.length <= MAX_LINE ? base : ('#1 wins the Cup badge' + suffix);
      } else {
        highlight = 'weekly table';
        const base = 'Climb the weekly table this week' + suffix;
        line = base.length <= MAX_LINE ? base : ('Climb the weekly table' + suffix);
      }
    }

    return {
      id: 'auto-weekly-cup',
      version: weekKey + ':' + totalKobo,
      auto: true,
      title: cleanText(cup.name || 'Free Weekly Cup', MAX_TITLE),
      line: cleanText(line, MAX_LINE),
      highlight: cleanText(highlight, MAX_HIGHLIGHT),
      buttonText: 'See the table',
      destination: 'cup',
      illustration: 'trophy',
      accent: 'felt',
      myRank
    };
  }

  function getPublicBanners({ nowMs = Date.now(), accountId = null } = {}) {
    const out = [];
    if (doc.showWeeklyCup) {
      const cupBanner = buildWeeklyCupBanner(nowMs, accountId);
      if (cupBanner) out.push(cupBanner);
    }
    for (const b of doc.banners) {
      if (isWithinWindow(b, nowMs)) out.push(toPublicBanner(b));
    }
    return out;
  }

  function readRawUpload(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      let done = false;
      req.on('data', (chunk) => {
        if (done) return;
        total += chunk.length;
        if (total > MAX_IMAGE_BYTES) {
          done = true;
          const err = new Error('Image is too large. Max 2 MB.');
          err.status = 413;
          reject(err);
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (done) return;
        done = true;
        resolve(Buffer.concat(chunks));
      });
      req.on('error', (err) => {
        if (done) return;
        done = true;
        reject(err);
      });
    });
  }

  async function uploadImage(req) {
    const buf = await readRawUpload(req);
    if (!buf.length) {
      const err = new Error('Empty image file.');
      err.status = 400;
      throw err;
    }
    const ext = sniffImage(buf);
    if (!ext) {
      const err = new Error('Use a PNG, JPG, WebP or GIF image.');
      err.status = 400;
      throw err;
    }
    const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 32);
    const filename = hash + '.' + ext;
    fs.mkdirSync(assetsDir, { recursive: true });
    const target = path.join(assetsDir, filename);
    if (!fs.existsSync(target)) {
      const tmp = target + '.' + process.pid + '.tmp';
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, target);
    }
    return { url: '/banner-assets/' + filename, ext, bytes: buf.length };
  }

  function serveAsset(req, res, pathname) {
    const m = pathname.match(ASSET_PATH_RE);
    if (!m) return false;
    const filename = m[1] + '.' + m[2];
    const filePath = path.join(assetsDir, filename);
    let stat;
    try { stat = fs.statSync(filePath); } catch (e) { return false; }
    if (!stat.isFile()) return false;
    res.writeHead(200, {
      'Content-Type': MIME_BY_EXT[m[2]] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff'
    });
    fs.createReadStream(filePath).pipe(res);
    return true;
  }

  function audit(action, target, before, after, req) {
    if (adminOps && typeof adminOps.appendAudit === 'function') {
      adminOps.appendAudit({
        who: 'admin',
        action,
        target: target || null,
        before: before !== undefined ? before : null,
        after: after !== undefined ? after : null,
        ip: clientIp ? clientIp(req) : null
      });
    }
  }

  function handleRequest(req, res, pathname, url, guard) {
    if (pathname.startsWith('/banner-assets/') && req.method === 'GET') {
      if (serveAsset(req, res, pathname)) return true;
      json(res, 404, { ok: false, error: 'not-found' });
      return true;
    }

    if (pathname === '/api/banners' && req.method === 'GET') {
      const who = typeof identity === 'function' ? identity(req, {}) : null;
      const accountId = who && !who.guest ? who.id : null;
      const banners = getPublicBanners({ nowMs: Date.now(), accountId });
      json(res, 200, { ok: true, banners }, { 'Cache-Control': 'no-store' });
      return true;
    }

    if (!pathname.startsWith('/api/admin/banners')) return false;

    if (pathname === '/api/admin/banners' && req.method === 'GET') {
      if (!requireAdminRead(req, res)) return true;
      const now = Date.now();
      json(res, 200, {
        ok: true,
        showWeeklyCup: !!doc.showWeeklyCup,
        cupEnabled: !!(adminOps.publicCupMeta && adminOps.publicCupMeta().enabled),
        cupPreview: buildWeeklyCupBanner(now, null),
        banners: doc.banners,
        builtInArt: BUILT_IN_ART
      });
      return true;
    }

    if (pathname === '/api/admin/banners/settings' && req.method === 'PUT') {
      if (!requireAdminWrite(req, res)) return true;
      guard(async () => {
        let body;
        try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false, error: 'body', message: 'Invalid JSON body.' }); return; }
        const before = { showWeeklyCup: doc.showWeeklyCup };
        doc.showWeeklyCup = !!body.showWeeklyCup;
        save();
        audit('banner.settings', 'weekly-cup-toggle', before, { showWeeklyCup: doc.showWeeklyCup }, req);
        json(res, 200, {
          ok: true,
          showWeeklyCup: doc.showWeeklyCup,
          cupPreview: buildWeeklyCupBanner(Date.now(), null)
        });
      });
      return true;
    }

    if (pathname === '/api/admin/banners/upload' && req.method === 'POST') {
      if (!requireAdminWrite(req, res)) return true;
      guard(async () => {
        try {
          const out = await uploadImage(req);
          audit('banner.upload', out.url, null, { url: out.url, bytes: out.bytes }, req);
          json(res, 200, { ok: true, url: out.url, ext: out.ext, bytes: out.bytes });
        } catch (e) {
          json(res, e.status || 400, { ok: false, error: 'upload', message: e.message || 'Image upload failed.' });
        }
      });
      return true;
    }

    if (pathname === '/api/admin/banners' && req.method === 'POST') {
      if (!requireAdminWrite(req, res)) return true;
      guard(async () => {
        if (doc.banners.length >= MAX_BANNERS) {
          json(res, 400, { ok: false, error: 'limit', message: 'Maximum of ' + MAX_BANNERS + ' campaign banners reached.' });
          return;
        }
        let body;
        try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false, error: 'body', message: 'Invalid JSON body.' }); return; }
        const v = validateBannerInput(body);
        if (v.error) { json(res, 400, { ok: false, error: 'validation', message: v.error }); return; }
        const now = Date.now();
        const item = Object.assign({
          id: 'bnr_' + crypto.randomBytes(6).toString('hex'),
          createdAt: now,
          updatedAt: now
        }, v.value);
        doc.banners.push(item);
        save();
        audit('banner.create', item.id, null, item, req);
        json(res, 201, { ok: true, banner: item, banners: doc.banners });
      });
      return true;
    }

    const moveMatch = pathname.match(/^\/api\/admin\/banners\/([A-Za-z0-9_-]+)\/move$/);
    if (moveMatch && req.method === 'POST') {
      if (!requireAdminWrite(req, res)) return true;
      guard(async () => {
        const id = moveMatch[1];
        const idx = doc.banners.findIndex((b) => b.id === id);
        if (idx < 0) { json(res, 404, { ok: false, error: 'not-found', message: 'Banner not found.' }); return; }
        let body;
        try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false, error: 'body', message: 'Invalid JSON body.' }); return; }
        const dir = body && body.direction === 'up' ? -1 : body && body.direction === 'down' ? 1 : 0;
        if (!dir) { json(res, 400, { ok: false, error: 'validation', message: 'Direction must be up or down.' }); return; }
        const next = idx + dir;
        if (next >= 0 && next < doc.banners.length) {
          const beforeOrder = doc.banners.map((b) => b.id);
          const tmp = doc.banners[idx];
          doc.banners[idx] = doc.banners[next];
          doc.banners[next] = tmp;
          save();
          audit('banner.reorder', id, { order: beforeOrder }, { order: doc.banners.map((b) => b.id) }, req);
        }
        json(res, 200, { ok: true, banners: doc.banners });
      });
      return true;
    }

    const idMatch = pathname.match(/^\/api\/admin\/banners\/([A-Za-z0-9_-]+)$/);
    if (idMatch && req.method === 'PUT') {
      if (!requireAdminWrite(req, res)) return true;
      guard(async () => {
        const id = idMatch[1];
        const idx = doc.banners.findIndex((b) => b.id === id);
        if (idx < 0) { json(res, 404, { ok: false, error: 'not-found', message: 'Banner not found.' }); return; }
        let body;
        try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false, error: 'body', message: 'Invalid JSON body.' }); return; }
        const v = validateBannerInput(body);
        if (v.error) { json(res, 400, { ok: false, error: 'validation', message: v.error }); return; }
        const before = Object.assign({}, doc.banners[idx]);
        const updated = Object.assign({}, doc.banners[idx], v.value, { id, updatedAt: Date.now() });
        doc.banners[idx] = updated;
        save();
        audit('banner.update', id, before, updated, req);
        json(res, 200, { ok: true, banner: updated, banners: doc.banners });
      });
      return true;
    }

    if (idMatch && req.method === 'DELETE') {
      if (!requireAdminWrite(req, res)) return true;
      guard(async () => {
        const id = idMatch[1];
        const idx = doc.banners.findIndex((b) => b.id === id);
        if (idx < 0) { json(res, 404, { ok: false, error: 'not-found', message: 'Banner not found.' }); return; }
        const [removed] = doc.banners.splice(idx, 1);
        save();
        audit('banner.delete', id, removed, null, req);
        json(res, 200, { ok: true, banners: doc.banners });
      });
      return true;
    }

    json(res, 405, { ok: false, error: 'method', message: 'Method not allowed.' });
    return true;
  }

  return {
    getPublicBanners,
    buildWeeklyCupBanner,
    handleRequest,
    load,
    save,
    BUILT_IN_ART
  };
}

module.exports = {
  createBannersStore,
  validateBannerInput,
  validateDestination,
  sniffImage,
  formatTimeLeftInWeek,
  BUILT_IN_ART
};
