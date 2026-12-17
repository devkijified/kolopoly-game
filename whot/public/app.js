'use strict';

/* Whot by Kolopoly. Vanilla SPA talking to the whot server contract. */

const $ = (sel, root) => (root || document).querySelector(sel);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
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
  openRooms: [],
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
  muted: store.get('whot_mute') === '1',
  adminToken: '',
  adminData: null,
  banks: null,
  banksLoading: false,
  collectMsg: '',
  collectBusy: false,
  create: {
    staked: false, stake: 500, customStake: '', maxPlayers: 4,
    isPrivate: false, mode: 'standard',
    noPick3: false, noBlockPick2: false, eightHoldOn: false, noWhot20: false,
  },
  auth: { step: 'form', email: '', devCode: '', error: '', busy: false },
  joinBusy: false,
  payBusy: false,
};
if (!state.guestId) { state.guestId = newGuestId(); store.set('whot_guest', state.guestId); }

const isLocal = ['localhost', '127.0.0.1'].includes(location.hostname);
const demoParam = new URLSearchParams(location.search).get('demo');
if (isLocal && ['lobby', 'custom', 'table', 'shape', 'win', 'toast', 'afk'].includes(demoParam)) state.demo = demoParam;

/* ---------------- Audio ---------------- */
let audioCtx = null;
function beep(freq, dur, delay, type) {
  if (state.muted) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const t = audioCtx.currentTime + (delay || 0);
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type || 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.14, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(t); osc.stop(t + dur + 0.02);
  } catch (e) {}
}
function cardSnap() {
  if (state.muted) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const t = audioCtx.currentTime;
    const len = Math.floor(audioCtx.sampleRate * 0.045);
    const buf = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = audioCtx.createBufferSource(); src.buffer = buf;
    const filter = audioCtx.createBiquadFilter(); filter.type = 'bandpass'; filter.frequency.value = 1900; filter.Q.value = 0.8;
    const gain = audioCtx.createGain(); gain.gain.value = 0.22;
    src.connect(filter).connect(gain).connect(audioCtx.destination);
    src.start(t);
  } catch (e) {}
}
function sfx(kind) {
  if (kind === 'play') { cardSnap(); beep(520, 0.09, 0.02, 'triangle'); beep(780, 0.1, 0.08, 'triangle'); }
  else if (kind === 'draw') { cardSnap(); beep(330, 0.1, 0.03, 'triangle'); }
  else if (kind === 'hold') { cardSnap(); beep(587, 0.1, 0.02, 'triangle'); beep(880, 0.16, 0.11, 'triangle'); }
  else if (kind === 'suspension') { cardSnap(); beep(392, 0.14, 0.02, 'sine'); beep(262, 0.22, 0.14, 'sine'); }
  else if (kind === 'general') { cardSnap(); [440, 554, 659, 880].forEach((f, i) => beep(f, 0.13, 0.03 + i * 0.07, 'triangle')); }
  else if (kind === 'pick3') { cardSnap(); [330, 262, 196].forEach((f, i) => beep(f, 0.15, 0.03 + i * 0.11, 'square')); }
  else if (kind === 'last') { beep(880, 0.12, 0); beep(880, 0.12, 0.16); beep(1175, 0.2, 0.32); }
  else if (kind === 'win') { [523, 659, 784, 1047].forEach((f, i) => beep(f, 0.22, i * 0.13, 'triangle')); }
  else if (kind === 'pick') { cardSnap(); beep(220, 0.16, 0.02, 'square'); beep(185, 0.2, 0.16, 'square'); }
  else if (kind === 'turn') beep(660, 0.09, 0, 'sine');
  else if (kind === 'error') beep(196, 0.16, 0, 'square');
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
function toast(text, big) {
  const root = $('#toast-root');
  root.innerHTML = '';
  const el = document.createElement('div');
  el.className = 'toast' + (big ? ' big' : '');
  el.textContent = text;
  root.appendChild(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 320); }, big ? 2600 : 3400);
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
  return '<button class="icon-btn" data-action="toggle-mute" aria-label="' + (state.muted ? 'Unmute sound' : 'Mute sound') + '">' +
    (state.muted ? '🔇' : '🔊') + '</button>';
}
function topbarHtml() {
  return '<div class="topbar">' + brandHtml() + '<div class="top-actions">' + muteBtnHtml() + '</div></div>';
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
  if (chips.length === 1) chips.push('<span class="chip">Same as Standard</span>');
  return '<div class="chip-row' + (small ? ' table-rules' : '') + '">' + chips.join('') + '</div>';
}

const RULE_TOGGLES = [
  { key: 'noPick3', title: 'No Pick 3 (5 is a normal card)', sub: 'Playing 5 does not make the next player pick 3.' },
  { key: 'noBlockPick2', title: 'No blocking Pick 2', sub: 'If you are hit with 2, you must pick 2 from Market. You cannot block with your own 2.' },
  { key: 'eightHoldOn', title: '8 and 1 are Hold On', sub: 'Both 8 and 1 let you play again at once. 8 does not suspend anyone.' },
  { key: 'noWhot20', title: 'No Whot 20', sub: 'Deal a 49-card deck with no Whot 20 wild cards.' },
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
function closeSheet() { $('#modal-root').innerHTML = ''; state.pendingWhotCardId = null; }
function sheetHead(title) {
  return '<div class="sheet-head"><h2>' + esc(title) + '</h2>' +
    '<button class="x-btn" data-action="close-sheet" aria-label="Close">✕</button></div>';
}

/* ---------------- Home ---------------- */
function openRoomRowHtml(r) {
  const stake = Number(r.stakeNaira) || 0;
  const rules = r.rules || {};
  const ruleText = rules.mode === 'custom' ? 'Custom rules' : 'Standard rules';
  return '<button class="room-row" data-action="join-open" data-code="' + esc(r.code) + '" aria-label="Join ' + esc(r.hostName) + ' table, ' + (stake ? fmtNaira(stake) + ' stake' : 'free') + '">' +
    '<span class="avatar-dot">' + esc(initials(r.hostName)) + '</span>' +
    '<span class="grow"><span class="host">' + esc(r.hostName) + '</span>' +
    '<span class="meta" style="display:block">' + esc(r.players) + ' of ' + esc(r.maxPlayers) + ' players · ' + ruleText + ' · Code ' + esc(r.code) + '</span></span>' +
    '<span class="stake-pill' + (stake ? ' money' : '') + '">' + (stake ? fmtNaira(stake) : 'Free') + '</span></button>';
}

function renderHome() {
  const signedIn = !!state.player;
  const heroCards = [
    { shape: 'circle', value: 7 }, { shape: 'star', value: 5 },
    { shape: 'whot', value: 20 }, { shape: 'triangle', value: 14 },
  ].map((c) => cardHtml(c)).join('');
  const roomsHtml = !state.openRoomsLoaded
    ? '<div class="empty-note">Loading open tables...</div>'
    : state.openRooms.length
      ? state.openRooms.map(openRoomRowHtml).join('')
      : '<div class="empty-note">No open tables right now. Create one and share the code with your friends.</div>';

  $('#app').innerHTML =
    '<div class="wrap">' + topbarHtml() +
    '<section class="hero"><div class="hero-cards" aria-hidden="true">' + heroCards + '</div>' +
    '<h1 class="wordmark">WHOT</h1>' +
    '<p class="hero-tag">Nigerian Whot with your people. <b>Last Card. Check Up. Collect.</b></p></section>' +

    '<div class="signin-row">' +
    (signedIn
      ? '<span class="avatar-dot">' + esc(initials(state.player.name)) + '</span><span class="grow">Signed in as <b>' + esc(state.player.name) + '</b><br><span class="small">' + esc(state.player.email) + '</span></span>' +
        '<button class="btn btn-sm" data-action="sign-out">Sign out</button>'
      : '<span class="grow">Play free as a guest, or <b>sign in</b> to play for stakes and collect prizes. Same account as Kolopoly.</span>' +
        '<button class="btn btn-sm btn-gold" data-action="open-auth">Sign in</button>') +
    '</div>' +

    '<div class="panel"><h2>Start a table</h2>' +
    '<label class="field"><span>Your name</span>' +
    '<input type="text" id="home-name" maxlength="24" autocomplete="name" placeholder="e.g. Tunde" value="' + esc(state.name) + '"></label>' +
    '<button class="btn btn-gold btn-block btn-big" data-action="open-create">Create table</button>' +
    '<div class="or-line">or join a table</div>' +
    '<div class="join-row"><input type="text" id="join-code" class="code-input" maxlength="8" placeholder="CODE" aria-label="Room code" autocomplete="off">' +
    '<button class="btn btn-green" data-action="join-code">Join</button></div></div>' +

    '<div class="panel"><div class="row-flex" style="margin-bottom:10px"><h2 class="grow" style="margin:0">Open tables</h2>' +
    '<button class="btn btn-sm" data-action="refresh-rooms" aria-label="Refresh open tables">↻ Refresh</button></div>' +
    '<div id="open-rooms">' + roomsHtml + '</div></div>' +

    '<div class="panel"><h2>How to play</h2>' +
    '<p class="muted">Match the top card by shape or number, or play Whot 20 and call a shape. First to play their last card wins. If you cannot play, pick 1 from Market.</p>' +
    '<div class="howto-grid">' +
    '<div class="howto-item"><span class="num">1</span><b>Hold On</b><br>Play again at once.</div>' +
    '<div class="howto-item"><span class="num">2</span><b>Pick Two</b><br>Next player picks 2 and misses a turn. Block it with your own 2.</div>' +
    '<div class="howto-item"><span class="num">5</span><b>Pick Three</b><br>Next player picks 3 and misses a turn.</div>' +
    '<div class="howto-item"><span class="num">8</span><b>Suspension</b><br>Next player is skipped.</div>' +
    '<div class="howto-item"><span class="num">14</span><b>General Market</b><br>Every other player picks 1. You play again.</div>' +
    '<div class="howto-item"><span class="num">20</span><b>Whot</b><br>Play it on anything and call the next shape.</div>' +
    '</div>' +
    '<p class="muted" style="margin-top:10px">Down to 1 card? We shout <b>Last Card!</b> for you. Play it and it is <b>Check Up!</b> On staked tables the winner collects the pot after the house fee, straight to their bank.</p></div>' +

    '<p class="footer-note">Whot by <a href="https://kolopoly.fun">Kolopoly</a>. Free tables are for fun. Staked tables need sign in, and prizes are paid to your verified bank account.</p>' +
    '</div>';
}

async function loadOpenRooms() {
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
      ? state.openRooms.map(openRoomRowHtml).join('')
      : '<div class="empty-note">No open tables right now. Create one and share the code with your friends.</div>';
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
      body += '<div class="form-ok" style="margin-top:10px">Staked tables need sign in, so your prize can reach your bank. We will ask you to sign in when you create the table.</div>';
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
function refreshCreate() {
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
    if (footBtn) footBtn.textContent = 'Create staked table · ' + fmtNaira(stake) + ' each';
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
    if (staked && !p.isBot) badges.push(p.paid ? '<span class="badge paid">Paid ✓</span>' : '<span class="badge unpaid">Not paid</span>');
    if (!p.connected && !p.isBot) badges.push('<span class="badge off">Offline</span>');
    if (p.afkBot) badges.push('<span class="badge bot">Bot is playing</span>');
    return '<div class="player-row"><span class="avatar-dot">' + esc(initials(p.name)) + '</span>' +
      '<span class="grow"><span class="p-name">' + esc(p.name) + (p.id === room.youId ? ' (you)' : '') + '</span>' +
      '<span class="p-meta" style="display:block">' + (p.isBot ? 'Computer player' : p.connected ? 'At the table' : 'Reconnecting...') + '</span></span>' +
      '<span class="chip-row" style="justify-content:flex-end">' + badges.join('') +
      (host && p.id !== room.youId ? '<button class="btn btn-sm" data-action="kick-player" data-player-id="' + esc(p.id) + '">Remove</button>' : '') +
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

  const allPaid = !staked || (room.players || []).filter((p) => !p.isBot).every((p) => p.paid);
  const enough = (room.players || []).length >= 2;
  let actions = '<div class="btn-stack">';
  if (staked && mySeat && !mySeat.paid) {
    actions += '<button class="btn btn-gold btn-big btn-block" data-action="pay-stake" ' + (state.payBusy ? 'disabled' : '') + '>' +
      (state.payBusy ? 'Opening payment...' : 'Pay stake · ' + fmtNaira(room.stakeNaira)) + '</button>' +
      '<p class="muted small" style="text-align:center">You pay by card or transfer. If the game never starts, your stake comes back.</p>';
  }
  if (mySeat && mySeat.afkBot) {
    actions += '<button class="btn btn-green btn-big btn-block" data-action="reclaim">Reclaim seat</button>';
  }
  if (host) {
    if (!staked && emptySeats > 0) {
      actions += '<button class="btn btn-block" data-action="add-bot">Add a bot to fill a seat</button>';
    }
    actions += '<button class="btn btn-green btn-big btn-block" data-action="start-game" ' + (!enough || !allPaid ? 'disabled' : '') + '>Start game</button>';
    if (!enough) actions += '<p class="muted small" style="text-align:center">You need at least 2 players to start.</p>';
    else if (!allPaid) actions += '<p class="muted small" style="text-align:center">Waiting for every player to pay their stake.</p>';
  } else {
    actions += '<p class="muted" style="text-align:center">Waiting for the host to start the game...</p>';
  }
  actions += '<button class="btn btn-block" data-action="leave-room">Leave table</button></div>';

  $('#app').innerHTML = '<div class="wrap">' + topbarHtml() +
    '<div class="room-code-box"><span class="grow"><span class="small" style="letter-spacing:.1em;text-transform:uppercase;font-weight:600;color:rgba(255,246,227,.8)">Table code</span>' +
    '<span class="room-code" style="display:block">' + esc(room.code) + '</span>' +
    '<span class="small" style="color:rgba(255,246,227,.85)">' + (room.isPrivate ? 'Private table. Only people with the code can join.' : 'Open table. Anyone can join from the lobby.') + '</span></span>' +
    '<button class="btn btn-gold" data-action="copy-link">Copy link</button></div>' +
    moneyPanelHtml(room) +
    '<div class="panel"><h2>Players · ' + (room.players || []).length + ' of ' + room.maxPlayers + '</h2>' +
    '<div style="margin-top:10px">' + playersHtml + emptyHtml + '</div></div>' +
    actions + rulesHtml +
    '<p class="footer-note">Share link: ' + esc(shareLink(room)) + '</p></div>';
}

/* ---------------- Table ---------------- */
function oppHtml(p, room) {
  const badges = [];
  if (p.lastCard && !p.eliminated) badges.push('<span class="badge last">Last Card!</span>');
  if (p.afkBot) badges.push('<span class="badge bot">Bot playing</span>');
  else if (p.isBot) badges.push('<span class="badge bot">Bot</span>');
  if (!p.connected && !p.isBot) badges.push('<span class="badge off">Offline</span>');
  if (p.eliminated) badges.push('<span class="badge off">Out</span>');
  const fan = p.eliminated ? '' :
    '<div class="opp-fan">' + cardBackHtml() + cardBackHtml() + cardBackHtml() +
    '<span class="opp-count" aria-label="' + p.cardCount + ' cards">' + esc(p.cardCount) + '</span></div>';
  return '<div class="opp' + (p.isTurn ? ' is-turn' : '') + (p.eliminated ? ' eliminated' : '') + '">' +
    fan +
    '<div class="opp-name">' + esc(p.name) + '</div>' +
    '<div class="opp-badges">' + badges.join('') + '</div></div>';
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
function renderTable(room) {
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
    return '<button type="button" class="hand-card' + (can ? ' playable' : myTurn ? ' dim' : '') + (isNew ? ' deal-in' : '') + '"' +
      ' style="margin-left:' + (i === 0 ? 0 : overlap) + 'px;--rot:' + rot + 'deg;--arc:' + arc + 'px;z-index:' + (can ? 20 + i : i + 1) +
      ';animation-delay:' + (isNew ? Math.min(i * 60, 420) : 0) + 'ms"' +
      ' data-action="play-card" data-card-id="' + esc(card.id) + '"' +
      ' aria-label="Play ' + esc(cardName(card)) + (can ? '' : ' (not playable now)') + '"' +
      (can ? '' : ' aria-disabled="true"') + '>' + cardHtml(card) + '</button>';
  }).join('');

  const turnWho = playerById(room, g.currentPlayerId);
  let banner = '';
  if (room.status === 'finished') banner = 'Game finished';
  else if (room.paused) banner = 'Game paused';
  else if (myTurn) banner = 'Your turn. Play a glowing card or pick from Market.';
  else if (turnWho) banner = esc(turnWho.name) + ' is playing...';

  const called = g.calledShape
    ? '<span class="called-badge">' + shapeSvg(g.calledShape, 19) + esc(SHAPE_LABEL[g.calledShape]) + ' called</span>'
    : '';
  const pending = pendingText(room);

  const prevScroll = (() => { const el = $('.hand-scroll'); return el ? el.scrollLeft : null; })();

  $('#app').innerHTML = '<div class="table-wrap">' +
    '<div class="topbar table-topbar">' + brandHtml() +
    '<div class="top-actions"><span class="chip gold">' + esc(room.code) + '</span>' + muteBtnHtml() +
    '<button class="icon-btn" data-action="leave-room" aria-label="Leave table">✕</button></div></div>' +

    '<div class="opponents' + (opponents.length > 3 ? ' many' : '') + '">' + opponents.map((p) => oppHtml(p, room)).join('') + '</div>' +

    '<div class="table-centre">' +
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

    '<div class="turn-zone">' +
    (pending ? '<div class="pending-banner" role="alert">' + pending + '</div>' : '') +
    '<div class="turn-banner' + (myTurn ? ' yours' : '') + '">' + banner + '</div>' +
    '<div class="timer-track" aria-hidden="true"><div class="timer-fill" id="timer-fill"></div></div>' +
    '</div>' +

    '<div class="hand-zone">' +
    '<div class="you-row"><span class="avatar-dot">' + esc(initials(mySeat ? mySeat.name : state.name)) + '</span>' +
    '<span class="you-name">' + esc(mySeat ? mySeat.name : state.name) + ' (you)</span>' +
    (mySeat && mySeat.lastCard ? '<span class="badge last">Last Card!</span>' : '') +
    '<span class="spacer"></span>' +
    (mySeat && mySeat.afkBot
      ? '<button class="btn btn-sm btn-gold reclaim-pill" data-action="reclaim">Reclaim seat</button>'
      : '<span class="chip dark">' + hand.length + (hand.length === 1 ? ' card' : ' cards') + '</span>') +
    '</div>' +
    '<div class="hand-scroll' + (fits ? ' fits' : ' scrolls') + '" id="hand-scroll">' + (handHtml || '<div class="hand-hint">No cards in hand.</div>') + '</div>' +
    '<div class="hand-hint">' + (myTurn
      ? (g.pendingPick ? 'Block with a 2, or tap Market to pick.' : 'Tap a glowing card to play it.')
      : 'Your cards glow when it is your turn.') + '</div>' +
    '</div></div>' +
    (room.paused ? pauseOverlayHtml(room) : '') +
    (room.status === 'finished' ? winOverlayHtml(room) : '');

  state.lastTopId = g.topCard ? g.topCard.id : state.lastTopId;
  state.knownHandIds = new Set(hand.map((c) => c.id));
  const hs = $('#hand-scroll');
  if (hs && prevScroll !== null) hs.scrollLeft = prevScroll;
  updateTimer();
}

function pauseOverlayHtml(room) {
  return '<div class="table-overlay" role="alertdialog" aria-label="Game paused"><div class="overlay-card">' +
    '<h2>Game paused</h2>' +
    '<p class="muted" style="margin-top:8px">Waiting for <b>' + esc(room.pausedForName || 'a player') + '</b> to reconnect. ' +
    'This is a staked table, so no bot takes a paid seat. The game continues when they return, or the table is settled by the house rules if time runs out.</p>' +
    '<div class="pause-count" id="pause-count">--</div>' +
    '<p class="muted small">seconds left to reconnect</p>' +
    '<div class="btn-stack" style="margin-top:14px"><button class="btn btn-block" data-action="leave-room">Leave table</button></div>' +
    '</div></div>';
}

/* ---------------- Win and collect ---------------- */
function winOverlayHtml(room) {
  const g = room.game || {};
  const iWon = room.winnerId && room.winnerId === room.youId;
  const staked = room.stakeNaira > 0;
  const countFinish = g.finishReason === 'count' || g.finishReason === 'market' || (g.handValues && Object.keys(g.handValues).length && g.finishReason !== 'checkup');
  let html = '<div class="table-overlay" role="dialog" aria-label="Game result"><div class="overlay-card">';
  if (!countFinish) html += '<div class="checkup-word">CHECK UP!</div>';
  html += '<h2 style="margin-top:6px">' + (iWon ? 'You win, ' + esc(room.winnerName || '') + '!' : esc(room.winnerName || 'Winner') + ' wins') + '</h2>';
  html += '<p class="muted" style="margin-top:6px">' + (countFinish
    ? 'Market finished, so we counted the cards in hand. Lowest total wins. Star cards count double and Whot counts 20.'
    : (iWon ? 'You played your last card. Clean finish.' : 'They played their last card.')) + '</p>';

  if (countFinish && g.handValues) {
    const rows = (room.players || []).map((p) => {
      const v = g.handValues[p.id];
      if (v == null) return '';
      return '<div class="count-row' + (p.id === room.winnerId ? ' winner' : '') + '"><span>' + esc(p.name) +
        (p.id === room.winnerId ? ' 🏆' : '') + '</span><b>' + esc(v) + ' points</b></div>';
    }).join('');
    if (rows) html += '<div class="count-list">' + rows + '</div>';
  }

  if (staked) {
    html += '<p class="muted" style="margin-top:10px">Prize from a pot of ' + fmtKobo(room.potKobo) +
      ' after ' + esc(room.housePercent) + '% house fee</p>' +
      '<div class="prize-amount">' + fmtKobo(room.prizeKobo) + '</div>';
  }

  if (iWon && staked) html += collectBoxHtml(room);
  else if (staked) {
    html += '<p class="muted" style="margin-top:10px">' + esc(room.winnerName || 'The winner') + ' collects the prize to their bank.</p>';
  }

  html += '<div class="btn-stack" style="margin-top:16px">';
  if (isHost(room)) {
    html += '<button class="btn btn-gold btn-big btn-block" data-action="rematch">' +
      (staked ? 'Rematch, same stake' : 'Play again') + '</button>';
  } else {
    html += '<p class="muted small">The host can start a rematch. You will go back to the table lobby.</p>';
  }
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
function renderAdmin() {
  let body = '';
  if (!state.adminData) {
    body = '<div class="panel"><h2>Admin</h2><p class="muted" style="margin-bottom:12px">Enter the admin token to see the payout queue.</p>' +
      '<label class="field"><span>Admin token</span><input type="password" id="admin-token" autocomplete="off" placeholder="Token"></label>' +
      '<button class="btn btn-gold btn-block btn-big" data-action="admin-unlock">Unlock</button></div>';
  } else {
    const payouts = state.adminData.payouts || [];
    const rooms = state.adminData.rooms || [];
    body = '<div class="panel"><div class="row-flex"><h2 class="grow" style="margin:0">Payout queue</h2>' +
      '<button class="btn btn-sm" data-action="admin-refresh">↻ Refresh</button></div>' +
      '<p class="muted small" style="margin-top:6px">' + payouts.length + ' payout' + (payouts.length === 1 ? '' : 's') + ' waiting or done.</p></div>';
    if (!payouts.length) body += '<div class="panel"><div class="empty-note">No payouts in the queue.</div></div>';
    body += payouts.map((p) => {
      const bank = p.bank || {};
      const copyRow = (label, value) => value
        ? '<div class="copy-row"><span class="grow"><span class="lbl">' + label + '</span>' + esc(value) + '</span>' +
          '<button class="btn btn-sm" data-action="copy-text" data-text="' + esc(value) + '" aria-label="Copy ' + label + '">Copy</button></div>'
        : '';
      const open = !['paid', 'sent'].includes(p.status);
      return '<div class="admin-card"><div class="row-flex"><span class="grow"><span class="amt">' + fmtKobo(p.amountKobo) + '</span>' +
        '<span class="muted small" style="display:block">' + esc(p.name || '') + ' · Room ' + esc(p.roomCode || '') + ' · ' + esc(p.kind || 'prize') + '</span></span>' +
        '<span class="badge ' + (open ? 'unpaid' : 'paid') + '">' + esc(p.status) + '</span></div>' +
        copyRow('Bank', bank.bankName) +
        copyRow('Account number', bank.accountNumber) +
        copyRow('Verified name', bank.accountName) +
        (open ? '<div class="btn-row" style="margin-top:11px">' +
          '<button class="btn btn-green" data-action="admin-mark-paid" data-id="' + esc(p.id) + '">Mark Paid</button>' +
          '<button class="btn btn-gold" data-action="admin-send" data-id="' + esc(p.id) + '">Send</button></div>' : '') +
        '</div>';
    }).join('');
    body += '<div class="panel"><h2>Rooms</h2><div style="margin-top:8px">' +
      (rooms.length ? rooms.map((r) =>
        '<div class="copy-row"><span class="grow"><b>' + esc(r.code) + '</b> · ' + esc(r.status) + ' · ' +
        esc(Array.isArray(r.players) ? r.players.length : (r.players != null ? r.players : (r.playerCount || 0))) + ' players · ' +
        (r.stakeNaira ? fmtNaira(r.stakeNaira) + ' stake' : 'Free') + '</span>' +
        '<span class="badge">' + esc(r.hostName || '') + '</span></div>').join('')
        : '<div class="empty-note">No rooms right now.</div>') +
      '</div></div>';
  }
  $('#app').innerHTML = '<div class="wrap">' + topbarHtml() + body +
    '<p class="footer-note"><a href="/" data-action="go-home">Back to Whot</a></p></div>';
}
async function loadAdminQueue() {
  const data = await api('/api/admin/queue', { admin: true });
  state.adminData = data;
  renderAdmin();
}

/* ---------------- Render dispatch ---------------- */
function render() {
  document.body.dataset.view = state.room && state.room.status !== 'lobby' ? 'table' : 'page';
  if (location.pathname === '/admin' && !state.demo) { renderAdmin(); return; }
  const room = state.room;
  if (!room) { renderHome(); return; }
  if (room.status === 'lobby' || room.status === 'cancelled') renderRoomLobby(room);
  else renderTable(room);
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
  });
  ws.addEventListener('message', (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch (e) { return; }
    if (msg.type === 'room' && msg.room) onRoomUpdate(msg.room);
    else if (msg.type === 'error') { toast(msg.message || 'Something went wrong.'); sfx('error'); }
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
  toast('Connection dropped. Reconnecting...');
  if (state.room) connectWs(state.room.code);
  return false;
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
  if (now - lastAnnounceAt < 250) return;
  lastAnnounceAt = now;
  toast(text);
  if (/pick/i.test(text)) sfx('pick');
  else sfx('play');
}

function onRoomUpdate(room) {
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
  if (room.status === 'finished' && prev && prev.status !== 'finished') {
    if (room.winnerId === room.youId) sfx('win');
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
  state.room = room;
  state.knownHandIds = new Set();
  state.lastTopId = null;
  if (location.pathname !== '/r/' + room.code) {
    history.pushState({}, '', '/r/' + room.code);
  }
  render();
  connectWs(room.code);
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
    await enterRoom(data.room);
  } catch (e) {
    if (e.status === 401) { sessionStorage.setItem('whot_pending_room', code); toast('Sign in first to join this staked table.'); openAuth(); }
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
        },
      },
    });
    closeSheet();
    await enterRoom(data.room);
    toast('Table ' + data.room.code + ' is open. Share the code with your friends.');
  } catch (e) {
    if (e.status === 401) { closeSheet(); openAuth(); }
    toast(e.message);
    sfx('error');
  }
}
async function payStake() {
  const room = state.room;
  if (!room || state.payBusy) return;
  if (!state.player) { toast('Sign in first to pay your stake.'); openAuth(); return; }
  state.payBusy = true;
  render();
  try {
    const data = await api('/api/payments/initialize', { body: { code: room.code } });
    if (data.authorizationUrl) { location.href = data.authorizationUrl; return; }
    if (data.room) onRoomUpdate(data.room);
    toast(data.alreadyPaid ? 'Your stake is already paid.' : 'Stake paid. You are in.');
    sfx('play');
  } catch (e) {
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
  } catch (e) { /* collect panel shows loading state */ }
  finally { state.banksLoading = false; }
}
function leaveRoom() {
  if (state.room && !state.demo) wsSend({ type: 'leave' });
  disconnectWs();
  state.room = null;
  state.knownHandIds = new Set();
  state.lastTopId = null;
  history.pushState({}, '', '/');
  renderHome();
  loadOpenRooms();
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
  if (action === 'toggle-mute') {
    state.muted = !state.muted;
    store.set('whot_mute', state.muted ? '1' : '0');
    render();
    if (!state.muted) sfx('turn');
    return;
  }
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
      const data = await api('/api/auth/verify', { body: { name: state.name, email: state.auth.email, code } });
      state.token = data.token;
      state.player = data.player;
      if (data.player && data.player.name) { state.name = data.player.name; store.set('whot_name', state.name); }
      store.set('whot_token', state.token);
      closeSheet();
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

  if (action === 'open-create') { openCreate(); return; }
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
  if (action === 'create-mode') { state.create.mode = el.dataset.value; refreshCreate(); return; }
  if (action === 'create-toggle') {
    const key = el.dataset.key;
    state.create[key] = !state.create[key];
    refreshCreate();
    return;
  }
  if (action === 'create-submit') { createRoom(); return; }

  if (action === 'join-code') {
    const code = (($('#join-code') || {}).value || '').trim().toUpperCase();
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
  if (action === 'pay-stake') { payStake(); return; }
  if (action === 'add-bot') { wsSend({ type: 'add_bot' }); return; }
  if (action === 'kick-player') { wsSend({ type: 'kick', playerId: el.dataset.playerId }); return; }
  if (action === 'start-game') { wsSend({ type: 'start' }); return; }
  if (action === 'rematch') { wsSend({ type: 'rematch' }); return; }
  if (action === 'reclaim') { wsSend({ type: 'reclaim' }); toast('Welcome back. Your seat is yours again.'); return; }
  if (action === 'leave-room') { leaveRoom(); return; }
  if (action === 'room-mode' && state.room) {
    const r = Object.assign({}, state.room.rules, { mode: el.dataset.value });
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
    const g = state.room.game || {};
    const cardId = el.dataset.cardId;
    const card = (g.yourHand || []).find((c) => String(c.id) === String(cardId));
    if (!card) return;
    const playable = new Set((g.playableIds || []).map(String));
    if (g.currentPlayerId !== state.room.youId) { toast('Wait for your turn.'); return; }
    if (!playable.has(String(cardId))) {
      toast(g.pendingPick ? 'That card cannot block. Play a 2 or tap Market.' : 'That card does not match. Match the shape or number, or pick from Market.');
      sfx('error');
      return;
    }
    if (card.shape === 'whot') { openShapePicker(card.id); return; }
    sfx('play');
    flyCard(el, $('.discard-slot'));
    setTimeout(() => wsSend({ type: 'play', cardId: card.id }), 150);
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
    const g = state.room.game || {};
    if (roomPaused()) { toast('Game is paused. Waiting for a player to reconnect.'); return; }
    if (g.currentPlayerId !== state.room.youId) { toast('Wait for your turn to pick from Market.'); return; }
    sfx('draw');
    flyCard(el, $('.hand-scroll'), true);
    setTimeout(() => wsSend({ type: 'draw' }), 150);
    return;
  }

  if (action === 'save-bank' && state.room) {
    const bankCode = ($('#bank-select') || {}).value || '';
    const accountNumber = (($('#bank-account') || {}).value || '').replace(/\D/g, '');
    if (!bankCode) { toast('Choose your bank first.'); return; }
    if (accountNumber.length !== 10) { toast('Account number must be 10 digits.'); return; }
    state.collectBusy = true; render();
    try {
      const data = await api('/api/bank', { body: { bankCode, accountNumber } });
      state.room.bank = data.bank;
      state.collectMsg = 'Bank saved and verified: ' + data.bank.accountName + '. Now collect your prize.';
      sfx('play');
    } catch (e) {
      toast(e.message); sfx('error');
    } finally { state.collectBusy = false; render(); }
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
  if (action === 'admin-refresh') {
    try { await loadAdminQueue(); } catch (e) { toast(e.message); }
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
document.addEventListener('input', (ev) => {
  if (ev.target.id === 'home-name') {
    state.name = ev.target.value;
    store.set('whot_name', state.name.trim());
  }
  if (ev.target.id === 'bank-account') {
    ev.target.value = ev.target.value.replace(/\D/g, '').slice(0, 10);
  }
});

function flyCard(fromEl, toEl, shrink) {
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
  if (state.demo === 'lobby') { renderHome(); return; }
  if (state.demo === 'custom') {
    renderHome();
    Object.assign(state.create, {
      staked: true, stake: 500, customStake: '', maxPlayers: 4,
      isPrivate: false, mode: 'custom',
      noPick3: true, noBlockPick2: true, eightHoldOn: true, noWhot20: true,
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
      state.room.players[0].afkBot = true;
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
      toast('A bot is holding your seat. Tap Reclaim seat to take it back.');
    }
    return;
  }
  if (state.demo === 'win') {
    state.room = demoRoom('finished');
    state.serverOffset = 0;
    render();
  }
}

/* ---------------- Init ---------------- */
async function init() {
  if (state.demo) { startDemo(); return; }

  if (location.pathname === '/admin') { renderAdmin(); return; }

  const params = new URLSearchParams(location.search);
  const roomMatch = location.pathname.match(/^\/r\/([A-Za-z0-9]+)/);
  const roomCode = roomMatch ? roomMatch[1].toUpperCase() : null;
  const reference = params.get('reference') || params.get('trxref');

  renderHome();

  try {
    const cfg = await api('/api/config');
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
      if (data.player && data.player.name && !state.name) state.name = data.player.name;
    } catch (e) {
      state.token = '';
      store.set('whot_token', null);
    }
  }

  if (reference) {
    try {
      await api('/api/payments/status?reference=' + encodeURIComponent(reference));
      toast('Payment received. Welcome back to your table.');
      sfx('play');
    } catch (e) {
      toast('We are still confirming your payment. Your seat is safe.');
    }
    history.replaceState({}, '', roomCode ? '/r/' + roomCode : '/');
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
    if (!state.room) loadOpenRooms();
    return;
  }

  renderHome();
  loadOpenRooms();
}

window.addEventListener('popstate', () => {
  if (state.demo) return;
  if (location.pathname === '/admin') { renderAdmin(); return; }
  const m = location.pathname.match(/^\/r\/([A-Za-z0-9]+)/);
  if (m && (!state.room || state.room.code !== m[1].toUpperCase())) joinRoom(m[1].toUpperCase());
  else if (!m && state.room) { disconnectWs(); state.room = null; renderHome(); loadOpenRooms(); }
});

init();
