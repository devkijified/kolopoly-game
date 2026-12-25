function totpUi(prefix, mount, onDone, mode) {
  const escT = (t) => String(t || '').replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const grouped = (k) => String(k || '').replace(/(.{4})/g, '$1 ').trim();
  async function call(action, body) {
    const res = await fetch(prefix + action, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body || {}) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) throw new Error(data.message || 'That did not work.');
    return data;
  }
  function err(msg) { const e = mount.querySelector('.totp-err'); if (e) e.textContent = msg || ''; }
  function showQr(data) {
    mount.innerHTML = '<h2>Scan with your Authenticator app</h2><div class="totp-qr">' + data.qr + '</div>' +
      '<p class="totp-key">Key: <b>' + escT(grouped(data.secret)) + '</b></p>' +
      '<input class="totp-code totp-input" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="123456">' +
      '<button class="gold btn btn-gold btn-block totp-main totp-confirm">Confirm</button>' + (mode === 'reset' ? '<button class="ghost btn btn-block totp-cancel">Cancel</button>' : '') + '<p class="totp-err" role="alert"></p>';
    const cq = mount.querySelector('.totp-cancel'); if (cq) cq.onclick = onDone;
    mount.querySelector('.totp-confirm').onclick = async () => {
      try {
        const out = await call('confirm', { code: mount.querySelector('.totp-code').value, setupId: data.setupId });
        mount.innerHTML = '<h2>Recovery codes</h2><p>Save these somewhere safe. Each works once if you lose your phone.</p>' +
          '<pre class="totp-recovery-list">' + escT((out.recovery || []).join('\n')) + '</pre>' +
          '<button class="gold btn btn-gold btn-block totp-main totp-copy">Copy</button>' +
          '<button class="ghost btn btn-block totp-done">Done</button>' + (mode === 'reset' ? '<button class="ghost btn btn-block totp-cancel">Cancel</button>' : '');
        mount.querySelector('.totp-copy').onclick = () => { if (navigator.clipboard) navigator.clipboard.writeText((out.recovery || []).join('\n')); };
        mount.querySelector('.totp-done').onclick = onDone;
        const cx = mount.querySelector('.totp-cancel'); if (cx) cx.onclick = onDone;
      } catch (e) { err(e.message); }
    };
  }
  if (mode === 'reset') {
    mount.innerHTML = '<h2>Reset Authenticator</h2><p>Enter a fresh Authenticator code</p>' +
      '<input class="totp-code totp-input" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="123456">' +
      '<button class="gold btn btn-gold btn-block totp-main totp-continue">Continue</button>' +
      '<button class="ghost btn btn-block totp-cancel">Cancel</button><p class="totp-err" role="alert"></p>';
    mount.querySelector('.totp-cancel').onclick = onDone;
    mount.querySelector('.totp-continue').onclick = async () => {
      try { showQr(await call('reset', { code: mount.querySelector('.totp-code').value })); }
      catch (e) { err(e.message); }
    };
    return;
  }
  (async () => {
    let enrolled = false;
    try { const r = await fetch(prefix + 'status', { credentials: 'same-origin' }); enrolled = (await r.json()).enrolled; } catch (e) {}
    if (!enrolled) {
      mount.innerHTML = '<h2>Set up Authenticator</h2><p>Paste the admin token once to prove it is you.</p>' +
        '<input type="password" class="totp-token totp-input" placeholder="Admin token">' +
        '<button class="gold btn btn-gold btn-block totp-main totp-setup">Set up Authenticator</button><p class="totp-err" role="alert"></p>';
      mount.querySelector('.totp-setup').onclick = async () => {
        try { showQr(await call('setup', { token: mount.querySelector('.totp-token').value })); }
        catch (e) { err(e.message); }
      };
      return;
    }
    mount.innerHTML = '<h2>Authenticator code</h2>' +
      '<input class="totp-code totp-input" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="123456">' +
      '<p class="totp-status" role="status" style="min-height:24px;font-weight:700"></p><p class="totp-err" role="alert"></p>' +
      '<button class="totp-recovery-link">Use a recovery code</button>';
    const code = mount.querySelector('.totp-code');
    code.oninput = async () => {
      code.value = code.value.replace(/\D/g, '').slice(0, 6);
      if (code.value.length === 6) {
        const st = mount.querySelector('.totp-status');
        code.disabled = true; err(''); if (st) { st.textContent = 'Checking code...'; st.style.color = '#8a6d00'; }
        try { await call('login', { code: code.value }); if (st) { st.textContent = 'Welcome back ✓'; st.style.color = '#128a4b'; } setTimeout(onDone, 450); }
        catch (e) { err(e.message); if (st) st.textContent = ''; code.disabled = false; code.value = ''; code.focus(); }
      }
    };
    mount.querySelector('.totp-recovery-link').onclick = () => {
      mount.innerHTML = '<h2>Recovery code</h2><input class="totp-rec totp-input" placeholder="ABCDE-12345">' +
        '<button class="gold btn btn-gold btn-block totp-main totp-rec-btn">Sign in</button><p class="totp-err" role="alert"></p>';
      mount.querySelector('.totp-rec-btn').onclick = async () => {
        try { await call('recovery', { code: mount.querySelector('.totp-rec').value }); onDone(); }
        catch (e) { err(e.message); }
      };
    };
  })();
}
'use strict';
const $ = (sel, root) => (root || document).querySelector(sel);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }
function fmtNaira(n) {
  const v = Number(n) || 0;
  return '₦' + v.toLocaleString('en-NG', { maximumFractionDigits: v % 1 ? 2 : 0 });
}
function fmtKobo(k) { return fmtNaira((Number(k) || 0) / 100); }
function initials(name) {
  const p = String(name || '?').trim().split(/\s+/);
  return ((p[0] || '?')[0] + (p[1] ? p[1][0] : '')).toUpperCase();
}

const SHAPES = ['circle', 'triangle', 'cross', 'square', 'star'];
const SHAPE_LABEL = { circle: 'Circle', triangle: 'Triangle', cross: 'Cross', square: 'Square', star: 'Star', whot: 'Whot' };
const SHAPE_COLOR = { circle: '#d92b2b', triangle: '#2563eb', cross: '#128a4b', square: '#7c3aed', star: '#ea7b0c', whot: '#FFB800' };

function shapeSvg(shape, size) {
  const c = SHAPE_COLOR[shape] || '#10201c';
  const s = size || 40;
  const open = '<svg viewBox="0 0 48 48" width="' + s + '" height="' + s + '" aria-hidden="true" focusable="false">';
  if (shape === 'circle') return open + '<circle cx="24" cy="24" r="16" fill="none" stroke="' + c + '" stroke-width="7"/></svg>';
  if (shape === 'triangle') return open + '<path d="M24 7 L43 40 L5 40 Z" fill="' + c + '" stroke="#10201c" stroke-width="2.5" stroke-linejoin="round"/></svg>';
  if (shape === 'cross') return open + '<path d="M18 5 h12 v13 h13 v12 H30 v13 H18 V30 H5 V18 h13 Z" fill="' + c + '" stroke="#10201c" stroke-width="2.5" stroke-linejoin="round"/></svg>';
  if (shape === 'square') return open + '<rect x="8" y="8" width="32" height="32" rx="4" fill="' + c + '" stroke="#10201c" stroke-width="2.5"/></svg>';
  if (shape === 'star') return open + '<path d="M24 4 L30 18 L45 19 L33.5 29 L37.5 44 L24 35.5 L10.5 44 L14.5 29 L3 19 L18 18 Z" fill="' + c + '" stroke="#10201c" stroke-width="2.5" stroke-linejoin="round"/></svg>';
  return open + '<circle cx="24" cy="24" r="15" fill="none" stroke="' + c + '" stroke-width="6"/><circle cx="24" cy="24" r="4.5" fill="' + c + '"/></svg>';
}

function cardHtml(card, extraClass) {
  const cls = 'card shape-' + esc(card.shape) + (extraClass ? ' ' + extraClass : '');
  if (card.shape === 'whot') {
    const crest = SHAPES.map((sh) => shapeSvg(sh, 13)).join('');
    return '<div class="' + cls + '" aria-hidden="true"><span class="card-frame"></span>' +
      '<div class="corner tl"><span class="v">20</span></div>' +
      '<div class="centre whot-centre"><span class="whot-word">WHOT</span>' +
      '<span class="whot-crest">' + crest + '</span></div>' +
      '<div class="corner br"><span class="v">20</span></div></div>';
  }
  return '<div class="' + cls + '" aria-hidden="true"><span class="card-frame"></span>' +
    '<div class="corner tl"><span class="v">' + esc(card.value) + '</span>' + shapeSvg(card.shape, 15) + '</div>' +
    '<div class="centre"><span class="emblem">' + shapeSvg(card.shape, 64) + '</span></div>' +
    '<div class="corner br"><span class="v">' + esc(card.value) + '</span>' + shapeSvg(card.shape, 15) + '</div></div>';
}
function cardBackHtml(extraClass) {
  return '<div class="card card-back' + (extraClass ? ' ' + extraClass : '') + '" aria-hidden="true">' +
    '<span class="back-medal"><span class="back-word">WHOT</span></span></div>';
}
function cardName(card) {
  return card.shape === 'whot' ? 'Whot 20' : SHAPE_LABEL[card.shape] + ' ' + card.value;
}

/* ---------------- State ---------------- */
const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} },
};
function newGuestId() {
  return 'g_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

const state = {
  demo: null,
  token: store.get('whot_token') || '',
  name: store.get('whot_name') || '',
  guestId: store.get('whot_guest') || '',
  player: null,
  config: { housePercent: 10, payMode: 'off', paymentsReady: false },
  openRooms: [], myRooms: [],
  openRoomsLoaded: false,
  room: null,
  ws: null,
  wsCode: '',
  reconnectTimer: null,
  serverOffset: 0,
  turnTotalMs: 30000,
  lastDeadline: null,
  lastTopId: null,
  knownHandIds: new Set(),
  pendingWhotCardId: null,
  soundMode: ['all', 'sfx', 'off'].includes(store.get('whot_sound'))
    ? store.get('whot_sound')
    : (store.get('whot_mute') === '1' ? 'off' : 'all'),
  howtoOpen: false,
  onlinePlayers: [],
  presenceId: null,
  presenceWs: null,
  presenceTimer: null,
  leaderboard: [],
  leaderboardLoaded: false,
  leaderboardTab: 'all',
  weeklyLeaderboard: [],
  weeklyLoaded: false,
  rivals: [],
  rivalsLoaded: false,
  rivalsError: false,
  rivalsMe: null,
  profile: null,
  incomingChallenge: null,
  wsQueue: [],
  adminToken: '',
  adminData: null,
  adminMusic: null,
  adminMusicNote: '',
  banks: null,
  banksLoading: false,
  collectMsg: '',
  collectBusy: false,
  balance: null,
  balanceBusy: false,
  withdrawMsg: '',
  create: {
    staked: false, stake: 500, customStake: '', maxPlayers: 4,
    isPrivate: false, mode: 'standard',
    noPick3: false, noBlockPick2: false, eightHoldOn: false, noWhot20: false, noReshuffle: true, callLastCard: false,
  },
  auth: { step: 'form', email: '', devCode: '', error: '', busy: false },
  joinBusy: false,
  feed: [],
  feedSeenSeq: 0,
  feedNewSeq: 0,
  payBusy: false,
  homeTab: ['play','wallet','ranks','me'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'play',
  joinCode: '', fundAmount: 1000, fundCustom: '', fundError: '', fundMsg: '', fundPending: null, fundTest: false,
  giftAmount: 500, giftCustom: '', giftName: '', giftNote: '', giftRecipient: null, giftRecent: [], giftError: '', giftBusy: false, giftId: '', giftBadge: 0,
  walletHistory: [], pendingFunds: [],
};
const hadLocalGuest = !!state.guestId;
const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
const isIosDevice = /iPhone|iPad|iPod/i.test(navigator.userAgent || '') || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const TABLE_CODE_RE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/;
const ROOM_LINK_RE = /(?:https?:\/\/)?whot\.kolopoly\.fun\/r\/([A-Za-z0-9]{6})(?=$|[\/?#\s.,!;)\]])/i;
function parseJoinCode(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 500) return null;
  const m = trimmed.match(ROOM_LINK_RE);
  if (m) {
    const c = m[1].toUpperCase();
    return TABLE_CODE_RE.test(c) ? c : null;
  }
  const direct = trimmed.toUpperCase();
  return TABLE_CODE_RE.test(direct) ? direct : null;
}
function getDismissedPasteCodes() {
  try { return new Set(JSON.parse(sessionStorage.getItem('whot_dismissed_paste_codes') || '[]')); } catch (e) { return new Set(); }
}
function dismissPasteCode(code) {
  if (!code) return;
  const set = getDismissedPasteCodes();
  set.add(String(code).toUpperCase());
  try { sessionStorage.setItem('whot_dismissed_paste_codes', JSON.stringify([...set])); } catch (e) {}
}
function rulesSummaryText(rules) {
  const r = rules || {};
  if (r.mode !== 'custom') return 'Standard rules';
  const bits = ['Custom'];
  if (r.noPick3) bits.push('No Pick 3');
  if (r.noBlockPick2) bits.push('No blocking Pick 2');
  if (r.eightHoldOn) bits.push('8 Hold On');
  if (r.noReshuffle) bits.push('End at 0 Market');
  return bits.join(' · ');
}
function openPasteJoinSheet(room) {
  if (!room || !room.code) return;
  state.pasteJoinRoom = room;
  const players = room.players || [];
  const host = players.find((p) => p.isHost) || players[0] || { name: 'Host' };
  const stake = Number(room.stakeNaira) || 0;
  const needName = !state.name;
  openSheet(
    sheetHead('Join table ' + room.code + '?') +
    '<div class="sheet-body">' +
    '<div class="paste-join-card">' +
      '<div class="paste-join-row"><span class="muted">Host</span><b>' + esc(host.name || 'Host') + '</b></div>' +
      '<div class="paste-join-row"><span class="muted">Table</span><b>' + (stake ? fmtNaira(stake) + ' stake' : 'Free') + '</b></div>' +
      '<div class="paste-join-row"><span class="muted">Rules</span><b>' + esc(rulesSummaryText(room.rules)) + '</b></div>' +
      '<div class="paste-join-row"><span class="muted">Players</span><b>' + esc(players.length) + ' of ' + esc(room.maxPlayers) + '</b></div>' +
    '</div>' +
    (needName ? '<label class="field" style="margin-top:12px"><span>Your name</span><input type="text" id="paste-join-name" maxlength="24" autocomplete="name" placeholder="e.g. Tunde"></label>' : '') +
    '<button class="btn btn-gold btn-block btn-big" style="margin-top:14px" data-action="paste-join-confirm" data-code="' + esc(room.code) + '">Join</button>' +
    '<button class="btn btn-block" style="margin-top:8px" data-action="paste-join-dismiss" data-code="' + esc(room.code) + '">Not now</button>' +
    '</div>'
  );
}
function openIosInstallSheet() {
  if (window.WhotInstall) { window.WhotInstall.openGuide(); return; }
}
async function openTableJoinSheetByCode(code, opts) {
  const clean = parseJoinCode(code);
  if (!clean) return false;
  if (state.room && state.room.code === clean) return false;
  try {
    const data = await api('/api/rooms/' + encodeURIComponent(clean));
    const room = data && data.room;
    if (!room) return false;
    const players = room.players || [];
    const alreadyIn = state.player && players.some((p) => p.id === state.player.id) || (state.guestId && players.some((p) => p.id === state.guestId));
    if (opts && opts.fromLaunch && alreadyIn) {
      await joinRoom(clean);
      return true;
    }
    if (room.status !== 'lobby' || players.length >= room.maxPlayers) return false;
    openPasteJoinSheet(room);
    return true;
  } catch (e) {
    return false;
  }
}
async function checkClipboardForTable(opts) {
  const interactive = !!(opts && opts.interactive);
  if (state.room || state.demo) return;
  if (!interactive && $('#modal-root') && $('#modal-root').innerHTML) return;
  if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') return;
  if (!interactive) {
    let granted = false;
    try {
      if (navigator.permissions && typeof navigator.permissions.query === 'function') {
        const perm = await navigator.permissions.query({ name: 'clipboard-read' });
        granted = perm && perm.state === 'granted';
      }
    } catch (e) { granted = false; }
    if (state.clipboardGranted !== granted) {
      state.clipboardGranted = granted;
      const chip = $('#paste-join-chip');
      if (chip) chip.style.display = granted ? 'none' : '';
    }
    if (!granted) return;
  }
  let text = '';
  try {
    text = await navigator.clipboard.readText();
  } catch (e) { return; }
  const code = parseJoinCode(text);
  if (!code) return;
  if (!interactive && getDismissedPasteCodes().has(code)) return;
  await openTableJoinSheetByCode(code);
}
let deferredInstall = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredInstall = e; if (!state.room && state.homeTab === 'play') renderHome(); });

const isLocal = ['localhost', '127.0.0.1'].includes(location.hostname);
const demoParam = new URLSearchParams(location.search).get('demo');
if (isLocal && ['lobby', 'custom', 'table', 'shape', 'win', 'toast', 'afk', 'roomlobby', 'big', 'pause', 'count'].includes(demoParam)) state.demo = demoParam;

/* ---------------- Audio ---------------- */
/* One shared AudioContext, unlocked synchronously inside the first
   tap (iOS Safari only allows audio from a user gesture), with a
   tiny silent buffer to un-suspend WebKit. SFX and the synthesized
   background groove share it through separate gain buses. */
let audioCtx = null;
let sfxGain = null;
let musicGain = null;
let audioUnlocked = false;
function ensureAudio() {
  if (audioCtx) return audioCtx;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  audioCtx = new AC();
  const master = audioCtx.createGain();
  master.gain.value = 0.9;
  master.connect(audioCtx.destination);
  sfxGain = audioCtx.createGain();
  sfxGain.gain.value = 1;
  sfxGain.connect(master);
  musicGain = audioCtx.createGain();
  musicGain.gain.value = 0.32;
  musicGain.connect(master);
  return audioCtx;
}
function unlockAudio() {
  if (audioHidden) return;
  const ctx = ensureAudio();
  if (!ctx) return;
  try {
    if (!audioUnlocked) {
      const buf = ctx.createBuffer(1, 1, 22050);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.start(0);
      audioUnlocked = true;
    }
    if (ctx.state === 'suspended' || ctx.state === 'interrupted') {
      // iOS flips state async after resume(); start the groove when it
      // actually lands, not while state still reads suspended.
      ctx.onstatechange = () => {
        if (ctx.state === 'running' && state.soundMode === 'all') startMusic();
      };
      const resumed = ctx.resume();
      if (resumed && resumed.then) {
        resumed.then(() => {
          if (state.soundMode === 'all') startMusic();
        }).catch(() => {});
      }
    }
  } catch (e) {}
  if (state.soundMode === 'all') startMusic();
}
['pointerdown', 'touchstart', 'click'].forEach((ev) => {
  document.addEventListener(ev, unlockAudio, { passive: true });
});
function beep(freq, dur, delay, type, vol) {
  if (state.soundMode === 'off' || audioHidden) return;
  const ctx = ensureAudio();
  if (!ctx) return;
  try {
    if (ctx.state === 'suspended') ctx.resume();
    const t = ctx.currentTime + (delay || 0);
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type || 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(vol || 0.16, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
    osc.connect(gain).connect(sfxGain);
    osc.start(t); osc.stop(t + dur + 0.02);
  } catch (e) {}
}
function cardSnap(delay, vol) {
  if (state.soundMode === 'off' || audioHidden) return;
  const ctx = ensureAudio();
  if (!ctx) return;
  try {
    if (ctx.state === 'suspended') ctx.resume();
    const t = ctx.currentTime + (delay || 0);
    const len = Math.floor(ctx.sampleRate * 0.045);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ctx.createBufferSource(); src.buffer = buf;
    const filter = ctx.createBiquadFilter(); filter.type = 'bandpass'; filter.frequency.value = 1900; filter.Q.value = 0.8;
    const gain = ctx.createGain(); gain.gain.value = vol || 0.26;
    src.connect(filter).connect(gain).connect(sfxGain);
    src.start(t);
  } catch (e) {}
}
function sfx(kind) {
  if (state.soundMode === 'off' || audioHidden) return;
  if (kind === 'play') { cardSnap(); beep(520, 0.09, 0.02, 'triangle'); beep(780, 0.1, 0.08, 'triangle'); }
  else if (kind === 'draw') { cardSnap(); beep(330, 0.1, 0.03, 'triangle'); }
  else if (kind === 'shuffle') { [0, 0.07, 0.14, 0.21, 0.3].forEach((d, i) => cardSnap(d, 0.2 + i * 0.02)); beep(440, 0.12, 0.38, 'triangle'); }
  else if (kind === 'hold') { cardSnap(); beep(587, 0.1, 0.02, 'triangle'); beep(880, 0.16, 0.11, 'triangle'); }
  else if (kind === 'suspension') { cardSnap(); beep(392, 0.14, 0.02, 'sine'); beep(262, 0.22, 0.14, 'sine'); }
  else if (kind === 'general') { cardSnap(); [440, 554, 659, 880].forEach((f, i) => beep(f, 0.13, 0.03 + i * 0.07, 'triangle')); }
  else if (kind === 'pick3') { cardSnap(); [330, 262, 196].forEach((f, i) => beep(f, 0.15, 0.03 + i * 0.11, 'square')); }
  else if (kind === 'whot') { cardSnap(); beep(784, 0.12, 0.02, 'triangle'); beep(988, 0.14, 0.13, 'triangle'); beep(1319, 0.2, 0.25, 'triangle'); }
  else if (kind === 'last') { beep(880, 0.12, 0, 'triangle', 0.2); beep(880, 0.12, 0.16, 'triangle', 0.2); beep(1175, 0.22, 0.32, 'triangle', 0.2); }
  else if (kind === 'win') { cardSnap(); [523, 659, 784, 1047, 1319].forEach((f, i) => beep(f, 0.24, i * 0.13, 'triangle', 0.18)); }
  else if (kind === 'pick') { cardSnap(); beep(220, 0.16, 0.02, 'square'); beep(185, 0.2, 0.16, 'square'); }
  else if (kind === 'turn') beep(660, 0.09, 0, 'sine');
  else if (kind === 'error') beep(196, 0.16, 0, 'square');
}

/* Background groove: a warm synthesized lounge loop, no audio files.
   Four chords, soft bass, plucked notes and a light shaker, scheduled
   a little ahead so it never stutters. */
const MUSIC = { timer: null, step: 0, nextAt: 0 };
const CHORDS = [
  { bass: 110.0, notes: [220.0, 261.6, 329.6, 392.0] },
  { bass: 87.3, notes: [174.6, 220.0, 261.6, 329.6] },
  { bass: 130.8, notes: [261.6, 329.6, 392.0, 493.9] },
  { bass: 98.0, notes: [196.0, 246.9, 293.7, 392.0] },
];
function musicNote(freq, at, dur, type, vol) {
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  const filter = audioCtx.createBiquadFilter();
  filter.type = 'lowpass'; filter.frequency.value = 1600;
  osc.type = type; osc.frequency.value = freq;
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(vol, at + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  osc.connect(filter).connect(gain).connect(musicGain);
  osc.start(at); osc.stop(at + dur + 0.05);
}
function musicShaker(at, vol) {
  const len = Math.floor(audioCtx.sampleRate * 0.03);
  const buf = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = audioCtx.createBufferSource(); src.buffer = buf;
  const filter = audioCtx.createBiquadFilter(); filter.type = 'highpass'; filter.frequency.value = 6000;
  const gain = audioCtx.createGain(); gain.gain.value = vol;
  src.connect(filter).connect(gain).connect(musicGain);
  src.start(at);
}
function scheduleMusic() {
  if (!audioCtx || state.soundMode !== 'all' || audioHidden) return;
  // Returning from a backgrounded tab or locked phone: drop the
  // backlog instead of burst-scheduling every missed note at once.
  if (MUSIC.nextAt < audioCtx.currentTime - 0.5) {
    MUSIC.nextAt = audioCtx.currentTime + 0.06;
  }
  const stepDur = 60 / 84 / 2;
  while (MUSIC.nextAt < audioCtx.currentTime + 0.35) {
    const bar = Math.floor(MUSIC.step / 8) % 4;
    const beat = MUSIC.step % 8;
    const chord = CHORDS[bar];
    const at = MUSIC.nextAt;
    if (beat === 0) musicNote(chord.bass, at, stepDur * 3.5, 'sine', 0.22);
    if (beat === 4) musicNote(chord.bass * 1.5, at, stepDur * 2.5, 'sine', 0.14);
    if (beat % 2 === 0) musicNote(chord.notes[(beat / 2 + bar) % 4], at, stepDur * 1.8, 'triangle', 0.09);
    if (beat === 7) musicNote(chord.notes[(bar + 2) % 4] * 2, at, stepDur * 1.2, 'triangle', 0.05);
    musicShaker(at, beat % 2 ? 0.05 : 0.025);
    MUSIC.step += 1;
    MUSIC.nextAt += stepDur;
  }
}
let musicCustom = null; // {url, volume} from /api/music, null = synth lounge
let customSrc = null;
let customGain = null;
function customTarget() { return 0.32 * ((musicCustom && musicCustom.volume != null ? musicCustom.volume : 60) / 100); }
function startCustomMusic(fadeSec) {
  if (state.soundMode !== 'all' || !musicCustom || customSrc || audioHidden) return;
  const ctx = ensureAudio();
  const el = new Audio(musicCustom.url);
  el.loop = true; el.preload = 'auto';
  customSrc = el;
  // iPhone Safari ignores el.volume, so route through a gain node.
  let gain = null;
  try {
    gain = ctx.createGain(); gain.gain.value = 0;
    ctx.createMediaElementSource(el).connect(gain); gain.connect(ctx.destination);
  } catch (e) { gain = null; }
  customGain = gain;
  const target = Math.min(1, customTarget() * 2.5);
  if (gain && ctx.state === 'running') {
    gain.gain.linearRampToValueAtTime(target, ctx.currentTime + (fadeSec || 4));
  } else if (gain) { gain.gain.value = target; }
  else el.volume = target;
  showMusicBanner('Now playing: ' + (musicCustom.name || 'Custom track'));
  const started = el.play();
  if (started && started.catch) started.catch(() => { if (customSrc === el) { customSrc = null; customGain = null; } });
}
function stopCustomMusic(fadeSec) {
  if (!customSrc) return;
  const el = customSrc, gain = customGain;
  customSrc = null; customGain = null;
  if (gain && audioCtx) {
    const t = audioCtx.currentTime;
    gain.gain.cancelScheduledValues(t);
    gain.gain.setValueAtTime(gain.gain.value, t);
    gain.gain.linearRampToValueAtTime(0, t + (fadeSec || 0.8));
    setTimeout(() => el.pause(), ((fadeSec || 0.8) * 1000) + 100);
  } else el.pause();
}
function applyMusicInfo(info) {
  const next = info && info.custom && info.url ? { url: info.url, name: info.name || 'Custom track', volume: info.volume == null ? 60 : info.volume } : null;
  const sameTrack = !!(next && musicCustom && next.url === musicCustom.url);
  const wasCustom = !!musicCustom;
  musicCustom = next;
  if (state.soundMode !== 'all' || !audioCtx || audioCtx.state !== 'running') return;
  if (next && !sameTrack) {
    // Crossfade: synth or old track fades out over 3s, new track in.
    if (MUSIC.timer) { clearInterval(MUSIC.timer); MUSIC.timer = null; }
    stopCustomMusic(3);
    startCustomMusic(3);
  } else if (next && sameTrack && customSrc) {
    const target = Math.min(1, customTarget() * 2.5);
    if (customGain && audioCtx) {
      const t = audioCtx.currentTime;
      customGain.gain.cancelScheduledValues(t);
      customGain.gain.setValueAtTime(customGain.gain.value, t);
      customGain.gain.linearRampToValueAtTime(target, t + 0.5);
    } else customSrc.volume = target;
  } else if (!next && wasCustom) {
    stopCustomMusic(3);
    startMusic();
  }
}
fetch('/api/music').then((r) => (r.ok ? r.json() : null)).then((info) => { if (info) applyMusicInfo(info); }).catch(() => {});
function startMusic() {
  if (location.pathname.startsWith('/admin')) return;
  if (state.soundMode !== 'all' || audioHidden) return;
  if (musicCustom) {
    // A custom track paused while the app was in the background picks up again.
    if (customSrc && customSrc.paused && audioCtx && audioCtx.state === 'running') {
      try { const p = customSrc.play(); if (p && p.catch) p.catch(() => {}); } catch (e) {}
    }
    startCustomMusic(4);
    return;
  }
  if (MUSIC.timer) return;
  const ctx = ensureAudio();
  if (!ctx || ctx.state !== 'running') return;
  MUSIC.nextAt = ctx.currentTime + 0.06;
  scheduleMusic();
  MUSIC.timer = setInterval(scheduleMusic, 200);
}
function stopMusic() {
  if (MUSIC.timer) clearInterval(MUSIC.timer);
  MUSIC.timer = null;
  stopCustomMusic(0.8);
}
let musicDucked = false;
function setMusicDuck(ducked) {
  musicDucked = !!ducked;
  const ctx = audioCtx;
  if (musicGain && ctx) {
    const t = ctx.currentTime;
    musicGain.gain.cancelScheduledValues(t);
    musicGain.gain.setValueAtTime(musicGain.gain.value, t);
    musicGain.gain.linearRampToValueAtTime(musicDucked ? 0.06 : 0.32, t + (musicDucked ? 0.15 : 0.4));
  }
  if (customGain && ctx) {
    const baseTarget = Math.min(1, customTarget() * 2.5);
    const t = ctx.currentTime;
    customGain.gain.cancelScheduledValues(t);
    customGain.gain.setValueAtTime(customGain.gain.value, t);
    customGain.gain.linearRampToValueAtTime(musicDucked ? baseTarget * 0.2 : baseTarget, t + (musicDucked ? 0.15 : 0.4));
  } else if (customSrc) {
    const baseTarget = Math.min(1, customTarget() * 2.5);
    customSrc.volume = musicDucked ? baseTarget * 0.2 : baseTarget;
  }
}
/* Silence everything when the app is minimized, the screen locks or the
   tab is hidden (iPhone Home Screen app and Safari kept the music going).
   The music on/off preference is never changed here. */
let audioHidden = false;
function clearMediaSession() {
  try {
    const ms = navigator.mediaSession;
    if (!ms) return;
    ms.metadata = null;
    try { ms.playbackState = 'none'; } catch (e) {}
    ['play', 'pause', 'stop', 'seekbackward', 'seekforward', 'seekto', 'previoustrack', 'nexttrack'].forEach((a) => {
      try { ms.setActionHandler(a, null); } catch (e) {}
    });
  } catch (e) {}
}
function setVoiceBackgrounded(hidden) {
  try {
    if (window.WhotVoice && typeof window.WhotVoice.setBackgrounded === 'function') window.WhotVoice.setBackgrounded(hidden);
  } catch (e) {}
}
function hideAudio() {
  if (audioHidden) return;
  audioHidden = true;
  if (MUSIC.timer) { clearInterval(MUSIC.timer); MUSIC.timer = null; }
  // Pause the custom track but keep it, so it can pick up where it stopped.
  if (customSrc) { try { customSrc.pause(); } catch (e) {} }
  if (typeof adminMusicAudio !== 'undefined' && adminMusicAudio) { try { adminMusicAudio.pause(); } catch (e) {} }
  if (typeof adminPreviewSynth !== 'undefined' && adminPreviewSynth) stopAdminPreview();
  // Suspend the shared context: stops the synth groove and any SFX tail.
  if (audioCtx && (audioCtx.state === 'running' || audioCtx.state === 'interrupted')) {
    try { const p = audioCtx.suspend(); if (p && p.catch) p.catch(() => {}); } catch (e) {}
  }
  document.querySelectorAll('audio, video').forEach((el) => {
    // Voice chat elements are muted by voice.js instead, so their streams stay attached.
    if (el.closest && el.closest('#voice-audio-root')) return;
    if (el.muted && el.tagName === 'VIDEO') return;
    try { el.pause(); } catch (e) {}
  });
  setVoiceBackgrounded(true);
  clearMediaSession();
}
function showAudio() {
  if (!audioHidden) return;
  if (document.visibilityState === 'hidden') return;
  audioHidden = false;
  setVoiceBackgrounded(false);
  clearMediaSession();
  if (state.soundMode !== 'all' || location.pathname.startsWith('/admin')) return;
  const ctx = audioCtx;
  if (!ctx) return; // nothing played yet; the first tap starts it
  const resumeMusic = () => {
    if (audioHidden || ctx.state !== 'running' || state.soundMode !== 'all') return;
    if (customSrc) {
      try { const p = customSrc.play(); if (p && p.catch) p.catch(() => {}); } catch (e) {}
    }
    startMusic();
  };
  if (ctx.state === 'running') { resumeMusic(); return; }
  try {
    const p = ctx.resume();
    if (p && p.then) p.then(resumeMusic).catch(() => {});
  } catch (e) {}
  // iOS may keep the context suspended until the next tap; unlockAudio
  // runs on pointerdown/touchstart/click and starts the music then.
  setTimeout(resumeMusic, 250);
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') hideAudio();
  else showAudio();
});
window.addEventListener('pagehide', hideAudio);
window.addEventListener('pageshow', showAudio);
document.addEventListener('freeze', hideAudio);
document.addEventListener('resume', showAudio);
clearMediaSession();
function applySoundMode() {
  store.set('whot_sound', state.soundMode);
  store.set('whot_mute', state.soundMode === 'off' ? '1' : '0');
  if (state.soundMode === 'all') { unlockAudio(); startMusic(); }
  else stopMusic();
}

/* Centre-table action callout burst. Non-blocking, fades on its own. */
const CALLOUTS = {
  'hold-on': ['HOLD ON!', 'hold'],
  'pick-two': ['PICK TWO! +2', 'pick'],
  'pick-three': ['PICK THREE! +3', 'pick3'],
  'suspension': ['SUSPENSION!', 'suspension'],
  'general-market': ['GENERAL MARKET!', 'general'],
  'last-card': ['LAST CARD!', 'last'],
  'check-up': ['CHECK UP!', 'win'],
};
function callout(text) {
  const rootEl = $('#callout-root');
  if (!rootEl) return;
  rootEl.innerHTML = '<div class="callout">' + esc(text) + '</div>';
  const el = rootEl.firstChild;
  setTimeout(() => { if (el.parentNode) el.remove(); }, 1250);
}

/* ---------------- Toasts ---------------- */
function showInBanner(name) {
  const app = document.getElementById('app');
  if (!app) return;
  const el = document.createElement('div');
  el.className = 'in-banner';
  el.setAttribute('role', 'status');
  el.textContent = "You're in, " + name;
  el.style.cssText = 'margin:10px 16px;padding:12px 16px;background:#fff6e3;color:#17211d;border:3px solid #10201c;border-radius:14px;font-weight:700;text-align:center';
  app.prepend(el);
  setTimeout(() => el.remove(), 4000);
}
let TEASE_PRESETS = ['The Market is about to humble you 😂','Pick two, no hard feelings','Are your cards scared of mine?','Last card! Catch me if you can','It is over for you, just watch','Is that really how you want to lose?','Hold on, let me finish this','General Market has arrived','Check up! No way out','Are you playing or just praying?','That move just sealed your fate','Your turn, clock is ticking','Bringing the heat now 🌶️','Your luck just ran out','Whot! Calling the next shape','Suspension for you, take a breather','Pick three and enjoy the view','I run this table 👑','You have not seen anything yet','Good game, better luck next round'];
let TEASE_EMOJIS = ['😂','🔥','👀','😤','👏'];
let teaseOpen = false;
function teaseMuted() { return store.get('whot_tease_mute') === '1'; }
function teaseAnchor(fromId, from) {
  if (fromId) {
    const opp = document.querySelector('.opp[data-player-id="' + CSS.escape(fromId) + '"]');
    if (opp) return opp.querySelector('.opp-fan') || opp;
    if (state.room && state.room.youId === fromId) return document.querySelector('.you-row .avatar-dot');
  }
  const byName = [...document.querySelectorAll('.opp')].find((o) => { const n = o.querySelector('.opp-name'); return n && n.textContent.trim().endsWith(from); });
  if (byName) return byName.querySelector('.opp-fan') || byName;
  return null;
}
function showTeaseBubble(from, text, fromId, emoji) {
  const mine = state.room && fromId && state.room.youId === fromId;
  if (teaseMuted() && !mine) return;
  if (document.body.dataset.view !== 'table') return;
  const anchor = teaseAnchor(fromId, from);
  const b = document.createElement('div');
  b.className = 'tease-pop' + (emoji ? ' emoji' : '');
  b.setAttribute('role', 'status');
  b.textContent = text;
  document.body.appendChild(b);
  if (anchor) {
    const r = anchor.getBoundingClientRect();
    const bw = b.offsetWidth, bh = b.offsetHeight;
    let left = r.left + r.width / 2 - bw / 2;
    left = Math.max(6, Math.min(left, innerWidth - bw - 6));
    let top = r.top - bh - 6;
    const tb = document.querySelector('#app .topbar');
    if (top < (tb ? tb.getBoundingClientRect().bottom + 4 : 4)) {
      const opp = anchor.closest('.opp');
      const orr = opp ? opp.getBoundingClientRect() : r;
      const rightSpace = innerWidth - 6 - (orr.right + 6), leftSpace = orr.left - 6 - 6;
      const side = Math.max(rightSpace, leftSpace);
      if (side >= 110) {
        b.style.maxWidth = Math.min(bw, side) + 'px';
        const bw2 = b.offsetWidth, bh2 = b.offsetHeight;
        left = rightSpace >= leftSpace ? orr.right + 6 : orr.left - 6 - bw2;
        top = Math.max(tb ? tb.getBoundingClientRect().bottom + 4 : 4, orr.top + orr.height / 2 - bh2 / 2);
      } else top = orr.bottom + 4;
    }
    if (mine) {
      left = Math.max(6, r.left); top = r.top - bh - 4;
      const tz = document.querySelector('.turn-zone');
      if (tz && top < tz.getBoundingClientRect().bottom) {
        const nm = document.querySelector('.you-row .you-name');
        const nr = nm ? nm.getBoundingClientRect() : r;
        left = nr.right + 8;
        const chip = document.querySelector('.you-row .chip');
        const limit = (chip ? chip.getBoundingClientRect().left : innerWidth - 6) - 6;
        if (left + bw > limit) { b.style.maxWidth = Math.max(90, limit - left) + 'px'; }
        const bh2 = b.offsetHeight;
        top = r.top + r.height / 2 - bh2 / 2;
      }
    }
    b.style.left = Math.round(left) + 'px';
    b.style.top = Math.round(top) + 'px';
  } else {
    b.style.left = '50%'; b.style.top = '40%'; b.style.transform = 'translateX(-50%)';
  }
  setTimeout(() => b.classList.add('out'), 2200);
  setTimeout(() => b.remove(), 2500);
}
function teaseStripHtml() {
  if (!teaseOpen) return '';
  const muted = teaseMuted();
  return '<div class="tease-strip" id="tease-strip" role="toolbar" aria-label="Tease them">' +
    '<div class="tease-strip-row tease-strip-top">' +
    TEASE_EMOJIS.map((e, i) => '<button type="button" class="tease-pill tease-emoji" data-action="tease-emoji" data-i="' + i + '" aria-label="React ' + e + '">' + e + '</button>').join('') +
    '<button type="button" class="tease-pill tease-mute' + (muted ? ' on' : '') + '" data-action="tease-mute" aria-pressed="' + muted + '" aria-label="' + (muted ? 'Unmute teases' : 'Mute teases') + '">' + (muted ? '🔕 Muted' : '🔔 Mute') + '</button>' +
    '</div>' +
    '<div class="tease-strip-row tease-strip-scroll">' +
    TEASE_PRESETS.map((t, i) => '<button type="button" class="tease-pill" data-action="tease-send" data-i="' + i + '">' + esc(t) + '</button>').join('') +
    '</div>' +
    '</div>';
}
let musicBannerText = '';
let musicBannerTimer = 0;
let musicBannerOutTimer = 0;
let musicBannerFading = false;
function placeMusicBanner() {
  // Lives in normal flow right under the header, so it never covers content.
  const bar = document.querySelector('#app .topbar');
  let el = document.getElementById('music-banner');
  if (!musicBannerText || !bar) { if (el) el.remove(); return; }
  if (!el) {
    el = document.createElement('div');
    el.id = 'music-banner';
    el.className = 'music-banner';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
  }
  if (el.textContent !== musicBannerText) el.textContent = musicBannerText;
  el.classList.toggle('out', musicBannerFading);
  if (bar.nextElementSibling !== el) bar.parentNode.insertBefore(el, bar.nextSibling);
}
function showMusicBanner(text) {
  clearTimeout(musicBannerTimer);
  clearTimeout(musicBannerOutTimer);
  const old = document.getElementById('music-banner');
  if (old) old.remove();
  musicBannerText = text;
  musicBannerFading = false;
  placeMusicBanner();
  const el = document.getElementById('music-banner');
  if (el) el.classList.remove('out');
  musicBannerTimer = setTimeout(() => {
    musicBannerFading = true;
    const cur = document.getElementById('music-banner');
    if (cur) cur.classList.add('out');
    musicBannerOutTimer = setTimeout(() => {
      musicBannerText = '';
      musicBannerFading = false;
      const gone = document.getElementById('music-banner');
      if (gone) gone.remove();
    }, 320);
  }, 3000);
}
if (window.MutationObserver) {
  new MutationObserver(() => { if (musicBannerText) placeMusicBanner(); }).observe(document.getElementById('app'), { childList: true, subtree: true });
}
function toast(text, big) {
  if (document.querySelector('.sheet')) return;
  if (!big && state.room && state.room.status === 'lobby') {
    state.lobbyToast = text;
    setTimeout(() => { if (state.lobbyToast === text) { state.lobbyToast = ''; render(); } }, 3400);
    render();
    return;
  }
  const root = $('#toast-root');
  root.innerHTML = '';
  const el = document.createElement('div');
  el.className = 'toast' + (big ? ' big' : '');
  el.textContent = text;
  root.appendChild(el);
  document.body.classList.add('toast-visible');
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => { el.remove(); if (!root.children.length) document.body.classList.remove('toast-visible'); }, 320);
  }, big ? 2600 : 3400);
}

/* ---------------- API ---------------- */
async function api(path, opts) {
  opts = opts || {};
  const headers = { 'Content-Type': 'application/json' };
  if (state.token) headers.Authorization = 'Bearer ' + state.token;
  if (opts.admin && state.adminToken) {
    headers.Authorization = 'Bearer ' + state.adminToken;
    headers['x-admin-token'] = state.adminToken;
  }
  const res = await fetch(path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch (e) {}
  if (!res.ok || data.ok === false) {
    const err = new Error(data.message || data.error || ('Request failed (' + res.status + ')'));
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

/* ---------------- Shared pieces ---------------- */
function brandHtml() {
  return '<a class="brand" href="/" data-action="go-home" aria-label="Whot home">' +
    '<span class="brand-mark">' + shapeSvg('circle', 24) + '</span>' +
    '<span>WHOT<small>by Kolopoly</small></span></a>';
}
function muteBtnHtml() {
  const label = state.soundMode === 'all' ? 'Music and sound on'
    : state.soundMode === 'sfx' ? 'Sound effects only' : 'Sound off';
  const icon = state.soundMode === 'all' ? '🎵' : state.soundMode === 'sfx' ? '🔊' : '🔇';
  return '<button class="icon-btn" data-action="toggle-mute" aria-label="' + label + '. Tap to change." title="' + label + '">' + icon + '</button>';
}
function topbarHtml(showWinnings) {
  return '<div class="topbar">' + brandHtml() + '<div class="top-actions">' +
    (showWinnings === false ? '' : streakChipHtml() + winningsChipHtml()) + muteBtnHtml() + '</div></div>';
}

/* Header winnings chip: same coin, pill and pop as the Kolopoly
   landing wallet, copied here. Signed-in accounts only. */
const WINNINGS_COIN_SVG = '<svg class="winnings-chip-coin" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="#FFD34D" stroke="#101010" stroke-width="2.4"/><circle cx="12" cy="12" r="6.2" fill="none" stroke="#101010" stroke-width="1.7"/><path d="M12 7.2 V16.8 M9.4 9.2 Q12 8.2 14.6 9.2 M9.4 14.8 Q12 15.8 14.6 14.8" fill="none" stroke="#101010" stroke-width="1.6" stroke-linecap="round"/></svg>';
let winningsChipKobo = null;
let winningsChipTimer = 0;
function winningsKoboNow() {
  if (state.balance && state.balance.balanceKobo != null) return Math.round(Number(state.balance.balanceKobo) || 0);
  if (state.room && state.room.winningsKobo != null) return Math.round(Number(state.room.winningsKobo) || 0);
  return 0;
}
function fmtWinningsChip(kobo) {
  const naira = Math.round((Number(kobo) || 0) / 100);
  if (naira > 999999) return '₦' + String(Math.round(naira / 100000) / 10).replace(/\.0$/, '') + 'M';
  if (naira > 9999) return '₦' + String(Math.round(naira / 100) / 10).replace(/\.0$/, '') + 'k';
  return fmtNaira(naira);
}
function winningsChipHtml() {
  if (!state.player) return '';
  const kobo = winningsKoboNow();
  return '<button type="button" class="winnings-chip" id="winnings-chip" data-action="winnings-chip" ' +
    'aria-label="Wallet ' + fmtKobo(kobo) + '">' + WINNINGS_COIN_SVG +
    '<span class="winnings-chip-amt">' + fmtWinningsChip(kobo) + '</span></button>';
}
function spawnWinningsCoins(el) {
  try {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  } catch (e) { return; }
  if (!el || !el.getBoundingClientRect) return;
  const r = el.getBoundingClientRect();
  for (let i = 0; i < 4; i++) {
    const n = document.createElement('div');
    n.className = 'winnings-coin-burst';
    n.innerHTML = WINNINGS_COIN_SVG;
    const dx = (8 + Math.random() * 28) * (i % 2 ? 1 : -1);
    const dy = 18 + Math.random() * 22;
    n.style.left = (r.left + r.width / 2 - 7) + 'px';
    n.style.top = (r.top + r.height - 4) + 'px';
    n.style.setProperty('--dx', dx + 'px');
    n.style.setProperty('--dy', dy + 'px');
    document.body.appendChild(n);
    setTimeout(() => n.remove(), 750);
  }
}
function paintWinningsChip() {
  const el = document.getElementById('winnings-chip');
  if (!state.player) { winningsChipKobo = null; return; }
  if (!el) return;
  const next = winningsKoboNow();
  const prev = winningsChipKobo;
  const amt = el.querySelector('.winnings-chip-amt');
  if (!amt) return;
  el.setAttribute('aria-label', 'Wallet ' + fmtKobo(next));
  let reduce = false;
  try { reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { reduce = false; }
  if (winningsChipTimer) { cancelAnimationFrame(winningsChipTimer); winningsChipTimer = 0; }
  if (prev == null || prev === next || reduce) {
    amt.textContent = fmtWinningsChip(next);
  } else {
    el.classList.remove('winnings-chip-pop');
    void el.offsetWidth;
    el.classList.add('winnings-chip-pop');
    if (next > prev) spawnWinningsCoins(el);
    const dur = 700;
    const t0 = performance.now();
    const tick = (now) => {
      const k = Math.max(0, Math.min(1, (now - t0) / dur));
      const eased = 1 - Math.pow(1 - k, 3);
      amt.textContent = fmtWinningsChip(Math.round(prev + (next - prev) * eased));
      if (k < 1) winningsChipTimer = requestAnimationFrame(tick);
      else {
        winningsChipTimer = 0;
        amt.textContent = fmtWinningsChip(next);
        el.classList.remove('winnings-chip-pop');
      }
    };
    winningsChipTimer = requestAnimationFrame(tick);
  }
  winningsChipKobo = next;
}

function ruleChipsHtml(rules, small) {
  if (!rules || rules.mode !== 'custom') {
    return '<div class="chip-row' + (small ? ' table-rules' : '') + '"><span class="chip green">Standard rules</span></div>';
  }
  const chips = ['<span class="chip gold">Custom rules</span>'];
  if (rules.noPick3) chips.push('<span class="chip">No Pick 3</span>');
  if (rules.noBlockPick2) chips.push('<span class="chip">No blocking Pick 2</span>');
  if (rules.eightHoldOn) chips.push('<span class="chip">8 and 1 are Hold On</span>');
  if (rules.noWhot20) chips.push('<span class="chip">No Whot 20</span>');
  if (rules.noReshuffle) chips.push('<span class="chip">End at 0 Market</span>');
  if (rules.callLastCard) chips.push('<span class="chip">Call Last card</span>');
  if (chips.length === 1) chips.push('<span class="chip">Same as Standard</span>');
  return '<div class="chip-row' + (small ? ' table-rules' : '') + '">' + chips.join('') + '</div>';
}

const RULE_TOGGLES = [
  { key: 'noPick3', title: 'No Pick 3 (5 is a normal card)', sub: 'Playing 5 does not make the next player pick 3.' },
  { key: 'noBlockPick2', title: 'No blocking Pick 2', sub: 'If you are hit with 2, you must pick 2 from Market. You cannot block with your own 2.' },
  { key: 'eightHoldOn', title: '8 and 1 are Hold On', sub: 'Both 8 and 1 let you play again at once. 8 does not suspend anyone.' },
  { key: 'noWhot20', title: 'No Whot 20', sub: 'Deal a 49-card deck with no Whot 20 wild cards.' },
  { key: 'noReshuffle', title: 'End at 0 Market', sub: 'No reshuffle. When the Market hits 0, everyone tenders their cards and the lowest total wins.' },
  { key: 'callLastCard', title: 'Call Last card', sub: 'When down to 1 card, tap Last card! before your next turn starts or an opponent can catch you (+2 cards).' },
];
function toggleRowHtml(t, on, action) {
  return '<button type="button" class="toggle-row" role="switch" aria-checked="' + (on ? 'true' : 'false') + '" ' +
    'data-action="' + action + '" data-key="' + t.key + '" aria-label="' + esc(t.title) + '">' +
    '<span class="grow"><span class="t-title">' + esc(t.title) + '</span>' +
    '<span class="t-sub" style="display:block">' + esc(t.sub) + '</span></span>' +
    '<span class="switch" aria-hidden="true"></span></button>';
}

function openSheet(html) {
  $('#modal-root').innerHTML = '<div class="modal-backdrop" data-action="backdrop"><div class="sheet" role="dialog" aria-modal="true">' + html + '</div></div>';
  const first = $('.sheet input, .sheet button:not(.x-btn)');
  if (first && first.tagName === 'INPUT') { /* leave focus alone on phones */ }
}
function joinSheetHtml() {
  if (window.WhotGaps) return window.WhotGaps.joinSheetHtml(state, { sheetHead });
  return sheetHead('Join by code') + '<div class="sheet-body"><label class="field"><span>Table code</span>' +
    '<input type="text" id="join-code" class="code-input" maxlength="8" placeholder="CODE" autocomplete="off" value="' + esc(state.joinCode || '') + '"></label>' +
    (state.joinError ? '<div class="form-error" role="alert" id="join-error">' + esc(state.joinError) + '</div>' : '') +
    '<button class="btn btn-green btn-block btn-big" data-action="join-code">Join</button></div>';
}
function closeSheet() {
  state.challengeSheet = false;
  if (state.pasteJoinRoom) { dismissPasteCode(state.pasteJoinRoom.code); state.pasteJoinRoom = null; }
  $('#modal-root').innerHTML = '';
  state.pendingWhotCardId = null;
}
function sheetHead(title) {
  return '<div class="sheet-head"><h2>' + esc(title) + '</h2>' +
    '<button class="x-btn" data-action="close-sheet" aria-label="Close">✕</button></div>';
}

/* ---------------- Home ---------------- */
function openRoomRowHtml(r) {
  if (window.WhotGaps) return window.WhotGaps.openRoomRowHtml(r, { initials, housePercent: state.config && state.config.housePercent });
  const stake = Number(r.stakeNaira) || 0;
  const rules = r.rules || {};
  const ruleText = rules.mode === 'custom' ? 'Custom rules' : 'Standard rules';
  return '<button class="room-row" data-action="join-open" data-code="' + esc(r.code) + '" aria-label="Join ' + esc(r.hostName) + ' table, ' + (stake ? fmtNaira(stake) + ' stake' : 'free') + '">' +
    '<span class="avatar-dot">' + esc(initials(r.hostName)) + '</span>' +
    '<span class="grow"><span class="host">' + esc(r.hostName) + '</span>' +
    '<span class="meta" style="display:block">' + esc(r.players) + ' of ' + esc(r.maxPlayers) + ' players · ' + ruleText + ' · Code ' + esc(r.code) + '</span></span>' +
    '<span class="stake-pill' + (stake ? ' money' : '') + '">' + (stake ? fmtNaira(stake) : 'Free') + '</span></button>';
}

function onlinePanelHtml(inSheet) {
  const others = (state.onlinePlayers || []).filter((p) => p.id !== state.presenceId);
  const rows = others.length
    ? others.map((p) =>
      '<div class="player-row"><span class="avatar-dot">' + esc(initials(p.name)) + '</span>' +
      '<span class="grow"><span class="p-name">' + esc(p.name) + '</span>' +
      '<span class="p-meta" style="display:block">' + (p.inGame ? 'In game' : 'In the lobby') + '</span></span>' +
      (p.inGame
        ? '<span class="badge off">In game</span>'
        : '<button class="btn btn-sm btn-gold" data-action="challenge" data-player-id="' + esc(p.id) + '">Challenge</button>') +
      '</div>').join('')
    : '<div class="empty-note">Nobody else is online right now. Share the link and challenge a friend when they arrive.</div>';
  return '<div class="panel" id="online-panel">' + (inSheet ? '' : '<h2>Online now</h2>') + '<div style="margin-top:' + (inSheet ? '0' : '10px') + '">' + rows + '</div></div>';
}

function lagosDateText(ts) {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Africa/Lagos' });
  } catch (e) { return ''; }
}
function h2hLineHtml(p) {
  if (!p || p.isBot || !p.h2h || !(p.h2h.games > 0)) return '';
  return '<div class="h2h-line">Rivals: you ' + esc(p.h2h.myWins) + '–' + esc(p.h2h.theirWins) + ' ' + esc(p.name) + '</div>';
}
async function loadRivals(withId) {
  if (state.demo) {
    state.rivals = [
      { id: 'demo-olatide', name: 'Olatide', games: 3, myWins: 1, theirWins: 2, other: 0, free: 3, staked: 0, lastPlayedAt: Date.now() },
      { id: 'demo-long', name: 'Abdulrahman Oluwaseun', games: 5, myWins: 3, theirWins: 1, other: 1, free: 2, staked: 3, lastPlayedAt: Date.now() - 86400000 },
      { id: 'demo-ada', name: 'Adaeze', games: 2, myWins: 2, theirWins: 0, other: 0, free: 2, staked: 0, lastPlayedAt: Date.now() - 172800000 }
    ];
    state.rivalsLoaded = true;
    state.rivalsError = false;
    const found = state.rivals.find((r) => r.id === withId) || null;
    return {
      ok: true, rivals: state.rivals,
      pair: found ? Object.assign({}, found, {
        recent: [
          { at: Date.now(), result: 'loss', winnerName: found.name, staked: found.staked > 0 },
          { at: Date.now() - 86400000, result: 'win', winnerName: state.name || 'You', staked: false },
          { at: Date.now() - 172800000, result: 'loss', winnerName: found.name, staked: false }
        ]
      }) : null
    };
  }
  try {
    const data = await api('/api/h2h', { body: { guestId: state.guestId, name: state.name, with: withId || undefined } });
    state.rivals = data.rivals || [];
    state.rivalsMe = data.me || null;
    state.rivalsLoaded = true;
    state.rivalsError = false;
    return data;
  } catch (e) {
    state.rivalsLoaded = true;
    state.rivalsError = true;
    return null;
  }
}

function rivalRowsHtml() {
  if (!state.name && !state.player) return '<div class="empty-note">Enter your name to see your rivals.</div>';
  if (!state.rivalsLoaded) return '<div class="empty-note">Loading rivals...</div>';
  if (state.rivalsError) return '<div class="empty-note">Could not load rivals. Try again.</div>';
  if (!state.rivals.length) return '<div class="empty-note">No rivals yet. Finish a game against another player and your record shows here.</div>';
  return state.rivals.map((r) =>
    '<button type="button" class="player-row rival-row" data-action="open-rival" data-player-id="' + esc(r.id) +
    '" data-player-name="' + esc(r.name) + '" aria-label="Your record against ' + esc(r.name) + '">' +
    '<span class="avatar-dot">' + esc(initials(r.name)) + '</span>' +
    '<span class="grow rival-main"><span class="p-name">' + esc(r.name) + '</span>' +
    '<span class="p-meta" style="display:block">' + esc(r.games) + (r.games === 1 ? ' game' : ' games') + ' together' +
    (r.lastPlayedAt ? ' · <span style="white-space:nowrap">last played ' + esc(lagosDateText(r.lastPlayedAt)) + '</span>' : '') +
    (r.other > 0 ? ' · ' + esc(r.other) + ' won by someone else' : '') + '</span></span>' +
    '<span class="rival-score"><span class="stake-pill money">You ' + esc(r.myWins) + '–' + esc(r.theirWins) + '</span>' +
    '<span class="rival-sub">You won ' + esc(r.myWins) + ' · ' + esc(r.name) + ' won ' + esc(r.theirWins) + '</span></span>' +
    '</button>').join('');
}
async function openRivalsSheet() {
  await loadRivals();
  openSheet(
    sheetHead('Rivals') +
    '<div class="sheet-body">' + rivalRowsHtml() +
    '<button class="btn btn-gold btn-block btn-big" data-action="challenge-rival" data-name="' + esc(pair.name) + '" style="margin-top:16px">Challenge ' + esc(pair.name) + '</button>' +
    '<button class="btn btn-block" data-action="close-sheet" style="margin-top:10px">Close</button>' +
    '</div>');
}
async function openRivalSheet(playerId, playerName) {
  const data = await loadRivals(playerId);
  if (!data) { toast('Could not load rivals. Try again.'); return; }
  const pair = data.pair;
  if (!pair) { toast('You have not played ' + (playerName || 'them') + ' yet.'); return; }
  const myName = (state.rivalsMe && state.rivalsMe.name) || state.name || 'You';
  const recent = (pair.recent || []).map((r) =>
    '<div class="h2h-recent-row"><span class="h2h-recent-date">' + esc(lagosDateText(r.at)) + '</span>' +
    '<span class="grow h2h-recent-result">' + (r.result === 'win' ? 'You won' : esc(r.winnerName) + ' won') + '</span>' +
    (r.staked ? '<span class="stake-pill money">Staked</span>' : '') + '</div>').join('');
  openSheet(
    sheetHead(myName + ' vs ' + pair.name) +
    '<div class="sheet-body">' +
    '<div class="h2h-score"><div><b>' + esc(pair.myWins) + '</b><span>You</span></div>' +
    '<div class="h2h-dash">–</div>' +
    '<div><b>' + esc(pair.theirWins) + '</b><span>' + esc(pair.name) + '</span></div></div>' +
    '<div class="profile-stats h2h-stats">' +
    '<div><b>' + esc(pair.games) + '</b><span>games</span></div>' +
    '<div><b>' + esc(pair.free) + '</b><span>free</span></div>' +
    '<div><b>' + esc(pair.staked) + '</b><span>staked</span></div>' +
    '<div><b>' + esc(lagosDateText(pair.lastPlayedAt) || '–') + '</b><span>last played</span></div></div>' +
    (pair.other > 0 ? '<p class="muted small" style="margin-top:10px">' + esc(pair.other) + (pair.other === 1 ? ' game was' : ' games were') + ' won by someone else at the table.</p>' : '') +
    '<h3 style="margin:16px 0 8px">Recent games</h3>' +
    (recent || '<div class="empty-note">No recent games.</div>') +
    '<button class="btn btn-gold btn-block btn-big" data-action="challenge-rival" data-name="' + esc(pair.name) + '" style="margin-top:16px">Challenge ' + esc(pair.name) + '</button>' +
    '<button class="btn btn-block" data-action="close-sheet" style="margin-top:10px">Close</button>' +
    '</div>');
}

function leaderboardPanelHtml() {
  const tab = state.leaderboardTab === 'week' ? 'week' : state.leaderboardTab === 'rivals' ? 'rivals' : 'all';
  let body;
  if (tab === 'rivals') {
    body = rivalRowsHtml();
  } else {
    const rowsData = tab === 'week' ? state.weeklyLeaderboard : state.leaderboard;
    const loaded = tab === 'week' ? state.weeklyLoaded : state.leaderboardLoaded;
    const myId = state.rivalsMe ? state.rivalsMe.id : null;
    if (!loaded) {
      body = '<div class="empty-note">Loading leaderboard...</div>';
    } else if (!rowsData.length) {
      body = (tab === 'week' && window.WhotGaps ? window.WhotGaps.weeklyCupBannerHtml(state.weeklyCupMeta) : '') +
        '<div class="empty-note">' + (tab === 'week'
        ? 'No free games this week yet. Finish a free match to enter the Weekly Cup.'
        : 'No games recorded yet. Finish a match and your name lands here.') + '</div>';
    } else {
      body = (tab === 'week' && window.WhotGaps ? window.WhotGaps.weeklyCupBannerHtml(state.weeklyCupMeta) : '') +
        rowsData.map((r, i) => {
        const inner = '<span class="rank-dot' + (i < 3 ? ' medal-' + (i + 1) : '') + '">' +
          (i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : (i + 1)) + '</span>' +
          '<span class="grow"><span class="p-name">' + esc(r.name) + (r.hasCupBadge ? ' 🏆' : '') + '</span>' +
          '<span class="p-meta" style="display:block">' + esc(r.wins) + (r.wins === 1 ? ' win' : ' wins') +
          ' · ' + esc(r.games) + (r.games === 1 ? ' game' : ' games') +
          (r.streak > 1 ? ' · ' + esc(r.streak) + ' win streak' : '') +
          (r.bestStreak > 1 ? ' · best ' + esc(r.bestStreak) : '') + '</span></span>' +
          (r.wonKobo > 0 ? '<span class="stake-pill money">' + fmtKobo(r.wonKobo) + '</span>' : '');
        if (r.id && r.id !== myId) {
          return '<button type="button" class="player-row rival-row" data-action="open-rival" data-player-id="' + esc(r.id) +
            '" data-player-name="' + esc(r.name) + '" aria-label="Your record against ' + esc(r.name) + '">' + inner + '</button>';
        }
        return '<div class="player-row">' + inner + '</div>';
      }).join('');
    }
  }
  return '<div class="panel" id="leaderboard-panel"><div class="row-flex"><h2 class="grow" style="margin:0">Leaderboard</h2>' +
    '<div class="tab-row" role="tablist" aria-label="Leaderboard views">' +
    '<button type="button" role="tab" aria-selected="' + (tab === 'all') + '" class="tab-btn' + (tab === 'all' ? ' on' : '') + '" data-action="leaderboard-tab" data-tab="all">All time</button>' +
    '<button type="button" role="tab" aria-selected="' + (tab === 'week') + '" class="tab-btn' + (tab === 'week' ? ' on' : '') + '" data-action="leaderboard-tab" data-tab="week">This week</button>' +
    '<button type="button" role="tab" aria-selected="' + (tab === 'rivals') + '" class="tab-btn' + (tab === 'rivals' ? ' on' : '') + '" data-action="leaderboard-tab" data-tab="rivals">Rivals</button></div></div>' +
    '<div style="margin-top:10px">' + body + '</div></div>';
}
function howtoPanelHtml() {
  const open = state.howtoOpen;
  return '<div class="panel howto-panel">' +
    '<button type="button" class="accordion-head" data-action="toggle-howto" aria-expanded="' + (open ? 'true' : 'false') + '">' +
    '<span class="grow">How to play</span><span class="chev' + (open ? ' open' : '') + '" aria-hidden="true">▾</span></button>' +
    '<div class="accordion-body' + (open ? ' open' : '') + '"><div class="accordion-inner">' +
    '<p class="muted">Match the top card by shape or number, or play Whot 20 and call a shape. First to play their last card wins. If you cannot play, pick 1 from Market.</p>' +
    '<div class="howto-grid">' +
    '<div class="howto-item"><span class="num">1</span><b>Hold On</b><br>Play again at once. On the follow-up you can also chain any 1 or 8, any shape.</div>' +
    '<div class="howto-item"><span class="num">2</span><b>Pick Two</b><br>Next player picks 2 and misses a turn. Block it with your own 2.</div>' +
    '<div class="howto-item"><span class="num">5</span><b>Pick Three</b><br>Next player picks 3 and misses a turn.</div>' +
    '<div class="howto-item"><span class="num">8</span><b>Suspension</b><br>Next player is skipped.</div>' +
    '<div class="howto-item"><span class="num">14</span><b>General Market</b><br>Every other player picks 1. You play again.</div>' +
    '<div class="howto-item"><span class="num">20</span><b>Whot</b><br>Play it on anything and call the next shape.</div>' +
    '</div>' +
    '<p class="muted" style="margin-top:10px">Down to 1 card? We shout <b>Last Card!</b> for you. Play it and it is <b>Check Up!</b> On staked tables the winner collects the pot after the house fee into their Whot wallet, and can withdraw to their bank from there.</p>' +
    '</div></div>' +
    (isStandalone ? '' : '<button class="btn btn-block" style="margin-top:10px;min-height:48px" data-action="get-app">Get the app</button>' +
      (isIosDevice ? '<button class="btn btn-block ios-install-btn" style="margin-top:8px;min-height:44px" data-action="open-ios-install">Install on iPhone</button>' : '')) +
    '</div>';
}
function winningsPanelHtml(inOverlay) {
  if (!state.player) return '';
  const bal = state.balance;
  const balanceKobo = bal ? bal.balanceKobo : (state.room ? state.room.winningsKobo || 0 : 0);
  const movable = bal ? (bal.movablePrizes || []) : [];
  if (!inOverlay && !bal) return '<div class="panel" id="winnings-panel"><h2>Wallet</h2><div class="empty-note">Loading your balance...</div></div>';
  if (!inOverlay && balanceKobo <= 0 && !movable.length) {
    return '<div class="panel" id="winnings-panel"><h2>Wallet: ₦0</h2>' +
      '<p class="muted" style="margin-top:6px">Win a staked table and your prize lands here. Stake from it at once, or withdraw to your bank.</p></div>';
  }
  let html = inOverlay
    ? '<div class="collect-box" id="winnings-panel"><h3>Use balance: ' + fmtKobo(balanceKobo) + '</h3>'
    : '<div class="panel" id="winnings-panel"><h2>Wallet: ' + fmtKobo(balanceKobo) + '</h2>';
  html += '<p class="muted" style="margin-top:6px">Prize is in your balance. Withdraw to bank, or keep playing from balance.</p>';
  if (state.withdrawMsg) html += '<div class="form-ok">' + esc(state.withdrawMsg) + '</div>';
  for (const prize of movable) {
    html += '<div class="copy-row"><span class="grow">Unpaid prize from table ' + esc(prize.roomCode || '') +
      ': <b>' + fmtKobo(prize.amountKobo) + '</b></span>' +
      '<button class="btn btn-sm btn-gold" data-action="move-prize" data-id="' + esc(prize.id) + '">Move to balance</button></div>';
  }
  const bank = bal ? bal.bank : (state.room ? state.room.bank : null);
  if (balanceKobo > 0 && !bank) {
    const banks = state.banks || [];
    html += '<p class="muted small" style="margin:10px 0">Set up withdrawal account once. We check the name, then withdrawals go straight there.</p>' +
      '<label class="field"><span>Bank</span><select id="bank-select">' +
      '<option value="">' + (banks.length ? 'Choose your bank' : 'Loading banks...') + '</option>' +
      banks.map((b) => '<option value="' + esc(b.code) + '">' + esc(b.name) + '</option>').join('') +
      '</select></label>' +
      '<label class="field"><span>Account number (10 digits)</span>' +
      '<input type="text" id="bank-account" maxlength="10" inputmode="numeric" autocomplete="off" placeholder="0123456789"></label>' +
      '<button class="btn btn-block" data-action="save-bank" ' + (state.collectBusy ? 'disabled' : '') + '>' +
      (state.collectBusy ? 'Checking account...' : 'Save and verify bank') + '</button>';
  } else if (balanceKobo > 0 && bank) {
    html += '<div class="bank-saved">🏦 <b>' + esc(bank.bankName) + '</b><br>' +
      esc(bank.accountName) + ' · account ending ' + esc(bank.last4) + '</div>' +
      '<label class="field"><span>Withdraw amount in naira (leave empty for full balance)</span>' +
      '<input type="number" id="withdraw-amount" min="100" step="50" inputmode="numeric" placeholder="' + Math.floor(balanceKobo / 100) + '"></label>';
  }
  html += '<div class="btn-row" style="margin-top:11px">' +
    '<button class="btn btn-green" data-action="keep-playing">Keep playing</button>' +
    (balanceKobo > 0 && bank
      ? '<button class="btn btn-gold" data-action="withdraw-balance" ' + (state.balanceBusy ? 'disabled' : '') + '>' +
        (state.balanceBusy ? 'Sending...' : 'Withdraw to bank') + '</button>'
      : '') +
    '</div>';
  html += inOverlay ? '</div>' : '</div>';
  return html;
}
async function loadBalance() {
  if (!state.player || state.demo) return;
  try {
    state.balance = await api('/api/balance');
    if (!state.balance.bank && !state.banks) loadBanks();
  } catch (e) { /* panel keeps its loading state */ }
  const panel = document.getElementById('winnings-panel');
  if (panel && !state.room) panel.outerHTML = winningsPanelHtml(false);
  else if (state.room && state.room.status === 'finished') render();
  paintWinningsChip();
}
function walletHistoryLabel(e) {
  const code = e.roomCode && e.roomCode !== 'WALLET' ? ' · table ' + e.roomCode : '';
  if (e.kind === 'fund') return 'Funded';
  if (e.kind === 'dva') return 'Bank transfer top-up';
  if (e.kind === 'stake') return 'Stake' + code;
  if (['win', 'prize', 'move-prize'].includes(e.kind)) return 'Win';
  if (e.kind === 'withdraw') return 'Withdrawal';
  if (e.kind === 'withdraw-rejected') return 'Withdrawal returned';
  if (e.kind === 'fund-refund') return 'Funded money refund';
  if (e.kind === 'gift-sent') return 'Gift to ' + (e.otherName || 'player');
  if (e.kind === 'gift-received') return (e.otherName || 'A player') + ' sent you ' + fmtKobo(e.deltaKobo);
  if (e.kind === 'admin-credit') return 'Credit from Kolopoly';
  if (e.kind === 'referral') return 'Referral reward';
  if (e.kind === 'refund') return 'Refund';
  return e.why || e.kind;
}
function walletTabHtml() {
  if (!state.player) return '<div class="panel"><h2>Wallet</h2><p class="muted">Sign in to fund and keep your winnings.</p>' +
    '<button class="btn btn-gold btn-block btn-big" data-action="open-auth">Sign in</button></div>';
  const bal = state.balance || {};
  const balanceKobo = bal.balanceKobo || 0;
  const funded = bal.fundedKobo || 0;
  const withdrawable = bal.withdrawableKobo == null ? balanceKobo : bal.withdrawableKobo;
  let html = '<div class="panel wallet-hero"><h2>Wallet · ' + fmtKobo(balanceKobo) + '</h2>' +
    '<p class="muted">Can withdraw: ' + fmtKobo(withdrawable) + '</p>' +
    (funded > 0 ? '<p class="muted">Funded, for play only: ' + fmtKobo(funded) + '</p>' : '') +
    (state.fundMsg ? '<div class="fund-state">' + esc(state.fundMsg) + '</div>' : '') +
    '<div class="quick-actions"><button class="btn btn-gold btn-big" data-action="open-fund">Top up by card</button>' +
    '<button class="btn btn-big" data-action="open-dva">Top up by bank transfer</button></div>' +
    '<div class="quick-actions"><button class="btn btn-green" data-action="wallet-withdraw">Withdraw</button>' +
    '<button class="btn" data-action="open-gift">Send a gift</button></div>' +
    (bal.referral ? '<div class="panel" style="margin-top:10px"><h3>Invite friends, earn ₦200</h3><p class="muted">You get ₦200 when a friend finishes their first paid game. Invited: ' + bal.referral.count + ' · Earned: ' + fmtKobo(bal.referral.rewardKobo) + '</p><button class="btn btn-gold btn-block" data-action="copy-text" data-text="' + esc(bal.referral.link) + '">Copy invite link</button></div>' : '') +
    (window.WhotPush ? window.WhotPush.toggleHtml() : '') +
    (funded > 0 ? '<button class="btn btn-sm" data-action="fund-refund">Refund unused funded money</button>' : '') + '</div>';
  html += winningsPanelHtml(false);
  if (window.WhotGaps) html += window.WhotGaps.withdrawalsPanelHtml(state.balance);
  const hist = state.walletHistory || [];
  html += '<div class="panel"><h2>History</h2><div class="wallet-history">' +
    ((state.pendingFunds || []).map((f) => '<div class="wallet-row"><span class="grow">Funded <span class="badge">Pending</span><span class="p-meta">' + esc(new Date(f.at).toLocaleString()) + '</span></span><b>+' + fmtKobo(f.amountKobo) + '</b></div>').join('')) +
    (hist.length ? hist.map((e) => '<div class="wallet-row"><span class="grow">' + esc(walletHistoryLabel(e)) +
      (e.note ? '<span class="p-meta">' + esc(e.note) + '</span>' : '') +
      '<span class="p-meta">' + esc(new Date(e.at).toLocaleString()) + ' · Balance ' + fmtKobo(e.balanceAfterKobo) + '</span></span>' +
      '<b>' + (e.deltaKobo >= 0 ? '+' : '-') + fmtKobo(Math.abs(e.deltaKobo)) + '</b></div>').join('')
      : '<div class="empty-note">No wallet history yet.</div>') + '</div></div>';
  return html;
}
async function loadWalletHistory() {
  if (!state.player) return;
  try {
    const d = await api('/api/wallet/history');
    state.walletHistory = d.history || [];
    state.pendingFunds = d.pendingFunds || [];
    if (!state.room && state.homeTab === 'wallet') renderHome();
  } catch (e) {}
}
function fundSheetHtml() {
  const tab = state.fundTab === 'transfer' ? 'transfer' : 'card';
  const tabsHtml = '<div class="fund-tabs">' +
    '<button type="button" class="fund-tab' + (tab === 'card' ? ' active' : '') + '" data-action="fund-tab" data-tab="card">Card top-up</button>' +
    '<button type="button" class="fund-tab' + (tab === 'transfer' ? ' active' : '') + '" data-action="fund-tab" data-tab="transfer">Bank transfer</button>' +
    '</div>';

  if (tab === 'transfer') {
    const dva = state.dvaAccount || (state.balance && state.balance.dvaAccount) || null;
    const hasEmail = !!((state.player && state.player.email) || state.dvaEmailOnFile);
    if (dva && dva.accountNumber) {
      return sheetHead('Top up wallet') + '<div class="sheet-body">' + tabsHtml +
        '<div class="dva-card">' +
          '<div class="dva-row"><span class="dva-lbl">Bank</span><span class="dva-val">' + esc(dva.bankName || 'Bank') + '</span></div>' +
          '<div class="dva-row dva-num-row"><div class="dva-num-col"><span class="dva-lbl">Account number</span><span class="dva-num">' + esc(dva.accountNumber) + '</span></div>' +
            '<button type="button" class="btn btn-gold btn-sm" data-action="copy-dva" data-text="' + esc(dva.accountNumber) + '">Copy</button></div>' +
          '<div class="dva-row"><span class="dva-lbl">Account name</span><span class="dva-val">' + esc(dva.accountName || '') + '</span></div>' +
        '</div>' +
        '<p class="muted dva-note">Transfers to this account land in your Kolopoly wallet as game credit within a few minutes. Game credit can be played but not withdrawn.</p>' +
        '</div><div class="sheet-foot"><button type="button" class="btn btn-block" data-action="close-sheet">Done</button></div>';
    }
    return sheetHead('Top up wallet') + '<div class="sheet-body">' + tabsHtml +
      '<p class="muted" style="margin-bottom:12px">Get a dedicated bank account number linked to your Kolopoly wallet. Transfer from any Nigerian bank app anytime.</p>' +
      (!hasEmail ? '<label class="field"><span>Email address</span><input type="email" id="dva-email" inputmode="email" autocomplete="email" placeholder="you@example.com" value="' + esc(state.dvaEmail || '') + '"></label>' : '') +
      (state.dvaError ? '<div class="form-error">' + esc(state.dvaError) + '</div>' +
        '<button type="button" class="btn btn-block" style="margin-top:8px" data-action="fund-tab" data-tab="card">Use card top-up instead</button>' : '') +
      '<p class="muted dva-note">Transfers to this account land in your Kolopoly wallet as game credit within a few minutes. Game credit can be played but not withdrawn.</p>' +
      '</div><div class="sheet-foot"><button type="button" class="btn btn-gold btn-block btn-big" data-action="dva-create"' + (state.dvaLoading ? ' disabled' : '') + '>' + (state.dvaLoading ? 'Opening your account…' : 'Get my account number') + '</button></div>';
  }

  const amt = state.fundAmount || 1000;
  const off = state.config && state.config.payMode === 'off';
  return sheetHead('Top up wallet') + '<div class="sheet-body">' + tabsHtml +
    '<div class="fund-presets">' + [500, 1000, 2000, 5000].map((n) =>
      '<button class="btn fund-preset' + (amt === n ? ' btn-gold' : '') + '" data-action="fund-preset" data-value="' + n + '">' + fmtNaira(n) + '</button>').join('') + '</div>' +
    '<label class="field"><span>Other amount</span><input type="text" id="fund-custom" inputmode="numeric" placeholder="1000" value="' + esc(state.fundCustom || '') + '"></label>' +
    (state.fundError ? '<div class="form-error">' + esc(state.fundError) + '</div>' : '') +
    '<p class="muted">Pay by card or USSD. Money lands in your wallet once payment is confirmed.</p>' +
    (off ? '<p class="muted">Card top-ups are not available right now.</p>' : '') +
    (state.fundPending ? '<div class="fund-state">Waiting for your payment to confirm. Your wallet updates by itself.</div>' +
      (state.fundTest ? '<div class="quick-actions"><button class="btn btn-green" data-action="fund-simulate" data-value="success">Simulate success</button>' +
      '<button class="btn" data-action="fund-simulate" data-value="failed">Simulate failure</button></div>' : '') : '') +
    '</div><div class="sheet-foot"><button class="btn btn-gold btn-block btn-big" data-action="fund-continue" ' + (off ? 'disabled' : '') + '>Continue to payment · ' + fmtNaira(amt) + '</button></div>';
}
function giftSheetHtml() {
  const amt = state.giftAmount || 500;
  return sheetHead('Send a gift') + '<div class="sheet-body">' +
    '<h3>Recent opponents</h3>' + ((state.giftRecent || []).length
      ? state.giftRecent.map((r) => '<button class="player-row gift-recipient" data-action="gift-pick" data-id="' + esc(r.accountId) + '" data-name="' + esc(r.name) + '"><span class="avatar-dot">' + esc(initials(r.name)) + '</span><span class="grow">' + esc(r.name) + '</span></button>').join('')
      : '<p class="muted">No recent opponents yet.</p>') +
    '<label class="field"><span>Or type their exact username</span><input type="text" id="gift-name" value="' + esc(state.giftName || '') + '"></label>' +
    (state.giftRecipient ? '<p class="muted">To: <b>' + esc(state.giftRecipient.name) + '</b></p>' : '') +
    '<div class="fund-presets">' + [100, 500, 1000, 2000].map((n) =>
      '<button class="btn fund-preset' + (amt === n ? ' btn-gold' : '') + '" data-action="gift-preset" data-value="' + n + '">' + fmtNaira(n) + '</button>').join('') + '</div>' +
    '<label class="field"><span>Other amount</span><input type="text" id="gift-custom" inputmode="numeric" value="' + esc(state.giftCustom || '') + '"></label>' +
    '<label class="field"><span>Note (optional)</span><input type="text" id="gift-note" maxlength="60" value="' + esc(state.giftNote || '') + '"></label>' +
    (state.giftError ? '<div class="form-error">' + esc(state.giftError) + '</div>' : '') +
    '</div><div class="sheet-foot"><button class="btn btn-gold btn-block btn-big" data-action="gift-review">Review gift</button></div>';
}
function giftConfirmHtml() {
  const r = state.giftRecipient || {};
  return sheetHead('Send a gift') + '<div class="sheet-body wallet-hero">' +
    '<span class="avatar-dot">' + esc(initials(r.name || '?')) + '</span><h2>' + esc(r.name || '') + '</h2>' +
    '<div class="prize-amount">' + fmtNaira(state.giftAmount || 0) + '</div>' +
    (state.giftNote ? '<p class="muted">' + esc(state.giftNote) + '</p>' : '') +
    '<p class="muted">This comes out of your wallet and cannot be undone.</p>' +
    (state.giftError ? '<div class="form-error">' + esc(state.giftError) + '</div>' : '') +
    '</div><div class="sheet-foot"><button class="btn btn-gold btn-block btn-big" data-action="gift-send" ' + (state.giftBusy ? 'disabled' : '') + '>' +
    (state.giftBusy ? 'Sending...' : 'Send ' + fmtNaira(state.giftAmount || 0)) + '</button>' +
    '<button class="btn btn-block" data-action="gift-back">Back</button></div>';
}
function homeTabsHtml() {
  const tabs = [['play', '▶', 'Play'], ['wallet', '👛', 'Wallet'], ['ranks', '🏆', 'Ranks'], ['me', '👤', 'Me']];
  return '<nav class="home-tabs" role="tablist" aria-label="Home">' + tabs.map(([id, icon, label]) =>
    '<button type="button" role="tab" class="home-tab' + (state.homeTab === id ? ' on' : '') + '" aria-selected="' + (state.homeTab === id) + '" data-action="home-tab" data-tab="' + id + '">' +
    '<span aria-hidden="true">' + icon + '</span><span>' + label + (id === 'wallet' && state.giftBadge ? ' · ' + state.giftBadge + ' new gift' : '') + '</span></button>').join('') + '</nav>';
}
function renderHome() {
  if (location.pathname === '/fair-play' && window.WhotGaps) { $('#app').innerHTML = window.WhotGaps.renderFairPlay(topbarHtml(false)); return; }
  const signedIn = !!state.player;
  const heroCards = [
    { shape: 'circle', value: 7 }, { shape: 'star', value: 5 },
    { shape: 'whot', value: 20 }, { shape: 'triangle', value: 14 },
  ].map((c) => cardHtml(c)).join('');
  const open = state.openRooms || [];
  const roomsHtml = !state.openRoomsLoaded
    ? '<div class="empty-note">Loading open tables...</div>'
    : open.length ? open.slice(0, 3).map(openRoomRowHtml).join('')
      : '<div class="empty-note">No open tables right now. Create one and share the code with your friends.</div>';
  let lastCode = '';
  try { lastCode = localStorage.getItem('whot_last_room') || ''; } catch (e) {}
  const mine = (state.myRooms || []).slice();
  if (lastCode && !mine.some((r) => r.code === lastCode)) mine.unshift({ code: lastCode, stakeNaira: 0, players: '?', maxPlayers: '?' });
  const myRow = (r) => '<button class="btn btn-green btn-block btn-big" data-action="join-open" data-code="' + esc(r.code) + '">Continue ' + esc(r.code) +
    (r.stakeNaira ? ' · ' + fmtNaira(r.stakeNaira) + (r.paid ? ' paid' : '') : ' · Free') + ' · ' + esc(r.players) + '/' + esc(r.maxPlayers) + '</button>';
  const onlineCount = (state.onlinePlayers || []).filter((p) => p.id !== state.presenceId).length;
  let body = '';
  if (state.homeTab === 'wallet') body = walletTabHtml();
  else if (state.homeTab === 'ranks') body = leaderboardPanelHtml();
  else if (state.homeTab === 'me') {
    body = (signedIn
      ? '<div class="signin-row"><button type="button" class="profile-open" data-action="open-profile" aria-label="Open your profile"><span class="avatar-dot">' + esc(initials(state.player.name)) + '</span><span class="grow"><b>' + esc(state.player.name) + '</b><br><span class="small">' + esc(state.player.email) + '</span></span></button>' +
        '<button class="btn btn-sm" data-action="sign-out">Sign out</button></div>'
      : '<div class="signin-row"><span class="grow">Play free as a guest, or sign in.</span><button class="btn btn-sm btn-gold" data-action="open-auth">Sign in</button></div>') +
      streakPanelsHtml() + onlinePanelHtml() + howtoPanelHtml() +
      (window.WhotGaps ? window.WhotGaps.fairPlayLinkHtml('Fair play, shuffle check & payouts') : '') +
      '<p class="footer-note">Whot by <a href="https://kolopoly.fun">Kolopoly</a>. Free tables are for fun. Staked tables need sign in. Winnings go to your Whot wallet, and you can withdraw them to your bank from there.</p>';
  } else {
    const installBanner = window.WhotInstall ? window.WhotInstall.homeBannerHtml(deferredInstall) : '';
    body = installBanner + (!signedIn
      ? '<section class="hero hero-short"><div class="hero-cards" aria-hidden="true">' + heroCards + '</div><h1 class="wordmark">WHOT</h1>' +
        '<p class="hero-tag">Nigerian Whot with your people.</p></section>' +
        '<div class="signin-row"><span class="grow">Play free as a guest, or <b>sign in</b> to play for stakes and collect prizes.</span>' +
        '<button class="btn btn-sm btn-gold" data-action="open-auth">Sign in</button></div>' +
        '<label class="field"><span>Your name</span><input type="text" id="home-name" maxlength="24" autocomplete="name" placeholder="e.g. Tunde" value="' + esc(state.name) + '"></label>'
      : '') +
      (mine.length ? '<div class="panel compact-panel"><h2>Your tables</h2>' + myRow(mine[0]) +
        (mine.length > 1 ? '<button class="btn btn-block" data-action="my-tables-all">See all (' + mine.length + ')</button>' : '') + '</div>' : '') +
      '<button class="btn btn-gold btn-big qm-hero-btn" data-action="gaps-open-qm"><svg class="qm-bolt" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M13.5 1.5 4 13.2h6.1L9.2 22.5 20 10.2h-6.4l-.1-8.7z" stroke="currentColor" stroke-width="1" stroke-linejoin="round"/></svg>Quick match</button>' +
      '<div class="quick-actions"><button class="btn btn-big" data-action="open-create">Create table</button>' +
      '<button class="btn btn-green btn-big" data-action="open-join">Join by code</button></div>' +
      (!state.clipboardGranted && !state.demo ? '<button id="paste-join-chip" class="paste-chip" data-action="paste-join-chip">Paste game code</button>' : '') +
      '<div id="home-banners-slot" class="bnr-wrap" hidden></div>' +
      (window.WhotPush ? window.WhotPush.cardHtml() : '') +
      '<div class="panel compact-panel"><div class="row-flex"><h2 class="grow">Open tables</h2>' +
      '<button class="btn btn-sm" data-action="refresh-rooms" aria-label="Refresh open tables">↻ Refresh</button></div>' +
      '<div id="open-rooms">' + roomsHtml + '</div>' +
      (open.length > 3 ? '<button class="btn btn-block" data-action="open-tables-all">See all (' + open.length + ')</button>' : '') + '</div>' +
      '<button class="btn btn-block" data-action="online-all">' + onlineCount + ' players online</button>' +
      (window.WhotGaps ? window.WhotGaps.fairPlayLinkHtml('Fair play: real players, verifiable shuffle & payouts') : '');
  }
  $('#app').innerHTML = '<div class="wrap wrap-home">' + topbarHtml() + body + '</div>' + homeTabsHtml();
  paintWinningsChip();
  if (window.WhotBanners) window.WhotBanners.mountHome();
}

async function loadOpenRooms() {
  try { const d = await api('/api/rooms/mine'); state.myRooms = d.rooms || []; if (!state.room) renderHome(); } catch (e) {}
  if (state.demo) return;
  try {
    const data = await api('/api/rooms/open');
    state.openRooms = data.rooms || [];
  } catch (e) {
    state.openRooms = [];
  }
  state.openRoomsLoaded = true;
  const box = $('#open-rooms');
  if (box) {
    box.innerHTML = state.openRooms.length
      ? state.openRooms.slice(0, 3).map(openRoomRowHtml).join('')
      : '<div class="empty-note">No open tables right now. Create one and share the code with your friends.</div>';
  }
}

/* Patch one landing card in place. A full renderHome would replace
   #app, blur #home-name, drop the phone keyboard and wipe #join-code. */
function patchHomePanel(id, html) {
  const el = document.getElementById(id);
  if (el) el.outerHTML = html;
}
async function loadLeaderboard() {
  if (state.demo) {
    state.leaderboard = [
      { id: 'demo1', name: 'Adaeze', games: 12, wins: 7, streak: 3, bestStreak: 4, wonKobo: 540000 },
      { id: 'demo2', name: 'Chidi', games: 10, wins: 5, streak: 1, bestStreak: 2, wonKobo: 180000 },
      { id: 'demo3', name: 'Funke', games: 8, wins: 3, streak: 0, bestStreak: 2, wonKobo: 0 },
    ];
    state.leaderboardLoaded = true;
    return;
  }
  try {
    const data = await api('/api/leaderboard');
    state.leaderboard = data.players || [];
    try {
      const weekly = await api('/api/leaderboard?tab=week');
      state.weeklyLeaderboard = weekly.players || [];
      state.weeklyCupMeta = { weekKey: weekly.weekKey, lastWinner: weekly.lastWinner || null, prizeNote: weekly.prizeNote || '', cup: weekly.cup || null };
    } catch (e) { state.weeklyLeaderboard = []; }
    state.weeklyLoaded = true;
  } catch (e) {
    state.leaderboard = [];
  }
  state.leaderboardLoaded = true;
  if (!state.room && location.pathname === '/') {
    patchHomePanel('leaderboard-panel', leaderboardPanelHtml());
  }
}
function readName() {
  const input = $('#home-name');
  const name = (input ? input.value : state.name).trim();
  if (name) { state.name = name; store.set('whot_name', name); }
  return state.name;
}
function requireName() {
  const name = readName();
  if (!name) {
    toast('Please enter your name first.');
    const input = $('#home-name');
    if (input) input.focus();
    return '';
  }
  return name;
}

/* ---------------- Create table modal ---------------- */
function createStake() {
  const c = state.create;
  if (!c.staked) return 0;
  const custom = parseInt(c.customStake, 10);
  return Number.isFinite(custom) && c.customStake !== '' ? custom : c.stake;
}
function createSheetHtml() {
  const c = state.create;
  const stake = createStake();
  const house = Number(state.config.housePercent) || 10;
  const pot = stake * c.maxPlayers;
  const winnerGets = Math.round(pot * (1 - house / 100));
  const chips = [100, 200, 500, 1000, 2000, 5000].map((v) =>
    '<button type="button" class="stake-chip' + (c.staked && c.customStake === '' && c.stake === v ? ' on' : '') +
    '" data-action="stake-chip" data-value="' + v + '">' + fmtNaira(v) + '</button>').join('');

  let body = '';
  body += '<div class="seg-label">Table type</div><div class="seg" role="group" aria-label="Table type">' +
    '<button type="button" class="' + (!c.staked ? 'on' : '') + '" data-action="create-type" data-value="free">Free</button>' +
    '<button type="button" class="' + (c.staked ? 'on' : '') + '" data-action="create-type" data-value="staked">Staked ₦</button></div>';

  if (c.staked) {
    body += '<div class="seg-label">Stake per player</div><div class="stake-chips">' + chips + '</div>' +
      '<label class="field" style="margin-bottom:2px"><span>Or type your own stake (₦100 to ₦50,000)</span>' +
      '<input type="number" id="custom-stake" min="100" max="50000" step="50" inputmode="numeric" placeholder="e.g. 750" value="' + esc(c.customStake) + '"></label>';
    if (!state.player) {
      body += '<div class="form-ok" style="margin-top:10px">Staked tables need sign in so winnings can land in your Whot wallet, where you can withdraw them to your bank. We will ask you to sign in when you create the table.</div>';
    }
  }

  body += '<div class="seg-label">Players</div><div class="row-flex">' +
    '<div class="stepper"><button type="button" data-action="players-step" data-delta="-1" aria-label="Fewer players" ' + (c.maxPlayers <= 2 ? 'disabled' : '') + '>−</button>' +
    '<span class="count">' + c.maxPlayers + '</span>' +
    '<button type="button" data-action="players-step" data-delta="1" aria-label="More players" ' + (c.maxPlayers >= 6 ? 'disabled' : '') + '>+</button></div>' +
    '<span class="muted grow">2 to 6 players. ' + (c.staked ? 'No bots on staked tables.' : 'Bots can fill empty seats on free tables.') + '</span></div>';

  body += '<div class="seg-label">Who can join</div><div class="seg" role="group" aria-label="Who can join">' +
    '<button type="button" class="' + (!c.isPrivate ? 'on' : '') + '" data-action="create-privacy" data-value="open">Open table</button>' +
    '<button type="button" class="' + (c.isPrivate ? 'on' : '') + '" data-action="create-privacy" data-value="private">Private, code only</button></div>';

  body += '<div class="seg-label" id="create-rules">Rules</div><div class="seg" role="group" aria-label="Rules">' +
    '<button type="button" class="' + (c.mode === 'standard' ? 'on' : '') + '" data-action="create-mode" data-value="standard">Standard</button>' +
    '<button type="button" class="' + (c.mode === 'custom' ? 'on' : '') + '" data-action="create-mode" data-value="custom">Custom</button></div>';
  if (c.mode === 'custom') {
    body += '<div style="margin-top:10px">' + RULE_TOGGLES.map((t) => toggleRowHtml(t, c[t.key], 'create-toggle')).join('') + '</div>' +
      '<p class="muted small">Everyone sees these rules on the table. On staked tables they lock once the first player pays.</p>';
  } else {
    body += '<p class="muted small" style="margin-top:8px">1 Hold On, 2 Pick Two (you can block with a 2), 5 Pick Three, 8 Suspension, 14 General Market, 20 Whot.</p>';
  }

  if (c.staked) {
    body += '<div class="money-preview">' +
      '<div class="mp-row"><span>Stake each</span><b>' + fmtNaira(stake) + '</b></div>' +
      '<div class="mp-row"><span>Pot at a full table (' + c.maxPlayers + ' players)</span><b>' + fmtNaira(pot) + '</b></div>' +
      '<div class="mp-row"><span>House fee</span><b>' + house + '%</b></div>' +
      '<div class="mp-row total"><span>Winner gets</span><b>' + fmtNaira(winnerGets) + '</b></div></div>';
  }

  return sheetHead('Create table') +
    '<div class="sheet-body" id="create-body">' + body + '</div>' +
    '<div class="sheet-foot"><button class="btn btn-gold btn-block btn-big" data-action="create-submit">' +
    (c.staked ? 'Create staked table · ' + fmtNaira(stake) + ' each' : 'Create free table') + '</button></div>';
}
function openCreate() {
  if (!requireName()) return;
  openSheet(createSheetHtml());
  bindCustomStake();
}
function challengeSheetHtml() {
  const c = state.create;
  const t = state.challengeTarget || {};
  const stake = createStake();
  const chips = [100, 200, 500, 1000, 2000, 5000].map((v) =>
    '<button type="button" class="stake-chip' + (c.staked && c.customStake === '' && c.stake === v ? ' on' : '') +
    '" data-action="stake-chip" data-value="' + v + '">' + fmtNaira(v) + '</button>').join('');
  let body = '<p class="muted" style="margin-bottom:4px">Pick the game before you send the challenge to <b>' + esc(t.name || 'this player') + '</b>.</p>';
  body += '<div class="seg-label">Table type</div><div class="seg" role="group" aria-label="Table type">' +
    '<button type="button" class="' + (!c.staked ? 'on' : '') + '" data-action="create-type" data-value="free">Free</button>' +
    '<button type="button" class="' + (c.staked ? 'on' : '') + '" data-action="create-type" data-value="staked">Staked ₦</button></div>';
  if (c.staked) {
    body += '<div class="seg-label">Stake per player</div><div class="stake-chips">' + chips + '</div>' +
      '<label class="field" style="margin-bottom:2px"><span>Or type your own stake (₦100 to ₦50,000)</span>' +
      '<input type="number" id="custom-stake" min="100" max="50000" step="50" inputmode="numeric" placeholder="e.g. 750" value="' + esc(c.customStake) + '"></label>';
    if (!state.player) body += '<div class="form-ok" style="margin-top:10px">Staked games need sign in. Guests can only send free challenges.</div>';
    else if (t.guest) body += '<div class="form-ok" style="margin-top:10px">' + esc(t.name || 'This player') + ' is a guest, and guests cannot play staked games. Send a free challenge instead.</div>';
  }
  body += '<div class="seg-label">Players</div><div class="row-flex">' +
    '<div class="stepper"><button type="button" data-action="players-step" data-delta="-1" aria-label="Fewer players" ' + (c.maxPlayers <= 2 ? 'disabled' : '') + '>−</button>' +
    '<span class="count">' + c.maxPlayers + '</span>' +
    '<button type="button" data-action="players-step" data-delta="1" aria-label="More players" ' + (c.maxPlayers >= 6 ? 'disabled' : '') + '>+</button></div>' +
    '<span class="muted grow">2 to 6 players.</span></div>';
  body += '<div class="seg-label">Rules</div><div class="seg" role="group" aria-label="Rules">' +
    '<button type="button" class="' + (c.mode === 'standard' ? 'on' : '') + '" data-action="create-mode" data-value="standard">Standard</button>' +
    '<button type="button" class="' + (c.mode === 'custom' ? 'on' : '') + '" data-action="create-mode" data-value="custom">Custom</button></div>';
  if (c.mode === 'custom') body += '<div style="margin-top:10px">' + RULE_TOGGLES.map((x) => toggleRowHtml(x, c[x.key], 'create-toggle')).join('') + '</div>';
  const blocked = c.staked && (!state.player || t.guest);
  return sheetHead('Challenge ' + (t.name || '')) +
    '<div class="sheet-body" id="create-body">' + body + '</div>' +
    '<div class="sheet-foot"><button class="btn btn-gold btn-block btn-big" data-action="challenge-send" ' + (blocked || state.challengeBusy ? 'disabled' : '') + '>' +
    (state.challengeBusy ? 'Sending...' : 'Send challenge' + (c.staked ? ' · ' + fmtNaira(stake) + ' each' : ' · Free')) + '</button></div>';
}
function openChallengeOptions(id) {
  const p = (state.onlinePlayers || []).find((x) => x.id === id) || {};
  state.challengeTarget = { id, name: p.name || '', guest: String(id).startsWith('g_') };
  state.challengeSheet = true;
  state.create.isPrivate = true;
  openSheet(challengeSheetHtml());
  bindCustomStake();
}
function refreshChallenge() {
  const sheet = $('.sheet');
  if (!sheet) return;
  const body = $('#create-body');
  const scroll = body ? body.scrollTop : 0;
  sheet.innerHTML = challengeSheetHtml();
  const nb = $('#create-body');
  if (nb) nb.scrollTop = scroll;
  bindCustomStake();
}
function createRulesBody() {
  const c = state.create;
  return {
    mode: c.mode,
    noPick3: c.mode === 'custom' && c.noPick3,
    noBlockPick2: c.mode === 'custom' && c.noBlockPick2,
    eightHoldOn: c.mode === 'custom' && c.eightHoldOn,
    noWhot20: c.mode === 'custom' && c.noWhot20,
    noReshuffle: c.mode === 'custom' && c.noReshuffle,
    callLastCard: c.mode === 'custom' && c.callLastCard,
  };
}
async function sendChallenge() {
  const t = state.challengeTarget;
  if (!t || state.challengeBusy) return;
  const c = state.create;
  const stake = createStake();
  sendPresence();
  if (!c.staked) {
    presenceSend({ type: 'challenge', targetId: t.id, maxPlayers: c.maxPlayers, rules: createRulesBody() });
    state.challengeSheet = false;
    closeSheet();
    return;
  }
  if (stake < 100 || stake > 50000) { toast('Stake must be between ₦100 and ₦50,000.'); return; }
  if (!state.player) { toast('Sign in first to send a staked challenge.'); return; }
  if (t.guest) { toast('Guests cannot be challenged to a staked game.'); return; }
  // Staked: create the table through the normal create path (same stake and payment flow), then invite them to it.
  state.challengeBusy = true;
  refreshChallenge();
  try {
    const data = await api('/api/rooms', {
      body: { name: state.name || readName(), guestId: state.guestId, stakeNaira: stake, maxPlayers: c.maxPlayers, isPrivate: true, rules: createRulesBody() },
    });
    state.challengeBusy = false;
    state.challengeSheet = false;
    closeSheet();
    await enterRoom(data.room);
    presenceSend({ type: 'challenge', targetId: t.id, code: data.room.code });
    if (data.paidFromBalance) loadBalance();
  } catch (e) {
    state.challengeBusy = false;
    if (e.status === 401) { closeSheet(); openAuth(); }
    else refreshChallenge();
    toast(e.message);
    sfx('error');
  }
}
function refreshCreate() {
  if (state.challengeSheet) { refreshChallenge(); return; }
  const sheet = $('.sheet');
  if (!sheet) return;
  const body = $('#create-body');
  const scroll = body ? body.scrollTop : 0;
  sheet.innerHTML = createSheetHtml();
  const newBody = $('#create-body');
  if (newBody) newBody.scrollTop = scroll;
  bindCustomStake();
}
function bindCustomStake() {
  const input = $('#custom-stake');
  if (!input) return;
  input.addEventListener('input', () => {
    state.create.customStake = input.value.replace(/[^0-9]/g, '');
    const stake = createStake();
    const footBtn = $('.sheet-foot .btn');
    if (footBtn) footBtn.textContent = (state.challengeSheet ? 'Send challenge · ' : 'Create staked table · ') + fmtNaira(stake) + ' each';
    $$('.stake-chip').forEach((chip) => chip.classList.remove('on'));
  });
  input.addEventListener('change', refreshCreate);
}

/* ---------------- Sign in modal ---------------- */
function authSheetHtml() {
  const a = state.auth;
  let body = '';
  if (a.error) body += '<div class="form-error">' + esc(a.error) + '</div>';
  if (a.step === 'form') {
    body += '<p class="muted" style="margin-bottom:12px">Use the same email as Kolopoly. We send a 6 digit code to your inbox. No password to remember.</p>' +
      '<label class="field"><span>Your name</span><input type="text" id="auth-name" maxlength="24" autocomplete="name" value="' + esc(state.name) + '" placeholder="e.g. Tunde"></label>' +
      '<label class="field"><span>Email</span><input type="email" id="auth-email" autocomplete="email" value="' + esc(a.email) + '" placeholder="you@example.com"></label>';
    return sheetHead('Sign in') + '<div class="sheet-body">' + body + '</div>' +
      '<div class="sheet-foot"><button class="btn btn-gold btn-block btn-big" data-action="auth-request" ' + (a.busy ? 'disabled' : '') + '>' +
      (a.busy ? 'Sending code...' : 'Send my code') + '</button></div>';
  }
  body += '<p class="muted" style="margin-bottom:12px">We sent a 6 digit code to <b>' + esc(a.email) + '</b>. Type it here.</p>';
  if (a.devCode) body += '<div class="form-ok">Test mode code: <b>' + esc(a.devCode) + '</b></div>';
  body += '<label class="field"><span>6 digit code</span>' +
    '<input type="text" id="auth-code" class="code-input" maxlength="6" inputmode="numeric" autocomplete="one-time-code" placeholder="000000"></label>' +
    '<button class="btn btn-sm" data-action="auth-back">Use a different email</button>';
  return sheetHead('Check your email') + '<div class="sheet-body">' + body + '</div>' +
    '<div class="sheet-foot"><button class="btn btn-gold btn-block btn-big" data-action="auth-verify" ' + (a.busy ? 'disabled' : '') + '>' +
    (a.busy ? 'Signing in...' : 'Sign in') + '</button></div>';
}
function openAuth() {
  state.auth = { step: 'form', email: state.auth.email || '', devCode: '', error: '', busy: false };
  openSheet(authSheetHtml());
}
function refreshAuth() {
  const sheet = $('.sheet');
  if (sheet) sheet.innerHTML = authSheetHtml();
}

/* ---------------- Room helpers ---------------- */
function me(room) {
  return (room.players || []).find((p) => p.id === room.youId) || null;
}
function playerById(room, id) {
  return (room.players || []).find((p) => p.id === id) || null;
}
function isHost(room) { return room.youId && room.youId === room.hostId; }
function shareLink(room) { return location.origin + '/r/' + room.code; }

function moneyPanelHtml(room) {
  if (!room.stakeNaira) {
    return '<div class="money-preview" style="margin:0 0 14px"><div class="mp-row"><span>Table</span><b>Free</b></div>' +
      '<div class="mp-row"><span>Prize</span><b>Bragging rights</b></div></div>';
  }
  const paidCount = (room.players || []).filter((p) => p.paid).length;
  return '<div class="money-preview" style="margin:0 0 14px">' +
    '<div class="mp-row"><span>Stake each</span><b>' + fmtNaira(room.stakeNaira) + '</b></div>' +
    '<div class="mp-row"><span>Pot (' + paidCount + ' paid so far)</span><b>' + fmtKobo(room.potKobo) + '</b></div>' +
    '<div class="mp-row"><span>House fee</span><b>' + esc(room.housePercent) + '% · ' + fmtKobo(room.houseKobo) + '</b></div>' +
    '<div class="mp-row total"><span>Winner gets</span><b>' + fmtKobo(room.prizeKobo) + '</b></div></div>';
}

/* ---------------- Room lobby ---------------- */
function renderRoomLobby(room) {
  const mySeat = me(room);
  const host = isHost(room);
  const staked = room.stakeNaira > 0;
  const playersHtml = (room.players || []).map((p) => {
    const badges = [];
    if (p.isHost) badges.push('<span class="badge host">Host</span>');
    if (p.isBot) badges.push('<span class="badge bot">Bot</span>');
    if (staked && !p.isBot) {
      badges.push(p.paid ? '<span class="badge paid">Paid ✓</span>' : '<span class="badge unpaid">Not paid</span>');
      if (p.paid) badges.push(p.ready ? '<span class="badge paid">Ready ✓</span>' : '<span class="badge unpaid">Not ready</span>');
    }
    if (!p.connected && !p.isBot && !justJoined(p)) badges.push('<span class="badge off">Offline</span>');
    return '<div class="player-row"><span class="avatar-dot">' + esc(initials(p.name)) + '</span>' +
      '<span class="grow"><span class="p-name">' + esc(p.name) + (p.id === room.youId ? ' (you)' : '') + '</span>' +
      '<span class="p-meta" style="display:block">' + (p.isBot ? 'Computer player' : p.connected || justJoined(p) ? 'At the table' : 'Reconnecting...') + '</span>' +
      h2hLineHtml(p) + '</span>' +
      '<span class="chip-row" style="justify-content:flex-end">' + badges.join('') +
      (staked && state.player && mySeat && !p.isBot && !p.paid && p.id !== room.youId && !String(p.id).startsWith('g_') ? '<button class="btn btn-sm btn-gold" data-action="pay-seat" data-player-id="' + esc(p.id) + '">Pay their seat</button>' : '') +
      (host && room.status === 'lobby' && p.id !== room.youId ? '<button class="btn btn-sm" data-action="kick-player" data-player-id="' + esc(p.id) + '">Remove</button>' : '') +
      '</span></div>';
  }).join('');
  const emptySeats = Math.max(0, room.maxPlayers - (room.players || []).length);
  const emptyHtml = Array.from({ length: emptySeats }, () =>
    '<div class="seat-empty">Empty seat. Share the code to fill it.</div>').join('');

  let rulesHtml = '<div class="panel"><h2>Rules</h2>' + ruleChipsHtml(room.rules);
  if (room.rulesLocked) {
    rulesHtml += '<p class="muted" style="margin-top:9px">🔒 Rules locked. A player has paid, so the rules cannot change.</p>';
  } else if (host) {
    const r = room.rules || { mode: 'standard' };
    rulesHtml += '<div class="seg" style="margin-top:12px" role="group" aria-label="Rules">' +
      '<button type="button" class="' + (r.mode !== 'custom' ? 'on' : '') + '" data-action="room-mode" data-value="standard">Standard</button>' +
      '<button type="button" class="' + (r.mode === 'custom' ? 'on' : '') + '" data-action="room-mode" data-value="custom">Custom</button></div>';
    if (r.mode === 'custom') {
      rulesHtml += '<div style="margin-top:10px">' + RULE_TOGGLES.map((t) => toggleRowHtml(t, !!r[t.key], 'room-toggle')).join('') + '</div>';
    }
    rulesHtml += '<p class="muted small" style="margin-top:8px">' +
      (staked ? 'You can change the rules until the first player pays. Then they lock.' : 'Changes show for everyone at the table straight away.') + '</p>';
  }
  rulesHtml += '</div>';

  const humans = (room.players || []).filter((p) => !p.isBot);
  const allPaid = !staked || humans.every((p) => p.paid);
  const allConnected = !staked || humans.every((p) => p.connected);
  const allReady = !staked || humans.every((p) => p.ready);
  const waitingOn = staked ? humans.filter((p) => !p.connected || !p.ready).map((p) => p.name) : [];
  const enough = (room.players || []).length >= 2;
  let actions = '<div class="btn-stack">';
  if (room.status === 'cancelled') {
    actions += '<div class="form-ok" style="margin-bottom:12px">' + esc(room.voidReason || (staked ? 'This table was voided and all stakes were refunded.' : 'This table closed after 12 hours without play.')) + '</div>';
  }
  if (staked && mySeat && !mySeat.paid) {
    const winnings = state.player ? (room.winningsKobo || 0) : 0;
    const stakeKobo = room.stakeNaira * 100;
    actions += '<div class="panel" id="stake-choice" style="margin-bottom:12px"><h3>Pay your stake · ' + fmtNaira(room.stakeNaira) + '</h3>';
    if (winnings > 0) {
      actions += '<p class="muted" style="margin:6px 0 10px">Use balance: <b>' + fmtKobo(winnings) + '</b>. Choose how to pay. Nothing leaves your balance until you pick.</p>';
      if (winnings >= stakeKobo) {
        actions += '<button class="btn btn-green btn-big btn-block" data-action="pay-stake" data-use="balance" ' + (state.payBusy ? 'disabled' : '') + '>' +
          (state.payBusy ? 'Paying...' : 'Use balance · ' + fmtNaira(room.stakeNaira)) + '</button>' +
          '<p class="muted small" style="text-align:center;margin:6px 0 10px">Balance left after: ' + fmtKobo(winnings - stakeKobo) + '</p>';
      } else {
        actions += '<button class="btn btn-green btn-big btn-block" data-action="pay-stake" data-use="balance" ' + (state.payBusy ? 'disabled' : '') + '>' +
          (state.payBusy ? 'Opening payment...' : 'Use balance ' + fmtKobo(winnings) + ' + pay ' + fmtKobo(stakeKobo - winnings) + ' by card') + '</button>' +
          '<p class="muted small" style="text-align:center;margin:6px 0 10px">Your balance goes in first. If the card part fails, the balance part comes back.</p>';
      }
      actions += '<button class="btn btn-gold btn-big btn-block" data-action="pay-stake" data-use="full" ' + (state.payBusy ? 'disabled' : '') + '>' +
        (state.payBusy ? 'Opening payment...' : 'Pay full ' + fmtNaira(room.stakeNaira) + ' by card') + '</button>' +
        '<p class="muted small" style="text-align:center;margin-top:6px">Your balance stays untouched.</p>';
    } else {
      actions += '<button class="btn btn-gold btn-big btn-block" data-action="pay-stake" data-use="full" ' + (state.payBusy ? 'disabled' : '') + '>' +
        (state.payBusy ? 'Opening payment...' : 'Pay stake · ' + fmtNaira(room.stakeNaira)) + '</button>' +
        '<p class="muted small" style="text-align:center;margin-top:6px">You pay by card or transfer. If the game never starts, your stake comes back.</p>';
    }
    actions += '</div>';
  }
  if (room.status === 'lobby' && staked && mySeat && mySeat.paid && enough && allPaid && !mySeat.ready) {
    actions += '<button class="btn btn-green btn-big btn-block" data-action="ready-up">I\'m ready — start match</button>';
    actions += '<p class="muted small" style="text-align:center">Everyone has paid. Tap I\'m ready so the match can start.</p>';
  }
  if (host && room.status === 'lobby') {
    if (!staked && emptySeats > 0) {
      actions += '<button class="btn btn-block" data-action="add-bot">Add a bot to fill a seat</button>';
    }
    const hostCanStart = enough && allPaid && (!staked || (allConnected && humans.every((p) => p.id === room.youId || p.ready)));
    actions += '<button class="btn btn-green btn-big btn-block" data-action="start-game" ' + (!hostCanStart ? 'disabled' : '') + '>Start game</button>';
    if (!enough) actions += '<p class="muted small" style="text-align:center">You need at least 2 players to start.</p>';
    else if (!allPaid) actions += '<p class="muted small" style="text-align:center">Once everyone pays and is ready at the table, the match starts.</p>';
    else if (staked && !allReady) actions += '<p class="muted small" style="text-align:center">Waiting for ' + esc(waitingOn.join(', ')) + ' to be at the table and tap Ready.</p>';
  } else if (room.status === 'lobby') {
    const waitMsg = !staked
      ? 'Waiting for the host to start the game...'
      : !allPaid
        ? 'Pay your stake above. The match starts once everyone has paid and is ready at the table.'
        : mySeat && mySeat.ready && waitingOn.length
          ? 'You are ready. Waiting for ' + waitingOn.join(', ') + ' to tap Ready...'
          : 'Tap I\'m ready above when you are at the table.';
    actions += '<p class="muted" style="text-align:center">' + esc(waitMsg) + '</p>';
  }
  actions += '<button class="btn btn-block" data-action="leave-room">' + (room.status === 'cancelled' ? 'Back to lobby' : 'Leave table') + '</button></div>';

  $('#app').innerHTML = '<div class="wrap">' + topbarHtml() +
    '<div class="room-code-box"><span class="grow"><span class="small" style="letter-spacing:.1em;text-transform:uppercase;font-weight:600;color:rgba(255,246,227,.8)">Table code</span>' +
    '<span class="room-code" style="display:block">' + esc(room.code) + '</span>' +
    '<span class="small" style="color:rgba(255,246,227,.85)">' + (room.isPrivate ? 'Private table. Only people with the code can join.' : 'Open table. Anyone can join from the lobby.') + '</span></span>' +
    '<button class="btn btn-gold" data-action="copy-link">Copy link</button></div>' +
    (window.WhotGaps ? '<div class="lobby-share-row">' + window.WhotGaps.lobbyWhatsAppBtnHtml(room, shareLink(room)) + '</div>' : '') +
    (window.WhotGaps ? window.WhotGaps.quickMatchWaitHtml(room, host) : '') +
    moneyPanelHtml(room) +
    (staked && window.WhotGaps ? window.WhotGaps.fairPlayLinkHtml('Fair play: real opponents, verifiable shuffle & refunds') : '') +
    (room.paidFromBalance ? '<div class="form-ok" style="margin-bottom:12px">' +
      ((room.paidBalanceKobo || 0) >= room.stakeNaira * 100
        ? 'Paid from your balance. Balance left: ' + fmtKobo(room.winningsKobo || 0) + '.'
        : 'Paid ' + fmtKobo(room.paidBalanceKobo || 0) + ' from your balance and the rest by card. Balance left: ' + fmtKobo(room.winningsKobo || 0) + '.') +
      '</div>' : '') +
    actions +
    (state.lobbyToast ? '<div class="toast lobby-toast" role="status">' + esc(state.lobbyToast) + '</div>' : '') +
    '<div class="panel"><h2>Players · ' + (room.players || []).length + ' of ' + room.maxPlayers + '</h2>' +
    '<div style="margin-top:10px">' + playersHtml + emptyHtml + '</div></div>' +
    rulesHtml +
    '<p class="footer-note">Share link: ' + esc(shareLink(room)) + '</p></div>';
}

/* ---------------- Table ---------------- */
function oppHtml(p, room) {
  const badges = [];
  if (p.lastCard && !p.eliminated) badges.push('<span class="badge last">Last Card!</span>');
  if (p.isBot) badges.push('<span class="badge bot">Bot</span>');
  if (!p.connected && !p.isBot && !justJoined(p)) badges.push('<span class="badge off">Offline</span>');
  if (p.eliminated) badges.push('<span class="badge off">Out</span>');
  if (p.winStreak >= 3) badges.push('<span class="badge flame">🔥' + esc(p.winStreak) + '</span>');
  const fan = p.eliminated ? '' :
    '<div class="opp-fan">' + cardBackHtml() + cardBackHtml() + cardBackHtml() +
    '<span class="opp-count" aria-label="' + p.cardCount + ' cards">' + esc(p.cardCount) + '</span></div>';
  return '<div class="opp' + (p.isTurn ? ' is-turn' : '') + (p.eliminated ? ' eliminated' : '') + '" data-player-id="' + esc(p.id) + '">' +
    fan +
    '<div class="opp-name">' + (p.topBadge ? esc(p.topBadge.icon) + ' ' : '') + esc(p.name) + '</div>' +
    '<div class="opp-badges">' + badges.join('') + '</div></div>';
}

function justJoined(p) {
  if (!p || p.connected || p.isBot || !p.joinedAt) return false;
  return Date.now() + state.serverOffset - p.joinedAt < 2500;
}
function pendingText(room) {
  const g = room.game;
  if (!g || !g.pendingPick) return '';
  const mine = g.currentPlayerId === room.youId;
  const kindWord = g.pendingKind === 'pick3' || g.pendingPick >= 3 && g.pendingKind !== 'pick2' ? 'Pick Three' : 'Pick Two';
  if (!mine) {
    const who = playerById(room, g.currentPlayerId);
    return kindWord + '! ' + (who ? esc(who.name) : 'Next player') + ' must pick ' + g.pendingPick + '.';
  }
  if (g.pendingKind === 'pick2' && !(room.rules && room.rules.noBlockPick2)) {
    return 'Pick Two! Play a 2 to block, or tap Market to pick ' + g.pendingPick + '.';
  }
  return kindWord + '! Tap Market to pick ' + g.pendingPick + ' cards.';
}

function discardTilt(card) {
  const id = String((card && card.id) || '');
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) % 997;
  return ((h % 81) / 10 - 4).toFixed(1);
}

let pipRoom = null, pipCanvas = null, pipVideo = null;
function pipDraw() {
  if (!pipCanvas) { pipCanvas = document.createElement('canvas'); pipCanvas.width = 640; pipCanvas.height = 400; }
  const c = pipCanvas.getContext('2d'), room = pipRoom, g = (room && room.game) || {};
  c.fillStyle = '#0B2A2A'; c.fillRect(0, 0, 640, 400);
  c.fillStyle = '#FFB800'; c.font = '800 44px sans-serif'; c.fillText('WHOT', 32, 64);
  c.fillStyle = '#fff'; c.font = '600 30px sans-serif';
  const turn = room && room.players ? (room.players.find((p) => p.id === g.currentPlayerId) || {}).name : '';
  c.fillText(room ? (room.status === 'finished' ? 'Game finished' : g.currentPlayerId === room.youId ? 'Your turn!' : (turn || 'Waiting') + ' is playing') : 'Whot', 32, 130);
  if (g.topCard) {
    c.fillStyle = '#fff'; c.beginPath(); c.roundRect(32, 170, 150, 210, 18); c.fill();
    c.fillStyle = '#10201c'; c.font = '800 64px sans-serif'; c.fillText(String(g.topCard.value), 62, 250);
    c.font = '600 28px sans-serif'; c.fillText(String(g.topCard.shape).toUpperCase(), 48, 320);
    c.fillStyle = '#fff'; c.font = '600 30px sans-serif';
    c.fillText('Market: ' + (g.marketCount == null ? '?' : g.marketCount), 230, 240);
    c.fillText('Your cards: ' + ((g.yourHand || []).length), 230, 300);
    if (g.calledShape) c.fillText('Called: ' + g.calledShape, 230, 355);
  }
}
async function pipStart() {
  pipDraw();
  if (!pipVideo) {
    pipVideo = document.createElement('video');
    pipVideo.muted = true; pipVideo.playsInline = true;
    pipVideo.srcObject = pipCanvas.captureStream(2);
    pipVideo.style.cssText = 'position:fixed;width:2px;height:2px;opacity:0;pointer-events:none';
    document.body.appendChild(pipVideo);
  }
  try {
    await pipVideo.play();
    if (pipVideo.requestPictureInPicture) await pipVideo.requestPictureInPicture();
    else if (pipVideo.webkitSetPresentationMode) pipVideo.webkitSetPresentationMode('picture-in-picture');
    else toast('Mini table is not supported on this phone.');
  } catch (e) { toast('Mini table could not start here.'); }
}

function renderTable(room) {
  pipRoom = room; if (pipVideo) pipDraw();
  const g = room.game || {};
  const mySeat = me(room);
  const opponents = (room.players || []).filter((p) => p.id !== room.youId);
  const myTurn = g.currentPlayerId === room.youId && room.status === 'playing' && !room.paused;
  const playable = new Set(g.playableIds || []);
  const top = g.topCard || { shape: 'circle', value: 1 };
  const topChanged = state.lastTopId !== null && g.topCard && state.lastTopId !== g.topCard.id;
  const hand = g.yourHand || [];

  const n = hand.length;
  const cardW = window.innerHeight <= 700 ? 62 : 74;
  const avail = Math.min(window.innerWidth, 480) - 58;
  const fits = n <= 7;
  const step = n > 1
    ? (fits ? Math.min(cardW + 7, (avail - cardW) / (n - 1)) : Math.round(cardW * 0.6))
    : cardW;
  const overlap = Math.round(step - cardW);
  const mid = (n - 1) / 2;
  const handHtml = hand.map((card, i) => {
    const can = myTurn && playable.has(card.id);
    const isNew = !state.knownHandIds.has(card.id);
    const rot = ((i - mid) * (fits ? 3.4 : 2)).toFixed(1);
    const arc = Math.round(Math.abs(i - mid) * Math.abs(i - mid) * 1.6);
    return '<button type="button" class="hand-card' + (isNew ? ' deal-in' : '') + '"' +
      ' style="margin-left:' + (i === 0 ? 0 : overlap) + 'px;--rot:' + rot + 'deg;--arc:' + arc + 'px;z-index:' + (i + 1) +
      ';animation-delay:' + (isNew ? Math.min(i * 60, 420) : 0) + 'ms"' +
      ' data-action="play-card" data-card-id="' + esc(card.id) + '"' +
      ' aria-label="Play ' + esc(cardName(card)) + '">' + cardHtml(card) + '</button>';
  }).join('');

  const turnWho = playerById(room, g.currentPlayerId);
  let banner = '';
  if (room.status === 'finished') banner = 'Game finished';
  else if (room.paused) banner = 'Game paused';
  else if (myTurn) banner = "It's your turn";
  else if (turnWho) banner = esc(turnWho.name) + ' is playing...';

  const called = g.calledShape
    ? '<span class="called-badge">' + shapeSvg(g.calledShape, 19) + esc(SHAPE_LABEL[g.calledShape]) + ' called</span>'
    : '';
  const pending = pendingText(room);

  const prevScroll = (() => { const el = $('.hand-scroll'); return el ? el.scrollLeft : null; })();

  $('#app').innerHTML = '<div class="table-wrap' + (teaseOpen ? ' tease-open' : '') + '">' +
    '<div class="topbar table-topbar' + (room.status === 'finished' ? ' finished-topbar' : '') + '">' + brandHtml() +
    '<div class="top-actions">' + (room.status === 'finished' ? streakChipHtml() + winningsChipHtml() : '') +
    '<span class="chip gold">' + esc(room.code) + '</span>' +
    (room.status === 'playing' && !room.paused
      ? '<button class="btn btn-sm pause-btn" data-action="pause-request" ' + (room.pauseVote ? 'disabled' : '') + '>Pause</button>'
      : '') +
    '<button class="btn btn-sm" data-action="pip-open">Mini</button>' + muteBtnHtml() +
    '<button class="icon-btn" data-action="leave-room" aria-label="Leave table">✕</button></div></div>' +

    '<div class="opponents' + (opponents.length > 3 ? ' many' : '') + '">' + opponents.map((p) => oppHtml(p, room)).join('') + '</div>' +

    '<div class="table-feed" id="table-feed" role="log" aria-live="polite" data-action="feed-open" aria-label="Table feed, tap for full history">' +
    (state.feed || []).slice(window.innerHeight <= 700 ? -2 : -3).map((e, i, arr) =>
      '<div class="feed-line' + (i === arr.length - 1 ? ' newest' : '') + (e.seq === state.feedNewSeq ? ' feed-in' : '') + '">' + esc(e.text) + '</div>').join('') +
    '</div>' +    '<div class="table-centre">' +
    ruleChipsHtml(room.rules, true) +
    '<div class="piles">' +
    '<div class="pile"><button type="button" class="market-btn' + (myTurn ? ' can-draw' : '') + '" data-action="draw-card" ' +
    'aria-label="Market, ' + esc(g.marketCount == null ? '' : g.marketCount) + ' cards. ' + (myTurn ? 'Tap to pick a card.' : '') + '">' +
    cardBackHtml() + '<span class="market-count">' + esc(g.marketCount == null ? '?' : g.marketCount) + '</span></button>' +
    '<div class="pile-label">Market</div></div>' +
    '<div class="pile"><div class="discard-slot"><div class="discard-tilt" style="transform:rotate(' + discardTilt(top) + 'deg)">' +
    cardHtml(top, topChanged ? 'pop' : '') + '</div>' + called + '</div>' +
    '<div class="pile-label">Play on this</div></div>' +
    '</div></div>' +

    (window.WhotGaps ? window.WhotGaps.lastCardBarHtml(room) : '') +
    '<div class="turn-zone">' +
    (pending ? '<div class="pending-banner" role="alert">' + pending + '</div>' : '') +
    '<div class="turn-line"><div class="turn-main">' +
    '<div class="turn-banner' + (myTurn ? ' yours' : '') + '">' + banner + '</div>' +
    '<div class="timer-track" aria-hidden="true"><div class="timer-fill" id="timer-fill"></div></div>' +
    '</div><button type="button" class="tease-fab" data-action="tease-open" aria-label="Tease them" aria-expanded="' + (teaseOpen ? 'true' : 'false') + '">💬</button></div>' +
    '</div>' +

    teaseStripHtml() +
    '<div class="hand-zone">' +
    '<div class="you-row"><span class="avatar-dot">' + esc(initials(mySeat ? mySeat.name : state.name)) + '</span>' +
    '<span class="you-name">' + (mySeat && mySeat.topBadge ? esc(mySeat.topBadge.icon) + ' ' : '') +
    esc(mySeat ? mySeat.name : state.name) + ' (you)' +
    (mySeat && mySeat.winStreak >= 3 ? ' <span class="badge flame">🔥' + esc(mySeat.winStreak) + '</span>' : '') + '</span>' +
    (mySeat && mySeat.lastCard ? '<span class="badge last">Last Card!</span>' : '') +
    '<span class="spacer"></span>' +
    '<span class="chip dark">' + hand.length + (hand.length === 1 ? ' card' : ' cards') + '</span>' +
    '</div>' +
    '<div class="hand-wrap" id="hand-wrap"><div class="hand-scroll' + (fits ? ' fits' : ' scrolls') + '" id="hand-scroll">' + (handHtml || '<div class="hand-hint">No cards in hand.</div>') + '</div></div>' +
    (room.status === 'finished' ? '' :
      '<div class="hand-hint">' + (myTurn
        ? (g.pendingPick ? 'Block with a 2, or tap Market to pick.' : 'Tap a card to play it, or pick from Market.')
        : 'Waiting for your turn.') + '</div>') +
    '</div></div>' +
    (room.pauseVote && room.pauseVote.awaitingYou ? pauseVoteHtml(room) : '') +
    (room.pauseVote && room.pauseVote.mine
      ? '<div class="pause-waiting" role="status">Pause requested. Waiting for the table to agree...</div>' : '') +
    (room.paused ? pauseOverlayHtml(room) : '') +
    (room.status === 'finished' ? winOverlayHtml(room) : '');

  state.lastTopId = g.topCard ? g.topCard.id : state.lastTopId;
  state.knownHandIds = new Set(hand.map((c) => c.id));
  const hs = $('#hand-scroll');
  if (hs && prevScroll !== null) hs.scrollLeft = prevScroll;
  bindHandGestures();
  updateTimer();
  if (window.WhotVoice) window.WhotVoice.syncTable(room);
}

/* Real-life hand: swipe sideways through the fan with momentum, the
   card under your thumb lifts as you glide, and a playable card can
   be flicked upward onto the discard pile. Horizontal swiping and
   vertical flicking never fight: touch-action pan-x gives sideways
   motion to the scroller, upward motion to the card. */
let suppressCardClick = 0;
let activeHandDrag = null;
let handDocBound = false;
function playCardById(el, cardId) {
  const room = state.room;
  if (!room || room.status === 'finished') return;
  const g = room.game || {};
  const card = (g.yourHand || []).find((c) => String(c.id) === String(cardId));
  if (!card) return;
  const playable = new Set((g.playableIds || []).map(String));
  if (g.currentPlayerId !== room.youId) { toast('Wait for your turn.'); return; }
  if (!playable.has(String(cardId))) {
    const topName = g.topCard && g.topCard.shape === 'whot' && g.calledShape ? 'Whot (' + SHAPE_LABEL[g.calledShape] + ')' : cardName(g.topCard);
    const hint = document.querySelector('.hand-hint');
    if (hint) { const old = hint.textContent; hint.textContent = "That card can't go on " + topName; setTimeout(() => { if (hint.isConnected) hint.textContent = old; }, 2000); }
    const targetEl = (el && el.isConnected) ? el : document.querySelector('.hand-card[data-card-id="' + CSS.escape(String(cardId)) + '"]');
    if (targetEl && !reducedMotion()) { targetEl.classList.add('reject'); setTimeout(() => targetEl.classList.remove('reject'), 350); }
    sfx('error');
    return;
  }
  if (state.lastPlayedId === card.id && Date.now() - (state.lastPlayedAt || 0) < 350) return;
  if (card.shape === 'whot') { openShapePicker(card.id); return; }
  state.lastPlayedId = card.id;
  state.lastPlayedAt = Date.now();
  const targetEl = (el && el.isConnected) ? el : document.querySelector('.hand-card[data-card-id="' + CSS.escape(String(cardId)) + '"]');
  sfx('play');
  if (targetEl) flyCard(targetEl, $('.discard-slot'));
  setTimeout(() => wsSend({ type: 'play', cardId: card.id }), 150);
}
function updateHandCues() {
  const wrap = $('#hand-wrap');
  const hs = $('#hand-scroll');
  if (!wrap || !hs) return;
  const max = hs.scrollWidth - hs.clientWidth;
  wrap.classList.toggle('can-left', hs.scrollLeft > 8);
  wrap.classList.toggle('can-right', max > 8 && hs.scrollLeft < max - 8);
}
function finishHandDrag(ev, cancelled) {
  if (!activeHandDrag || ev.pointerId !== activeHandDrag.id) return;
  const done = activeHandDrag;
  activeHandDrag = null;
  const hs = $('#hand-scroll');
  if (hs) $$('.hand-card.thumb-focus', hs).forEach((c) => c.classList.remove('thumb-focus'));
  const slot = $('.discard-slot');
  if (slot) slot.classList.remove('drop-glow');
  const dx = ev.clientX - done.x0;
  const dy = ev.clientY - done.y0;
  const scrolled = hs ? Math.abs(hs.scrollLeft - done.scrollLeft0) : 0;
  if (done.mode === 'flick') {
    const fastFlick = done.vy < -0.5 && dy < -24;
    if (done.cardEl && done.cardEl.isConnected) {
      done.cardEl.classList.remove('flicking');
      done.cardEl.style.transform = '';
    }
    suppressCardClick = Date.now() + 400;
    if (!cancelled && done.cardId && (dy < -50 || fastFlick) &&
        !(state.room && state.room.status === 'finished')) {
      playCardById(done.cardEl, done.cardId);
    }
  } else if (done.mode === 'swipe') {
    suppressCardClick = Date.now() + 250;
  } else if (!cancelled && done.cardId && Math.abs(dx) <= 22 && Math.abs(dy) <= 24 && scrolled <= 10 &&
      !(state.room && state.room.status === 'finished')) {
    // Direct single-tap play on pointerup: survives iOS Safari micro-drift
    // and DOM re-renders mid-tap without waiting for a fragile click event.
    suppressCardClick = Date.now() + 400;
    playCardById(done.cardEl, done.cardId);
  }
  updateHandCues();
}
function bindHandGestures() {
  const hs = $('#hand-scroll');
  if (!hs) return;
  updateHandCues();
  hs.addEventListener('scroll', updateHandCues, { passive: true });
  if (!handDocBound) {
    handDocBound = true;
    document.addEventListener('pointerup', (ev) => finishHandDrag(ev, false));
    document.addEventListener('pointercancel', (ev) => finishHandDrag(ev, true));
  }
  hs.addEventListener('pointerdown', (ev) => {
    if (ev.button != null && ev.button !== 0) return;
    const cardEl = ev.target.closest('.hand-card');
    activeHandDrag = {
      id: ev.pointerId,
      cardEl,
      cardId: cardEl ? cardEl.dataset.cardId : null,
      scrollLeft0: hs.scrollLeft,
      x0: ev.clientX, y0: ev.clientY, t0: performance.now(),
      lastY: ev.clientY, lastT: performance.now(), vy: 0,
      mode: null,
    };
  });
  hs.addEventListener('pointermove', (ev) => {
    const drag = activeHandDrag;
    if (!drag || ev.pointerId !== drag.id) return;
    const dx = ev.clientX - drag.x0;
    const dy = ev.clientY - drag.y0;
    const now = performance.now();
    if (now > drag.lastT) drag.vy = (ev.clientY - drag.lastY) / (now - drag.lastT);
    drag.lastY = ev.clientY;
    drag.lastT = now;
    if (!drag.mode) {
      const canScroll = hs.scrollWidth > hs.clientWidth + 4;
      if (drag.cardEl && dy < -24 && Math.abs(dy) > Math.abs(dx) * 1.4) {
        drag.mode = 'flick';
        drag.cardEl.classList.add('flicking');
        const slot = $('.discard-slot');
        if (slot) slot.classList.add('drop-glow');
        $$('.hand-card.thumb-focus', hs).forEach((c) => c.classList.remove('thumb-focus'));
      } else if (canScroll && Math.abs(dx) > 22 && Math.abs(dx) >= Math.abs(dy)) {
        drag.mode = 'swipe';
      }
    }
    if (drag.mode === 'flick' && drag.cardEl && drag.cardEl.isConnected) {
      const lift = Math.max(dy, -170);
      drag.cardEl.style.transform =
        'translateY(calc(var(--arc, 0px) - 17px + ' + lift + 'px)) rotate(var(--rot, 0deg)) scale(1.07)';
    } else if (drag.mode === 'swipe') {
      const under = document.elementFromPoint(ev.clientX, ev.clientY);
      const cardEl = under && under.closest ? under.closest('.hand-card') : null;
      $$('.hand-card.thumb-focus', hs).forEach((c) => {
        if (c !== cardEl) c.classList.remove('thumb-focus');
      });
      if (cardEl) cardEl.classList.add('thumb-focus');
    }
  });
}
function pauseVoteHtml(room) {
  return '<div class="table-overlay" role="alertdialog" aria-label="Pause request"><div class="overlay-card">' +
    '<h2>Pause the game?</h2>' +
    '<p class="muted" style="margin-top:8px"><b>' + esc(room.pauseVote.byName) + '</b> wants to pause the table. ' +
    'The turn timer freezes for everyone until someone resumes.</p>' +
    '<div class="btn-stack" style="margin-top:14px">' +
    '<button class="btn btn-gold btn-big btn-block" data-action="pause-approve">Approve pause</button>' +
    '<button class="btn btn-block" data-action="pause-decline">Decline</button></div>' +
    '</div></div>';
}
function pauseOverlayHtml(room) {
  if (room.pauseKind === 'vote') {
    return '<div class="table-overlay" role="alertdialog" aria-label="Game paused"><div class="overlay-card">' +
      '<h2>Paused</h2>' +
      '<p class="muted" style="margin-top:8px">The table agreed to a break. The turn timer is frozen. ' +
      'Tap Resume when everyone is ready.</p>' +
      '<div class="btn-stack" style="margin-top:14px">' +
      '<button class="btn btn-gold btn-big btn-block" data-action="resume-game">Resume</button>' +
      '<button class="btn btn-block" data-action="leave-room">Leave table</button></div>' +
      '</div></div>';
  }
  if (room.pauseKind === 'offline') {
    return '<div class="table-overlay" role="alertdialog" aria-label="Game paused"><div class="overlay-card">' +
      '<h2>Timer frozen</h2>' +
      '<p class="muted" style="margin-top:8px"><b>' + esc(room.pausedForName || 'A player') + '</b> is offline. ' +
      'Their turn timer is frozen exactly where it stopped and resumes when they reconnect. No bot takes the seat.</p>' +
      '<div class="btn-stack" style="margin-top:14px"><button class="btn btn-block" data-action="leave-room">Leave table</button></div>' +
      '</div></div>';
  }
  return '<div class="table-overlay" role="alertdialog" aria-label="Game paused"><div class="overlay-card">' +
    '<h2>Game paused</h2>' +
    '<p class="muted" style="margin-top:8px">Waiting for <b>' + esc(room.pausedForName || 'a player') + '</b> to reconnect. ' +
    'This is a staked table, so no bot takes a paid seat. The game continues when they return, or the table is settled by the house rules if time runs out.</p>' +
    '<div class="pause-count" id="pause-count">--</div>' +
    '<p class="muted small">seconds left to reconnect</p>' +
    '<div class="btn-stack" style="margin-top:14px"><button class="btn btn-block" data-action="leave-room">Leave table</button></div>' +
    '</div></div>';
}

function winOverlayHtml(room) {
  const g = room.game || {};
  const iWon = room.winnerId && room.winnerId === room.youId;
  const staked = room.stakeNaira > 0;
  const countFinish = g.finishReason === 'count' || g.finishReason === 'market' || (g.handValues && Object.keys(g.handValues).length && g.finishReason !== 'checkup');
  let html = '<div class="table-overlay result-overlay" role="dialog" aria-label="Game result"><div class="overlay-card">';
  if (!countFinish) html += '<div class="checkup-word">CHECK UP!</div>';
  html += '<h2 style="margin-top:6px">' + (iWon ? 'You win, ' + esc(room.winnerName || '') + '!' : esc(room.winnerName || 'Winner') + ' wins') + '</h2>';
  if (countFinish) {
    html += '<div class="count-title">Market empty — cards tendered</div>';
  }
  html += '<p class="muted" style="margin-top:6px">' + (countFinish
    ? 'The Market hit 0, so everyone tendered their cards. Lowest total wins. Star cards count double and Whot counts 20.'
    : (iWon ? 'You played your last card. Clean finish.' : 'They played their last card.')) + '</p>';

  if (countFinish && g.handValues) {
    const ranked = (room.players || [])
      .filter((p) => g.handValues[p.id] != null)
      .sort((a, b) => (g.handValues[a.id] - g.handValues[b.id]) ||
        (((g.tenderedHands || {})[a.id] || []).length - ((g.tenderedHands || {})[b.id] || []).length));
    const rows = ranked.map((p, i) => {
      const v = g.handValues[p.id];
      const cards = ((g.tenderedHands || {})[p.id] || []).map((card) =>
        '<span class="tender-pill" style="color:' + (SHAPE_COLOR[card.shape] || '#17211d') + '">' +
        esc(card.shape === 'whot' ? 'Whot 20' : SHAPE_LABEL[card.shape] + ' ' + card.value) + '</span>').join('');
      return '<div class="count-row tender-row' + (p.id === room.winnerId ? ' winner' : '') + '">' +
        '<div class="tender-head"><span>' + (i + 1) + '. ' + esc(p.name) +
        (p.id === room.winnerId ? ' 🏆' : '') + '</span><b>' + esc(v) + ' points</b></div>' +
        (cards ? '<div class="tender-cards">' + cards + '</div>' : '<div class="tender-cards"><span class="muted small">No cards left</span></div>') +
        '</div>';
    }).join('');
    if (rows) html += '<div class="count-list">' + rows + '</div>';
  }

  if (staked) {
    html += '<p class="muted" style="margin-top:10px">Prize from a pot of ' + fmtKobo(room.potKobo) +
      ' after ' + esc(room.housePercent) + '% house fee</p>' +
      '<div class="prize-amount">' + fmtKobo(room.prizeKobo) + '</div>';
  }

  if (iWon && staked) html += winningsPanelHtml(true);
  else if (staked) {
    html += '<p class="muted" style="margin-top:10px">' + esc(room.winnerName || 'The winner') + ' has the prize in their balance.</p>';
  }

  const rivalLines = (room.players || []).filter((p) => p.id !== room.youId && !p.isBot && p.h2h && p.h2h.games > 0)
    .map((p) => '<div class="h2h-finish-line">' + h2hLineHtml(p) + '</div>').join('');
  if (rivalLines) html += '<div style="margin-top:14px">' + rivalLines + '</div>';
  if (window.WhotInstall) html += window.WhotInstall.postGamePromptHtml();
  html += '<div class="btn-stack" style="margin-top:14px">';
  if (iWon) {
    html += '<button class="btn btn-green btn-big btn-block" data-action="share-win">Share win card</button>';
    if (window.WhotGaps) html += window.WhotGaps.winWhatsAppBtnHtml(room);
  }
  if (isHost(room)) {
    html += '<button class="btn btn-gold btn-big btn-block" data-action="rematch">' +
      (staked ? 'Rematch, same stake' : 'Rematch') + '</button>';
  } else {
    html += '<p class="muted small">The host can start a rematch. You will go back to the table lobby.</p>';
  }
  if (room.fairness) html += '<button class="btn btn-block" data-action="fairness-open">Check the shuffle</button>';
  html += '<button class="btn btn-block" data-action="leave-room">Back to lobby</button></div>';
  html += '</div></div>';
  return html;
}

function collectBoxHtml(room) {
  let html = '<div class="collect-box"><h3>Collect your prize</h3>';
  if (state.collectMsg) html += '<div class="form-ok">' + esc(state.collectMsg) + '</div>';
  if (room.payoutStatus && room.payoutStatus !== 'none') {
    const words = {
      queued: 'Your prize is in the payout queue. We pay to your bank and email you when it lands.',
      pending: 'Your prize is in the payout queue. We pay to your bank and email you when it lands.',
      processing: 'Your prize is being sent to your bank now.',
      sent: 'Your prize has been sent to your bank.',
      paid: 'Your prize has been paid to your bank. Enjoy.',
      failed: 'The payout hit a problem. Check your bank details below and collect again.',
    };
    html += '<div class="form-ok">' + esc(words[room.payoutStatus] || ('Payout status: ' + room.payoutStatus)) + '</div>';
  }
  if (room.bank) {
    html += '<div class="bank-saved">🏦 <b>' + esc(room.bank.bankName) + '</b><br>' +
      esc(room.bank.accountName) + ' · account ending ' + esc(room.bank.last4) + '</div>';
  } else {
    const banks = state.banks || [];
    html += '<p class="muted small" style="margin-bottom:10px">Add the Nigerian bank account where we should send your prize. We check the account name before anything is paid.</p>' +
      '<label class="field"><span>Bank</span><select id="bank-select">' +
      '<option value="">' + (banks.length ? 'Choose your bank' : 'Loading banks...') + '</option>' +
      banks.map((b) => '<option value="' + esc(b.code) + '">' + esc(b.name) + '</option>').join('') +
      '</select></label>' +
      '<label class="field"><span>Account number (10 digits)</span>' +
      '<input type="text" id="bank-account" maxlength="10" inputmode="numeric" autocomplete="off" placeholder="0123456789"></label>' +
      '<button class="btn btn-block" data-action="save-bank" ' + (state.collectBusy ? 'disabled' : '') + '>' +
      (state.collectBusy ? 'Checking account...' : 'Save and verify bank') + '</button>';
  }
  const done = ['queued', 'pending', 'processing', 'sent', 'paid'].includes(room.payoutStatus);
  if (room.bank && !done) {
    html += '<button class="btn btn-green btn-big btn-block" data-action="collect-prize" ' + (state.collectBusy ? 'disabled' : '') + '>' +
      (state.collectBusy ? 'Collecting...' : 'Collect ' + fmtKobo(room.prizeKobo)) + '</button>';
  }
  html += '</div>';
  return html;
}

/* ---------------- Shape picker ---------------- */
function openShapePicker(cardId) {
  state.pendingWhotCardId = cardId;
  const btns = SHAPES.map((s) =>
    '<button type="button" class="shape-btn" data-action="pick-shape" data-shape="' + s + '" aria-label="Call ' + SHAPE_LABEL[s] + '">' +
    shapeSvg(s, 38) + '<span style="color:' + SHAPE_COLOR[s] + '">' + SHAPE_LABEL[s] + '</span></button>').join('');
  openSheet(sheetHead('Whot 20. Call a shape') +
    '<div class="sheet-body"><p class="muted" style="margin-bottom:14px">The next player must match the shape you call, or play their own Whot 20.</p>' +
    '<div class="shape-grid">' + btns + '</div></div>');
}

/* ---------------- Admin ---------------- */
function adminMusicHtml() {
  const m = state.adminMusic || { custom: false, name: 'Default', source: 'Built in', volume: 60 };
  const size = m.sizeBytes ? (m.sizeBytes > 1048576 ? (m.sizeBytes / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(m.sizeBytes / 1024)) + ' KB') : '';
  const len = m.durationSec ? Math.floor(m.durationSec / 60) + ':' + String(Math.round(m.durationSec % 60)).padStart(2, '0') : '';
  const meta = [m.custom ? m.source : 'Built in', size, len].filter(Boolean).join(' · ');
  return '<div class="panel"><h2>Ambient music</h2>' +
    '<p class="muted small">Replace the background track every player hears. It loops soft under the game.</p>' +
    '<p style="margin:10px 0;overflow-wrap:anywhere"><b>' + esc(m.custom ? m.name : 'Default') + '</b> <span class="muted small">' + esc(meta) + '</span></p>' +
    '<div class="btn-row"><button class="btn" style="min-width:132px;white-space:nowrap;min-height:44px" data-action="music-preview">' + ((typeof adminMusicAudio !== 'undefined' && adminMusicAudio) || (typeof adminPreviewSynth !== 'undefined' && adminPreviewSynth) ? 'Stop preview' : 'Preview') + '</button>' +
    '<label style="display:inline-flex;align-items:center;gap:8px;min-height:44px">Volume ' +
    '<input id="music-volume" type="range" min="10" max="100" step="5" value="' + esc(m.volume == null ? 60 : m.volume) + '" style="width:64px">' +
    '<span id="music-volume-val">' + esc(m.volume == null ? 60 : m.volume) + '%</span></label></div>' +
    '<label class="field" style="margin-top:10px"><span>Paste audio link</span>' +
    '<input type="url" id="music-url" inputmode="url" placeholder="https://example.com/track.mp3" autocomplete="off"></label>' +
    '<button class="btn btn-gold btn-block" data-action="music-use">Use this track</button>' +
    '<div class="btn-row" style="margin-top:10px"><label class="btn grow" style="display:inline-flex;align-items:center;justify-content:center;cursor:pointer;white-space:nowrap;min-height:44px">Upload file' +
    '<input id="music-file" type="file" accept=".mp3,.m4a,.aac,.wav,audio/mpeg,audio/mp4,audio/wav" hidden></label>' +
    '<button class="btn grow" style="white-space:nowrap;min-height:44px" data-action="music-reset">Back to default</button></div>' +
    (state.adminMusicNote ? '<p class="' + (state.adminMusicError ? 'music-note-error' : 'muted') + ' small" role="status" style="margin-top:8px">' + esc(state.adminMusicNote) + '</p>' : '') +
    '</div>';
}
let adminMusicAudio = null;
let adminPreviewSynth = false;
function stopAdminPreview() {
  if (adminMusicAudio) { adminMusicAudio.pause(); adminMusicAudio = null; }
  if (adminPreviewSynth) { adminPreviewSynth = false; stopMusic(); }
  const b = document.querySelector('[data-action="music-preview"]');
  if (b) b.textContent = 'Preview';
}
async function musicAdminCall(path, body) {
  const res = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) throw new Error(data.message || 'That track could not be used.');
  return data;
}
function renderAdmin() {
  if (window.WhotAdmin && typeof window.WhotAdmin.render === 'function') { window.WhotAdmin.render({ state }); return; }
  let body = '';
  if (!state.adminData) {
    body = '<div class="panel"><div id="totp-ui"></div></div>';
    setTimeout(() => { const m = document.getElementById('totp-ui'); if (m && !m.dataset.done) { m.dataset.done = '1'; totpUi('/api/admin/totp/', m, async () => { await loadAdminQueue(); }); } }, 50);
  } else {
    const payouts = state.adminData.payouts || [];
    const rooms = state.adminData.rooms || [];
    const bals = state.adminData.balances || [];
    const totalBal = bals.reduce((a, b) => a + (b.balanceKobo || 0), 0);
    const live = rooms.filter((r) => r.status === 'playing').length;
    const lobby = rooms.filter((r) => r.status === 'lobby').length;
    const pending = payouts.filter((p) => !['paid','sent','paid-manual','moved-to-balance','refunded','refunded-manual','rejected'].includes(p.status));
    const stat = (label, value) => '<div style="flex:1;min-width:100px;background:#fff;border:3px solid #10201c;border-radius:14px;padding:10px"><div class="muted small">' + label + '</div><b style="font-size:20px">' + value + '</b></div>';
    body = '<div class="panel"><h2>Overview</h2><div style="display:flex;flex-wrap:wrap;gap:10px;margin-top:10px">' +
      stat('Players', bals.length) + stat('Balances held', fmtKobo(totalBal)) + stat('Live games', live) +
      stat('Lobbies', lobby) + stat('Payouts pending', pending.length) + stat('Pending amount', fmtKobo(pending.reduce((a,p)=>a+(p.amountKobo||0),0))) +
      '</div><div style="display:flex;gap:8px;margin-top:14px;overflow-x:auto">' +
      ['overview','players','payouts','rooms','music'].map((t) => '<button class="btn btn-sm' + ((state.adminTab || 'overview') === t ? ' btn-gold' : '') + '" data-action="admin-tab" data-tab="' + t + '">' + t[0].toUpperCase() + t.slice(1) + '</button>').join('') +
      '</div></div>' +
      '<div class="panel"><div class="row-flex"><h2 class="grow" style="margin:0">Payout queue</h2>' +
      '<button class="btn btn-sm" data-action="admin-refresh">↻ Refresh</button></div>' +
      '<div class="row-flex" style="gap:8px;margin-top:10px"><button class="btn btn-sm grow" data-action="admin-lock">Lock admin</button>' +
      '<button class="btn btn-sm grow" data-action="admin-reset-totp">Reset Authenticator</button></div><div id="totp-reset"></div>' +
      '<p class="muted small" style="margin-top:6px">' + payouts.length + ' payout' + (payouts.length === 1 ? '' : 's') + ' waiting or done.</p></div>';
    if ((state.adminTab || 'overview') === 'payouts' || (state.adminTab || 'overview') === 'overview') {
    if (!payouts.length) body += '<div class="panel"><div class="empty-note">No payouts in the queue.</div></div>';
    body += payouts.filter((p) => (state.adminTab || 'overview') === 'payouts' || !['paid','sent','paid-manual','moved-to-balance','refunded','refunded-manual','rejected'].includes(p.status)).map((p) => {
      const bank = p.bank || {};
      const copyRow = (label, value) => value
        ? '<div class="copy-row"><span class="grow"><span class="lbl">' + label + '</span>' + esc(value) + '</span>' +
          '<button class="btn btn-sm" data-action="copy-text" data-text="' + esc(value) + '" aria-label="Copy ' + label + '">Copy</button></div>'
        : '';
      const open = !['paid', 'sent', 'refunded', 'refunded-manual', 'paid-manual'].includes(p.status);
      const refundOpen = p.kind === 'refund' && open && p.status !== 'moved-to-balance' && p.status !== 'rejected' &&
        !['sending', 'refund-pending'].includes(p.status);
      return '<div class="admin-card"><div class="row-flex"><span class="grow"><span class="amt">' + fmtKobo(p.amountKobo) + '</span>' +
        '<span class="muted small" style="display:block">' + esc(p.name || '') + ' · Room ' + esc(p.roomCode || '') + ' · ' + esc((p.why && p.why.includes('Funded money refund')) ? 'Funded money refund' : (p.kind || 'prize')) + '</span></span>' +
        '<span class="badge ' + (open ? 'unpaid' : 'paid') + '">' + esc(p.status === 'refunded' ? 'Refunded to card' : p.status === 'refund-pending' ? 'Refund pending at Paystack' : p.status) + '</span></div>' +
        copyRow('Bank', bank.bankName) +
        copyRow('Account number', bank.accountNumber) +
        copyRow('Verified name', bank.accountName) +
        (p.refundChoice ? '<p class="muted small" style="margin-top:8px">House choice: refund to ' + esc(p.refundChoice) + '.</p>' : '') +
        (refundOpen ? '<div class="btn-row" style="margin-top:11px">' +
          '<button class="btn btn-gold grow" data-action="admin-refund-choice" data-choice="card" data-id="' + esc(p.id) + '"' + (p.canRefundCard ? '' : ' disabled') + '>Refund to card</button>' +
          '<button class="btn btn-green grow" data-action="admin-refund-choice" data-choice="wallet" data-id="' + esc(p.id) + '"' + (p.canRefundWallet ? '' : ' disabled') + '>Refund to wallet</button>' +
          '</div>' +
          (!p.canRefundCard && p.refundChoice !== 'wallet' ? '<p class="muted small" style="margin-top:6px">Card is not open for this row.</p>' : '') +
          (!p.canRefundWallet && p.refundChoice !== 'card' ? '<p class="muted small" style="margin-top:6px">No wallet behind this row.</p>' : '')
        : open && p.kind !== 'refund' && p.status !== 'moved-to-balance' && p.status !== 'rejected' ? '<div class="btn-row" style="margin-top:11px">' +
          '<button class="btn btn-green" data-action="admin-mark-paid" data-id="' + esc(p.id) + '">Mark Paid</button>' +
          '<button class="btn btn-gold" data-action="admin-send" data-id="' + esc(p.id) + '">Send</button>' +
          (p.withdrawalId ? '<button class="btn" data-action="admin-reject" data-id="' + esc(p.id) + '">Reject to balance</button>' : '') +
          '</div>' : '') +
        '</div>';
    }).join(''); }
    const balances = state.adminData.balances || [];
    if (['players','overview'].includes(state.adminTab || 'overview')) body += '<div class="panel"><h2>Players</h2><select id="admin-joined-filter" style="width:100%;min-height:48px;font-size:16px;margin-top:8px"><option value="all">Joined: all time</option><option value="today"' + (state.adminJoined==='today'?' selected':'') + '>Joined today</option><option value="week"' + (state.adminJoined==='week'?' selected':'') + '>Joined this week</option><option value="newest"' + (state.adminJoined==='newest'?' selected':'') + '>Newest first</option><option value="oldest"' + (state.adminJoined==='oldest'?' selected':'') + '>Oldest first</option></select><input type="search" id="admin-player-filter" placeholder="Filter players by name or email" style="width:100%;min-height:48px;font-size:16px;margin-top:8px" value="' + esc(state.adminFilter || '') + '"><div style="margin-top:8px">' +
      (balances.length ? balances.slice().sort((a,b)=> state.adminJoined==='newest' ? (b.joinedAt||0)-(a.joinedAt||0) : state.adminJoined==='oldest' ? (a.joinedAt||0)-(b.joinedAt||0) : (b.balanceKobo||0)-(a.balanceKobo||0)).filter((b)=> state.adminJoined==='today' ? b.joinedAt && new Date(b.joinedAt).toDateString()===new Date().toDateString() : state.adminJoined==='week' ? b.joinedAt && Date.now()-b.joinedAt<7*86400000 : true).filter((b) => !state.adminFilter || (b.name + ' ' + (b.email || '')).toLowerCase().includes(state.adminFilter.toLowerCase())).map((b) =>
        '<div class="copy-row"><span class="grow"><b>' + esc(b.name || 'Player') + '</b> · ' + esc(b.email || '') + (b.joinedAt ? '<span class="muted small" style="display:block">Joined ' + esc(new Date(b.joinedAt).toLocaleDateString()) + (b.referral ? ' · Invited ' + b.referral.count + ' · Referral ' + fmtKobo(b.referral.rewardKobo) : '') + '</span>' : '') + '</span><span class="badge paid">' + fmtKobo(b.balanceKobo) + '</span>' +
        '<input type="number" inputmode="numeric" placeholder="500" style="width:90px;min-height:44px;font-size:16px" id="credit-' + esc(b.accountId) + '">' +
        '<button class="btn btn-sm btn-gold" data-action="admin-credit" data-id="' + esc(b.accountId) + '" data-name="' + esc(b.name || 'Player') + '">Credit</button></div>').join('')
        : '<div class="empty-note">No balances yet.</div>') +
      '</div></div>';
    if ((state.adminTab || 'overview') === 'players' && state.adminFilter) {
      const shown = balances.filter((b) => (b.name + ' ' + (b.email || '')).toLowerCase().includes(state.adminFilter.toLowerCase()));
      const ids = new Set(shown.map((b) => b.accountId));
      const gifts = (state.adminData.giftAudit || []).filter((g) => ids.has(g.from) || ids.has(g.to));
      body += '<div class="panel"><h2>Gifts</h2>' + (gifts.length ? gifts.map((g) =>
        '<div class="copy-row"><span class="grow">' + esc(new Date(g.at).toLocaleString()) + ' · ' + esc(g.kind) + ' · ' +
        esc(g.from) + ' to ' + esc(g.to) + (g.note ? ' · ' + esc(g.note) : '') + (g.reason ? ' · ' + esc(g.reason) : '') +
        '</span><b>' + fmtKobo(g.amountKobo) + '</b></div>').join('') : '<div class="empty-note">No gifts for this player.</div>') + '</div>';
    }
    if ((state.adminTab || 'overview') === 'music') body += adminMusicHtml();
    if (['rooms','overview'].includes(state.adminTab || 'overview')) body += '<div class="panel"><h2>Rooms</h2><div style="margin-top:8px">' +
      (rooms.length ? rooms.map((r) =>
        '<div class="copy-row"><span class="grow"><b>' + esc(r.code) + '</b> · ' + esc(r.status) + ' · ' +
        esc(Array.isArray(r.players) ? r.players.length : (r.players != null ? r.players : (r.playerCount || 0))) + ' players · ' +
        (r.stakeNaira ? fmtNaira(r.stakeNaira) + ' stake' : 'Free') + '</span>' +
        '<span class="badge">' + esc(r.hostName || '') + '</span></div>').join('')
        : '<div class="empty-note">No rooms right now.</div>') +
      '</div></div>';
  }
  $('#app').innerHTML = '<div class="wrap">' + topbarHtml(false) + body +
    '<p class="footer-note"><a href="/" data-action="go-home">Back to Whot</a></p></div>';
}
async function loadAdminQueue() {
  const data = await api('/api/admin/queue', { admin: true });
  state.adminData = data;
  try { state.adminMusic = await api('/api/admin/music', { admin: true }); } catch (e) { /* keep card */ }
  renderAdmin();
}

/* ---------------- Streaks, badges, challenge, celebration ---------------- */
const BADGE_DEFS_CLIENT = [
  { id: 'first-win', name: 'First win', icon: '🏆' },
  { id: 'wins-5', name: '5 wins', icon: '⭐' },
  { id: 'wins-25', name: '25 wins', icon: '🌟' },
  { id: 'wins-100', name: '100 wins', icon: '👑' },
  { id: 'last-card-king', name: 'Last card king', icon: '🃏' },
  { id: 'comeback', name: 'Comeback', icon: '🔥' },
  { id: 'market-sweeper', name: 'Market sweeper', icon: '🧹' },
  { id: 'streak-3', name: '3 day streak', icon: '🔥' },
  { id: 'streak-7', name: '7 day streak', icon: '🔥' },
  { id: 'streak-14', name: '14 day streak', icon: '🔥' },
  { id: 'streak-30', name: '30 day streak', icon: '🔥' },
  { id: 'streak-100', name: '100 day streak', icon: '🔥' },
  { id: 'challenge', name: 'Daily challenge', icon: '🎯' },
  { id: 'weekly-cup', name: 'Weekly Cup winner', icon: '🏆' }
];
const CHALLENGES_CLIENT = [
  { id: 'win-1', text: 'Win a game', target: 1 },
  { id: 'pick-3', text: 'Play a Pick 3', target: 1 },
  { id: 'finish-1-8', text: 'Finish with a 1 or 8', target: 1 },
  { id: 'play-3', text: 'Play 3 games', target: 3 }
];
function lagosDayClient(ts) {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Lagos', year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(new Date(ts || Date.now()));
    const get = (t) => parts.find((x) => x.type === t).value;
    return get('year') + '-' + get('month') + '-' + get('day');
  } catch (e) { return new Date(ts || Date.now()).toISOString().slice(0, 10); }
}
function dayNumClient(day) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ''));
  return m ? Math.round(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86400000) : null;
}
function guestProfile() {
  try {
    const raw = JSON.parse(store.get('whot_guest_profile') || 'null');
    if (raw && typeof raw === 'object') return raw;
  } catch (e) { /* fresh below */ }
  return { dayStreak: 0, lastDay: null, shield: false, winStreak: 0, wins: 0, games: 0, badges: [], challenge: null, countedGames: [] };
}
function saveGuestProfile(p) { store.set('whot_guest_profile', JSON.stringify(p)); }
function profileNow() {
  if (state.player && state.profile) return state.profile;
  const g = guestProfile();
  const today = lagosDayClient();
  const ch = CHALLENGES_CLIENT[Math.abs(dayNumClient(today) || 0) % CHALLENGES_CLIENT.length];
  const mine = g.challenge && g.challenge.day === today ? g.challenge : { progress: 0, done: false };
  const badges = (g.badges || []).map((id) => BADGE_DEFS_CLIENT.find((d) => d.id === id)).filter(Boolean);
  return {
    dayStreak: g.dayStreak || 0, lastDay: g.lastDay, shield: !!g.shield,
    todayCounted: g.lastDay === today, winStreak: g.winStreak || 0,
    wins: g.wins || 0, games: g.games || 0, badges,
    badgeDefs: BADGE_DEFS_CLIENT,
    topBadge: badges.length ? badges[badges.length - 1] : null,
    challenge: { id: ch.id, text: ch.text, target: ch.target, progress: Math.min(mine.progress || 0, ch.target), done: !!mine.done },
    returning: !!(g.lastDay && dayNumClient(today) - dayNumClient(g.lastDay) >= 2)
  };
}
function recordGuestFinish(room) {
  if (state.player || !room || !room.gameKey) return;
  const g = guestProfile();
  if ((g.countedGames || []).includes(room.gameKey)) return;
  g.countedGames = (g.countedGames || []).concat(room.gameKey).slice(-50);
  const today = lagosDayClient();
  const won = room.winnerId === room.youId;
  if (g.lastDay !== today) {
    const diff = g.lastDay ? dayNumClient(today) - dayNumClient(g.lastDay) : null;
    if (diff === 1) g.dayStreak += 1;
    else if (diff === 2 && g.shield) { g.shield = false; g.dayStreak += 1; }
    else g.dayStreak = 1;
    g.lastDay = today;
    if ([3, 7, 14, 30, 100].includes(g.dayStreak) && !g.badges.includes('streak-' + g.dayStreak)) {
      g.badges.push('streak-' + g.dayStreak);
    }
    if (g.dayStreak % 7 === 0) g.shield = true;
  }
  g.games += 1;
  if (won) {
    g.wins += 1;
    g.winStreak += 1;
    if (!g.badges.includes('first-win')) g.badges.push('first-win');
    if (g.wins >= 5 && !g.badges.includes('wins-5')) g.badges.push('wins-5');
    if (g.wins >= 25 && !g.badges.includes('wins-25')) g.badges.push('wins-25');
    if (g.wins >= 100 && !g.badges.includes('wins-100')) g.badges.push('wins-100');
  } else g.winStreak = 0;
  const ch = CHALLENGES_CLIENT[Math.abs(dayNumClient(today) || 0) % CHALLENGES_CLIENT.length];
  if (!g.challenge || g.challenge.day !== today) g.challenge = { day: today, id: ch.id, progress: 0, done: false };
  if (!g.challenge.done) {
    if ((ch.id === 'win-1' && won) || ch.id === 'play-3') g.challenge.progress += 1;
    if (g.challenge.progress >= ch.target) {
      g.challenge.done = true;
      if (!g.badges.includes('challenge')) g.badges.push('challenge');
    }
  }
  saveGuestProfile(g);
}
async function loadProfile() {
  if (!state.player || state.demo) return;
  try {
    const data = await api('/api/profile');
    state.profile = data.profile;
    if (!state.room && !state.demo) renderHome();
    else if (state.room && state.room.status === 'finished') render();
    const m = state.profile && state.profile.lastMilestone;
    if (m && m.day === lagosDayClient() && store.get('whot_milestone_shown') !== m.day + ':' + m.days) {
      store.set('whot_milestone_shown', m.day + ':' + m.days);
      toast('🔥 ' + m.days + ' day streak. Badge unlocked.');
    }
  } catch (e) { /* profile can wait */ }
}
async function mergeGuestProfile() {
  const g = guestProfile();
  if (!g.games && !g.dayStreak) { loadProfile(); return; }
  try {
    const data = await api('/api/profile/merge', { body: { guest: g } });
    state.profile = data.profile;
    if (!state.room) renderHome();
  } catch (e) { loadProfile(); }
}
function streakChipHtml() {
  const p = profileNow();
  if (!p.dayStreak) return '';
  return '<button type="button" class="streak-chip" data-action="open-profile" aria-label="Day streak ' +
    esc(p.dayStreak) + '">🔥<span class="streak-num">' + esc(p.dayStreak) + '</span>' +
    '<span class="streak-word">day streak</span></button>';
}
function streakPanelsHtml() {
  const p = profileNow();
  let html = '';
  const today = lagosDayClient();
  if (p.returning && store.get('whot_welcome_seen') !== today) {
    html += '<div class="panel welcome-card"><h2>Welcome back</h2>' +
      '<p class="muted" style="margin-top:6px">' +
      (p.dayStreak ? 'Your 🔥 ' + esc(p.dayStreak) + ' day streak is waiting. ' : '') +
      'Today: ' + esc(p.challenge.text) + '.</p>' +
      '<button class="btn btn-sm btn-gold" data-action="dismiss-welcome" style="margin-top:10px">Let us play</button></div>';
  }
  html += '<div class="panel" id="streak-panel"><div class="row-flex"><h2 class="grow" style="margin:0">🔥 ' +
    esc(p.dayStreak) + ' day streak</h2>' +
    (p.winStreak > 1 ? '<span class="chip gold">' + esc(p.winStreak) + ' win streak</span>' : '') +
    '<button class="btn btn-sm" data-action="open-profile">Badges</button></div>';
  if (!p.todayCounted && p.dayStreak > 0) {
    html += '<p class="muted" style="margin-top:8px">Play a game today to keep your 🔥 ' + esc(p.dayStreak) + ' day streak</p>';
  } else if (p.todayCounted) {
    html += '<p class="muted" style="margin-top:8px">Today is counted. Come back tomorrow to grow it.' +
      (p.shield ? ' Streak shield ready 🛡️' : '') + '</p>';
  } else {
    html += '<p class="muted" style="margin-top:8px">Finish a game today to start your streak.</p>';
  }
  const pct = Math.round(100 * (p.challenge.progress || 0) / Math.max(1, p.challenge.target));
  html += '<div class="challenge-box"><div class="row-flex"><b class="grow">🎯 Daily challenge</b>' +
    '<span class="chip' + (p.challenge.done ? ' green' : '') + '">' +
    (p.challenge.done ? 'Done ✓' : esc(p.challenge.progress) + ' of ' + esc(p.challenge.target)) + '</span></div>' +
    '<p class="muted" style="margin-top:6px">' + esc(p.challenge.text) + '</p>' +
    '<div class="progress-track"><div class="progress-fill" style="width:' + pct + '%"></div></div></div></div>';
  return html;
}
function openProfileSheet() {
  const p = profileNow();
  const earned = new Set((p.badges || []).map((b) => b.id));
  const grid = (p.badgeDefs || BADGE_DEFS_CLIENT).map((d) =>
    '<div class="badge-cell' + (earned.has(d.id) ? ' earned' : '') + '"><div class="badge-icon">' +
    esc(d.icon) + '</div><div class="badge-name">' + esc(d.name) + '</div></div>').join('');
  openSheet(
    sheetHead('Your profile') +
    '<div class="sheet-body"><div class="profile-stats">' +
    '<div><b>🔥 ' + esc(p.dayStreak) + '</b><span>day streak</span></div>' +
    '<div><b>' + esc(p.winStreak) + '</b><span>win streak</span></div>' +
    '<div><b>' + esc(p.wins) + '</b><span>wins</span></div>' +
    '<div><b>' + esc(p.games) + '</b><span>games</span></div></div>' +
    '<button class="btn btn-gold btn-block" data-action="open-rivals" style="margin-top:14px">Rivals</button>' +
    '<h3 style="margin:16px 0 10px">Badges</h3><div class="badge-grid">' + grid + '</div>' +
    '<button class="btn btn-gold btn-block btn-big" data-action="challenge-rival" data-name="' + esc(pair.name) + '" style="margin-top:16px">Challenge ' + esc(pair.name) + '</button>' +
    '<button class="btn btn-block" data-action="close-sheet" style="margin-top:10px">Close</button>' +
    '</div>');
}
let lottiePromise = null;
function loadLottie() {
  if (window.lottie) return Promise.resolve(window.lottie);
  if (!lottiePromise) {
    lottiePromise = new Promise((resolve) => {
      const sc = document.createElement('script');
      sc.src = '/vendor/lottie_light.min.js';
      sc.onload = () => resolve(window.lottie || null);
      sc.onerror = () => resolve(null);
      document.head.appendChild(sc);
    });
  }
  return lottiePromise;
}
const TROPHY_SVG = '<svg class="trophy-svg" viewBox="0 0 320 300" role="img" aria-label="Gold trophy">' +
  '<defs>' +
  '<linearGradient id="goldCup" x1="0" y1="0" x2="1" y2="1">' +
  '<stop offset="0" stop-color="#FFE9A8"/><stop offset=".35" stop-color="#FFC93C"/>' +
  '<stop offset=".7" stop-color="#F59E0B"/><stop offset="1" stop-color="#B45309"/></linearGradient>' +
  '<linearGradient id="goldDark" x1="0" y1="0" x2="0" y2="1">' +
  '<stop offset="0" stop-color="#F59E0B"/><stop offset="1" stop-color="#92400E"/></linearGradient>' +
  '<linearGradient id="shineGrad" x1="0" y1="0" x2="1" y2="0">' +
  '<stop offset="0" stop-color="#fff" stop-opacity="0"/>' +
  '<stop offset=".5" stop-color="#fff" stop-opacity=".55"/>' +
  '<stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>' +
  '<clipPath id="cupClip"><path d="M92 52 h136 c0 62 -26 104 -68 104 c-42 0 -68 -42 -68 -104 z"/></clipPath>' +
  '</defs>' +
  '<path d="M94 66 C52 62 38 92 52 118 C64 140 92 150 114 146" fill="none" stroke="url(#goldDark)" stroke-width="15" stroke-linecap="round"/>' +
  '<path d="M226 66 C268 62 282 92 268 118 C256 140 228 150 206 146" fill="none" stroke="url(#goldDark)" stroke-width="15" stroke-linecap="round"/>' +
  '<path d="M92 52 h136 c0 62 -26 104 -68 104 c-42 0 -68 -42 -68 -104 z" fill="url(#goldCup)" stroke="#92400E" stroke-width="4"/>' +
  '<ellipse cx="160" cy="52" rx="68" ry="13" fill="#FFE9A8" stroke="#92400E" stroke-width="4"/>' +
  '<ellipse cx="160" cy="52" rx="50" ry="8" fill="#F59E0B"/>' +
  '<g clip-path="url(#cupClip)"><rect class="trophy-shine" x="40" y="30" width="70" height="150" fill="url(#shineGrad)" transform="skewX(-18)"/></g>' +
  '<path d="M160 82 l10.5 21.5 23.5 3.4 -17 16.6 4 23.4 -21 -11 -21 11 4 -23.4 -17 -16.6 23.5 -3.4 z" fill="#FFF6E3" stroke="#B45309" stroke-width="3" stroke-linejoin="round"/>' +
  '<path d="M146 156 h28 l6 34 h-40 z" fill="url(#goldDark)"/>' +
  '<rect x="116" y="190" width="88" height="20" rx="7" fill="url(#goldCup)" stroke="#92400E" stroke-width="3.5"/>' +
  '<rect x="98" y="210" width="124" height="30" rx="9" fill="#173F2C" stroke="#FFC93C" stroke-width="3.5"/>' +
  '<rect x="138" y="220" width="44" height="9" rx="4.5" fill="#FFC93C"/>' +
  '</svg>';
const GOOD_GAME_SVG = '<svg class="trophy-svg good-game-svg" viewBox="0 0 320 300" role="img" aria-label="Whot card">' +
  '<g transform="rotate(-6 160 150)">' +
  '<rect x="92" y="42" width="136" height="216" rx="20" fill="#FFF6E3" stroke="#10201C" stroke-width="6"/>' +
  '<circle cx="160" cy="150" r="46" fill="none" stroke="#D92B2B" stroke-width="17"/>' +
  '<text x="116" y="92" font-family="Fredoka, sans-serif" font-weight="700" font-size="40" fill="#D92B2B">7</text>' +
  '</g></svg>';
function confettiBurst(canvas, mode, maskTopCss) {
  const ctx = canvas.getContext('2d');
  const W = canvas.width = canvas.clientWidth * 2;
  const H = canvas.height = canvas.clientHeight * 2;
  const colors = ['#FFC93C', '#16A34A', '#D92B2B', '#FFF6E3', '#2DD4BF', '#F59E0B'];
  const parts = [];
  const cx = W / 2;
  const cy = H * 0.42;
  const count = mode === 'coin-rain' ? 90 : 115;
  for (let i = 0; i < count; i++) {
    const angle = Math.random() * Math.PI * 2;
    const speed = mode === 'coin-rain' ? 0 : 4 + Math.random() * 13;
    parts.push({
      x: mode === 'coin-rain' ? Math.random() * W : cx + (Math.random() - 0.5) * W * 0.34,
      y: mode === 'coin-rain' ? -30 - Math.random() * H * 0.5 : cy + (Math.random() - 0.5) * H * 0.16,
      vx: Math.cos(angle) * speed,
      vy: mode === 'coin-rain' ? 2 + Math.random() * 3 : Math.sin(angle) * speed - 6,
      w: 9 + Math.random() * 9,
      h: 14 + Math.random() * 14,
      rot: Math.random() * Math.PI,
      vr: (Math.random() - 0.5) * 0.35,
      color: mode === 'coin-rain' ? '#FFD34D' : colors[i % colors.length],
      coin: mode === 'coin-rain' || i % 4 === 0,
      life: 1
    });
  }
  if (mode === 'fireworks') {
    for (let burst = 0; burst < 3; burst++) {
      const bx = W * (0.25 + burst * 0.25);
      const by = H * (0.25 + (burst % 2) * 0.14);
      for (let i = 0; i < 42; i++) {
        const angle = (i / 42) * Math.PI * 2;
        parts.push({
          x: bx, y: by, vx: Math.cos(angle) * 6, vy: Math.sin(angle) * 6,
          w: 7, h: 7, rot: 0, vr: 0, color: colors[burst % colors.length],
          coin: true, life: 1, delay: burst * 16
        });
      }
    }
  }
  let frame = 0;
  let raf = 0;
  const tick = () => {
    frame += 1;
    ctx.clearRect(0, 0, W, H);
    let alive = false;
    for (const p of parts) {
      if (p.delay && frame < p.delay) { alive = true; continue; }
      p.vy += 0.24;
      p.vx *= 0.985;
      p.x += p.vx;
      p.y += p.vy;
      p.rot += p.vr;
      if (frame > 118) p.life = Math.max(0, p.life - 0.045);
      if (p.life > 0 && p.y < H + 40) alive = true;
      ctx.save();
      ctx.globalAlpha = p.life;
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.fillStyle = p.color;
      if (p.coin) {
        ctx.beginPath();
        ctx.arc(0, 0, p.w / 2, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = 'rgba(146,64,14,.75)';
        ctx.lineWidth = 2;
        ctx.stroke();
      } else {
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      }
      ctx.restore();
    }
    // Text stays clear: fade every piece out from 12px above the
    // celebration text down to the bottom of the screen.
    if (maskTopCss) {
      const top = maskTopCss * 2;
      const grad = ctx.createLinearGradient(0, top, 0, Math.min(H, top + 48));
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(1, 'rgba(0,0,0,1)');
      ctx.save();
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillStyle = grad;
      ctx.fillRect(0, top, W, H - top);
      ctx.restore();
    }
    if (alive && frame < 160) raf = requestAnimationFrame(tick);
    else ctx.clearRect(0, 0, W, H);
  };
  raf = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(raf);
}
function celebrateFinish(room) {
  const iWon = room.winnerId === room.youId;
  recordGuestFinish(room);
  loadProfile();
  const reduce = (() => {
    try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); }
    catch (e) { return false; }
  })();
  const old = document.getElementById('celebrate-root');
  if (old) old.remove();
  document.body.classList.add('celebrating');
  const toastRoot = $('#toast-root');
  if (toastRoot) toastRoot.innerHTML = '';
  const root = document.createElement('div');
  root.id = 'celebrate-root';
  root.className = 'celebrate-root';
  root.setAttribute('role', 'button');
  root.setAttribute('aria-label', iWon ? 'You won. Tap to continue.' : 'Good game. Tap to continue.');
  const prize = iWon && room.stakeNaira > 0 ? room.prizeKobo : 0;
  const mode = store.get('whot_win_anim') || 'trophy';
  root.innerHTML =
    (iWon && !reduce ? '<div class="celebrate-rays" aria-hidden="true"></div>' : '') +
    '<canvas class="celebrate-confetti" aria-hidden="true"></canvas>' +
    '<div class="celebrate-stage">' +
    '<div class="celebrate-anim" id="celebrate-anim">' + (iWon ? TROPHY_SVG : GOOD_GAME_SVG) + '</div>' +
    '<div class="celebrate-text">' + (iWon
      ? (prize ? 'You won <span id="celebrate-prize">₦0</span>' : 'You win!')
      : 'Good game') + '</div>' +
    '</div>' +
    '<div class="celebrate-skip">Tap to continue</div>';
  document.body.appendChild(root);
  requestAnimationFrame(() => root.classList.add('in'));
  sfx(iWon ? 'win' : 'turn');
  let stopConfetti = null;
  if (iWon && !reduce) {
    const textEl = root.querySelector('.celebrate-text');
    const maskTop = textEl ? Math.max(0, textEl.getBoundingClientRect().top - 12) : 0;
    stopConfetti = confettiBurst(root.querySelector('.celebrate-confetti'), mode, maskTop);
  }
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    if (stopConfetti) stopConfetti();
    root.classList.add('out');
    setTimeout(() => {
      root.remove();
      document.body.classList.remove('celebrating');
    }, 250);
  };
  root.addEventListener('click', finish);
  if (prize && !reduce) {
    const el = root.querySelector('#celebrate-prize');
    const t0 = performance.now();
    const tick = (now) => {
      const k = Math.max(0, Math.min(1, (now - t0) / 1600));
      if (el) el.textContent = fmtKobo(k >= 1 ? prize : Math.round(prize * (1 - Math.pow(1 - k, 3)) / 100) * 100);
      if (k < 1 && !done) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  } else if (prize) {
    const el = root.querySelector('#celebrate-prize');
    if (el) el.textContent = fmtKobo(prize);
  }
  setTimeout(finish, reduce ? 1400 : 2800);
}
async function shareWinCard(room) {
  const p = profileNow();
  const canvas = document.createElement('canvas');
  canvas.width = 1080; canvas.height = 1350;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createRadialGradient(820, 220, 80, 540, 675, 980);
  grad.addColorStop(0, '#14532d'); grad.addColorStop(0.6, '#0b2a2a'); grad.addColorStop(1, '#07201e');
  ctx.fillStyle = grad; ctx.fillRect(0, 0, 1080, 1350);
  ctx.fillStyle = 'rgba(255,246,227,0.12)';
  for (let x = 34; x < 1080; x += 54) for (let y = 34; y < 1350; y += 54) {
    ctx.beginPath(); ctx.arc(x, y, 3, 0, Math.PI * 2); ctx.fill();
  }
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffb800';
  ctx.font = '700 44px Fredoka, sans-serif';
  ctx.fillText('W H O T   B Y   K O L O P O L Y', 540, 150);
  ctx.font = '150px sans-serif';
  ctx.fillText('🏆', 540, 360);
  ctx.fillStyle = '#ffb800';
  ctx.font = '700 170px Fredoka, sans-serif';
  ctx.fillText('I WON!', 540, 560);
  ctx.fillStyle = '#fff6e3';
  ctx.font = '600 56px Poppins, sans-serif';
  ctx.fillText(room.winnerName || state.name || 'Winner', 540, 660);
  let y = 780;
  if (room.stakeNaira > 0 && room.prizeKobo) {
    ctx.fillStyle = '#4ade80';
    ctx.font = '700 96px Fredoka, sans-serif';
    ctx.fillText(fmtKobo(room.prizeKobo), 540, y);
    y += 110;
  }
  ctx.fillStyle = '#fff6e3';
  ctx.font = '600 48px Poppins, sans-serif';
  if (p.winStreak > 1) { ctx.fillText('🔥 ' + p.winStreak + ' win streak', 540, y); y += 84; }
  if (p.dayStreak > 0) { ctx.fillText('🔥 ' + p.dayStreak + ' day streak', 540, y); y += 84; }
  if (p.topBadge) { ctx.fillText(p.topBadge.icon + ' ' + p.topBadge.name, 540, y); y += 84; }
  ctx.fillStyle = '#ffb800';
  ctx.font = '700 46px Fredoka, sans-serif';
  ctx.fillText('Last Card. Check Up. Collect.', 540, 1210);
  ctx.fillStyle = 'rgba(255,246,227,0.85)';
  ctx.font = '600 40px Poppins, sans-serif';
  ctx.fillText('whot.kolopoly.fun', 540, 1280);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  const link = 'https://whot.kolopoly.fun' + (room.code ? '/r/' + room.code : '');
  const text = 'I just won at Whot by Kolopoly. Come and play: ' + link;
  if (blob && navigator.share && navigator.canShare) {
    const file = new File([blob], 'whot-win.png', { type: 'image/png' });
    if (navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], text, url: link }); return; }
      catch (e) { if (e && e.name === 'AbortError') return; }
    }
  }
  if (blob) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'whot-win.png';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  try { await navigator.clipboard.writeText(text); toast('Win card saved. Link copied.'); }
  catch (e) { toast('Win card saved.'); }
}

/* ---------------- Render dispatch ---------------- */
let lastScreenKey = null;
function screenKey() {
  if (!state.room) return 'home:' + location.pathname + ':' + (state.homeTab || 'play');
  const st = state.room.status;
  const view = (st === 'lobby' || st === 'cancelled') ? 'lobby' : (st === 'finished' ? 'finished' : 'table');
  return view + ':' + state.room.code;
}
function render() {
  // One rule for every sheet: when the screen changes (navigation, joining, room update, reconnect), close any open sheet.
  const key = screenKey();
  if (lastScreenKey !== null && key !== lastScreenKey && $('#modal-root') && $('#modal-root').children.length) closeSheet();
  lastScreenKey = key;
  document.body.dataset.view = state.room ? (state.room.status === 'lobby' ? 'lobby' : 'table') : 'page';
  if (location.pathname !== '/admin') stopAdminPreview();
  if (location.pathname === '/admin' && !state.demo) { renderAdmin(); return; }
  if (location.pathname === '/fair-play' && window.WhotGaps) { $('#app').innerHTML = window.WhotGaps.renderFairPlay(topbarHtml(false)); return; }
  const room = state.room;
  if (!room) { renderHome(); return; }
  if (window.WhotBanners) window.WhotBanners.stopAuto();
  if (room.status === 'lobby' || room.status === 'cancelled') {
    renderRoomLobby(room);
    if (window.WhotGaps && room.quickMatch && room.status === 'lobby' && (room.players || []).length < room.maxPlayers) {
      window.WhotGaps.startQmWait(room.code, () => { const el = document.getElementById('qm-wait-card'); if (el && state.room && state.room.code === room.code && state.room.status === 'lobby') el.outerHTML = window.WhotGaps.quickMatchWaitHtml(state.room, isHost(state.room)); else window.WhotGaps.stopQmWait(); });
    } else if (window.WhotGaps) window.WhotGaps.stopQmWait();
  }
  else renderTable(room);
  paintWinningsChip();
}

function challengeDesc(msg) {
  const stake = Number(msg.stakeNaira) || 0;
  const kind = stake ? 'a staked Whot game (' + fmtNaira(stake) + ' each)' : 'a free Whot game';
  const rules = msg.rulesMode === 'custom' ? 'custom rules' : 'standard rules';
  const n = Number(msg.maxPlayers) || 2;
  return kind + ' with ' + rules + ', ' + n + ' players' + (stake ? '. You pay your own stake at the table before it starts' : '');
}

/* ---------------- Presence and challenges ---------------- */
function presenceIdentity() {
  return {
    type: 'presence',
    token: state.token || undefined,
    guestId: state.guestId,
    name: (state.player && state.player.name) || state.name || '',
  };
}
function sendPresence() {
  if (state.presenceWs && state.presenceWs.readyState === 1) {
    state.presenceWs.send(JSON.stringify(presenceIdentity()));
  }
}
function connectPresence() {
  if (state.demo || location.pathname === '/admin') return;
  if (state.presenceWs && state.presenceWs.readyState <= 1) { sendPresence(); return; }
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(proto + '//' + location.host + '/ws');
  state.presenceWs = ws;
  ws.addEventListener('open', () => ws.send(JSON.stringify(presenceIdentity())));
  ws.addEventListener('message', (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch (e) { return; }
    if (msg.type === 'music-changed') { applyMusicInfo(msg); return; }
    if (msg.type === 'presence') {
      state.onlinePlayers = msg.players || [];
      if (msg.youId) state.presenceId = msg.youId;
      if (!state.room && location.pathname === '/') {
        patchHomePanel('online-panel', onlinePanelHtml());
      }
    } else if (msg.type === 'staked_ready' || msg.type === 'staked_started') {
      sfx('last');
      toast(msg.message || ('Table ' + msg.code + ' is ready.'));
      notifyBrowser(msg.type === 'staked_started' ? 'Whot match started!' : 'Your Whot table is ready!', msg.message || ('Open table ' + msg.code));
    } else if (msg.type === 'gift') {
      toast(msg.fromName + ' sent you ' + fmtKobo(msg.amountKobo) + (msg.note ? '. ' + msg.note : ''));
      state.giftBadge += 1; loadBalance(); loadWalletHistory();
      if (!state.room) renderHome();
    } else if (msg.type === 'wallet_credit') {
      const m = msg.message || ('Bank transfer of ' + fmtKobo(msg.amountKobo) + ' added to your wallet.');
      sfx('turn');
      toast(m);
      notifyBrowser('Wallet topped up', m);
      loadBalance(); loadWalletHistory();
      if (!state.room) renderHome();
    } else if (msg.type === 'challenge_incoming') {
      state.incomingChallenge = msg;
      sfx('turn');
      openSheet(
        sheetHead('Play request') +
        '<div class="sheet-body"><p class="muted" style="margin-bottom:14px"><b>' + esc(msg.fromName) +
        '</b> challenges you to ' + challengeDesc(msg) + '. Accept and you both land in the table lobby together.</p>' +
        '<div class="btn-stack"><button class="btn btn-gold btn-big btn-block" data-action="challenge-accept">Accept</button>' +
        '<button class="btn btn-block" data-action="challenge-decline">Decline</button></div></div>'
      );
    } else if (msg.type === 'challenge_sent') {
      toast('Challenge sent to ' + msg.toName + '. Waiting for them to accept.');
    } else if (msg.type === 'challenge_declined') {
      toast(msg.byName + ' declined the challenge.');
    } else if (msg.type === 'challenge_accepted') {
      state.incomingChallenge = null;
      closeSheet();
      toast('Challenge accepted. Taking you to the table.');
      joinRoom(msg.code);
    } else if (msg.type === 'error') {
      toast(msg.message || 'Something went wrong.');
    }
  });
  ws.addEventListener('close', () => {
    if (state.presenceWs !== ws) return;
    state.presenceWs = null;
    clearTimeout(state.presenceTimer);
    state.presenceTimer = setTimeout(connectPresence, 2500);
  });
}
function presenceSend(obj) {
  if (state.presenceWs && state.presenceWs.readyState === 1) {
    state.presenceWs.send(JSON.stringify(obj));
    return true;
  }
  connectPresence();
  toast('Connecting you to the lobby. Try again in a moment.');
  return false;
}

/* ---------------- WebSocket ---------------- */
function connectWs(code) {
  if (state.demo) return;
  if (state.ws && state.wsCode === code && state.ws.readyState <= 1) return;
  disconnectWs();
  state.wsCode = code;
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(proto + '//' + location.host + '/ws');
  state.ws = ws;
  ws.addEventListener('open', () => {
    ws.send(JSON.stringify({
      type: 'hello', code, token: state.token || undefined,
      guestId: state.guestId, name: state.name,
    }));
    const queued = state.wsQueue.splice(0);
    queued.forEach((obj) => ws.send(JSON.stringify(obj)));
    if (window.WhotVoice) window.WhotVoice.onWsReconnect();
  });
  ws.addEventListener('message', (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch (e) { return; }
    if (msg.type === 'music-changed') applyMusicInfo(msg);
    if (msg.type === 'tease') { showTeaseBubble(msg.from, msg.text, msg.fromId, msg.emoji); return; }
    if (msg.type && msg.type.startsWith('voice_')) { if (window.WhotVoice) window.WhotVoice.onSignal(msg); return; }
    else if (msg.type === 'room' && msg.room) onRoomUpdate(msg.room);
    else if (msg.type === 'error') {
      const text = msg.message || 'Something went wrong.';
      const gameplayError = /match is not running|match is paused|already finished|not your turn|not in your hand|does not match|must pick|pick from the Market|cannot be played|pick the shape/i.test(text);
      if (gameplayError && state.room && state.room.status === 'finished') return;
      toast(text); sfx('error');
    }
    else if (msg.type === 'feed' && msg.entry) onFeedEntry(msg.entry);
    else if (msg.type === 'announce') onAnnounce(msg);
  });
  ws.addEventListener('close', () => {
    if (state.ws !== ws) return;
    state.ws = null;
    if (state.room && state.room.status !== 'finished' && state.room.status !== 'cancelled') {
      clearTimeout(state.reconnectTimer);
      state.reconnectTimer = setTimeout(() => { if (state.room) connectWs(state.room.code); }, 1600);
    }
  });
}
function disconnectWs() {
  clearTimeout(state.reconnectTimer);
  if (state.ws) { try { state.ws.close(); } catch (e) {} state.ws = null; }
  state.wsCode = '';
}
function wsSend(obj) {
  if (state.demo) { toast('Demo mode. This button works in the real game.'); return false; }
  if (state.ws && state.ws.readyState === 1) { state.ws.send(JSON.stringify(obj)); return true; }
  if (state.ws && state.ws.readyState === 0) {
    // Still handshaking after create or join: queue quietly instead of
    // flashing a connection error for a tap that will land fine.
    state.wsQueue.push(obj);
    return true;
  }
  toast('Connection dropped. Reconnecting...');
  if (state.room) connectWs(state.room.code);
  return false;
}

const DEFAULT_TITLE = document.title || 'Whot · Kolopoly';
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    if (document.title !== DEFAULT_TITLE) document.title = DEFAULT_TITLE;
    if (!state.room && !state.demo) checkClipboardForTable({ interactive: false });
  }
});
function notifyBrowser(title, body) {
  try { if (navigator.vibrate) navigator.vibrate([120, 80, 120]); } catch (e) {}
  if (document.hidden) {
    document.title = title;
    try {
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        new Notification(title, { body: body || '' });
      }
    } catch (e) {}
  }
}
let lastAnnounceAt = 0;
function onAnnounce(msg) {
  const text = msg.text || '';
  if (!text) return;
  const kind = msg.kind || '';
  const burst = CALLOUTS[kind];
  if (burst) {
    callout(burst[0]);
    sfx(burst[1]);
    lastAnnounceAt = Date.now();
    return;
  }
  const now = Date.now();
  lastAnnounceAt = now;
  const FEED_KINDS = ['play','hold-on','pick-two','pick-three','suspension','general-market','whot-called','draw','reshuffle','last-card','check-up','count-finish','forfeit','win','timeout','paused','resumed','reclaim','finished','away'];
  if (FEED_KINDS.includes(kind) && state.room && state.room.status === 'playing') {
    if (kind === 'whot-called') sfx('whot');
    else if (/pick/i.test(text)) sfx('pick');
    else sfx('play');
    return;
  }
  const ownPaidInLobby = kind === 'paid' && state.room && state.room.status === 'lobby' &&
    msg.playerId && msg.playerId === state.room.youId;
  if (!ownPaidInLobby && !(state.room && state.room.status === 'finished')) toast(text);
  if (kind === 'ready-check' && state.room && state.room.stakeNaira > 0) {
    sfx('last');
    notifyBrowser('Your Whot table is ready!', text);
  } else if (kind === 'whot-called') sfx('whot');
  else if (kind === 'start') {
    sfx('shuffle');
    if (state.room && state.room.stakeNaira > 0) notifyBrowser('Whot match started!', text);
  }
  else if (kind === 'pause-declined' || kind === 'paused' || kind === 'resumed') sfx('turn');
  else if (/pick/i.test(text)) sfx('pick');
  else sfx('play');
}

function onFeedEntry(entry) {
  if (!entry || entry.seq == null) return;
  if ((state.feed || []).some((e) => e.seq === entry.seq)) return;
  const jump = state.feedSeenSeq && entry.seq > state.feedSeenSeq + 1;
  state.feed = (state.feed || []).concat([entry]).slice(-40);
  state.feedSeenSeq = Math.max(state.feedSeenSeq || 0, entry.seq);
  state.feedNewSeq = entry.seq;
  if (jump) clearFlights();
  animateFeedEntry(entry);
  if (state.room && (state.room.status === 'playing' || state.room.status === 'finished')) render();
}
function onRoomUpdate(room) {
  if (Array.isArray(room.feed)) {
    const had = state.feedSeenSeq || 0;
    const lastSeq = room.feed.length ? room.feed[room.feed.length - 1].seq : 0;
    if (!had || lastSeq < had || (state.room && state.room.code !== room.code)) {
      state.feed = room.feed.slice(-40);
      state.feedSeenSeq = lastSeq;
      state.feedNewSeq = 0;
      clearFlights();
    } else {
      for (const e of room.feed) if (e.seq > had && !state.feed.some((x) => x.seq === e.seq)) state.feed.push(e);
      state.feed = state.feed.slice(-40);
      state.feedSeenSeq = Math.max(had, lastSeq);
    }
  }
  const wasPlaying = state.room && state.room.status === 'playing';
  if (room.status === 'playing' && !wasPlaying && state.room) setTimeout(dealAnimation, 60);
  document.body.classList.toggle('finished-game', room.status === 'finished');
  const prev = state.room;
  state.room = room;
  if (room.serverNow) state.serverOffset = room.serverNow - Date.now();
  if (room.turnDeadline && room.turnDeadline !== state.lastDeadline) {
    state.lastDeadline = room.turnDeadline;
    const remaining = room.turnDeadline - (Date.now() + state.serverOffset);
    if (remaining > 1000) state.turnTotalMs = remaining;
  }
  const becameMyTurn = room.game && room.game.currentPlayerId === room.youId &&
    (!prev || !prev.game || prev.game.currentPlayerId !== room.youId) &&
    room.status === 'playing';
  if (becameMyTurn && prev) sfx('turn');
  if (room.status === 'finished') {
    const toastRoot = $('#toast-root');
    if (toastRoot) toastRoot.innerHTML = '';
  }
  if (room.status === 'finished' && prev && prev.status !== 'finished') {
    if (window.WhotInstall) window.WhotInstall.recordGameFinished(room.code + ':' + ((room.game && room.game.finishReason) || 'end'));
    celebrateFinish(room);
    loadBalance();
    loadRivals();
    state.collectMsg = '';
    if (room.winnerId === room.youId && room.stakeNaira > 0 && !room.bank) loadBanks();
  }
  if (room.status === 'finished' && room.winnerId === room.youId && room.stakeNaira > 0 && !room.bank) loadBanks();
  if (room.status === 'lobby' && prev && prev.status === 'finished') {
    state.knownHandIds = new Set();
    state.lastTopId = null;
    toast('Back at the table lobby. Same rules, same stake.');
  }
  if (room.status === 'cancelled' && prev && prev.status !== 'cancelled') {
    toast('This table was cancelled.' + (room.stakeNaira ? ' Paid stakes are refunded.' : ''));
    loadBalance();
  }
  render();
}

/* ---------------- Timer loop ---------------- */
setInterval(() => { updateTimer(); updatePause(); }, 250);
function updateTimer() {
  const fill = $('#timer-fill');
  if (!fill || !state.room || !state.room.turnDeadline) return;
  const remaining = state.room.turnDeadline - (Date.now() + state.serverOffset);
  const frac = Math.max(0, Math.min(1, remaining / Math.max(1000, state.turnTotalMs)));
  fill.style.width = (frac * 100).toFixed(1) + '%';
  fill.classList.toggle('low', remaining < 6000);
}
function updatePause() {
  const el = $('#pause-count');
  if (!el || !state.room || !state.room.pauseUntil) return;
  const secs = Math.max(0, Math.ceil((state.room.pauseUntil - (Date.now() + state.serverOffset)) / 1000));
  el.textContent = secs;
}

/* ---------------- Room actions ---------------- */
async function enterRoom(room) {
  try { localStorage.setItem('whot_last_room', room.code); } catch (e) {}
  window.scrollTo(0, 0);
  state.room = room;
  state.knownHandIds = new Set();
  state.lastTopId = null;
  if (location.pathname !== '/r/' + room.code) {
    history.pushState({}, '', '/r/' + room.code);
  }
  render();
  connectWs(room.code);
  setTimeout(() => { if (state.room && state.room.code === room.code) render(); }, 2600);
}
async function joinRoom(code) {
  const name = state.name || readName();
  if (!name) { toast('Please enter your name first.'); return; }
  if (state.joinBusy) return;
  state.joinBusy = true;
  try {
    const data = await api('/api/rooms/' + encodeURIComponent(code) + '/join', {
      body: { name, guestId: state.guestId },
    });
    state.joinCode = '';
    state.joinError = '';
    if ($('#join-code')) closeSheet();
    await enterRoom(data.room);
    if (data.message) { toast(data.message); loadBalance(); }
  } catch (e) {
    if (e.status === 401) { sessionStorage.setItem('whot_pending_room', code); toast('Sign in first to join this staked table.'); openAuth(); }
    else if ($('#join-code')) { state.joinError = e.message || 'Could not join that table.'; const sheet = $('#join-code').closest('.sheet'); if (sheet) sheet.innerHTML = joinSheetHtml(); }
    else toast(e.message);
    sfx('error');
  } finally { state.joinBusy = false; }
}
async function createRoom() {
  const c = state.create;
  const stake = createStake();
  if (c.staked && (stake < 100 || stake > 50000)) {
    toast('Stake must be between ₦100 and ₦50,000.');
    return;
  }
  if (c.staked && !state.player) {
    closeSheet();
    toast('Sign in first, then create your staked table.');
    openAuth();
    return;
  }
  const name = requireName();
  if (!name) return;
  try {
    const data = await api('/api/rooms', {
      body: {
        name, guestId: state.guestId, stakeNaira: stake,
        maxPlayers: c.maxPlayers, isPrivate: c.isPrivate,
        rules: {
          mode: c.mode,
          noPick3: c.mode === 'custom' && c.noPick3,
          noBlockPick2: c.mode === 'custom' && c.noBlockPick2,
          eightHoldOn: c.mode === 'custom' && c.eightHoldOn,
          noWhot20: c.mode === 'custom' && c.noWhot20,
          noReshuffle: c.mode === 'custom' && c.noReshuffle,
          callLastCard: c.mode === 'custom' && c.callLastCard,
        },
      },
    });
    closeSheet();
    await enterRoom(data.room);
    toast(data.message || ('Table ' + data.room.code + ' is open. Share the code with your friends.'));
    if (data.paidFromBalance) loadBalance();
  } catch (e) {
    if (e.status === 401) { closeSheet(); openAuth(); }
    toast(e.message);
    sfx('error');
  }
}
async function payStake(useBalance) {
  const room = state.room;
  if (!room || state.payBusy) return;
  if (!state.player) { toast('Sign in first to pay your stake.'); openAuth(); return; }
  try {
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => {});
    }
  } catch (e) {}
  state.payBusy = true;
  render();
  try {
    const data = await api('/api/payments/initialize', { body: { code: room.code, useBalance: !!useBalance, playerId: room.youId, token: state.token || undefined } });
    if (data.authorizationUrl) { location.href = data.authorizationUrl; return; }
    if (data.room) onRoomUpdate(data.room);
    // Paid from winnings or split: the green lobby banner already
    // says it, a toast would cover the players list.
    if (!data.paidFromBalance) {
      toast(data.message || (data.alreadyPaid ? 'Your stake is already paid.' : 'Stake paid. You are in.'));
    }
    if (data.paidFromBalance) loadBalance();
    sfx('play');
  } catch (e) {
    if (e.data && e.data.room) onRoomUpdate(e.data.room);
    loadBalance();
    toast(e.message);
    sfx('error');
  } finally {
    state.payBusy = false;
    if (state.room && state.room.status === 'lobby') render();
  }
}
async function loadBanks() {
  if (state.banks || state.banksLoading || state.demo) return;
  state.banksLoading = true;
  try {
    const data = await api('/api/banks');
    state.banks = data.banks || [];
    if (state.room && state.room.status === 'finished') render();
    else if (!state.room) {
      const panel = document.getElementById('winnings-panel');
      if (panel) panel.outerHTML = winningsPanelHtml(false);
      else renderHome();
    }
  } catch (e) { /* collect panel shows loading state */ }
  finally { state.banksLoading = false; }
}
function leaveRoom() {
  if (window.WhotVoice) window.WhotVoice.onLeave();
  try { localStorage.removeItem('whot_last_room'); } catch (e) {}
  const calloutRoot = $('#callout-root');
  if (calloutRoot) calloutRoot.innerHTML = '';
  if (state.room && !state.demo) wsSend({ type: 'leave' });
  disconnectWs();
  state.room = null;
  state.knownHandIds = new Set();
  state.lastTopId = null;
  history.pushState({}, '', '/');
  renderHome();
  loadOpenRooms();
  loadLeaderboard();
  loadBalance();
  loadProfile();
  connectPresence();
  checkClipboardForTable({ interactive: false });
}

if ('launchQueue' in window && window.launchQueue && typeof window.launchQueue.setConsumer === 'function') {
  window.launchQueue.setConsumer((launchParams) => {
    if (!launchParams || !launchParams.targetURL) return;
    try {
      const u = new URL(launchParams.targetURL);
      const m = u.pathname.match(/^\/r\/([A-Za-z0-9]+)/);
      if (m) openTableJoinSheetByCode(m[1].toUpperCase(), { fromLaunch: true });
    } catch (e) {}
  });
}
async function copyText(text, doneMsg) {
  try {
    await navigator.clipboard.writeText(text);
    toast(doneMsg || 'Copied.');
  } catch (e) {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); toast(doneMsg || 'Copied.'); }
    catch (e2) { toast(text); }
    ta.remove();
  }
}

document.addEventListener('input', (ev) => {
  const id = ev.target && ev.target.id;
  if (id === 'home-name') state.name = ev.target.value;
  if (id === 'join-code') { state.joinCode = ev.target.value; if (window.WhotGaps) window.WhotGaps.fetchJoinPreview(ev.target.value, api, state.config && state.config.housePercent); }
  if (id === 'fund-custom') state.fundCustom = ev.target.value;
  if (id === 'gift-custom') state.giftCustom = ev.target.value;
  if (id === 'gift-name') state.giftName = ev.target.value;
  if (id === 'gift-note') state.giftNote = ev.target.value;
});
/* ---------------- Click handling ---------------- */
document.addEventListener('click', async (ev) => {
  const el = ev.target.closest('[data-action]');
  if (!el) return;
  const action = el.dataset.action;

  if (action === 'backdrop') {
    if (ev.target === el) closeSheet();
    return;
  }
  if (action === 'close-sheet') { closeSheet(); return; }
  if (action === 'winnings-chip') {
    if (!state.room) { state.homeTab = 'wallet'; state.giftBadge = 0; history.replaceState({}, '', '#wallet'); renderHome(); loadBalance(); loadWalletHistory(); }
    else { const t = document.getElementById('winnings-panel') || document.getElementById('stake-choice'); if (t) t.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
    return;
  }
  if (action === 'home-tab') {
    state.homeTab = el.dataset.tab;
    if (state.homeTab === 'wallet') { state.giftBadge = 0; loadBalance(); loadWalletHistory(); }
    history.replaceState({}, '', '#' + state.homeTab);
    renderHome(); return;
  }
  if (action === 'my-tables-all') {
    openSheet(sheetHead('Your tables') + '<div class="sheet-body">' + (state.myRooms || []).map((r) =>
      '<button class="btn btn-green btn-block btn-big" data-action="join-open" data-code="' + esc(r.code) + '">Continue ' + esc(r.code) + '</button>').join('') + '</div>');
    return;
  }
  if (action === 'open-tables-all') {
    openSheet(sheetHead('Open tables') + '<div class="sheet-body"><button class="btn btn-sm" data-action="refresh-rooms">↻ Refresh</button>' +
      (state.openRooms || []).map(openRoomRowHtml).join('') + '</div>');
    return;
  }
  if (action === 'online-all') { openSheet(sheetHead('Online now') + '<div class="sheet-body">' + onlinePanelHtml(true) + '</div>'); return; }
  if (action === 'open-join') {
    state.joinError = '';
    openSheet(joinSheetHtml());
    return;
  }
  if (action === 'wallet-withdraw') {
    const t = document.getElementById('winnings-panel'); if (t) t.scrollIntoView({ behavior: 'smooth', block: 'center' }); return;
  }
  if (action === 'push-enable') { if (window.WhotPush) window.WhotPush.subscribe(false).then(function (ok) { if (ok) toast('Phone alerts are on.'); if (!state.room) renderHome(); }); return; }
  if (action === 'push-dismiss') { if (window.WhotPush) window.WhotPush.dismiss(); return; }
  if (action === 'push-off') { if (window.WhotPush) window.WhotPush.turnOff().then(function () { toast('Phone alerts are off on this device.'); if (!state.room) renderHome(); }); return; }
  if (action === 'open-fund') { state.fundTab = 'card'; state.fundError = ''; state.dvaError = ''; openSheet(fundSheetHtml()); return; }
  if (action === 'open-dva') {
    state.fundTab = 'transfer'; state.dvaError = ''; state.dvaLoading = false;
    openSheet(fundSheetHtml());
    api('/api/wallet/dva').then((d) => {
      if (d && d.dva) { state.dvaAccount = d.dva; if (state.balance) state.balance.dvaAccount = d.dva; }
      if (d && d.email) state.dvaEmailOnFile = d.email;
      if (state.fundTab === 'transfer' && $('#modal-root') && $('#modal-root').innerHTML) openSheet(fundSheetHtml());
    }).catch(() => {});
    return;
  }
  if (action === 'fund-tab') {
    state.fundTab = el.dataset.tab === 'transfer' ? 'transfer' : 'card';
    state.fundError = ''; state.dvaError = '';
    openSheet(fundSheetHtml());
    if (state.fundTab === 'transfer' && !state.dvaAccount) {
      api('/api/wallet/dva').then((d) => {
        if (d && d.dva) { state.dvaAccount = d.dva; if (state.balance) state.balance.dvaAccount = d.dva; }
        if (d && d.email) state.dvaEmailOnFile = d.email;
        if (state.fundTab === 'transfer' && $('#modal-root') && $('#modal-root').innerHTML) openSheet(fundSheetHtml());
      }).catch(() => {});
    }
    return;
  }
  if (action === 'dva-create') {
    const emailInput = $('#dva-email');
    const typedEmail = emailInput ? String(emailInput.value || '').trim() : '';
    if (emailInput) {
      state.dvaEmail = typedEmail;
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(typedEmail)) {
        state.dvaError = 'Enter a valid email address.';
        openSheet(fundSheetHtml());
        return;
      }
    }
    state.dvaError = ''; state.dvaLoading = true;
    openSheet(fundSheetHtml());
    try {
      const d = await api('/api/wallet/dva', { body: typedEmail ? { email: typedEmail } : {} });
      state.dvaLoading = false;
      if (d && d.dva) {
        state.dvaAccount = d.dva;
        if (state.balance) state.balance.dvaAccount = d.dva;
        toast('Your bank transfer account is ready.');
      }
      openSheet(fundSheetHtml());
    } catch (e) {
      state.dvaLoading = false;
      state.dvaError = (e && e.message) || 'Could not create your bank transfer account right now. You can use card top-up instead.';
      openSheet(fundSheetHtml());
    }
    return;
  }
  if (action === 'copy-dva') {
    copyText(el.dataset.text, 'Account number copied.');
    const btn = el;
    btn.textContent = 'Copied!';
    btn.classList.remove('btn-gold');
    btn.classList.add('btn-green');
    setTimeout(() => {
      if (btn && btn.isConnected) {
        btn.textContent = 'Copy';
        btn.classList.remove('btn-green');
        btn.classList.add('btn-gold');
      }
    }, 2000);
    return;
  }
  if (action === 'fund-preset') { state.fundAmount = Number(el.dataset.value); state.fundCustom = ''; openSheet(fundSheetHtml()); return; }
  if (action === 'fund-continue') {
    const custom = (($('#fund-custom') || {}).value || '').trim();
    state.fundCustom = custom;
    const amt = custom ? Number(custom) : state.fundAmount;
    if (!/^\d+$/.test(custom || String(amt))) state.fundError = 'Enter a whole amount in naira.';
    else if (amt < 100) state.fundError = 'The smallest top-up is ₦100.';
    else if (amt > 50000) state.fundError = 'The most you can add at once is ₦50,000.';
    else state.fundError = '';
    if (state.fundError) { openSheet(fundSheetHtml()); return; }
    state.fundAmount = amt;
    try {
      const data = await api('/api/wallet/fund', { body: { amountNaira: amt } });
      if (data.authorizationUrl) { location.href = data.authorizationUrl; return; }
      state.fundPending = data.reference; state.fundTest = !!data.testMode;
      openSheet(fundSheetHtml());
    } catch (e) { state.fundError = e.message; openSheet(fundSheetHtml()); }
    return;
  }
  if (action === 'fund-simulate') {
    try {
      await api('/api/test/payment', { body: { action: 'fund-settle', reference: state.fundPending, status: el.dataset.value === 'success' ? 'success' : 'failed' } });
      state.fundPending = null; closeSheet(); await loadBalance(); await loadWalletHistory(); renderHome();
      toast(el.dataset.value === 'success' ? 'Funded. Balance updated.' : 'Payment did not go through. Nothing was added.');
    } catch (e) { toast(e.message); }
    return;
  }
  if (action === 'fund-refund') {
    try { const d = await api('/api/wallet/fund-refund', { body: {} }); toast(d.message); await loadBalance(); await loadWalletHistory(); renderHome(); }
    catch (e) { toast(e.message); }
    return;
  }
  if (action === 'open-gift') {
    state.giftError = '';
    try { const d = await api('/api/wallet/gift/recent'); state.giftRecent = d.rivals || []; } catch (e) {}
    openSheet(giftSheetHtml()); return;
  }
  if (action === 'gift-pick') { state.giftRecipient = { accountId: el.dataset.id, name: el.dataset.name }; state.giftName = el.dataset.name; openSheet(giftSheetHtml()); return; }
  if (action === 'gift-preset') { state.giftAmount = Number(el.dataset.value); state.giftCustom = ''; openSheet(giftSheetHtml()); return; }
  if (action === 'gift-review') {
    state.giftName = (($('#gift-name') || {}).value || '').trim();
    state.giftCustom = (($('#gift-custom') || {}).value || '').trim();
    state.giftNote = (($('#gift-note') || {}).value || '').trim().slice(0, 60);
    const amt = state.giftCustom ? Number(state.giftCustom) : state.giftAmount;
    if (!/^\d+$/.test(state.giftCustom || String(amt)) || amt < 100 || amt > 20000) {
      state.giftError = 'Enter a whole amount from ₦100 to ₦20,000.'; openSheet(giftSheetHtml()); return;
    }
    state.giftAmount = amt;
    try {
      if (!state.giftRecipient || state.giftRecipient.name.toLowerCase() !== state.giftName.toLowerCase()) {
        const d = await api('/api/wallet/gift/lookup', { body: { name: state.giftName } });
        state.giftRecipient = d.recipient;
      }
      state.giftError = '';
      state.giftId = (crypto.randomUUID ? crypto.randomUUID() : 'gift-' + Date.now() + '-' + Math.random().toString(16).slice(2));
      openSheet(giftConfirmHtml());
    } catch (e) { state.giftError = e.message; openSheet(giftSheetHtml()); }
    return;
  }
  if (action === 'gift-back') { openSheet(giftSheetHtml()); return; }
  if (action === 'gift-send') {
    if (state.giftBusy) return;
    state.giftBusy = true; openSheet(giftConfirmHtml());
    try {
      const d = await api('/api/wallet/gift', { body: { giftId: state.giftId, toAccountId: state.giftRecipient.accountId, amountNaira: state.giftAmount, note: state.giftNote } });
      closeSheet(); toast(d.message || ('You sent ' + fmtNaira(state.giftAmount) + ' to ' + state.giftRecipient.name + '.'));
      await loadBalance(); await loadWalletHistory(); renderHome();
    } catch (e) { state.giftError = e.message; openSheet(giftConfirmHtml()); }
    finally { state.giftBusy = false; }
    return;
  }
  const renderPaySeatSheet = () => {
    const p = state.paySeatTarget;
    if (!p || !state.room) return;
    const bal = state.balance ? state.balance.balanceKobo : (state.room.winningsKobo || 0);
    const stake = state.room.stakeNaira * 100;
    const low = bal < stake;
    openSheet(sheetHead('Pay their seat') + '<div class="sheet-body"><p class="muted">Pay ' + esc(p.name) + "'s " + fmtNaira(state.room.stakeNaira) +
      ' seat from your wallet? Balance after: ' + fmtKobo(Math.max(0, bal - stake)) + '.</p>' +
      (low ? '<p class="form-error">Your wallet has ' + fmtKobo(bal) + '. You need ' + fmtKobo(stake) + ' to pay this seat.</p>' : '') +
      (state.paySeatError ? '<p class="form-error" role="alert">' + esc(state.paySeatError) + '</p>' : '') +
      '</div><div class="sheet-foot"><button class="btn btn-gold btn-block btn-big" data-action="pay-seat-confirm" ' + (low || state.paySeatBusy ? 'disabled' : '') + '>' +
      (state.paySeatBusy ? 'Paying...' : 'Pay ' + fmtNaira(state.room.stakeNaira)) + '</button>' +
      '<button class="btn btn-block" data-action="close-sheet" ' + (state.paySeatBusy ? 'disabled' : '') + '>Cancel</button></div>');
  };
  if (action === 'pay-seat') {
    const p = playerById(state.room, el.dataset.playerId);
    if (!p) return;
    state.paySeatTarget = p;
    state.paySeatError = '';
    state.paySeatBusy = false;
    state.paySeatId = (crypto.randomUUID ? crypto.randomUUID() : 'pay-' + Date.now() + '-' + Math.random().toString(16).slice(2));
    renderPaySeatSheet();
    return;
  }
  if (action === 'pay-seat-confirm') {
    const p = state.paySeatTarget;
    if (!p || !state.room || state.paySeatBusy) return;
    state.paySeatBusy = true;
    state.paySeatError = '';
    renderPaySeatSheet();
    try {
      const d = await api('/api/rooms/' + state.room.code + '/pay-seat', { body: { playerId: p.id, payId: state.paySeatId } });
      closeSheet(); toast(d.message || ('You paid ' + p.name + "'s seat.")); await loadBalance();
      if (d.room) { state.room = d.room; render(); }
    } catch (e) {
      state.paySeatError = (e && e.message) || 'Could not pay this seat. Try again.';
      sfx('error');
      state.paySeatBusy = false;
      renderPaySeatSheet();
      return;
    } finally {
      state.paySeatBusy = false;
    }
    return;
  }
  if (action === 'toggle-mute') {
    state.soundMode = state.soundMode === 'all' ? 'sfx' : state.soundMode === 'sfx' ? 'off' : 'all';
    applySoundMode();
    render();
    toast(state.soundMode === 'all' ? 'Music and sound on.'
      : state.soundMode === 'sfx' ? 'Sound effects only. Music off.' : 'Sound off.');
    if (state.soundMode !== 'off') sfx('turn');
    return;
  }
  if (action === 'toggle-howto') {
    state.howtoOpen = !state.howtoOpen;
    renderHome();
    return;
  }
  if (action === 'challenge') {
    if (!requireName()) return;
    openChallengeOptions(el.dataset.playerId);
    return;
  }
  if (action === 'challenge-send') { sendChallenge(); return; }
  if (action === 'challenge-accept') {
    if (state.incomingChallenge) presenceSend({ type: 'challenge_accept', id: state.incomingChallenge.id });
    return;
  }
  if (action === 'challenge-decline') {
    if (state.incomingChallenge) presenceSend({ type: 'challenge_decline', id: state.incomingChallenge.id });
    state.incomingChallenge = null;
    closeSheet();
    return;
  }
  if (action === 'pause-request') { wsSend({ type: 'pause_request' }); return; }
  if (action === 'pause-approve') { wsSend({ type: 'pause_vote', approve: true }); return; }
  if (action === 'pause-decline') { wsSend({ type: 'pause_vote', approve: false }); return; }
  if (action === 'resume-game') { wsSend({ type: 'resume' }); return; }
  if (action === 'go-home') {
    ev.preventDefault();
    if (state.room) leaveRoom();
    else { history.pushState({}, '', '/'); renderHome(); loadOpenRooms(); }
    return;
  }
  if (action === 'open-auth') { readName(); openAuth(); return; }
  if (action === 'sign-out') {
    state.token = ''; state.player = null;
    store.set('whot_token', null);
    // Remember the choice and drop the 180-day cookie, so the next launch does not sign back in.
    store.set('whot_signed_out', '1');
    fetch('/api/session/signout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
    renderHome();
    toast('Signed out. You can still play free tables.');
    return;
  }
  if (action === 'auth-back') { state.auth.step = 'form'; state.auth.error = ''; refreshAuth(); return; }
  if (action === 'auth-request') {
    const name = ($('#auth-name') || {}).value || '';
    const email = (($('#auth-email') || {}).value || '').trim();
    if (name.trim()) { state.name = name.trim(); store.set('whot_name', state.name); }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      state.auth.error = 'Please enter a valid email address.';
      state.auth.email = email;
      refreshAuth();
      return;
    }
    state.auth.busy = true; state.auth.error = ''; state.auth.email = email;
    refreshAuth();
    try {
      const data = await api('/api/auth/request', { body: { name: state.name, email } });
      state.auth.step = 'code';
      state.auth.devCode = data.devCode || '';
    } catch (e) {
      state.auth.error = e.message;
    } finally {
      state.auth.busy = false;
      refreshAuth();
    }
    return;
  }
  if (action === 'auth-verify') {
    const code = (($('#auth-code') || {}).value || '').trim();
    if (code.length !== 6) { state.auth.error = 'Type the 6 digit code from your email.'; refreshAuth(); return; }
    state.auth.busy = true; state.auth.error = '';
    refreshAuth();
    try {
      const data = await api('/api/auth/verify', { body: { name: state.name, email: state.auth.email, code, ref: localStorage.getItem('whot_ref') || '' } });
      state.token = data.token;
      state.player = data.player;
      if (data.player && data.player.name) { state.name = data.player.name; store.set('whot_name', state.name); }
      store.set('whot_token', state.token);
      store.set('whot_signed_out', null);
      closeSheet();
      mergeGuestProfile();
      loadBalance();
      toast('Welcome, ' + (state.player ? state.player.name : state.name) + '. You are signed in.');
      sfx('win');
      const pendingCode = sessionStorage.getItem('whot_pending_room');
      if (pendingCode) {
        sessionStorage.removeItem('whot_pending_room');
        joinRoom(pendingCode);
      } else if (state.room) {
        disconnectWs();
        connectWs(state.room.code);
        render();
      } else renderHome();
    } catch (e) {
      state.auth.error = e.message;
      state.auth.busy = false;
      refreshAuth();
    }
    return;
  }

  if (action === 'gaps-open-preview' && window.WhotGaps) {
    const code = el.dataset.code;
    const found = (state.openRooms || []).find((r) => r.code === code);
    if (found) { window.WhotGaps.openTablePreviewSheet(found, state, { openSheet, sheetHead }); return; }
    try {
      const d = await api('/api/rooms/' + encodeURIComponent(code) + '/preview');
      if (d && d.room) { window.WhotGaps.openTablePreviewSheet(d.room, state, { openSheet, sheetHead }); return; }
    } catch (e) { toast(e.message || 'Could not load table details.'); return; }
  }
  if (action === 'gaps-confirm-join') {
    if (!requireName()) return;
    closeSheet();
    joinRoom(el.dataset.code);
    return;
  }
  if (action === 'gaps-open-qm' && window.WhotGaps) {
    window.WhotGaps.qmState.error = '';
    window.WhotGaps.qmState.busy = false;
    openSheet(window.WhotGaps.quickMatchSheetHtml(state, { sheetHead }));
    return;
  }
  if (action === 'gaps-qm-stake' && window.WhotGaps) {
    window.WhotGaps.qmState.stakeNaira = Number(el.dataset.value) || 0;
    window.WhotGaps.qmState.error = '';
    const sheet = $('#modal-root .sheet');
    if (sheet) sheet.innerHTML = window.WhotGaps.quickMatchSheetHtml(state, { sheetHead });
    return;
  }
  if (action === 'gaps-qm-players' && window.WhotGaps) {
    window.WhotGaps.qmState.maxPlayers = Number(el.dataset.value) === 4 ? 4 : 2;
    window.WhotGaps.qmState.error = '';
    const sheet = $('#modal-root .sheet');
    if (sheet) sheet.innerHTML = window.WhotGaps.quickMatchSheetHtml(state, { sheetHead });
    return;
  }
  if (action === 'gaps-qm-go' && window.WhotGaps) {
    if (!requireName()) return;
    window.WhotGaps.qmState.busy = true;
    window.WhotGaps.qmState.error = '';
    const sheet = $('#modal-root .sheet');
    if (sheet) sheet.innerHTML = window.WhotGaps.quickMatchSheetHtml(state, { sheetHead });
    try {
      const data = await api('/api/quick-match', {
        body: {
          stakeNaira: window.WhotGaps.qmState.stakeNaira,
          maxPlayers: window.WhotGaps.qmState.maxPlayers,
          guestId: state.guestId,
          name: (state.player && state.player.name) || state.name
        }
      });
      window.WhotGaps.qmState.busy = false;
      closeSheet();
      await enterRoom(data.room);
      toast(data.matched ? 'Matched! You joined an open table.' : 'Finding players…');
    } catch (e) {
      window.WhotGaps.qmState.busy = false;
      window.WhotGaps.qmState.error = e.message || 'Could not find a match.';
      const sh = $('#modal-root .sheet');
      if (sh) sh.innerHTML = window.WhotGaps.quickMatchSheetHtml(state, { sheetHead });
    }
    return;
  }
  if (action === 'gaps-qm-bot' && state.room && state.room.stakeNaira === 0) {
    wsSend({ type: 'add_bot' });
    setTimeout(() => { if (state.room && state.room.status === 'lobby' && (state.room.players || []).length >= 2) wsSend({ type: 'start' }); }, 350);
    return;
  }
  if (action === 'gaps-share-wa' && window.WhotGaps && state.room) {
    ev.preventDefault();
    window.WhotGaps.triggerWhatsAppShare(el.dataset.kind || 'lobby', state.room, shareLink(state.room));
    return;
  }
  if (action === 'gaps-open-fair-play') {
    history.pushState({}, '', '/fair-play');
    render();
    return;
  }
  if (action === 'gaps-call-last-card') { wsSend({ type: 'call_last_card' }); return; }
  if (action === 'gaps-catch-last-card') { wsSend({ type: 'catch_last_card', targetId: el.dataset.targetId }); return; }
  if (action === 'open-create') { openCreate(); return; }
  if (action === 'challenge-rival') { state.create.isPrivate = true; state.create.maxPlayers = 2; openCreate(); toast('Challenge table for ' + el.dataset.name + '. Create it, then share the code.'); return; }
  if (action === 'create-type') { state.create.staked = el.dataset.value === 'staked'; refreshCreate(); return; }
  if (action === 'stake-chip') {
    state.create.stake = parseInt(el.dataset.value, 10);
    state.create.customStake = '';
    refreshCreate();
    return;
  }
  if (action === 'players-step') {
    const next = state.create.maxPlayers + parseInt(el.dataset.delta, 10);
    state.create.maxPlayers = Math.max(2, Math.min(6, next));
    refreshCreate();
    return;
  }
  if (action === 'create-privacy') { state.create.isPrivate = el.dataset.value === 'private'; refreshCreate(); return; }
  if (action === 'create-mode') {
    state.create.mode = el.dataset.value;
    if (el.dataset.value === 'custom') state.create.noReshuffle = true;
    refreshCreate();
    return;
  }
  if (action === 'create-toggle') {
    const key = el.dataset.key;
    state.create[key] = !state.create[key];
    refreshCreate();
    return;
  }
  if (action === 'create-submit') { createRoom(); return; }

  if (action === 'join-code') {
    const code = (($('#join-code') || {}).value || '').trim().toUpperCase(); state.joinCode = code;
    if (!code) { toast('Type the table code first.'); return; }
    if (!requireName()) return;
    joinRoom(code);
    return;
  }
  if (action === 'join-open') {
    if (!requireName()) return;
    joinRoom(el.dataset.code);
    return;
  }
  if (action === 'refresh-rooms') { loadOpenRooms(); return; }

  if (action === 'copy-link' && state.room) { copyText(shareLink(state.room), 'Link copied. Send it to your friends.'); return; }
  if (action === 'copy-text') { copyText(el.dataset.text, 'Copied.'); return; }
  if (action === 'pay-stake') { payStake(el.dataset.use === 'balance'); return; }
  if (action === 'add-bot') { wsSend({ type: 'add_bot' }); return; }
  if (action === 'kick-player') { wsSend({ type: 'kick', playerId: el.dataset.playerId }); return; }
  if (action === 'ready-up') { wsSend({ type: 'ready', ready: true }); return; }
  if (action === 'start-game') { wsSend({ type: 'start' }); return; }
  if (action === 'rematch') { wsSend({ type: 'rematch' }); return; }
  if (action === 'open-profile') { openProfileSheet(); return; }
  if (action === 'dismiss-welcome') {
    store.set('whot_welcome_seen', lagosDayClient());
    render();
    return;
  }
  if (action === 'share-win') { if (state.room) shareWinCard(state.room); return; }
  if (action === 'leaderboard-tab') {
    state.leaderboardTab = ['week', 'rivals'].includes(el.dataset.tab) ? el.dataset.tab : 'all';
    patchHomePanel('leaderboard-panel', leaderboardPanelHtml());
    if (state.leaderboardTab === 'rivals') {
      loadRivals().then(() => patchHomePanel('leaderboard-panel', leaderboardPanelHtml()));
    }
    return;
  }
  if (action === 'open-rival') { openRivalSheet(el.dataset.playerId, el.dataset.playerName); return; }
  if (action === 'open-rivals') {
    if (state.room) { openRivalsSheet(); return; }
    closeSheet();
    state.leaderboardTab = 'rivals';
    render();
    loadRivals().then(() => patchHomePanel('leaderboard-panel', leaderboardPanelHtml()));
    setTimeout(() => {
      const panel = document.getElementById('leaderboard-panel');
      if (panel) panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
    return;
  }
  if (action === 'reclaim') { wsSend({ type: 'reclaim' }); toast('Welcome back. Your seat is yours again.'); return; }
  if (action === 'leave-room') { leaveRoom(); return; }
  if (action === 'room-mode' && state.room) {
    const r = Object.assign({}, state.room.rules, { mode: el.dataset.value });
    if (el.dataset.value === 'custom' && (!state.room.rules || state.room.rules.mode !== 'custom')) {
      r.noReshuffle = true;
    }
    if (state.demo) { state.room.rules = r; render(); return; }
    wsSend({ type: 'set_rules', rules: r });
    return;
  }
  if (action === 'room-toggle' && state.room) {
    const r = Object.assign({}, state.room.rules, { mode: 'custom' });
    r[el.dataset.key] = !r[el.dataset.key];
    if (state.demo) { state.room.rules = r; render(); return; }
    wsSend({ type: 'set_rules', rules: r });
    return;
  }

  if (action === 'play-card' && state.room) {
    if (state.room.status === 'finished') return;
    if (Date.now() < suppressCardClick) return;
    playCardById(el, el.dataset.cardId);
    return;
  }
  if (action === 'pick-shape') {
    const cardId = state.pendingWhotCardId;
    const shape = el.dataset.shape;
    closeSheet();
    sfx('play');
    if (cardId != null) wsSend({ type: 'play', cardId, calledShape: shape });
    toast('You called ' + SHAPE_LABEL[shape] + '.');
    return;
  }
  if (action === 'draw-card' && state.room) {
    if (state.room.status === 'finished') return;
    const g = state.room.game || {};
    if (roomPaused()) { toast('Game is paused. Waiting for a player to reconnect.'); return; }
    if (g.currentPlayerId !== state.room.youId) { toast('Wait for your turn to pick from Market.'); return; }
    sfx('draw');
    flyCard(el, $('.hand-scroll'), true);
    setTimeout(() => wsSend({ type: 'draw' }), 150);
    return;
  }

  if (action === 'save-bank') {
    const bankCode = ($('#bank-select') || {}).value || '';
    const accountNumber = (($('#bank-account') || {}).value || '').replace(/\D/g, '');
    if (!bankCode) { toast('Choose your bank first.'); return; }
    if (accountNumber.length !== 10) { toast('Account number must be 10 digits.'); return; }
    state.collectBusy = true; render();
    try {
      const data = await api('/api/bank', { body: { bankCode, accountNumber } });
      if (state.room) state.room.bank = data.bank;
      if (state.balance) state.balance.bank = data.bank;
      state.collectMsg = 'Bank saved and verified: ' + data.bank.accountName + '. Now you can withdraw.';
      loadBalance();
      sfx('play');
    } catch (e) {
      toast(e.message); sfx('error');
    } finally { state.collectBusy = false; if (state.room) render(); else renderHome(); }
    return;
  }
  if (action === 'collect-prize' && state.room) {
    state.collectBusy = true; render();
    try {
      const data = await api('/api/payouts/collect', {
        body: { code: state.room.code, gameKey: state.room.gameKey },
      });
      state.room.payoutStatus = data.status || 'queued';
      state.collectMsg = data.message || 'Your prize is in the payout queue. We pay to your bank and email you when it lands.';
      sfx('win');
    } catch (e) {
      toast(e.message); sfx('error');
    } finally { state.collectBusy = false; render(); }
    return;
  }

  if (action === 'keep-playing') {
    state.withdrawMsg = 'Kept in your balance. Use it at your next staked table if you choose.';
    toast('Kept in your winnings.');
    if (!state.room) renderHome(); else render();
    return;
  }
  if (action === 'withdraw-balance') {
    const raw = (($('#withdraw-amount') || {}).value || '').trim();
    state.balanceBusy = true;
    if (!state.room) renderHome(); else render();
    try {
      const data = await api('/api/balance/withdraw', { body: raw ? { amountNaira: Number(raw) } : {} });
      state.withdrawMsg = data.message || 'Withdrawal queued.';
      toast(state.withdrawMsg);
      sfx('win');
      await loadBalance();
    } catch (e) {
      toast(e.message); sfx('error');
    } finally {
      state.balanceBusy = false;
      if (!state.room) renderHome(); else render();
    }
    return;
  }
  if (action === 'move-prize') {
    try {
      const data = await api('/api/balance/move-prize', { body: { payoutId: el.dataset.id } });
      state.withdrawMsg = data.message || 'Moved into your balance.';
      toast(state.withdrawMsg);
      await loadBalance();
      if (!state.room) renderHome();
    } catch (e) { toast(e.message); sfx('error'); }
    return;
  }
  if (action === 'admin-reject') {
    el.disabled = true;
    try {
      await api('/api/admin/payouts/reject', { body: { id: el.dataset.id }, admin: true });
      toast('Withdrawal rejected and credited back to the player balance.');
      await loadAdminQueue();
    } catch (e) { toast(e.message); el.disabled = false; }
    return;
  }
  if (action === 'admin-unlock') {
    const token = (($('#admin-token') || {}).value || '').trim();
    if (!token) { toast('Enter the admin token.'); return; }
    state.adminToken = token;
    try {
      await api('/api/admin/unlock', { body: { token }, admin: true });
      await loadAdminQueue();
      toast('Admin unlocked.');
    } catch (e) {
      state.adminToken = '';
      toast(e.message); sfx('error');
    }
    return;
  }
  if (action === 'music-use' || action === 'music-reset' || action === 'music-preview') {
    try {
      if (action === 'music-preview') {
        if (adminMusicAudio || adminPreviewSynth) { stopAdminPreview(); return; }
        const m = state.adminMusic;
        if (!m || !m.custom) {
          const ctx = ensureAudio();
          if (ctx && ctx.resume) ctx.resume();
          const prevMode = state.soundMode;
          state.soundMode = 'all';
          const prevCustom = musicCustom;
          musicCustom = null;
          adminPreviewSynth = true;
          startMusic();
          musicCustom = prevCustom;
          state.soundMode = prevMode;
          el.textContent = 'Stop preview';
          return;
        }
        adminMusicAudio = new Audio(m.url);
        adminMusicAudio.loop = true;
        adminMusicAudio.volume = ((m.volume == null ? 60 : m.volume) / 100) * 0.5;
        adminMusicAudio.play().catch(() => {});
        el.textContent = 'Stop preview';
        return;
      }
      stopAdminPreview();
      state.adminMusicError = false;
      const musicUrlValue = ($('#music-url') || {}).value || '';
      state.adminMusicNote = action === 'music-use' ? 'Fetching the track...' : '';
      renderAdmin();
      state.adminMusic = action === 'music-use'
        ? await musicAdminCall('/api/admin/music/url', { url: musicUrlValue })
        : await musicAdminCall('/api/admin/music/reset');
      state.adminMusicError = false;
      state.adminMusicNote = action === 'music-use' ? 'Track is live. Players crossfade to it.' : 'Back to the built-in lounge music.';
    } catch (e) { state.adminMusicError = true; state.adminMusicNote = e.message; }
    renderAdmin();
    return;
  }
  if (action === 'admin-lock') {
    await fetch('/api/admin/lock', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
    state.adminData = null; renderAdmin(); return;
  }
  if (action === 'admin-reset-totp') {
    const m = document.getElementById('totp-reset');
    if (m) totpUi('/api/admin/totp/', m, async () => { m.innerHTML = ''; await loadAdminQueue(); }, 'reset');
    return;
  }
  if (action === 'get-app') {
    let code = '';
    try {
      const data = await api('/api/handoff/create', { body: { token: state.token, guestId: state.guestId, name: state.name } });
      code = data.code || '';
    } catch (e) { /* steps still show */ }
    openSheet(sheetHead('Get the app') + '<div style="padding:0 18px 18px">' +
      '<p class="muted">Add Whot to your home screen. It opens full screen, like a real app.</p>' +
      '<p><b>iPhone:</b> tap Share, then Add to Home Screen.</p>' +
      (deferredInstall ? '<p><b>Android:</b> tap Install below.</p>' : '<p><b>Android:</b> open the browser menu, then tap Install app or Add to Home screen.</p>') +
      (deferredInstall ? '<button class="btn btn-gold btn-block" style="min-height:48px" data-action="install-app">Install Whot</button>' : '') +
      (code ? '<p class="muted" style="margin-top:14px">If the app asks, enter this code there. Valid for 10 minutes.</p>' +
        '<div style="font-size:40px;font-weight:800;letter-spacing:6px;text-align:center;margin:8px 0">' + esc(code) + '</div>' +
        '<button class="btn btn-block" style="min-height:48px" data-action="copy-handoff" data-code="' + esc(code) + '">Copy code</button>' : '') + '</div>');
    return;
  }
  if (action === 'paste-join-chip') { checkClipboardForTable({ interactive: true }); return; }
  if (action === 'paste-join-confirm') {
    const code = el.dataset.code;
    const nameInput = $('#paste-join-name');
    if (nameInput && nameInput.value.trim()) {
      state.name = nameInput.value.trim();
      store.set('whot_name', state.name);
    }
    if (!state.name) {
      toast('Please enter your name first.');
      if (nameInput) nameInput.focus();
      return;
    }
    state.pasteJoinRoom = null;
    closeSheet();
    joinRoom(code);
    return;
  }
  if (action === 'paste-join-dismiss') {
    dismissPasteCode(el.dataset.code);
    state.pasteJoinRoom = null;
    closeSheet();
    return;
  }
  if (window.WhotInstall && window.WhotInstall.handleAction(action, el, ev)) return;
  if (action === 'open-ios-install') { openIosInstallSheet(); return; }
  if (action === 'install-app') { if (deferredInstall) { deferredInstall.prompt(); } return; }
  if (action === 'copy-handoff') {
    try { await navigator.clipboard.writeText(el.dataset.code || ''); toast('Code copied.'); } catch (e) { toast(el.dataset.code || ''); }
    return;
  }
  if (action === 'claim-handoff') {
    const input = $('#handoff-code');
    try {
      const data = await api('/api/handoff/claim', { body: { code: input ? input.value : '' } });
      if (data.token) { state.token = data.token; store.set('whot_token', data.token); state.player = data.player; store.set('whot_signed_out', null); }
      if (data.guestId) { state.guestId = data.guestId; store.set('whot_guest', data.guestId); }
      if (data.name || (data.player && data.player.name)) { state.name = data.name || data.player.name; store.set('whot_name', state.name); }
      state.needsContinue = false;
      closeSheet();
      setTimeout(() => showInBanner(state.name || 'player'), 100);
      renderHome(); loadBalance(); loadProfile(); loadLeaderboard(); if (window.WhotBanners) window.WhotBanners.load(true);
    } catch (e) {
      const err = $('#handoff-error');
      if (err) err.textContent = "That code didn't work. Get a new one in Safari.";
    }
    return;
  }
  if (action === 'play-guest') { state.needsContinue = false; closeSheet(); renderHome(); return; }
  if (action === 'pip-open') { pipStart(); return; }
  if (action === 'feed-open') {
    openSheet(sheetHead('Table feed') + '<div class="feed-sheet">' +
      (state.feed || []).map((e) => '<div class="feed-sheet-line">' + esc(e.text) + '</div>').join('') +
      '</div><div style="padding:0 18px 18px"><button class="btn btn-block" data-action="close-sheet">Close</button></div>');
    const sheet = document.querySelector('.feed-sheet'); if (sheet) sheet.scrollTop = sheet.scrollHeight;
    return;
  }
  if (action === 'close-sheet') { closeSheet(); return; }
  if (action === 'fairness-open') {
    const f = state.room && state.room.fairness;
    if (!f) return;
    openSheet(sheetHead('Check the shuffle') + '<div style="padding:0 18px 18px" class="fairness-sheet">' +
      '<p class="muted">The deck was shuffled on the server before the first card was dealt. The code below was published at the start. Check that SHA-256 of the seed plus the dealt order matches it.</p>' +
      '<p><b>Code</b><br><span class="fair-mono">' + esc(f.commit) + '</span></p>' +
      '<p><b>Seed</b><br><span class="fair-mono">' + esc(f.seed || '') + '</span></p>' +
      '<p><b>Dealt order</b><br>' + esc((f.deckOrder || []).join(', ')) + '</p>' +
      '<p id="fair-match" class="muted">Checking...</p>' +
      '<button class="btn btn-block" data-action="close-sheet">Close</button></div>');
    if (window.crypto && crypto.subtle && f.seed) {
      crypto.subtle.digest('SHA-256', new TextEncoder().encode(f.seed + ':' + (f.deckOrder || []).join(','))).then((buf) => {
        const hex = [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
        const el2 = document.getElementById('fair-match');
        if (el2) el2.textContent = hex === f.commit ? 'Match: the shuffle was not changed' : 'Does not match';
      }).catch(() => {});
    } else {
      const el2 = document.getElementById('fair-match'); if (el2) el2.textContent = '';
    }
    return;
  }
  if (action === 'tease-open') {
    teaseOpen = !teaseOpen;
    if (state.room) renderTable(state.room);
    const fab = document.querySelector('.tease-fab');
    if (fab) fab.setAttribute('aria-expanded', String(teaseOpen));
    return;
  }
  if (action === 'tease-send') { wsSend({ type: 'tease', i: Number(el.dataset.i) }); teaseOpen = false; if (state.room) renderTable(state.room); return; }
  if (action === 'tease-emoji') { wsSend({ type: 'tease', e: Number(el.dataset.i) }); teaseOpen = false; if (state.room) renderTable(state.room); return; }
  if (action === 'tease-mute') {
    store.set('whot_tease_mute', teaseMuted() ? '0' : '1');
    if (teaseMuted()) document.querySelectorAll('.tease-pop').forEach((b) => b.remove());
    if (state.room) renderTable(state.room);
    return;
  }
  if (action === 'admin-credit') {
    const input = document.getElementById('credit-' + el.dataset.id); const amt = input ? input.value : '';
    if (!amt) return;
    try { await api('/api/admin/balance/credit', { admin: true, body: { accountId: el.dataset.id, amountNaira: Number(amt), key: 'olatide-' + Date.now(), why: 'Refund to balance, paid table did not survive' } }); toast('Credited.'); loadAdminQueue(); }
    catch (e) { toast(e.message); }
    return;
  }
  if (action === 'admin-tab') { state.adminTab = el.dataset.tab; renderAdmin(); return; }
  if (action === 'admin-refresh') {
    try { await loadAdminQueue(); } catch (e) { toast(e.message); }
    return;
  }
  if (action === 'admin-refund-choice') {
    const row = ((state.adminData && state.adminData.payouts) || []).find((p) => p.id === el.dataset.id);
    if (!row) return;
    const choice = el.dataset.choice;
    const where = choice === 'card' ? 'their card' : 'their wallet';
    openSheet(sheetHead('Refund ' + fmtKobo(row.amountKobo) + '?') +
      '<div class="sheet-body"><p>Send ' + fmtKobo(row.amountKobo) + ' to ' + esc(row.name || 'this player') +
      ', to ' + where + '.</p>' +
      '<p class="muted" style="margin-top:8px">One road only. Once you pick, the other road closes. It cannot go to both.</p>' +
      '<button class="btn ' + (choice === 'card' ? 'btn-gold' : 'btn-green') + ' btn-block btn-big" style="margin-top:16px" data-action="admin-refund-confirm" data-choice="' + esc(choice) + '" data-id="' + esc(row.id) + '">Yes, refund to ' + esc(choice) + '</button>' +
      '<button class="btn btn-block" style="margin-top:10px" data-action="close-sheet">Cancel</button></div>');
    return;
  }
  if (action === 'admin-refund-confirm') {
    el.disabled = true;
    el.textContent = 'Sending...';
    try {
      const data = await api('/api/admin/payouts/refund-choice', { admin: true, body: { id: el.dataset.id, choice: el.dataset.choice } });
      closeSheet();
      toast(data.message || 'Refund done.');
      await loadAdminQueue();
    } catch (e) {
      toast(e.message);
      el.disabled = false;
      el.textContent = 'Yes, refund to ' + el.dataset.choice;
      loadAdminQueue();
    }
    return;
  }
  if (action === 'admin-mark-paid' || action === 'admin-send') {
    const path = action === 'admin-mark-paid' ? '/api/admin/payouts/manual' : '/api/admin/payouts/send';
    el.disabled = true;
    try {
      await api(path, { body: { id: el.dataset.id }, admin: true });
      toast(action === 'admin-mark-paid' ? 'Marked as paid.' : 'Payout sent.');
      await loadAdminQueue();
    } catch (e) {
      toast(e.message); sfx('error');
      el.disabled = false;
    }
    return;
  }
});
function roomPaused() { return !!(state.room && state.room.paused); }

document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') closeSheet();
  if (ev.key === 'Enter') {
    if (ev.target.id === 'join-code') { const b = $('[data-action="join-code"]'); if (b) b.click(); }
    if (ev.target.id === 'auth-email' || ev.target.id === 'auth-name') { const b = $('[data-action="auth-request"]'); if (b) b.click(); }
    if (ev.target.id === 'auth-code') { const b = $('[data-action="auth-verify"]'); if (b) b.click(); }
    if (ev.target.id === 'admin-token') { const b = $('[data-action="admin-unlock"]'); if (b) b.click(); }
  }
});
document.addEventListener('change', async (ev) => {
  if (ev.target.id === 'music-file') {
    const file = ev.target.files && ev.target.files[0];
    if (!file) return;
    stopAdminPreview();
    state.adminMusicError = false;
    state.adminMusicNote = 'Uploading...';
    renderAdmin();
    try {
      const res = await fetch('/api/admin/music/upload', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': file.type || 'application/octet-stream', 'x-file-name': encodeURIComponent(file.name) },
        body: file
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) throw new Error(data.message || 'That track could not be used.');
      state.adminMusic = data;
      state.adminMusicError = false;
      state.adminMusicNote = 'Track is live. Players crossfade to it.';
    } catch (e) { state.adminMusicError = true; state.adminMusicNote = e.message; }
    renderAdmin();
  }
  if (ev.target.id === 'music-volume') {
    try {
      state.adminMusic = await musicAdminCall('/api/admin/music/volume', { volume: Number(ev.target.value) });
      renderAdmin();
    } catch (e) { state.adminMusicNote = e.message; renderAdmin(); }
  }
});
document.addEventListener('input', (ev) => {
  if (ev.target.id === 'admin-player-filter') { state.adminFilter = ev.target.value; const v = ev.target.value; renderAdmin(); const el = document.getElementById('admin-player-filter'); if (el) { el.focus(); el.setSelectionRange(v.length, v.length); } return; }
  if (ev.target.id === 'music-volume') {
    const v = $('#music-volume-val'); if (v) v.textContent = ev.target.value + '%';
  }
  if (ev.target.id === 'home-name') {
    state.name = ev.target.value;
    store.set('whot_name', state.name.trim());
    clearTimeout(state.presenceNameTimer);
    state.presenceNameTimer = setTimeout(sendPresence, 500);
  }
  if (ev.target.id === 'bank-account') {
    ev.target.value = ev.target.value.replace(/\D/g, '').slice(0, 10);
  }
});

function reducedMotion() { return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches; }
function clearFlights() { document.querySelectorAll('.fly-clone').forEach((e) => e.remove()); }
function flyClone(fromRect, toRect, html, opts) {
  opts = opts || {};
  if (reducedMotion() || !fromRect || !toRect) return;
  if (document.querySelectorAll('.fly-clone').length >= 8) return;
  const clone = document.createElement('div');
  clone.className = 'fly-clone' + (opts.deal ? ' deal-clone' : '');
  clone.innerHTML = html;
  clone.style.left = fromRect.left + 'px';
  clone.style.top = fromRect.top + 'px';
  clone.style.width = (opts.w || 44) + 'px';
  clone.style.height = (opts.h || 62) + 'px';
  document.body.appendChild(clone);
  const dx = (toRect.left + toRect.width / 2) - (fromRect.left + fromRect.width / 2);
  const dy = (toRect.top + toRect.height / 2) - (fromRect.top + fromRect.height / 2);
  const anim = clone.animate([
    { transform: 'translate(0,0) rotate(0deg) scale(1)', opacity: 1 },
    { transform: 'translate(' + dx + 'px,' + dy + 'px) rotate(4deg) scale(0.9)', opacity: 0.95 },
  ], { duration: opts.duration || 320, delay: opts.delay || 0, easing: 'cubic-bezier(.25,.8,.35,1)', fill: 'backwards' });
  anim.onfinish = () => clone.remove();
  setTimeout(() => clone.remove(), (opts.delay || 0) + 600);
}
function rectOf(sel) { const el = typeof sel === 'string' ? document.querySelector(sel) : sel; return el ? el.getBoundingClientRect() : null; }
function oppFanRect(playerId) {
  const el = document.querySelector('.opp[data-player-id="' + CSS.escape(String(playerId)) + '"] .opp-fan');
  return el ? el.getBoundingClientRect() : null;
}
function animateFeedEntry(entry) {
  if (reducedMotion() || !state.room) return;
  const you = state.room.youId;
  const market = rectOf('.market-btn');
  const discard = rectOf('.discard-slot');
  const hand = rectOf('#hand-wrap');
  const back = cardBackHtml();
  if (entry.card && entry.playerId && entry.playerId !== you) {
    flyClone(oppFanRect(entry.playerId), discard, back, { duration: 320 });
  }
  if (entry.kind === 'draw' && entry.playerId) {
    const n = Math.min(entry.count || 1, 4);
    const target = entry.playerId === you ? hand : oppFanRect(entry.playerId);
    for (let i = 0; i < n; i++) flyClone(market, target, back, { delay: i * 90, duration: 320 });
    if (entry.playerId !== you) {
      const c = document.querySelector('.opp[data-player-id="' + CSS.escape(String(entry.playerId)) + '"] .opp-count');
      if (c && c.animate) c.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.35)' }, { transform: 'scale(1)' }], { duration: 320 });
    }
  }
  if (entry.kind === 'general-market' && Array.isArray(entry.draws)) {
    entry.draws.forEach((d, i) => {
      const target = d.playerId === you ? hand : oppFanRect(d.playerId);
      flyClone(market, target, back, { delay: i * 90, duration: 320 });
    });
  }
  if (entry.kind === 'reshuffle') {
    const m = document.querySelector('.market-btn');
    if (m && m.animate) m.animate([{ transform: 'rotate(0deg)' }, { transform: 'rotate(-4deg)' }, { transform: 'rotate(4deg)' }, { transform: 'rotate(0deg)' }], { duration: 360 });
  }
}
function dealAnimation() {
  if (reducedMotion() || !state.room) return;
  const market = rectOf('.market-btn');
  const hand = rectOf('#hand-wrap');
  const back = cardBackHtml();
  for (let i = 0; i < 5; i++) flyClone(market, hand, back, { delay: i * 70, duration: 340, deal: true });
  document.querySelectorAll('.opp-fan').forEach((fan, j) => {
    for (let i = 0; i < 3; i++) flyClone(market, fan.getBoundingClientRect(), back, { delay: (j * 3 + i) * 70, duration: 340, deal: true });
  });
}
function flyCard(fromEl, toEl, shrink) {
  if (reducedMotion()) return;
  if (!fromEl || !toEl || !fromEl.animate) return;
  try {
    const a = fromEl.getBoundingClientRect();
    const b = toEl.getBoundingClientRect();
    const clone = fromEl.cloneNode(true);
    clone.className = 'fly-clone';
    clone.removeAttribute('data-action');
    clone.style.left = a.left + 'px';
    clone.style.top = a.top + 'px';
    clone.style.width = a.width + 'px';
    clone.style.height = a.height + 'px';
    document.body.appendChild(clone);
    const dx = (b.left + b.width / 2) - (a.left + a.width / 2);
    const dy = (b.top + b.height / 2) - (a.top + a.height / 2);
    const scale = shrink ? 0.78 : Math.min(1.28, (b.width || a.width) / a.width);
    const anim = clone.animate([
      { transform: 'translate(0,0) rotate(0deg) scale(1)', opacity: 1 },
      { transform: 'translate(' + dx + 'px,' + dy + 'px) rotate(' + (shrink ? -6 : 3) + 'deg) scale(' + scale + ')', opacity: 0.92 },
    ], { duration: 300, easing: 'cubic-bezier(.25,.8,.35,1)' });
    anim.onfinish = () => clone.remove();
    setTimeout(() => clone.remove(), 450);
  } catch (e) {}
}

/* ---------------- Demo mode (localhost screenshots only) ---------------- */
function demoPlayer(id, name, extra) {
  return Object.assign({
    id, name, isBot: false, paid: true, connected: true, afkBot: false,
    cardCount: 5, lastCard: false, eliminated: false, isTurn: false,
    isHost: false, timeoutCount: 0,
  }, extra || {});
}
function demoRoom(status) {
  const now = Date.now();
  const players = [
    demoPlayer('you', 'Tunde', { isHost: true, cardCount: 6, isTurn: status === 'playing' }),
    demoPlayer('p2', 'Adaeze', { cardCount: 1, lastCard: true }),
    demoPlayer('p3', 'Chidi', { cardCount: 4 }),
    demoPlayer('p4', 'Funke', { cardCount: 7, isBot: true }),
  ];
  const room = {
    code: 'K7P2QX', status, hostId: 'you', youId: 'you', isPrivate: false,
    maxPlayers: 4, stakeNaira: 500, potKobo: 200000, housePercent: 10,
    houseKobo: 20000, prizeKobo: 180000,
    rules: { mode: 'custom', noPick3: true, noBlockPick2: false, eightHoldOn: true },
    rulesLocked: true, players, game: null,
    paused: false, pauseUntil: null, pausedForName: null,
    turnDeadline: now + 21000, serverNow: now,
    winnerId: null, winnerName: null, gameKey: 'demo-game-1',
    payoutStatus: null, bank: null,
  };
  if (status === 'playing' || status === 'finished') {
    room.game = {
      yourHand: [
        { id: 'c1', shape: 'triangle', value: 2 },
        { id: 'c2', shape: 'circle', value: 7 },
        { id: 'c3', shape: 'star', value: 5 },
        { id: 'c4', shape: 'square', value: 14 },
        { id: 'c5', shape: 'cross', value: 1 },
        { id: 'c6', shape: 'whot', value: 20 },
      ],
      topCard: { id: 't1', shape: 'circle', value: 2 },
      calledShape: null, marketCount: 23, currentPlayerId: 'you',
      pendingPick: 2, pendingKind: 'pick2', playableIds: ['c1'],
      winnerId: null, finishReason: null, handValues: null,
      lastEvent: { kind: 'pick2', playerId: 'p4', text: 'Funke played Pick Two', at: now },
    };
  }
  if (status === 'finished') {
    room.winnerId = 'you';
    room.winnerName = 'Tunde';
    room.bank = { bankName: 'GTBank', accountName: 'TUNDE A. BELLO', last4: '4821' };
    players[0].cardCount = 0;
    players[0].isTurn = false;
    room.game.yourHand = [];
    room.game.topCard = { id: 't9', shape: 'star', value: 8 };
    room.game.pendingPick = 0;
    room.game.pendingKind = null;
    room.game.playableIds = [];
    room.game.winnerId = 'you';
    room.game.finishReason = 'checkup';
    room.game.marketCount = 11;
  }
  return room;
}
function startDemo() {
  state.name = 'Tunde';
  state.player = { id: 'you', email: 'tunde@example.com', name: 'Tunde' };
  state.config = { housePercent: 10, payMode: 'test', paymentsReady: true };
  state.openRoomsLoaded = true;
  state.openRooms = [
    { code: 'AB3K9Q', hostName: 'Adaeze', stakeNaira: 200, players: 3, maxPlayers: 4, rules: { mode: 'standard' }, status: 'lobby' },
    { code: 'ZM7X2P', hostName: 'Chidi', stakeNaira: 1000, players: 2, maxPlayers: 6, rules: { mode: 'custom', noPick3: true }, status: 'lobby' },
    { code: 'QW4E8R', hostName: 'Funke', stakeNaira: 0, players: 2, maxPlayers: 4, rules: { mode: 'standard' }, status: 'lobby' },
  ];
  state.banks = [
    { code: '058', name: 'GTBank' }, { code: '011', name: 'First Bank' },
    { code: '033', name: 'UBA' }, { code: '044', name: 'Access Bank' },
  ];
  state.presenceId = 'you';
  state.onlinePlayers = [
    { id: 'you', name: 'Tunde', inGame: false },
    { id: 'on1', name: 'Adaeze', inGame: false },
    { id: 'on2', name: 'Chidi', inGame: true },
    { id: 'on3', name: 'Funke', inGame: false },
  ];
  loadLeaderboard();
  if (state.demo === 'lobby') { renderHome(); return; }
  if (state.demo === 'custom') {
    renderHome();
    Object.assign(state.create, {
      staked: true, stake: 500, customStake: '', maxPlayers: 4,
      isPrivate: false, mode: 'custom',
      noPick3: true, noBlockPick2: true, eightHoldOn: true, noWhot20: true, noReshuffle: true,
    });
    openSheet(createSheetHtml());
    bindCustomStake();
    const sheetBody = $('#create-body');
    const rulesEl = $('#create-rules');
    if (sheetBody && rulesEl) {
      sheetBody.scrollTop = Math.max(0, rulesEl.offsetTop - 14);
    }
    return;
  }
  if (state.demo === 'table') {
    state.room = demoRoom('playing');
    state.serverOffset = 0;
    state.turnTotalMs = 30000;
    render();
    return;
  }
  if (state.demo === 'shape') {
    state.room = demoRoom('playing');
    state.room.game.topCard = { id: 't2', shape: 'cross', value: 7 };
    state.room.game.pendingPick = 0;
    state.room.game.pendingKind = null;
    state.room.game.playableIds = ['c2', 'c6'];
    state.serverOffset = 0;
    state.turnTotalMs = 30000;
    render();
    openShapePicker('c6');
    return;
  }
  if (state.demo === 'toast' || state.demo === 'afk') {
    state.room = demoRoom('playing');
    if (state.demo === 'afk') {
      state.room.paused = true;
      state.room.pauseKind = 'offline';
      state.room.pausedForName = 'Adaeze';
      state.room.players[1].connected = false;
      state.room.game.currentPlayerId = 'p2';
      state.room.game.pendingPick = 0;
      state.room.game.pendingKind = null;
      state.room.game.playableIds = [];
    }
    state.serverOffset = 0;
    state.turnTotalMs = 30000;
    render();
    if (state.demo === 'toast') {
      callout('PICK TWO! +2');
      toast('Funke played Triangle 2. Pick Two!');
    } else {
      toast('Adaeze disconnected. Their turn timer is frozen until they reconnect.');
    }
    return;
  }
  if (state.demo === 'roomlobby') {
    state.room = demoRoom('lobby');
    state.room.stakeNaira = 0;
    state.room.players = state.room.players.slice(0, 2);
    state.room.players[1].isBot = true;
    state.room.players[1].name = 'Ada Bot';
    state.serverOffset = 0;
    render();
    toast('Table K7P2QX is open. Share the code with your friends.');
    return;
  }
  if (state.demo === 'big') {
    state.room = demoRoom('playing');
    state.room.game.pendingPick = 0;
    state.room.game.pendingKind = null;
    state.room.game.topCard = { id: 't1', shape: 'circle', value: 7 };
    state.room.game.yourHand = [
      { id: 'b1', shape: 'circle', value: 7 },
      { id: 'b2', shape: 'triangle', value: 2 },
      { id: 'b3', shape: 'star', value: 5 },
      { id: 'b4', shape: 'square', value: 14 },
      { id: 'b5', shape: 'cross', value: 1 },
      { id: 'b6', shape: 'whot', value: 20 },
      { id: 'b7', shape: 'circle', value: 10 },
      { id: 'b8', shape: 'triangle', value: 8 },
      { id: 'b9', shape: 'square', value: 3 },
    ];
    state.room.game.playableIds = ['b1', 'b6', 'b7'];
    state.room.players[0].cardCount = 9;
    state.serverOffset = 0;
    state.turnTotalMs = 30000;
    render();
    return;
  }
  if (state.demo === 'pause') {
    state.room = demoRoom('playing');
    state.room.pauseVote = {
      byId: 'p2', byName: 'Adaeze', mine: false, awaitingYou: true,
      approvals: 0, needed: 1, expiresAt: Date.now() + 20000,
    };
    state.serverOffset = 0;
    state.turnTotalMs = 30000;
    render();
    return;
  }
  if (state.demo === 'win') {
    state.room = demoRoom('finished');
    state.serverOffset = 0;
    render();
  }
  if (state.demo === 'count') {
    state.room = demoRoom('finished');
    state.room.rules = { mode: 'custom', noReshuffle: true };
    state.room.winnerId = 'p2';
    state.room.winnerName = 'Adaeze';
    state.room.game.finishReason = 'count';
    state.room.game.marketCount = 0;
    state.room.game.handValues = { you: 17, p2: 7, p3: 30, p4: 12 };
    state.room.game.tenderedHands = {
      you: [{ id: 'd1', shape: 'circle', value: 7 }, { id: 'd2', shape: 'star', value: 5 }],
      p2: [{ id: 'd3', shape: 'square', value: 3 }, { id: 'd4', shape: 'cross', value: 4 }],
      p3: [{ id: 'd5', shape: 'whot', value: 20 }, { id: 'd6', shape: 'star', value: 5 }],
      p4: [{ id: 'd7', shape: 'triangle', value: 9 }, { id: 'd8', shape: 'circle', value: 3 }],
    };
    state.serverOffset = 0;
    render();
  }
}

/* ---------------- Init ---------------- */
async function init() {
  if (window.WhotInstall) window.WhotInstall.init({ renderHome, toast, getDeferredInstall: () => deferredInstall });
  if (state.demo) { startDemo(); if (window.__whotSplashReady) window.__whotSplashReady(); return; }

  if (location.pathname === '/admin') { renderAdmin(); return; }

  const params = new URLSearchParams(location.search);
  const roomMatch = location.pathname.match(/^\/r\/([A-Za-z0-9]+)/);
  const roomCode = roomMatch ? roomMatch[1].toUpperCase() : null;
  const reference = params.get('reference') || params.get('trxref');
  if (params.get('ref')) localStorage.setItem('whot_ref', params.get('ref'));

  // Restore identity from the 180-day HttpOnly cookie whenever this device has no
  // saved sign-in. A saved guest id must not block it: iOS can drop localStorage
  // (or one key) while the server-set cookie survives. Only an explicit Sign out
  // (whot_signed_out) stops the restore.
  let restored = false;
  const signedOutHere = store.get('whot_signed_out') === '1';
  const hadLocalIdentity = !!(state.token || state.guestId);
  if (!state.token && !signedOutHere) {
    try {
      const data = await api('/api/session/restore');
      if (data.token && data.player) {
        state.token = data.token; store.set('whot_token', data.token);
        state.player = data.player;
        store.set('whot_signed_out', null);
        if (data.player.name) { state.name = data.player.name; store.set('whot_name', state.name); }
        restored = true;
      } else if (data.guestId && !state.guestId) {
        state.guestId = data.guestId; store.set('whot_guest', data.guestId);
        if (data.name && !state.name) { state.name = data.name; store.set('whot_name', data.name); }
        restored = true;
      }
    } catch (e) { /* offline: local identity stands */ }
  }
  if (!state.guestId) { state.guestId = newGuestId(); store.set('whot_guest', state.guestId); }
  api('/api/session/guest', { body: { guestId: state.guestId, name: state.name } }).catch(() => {});
  if (restored && isStandalone && state.name) setTimeout(() => showInBanner(state.name), 600);
  const showedProfileWelcome = window.WhotInstall ? window.WhotInstall.handleProfileLaunch() : false;
  if (isStandalone && !restored && !state.token && !hadLocalGuest && !state.name && !showedProfileWelcome) {
    state.needsContinue = true;
    setTimeout(() => {
      openSheet(sheetHead('Continue from Safari') + '<div style="padding:0 18px 18px">' +
        '<p class="muted">Played in Safari before? Enter the code from Get the app there.</p>' +
        '<label class="field"><span>Code</span><input type="text" id="handoff-code" autocomplete="one-time-code" autocapitalize="characters" placeholder="ABC234" style="min-height:52px;font-size:22px;letter-spacing:4px;text-transform:uppercase"></label>' +
        '<p id="handoff-error" role="alert" style="color:#b3261e;font-weight:600"></p>' +
        '<button class="btn btn-gold btn-block" style="min-height:52px" data-action="claim-handoff">Continue</button>' +
        '<button class="btn btn-block" style="min-height:48px;margin-top:10px" data-action="open-auth">Sign in with email</button>' +
        '<button class="btn btn-block" style="min-height:48px;margin-top:10px" data-action="play-guest">Play as guest</button></div>');
    }, 400);
  }

  renderHome();
  connectPresence();
  loadLeaderboard();

  try {
    const cfg = await api('/api/config');
    // Admin-managed tease lines and emoji reactions (Admin desk > Settings).
    if (cfg.teases && Array.isArray(cfg.teases.presets) && cfg.teases.presets.length) TEASE_PRESETS = cfg.teases.presets.slice();
    if (cfg.teases && Array.isArray(cfg.teases.emojis) && cfg.teases.emojis.length) TEASE_EMOJIS = cfg.teases.emojis.slice();
    state.config = {
      housePercent: cfg.housePercent == null ? 10 : cfg.housePercent,
      payMode: cfg.payMode || 'off',
      paymentsReady: !!cfg.paymentsReady,
    };
  } catch (e) { /* defaults stand */ }

  if (state.token) {
    try {
      const data = await api('/api/me');
      state.player = data.player;
      // Sliding session: the server returns a fresh 180-day token.
      if (data.token && data.token !== state.token) { state.token = data.token; store.set('whot_token', data.token); }
      if (data.player && data.player.name && !state.name) state.name = data.player.name;
    } catch (e) {
      // Only a real "not signed in" answer signs the player out. A network drop,
      // timeout or server restart keeps the saved sign-in for the next try.
      if (e && e.status === 401) {
        state.token = '';
        store.set('whot_token', null);
        if (!signedOutHere) {
          try {
            const back = await api('/api/session/restore');
            if (back.token && back.player) {
              state.token = back.token; store.set('whot_token', back.token);
              state.player = back.player;
              if (back.player.name && !state.name) { state.name = back.player.name; store.set('whot_name', state.name); }
            }
          } catch (e2) { /* offline: stay as is */ }
        }
      }
    }
  }

  if (window.__whotSplashReady) { renderHome(); window.__whotSplashReady(); }

  if (reference && (reference.startsWith('whotfund') || params.get('fund') === '1')) {
    state.homeTab = 'wallet';
    state.fundMsg = 'Waiting for your payment to confirm. Your wallet updates by itself.';
    renderHome();
    for (let i = 0; i < 40; i++) {
      try {
        const d = await api('/api/wallet/fund/status?reference=' + encodeURIComponent(reference));
        if (d.status === 'paid') { state.fundMsg = fmtKobo(d.amountKobo) + ' added to your wallet. Balance: ' + fmtKobo(d.balanceKobo) + '.'; break; }
        if (d.status === 'failed') { state.fundMsg = 'Payment did not go through. Nothing was added.'; break; }
      } catch (e) { break; }
      await new Promise((r) => setTimeout(r, 3000));
    }
    history.replaceState({}, '', '/#wallet');
    await loadBalance(); await loadWalletHistory(); renderHome();
  } else if (reference) {
    try {
      await api('/api/payments/status?reference=' + encodeURIComponent(reference));
      toast('Payment received. Welcome back to your table.');
      sfx('play');
    } catch (e) {
      toast('We are still confirming your payment. Your seat is safe.');
    }
    history.replaceState({}, '', roomCode ? '/r/' + roomCode : '/');
  }

  if (roomCode && isStandalone && !reference) {
    renderHome();
    loadOpenRooms();
    loadBalance();
    const shown = await openTableJoinSheetByCode(roomCode, { fromLaunch: true });
    if (shown) return;
  }
  if (roomCode) {
    if (!state.name) {
      sessionStorage.setItem('whot_pending_room', roomCode);
      renderHome();
      toast('You were invited to table ' + roomCode + '. Enter your name, then join.');
      const codeInput = $('#join-code');
      if (codeInput) codeInput.value = roomCode;
      const nameInput = $('#home-name');
      if (nameInput) nameInput.focus();
      loadOpenRooms();
      return;
    }
    renderHome();
    await joinRoom(roomCode);
    loadBalance();
    if (!state.room) loadOpenRooms();
    return;
  }

  renderHome();
  loadOpenRooms();
  loadLeaderboard();
  loadBalance();
  loadProfile();
  connectPresence();
}

window.addEventListener('focus', () => { loadBalance(); loadProfile(); });
window.addEventListener('popstate', () => {
  if (state.demo) return;
  if (location.pathname === '/admin') { renderAdmin(); return; }
  const m = location.pathname.match(/^\/r\/([A-Za-z0-9]+)/);
  if (m && (!state.room || state.room.code !== m[1].toUpperCase())) joinRoom(m[1].toUpperCase());
  else if (!m && state.room) { disconnectWs(); state.room = null; renderHome(); loadOpenRooms(); }
});

window.__whotVoiceHost = {
  getState: () => state,
  wsSend,
  api,
  toast,
  openSheet,
  closeSheet,
  unlockAudio,
  setMusicDuck,
};

init();


if (window.WhotBanners) {
  window.WhotBanners.setNavHandler((dest) => {
    if (dest === 'cup') {
      state.homeTab = 'ranks';
      state.leaderboardTab = 'week';
      history.replaceState({}, '', '#ranks');
      renderHome();
      loadLeaderboard();
      return;
    }
    if (dest === 'wallet' || dest === 'topup') {
      state.homeTab = 'wallet';
      history.replaceState({}, '', '#wallet');
      loadBalance();
      loadWalletHistory();
      renderHome();
      if (dest === 'topup' && state.player) {
        state.fundError = '';
        openSheet(fundSheetHtml());
      }
      return;
    }
    if (dest === 'quick-match' && window.WhotGaps) {
      window.WhotGaps.qmState.error = '';
      window.WhotGaps.qmState.busy = false;
      openSheet(window.WhotGaps.quickMatchSheetHtml(state, { sheetHead }));
      return;
    }
    if (dest && dest.startsWith('table:')) {
      const code = dest.slice(6);
      if (!requireName()) return;
      joinRoom(code);
    }
  });
}
window.WhotPushRerender = function () { try { if (!state.room && !state.demo && (!state.homeTab || state.homeTab === 'play')) renderHome(); } catch (e) {} };
