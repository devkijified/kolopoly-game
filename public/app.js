'use strict';
// KOLOPOLY client. Sends intents only; the server owns dice, money and deeds.
// Test hooks: window.__kolopolyState() and window.__kolopolySend(type, obj).
const $ = (id) => document.getElementById(id);
// The game column is --app-h, the visible viewport. 100svh keeps the
// action row inside the browser toolbar before this runs; 100dvh grows
// the board when the bar hides. visualViewport is the fallback when
// those units still report the tall layout height.
(function lockAppShell() {
  let lockedH = 0;
  function apply(h, top) {
    h = Math.round(h || 0);
    if (!h) return lockedH;
    lockedH = h;
    const root = document.documentElement;
    root.style.setProperty('--app-h', h + 'px');
    root.style.setProperty('--vh', (h * 0.01) + 'px');
    if (top != null) root.style.setProperty('--vv-offset', Math.round(top) + 'px');
    return lockedH;
  }
  function visible() {
    const vv = window.visualViewport;
    return {
      h: (vv && vv.height) || window.innerHeight || 0,
      top: (vv && vv.offsetTop) || 0
    };
  }
  function refresh() {
    const v = visible();
    return apply(v.h, v.top);
  }
  function consider(h) { return apply(h, 0); }
  refresh();
  window.addEventListener('resize', refresh);
  window.addEventListener('orientationchange', () => {
    setTimeout(refresh, 80);
    setTimeout(refresh, 320);
  });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', refresh);
    window.visualViewport.addEventListener('scroll', refresh);
  }
  window.KPShell = { height: () => lockedH, consider, refresh };
})();
// KP9: the header carries ONE meta chip. The room chip also carries the
// running match clock while a timed game plays ("Room NKNZ · 59:52"), so
// the old full-width Classic bar is gone and its space went to the board.
// Under 60 seconds left the time turns urgent red.
let roomChipShown = '';
function fmtMatchClock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}
function headerClockMs(room) {
  if (!room || (room.status !== 'playing' && room.status !== 'countdown')) return null;
  if (room.gameEndsAt) return room.gameEndsAt - Date.now();
  if (room.inf) {
    const end = room.inf.phaseEndsAt || room.inf.hornAt;
    if (end) return end - Date.now();
  }
  return null;
}
function updateRoomChip(room) {
  const chip = $('roomChip');
  if (!room || !room.code) { chip.classList.add('hidden'); roomChipShown = ''; return; }
  chip.classList.remove('hidden');
  const left = headerClockMs(room);
  const show = left != null;
  const key = room.code + '|' + (show ? fmtMatchClock(left) : '') + '|' + (show && left < 60000 ? 'u' : '');
  if (key === roomChipShown) return;
  roomChipShown = key;
  chip.innerHTML = 'Room ' + esc(room.code) + (show ? ' · <span class="chip-time' + (left < 60000 ? ' urgent' : '') + '">' + fmtMatchClock(left) + '</span>' : '');
}
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
window.KPesc = esc;
// fmtN is a global function declared by game-data.js; redeclaring it here
// would throw. Use it directly.

let ws = null;
let myId = null;
// Board renderers ask which seat is mine (the YOU tag on my piece).
window.__kolopolyMe = () => myId;
let myCode = null;
let spectator = false;
let state = null;
let entrySent = false;
function canonLocalToken(id) {
  return (window.KP_DATA && window.KP_DATA.canonToken) ? window.KP_DATA.canonToken(id) : (id || 'big-man');
}
let selectedToken = (() => {
  try {
    const t = localStorage.getItem('kolopolyToken');
    if (t) {
      const next = canonLocalToken(t);
      if (next !== t) localStorage.setItem('kolopolyToken', next);
      return next;
    }
  } catch (e) { }
  return 'big-man';
})();
function tokenGoldOn() {
  const eq = window.KPRewards && window.KPRewards.current && window.KPRewards.current.equipped;
  return !!(eq && (eq.token === 'token-gold-danfo' || eq.token === 'token-suya'));
}
window.KPTokenGold = tokenGoldOn;
function refreshTokenGold() {
  const gold = tokenGoldOn();
  document.querySelectorAll('.token-pick').forEach((b) => b.classList.toggle('tok-gold', gold && b.dataset.token === selectedToken));
  document.querySelectorAll('.btoken.me').forEach((el) => el.classList.toggle('tok-gold', gold));
}
window.KPRefreshTokenGold = refreshTokenGold;
// KP13 WS5: Inflation is the landing default and the promoted mode. A
// stored pick from an explicit earlier choice is respected; everyone
// else lands on Inflation.
let selectedGameMode = (() => { try { const v = localStorage.getItem('kolopolyGameMode'); return (v === 'classic' || v === 'inflation') ? v : 'inflation'; } catch (e) { return 'inflation'; } })();
function paintGameMode() {
  document.querySelectorAll('#gameModeRow [data-gmode], #welcomeMode [data-gmode]').forEach((x) => {
    const on = x.dataset.gmode === selectedGameMode;
    x.classList.toggle('sel', on);
    x.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  $('presetRow').classList.toggle('hidden', selectedGameMode !== 'inflation');
}
function chooseGameMode(mode) {
  if (mode !== 'classic' && mode !== 'inflation') return;
  selectedGameMode = mode;
  try { localStorage.setItem('kolopolyGameMode', selectedGameMode); } catch (e) { }
  paintGameMode();
}
let selectedRoomMode = 'online';
let lastFeedSeq = 0;
let feedPrimed = false;
let lastCardSeq = 0;
let shownTradeId = 0;
let shownProposalId = 0;
let shownLoanDecisionId = 0;
let prevStatus = null;
let prevTurnPlayer = null;
let prevPhaseNum = 0;
let infBarShownLine = '';
let infEndSummary = null;
let countdownDoneFor = null;
let displayedCash = null;
let cashAnim = null;
let bidAs = null;
let bankruptArmed = false;
let leaveArmed = false;
let endRoomArmed = false;
let wakeLock = null;
let connBannerEl = null;
let heartbeatTimer = null;
let lastLocalActive = Date.now();
let lastMsgAt = Date.now();
let resumeWatchdog = null;
const seenPositions = {};

// Reconnect session: a seat (room code + player id + token) survives a
// dropped socket, so a reconnected player resumes instead of becoming a
// stranger whose next intent fails with "Join a room first."
let myToken = null;
let hasSeat = false;
let pendingLessonKind = null;
let lessonIntent = null;
let trainingHome = false;
let leftPracticeCode = null;
let sessionLive = false;
let rejoinPending = false;
let connectedOnce = false;
const sendQueue = [];
function saveSeat() {
  try {
    if (myCode) {
      const fp = (state && myId != null) ? state.players.find((p) => p.id === myId) : null;
      const lessonKind = (state && state.practice && (state.practice.kind === 'free' ? 'free' : 'intro')) || pendingLessonKind;
      const seat = { code: myCode, playerId: myId, token: myToken, spectator, name: fp ? fp.name : rememberedName(), practice: lessonKind || undefined };
      sessionStorage.setItem('kolopolySeat', JSON.stringify(seat));
      // A localStorage twin (with a timestamp) lets a closed tab reclaim the
      // same seat later; the server token still has to match.
      localStorage.setItem('kolopolySeatLS', JSON.stringify(Object.assign({ ts: Date.now() }, seat)));
    } else {
      sessionStorage.removeItem('kolopolySeat');
      localStorage.removeItem('kolopolySeatLS');
    }
  } catch (e) { }
}
function clearSeat() {
  myCode = null; myId = null; myToken = null; hasSeat = false; spectator = false;
  try { musicWanted = false; syncMusic(); } catch (e) { }
  try { sessionStorage.removeItem('kolopolySeat'); localStorage.removeItem('kolopolySeatLS'); } catch (e) { }
  try { releaseWakeLock(); } catch (e) { }
  try { stopHeartbeat(); } catch (e) { }
  try { hideConnBanner(); } catch (e) { }
  try { dismissPayConfirm(); } catch (e) { }
}
function loadSeat() {
  try {
    const s = JSON.parse(sessionStorage.getItem('kolopolySeat') || 'null');
    if (s && s.code) return s;
    const ls = JSON.parse(localStorage.getItem('kolopolySeatLS') || 'null');
    if (ls && ls.code && ls.ts && Date.now() - ls.ts < 6 * 60 * 60 * 1000) return ls;
  } catch (e) { }
  return null;
}
// Remember the player: one persistent id per device, plus the profile.
function makeClientId() {
  try {
    const id = localStorage.getItem('kolopolyClientId');
    if (id) return id;
    const fresh = (window.crypto && crypto.randomUUID) ? crypto.randomUUID()
      : 'kp-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 12);
    localStorage.setItem('kolopolyClientId', fresh);
    return fresh;
  } catch (e) { return null; }
}
const CLIENT_ID = makeClientId();
function rememberedName() { try { return localStorage.getItem('kolopolyName') || ''; } catch (e) { return ''; } }
// Chrome refuses navigator.vibrate before the user's first tap on the
// frame and logs it as a page error, so buzz stays silent until the
// first pointerdown arms it. Every buzz call site routes through here.
let buzzArmed = false;
window.addEventListener('pointerdown', () => { buzzArmed = true; }, { once: true });
function buzz(pattern) { try { if (buzzArmed && navigator.vibrate) navigator.vibrate(pattern); } catch (e) { } }

// ---------------------------------------------------------------------------
// Sound: tiny WebAudio synth, no samples. Mute persists.
// ---------------------------------------------------------------------------
let audioCtx = null;
let busMain = null;    // important sounds: alerts, siren, gavel, horns
let busAmbient = null; // quiet texture: hop ticks, auction ticks; ducked by important sounds
let master = null;     // KP14: one mastering chain for every bus
let noiseBuf = null;
// KP14 part 1: ONE audio control with three states. 1 = sound + voice,
// 2 = sound only, 3 = all off. Persisted as kolopolyAudio; the legacy
// pair (kolopolyMute / kolopolyVoice) migrates on first read, mute
// winning over voice-off. Voice folds into this button: there is no
// separate voice button anymore.
let audioState = (() => {
  try {
    const v = Number(localStorage.getItem('kolopolyAudio'));
    if (v === 1 || v === 2 || v === 3) return v;
    if (localStorage.getItem('kolopolyMute') === '1') return 3;
    if (localStorage.getItem('kolopolyVoice') === '0') return 2;
  } catch (e) { }
  return 1;
})();
let muted = audioState === 3;
let voiceOn = audioState === 1;
window.__kolopolyAudio = () => ({ state: audioState, muted, voiceOn });
function audio() {
  if (muted) return null;
  try {
    if (!audioCtx) {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      // KP14 mastering: gentle compressor into a soft highpass, so
      // layered hits stay round and never clip harsh. The highpass sits
      // at 55Hz on purpose: gavel and stamp fundamentals live at 60-90Hz.
      master = audioCtx.createGain(); master.gain.value = 0.95;
      const comp = audioCtx.createDynamicsCompressor();
      comp.threshold.value = -18; comp.ratio.value = 3; comp.attack.value = 0.003; comp.release.value = 0.24;
      const hp = audioCtx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 55;
      master.connect(comp); comp.connect(hp); hp.connect(audioCtx.destination);
      busMain = audioCtx.createGain(); busMain.gain.value = 0.9; busMain.connect(master);
      busAmbient = audioCtx.createGain(); busAmbient.gain.value = 0.8; busAmbient.connect(master);
      if (typeof armSamples === 'function') armSamples(audioCtx);
    }
    if (audioCtx.state === 'suspended') audioCtx.resume();
    return audioCtx;
  } catch (e) { return null; }
}
// Premium pass: the game UI tap. A short, weighty two-layer click (a
// low thump plus a bright tick) for every chunky button, plus a light
// haptic. It shares the one mastering chain and the one mute state, so
// "Sound off" silences it with everything else. game-feel.js calls it.
window.__kpUiTap = function (kind) {
  buzz(kind === 'big' ? 14 : 8);
  const ctx = audio();
  if (!ctx || !busAmbient) return;
  try {
    const t = ctx.currentTime;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'triangle';
    o.frequency.setValueAtTime(kind === 'big' ? 180 : 230, t);
    o.frequency.exponentialRampToValueAtTime(kind === 'big' ? 70 : 110, t + 0.08);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(kind === 'big' ? 0.5 : 0.32, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.11);
    o.connect(g); g.connect(busAmbient); o.start(t); o.stop(t + 0.12);
    const o2 = ctx.createOscillator(), g2 = ctx.createGain();
    o2.type = 'square'; o2.frequency.setValueAtTime(kind === 'big' ? 1250 : 1800, t);
    g2.gain.setValueAtTime(0.0001, t); g2.gain.exponentialRampToValueAtTime(0.07, t + 0.003);
    g2.gain.exponentialRampToValueAtTime(0.0001, t + 0.035);
    o2.connect(g2); g2.connect(busAmbient); o2.start(t); o2.stop(t + 0.04);
  } catch (e) { /* a missed click never blocks the tap */ }
};
// Mix rule: the newest important sound ducks the ambient texture briefly.
function duckAmbient() {
  if (!audioCtx || !busAmbient) return;
  const t = audioCtx.currentTime;
  busAmbient.gain.cancelScheduledValues(t);
  busAmbient.gain.setValueAtTime(0.22, t);
  busAmbient.gain.linearRampToValueAtTime(0.8, t + 0.7);
}
// ---------------------------------------------------------------------------
// Ambient music bed (docs/BOARD28-HUSTLE-OWAMBE.md, "Ambient music"). One
// 16s original highlife-feel loop (public/sfx/ambient-highlife.mp3, ~80KB,
// made by tools/make_ambient.py), fetched only after the first gesture and
// only once a game is on. It sits on its own quiet bus, ducks under every
// sound effect and UI tick, fades in (no surprise blast), and is silent
// whenever the sound button says "Sound off". Level: Off / Low / Medium,
// stored as kolopolyMusic. Long-press (or right-click) the sound button to
// change it. Reduced-motion users start at Off until they pick a level.
// ---------------------------------------------------------------------------
const MUSIC_URL = '/sfx/ambient-highlife.mp3?v=__KOLOPOLY_BUILD__';
const MUSIC_LEVELS = { off: 0, low: 0.07, medium: 0.13 };
let musicLevel = (() => {
  try {
    const v = localStorage.getItem('kolopolyMusic');
    if (v && Object.prototype.hasOwnProperty.call(MUSIC_LEVELS, v)) return v;
  } catch (e) { }
  try { if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return 'off'; } catch (e) { }
  return 'low';
})();
let musicBus = null, musicSrc = null, musicBuf = null, musicFetch = null, musicWanted = false, musicGestured = false, musicDuckUntil = 0;
let musicCustom = null; // {url, volume} from /api/music, null = built-in track
let musicSrcGain = null;
let musicEl = null, musicElGain = null;
function musicUrlNow() { return musicCustom && musicCustom.url ? musicCustom.url : MUSIC_URL; }
function applyMusicInfo(info) {
  const next = info && info.custom && info.url ? { url: info.url, volume: info.volume == null ? 60 : info.volume } : null;
  const changed = JSON.stringify(next) !== JSON.stringify(musicCustom);
  musicCustom = next;
  if (!changed) return;
  musicBuf = null; musicFetch = null;
  if (musicEl) { musicEl.pause(); musicEl = null; }
  if (musicSrc && audioCtx && musicTarget()) {
    // Crossfade: fetch and decode the new bed, fade old out, new in.
    const ctx = audioCtx;
    const oldSrc = musicSrc, oldGain = musicSrcGain;
    fetch(musicUrlNow()).then((r) => (r.ok ? r.arrayBuffer() : null))
      .then((ab) => (ab ? ctx.decodeAudioData(ab) : null))
      .then((buf) => {
        if (!buf) return; // keep current music silently
        musicBuf = buf;
        const src = ctx.createBufferSource();
        src.buffer = buf; src.loop = true; src.loopStart = 0;
        src.loopEnd = musicCustom ? buf.duration : Math.min(buf.duration, 16);
        const gain = ctx.createGain();
        gain.gain.value = 0;
        src.connect(gain); gain.connect(musicBus);
        const t = ctx.currentTime;
        gain.gain.linearRampToValueAtTime(1, t + 3);
        if (oldGain) {
          oldGain.gain.cancelScheduledValues(t);
          oldGain.gain.setValueAtTime(oldGain.gain.value, t);
          oldGain.gain.linearRampToValueAtTime(0, t + 3);
        }
        musicBus.gain.cancelScheduledValues(t);
        musicBus.gain.setValueAtTime(musicBus.gain.value, t);
        musicBus.gain.linearRampToValueAtTime(musicTarget(), t + 3);
        try { src.start(); } catch (e) { return; }
        musicSrc = src; musicSrcGain = gain;
        setTimeout(() => { try { oldSrc.stop(); } catch (e) {} }, 3200);
      }).catch(() => {});
  } else {
    syncMusic();
  }
}
fetch('/api/music').then((r) => (r.ok ? r.json() : null)).then((info) => { if (info) applyMusicInfo(info); }).catch(() => {});
function musicTarget() { const base = muted || !musicWanted ? 0 : MUSIC_LEVELS[musicLevel] || 0; return musicCustom ? base * ((musicCustom.volume == null ? 60 : musicCustom.volume) / 100) : base; }
function duckMusic() {
  if (!audioCtx || !musicBus || !musicSrc) return;
  const nowMs = performance.now();
  if (nowMs < musicDuckUntil - 350) return; // already ducked
  musicDuckUntil = nowMs + 900;
  const t = audioCtx.currentTime, lvl = musicTarget();
  musicBus.gain.cancelScheduledValues(t);
  musicBus.gain.setValueAtTime(musicBus.gain.value, t);
  musicBus.gain.linearRampToValueAtTime(lvl * 0.3, t + 0.06);
  musicBus.gain.setValueAtTime(lvl * 0.3, t + 0.5);
  musicBus.gain.linearRampToValueAtTime(lvl, t + 1.3);
}
function syncMusic() {
  const lvl = musicTarget();
  if (musicCustom && lvl && musicGestured) {
    if (!musicEl) {
      musicEl = new Audio(musicCustom.url);
      musicEl.loop = true; musicEl.preload = 'auto';
      try { const ctx = audio(); musicElGain = ctx.createGain(); musicElGain.gain.value = 0; ctx.createMediaElementSource(musicEl).connect(musicElGain); musicElGain.connect(ctx.destination); } catch (e) { musicElGain = null; }
      const p = musicEl.play(); if (p && p.catch) p.catch(() => { musicEl = null; });
    }
    if (musicElGain) musicElGain.gain.value = Math.min(1, lvl * 4); else musicEl.volume = Math.min(1, lvl * 4);
    return;
  }
  if (musicEl && !lvl) { musicEl.pause(); musicEl = null; }
  if (!lvl) {
    if (musicSrc && audioCtx) {
      const t = audioCtx.currentTime, src = musicSrc;
      musicBus.gain.cancelScheduledValues(t);
      musicBus.gain.setValueAtTime(musicBus.gain.value, t);
      musicBus.gain.linearRampToValueAtTime(0, t + 0.8);
      musicSrc = null;
      setTimeout(() => { try { src.stop(); } catch (e) { } }, 900);
    }
    return;
  }
  if (!musicGestured) return; // never before a user gesture
  const ctx = audio();
  if (!ctx) return;
  if (!musicBus) { musicBus = ctx.createGain(); musicBus.gain.value = 0; musicBus.connect(master); }
  if (musicSrc) {
    const t = ctx.currentTime;
    musicBus.gain.cancelScheduledValues(t);
    musicBus.gain.setValueAtTime(musicBus.gain.value, t);
    musicBus.gain.linearRampToValueAtTime(lvl, t + 0.6);
    return;
  }
  if (!musicFetch) {
    // A failed first try must not be cached for the whole session: a
    // cold server can answer 503 while it wakes, and a decode can
    // hiccup. Clear musicFetch on any failure so the next sync
    // retries the fetch instead of reusing a dead promise.
    musicFetch = fetch(musicUrlNow()).then((r) => (r.ok ? r.arrayBuffer() : null))
      .then((ab) => (ab ? ctx.decodeAudioData(ab) : null))
      .then((buf) => { musicBuf = buf; if (!buf) musicFetch = null; return buf; })
      .catch(() => { musicFetch = null; return null; });
  }
  musicFetch.then((buf) => {
    if (!buf || musicSrc || !musicTarget()) return;
    whenRunning(ctx, () => {
      if (musicSrc || !musicTarget()) return;
      const src = ctx.createBufferSource();
      src.buffer = buf; src.loop = true; src.loopStart = 0;
      src.loopEnd = musicCustom ? buf.duration : Math.min(buf.duration, 16);
      const srcGain = ctx.createGain();
      srcGain.gain.value = 1;
      src.connect(srcGain); srcGain.connect(musicBus);
      musicSrcGain = srcGain;
      const t = ctx.currentTime;
      musicBus.gain.cancelScheduledValues(t);
      musicBus.gain.setValueAtTime(0, t);
      musicBus.gain.linearRampToValueAtTime(musicTarget(), t + 4); // slow fade in
      try { src.start(); } catch (e) { return; }
      musicSrc = src;
    });
  });
}
function setMusicLevel(level) {
  if (!Object.prototype.hasOwnProperty.call(MUSIC_LEVELS, level)) return;
  musicLevel = level;
  try { localStorage.setItem('kolopolyMusic', level); } catch (e) { }
  musicGestured = true;
  syncMusic();
}
window.KPMusic = {
  get: () => ({ level: musicLevel, playing: !!musicSrc, wanted: musicWanted, gain: musicTarget() }),
  set: setMusicLevel
};
['pointerdown', 'keydown', 'touchend'].forEach((ev) => window.addEventListener(ev, () => {
  if (!musicGestured) { musicGestured = true; syncMusic(); }
}, true));
// Sound stays on unless the player picked mute (state 3). Browsers
// suspend AudioContext on hide, on silence, and sometimes mid-game.
// A one-shot unlock used to remove the gesture listeners, so the next
// suspend had nothing to resume it and the table went quiet by itself.
// Gestures stay armed. A visible page always tries to resume. A player
// who muted is never forced back on.
let audioUnlocked = false;
let audioWatching = false;
function unlockAudio() {
  if (muted) return;
  try {
    const ctx = audio();
    if (!ctx) return;
    if (!audioWatching) {
      audioWatching = true;
      ctx.addEventListener('statechange', () => {
        if (!muted && ctx.state === 'suspended' && document.visibilityState === 'visible') {
          ctx.resume().catch(() => {});
        }
      });
    }
    if (ctx.state === 'suspended') {
      const p = ctx.resume();
      if (p && p.then) p.then(() => { if (ctx.state === 'running') audioUnlocked = true; }).catch(() => {});
    } else if (ctx.state === 'running') audioUnlocked = true;
  } catch (e) { /* garnish */ }
}
function armAudioUnlock() {
  const onGesture = () => { if (!muted) unlockAudio(); };
  window.addEventListener('pointerdown', onGesture, true);
  window.addEventListener('keydown', onGesture, true);
  window.addEventListener('touchend', onGesture, true);
}
armAudioUnlock();
function whenRunning(ctx, fn) {
  if (!ctx || muted) return;
  if (ctx.state === 'running') { fn(); return; }
  const p = ctx.resume();
  if (p && p.then) p.then(() => { if (!muted && ctx.state === 'running') fn(); }).catch(() => {});
}
function heard(v) { return Math.min(0.34, (v || 0.08) * 1.75); }
function tone(o) {
  const ctx = audio(); if (!ctx) return;
  whenRunning(ctx, () => toneNow(ctx, o));
}
function toneNow(ctx, o) {
  const t = ctx.currentTime + (o.at || 0);
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = o.type || 'sine';
  osc.frequency.setValueAtTime(o.f, t);
  if (o.f2) osc.frequency.exponentialRampToValueAtTime(Math.max(30, o.f2), t + o.dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(heard(o.vol), t + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t + o.dur);
  osc.connect(g); g.connect(o.ambient ? busAmbient : busMain);
  if (!o.ambient) duckMusic();
  osc.start(t); osc.stop(t + o.dur + 0.05);
}
function noiseHit(o) {
  const ctx = audio(); if (!ctx) return;
  whenRunning(ctx, () => noiseNow(ctx, o));
}
function noiseNow(ctx, o) {
  if (!noiseBuf) {
    noiseBuf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 1.2), ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const t = ctx.currentTime + (o.at || 0);
  const src = ctx.createBufferSource(); src.buffer = noiseBuf; src.loop = true;
  const f = ctx.createBiquadFilter();
  f.type = o.ftype || 'bandpass';
  f.frequency.setValueAtTime(o.freq || 1200, t);
  f.Q.value = o.q || 0.9;
  if (o.freq2) f.frequency.exponentialRampToValueAtTime(o.freq2, t + o.dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(heard(o.vol == null ? 0.05 : o.vol), t + (o.attack || 0.015));
  g.gain.exponentialRampToValueAtTime(0.0001, t + o.dur);
  src.connect(f); f.connect(g); g.connect(o.ambient ? busAmbient : busMain);
  if (!o.ambient) duckMusic();
  src.start(t); src.stop(t + o.dur + 0.05);
}
// ---------------------------------------------------------------------------
// KP14 sound redesign: a designed synth library, zero audio files. Every
// event is built from its referent and fired from its ANIMATION BEAT via
// window.KPBeat (or an alert/state hook), never from the raw socket
// message. window.__kpSfxLog records { event, scheduledAt, beatT, beat }
// so the suite can prove sync without ears; the owner's ear is the
// final judge. logSfx is a no-op in audio state 3, so the log never
// claims a sound that stayed silent.
// ---------------------------------------------------------------------------
window.__kpSfxLog = [];
function logSfx(event, beatT, beat) {
  if (muted) return;
  window.__kpSfxLog.push({ event, scheduledAt: performance.now(), beatT: beatT != null ? beatT : performance.now(), beat: beat || 'ui' });
  if (window.__kpSfxLog.length > 300) window.__kpSfxLog.splice(0, window.__kpSfxLog.length - 300);
}
window.KPSfxEvents = ['diceStart', 'diceSettle', 'hop', 'land', 'credit', 'debit', 'buy', 'buildDuplex', 'buildMansion', 'stamp', 'siren', 'clang', 'cardSwish', 'cardSnap', 'cardWahala', 'cardFamily', 'auctionTick', 'gavel', 'phaseLetter', 'newsSting', 'phaseToll', 'turnRise', 'cheer', 'chime', 'tap', 'decline', 'tax', 'lose', 'timeout'];
// Cash and siren are short self-generated samples (ffmpeg, public
// domain, a few KB each). Money uses the register. The siren plays
// only for a real siren beat (Kirikiri), never for a buy.
const SAMPLE_FILES = { cash: '/sfx/cash.mp3?v=__KOLOPOLY_BUILD__', siren: '/sfx/siren.mp3?v=__KOLOPOLY_BUILD__' };
const sampleRaw = {};
const sampleBuf = {};
window.__kpSamplePlays = [];
function primeSamples() {
  for (const name of Object.keys(SAMPLE_FILES)) {
    sampleRaw[name] = fetch(SAMPLE_FILES[name]).then((r) => (r.ok ? r.arrayBuffer() : null)).catch(() => null);
  }
}
primeSamples();
function decodeSample(ctx, name) {
  if (sampleBuf[name]) return Promise.resolve(sampleBuf[name]);
  const pending = sampleRaw[name];
  if (!ctx || !pending) return Promise.resolve(null);
  return pending.then((ab) => {
    if (!ab) return null;
    if (sampleBuf[name]) return sampleBuf[name];
    return ctx.decodeAudioData(ab.slice(0)).then((buf) => { sampleBuf[name] = buf; return buf; });
  }).catch(() => null);
}
function armSamples(ctx) {
  for (const name of Object.keys(SAMPLE_FILES)) decodeSample(ctx, name);
}
function playBuffer(ctx, buf, gain) {
  if (!ctx || !buf) return;
  whenRunning(ctx, () => {
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const g = ctx.createGain();
    g.gain.value = gain == null ? 0.85 : gain;
    src.connect(g);
    g.connect(busMain);
    duckMusic();
    try { src.start(); } catch (e) { /* already started */ }
  });
}
function playSample(name, gain) {
  const ctx = audio();
  if (!ctx) return;
  window.__kpSamplePlays.push(name);
  if (window.__kpSamplePlays.length > 40) window.__kpSamplePlays.splice(0, window.__kpSamplePlays.length - 40);
  if (sampleBuf[name]) { playBuffer(ctx, sampleBuf[name], gain); return; }
  const started = performance.now();
  decodeSample(ctx, name).then((buf) => {
    if (buf && performance.now() - started < 900) playBuffer(ctx, buf, gain);
    else if (!buf && name === 'cash') cashInCue(0);
  });
}
let lastCashAt = 0;
function playCash(gain) {
  const now = performance.now();
  if (now - lastCashAt < 420) return;
  lastCashAt = now;
  playSample('cash', gain == null ? 0.85 : gain);
}
window.KPPrepareSfx = () => {
  const ctx = audio();
  if (!ctx) return Promise.resolve(false);
  return Promise.all(Object.keys(SAMPLE_FILES).map((name) => decodeSample(ctx, name)))
    .then(() => !!(sampleBuf.cash && sampleBuf.siren));
};
const jr = (amt) => 1 + (Math.random() * 2 - 1) * amt; // per-play pitch/timing jitter
function coinTick(at, freq, vol) {
  // One coin strike: two detuned sine partials plus a bandpassed click.
  tone({ f: freq * jr(0.02), at, dur: 0.07, vol });
  tone({ f: freq * 1.34 * jr(0.02), at, dur: 0.05, vol: vol * 0.6 });
  noiseHit({ at, dur: 0.02, vol: vol * 0.5, freq: 4300 + Math.random() * 2300, q: 2.5 });
}
function cashInCue(amount) {
  // Money in: three or four coin strikes into a soft drawer. Short,
  // metallic, not a notification ding. Bigger sums add one more coin.
  const n = (amount || 0) >= 200000 ? 4 : 3;
  const pitches = [1480, 1760, 2093, 2349];
  for (let i = 0; i < n; i++) {
    const at = i * 0.062;
    const f = pitches[i] * jr(0.015);
    tone({ f, at, dur: 0.07, type: 'triangle', vol: 0.06 });
    tone({ f: f * 2.37, at, dur: 0.04, type: 'sine', vol: 0.022 });
    noiseHit({ at, dur: 0.012, vol: 0.035, freq: 3100, q: 3.4 });
  }
  const tail = n * 0.062;
  tone({ f: 523, at: tail, dur: 0.07, type: 'triangle', vol: 0.028 });
  tone({ f: 784, at: tail + 0.06, dur: 0.12, type: 'triangle', vol: 0.036 });
  tone({ f: 130, f2: 70, at: tail + 0.02, dur: 0.1, type: 'sine', vol: 0.03 });
}
function coinCascade(amount, durMs) {
  // Money in: metallic drips that accelerate, then settle. The drip
  // count scales with the amount and the run lasts as long as the
  // alert count-up, so the last coin lands as the number settles.
  const n = Math.max(7, Math.min(22, 6 + Math.round(Math.log10((amount || 0) / 1000 + 1) * 6)));
  const total = Math.max(0.25, Math.min(1.6, (durMs || 900) / 1000));
  let t = 0;
  for (let i = 0; i < n; i++) {
    const k = n === 1 ? 1 : i / (n - 1);
    coinTick(t, 5600 - 1300 * k, 0.05 + 0.02 * Math.random());
    t += (total / n) * (1.25 - 0.8 * k) * jr(0.15);
  }
  for (let s = 0; s < 3; s++) coinTick(t + s * 0.09, 4200, 0.028); // settling ticks
}
function coinPour() {
  // Money out: shorter, lower pour, with a soft thud under it.
  const n = 5 + Math.floor(Math.random() * 5);
  for (let i = 0; i < n; i++) coinTick(i * 0.055 * jr(0.2), 3400 - 1000 * (i / n), 0.048);
  tone({ f: 150, f2: 80, at: n * 0.055, dur: 0.16, vol: 0.075 });
}
function knockSfx(at, vol) {
  const v = vol || 0.07;
  noiseHit({ at: at || 0, dur: 0.05, vol: v, freq: 480, ftype: 'lowpass' });
  tone({ f: 210, at: at || 0, dur: 0.06, type: 'triangle', vol: v * 0.8 });
}
function paperSlide(at, dur) { noiseHit({ at: at || 0, dur: dur || 0.22, vol: 0.04, freq: 850, freq2: 2400, q: 1.1 }); }
const EMOTE_PACKS = [
  { city: null, lines: [
    { id: 'shine', line: 'Shine your eye!' },
    { id: 'cast', line: 'E don cast!' },
    { id: 'pay', line: 'Pay me my money!' },
    { id: 'nawa', line: 'Na wa o!' },
    { id: 'who', line: 'Who send you?' },
    { id: 'oya', line: 'Oya roll!' }
  ] },
  { city: 'lagos', lines: [
    { id: 'jam', line: 'Third Mainland jam!' },
    { id: 'island', line: 'Island people, pay up!' }
  ] }
];
function emotesForCity(cityId) {
  const out = [];
  for (const pack of EMOTE_PACKS) {
    if (pack.city && pack.city !== cityId) continue;
    for (const line of pack.lines) out.push(line);
  }
  return out;
}
function emotesMuted() {
  try { return localStorage.getItem('kolopolyMuteEmotes') === '1'; } catch (e) { return false; }
}
let seenEmoteAt = 0;
let seenPayback = 0;
function showPayback(room) {
  const p = room && room.payback;
  if (!p || p.fromId !== myId || p.at === seenPayback) return;
  seenPayback = p.at;
  if (window.KPBigDaddy) window.KPBigDaddy.show('rent', { force: true, line: 'Pay ' + (p.toName || 'them') + ' back. Next table, you go shine.' });
}
function showRoomEmote(room) {
  const e = room && room.emote;
  if (!e || !e.at || e.at === seenEmoteAt) return;
  seenEmoteAt = e.at;
  const mine = e.playerId === myId;
  if (!mine && emotesMuted()) return;
  try { if (window.KPPreviewSfx) window.KPPreviewSfx('emote'); } catch (err) { /* quiet */ }
  const token = document.querySelector('.btoken[data-player="' + e.playerId + '"]');
  const bubble = document.createElement('div');
  bubble.className = 'emote-bubble';
  const face = e.id ? '<img alt="" src="/emotes/' + e.id + '.webp?v=__KOLOPOLY_BUILD__">' : '';
  bubble.innerHTML = face + '<span>' + esc(e.line) + '</span>';
  const tokenVisible = token && token.offsetParent !== null;
  const board = document.getElementById('board');
  const left = token ? parseFloat(token.style.left) : NaN;
  const top = token ? parseFloat(token.style.top) : NaN;
  if (tokenVisible) token.appendChild(bubble);
  else if (token && board && !Number.isNaN(left) && !Number.isNaN(top)) {
    const br = board.getBoundingClientRect();
    bubble.classList.add('emote-anchored');
    bubble.style.left = (br.left + br.width * left / 100) + 'px';
    bubble.style.top = (br.top + br.height * top / 100) + 'px';
    document.body.appendChild(bubble);
  } else {
    bubble.classList.add('emote-float');
    document.body.appendChild(bubble);
  }
  setTimeout(() => { if (bubble.parentNode) bubble.remove(); }, 2200);
}
function openEmoteWheel(room) {
  let wheel = document.getElementById('emoteWheel');
  if (wheel) { wheel.remove(); return; }
  const city = room.contentCity || null;
  const lines = emotesForCity(city);
  wheel = document.createElement('div');
  wheel.id = 'emoteWheel';
  wheel.className = 'emote-wheel';
  wheel.innerHTML = '<div class="emote-card"><p class="pack-kicker">TALK</p><h2>Say something</h2><div class="emote-grid">' +
    lines.map((l) => '<button type="button" class="emote-tile" data-emote="' + l.id + '">' +
      '<img alt="" src="/emotes/' + l.id + '.webp?v=__KOLOPOLY_BUILD__">' +
      '<span>' + esc(l.line) + '</span></button>').join('') +
    '</div><label class="emote-mute"><input type="checkbox" id="emoteMute"' + (emotesMuted() ? ' checked' : '') + '> Mute other people talk</label>' +
    '<button type="button" class="btn ghost block" id="emoteClose">Close</button></div>';
  document.body.appendChild(wheel);
  wheel.addEventListener('click', (ev) => { if (ev.target === wheel) wheel.remove(); });
  wheel.querySelector('#emoteClose').addEventListener('click', () => wheel.remove());
  wheel.querySelector('#emoteMute').addEventListener('change', (ev) => {
    try {
      if (ev.target.checked) localStorage.setItem('kolopolyMuteEmotes', '1');
      else localStorage.removeItem('kolopolyMuteEmotes');
    } catch (e) { /* private mode */ }
  });
  wheel.querySelectorAll('[data-emote]').forEach((b) => b.addEventListener('click', () => {
    send('emote', { id: b.dataset.emote });
    wheel.remove();
  }));
}
window.KPOpenTalk = openEmoteWheel;
window.KPShowTalk = showRoomEmote;
const sfx = {
  credit(amount) { duckAmbient(); playCash(0.9); },
  debit() { playCash(0.8); },
  diceStart() { for (let i = 0; i < 7; i++) noiseHit({ at: i * 0.12 * jr(0.25), dur: 0.035, vol: 0.07 * (1 - i / 9), freq: 1700 + Math.random() * 900, q: 1.6 }); },
  diceSettle(doubles) { knockSfx(0, 0.1); knockSfx(0.09, 0.08); if (doubles) sfx.horn(); },
  hop() { noiseHit({ dur: 0.04, vol: 0.06, freq: 700, ftype: 'lowpass' }); tone({ f: 320, dur: 0.045, vol: 0.045 }); },
  land() { knockSfx(0, 0.12); },
  potClink() {
    // A short naira clink: two metallic partials and a tiny click.
    tone({ f: 1860, dur: 0.05, type: 'triangle', vol: 0.07 });
    tone({ f: 2790, dur: 0.035, type: 'sine', vol: 0.03 });
    noiseHit({ dur: 0.018, vol: 0.04, freq: 4200, q: 3.2 });
  },
  potDrain() { duckAmbient(); cashInCue(200000); [523, 659, 784].forEach((f, i) => tone({ f, at: 0.08 + i * 0.07, dur: 0.22, type: 'triangle', vol: 0.04 })); },
  buy() { playCash(0.9); },
  buildDuplex() { knockSfx(0, 0.08); knockSfx(0.13, 0.08); for (let i = 0; i < 3; i++) coinTick(0.26 + i * 0.06, 5000, 0.045); },
  buildMansion() { coinCascade(500000, 700); [523, 659, 784].forEach((f, i) => tone({ f, at: 0.1 + i * 0.09, dur: 0.3, type: 'triangle', vol: 0.045 })); },
  build(kind) { if (kind === 'mansion') sfx.buildMansion(); else sfx.buildDuplex(); },
  stamp() { paperSlide(0, 0.1); tone({ f: 130, f2: 60, at: 0.05, dur: 0.16, vol: 0.13 }); noiseHit({ at: 0.05, dur: 0.07, vol: 0.05, freq: 420, ftype: 'lowpass' }); },
  // The siren alone; the cell clang is its own beat, retimed to the
  // door visual (KP13 baked it into the siren at a fixed offset).
  siren() { duckAmbient(); playSample('siren', 0.62); },
  clang(at) { tone({ f: 1400, at: at || 0, dur: 0.3, type: 'square', vol: 0.03 }); tone({ f: 220, at: (at || 0) + 0.02, dur: 0.4, type: 'triangle', vol: 0.075 }); },
  // Up NEPA: crowd murmur swell under the bright return notes.
  chime() { noiseHit({ dur: 0.9, vol: 0.04, freq: 480, ftype: 'lowpass', attack: 0.3 }); tone({ f: 880, at: 0.05, dur: 0.14, vol: 0.07 }); tone({ f: 1174, at: 0.16, dur: 0.2, vol: 0.07 }); },
  // A soft two-note welcome when a new seat fills in the lobby. Routes
  // through tone(), so the mute switch silences it like every cue.
  join() { tone({ f: 659, dur: 0.1, type: 'triangle', vol: 0.045 }); tone({ f: 880, at: 0.09, dur: 0.16, type: 'triangle', vol: 0.045 }); },
  horn() { tone({ f: 185, dur: 0.16, type: 'sawtooth', vol: 0.055 }); tone({ f: 185, at: 0.22, dur: 0.2, type: 'sawtooth', vol: 0.055 }); },
  cheer() { noiseHit({ dur: 1.1, vol: 0.045, freq: 900, freq2: 1400, q: 0.6, attack: 0.25 }); tone({ f: 659, at: 0.1, dur: 0.12, vol: 0.05 }); tone({ f: 784, at: 0.22, dur: 0.12, vol: 0.05 }); tone({ f: 988, at: 0.34, dur: 0.22, vol: 0.05 }); },
  cardSwish() { paperSlide(0, 0.26); },
  cardSnap() { noiseHit({ dur: 0.04, vol: 0.06, freq: 2100, q: 2 }); tone({ f: 340, dur: 0.05, type: 'triangle', vol: 0.05 }); },
  cardWahala() { paperSlide(0, 0.2); tone({ f: 196, dur: 0.18, type: 'sawtooth', vol: 0.055 }); tone({ f: 146, at: 0.1, dur: 0.22, type: 'triangle', vol: 0.07 }); },
  cardFamily() { paperSlide(0, 0.18); tone({ f: 523, dur: 0.12, type: 'triangle', vol: 0.07 }); tone({ f: 659, at: 0.1, dur: 0.18, type: 'triangle', vol: 0.07 }); },
  coinCheer() { sfx.potClink(); sfx.cheer(); },
  powerDown() { tone({ f: 420, f2: 70, dur: 0.5, type: 'sawtooth', vol: 0.055 }); tone({ f: 160, f2: 48, at: 0.08, dur: 0.55, type: 'triangle', vol: 0.07 }); },
  nudge() { tone({ f: 220, dur: 0.08, type: 'triangle', vol: 0.06 }); tone({ f: 160, at: 0.09, dur: 0.1, type: 'triangle', vol: 0.05 }); },
  swish() { paperSlide(0, 0.26); },
  auctionTick() { tone({ f: 1480, dur: 0.05, vol: 0.07 }); },
  decline() { noiseHit({ dur: 0.14, vol: 0.08, freq: 980, freq2: 360, q: 0.8 }); tone({ f: 220, f2: 110, dur: 0.22, type: 'triangle', vol: 0.08 }); },
  tax() { tone({ f: 311, dur: 0.09, type: 'square', vol: 0.035 }); tone({ f: 233, at: 0.08, dur: 0.18, type: 'triangle', vol: 0.08 }); },
  lose() { tone({ f: 392, f2: 196, dur: 0.36, type: 'triangle', vol: 0.08 }); tone({ f: 247, at: 0.16, f2: 123, dur: 0.42, type: 'triangle', vol: 0.07 }); },
  timeout() { tone({ f: 880, dur: 0.08, vol: 0.09 }); tone({ f: 620, at: 0.1, dur: 0.12, vol: 0.08 }); },
  gavel() { duckAmbient(); knockSfx(0, 0.13); knockSfx(0.13, 0.1); },
  phaseLetter() { paperSlide(0, 0.3); tone({ f: 130, f2: 62, at: 0.22, dur: 0.15, vol: 0.12 }); },
  newsSting() { duckAmbient(); [523, 659, 784].forEach((f, i) => tone({ f, at: i * 0.09, dur: 0.15, type: 'triangle', vol: 0.04 })); noiseHit({ at: 0.27, dur: 0.18, vol: 0.035, freq: 2400, q: 1.5 }); },
  phaseToll() { tone({ f: 196, dur: 0.7, vol: 0.08 }); tone({ f: 147, at: 0.4, dur: 0.9, vol: 0.07 }); },
  phase() { tone({ f: 392, dur: 0.16, type: 'triangle', vol: 0.09 }); tone({ f: 523, at: 0.13, dur: 0.16, type: 'triangle', vol: 0.09 }); tone({ f: 659, at: 0.26, dur: 0.24, type: 'triangle', vol: 0.09 }); },
  daddy() { tone({ f: 392, dur: 0.07, type: 'triangle', vol: 0.05 }); tone({ f: 523, at: 0.08, dur: 0.1, type: 'triangle', vol: 0.055 }); tone({ f: 784, at: 0.18, dur: 0.12, type: 'triangle', vol: 0.04 }); },
  emote() { tone({ f: 520, dur: 0.07, type: 'triangle', vol: 0.06 }); tone({ f: 780, at: 0.07, dur: 0.09, type: 'triangle', vol: 0.05 }); noiseHit({ at: 0.02, dur: 0.05, vol: 0.03, freq: 1400, q: 1.2 }); },
  turnRise() { tone({ f: 660, dur: 0.1, vol: 0.045 }); tone({ f: 880, at: 0.09, dur: 0.16, vol: 0.045 }); },
  tap() { tone({ f: 1900, dur: 0.02, vol: 0.012, ambient: true }); }
};
// Beat dispatch: renderers call KPBeat at the animation moment and the
// matching sound is scheduled and logged against that beat.
window.KPBeat = (name, data) => {
  const d = data || {};
  logSfx(name, d.t, d.beat || 'render');
  try {
    if (name === 'diceStart') sfx.diceStart();
    else if (name === 'diceSettle') { sfx.diceSettle(!!d.doubles); buzz(12); }
    else if (name === 'hop') sfx.hop();
    else if (name === 'land') sfx.land();
    else if (name === 'build') sfx.build(d.kind);
    else if (name === 'jailIn') { logSfx('siren', d.t, d.beat || 'render'); logSfx('clang', d.t, d.beat || 'render'); sfx.siren(); sfx.clang(1.26); buzz([70, 50, 70]); }
    else if (name === 'cardLift') {
      if (d.deck === 'wahala') sfx.cardWahala();
      else if (d.deck === 'family') sfx.cardFamily();
      else sfx.cardSwish();
    }
    else if (name === 'cardReveal') sfx.cardSnap();
    else if (name === 'potCoin') { sfx.potClink(); buzz(8); }
    else if (name === 'potFlourish') { sfx.potClink(); buzz(14); }
    else if (name === 'potDrain') { sfx.potDrain(); buzz([18, 30, 18]); }
  } catch (e) { /* sound is garnish, never a blocker */ }
};
window.KPSfxHop = () => sfx.hop();
window.KPBigDaddySting = () => {
  try {
    const a = window.__kolopolyAudio && window.__kolopolyAudio();
    if (!a || a.muted || a.state === 3) return;
    sfx.daddy();
  } catch (e) { /* a quiet phone stays quiet */ }
};
window.KPPreviewSfx = (name) => { if (sfx[name]) sfx[name](); };
function renderMuteBtn() {
  const b = $('muteBtn');
  b.innerHTML = window.icon(audioState === 1 ? 'soundVoice' : audioState === 2 ? 'sound' : 'mute', 20);
  const label = audioState === 1 ? 'Sound and voice on' : audioState === 2 ? 'Sound on, voice off' : 'Sound off';
  b.setAttribute('aria-label', label);
  b.title = label + '. Tap to change.';
}
$('muteBtn').addEventListener('click', () => {
  audioState = audioState % 3 + 1;
  muted = audioState === 3;
  voiceOn = audioState === 1;
  try { localStorage.setItem('kolopolyAudio', String(audioState)); } catch (e) { }
  renderMuteBtn();
  if (audioState === 3 && window.KPRetention) window.KPRetention.muteFromSound();
  if (audioState !== 3) { unlockAudio(); logSfx('tap', null, 'ui'); sfx.tap(); }
  syncMusic();
});
renderMuteBtn();
// Long-press or right-click the sound button: the music level sheet.
(() => {
  const b = $('muteBtn');
  let pressT = null;
  const open = () => { pressT = null; openMusicSheet(); };
  b.addEventListener('pointerdown', () => { clearTimeout(pressT); pressT = setTimeout(() => { pressT = 'fired'; openMusicSheet(); }, 550); });
  const cancel = () => { if (pressT && pressT !== 'fired') clearTimeout(pressT); };
  b.addEventListener('pointerup', cancel); b.addEventListener('pointerleave', cancel);
  b.addEventListener('click', (e) => { if (pressT === 'fired') { pressT = null; e.stopImmediatePropagation(); } }, true);
  b.addEventListener('contextmenu', (e) => { e.preventDefault(); open(); });
})();
function openMusicSheet() {
  const lv = (k, label) => '<button class="btn' + (musicLevel === k ? ' green' : ' ghost') + '" data-music="' + k + '">' + label + '</button>';
  $('listSheet').innerHTML = '<div class="grab"></div><h3 class="title">' + window.icon('sound', 18) + ' Background music</h3>' +
    '<p class="caption" style="margin-top:4px;">Soft highlife bed under the game. E dey go quiet anytime sound effect play, and e no go play when sound dey off.' + (muted ? ' Sound dey off now: tap the sound button to hear am.' : '') + '</p>' +
    '<div class="btnrow" style="margin-top:10px;">' + lv('off', 'Off') + lv('low', 'Low') + lv('medium', 'Medium') + '</div>' +
    '<div class="btnrow"><button class="btn ghost" data-close="1">Close</button></div>';
  $('listScrim').classList.add('show');
  wireSheetButtons($('listSheet'), myId);
  $('listSheet').querySelectorAll('[data-music]').forEach((x) => x.addEventListener('click', () => { setMusicLevel(x.dataset.music); openMusicSheet(); }));
}
// KP14 part 1: the Share button in the freed header slot carries the
// owner's invitation copy: the room form inside a room, the game form
// on the landing.
function sharePayload() {
  if (state && state.code && myCode) {
    return { title: 'Kolopoly', text: 'Join me to play Kolopoly. Room ' + state.code + ' dey wait for you. Break your kolo, buy the street.', url: inviteLink() };
  }
  return { title: 'Kolopoly', text: 'Come and play Kolopoly. Break your kolo, buy the street.', url: location.origin + '/' };
}
async function shareGame() {
  const data = sharePayload();
  if (navigator.share) { try { await navigator.share(data); } catch (e) { /* user closed the sheet */ } return; }
  try { await navigator.clipboard.writeText(data.text + '\n' + data.url); toast('Invite link copied'); }
  catch (e) { toast(data.text + ' ' + data.url, 6000); }
}
$('shareBtn').innerHTML = window.icon('share', 20);
$('shareBtn').addEventListener('click', shareGame);

// Voice payment alerts (Lesson 9): when a credit lands for THIS player, the
// phone announces it out loud in our own words: "Payment received, {amount}"
// plus "from {name}" on rent. The host can switch voice off for the room;
// every player can switch it off (or mute) on their own phone. A newer
// credit supersedes a speaking one. Where the browser blocks speech before
// a user gesture it fails silently and the chime carries the moment.
// KP14: voiceOn is no longer a separate control. It is derived from
// the one three-state audio control (voice lives only in state 1), so
// the spoken alert obeys the same button as every other sound. The
// room-level voiceAlerts setting still gates it, as before.
function speakCredit(line) {
  try {
    if (!voiceOn || muted) return;
    if (state && state.settings && state.settings.voiceAlerts === false) return;
    const synth = window.speechSynthesis;
    if (!synth) return;
    synth.cancel(); // a newer credit supersedes a speaking one
    const u = new SpeechSynthesisUtterance(line);
    u.rate = 1.02;
    synth.speak(u);
  } catch (e) { /* speech blocked or unavailable: the chime already played */ }
}

// ---------------------------------------------------------------------------
// Toasts, alerts (the phone style money cards), spray, flicker
// ---------------------------------------------------------------------------
let toastTimer = null;
const toastQueue = [];
let toastShowing = false;
// Toasts queue: a second toast never kills the first early. Ordinary toasts
// hold 4.5s; big moments pass 5000+. Tapping a toast dismisses it.
function toast(html, ms) {
  const item = html && typeof html === 'object'
    ? html
    : { html: html, ms: ms || 4500 };
  item.ms = item.ms || 4500;
  toastQueue.push(item);
  if (toastQueue.length > 3) toastQueue.splice(0, toastQueue.length - 3);
  pumpToast();
}
function pumpToast() {
  if (toastShowing || !toastQueue.length) return;
  toastShowing = true;
  const item = toastQueue.shift();
  const t = $('toast');
  const actions = item.actions || [];
  const buttons = actions.map((a, i) =>
    '<button type="button" class="t-btn' + (a.primary ? ' primary' : ' ghost') + '" data-toast-act="' + i + '">' + esc(a.label) + '</button>'
  ).join('');
  const close = actions.length ? '<button type="button" class="t-btn ghost" data-toast-dismiss="1">Close</button>' : '';
  const body = item.body != null ? esc(item.body) : (item.html || '');
  t.innerHTML =
    (item.title ? '<div class="t-kicker">' + esc(item.title) + '</div>' : '') +
    '<div class="t-body">' + body + '</div>' +
    (buttons || close ? '<div class="t-actions">' + buttons + close + '</div>' : '');
  t.querySelectorAll('[data-toast-act]').forEach((b) => {
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      const act = actions[Number(b.dataset.toastAct)];
      if (act && act.run) act.run();
      dismissToast();
    });
  });
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(dismissToast, item.ms);
}
function dismissToast() {
  clearTimeout(toastTimer);
  $('toast').classList.remove('show');
  toastShowing = false;
  setTimeout(pumpToast, 180);
}
$('toast').addEventListener('click', (e) => {
  if (e.target.closest('[data-toast-act]')) return;
  dismissToast();
});
const alertQueue = [];
let alertBusy = false;
let alertEpoch = 0;
let lessonDropAlerts = false;
const LESSON_MONEY_STEPS = { bought: 1, adacheer: 1, paidcheer: 1, cardcheer: 1, salarycheer: 1 };
function dismissLessonAlerts() {
  alertEpoch += 1;
  alertQueue.length = 0;
  alertBusy = false;
  const layer = document.getElementById('alerts');
  if (layer) layer.querySelectorAll('.alert-card').forEach((el) => el.remove());
}
function trainingNeedsLeaveAsk(room) {
  const step = room && room.practice;
  if (!step || room.status !== 'playing') return false;
  if (step.kind === 'free') return true;
  return step.step !== 'hello' && step.step !== 'ready';
}
function hideTrainLeave() {
  const sheet = document.getElementById('trainLeaveSheet');
  if (sheet) sheet.hidden = true;
  if (state && state.practice) {
    const el = typeof lessonTarget === 'function' ? lessonTarget(state.practice) : null;
    if (el) placeFinger(el, lessonMisses >= 2);
  }
}
function showTrainLeave() {
  let sheet = document.getElementById('trainLeaveSheet');
  if (!sheet) {
    sheet = document.createElement('div');
    sheet.id = 'trainLeaveSheet';
    sheet.hidden = true;
    sheet.innerHTML = '<div class="train-leave-card" role="dialog" aria-label="Leave training">' +
      '<p>Leave training?</p>' +
      '<button type="button" class="btn" data-act="leave">Leave</button>' +
      '<button type="button" class="btn ghost" data-act="stay">Stay</button></div>';
    document.body.appendChild(sheet);
    sheet.addEventListener('click', (ev) => {
      const b = ev.target.closest('button');
      if (b && b.dataset.act === 'leave') exitTrainingHome();
      else if (!b || b.dataset.act === 'stay') { if (ev.target === sheet || b) hideTrainLeave(); }
    });
  }
  sheet.hidden = false;
  const finger = document.getElementById('coachFinger');
  if (finger) finger.hidden = true;
}
function ensureTrainExit() {
  let btn = document.getElementById('trainExit');
  if (btn) return btn;
  btn = document.createElement('button');
  btn.id = 'trainExit';
  btn.type = 'button';
  btn.hidden = true;
  btn.textContent = 'Exit';
  btn.setAttribute('aria-label', 'Exit training');
  const bar = document.querySelector('.topbar');
  if (bar) bar.insertBefore(btn, bar.firstChild);
  btn.addEventListener('click', (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (!state || !state.practice) return;
    if (trainingNeedsLeaveAsk(state)) showTrainLeave();
    else exitTrainingHome();
  });
  return btn;
}
function syncTrainExit(room) {
  const btn = ensureTrainExit();
  const on = !!(room && room.practice && (room.practice.kind === 'intro' || room.practice.kind === 'free'));
  document.body.classList.toggle('train-on', on);
  btn.hidden = !on;
  if (!on) hideTrainLeave();
}
function exitTrainingHome() {
  trainingHome = true;
  hideTrainLeave();
  document.body.classList.remove('train-on');
  const exitBtn = document.getElementById('trainExit');
  if (exitBtn) exitBtn.hidden = true;
  leftPracticeCode = (state && state.code) || leftPracticeCode;
  markTraining({ seen: true, done: true });
  pendingLessonKind = null;
  lessonIntent = null;
  try { sessionStorage.removeItem('kolopolyRoomGone'); } catch (e) { /* private mode */ }
  toastQueue.length = 0;
  dismissToast();
  dismissLessonAlerts();
  clearLessonChrome();
  document.querySelectorAll('.cash-float').forEach((node) => node.remove());
  const end = $('endOverlay');
  if (end) { end.classList.remove('show'); end.innerHTML = ''; }
  ['deedScrim', 'cardScrim', 'hudScrim', 'listScrim', 'shareOverlay'].forEach((id) => {
    const el = $(id);
    if (el) el.classList.remove('show');
  });
  const how = $('howScrim');
  if (how) how.hidden = true;
  const sheet = $('trainSheet');
  if (sheet) sheet.hidden = true;
  const offer = $('trainOffer');
  if (offer) offer.hidden = true;
  hideConnBanner();
  updateRoomChip(null);
  const modePill = $('modePill');
  if (modePill) { modePill.classList.add('hidden'); modePill.textContent = ''; }
  if (window.KPBigDaddy && window.KPBigDaddy.hide) window.KPBigDaddy.hide();
  window.scrollTo(0, 0);
  if (sessionLive && ws && ws.readyState === 1) {
    try { ws.send(JSON.stringify({ type: 'leave' })); } catch (e) { /* the room closes either way */ }
  }
  clearSeat();
  entrySent = false;
  sessionLive = false;
  rejoinPending = false;
  state = null;
  showView('view-landing');
}
function syncLessonAlerts(room, prev) {
  lessonDropAlerts = false;
  const now = room && room.practice;
  const before = prev && prev.practice;
  if (!now || now.kind !== 'intro') return;
  if (!before || before.kind !== 'intro' || before.step === now.step) return;
  dismissLessonAlerts();
  lessonDropAlerts = !LESSON_MONEY_STEPS[now.step];
}
function queueAlert(kind, amount, text, balanceAfter, voiceLine) {
  if (lessonDropAlerts) return;
  alertQueue.push({ kind, amount, text, balanceAfter, voiceLine: voiceLine || null });
  if (alertQueue.length > 3) alertQueue.splice(0, alertQueue.length - 3);
  pumpAlerts();
}
function floatLessonCash(isCredit, amount) {
  if (!document.body.classList.contains('train-gate') && !document.body.classList.contains('train-done')) return;
  const cash = document.getElementById('hudCashBtn');
  if (!cash || amount == null) return;
  const r = cash.getBoundingClientRect();
  const f = document.createElement('div');
  f.className = 'cash-float ' + (isCredit ? 'up' : 'down');
  f.textContent = (isCredit ? '+' : '−') + fmtN(amount);
  const width = 108;
  f.style.left = Math.max(8, Math.min(window.innerWidth - width - 8, r.left)) + 'px';
  f.style.top = Math.max(8, r.bottom + 4) + 'px';
  document.body.appendChild(f);
  setTimeout(() => f.remove(), 1300);
}
const SUCC_SVG = '<svg viewBox="0 0 52 52" aria-hidden="true"><circle class="succ-c" cx="26" cy="26" r="23" fill="none"/><path class="succ-k" fill="none" d="M14.5 27.5l7.5 7.5L37.5 19"/></svg>';
function pumpAlerts() {
  if (alertBusy || !alertQueue.length) return;
  alertBusy = true;
  const a = alertQueue.shift();
  const isCredit = a.kind === 'credit';
  const el = document.createElement('div');
  el.className = 'alert-card ' + a.kind;
  el.innerHTML =
    '<div class="alert-bank"><span class="alert-logo">' + window.icon('bank', 14) + '</span>' +
    '<span class="alert-bank-name">KOLOPOLY ALERT</span>' +
    '<span class="alert-pill">' + (isCredit ? 'CREDIT' : 'DEBIT') + '</span></div>' +
    (isCredit ? '<div class="alert-success"><span class="succ-ring">' + SUCC_SVG + '</span><span class="succ-text">Payment received</span></div>' : '') +
    '<div class="amt">' + (isCredit ? '+' : '-') + fmtN(a.amount) + '</div>' +
    '<div class="why">' + esc(a.text) + '</div>' +
    (a.balanceAfter != null ? '<div class="bal">Balance: ' + fmtN(a.balanceAfter) + '</div>' : '');
  $('alerts').appendChild(el);
  floatLessonCash(isCredit, a.amount);
  // KP14: the amount counts up while the coins sound. The cascade runs
  // exactly the count-up's length, so the last coin lands as the number
  // settles; the spoken line (state 1 only) waits for the cascade tail
  // and never collides with the coins.
  const durMs = isCredit ? 900 : 600;
  logSfx(isCredit ? 'credit' : 'debit', performance.now(), 'alert');
  if (isCredit) sfx.credit(a.amount, durMs); else sfx.debit();
  if (isCredit && a.amount >= 750000) buzz(90); // the biggest hits only
  const amtEl = el.querySelector('.amt');
  const t0 = performance.now();
  const countUp = (now) => {
    // A frame timestamp can precede t0 by a hair; clamp so the amount
    // never flashes a phantom sign mid-count.
    const k = Math.max(0, Math.min(1, (now - t0) / durMs));
    const eased = 1 - Math.pow(1 - k, 3);
    amtEl.textContent = (isCredit ? '+' : '-') + fmtN(Math.round(a.amount * eased));
    if (k < 1) requestAnimationFrame(countUp);
    else amtEl.textContent = (isCredit ? '+' : '-') + fmtN(a.amount);
  };
  requestAnimationFrame(countUp);
  if (a.voiceLine) setTimeout(() => speakCredit(a.voiceLine), durMs + 120);
  const hold = isCredit ? 3200 : 2600; // alerts dwell ~2.8s; credits a beat longer, OPay style
  const epoch = alertEpoch;
  setTimeout(() => {
    if (epoch !== alertEpoch) return;
    el.classList.add('out');
    setTimeout(() => {
      if (epoch !== alertEpoch) return;
      el.remove();
      alertBusy = false;
      pumpAlerts();
    }, 260);
  }, hold);
}
function spray() {
  for (let k = 0; k < 14; k++) {
    const n = document.createElement('div');
    n.className = 'spray-note';
    n.textContent = ['₦50,000', '₦20,000', '₦10,000', '₦5,000'][k % 4];
    n.style.left = (6 + Math.random() * 84) + 'vw';
    n.style.top = (4 + Math.random() * 10) + 'vh';
    n.style.animationDelay = (Math.random() * 0.5) + 's';
    document.body.appendChild(n);
    setTimeout(() => n.remove(), 2400);
  }
}
function nepaFlicker() {
  const f = $('flicker');
  f.classList.remove('go');
  void f.offsetWidth;
  f.classList.add('go');
  sfx.chime();
}

// ---------------------------------------------------------------------------
// Connection
// ---------------------------------------------------------------------------
async function requestWakeLock() {
  try {
    if (!('wakeLock' in navigator)) return;
    if (document.visibilityState !== 'visible') return;
    if (wakeLock) return;
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
  } catch (e) { wakeLock = null; }
}
function releaseWakeLock() {
  try { if (wakeLock) wakeLock.release(); } catch (e) { }
  wakeLock = null;
}
function syncWakeLock(room) {
  if (room && room.status === 'playing' && !room.paused) requestWakeLock();
  else releaseWakeLock();
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    resumeCheck();
    if (!muted) unlockAudio();
    if (state && state.status === 'playing' && !state.paused) requestWakeLock();
    syncMusic();
  } else if (document.visibilityState === 'hidden') releaseWakeLock();
});

function showConnBanner(text) {
  if (!connBannerEl) {
    connBannerEl = document.createElement('div');
    connBannerEl.id = 'connBanner';
    connBannerEl.setAttribute('role', 'status');
    document.body.appendChild(connBannerEl);
  }
  connBannerEl.textContent = text;
  connBannerEl.classList.add('show');
}
function hideConnBanner() {
  if (connBannerEl) connBannerEl.classList.remove('show');
}

function bumpLocalActive() {
  lastLocalActive = Date.now();
  if (sessionLive && ws && ws.readyState === 1) {
    try { ws.send(JSON.stringify({ type: 'heartbeat' })); } catch (e) { }
  }
}
window.addEventListener('pointerdown', bumpLocalActive, { passive: true });
window.addEventListener('keydown', bumpLocalActive);

function startHeartbeat() {
  if (heartbeatTimer) return;
  heartbeatTimer = setInterval(() => {
    if (!sessionLive || !ws || ws.readyState !== 1) return;
    if (Date.now() - lastLocalActive > 20000) return; // idle phone: AFK path owns this
    try { ws.send(JSON.stringify({ type: 'heartbeat' })); } catch (e) { }
  }, 15000);
}
function stopHeartbeat() {
  if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
}

// Resume after backgrounding. Root cause of the stuck minimized
// player: iOS freezes a backgrounded page, so its timers stop and the
// socket can die silently with no close event, readyState stuck at
// OPEN (a zombie). The 1800ms reconnect in onclose never runs because
// onclose never fires, the activity heartbeat never runs because its
// timer is frozen too, and the old visibilitychange handler never
// looked at the socket at all. On return the player sent moves into
// the dead socket and never rejoined, while the server held the
// whole table on the link hold. So every return to the foreground
// proves the socket: a closing or closed one reconnects at once, and
// an "open" one must answer a heartbeat within 5 seconds or it is
// forced shut and rebuilt. The rebuild is the resync: onopen resends
// the saved seat token, the server binds the seat again (bindSeat),
// replies joined and broadcasts the full room state.
function resumeCheck() {
  if (!ws) { connect(); return; }
  if (ws.readyState === 2 || ws.readyState === 3) { connect(); return; }
  if (ws.readyState !== 1) return; // 0: a connect is already in flight
  const pingedAt = lastMsgAt;
  try { ws.send(JSON.stringify({ type: 'heartbeat' })); } catch (e) { }
  if (resumeWatchdog) clearTimeout(resumeWatchdog);
  resumeWatchdog = setTimeout(() => {
    resumeWatchdog = null;
    if (lastMsgAt !== pingedAt) return; // the room answered: the socket lives
    const dead = ws;
    if (dead) { try { dead.close(); } catch (e) { } }
    connect();
  }, 5000);
}
window.addEventListener('focus', () => resumeCheck());
window.addEventListener('online', () => resumeCheck());

// On Cloudflare the socket lands on one Durable Object. /lobby only
// allocates a code (switch_room). /room/CODE is the table. The Node
// socket ignores the path. The page itself is served for that URL so a
// captured link still opens the game. This branch stays off unless the
// page was stamped with KOLOPOLY_EDGE.
let edgePath = '';
let pendingEntry = null;
let lastEntry = null;
// Invite links are /?join=CODE. Room links are /room/CODE. Both stay on
// this origin, inside the manifest scope, so an installed Android app
// can open them. iOS cannot.
function inviteCodeFromLocation() {
  try {
    const q = new URLSearchParams(location.search).get('join');
    if (q && /^[A-Za-z]{4}$/.test(q.trim())) return q.trim().toUpperCase();
    const m = String(location.pathname || '').match(/^\/room\/([A-Za-z]{4})\/?$/);
    if (m) return m[1].toUpperCase();
  } catch (e) { /* a broken URL is not an invite */ }
  return '';
}
function seatEdgePath() {
  const seat = loadSeat();
  const inviteCode = inviteCodeFromLocation();
  const inviteWins = inviteCode && seat && inviteCode !== seat.code;
  const seatStale = seat && seat.name && rememberedName() && seat.name !== rememberedName();
  if (seat && seat.code && !inviteWins && !seatStale) return '/room/' + seat.code;
  if (inviteCode.length === 4) return '/room/' + inviteCode;
  return '/lobby';
}
function connect() {
  // One socket at a time: a connect already in flight (CONNECTING) or
  // a live socket owns the seat until it closes. Rebuilds close the
  // old socket first; this guard absorbs the late reconnect timers
  // the old socket's close handler had already scheduled.
  if (ws && (ws.readyState === 0 || ws.readyState === 1)) return;
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  let path = '';
  if (window.KOLOPOLY_EDGE) {
    if (!edgePath) edgePath = seatEdgePath();
    path = edgePath;
  }
  ws = new WebSocket(proto + '//' + location.host + path);
  const sock = ws;
  ws.onopen = () => {
    const again = connectedOnce;
    connectedOnce = true;
    hideConnBanner();
    startHeartbeat();
    if (pendingEntry) {
      const entry = pendingEntry;
      pendingEntry = null;
      try { ws.send(JSON.stringify(entry)); } catch (e) { /* the close path retries */ }
      return;
    }
    // A dropped socket is the deploy signal. Ask the version line now,
    // not on the next 60s or 120s poll.
    if (again && window.KPUpdate && typeof window.KPUpdate.checkNow === 'function') window.KPUpdate.checkNow();
    // Resume the seat on every (re)connect: this is what makes a dropped
    // socket a brief pause instead of a stranger session mid-game. An invite
    // link for a different room wins over the stored seat.
    const seat = loadSeat();
    const inviteCode = inviteCodeFromLocation();
    const inviteWins = inviteCode && seat && inviteCode !== seat.code;
    // A seat saved under a different display name belongs to a different
    // person on this device: never auto-resume into their game.
    const seatStale = seat && seat.name && rememberedName() && seat.name !== rememberedName();
    if (seat && seat.code && !inviteWins && !seatStale) {
      myCode = seat.code; myId = seat.playerId; myToken = seat.token; spectator = !!seat.spectator; hasSeat = true;
      if (seat.practice === 'intro' || seat.practice === 'free') pendingLessonKind = seat.practice;
      rejoinPending = true;
      ws.send(JSON.stringify({ type: 'rejoin', code: seat.code, playerId: seat.playerId, token: seat.token, spectator: seat.spectator }));
    }
    // KP14 audit: with no seat to resume, any entry intent queued while
    // the socket was down flushes now (see send()).
    if (!rejoinPending) flushQueue();
  };
  ws.onmessage = (ev) => {
    lastMsgAt = Date.now();
    if (resumeWatchdog) { clearTimeout(resumeWatchdog); resumeWatchdog = null; }
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.type === 'music-changed') { applyMusicInfo(msg); return; }
    if (msg.type === 'switch_room' && msg.code && window.KOLOPOLY_EDGE) {
      if (lastEntry) pendingEntry = lastEntry;
      edgePath = '/room/' + String(msg.code).toUpperCase();
      try { ws.close(); } catch (e) { connect(); }
      return;
    }
    if (msg.type === 'joined') {
      myId = msg.playerId;
      myCode = msg.code;
      if (msg.token) myToken = msg.token;
      spectator = !!msg.spectator;
      hasSeat = true;
      sessionLive = true;
      rejoinPending = false;
      entrySent = true;
      if (lessonIntent && lessonIntent.replace && msg.rejoined) {
        const kind = lessonIntent.kind;
        lessonIntent = null;
        send('leave', {});
        entrySent = false;
        sessionLive = false;
        hasSeat = false;
        freshPractice(kind);
        return;
      }
      lessonIntent = null;
      saveSeat();
      flushQueue();
      return;
    }
    if (msg.type === 'rejoin_failed') {
      if (trainingHome) {
        lessonIntent = null;
        pendingLessonKind = null;
        rejoinPending = false;
        clearSeat();
        return;
      }
      const kind = (lessonIntent && lessonIntent.kind) || pendingLessonKind;
      lessonIntent = null;
      pendingLessonKind = null;
      rejoinPending = false;
      clearSeat();
      for (let i = sendQueue.length - 1; i >= 0; i--) if (ENTRY_TYPES.has(sendQueue[i].type)) sendQueue.splice(i, 1);
      hideConnBanner();
      // A lesson room is disposable. A missing one starts a new lesson
      // with no "room don close" banner and no reload.
      if (kind) { freshPractice(kind); return; }
      // The room is gone. A restart does this: in-memory tables die, the
      // new process answers rejoin_failed, and an instant reload used to
      // jump the page before the fresh-table banner could speak. The
      // banner counts down, names a dead room, and only then reloads.
      try { sessionStorage.setItem('kolopolyRoomGone', '1'); } catch (e) { }
      const throughBanner = () => {
        if (window.KPUpdate && typeof window.KPUpdate.arm === 'function') window.KPUpdate.arm({ note: 'room' });
        else location.reload();
      };
      if (window.KPUpdate && typeof window.KPUpdate.checkNow === 'function') window.KPUpdate.checkNow().then(throughBanner, throughBanner);
      else throughBanner();
      return;
    }
    if (msg.type === 'error') {
      if (trainingHome) return;
      // A bound seat can never be told to join a room: that error only makes
      // sense on the landing screen before any room exists.
      if (msg.message === 'Join a room first.' && (state || hasSeat)) return;
      toast(esc(msg.message)); return;
    }
    if (msg.type === 'notice') {
      if (trainingHome) return;
      if (msg.action === 'back') {
        toast("You're back. Your seat is yours.", 4200);
        return;
      }
      const quiet = msg.action === 'here' || /quiet|seat|bot/i.test(msg.message || '');
      toast({
        title: msg.title || (quiet ? 'You dey quiet' : 'Kolopoly'),
        body: msg.message || '',
        ms: quiet ? 7000 : 5200,
        actions: quiet ? [{ label: 'I dey here', primary: true, run: () => bumpLocalActive() }] : []
      });
      return;
    }
    if (msg.type === 'shelf') {
      if (msg.line) toast(esc(msg.line));
      return;
    }
    if (msg.type === 'toast') {
      toast(esc(msg.text || ''), 4200);
      return;
    }
    if (msg.type === 'state') {
      if (!sessionLive) { sessionLive = true; flushQueue(); }
      onState(msg.room); return;
    }
  };
  ws.onclose = (ev) => {
    // A rebuilt socket owns the seat now: this late close event must
    // not tear down the new connection's session or heartbeat.
    if (sock !== ws) return;
    sessionLive = false;
    stopHeartbeat();
    if (pendingEntry) { connect(); return; }
    if (ev && ev.code === 4001) {
      // The seat was taken by a newer tab or window on purpose: sign this
      // one out of the game instead of fighting over the seat.
      clearSeat();
      entrySent = false;
      hideConnBanner();
      releaseWakeLock();
      showView('view-landing');
      toast('Your seat don open for another tab or window. This one don sign out.', 5200);
      return;
    }
    if (ev && ev.code === 4002) {
      // AFK bot took the seat: keep the seat token so a return can reclaim.
      showConnBanner('You don go quiet. A bot dey hold your seat. Come back sharp to reclaim.');
      if (window.KPUpdate && typeof window.KPUpdate.checkNow === 'function') window.KPUpdate.checkNow();
      setTimeout(connect, 1800);
      return;
    }
    // Soft drop: never scream "disconnected" while the seat is still held.
    // The version check runs on the drop itself, so a restart that already
    // has the new build up can raise the banner before the reconnect.
    if (hasSeat && !pendingLessonKind && !(state && state.practice)) showConnBanner('Link dey reconnect. Your seat and money dey held.');
    if (window.KPUpdate && typeof window.KPUpdate.checkNow === 'function') window.KPUpdate.checkNow();
    setTimeout(connect, 1800);
  };
}
function flushQueue() {
  while (sendQueue.length && ws && ws.readyState === 1) {
    const m = sendQueue.shift();
    // KP14 audit: a queued entry intent is stale the moment a seat is
    // live; dropping it beats joining a second room by accident.
    if (sessionLive && ENTRY_TYPES.has(m.type)) continue;
    ws.send(JSON.stringify(Object.assign({ type: m.type }, m.obj || {})));
  }
}
// KP14 audit: entry clicks made before the socket finished connecting
// were silently lost (the handlers had already latched entrySent, so
// the room never happened and no retry was possible). Entry intents
// now queue exactly once while the socket is down and flush on open.
const ENTRY_TYPES = new Set(['create_room', 'quick_join', 'join_room']);
function send(type, obj) {
  if (ENTRY_TYPES.has(type)) trainingHome = false;
  if (window.KOLOPOLY_EDGE && ENTRY_TYPES.has(type)) {
    let want = '/lobby';
    if (type === 'join_room') {
      const code = String((obj && obj.code) || '').trim().toUpperCase();
      if (/^[A-Z]{4}$/.test(code)) want = '/room/' + code;
    }
    if (!edgePath) edgePath = seatEdgePath();
    if (edgePath !== want) {
      lastEntry = Object.assign({ type }, obj || {});
      pendingEntry = lastEntry;
      edgePath = want;
      if (ws) { try { ws.close(); } catch (e) { connect(); } }
      else connect();
      return;
    }
    lastEntry = Object.assign({ type }, obj || {});
  }
  if (!ws || ws.readyState !== 1) {
    if (ENTRY_TYPES.has(type) && !sendQueue.some((m) => ENTRY_TYPES.has(m.type))) sendQueue.push({ type, obj });
    return;
  }
  // While a rejoin is in flight the socket is open but unbound: queue the
  // intent instead of firing it at a session that has no room yet.
  if (!sessionLive && hasSeat && type !== 'rejoin') {
    if (sendQueue.length < 12) sendQueue.push({ type, obj });
    return;
  }
  ws.send(JSON.stringify(Object.assign({ type }, obj || {})));
}
window.__kolopolySend = send;
window.__kolopolyState = () => state;
window.__kolopolyDrop = () => { if (ws) ws.close(); };
window.__kolopolySession = () => ({ live: sessionLive, hasSeat, code: myCode, id: myId, queued: sendQueue.length });
try {
  if (sessionStorage.getItem('kolopolyRoomGone')) {
    sessionStorage.removeItem('kolopolyRoomGone');
    setTimeout(() => toast('Your room don close. Start a fresh one.'), 500);
  }
} catch (e) { }

// ---------------------------------------------------------------------------
// Entry: name, tokens, mode pickers, invite
// ---------------------------------------------------------------------------
function paintTokenName(pop) {
  const line = $('tokenName');
  if (!line) return;
  const t = window.KP_DATA.TOKENS.find((x) => x.id === selectedToken);
  line.textContent = t ? t.name : '';
  if (pop) { line.classList.remove('pop'); void line.offsetWidth; line.classList.add('pop'); }
}
function buildTokenPickers() {
  // KP14 re-engineer: the hero token-rain strip is gone (decoration
  // competing with the determiner); tokens live in this compact strip.
  $('tokenGrid').innerHTML = window.KP_DATA.TOKENS.map((t) =>
    '<button type="button" class="token-pick' + (t.id === selectedToken ? ' sel' : '') + (tokenGoldOn() && t.id === selectedToken ? ' tok-gold' : '') + '" data-token="' + t.id + '" aria-label="' + esc(t.name) + '">' + window.tokenArt(t.id, 44, { gold: tokenGoldOn() && t.id === selectedToken }) + '</button>').join('');
  $('tokenGrid').querySelectorAll('[data-token]').forEach((b) => b.addEventListener('click', () => {
    selectedToken = b.dataset.token;
    try { localStorage.setItem('kolopolyToken', selectedToken); } catch (e) { }
    $('tokenGrid').querySelectorAll('[data-token]').forEach((x) => x.classList.toggle('sel', x === b));
    paintTokenName(true);
    paintAccountChip();
  }));
  paintTokenName(false);
}
buildTokenPickers();
// KP14 re-engineer: host fine-tuning (preset, room type, house rules)
// lives behind ONE collapsed Room settings disclosure. Every control
// keeps its id and default; create reads them exactly as before, so a
// room created without ever opening the disclosure is unchanged.
$('settingsToggle').addEventListener('click', () => {
  const open = $('roomSettings').classList.toggle('hidden') === false;
  $('settingsToggle').setAttribute('aria-expanded', String(open));
  $('settingsToggle').classList.toggle('open', open);
});
// KP15 hero: the DOM street sleeps when it is off-screen, and its
// layers drift a few px against pointer and scroll (transform writes
// to layer wrappers only; the vehicles and the story animate inside
// their layer on their own clocks). Reduced motion skips all of it.
(function () {
  const scene = document.querySelector('.hero-scene');
  if (!scene) return;
  if ('IntersectionObserver' in window) {
    new IntersectionObserver((es) => {
      for (const e of es) scene.classList.toggle('hs-off', !e.isIntersecting);
    }, { threshold: 0.02 }).observe(scene);
  }
  const rm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');
  if (rm && rm.matches) return;
  const layers = scene.querySelectorAll('[data-plx]');
  if (!layers.length) return;
  let tPX = 0, tPY = 0, cPX = 0, cPY = 0, sY = 0, raf = 0;
  const apply = () => {
    raf = 0;
    cPX += (tPX - cPX) * 0.08; cPY += (tPY - cPY) * 0.08;
    layers.forEach((l) => {
      const d = parseFloat(l.getAttribute('data-plx')) || 0;
      l.style.transform = 'translate3d(' + (cPX * d * 9).toFixed(2) + 'px,' + (cPY * d * 5 + sY * d * 7).toFixed(2) + 'px,0)';
    });
    if (Math.abs(tPX - cPX) > 0.001 || Math.abs(tPY - cPY) > 0.001) raf = requestAnimationFrame(apply);
  };
  const kick = () => { if (!raf) raf = requestAnimationFrame(apply); };
  const hero = document.querySelector('.landing-hero');
  if (hero && window.matchMedia('(pointer: fine)').matches) {
    hero.addEventListener('pointermove', (e) => {
      const r = hero.getBoundingClientRect();
      tPX = ((e.clientX - r.left) / Math.max(1, r.width) - 0.5) * 2;
      tPY = ((e.clientY - r.top) / Math.max(1, r.height) - 0.5) * 2;
      kick();
    });
    hero.addEventListener('pointerleave', () => { tPX = 0; tPY = 0; kick(); });
  }
  window.addEventListener('scroll', () => {
    sY = Math.min(window.scrollY || 0, 240) / 240;
    kick();
  }, { passive: true });
})();
$('nameIn').value = localStorage.getItem('kolopolyName') || '';
$('nameIn').addEventListener('change', () => localStorage.setItem('kolopolyName', $('nameIn').value.trim()));
$('nameIn').addEventListener('input', () => paintAccountChip());
$('accountChip').addEventListener('click', () => revealForm('nameIn'));
(function wireHudWallet() {
  const w = $('hudWallet');
  if (w) w.addEventListener('click', () => { if (window.KPOpenProfile) window.KPOpenProfile(); });
})();
$('joinToggleBtn').addEventListener('click', () => {
  const row = $('joinRow');
  const open = row.classList.toggle('hidden') === false;
  $('joinToggleBtn').setAttribute('aria-expanded', open ? 'true' : 'false');
  if (open) $('codeIn').focus();
});
paintGameMode();
// Create options persist beside the name, token, mode and audio keys.
const OPT_IDS = ['optTimed', 'optDoubleStart', 'optNoRentJail', 'optFirstLap', 'optChaos', 'optVoice', 'optTimer', 'presetSel'];
try {
  const savedOpts = JSON.parse(localStorage.getItem('kolopolyCreateOpts') || 'null');
  if (savedOpts) for (const id of OPT_IDS) {
    const el = $(id);
    if (!el || savedOpts[id] === undefined) continue;
    if (el.type === 'checkbox') el.checked = !!savedOpts[id];
    else if ([...el.options].some((o) => o.value === String(savedOpts[id]))) el.value = String(savedOpts[id]);
  }
} catch (e) { }
for (const id of OPT_IDS) {
  const el = $(id);
  if (el) el.addEventListener('change', () => {
    try {
      const out = {};
      for (const k of OPT_IDS) { const x = $(k); if (x) out[k] = x.type === 'checkbox' ? x.checked : x.value; }
      localStorage.setItem('kolopolyCreateOpts', JSON.stringify(out));
    } catch (e) { }
  });
}
document.querySelectorAll('#gameModeRow [data-gmode], #welcomeMode [data-gmode]').forEach((b) => b.addEventListener('click', () => chooseGameMode(b.dataset.gmode)));
$('roomModeRow').querySelectorAll('[data-rmode]').forEach((b) => b.addEventListener('click', () => {
  selectedRoomMode = b.dataset.rmode;
  $('roomModeRow').querySelectorAll('[data-rmode]').forEach((x) => x.classList.toggle('sel', x === b));
}));
function myName() { return $('nameIn').value.trim(); }
function needName() { if (!myName()) { toast('Type your display name first.'); $('nameIn').focus(); return false; } localStorage.setItem('kolopolyName', myName()); return true; }

function createSettings() {
  return {
    gameMode: selectedGameMode,
    preset: $('presetSel').value,
    timed: $('optTimed').checked,
    doubleStart: $('optDoubleStart').checked,
    noRentInJail: $('optNoRentJail').checked,
    firstLapNoBuy: $('optFirstLap').checked,
    chaos: $('optChaos').checked,
    voiceAlerts: $('optVoice').checked,
    turnTimerSec: Number($('optTimer').value)
  };
}
$('createBtn').addEventListener('click', () => {
  if (!needName() || entrySent) return;
  gateTraining(() => {
    clearSeat();
    entrySent = true;
    send('create_room', {
      name: myName(), token: selectedToken, clientId: CLIENT_ID, mode: selectedRoomMode,
      authToken: authToken() || undefined,
      settings: createSettings()
    });
  });
});
// ---------------------------------------------------------------------------
// Play to Earn: the paid tables door. One button on the landing opens
// the city ladder exactly as the server holds it (fees, winner and
// house figures per table size). Picking a city creates a paid room;
// the entry is paid inside the lobby, seat by seat, before the game
// can start. While the payment provider is the test one, every figure
// still reads exact and every payment is marked Test mode.
// ---------------------------------------------------------------------------
let paidTableData = null;
// The paid account: an email sign-in token kept on this phone. Paid
// create, join and pay carry it, so the seat, the payment and the
// prize all belong to the account, not the device.
function authToken() { try { return localStorage.getItem('kolopolyAuthToken') || ''; } catch (e) { return ''; } }
function authEmail() { try { return localStorage.getItem('kolopolyAuthEmail') || ''; } catch (e) { return ''; } }
function setAuth(token, email) {
  const before = authToken();
  try {
    if (token) { localStorage.setItem('kolopolyAuthToken', token); localStorage.setItem('kolopolyAuthEmail', email || ''); }
    else { localStorage.removeItem('kolopolyAuthToken'); localStorage.removeItem('kolopolyAuthEmail'); }
  } catch (e) {}
  if (token && before !== token) nudgeSignupCredit();
}
// A fresh sign-in hears about the sign-up credit once: free ₦200 of
// play credit waiting in the profile wallet, one claim per account.
async function nudgeSignupCredit() {
  try {
    const res = await fetch('/api/credit', { headers: { Authorization: 'Bearer ' + authToken() } });
    const data = await res.json().catch(() => null);
    if (data && data.ok) paintHudWallet(data.balanceKobo);
    if (data && data.ok && !data.claimed && data.open) {
      toast('Welcome. You get free ₦200 play credit to claim. Open My profile and tap Claim.', 6000);
    }
  } catch (e) { /* the profile still carries the claim */ }
}
let pendingAuthEmail = '';
function renderPaidAuth() {
  const box = $('paidAuth');
  if (!box) return;
  if (authToken()) {
    box.innerHTML = '<div class="paid-auth"><p class="paid-auth-note">Signed in as ' + esc(authEmail()) + '. Your payments, prizes and results stay on this account.</p></div>';
    return;
  }
  box.innerHTML = '<div class="paid-auth">' +
    '<p class="paid-auth-note">Paid tables need an account, so your money and your record stay yours on any phone. Sign in with your email.</p>' +
    '<div class="paid-auth-row"><input id="paidEmailIn" type="email" inputmode="email" autocomplete="email" placeholder="you@example.com" maxlength="120"><button class="mini-btn gold" id="paidSendCodeBtn" type="button">Send code</button></div>' +
    '<div class="paid-auth-row hidden" id="paidAuthCodeRow"><input id="paidCodeIn" type="text" inputmode="numeric" autocomplete="one-time-code" placeholder="6 digit code" maxlength="6"><button class="mini-btn gold" id="paidVerifyBtn" type="button">Sign in</button></div>' +
    '<p class="paid-auth-msg" id="paidAuthMsg"></p></div>';
  $('paidSendCodeBtn').addEventListener('click', sendAuthCode);
  $('paidVerifyBtn').addEventListener('click', verifyAuthCode);
}
function showAuthFail(msg, btn, text) {
  if (msg) {
    msg.className = 'auth-error';
    msg.setAttribute('role', 'alert');
    msg.innerHTML = window.icon('alert', 16) + '<span>' + esc(text) + '</span>';
  }
  if (btn) { btn.disabled = false; btn.textContent = 'Try again'; }
}
function showAuthBusy(msg, btn) {
  if (msg) { msg.className = 'paid-auth-msg'; msg.removeAttribute('role'); msg.textContent = 'Dey send your code…'; }
  if (btn) btn.disabled = true;
}
function showAuthSent(msg, btn, data) {
  if (msg) {
    msg.className = 'paid-auth-msg';
    msg.removeAttribute('role');
    msg.textContent = 'Code sent. Check your email and enter the 6 digits.' + (data && data.devCode ? ' Test code: ' + data.devCode : '');
  }
  if (btn) { btn.disabled = false; btn.textContent = 'Send code'; }
}
async function sendAuthCode() {
  const email = ($('paidEmailIn').value || '').trim();
  const msg = $('paidAuthMsg');
  const btn = $('paidSendCodeBtn');
  if (!email) { showAuthFail(msg, btn, 'Enter your email first.'); if (btn) btn.textContent = 'Send code'; return; }
  showAuthBusy(msg, btn);
  try {
    const res = await fetch('/api/auth/request', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) });
    const data = await res.json().catch(() => null);
    if (!data || !data.ok) { showAuthFail(msg, btn, (data && data.message) || 'The code no send. Nothing was sent. Try again.'); return; }
    pendingAuthEmail = email;
    $('paidAuthCodeRow').classList.remove('hidden');
    showAuthSent(msg, btn, data);
  } catch (e) { showAuthFail(msg, btn, 'The code no send. Check your connection and try again. Nothing was sent.'); }
}
async function verifyAuthCode() {
  const code = ($('paidCodeIn').value || '').trim();
  const msg = $('paidAuthMsg');
  if (!pendingAuthEmail) { msg.textContent = 'Ask for a code first.'; return; }
  try {
    const res = await fetch('/api/auth/verify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: pendingAuthEmail, code }) });
    const data = await res.json().catch(() => null);
    if (!data || !data.ok) { msg.textContent = (data && data.message) || 'That code no correct.'; return; }
    setAuth(data.token, data.email);
    toast('You don sign in. Welcome.');
    renderPaidAuth();
  } catch (e) { msg.textContent = 'Sign in no go through. Try again.'; }
}
// ---------------------------------------------------------------------------
// The sign-in gate scene. Where the server says signInRequired, the
// game boots here, not on the landing: a full-screen scene with the
// brand, the email field and the code field. A stored token is
// checked against /api/auth/me first; a dead one clears and the
// scene shows. Hosts without the gate never see any of this.
// ---------------------------------------------------------------------------
let gateRequired = false;
let pendingGateEmail = '';
function showSigninScene() {
  showView('view-signin');
  const emailIn = $('gateEmailIn');
  if (emailIn && authEmail() && !emailIn.value) emailIn.value = authEmail();
}
function leaveSigninScene() {
  showView('view-landing');
  renderAccountBar();
  if (window.KPrefreshHudWallet) window.KPrefreshHudWallet();
}
function renderAccountBar() {
  const bar = $('accountBar');
  if (!bar) return;
  if (authToken()) {
    $('accountEmail').textContent = authEmail();
    bar.classList.remove('hidden');
  } else {
    bar.classList.add('hidden');
  }
}
async function sendGateCode() {
  const email = ($('gateEmailIn').value || '').trim();
  const msg = $('gateMsg');
  const btn = $('gateSendBtn');
  if (!email) { showAuthFail(msg, btn, 'Enter your email first.'); if (btn) btn.textContent = 'Send code'; return; }
  showAuthBusy(msg, btn);
  try {
    const res = await fetch('/api/auth/request', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) });
    const data = await res.json().catch(() => null);
    if (!data || !data.ok) { showAuthFail(msg, btn, (data && data.message) || 'The code no send. Nothing was sent. Try again.'); return; }
    pendingGateEmail = email;
    $('gateCodeRow').classList.remove('hidden');
    showAuthSent(msg, btn, data);
    const codeIn = $('gateCodeIn');
    if (codeIn) codeIn.focus();
  } catch (e) { showAuthFail(msg, btn, 'The code no send. Check your connection and try again. Nothing was sent.'); }
}
async function verifyGateCode() {
  const code = ($('gateCodeIn').value || '').trim();
  const msg = $('gateMsg');
  if (!pendingGateEmail) { msg.textContent = 'Ask for a code first.'; return; }
  try {
    const res = await fetch('/api/auth/verify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: pendingGateEmail, code }) });
    const data = await res.json().catch(() => null);
    if (!data || !data.ok) { msg.textContent = (data && data.message) || 'That code no correct.'; return; }
    setAuth(data.token, data.email);
    toast('You don sign in. Welcome.');
    leaveSigninScene();
  } catch (e) { msg.textContent = 'Sign in no go through. Try again.'; }
}
(function wireGate() {
  const sendBtn = $('gateSendBtn');
  if (sendBtn) sendBtn.addEventListener('click', sendGateCode);
  const verifyBtn = $('gateVerifyBtn');
  if (verifyBtn) verifyBtn.addEventListener('click', verifyGateCode);
  const out = $('signOutBtn');
  if (out) out.addEventListener('click', () => {
    setAuth(null);
    clearSeat();
    renderAccountBar();
    if (window.KPrefreshHudWallet) window.KPrefreshHudWallet();
    if (gateRequired) showSigninScene();
    toast('You don sign out.');
  });
})();
(function bootGate() {
  renderAccountBar();
  fetch('/api/competition').then((r) => r.json()).then(async (data) => {
    if (!data || !data.signInRequired) return;
    gateRequired = true;
    if (window.__learnHolding) return;
    if (!authToken()) { showSigninScene(); return; }
    try {
      const res = await fetch('/api/auth/me', { headers: { Authorization: 'Bearer ' + authToken() } });
      if (res.status === 401) { setAuth(null); renderAccountBar(); showSigninScene(); }
    } catch (e) { /* a network hiccup never traps a signed-in player */ }
  }).catch(() => {});
})();
// Real payment: open the Paystack page for my seat. The reference is
// kept on this phone so the return trip can ask the server to verify;
// the seat itself only flips when the server settles, from the
// webhook, this verify, or the sweep.
//
// The pay button can never hang. payOpen holds the button's state so
// a lobby re-render (every server broadcast) keeps it: 'opening' while
// the server asks Paystack (hard 30 s client limit), 'redirect' once
// the checkout URL is in hand (with a tap-through link if the browser
// has not left after a few seconds), and 'error' with the reason and a
// Try again button. The old version read an undeclared `room` global,
// threw before the request left, and left "Opening Paystack…" on the
// button forever.
// Tiny pay cues: a soft tap when the button takes the press, a low
// two-note buzz when the open fails.
function paySfx(kind) {
  try { if (kind === 'tap') sfx.tap(); else if (kind === 'error') sfx.decline(); } catch (e) { /* sound is a garnish */ }
}
let payOpen = null; // { state: 'opening' | 'redirect' | 'error', code, url, message, at }
const PAY_INIT_TIMEOUT_MS = 30000;
function payRender() { if (state && state.status === 'lobby') renderLobby(state); }
function payFail(code, message) {
  payOpen = { state: 'error', code, message, at: Date.now() };
  paySfx('error');
  payRender();
}
async function initializePayment() {
  const r = state;
  if (!r || !r.paid) { payFail(null, 'This paid table no dey again. Go back and open the room.'); return; }
  const code = r.code;
  payOpen = { state: 'opening', code, at: Date.now() };
  payRender();
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = setTimeout(() => { if (ctl) ctl.abort(); }, PAY_INIT_TIMEOUT_MS);
  try {
    const res = await fetch('/api/payments/initialize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken() },
      body: JSON.stringify({ roomCode: code }),
      signal: ctl ? ctl.signal : undefined
    });
    const data = await res.json().catch(() => null);
    if (data && data.ok && data.authorizationUrl) {
      try { sessionStorage.setItem('kolopolyPayRef', data.reference); } catch (e) {}
      payOpen = { state: 'redirect', code, url: data.authorizationUrl, at: Date.now() };
      payRender();
      // If the browser has not left the page after a few seconds (an
      // in-app browser that blocks the jump, a slow phone), the panel
      // shows a plain link to the same checkout.
      setTimeout(() => { if (payOpen && payOpen.state === 'redirect') { payOpen.slow = true; payRender(); } }, 4000);
      window.location.assign(data.authorizationUrl);
      return;
    }
    if (data && data.credited) { payOpen = null; toast('Play credit cover this seat. No Paystack charge.'); payRender(); return; }
    if (data && data.alreadyPaid) { payOpen = null; toast('You don pay your entry already.'); payRender(); return; }
    if (res.status === 401) { payFail(code, 'Your sign-in don expire. Sign in again, then pay.'); return; }
    payFail(code, (data && data.message) || 'Paystack no open this time. Nothing was charged. Try again.');
  } catch (e) {
    payFail(code, e && e.name === 'AbortError'
      ? 'Paystack dey slow to answer. Nothing was charged. Try again.'
      : 'Payment no open. Check your connection and try again. Nothing was charged.');
  } finally {
    clearTimeout(timer);
  }
}
// The return trip from Paystack. Paystack sends the player back to
// /?paid=CODE&trxref=REF&reference=REF; the reference also waits in
// this tab's storage in case the URL lost it. The page asks the server
// to verify (the server asks Paystack; the client's word never counts)
// and shows a game-style confirm card until the answer lands.
let payConfirm = null; // { state, text, ref, url, room }
let payCheckBusy = false;
let payGen = 0;
function dismissPayConfirm() {
  payGen += 1;
  payCheckBusy = false;
  payConfirm = null;
  payOpen = null;
  try { sessionStorage.removeItem('kolopolyPayRef'); } catch (e) {}
  const el = $('payConfirmCard');
  if (el) { el.classList.remove('show'); el.innerHTML = ''; }
}
function payRefOk(ref) { return /^kp[0-9a-z]{6,40}$/.test(ref || ''); }
function readReturnRef() {
  let ref = '';
  try {
    const q = new URLSearchParams(location.search);
    ref = q.get('reference') || q.get('trxref') || '';
    if (q.has('paid') || q.has('reference') || q.has('trxref') || q.has('_kp')) {
      q.delete('paid'); q.delete('reference'); q.delete('trxref'); q.delete('_kp');
      const rest = q.toString();
      history.replaceState(null, '', location.pathname + (rest ? '?' + rest : '') + location.hash);
    }
  } catch (e) {}
  try { ref = ref || sessionStorage.getItem('kolopolyPayRef') || ''; } catch (e) {}
  return payRefOk(ref) ? ref : '';
}
function transferWaitingCopy() {
  const fee = state && state.paid ? fmtN(state.paid.fee) : '₦200';
  return 'Send the ' + fee + ' from your app to the account Paystack showed. It confirms automatically.';
}
function showPayConfirm(stateName, text, extra) {
  extra = extra || {};
  payConfirm = Object.assign({}, payConfirm || {}, { state: stateName, text, room: (state && state.code) || '' }, extra);
  let el = $('payConfirmCard');
  if (!el) {
    el = document.createElement('div');
    el.id = 'payConfirmCard';
    el.className = 'p2e-confirm';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    document.body.appendChild(el);
  }
  const titles = {
    paid: 'Seat paid',
    checking: 'Confirming with Paystack',
    refund: 'Your entry is coming back',
    incomplete: 'Payment not completed',
    waiting: 'Waiting for your transfer',
    failed: 'Payment no land'
  };
  // No spinner. A transfer that is still in flight stays on the waiting
  // card with Check again; the one verify call is not a loop.
  const icon = stateName === 'paid' ? window.icon('check', 22) : window.icon('card', 22);
  const actions = [];
  if (stateName === 'incomplete') {
    actions.push(['payAgain', 'Try again']);
    actions.push(['payOther', 'Choose another way']);
  } else if (stateName === 'waiting') {
    actions.push(['payCheck', payCheckBusy ? 'Checking…' : 'Check again']);
  }
  el.className = 'p2e-confirm show ' + stateName + (actions.length ? ' has-actions' : '');
  el.innerHTML = '<div class="p2e-confirm-row"><div class="p2e-confirm-ico">' + icon + '</div><div class="p2e-confirm-body"><div class="p2e-confirm-title">' +
    esc(titles[stateName] || 'Payment') + '</div><div class="p2e-confirm-text">' + esc(text || '') + '</div></div>' +
    (stateName === 'checking' || actions.length ? '' : '<button class="p2e-confirm-x" type="button" aria-label="Close">' + window.icon('close', 16) + '</button>') +
    '</div>' +
    (actions.length ? '<div class="p2e-confirm-actions">' + actions.map((a) => '<button class="btn gold" type="button" data-pay="' + a[0] + '"' + (a[0] === 'payCheck' && payCheckBusy ? ' disabled' : '') + '>' + esc(a[1]) + '</button>').join('') + '</div>' : '');
  const x = el.querySelector('.p2e-confirm-x');
  if (x) x.addEventListener('click', () => { el.classList.remove('show'); });
  el.querySelectorAll('[data-pay]').forEach((b) => b.addEventListener('click', () => {
    const act = b.getAttribute('data-pay');
    if (act === 'payCheck') { checkPayOnce(payConfirm && payConfirm.ref); return; }
    el.classList.remove('show');
    if (act === 'payOther' && payConfirm && payConfirm.url) { window.location.assign(payConfirm.url); return; }
    initializePayment().catch(() => payFail(state && state.code, 'Payment no open. Try again. Nothing was charged.'));
  }));
  if (stateName === 'paid') setTimeout(() => { if (payConfirm && payConfirm.state === 'paid') el.classList.remove('show'); }, 4500);
}
function gatewayIsTransfer(data) {
  const g = String((data && data.gateway) || '').toLowerCase();
  const ch = String((data && data.channel) || '').toLowerCase();
  if (ch === 'bank_transfer' || ch === 'dedicated_nuban') return true;
  return g === 'pending' || g === 'ongoing' || g === 'processing' || g === 'queued';
}
async function checkPayOnce(ref) {
  if (!payRefOk(ref) || payCheckBusy) return;
  const gen = payGen;
  payCheckBusy = true;
  if (!payConfirm || payConfirm.state === 'checking') showPayConfirm('checking', 'Hold on small. Paystack dey confirm your entry.', { ref });
  else showPayConfirm(payConfirm.state, payConfirm.text, { ref, busy: true });
  const ctl = new AbortController();
  const killer = setTimeout(() => ctl.abort(), 8000);
  let res = null;
  let data = null;
  try {
    res = await fetch('/api/payments/status?reference=' + encodeURIComponent(ref), { cache: 'no-store', signal: ctl.signal });
    data = await res.json().catch(() => null);
  } catch (e) {
    res = null;
  } finally {
    clearTimeout(killer);
    payCheckBusy = false;
  }
  if (gen !== payGen) return;
  if (!res || !data) {
    try { sessionStorage.removeItem('kolopolyPayRef'); } catch (e) {}
    showPayConfirm('incomplete', 'Payment not completed. Nothing was charged.', { ref });
    return;
  }
  if (res.status === 404) {
    try { sessionStorage.removeItem('kolopolyPayRef'); } catch (e) {}
    showPayConfirm('failed', 'This phone no know that payment. If money left your account, the house go see am and return it.', { ref });
    return;
  }
  if (gen !== payGen) return;
  if (data.status === 'paid' && (data.seat === 'refund-due' || data.seat === 'refunded' || data.seat === 'mismatch')) {
    try { sessionStorage.removeItem('kolopolyPayRef'); } catch (e) {}
    showPayConfirm('refund', 'Paystack confirm the money, but that seat no dey again. Your entry is queued to come back to you.', { ref });
    return;
  }
  if (data.status === 'paid') {
    try { sessionStorage.removeItem('kolopolyPayRef'); } catch (e) {}
    showPayConfirm('paid', 'Paystack confirm am. Your seat is paid, wait for the host to start.', { ref });
    try { sfx.coin && sfx.coin(); } catch (e) {}
    return;
  }
  if (data.status === 'failed') {
    try { sessionStorage.removeItem('kolopolyPayRef'); } catch (e) {}
    showPayConfirm('incomplete', 'Payment not completed. Nothing was charged.', { ref, url: data.authorizationUrl || null });
    return;
  }
  // A bank transfer that has not landed stays here, with a button, until
  // the webhook seats the player. Anything else (abandoned OPay, a verify
  // that never answered) is not completed. It does not keep spinning.
  if (data.status === 'pending' && gatewayIsTransfer(data)) {
    showPayConfirm('waiting', transferWaitingCopy(), { ref, url: data.authorizationUrl || null });
    return;
  }
  try { sessionStorage.removeItem('kolopolyPayRef'); } catch (e) {}
  showPayConfirm('incomplete', 'Payment not completed. Nothing was charged.', { ref, url: data.authorizationUrl || null });
}
function pollReturnPayment() {
  const ref = readReturnRef();
  if (!ref) return;
  checkPayOnce(ref);
}
pollReturnPayment();
window.addEventListener('pageshow', (ev) => {
  // Every pageshow is a return to the foreground, persisted or not:
  // prove the socket before the payment-return check below.
  resumeCheck();
  if (!ev.persisted) return;
  const ref = readReturnRef();
  if (ref && (!payConfirm || payConfirm.state === 'checking' || payConfirm.state === 'waiting')) checkPayOnce(ref);
});
// ---------------------------------------------------------------------------
// Winnings: the prize and refund locker for the signed-in account, and
// the bank the prizes go to. The account number is checked against the
// bank by Paystack before it saves; only the bank, the account name and
// the last four digits ever come back to this phone.
// ---------------------------------------------------------------------------
const HOUSE_HOLD_WORDS = ['Queued — house sends it soon', 'warn'];
const CLAIMED_WORDS = ['Claimed — house sends it to your bank soon', 'warn'];
const PAYOUT_WORDS = {
  'awaiting-bank': ['Add your bank', 'warn'],
  ready: ['On the way', 'go'],
  review: ['House dey check', 'warn'],
  sending: ['Sending', 'go'],
  otp: ['Sending', 'go'],
  failed: ['Delayed, house dey retry', 'warn'],
  paid: ['Paid to your bank', 'ok'],
  'paid-manual': ['Paid to your bank', 'ok'],
  'refund-pending': ['Refund on the way', 'go'],
  refunded: ['Refunded', 'ok'],
  'refunded-manual': ['Refunded', 'ok'],
  test: ['Test mode, no money', 'muted']
};
function payoutWords(p, mode) {
  if (p && (p.claimed || p.status === 'claimed')) return CLAIMED_WORDS;
  if (p && p.houseHold) return HOUSE_HOLD_WORDS;
  const useMode = mode || (walletSummary && walletSummary.payoutMode) || 'manual';
  if (useMode !== 'auto' && p && (p.status === 'ready' || p.status === 'failed')) return ['Ready to claim', 'go'];
  return PAYOUT_WORDS[p && p.status] || [p && p.status || '', 'muted'];
}
let payoutBanks = null;
let walletSummary = null;
let walletAskedAt = 0;
function walletOwedKobo(data) {
  return ((data && data.payouts) || []).filter((r) => r.kind === 'prize' && !/^(paid|paid-manual|test)$/.test(r.status)).reduce((t, r) => t + (r.amountKobo || 0), 0);
}
function paintWalletNote() {
  const owed = walletSummary ? walletOwedKobo(walletSummary) : 0;
  const queued = walletSummary ? (walletSummary.payouts || []).filter((r) => r.status === 'ready' || r.status === 'claimed' || r.status === 'sending' || r.status === 'awaiting-bank' || r.status === 'review').length : 0;
  const paidN = walletSummary ? (walletSummary.payouts || []).filter((r) => r.status === 'paid' || r.status === 'paid-manual').length : 0;
  let line = '';
  if (!authToken()) line = 'Sign in, then open Wallet, to see money the house owes you.';
  else if (!walletSummary) line = 'Wallet holds your prize and any entry that comes back.';
  else if (owed > 0) line = fmtN(owed / 100) + ' coming to you' + (queued ? ' · ' + queued + ' queued' : '') + (paidN ? ' · ' + paidN + ' paid' : '') + '.';
  else if (paidN) line = 'Nothing queued. ' + paidN + ' payout' + (paidN === 1 ? '' : 's') + ' already paid to your bank.';
  else line = 'Nothing owed yet. Win a paid table and the prize lands in Wallet.';
  const lobby = $('lobbyWalletNote');
  if (lobby) lobby.textContent = line;
  const end = $('endWalletNote');
  if (end) end.textContent = line;
}
let collectBusy = false;
async function collectPrize(room, btn) {
  if (!btn || collectBusy) return;
  collectBusy = true;
  btn.disabled = true;
  const note = $('endWalletNote');
  btn.textContent = 'Claiming…';
  const finish = (label, message, reopenBank) => {
    btn.textContent = label;
    btn.disabled = false;
    collectBusy = false;
    if (note && message) note.textContent = message;
    if (reopenBank) openWinnings(true);
    kickWallet();
  };
  if (!authToken()) {
    finish('Sign in to collect', 'Sign in with your email, add your bank, then collect. The prize stays queued.');
    openWinnings(false);
    return;
  }
  try {
    const res = await fetch('/api/payouts/collect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken() },
      body: JSON.stringify({ roomCode: room.code || '', gameKey: (room.prize && room.prize.gameKey) || room.paidGameKey || '' })
    });
    const data = await res.json().catch(() => null);
    if (!data) { finish('Try again', 'The house did not answer. Your prize is still queued.'); return; }
    if (data.error === 'bank') { finish('Add your bank', data.message || 'Add your bank, then collect again.'); return; }
    if (data.claimed || data.status === 'claimed' || (data.payout && (data.payout.claimed || data.payout.status === 'claimed'))) {
      finish(CLAIMED_WORDS[0], data.message || CLAIMED_WORDS[0]);
      return;
    }
    if (data.houseHold || (data.payout && data.payout.houseHold)) {
      finish(HOUSE_HOLD_WORDS[0], data.message || HOUSE_HOLD_WORDS[0]);
      return;
    }
    if (data.ok && (data.status === 'paid' || data.status === 'paid-manual')) { finish(data.already ? 'Already paid' : 'Paid to your bank', data.message || 'Paid to your bank.'); return; }
    if (data.ok) { finish(data.already ? 'Already on the way' : 'On the way', data.message || 'On the way to your bank. It will not be sent twice.'); return; }
    finish('Collect failed', data.message || 'The house could not send it. Try again.');
  } catch (e) {
    finish('Try again', 'The house did not answer. Your prize is still queued.');
  }
}
function kickWallet() {
  if (!authToken()) { paintWalletNote(); return; }
  if (Date.now() - walletAskedAt < 12000 && walletSummary) { paintWalletNote(); return; }
  walletAskedAt = Date.now();
  fetch('/api/payouts/mine', { headers: { Authorization: 'Bearer ' + authToken() } })
    .then((r) => r.json())
    .then((data) => { if (data && data.ok) { walletSummary = data; paintWalletNote(); } })
    .catch(() => {});
}
async function openWinnings(focusBank) {
  const sheet = $('paidSheet');
  sheet.innerHTML = '<div class="grab"></div><h3 class="title">' + window.icon('crown', 18) + ' Wallet</h3>' +
    '<p class="caption">This is where a prize or a refund comes back. Add your bank and the house sends the money. Queued means it is waiting. Paid means it has landed.</p>' +
    '<div id="winBody" class="p2e-win"><p class="caption">Loading your locker…</p></div>' +
    '<div class="btnrow"><button class="btn ghost" data-close="1">Close</button></div>';
  $('paidScrim').classList.add('show');
  wireSheetButtons(sheet, myId);
  if (!authToken()) { $('winBody').innerHTML = '<p class="caption">Sign in with your email to see your winnings.</p>'; return; }
  let data = null;
  try {
    const res = await fetch('/api/payouts/mine', { headers: { Authorization: 'Bearer ' + authToken() } });
    data = await res.json().catch(() => null);
  } catch (e) { data = null; }
  const box = $('winBody');
  if (!box) return;
  if (!data || !data.ok) { box.innerHTML = '<p class="caption">Your locker no load. Check your connection and try again.</p>'; return; }
  const rows = data.payouts || [];
  const owedKobo = rows.filter((r) => r.kind === 'prize' && !/^(paid|paid-manual|test)$/.test(r.status)).reduce((t, r) => t + r.amountKobo, 0);
  const paidKobo = rows.filter((r) => r.kind === 'prize' && /^(paid|paid-manual)$/.test(r.status)).reduce((t, r) => t + r.amountKobo, 0);
  let html = '<div class="p2e-tally"><div><span class="p2e-tally-k">Coming to you</span><span class="p2e-tally-v">' + fmtN(owedKobo / 100) + '</span></div>' +
    '<div><span class="p2e-tally-k">Paid out</span><span class="p2e-tally-v">' + fmtN(paidKobo / 100) + '</span></div></div>';
  html += '<div class="p2e-bank" id="winBank"></div>';
  html += rows.length
    ? '<ul class="p2e-list">' + rows.map((r) => {
      const w = payoutWords(r);
      return '<li class="p2e-row"><div class="p2e-row-main"><div class="p2e-row-title">' + (r.kind === 'prize' ? 'Prize · table ' : 'Entry back · table ') + esc(r.roomCode) + '</div>' +
        '<div class="p2e-row-sub">' + new Date(r.createdAt).toLocaleDateString() + '</div></div>' +
        '<div class="p2e-row-side"><div class="p2e-row-amt">' + fmtN(r.amount) + '</div><span class="p2e-chip ' + w[1] + '">' + esc(w[0]) + '</span></div></li>';
    }).join('') + '</ul>'
    : '<p class="caption">No winnings yet. Win a paid table and your prize lands here.</p>';
  box.innerHTML = html;
  renderBankBlock(data, !!focusBank);
}
function renderBankBlock(data, open) {
  const el = $('winBank');
  if (!el) return;
  if (!data.payoutsReady) { el.innerHTML = '<p class="caption">Bank payouts never open yet. The house go pay you by hand.</p>'; return; }
  if (data.bank && !open) {
    el.innerHTML = '<div class="p2e-bank-card"><div class="p2e-bank-ico">' + window.icon('card', 18) + '</div><div class="p2e-bank-main"><div class="p2e-bank-name">' + esc(data.bank.accountName) + '</div>' +
      '<div class="p2e-bank-sub">' + esc(data.bank.bankName) + ' · ••••' + esc(data.bank.last4) + '</div></div>' +
      '<button class="mini-btn" id="bankChange" type="button">Change</button></div>';
    $('bankChange').addEventListener('click', () => renderBankBlock(data, true));
    return;
  }
  el.innerHTML = '<div class="p2e-form"><div class="p2e-form-title">Where your prize go land</div>' +
    '<label class="p2e-label" for="bankSel">Bank</label><select id="bankSel" class="p2e-input"><option value="">Loading banks…</option></select>' +
    '<label class="p2e-label" for="acctIn">Account number</label><input id="acctIn" class="p2e-input" type="text" inputmode="numeric" autocomplete="off" maxlength="10" placeholder="10 digits">' +
    '<button class="btn gold block" id="bankSave" type="button">Check and save</button>' +
    '<p class="p2e-msg" id="bankMsg"></p></div>';
  const sel = $('bankSel');
  const fill = (banks) => {
    sel.innerHTML = '<option value="">Pick your bank</option>' + banks.map((b) => '<option value="' + esc(b.code) + '">' + esc(b.name) + '</option>').join('');
  };
  if (payoutBanks) fill(payoutBanks);
  else {
    fetch('/api/payouts/banks', { headers: { Authorization: 'Bearer ' + authToken() } }).then((r) => r.json()).then((d) => {
      if (d && d.ok) { payoutBanks = d.banks; fill(d.banks); } else sel.innerHTML = '<option value="">Bank list no load</option>';
    }).catch(() => { sel.innerHTML = '<option value="">Bank list no load</option>'; });
  }
  const acct = $('acctIn');
  acct.addEventListener('input', () => { acct.value = acct.value.replace(/\D/g, '').slice(0, 10); });
  $('bankSave').addEventListener('click', async () => {
    const msg = $('bankMsg');
    const btn = $('bankSave');
    if (!sel.value) { msg.textContent = 'Pick your bank first.'; return; }
    if (!/^\d{10}$/.test(acct.value)) { msg.textContent = 'Account number na 10 digits.'; return; }
    btn.disabled = true; btn.textContent = 'Checking with your bank…'; msg.textContent = '';
    try {
      const res = await fetch('/api/payouts/bank', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken() }, body: JSON.stringify({ bankCode: sel.value, accountNumber: acct.value }) });
      const d = await res.json().catch(() => null);
      if (d && d.ok) { toast('Bank saved: ' + d.bank.accountName + '. Your prize go land there.'); openWinnings(false); return; }
      msg.textContent = (d && d.message) || 'The bank no save. Try again.';
    } catch (e) { msg.textContent = 'The bank no save. Check your connection and try again.'; }
    btn.disabled = false; btn.textContent = 'Check and save';
  });
}
function openPaidTables() {
  const sheet = $('paidSheet');
  sheet.innerHTML = '<div class="grab"></div><h3 class="title">' + window.icon('card', 18) + ' Play to Earn</h3>' +
    '<p class="caption" style="margin-top:4px;">Paid tables. Everybody pays the entry before the game starts. Winner takes the winner share, house keeps the rest. If the game no start, your entry comes back.</p>' +
    '<p class="caption" id="paidLoad" style="margin-top:8px;">Loading the tables…</p>' +
    '<div id="paidAuth"></div>' +
    '<div id="paidCities"></div>' +
    '<div class="btnrow"><button class="btn" id="paidWinBtn" type="button">' + window.icon('crown', 16) + ' My winnings</button><button class="btn ghost" data-close="1">Close</button></div>';
  $('paidScrim').classList.add('show');
  $('paidWinBtn').addEventListener('click', () => {
    if (!authToken()) { toast('Sign in with your email first.'); return; }
    openWinnings(false);
  });
  renderPaidAuth();
  wireSheetButtons(sheet, myId);
  fetch('/api/competition').then((r) => r.json()).then((data) => {
    paidTableData = data;
    renderPaidTables();
  }).catch(() => {
    const el = $('paidLoad');
    if (el) el.textContent = 'The tables no load. Check your connection and try again.';
  });
}
function renderPaidTables() {
  const box = $('paidCities');
  const load = $('paidLoad');
  if (!box || !paidTableData || !Array.isArray(paidTableData.table)) return;
  if (load) load.textContent = paidTableData.testMode
    ? 'Test mode: payments confirm on this phone, no real money moves.'
    : paidTableData.mode === 'redirect'
      ? 'Payments run through Paystack. You pay on the Paystack page; your seat confirms when Paystack confirm.'
      : 'Payments never set up yet. You fit look the tables, but nobody fit pay until the house finish the setup.';
  box.innerHTML = paidTableData.table.map((row) =>
    '<div class="paid-city' + (row.open ? '' : ' locked') + '">' +
      '<div class="paid-city-head"><div><div class="paid-city-name">' + esc(row.city) + (row.flagship ? ' <span class="paid-flag">Flagship</span>' : '') + (row.open ? '' : ' <span class="paid-flag">Coming soon</span>') + '</div>' +
      '<div class="caption">' + esc(row.venue) + '</div></div>' +
      '<div class="paid-fee">' + fmtN(row.fee) + '<span class="paid-fee-k">entry</span></div></div>' +
      '<div class="paid-sizes">' + row.sizes.map((s) =>
        '<div class="paid-size"><span>' + s.players + ' players</span><span>Pot ' + fmtN(s.pot) + '</span><span>Winner ' + fmtN(s.winner) + '</span><span>House ' + fmtN(s.house) + '</span></div>').join('') +
      '</div>' +
      (row.open
        ? '<button class="btn gold block" data-paid-city="' + esc(row.id) + '">Play at ' + esc(row.city) + ' · ' + fmtN(row.fee) + '</button>'
        : '<p class="caption center">This table never open yet.</p>') +
    '</div>').join('');
  box.querySelectorAll('[data-paid-city]').forEach((b) => b.addEventListener('click', () => {
    if (!needName() || entrySent) return;
    if (paidTableData.accountRequired && !authToken()) {
      toast('Sign in with your email first, then pick your table.');
      const emailIn = $('paidEmailIn');
      if (emailIn) emailIn.focus();
      return;
    }
    clearSeat();
    entrySent = true;
    $('paidScrim').classList.remove('show');
    send('create_room', {
      name: myName(), token: selectedToken, clientId: CLIENT_ID, mode: 'online',
      cityId: b.dataset.paidCity,
      authToken: authToken() || undefined,
      settings: createSettings()
    });
  }));
}
$('playToEarnBtn').addEventListener('click', () => { if (!entrySent) gateTraining(() => openPaidTables()); });
$('quickBtn').addEventListener('click', () => {
  if (!needName() || entrySent) return;
  gateTraining(() => {
    clearSeat();
    entrySent = true;
    send('quick_join', { name: myName(), token: selectedToken, clientId: CLIENT_ID, gameMode: selectedGameMode, authToken: authToken() || undefined });
  });
});
let joinSentFor = null;
function tryJoin(code) {
  code = (code || '').trim().toUpperCase();
  if (code.length !== 4 || !needName()) return;
  if (entrySent && joinSentFor === code) return;
  clearSeat();
  entrySent = true;
  joinSentFor = code;
  send('join_room', { code, name: myName(), token: selectedToken, clientId: CLIENT_ID, authToken: authToken() || undefined });
}
$('joinBtn').addEventListener('click', () => tryJoin($('codeIn').value));
$('codeIn').addEventListener('input', () => { if ($('codeIn').value.trim().length === 4) tryJoin($('codeIn').value); });

const inviteCode = inviteCodeFromLocation();
function tokenArtFor(id) {
  const t = window.KP_DATA.TOKENS.find((x) => x.id === id) || window.KP_DATA.TOKENS[0];
  return window.tokenArt(t.id, 40);
}
// Top bar account chip: token art, player name, streak when the shelf
// reports one. One tap opens the name and token editing (the join form).
let chipStreak = 0;
function paintAccountChip(v2) {
  const chip = $('accountChip');
  if (!chip) return;
  if (v2 && v2.streak && typeof v2.streak.week === 'number') chipStreak = v2.streak.week;
  const landing = $('view-landing');
  const onLanding = !!(landing && landing.classList.contains('active'));
  const wrap = $('hudPlayer');
  if (!onLanding) {
    chip.classList.add('hidden');
    if (wrap) wrap.classList.add('hidden');
    const claim = $('hudClaim');
    if (claim) claim.classList.add('hidden');
    const wallet = $('hudWallet');
    if (wallet) wallet.classList.add('hidden');
    return;
  }
  const name = rememberedName() || (($('nameIn') && $('nameIn').value.trim()) || '');
  const signedIn = !!authToken();
  // Streak yields its slot to the wallet chip when a signed-in balance is showing.
  const showStreak = chipStreak > 0 && !signedIn;
  chip.innerHTML =
    '<span class="chip-token">' + tokenArtFor(selectedToken) + '</span>' +
    '<span class="chip-name">' + esc(name || 'New player') + '</span>' +
    (showStreak ? '<span class="chip-streak">' + chipStreak + 'd streak</span>' : '');
  chip.classList.remove('hidden');
  if (wrap) wrap.classList.remove('hidden');
}

// Landing header wallet: the same play-credit figure as My profile.
// Hidden for signed-out or guest states. Live-updates after claims,
// spins, games and the sign-up credit, with a short count-up and coin
// pop when the amount changes (skipped under reduced motion).
const HUD_COIN_SVG = '<svg class="hud-wallet-coin" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="#FFD34D" stroke="#101010" stroke-width="2.4"/><circle cx="12" cy="12" r="6.2" fill="none" stroke="#101010" stroke-width="1.7"/><path d="M12 7.2 V16.8 M9.4 9.2 Q12 8.2 14.6 9.2 M9.4 14.8 Q12 15.8 14.6 14.8" fill="none" stroke="#101010" stroke-width="1.6" stroke-linecap="round"/></svg>';
let hudWalletKobo = null;
let hudWalletTimer = 0;
function formatPlayCredit(kobo) {
  return fmtN(Math.round((Number(kobo) || 0) / 100));
}
function spawnWalletCoins(el) {
  try {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  } catch (e) { return; }
  if (!el || !el.getBoundingClientRect) return;
  const r = el.getBoundingClientRect();
  for (let i = 0; i < 4; i++) {
    const n = document.createElement('div');
    n.className = 'hud-coin-burst';
    n.innerHTML = HUD_COIN_SVG;
    const dx = (8 + Math.random() * 28) * (i % 2 ? 1 : -1);
    const dy = -18 - Math.random() * 22;
    n.style.left = (r.left + r.width / 2 - 7) + 'px';
    n.style.top = (r.top + 4) + 'px';
    n.style.setProperty('--dx', dx + 'px');
    n.style.setProperty('--dy', dy + 'px');
    document.body.appendChild(n);
    setTimeout(() => n.remove(), 750);
  }
}
function paintHudWallet(kobo) {
  const el = $('hudWallet');
  if (!el) return;
  const landing = $('view-landing');
  const onLanding = !!(landing && landing.classList.contains('active'));
  const signedIn = !!authToken();
  if (!onLanding || !signedIn) {
    el.classList.add('hidden');
    if (!signedIn) hudWalletKobo = null;
    return;
  }
  const next = Math.round(Number(kobo) || 0);
  const prev = hudWalletKobo;
  if (!el.querySelector('.hud-wallet-amt')) {
    el.innerHTML = HUD_COIN_SVG + '<span class="hud-wallet-amt">' + formatPlayCredit(next) + '</span>';
  }
  const amt = el.querySelector('.hud-wallet-amt');
  el.classList.remove('hidden');
  el.setAttribute('aria-label', 'Play credit ' + formatPlayCredit(next));
  let reduce = false;
  try { reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { reduce = false; }
  if (hudWalletTimer) { cancelAnimationFrame(hudWalletTimer); hudWalletTimer = 0; }
  if (prev == null || prev === next || reduce) {
    amt.textContent = formatPlayCredit(next);
  } else {
    el.classList.remove('hud-wallet-pop');
    void el.offsetWidth;
    el.classList.add('hud-wallet-pop');
    if (next > prev) spawnWalletCoins(el);
    const dur = 700;
    const t0 = performance.now();
    const tick = (now) => {
      const k = Math.max(0, Math.min(1, (now - t0) / dur));
      const eased = 1 - Math.pow(1 - k, 3);
      amt.textContent = formatPlayCredit(Math.round(prev + (next - prev) * eased));
      if (k < 1) hudWalletTimer = requestAnimationFrame(tick);
      else {
        hudWalletTimer = 0;
        amt.textContent = formatPlayCredit(next);
        el.classList.remove('hud-wallet-pop');
      }
    };
    hudWalletTimer = requestAnimationFrame(tick);
  }
  hudWalletKobo = next;
}
async function refreshHudWallet() {
  if (!authToken()) { paintHudWallet(null); return; }
  try {
    const res = await fetch('/api/credit', { headers: { Authorization: 'Bearer ' + authToken() } });
    const data = await res.json().catch(() => null);
    if (data && data.ok) paintHudWallet(data.balanceKobo);
  } catch (e) { /* the chip can wait for the next open */ }
}
window.KPrefreshHudWallet = refreshHudWallet;
window.KPpaintHudWallet = paintHudWallet;

window.KPpaintAccountChip = paintAccountChip;
function revealForm(focusId) {
  $('joinCard').classList.remove('hidden');
  $('welcomeCard').classList.add('hidden');
  if (focusId === 'codeIn') {
    $('joinRow').classList.remove('hidden');
    $('joinToggleBtn').setAttribute('aria-expanded', 'true');
  }
  paintAccountChip();
  if (window.KPRetention) window.KPRetention.placeMarket();
  if (focusId) { const el = $(focusId); if (el) el.focus(); }
}
// A remembered player acts first. The name sits once beside the token.
// Editing is one tap away, never a fresh form by default.
(function setupWelcome() {
  const name = rememberedName();
  if (!name || inviteCode) return;
  $('welcomeTitle').textContent = name;
  $('welcomeToken').innerHTML = tokenArtFor(selectedToken);
  $('welcomeSub').textContent = '';
  $('welcomeCard').classList.remove('hidden');
  $('joinCard').classList.add('hidden');
  $('welcomeCreate').addEventListener('click', () => { $('nameIn').value = name; $('createBtn').click(); });
  $('welcomeQuick').addEventListener('click', () => { $('nameIn').value = name; $('quickBtn').click(); });
  $('welcomeEarn').addEventListener('click', () => { $('nameIn').value = name; $('playToEarnBtn').click(); });
  $('welcomeJoinCode').addEventListener('click', () => revealForm('codeIn'));
  $('welcomeChange').addEventListener('click', () => revealForm('nameIn'));
})();
paintAccountChip();
// Invite link: one compact prompt, one tap into the lobby.
let inviteInfo = null;
if (inviteCode) {
  const code = inviteCode.trim().toUpperCase().slice(0, 4);
  $('codeIn').value = code;
  $('joinRow').classList.remove('hidden');
  $('joinToggleBtn').setAttribute('aria-expanded', 'true');
  $('inviteBanner').classList.add('show');
  const name = rememberedName();
  $('inviteTitle').textContent = 'You were invited to room ' + code;
  $('inviteToken').innerHTML = tokenArtFor(selectedToken);
  if (name) {
    $('joinCard').classList.add('hidden');
    $('inviteAs').textContent = 'Join as ' + name;
  } else {
    $('inviteAs').textContent = 'Type your name below, then join.';
  }
  $('inviteMeta').textContent = 'Checking the room...';
  history.replaceState(null, '', /^\/room\/[A-Za-z]{4}\/?$/.test(location.pathname) ? '/' : location.pathname);
  fetch('/api/room/' + code + '?clientId=' + encodeURIComponent(CLIENT_ID || '')).then((r) => r.json()).then((info) => {
    inviteInfo = info;
    if (!info.exists) {
      $('inviteTitle').textContent = 'That room don close.';
      $('inviteMeta').textContent = 'The link don expire, or the game don finish.';
      $('inviteJoinBtn').textContent = 'Start fresh instead';
      return;
    }
    $('inviteTitle').textContent = (info.hostName ? info.hostName + "'s room" : 'Room ' + code) + ' · ' + code;
    $('inviteMeta').textContent = info.players + (info.players === 1 ? ' player' : ' players') + ' inside · ' + (info.status === 'lobby' ? 'waiting in the lobby' : 'game don start: watch, or reclaim your seat if you been dey inside');
    if (info.full) {
      $('inviteMeta').textContent = 'That room don full: 6 players dey inside.';
      $('inviteJoinBtn').textContent = 'Start fresh instead';
      return;
    }
    // Lesson 3: this device already holds a seat in the room. Say so on the
    // prompt, with the seat's own name, instead of silently joining under a
    // second identity. Joining reclaims that seat; a different name is a
    // Change away and applies from the next game.
    const seat = info.yourSeat;
    if (seat && (!name || seat.name !== name || seat.token !== selectedToken)) {
      const tokName = (window.KP_DATA.TOKENS.find((t) => t.id === seat.token) || {}).name || seat.token;
      $('inviteAs').textContent = 'You get one seat here as ' + seat.name;
      $('inviteToken').innerHTML = tokenArtFor(seat.token);
      $('inviteMeta').textContent = info.players + (info.players === 1 ? ' player' : ' players') + ' inside · your seat dey here as ' + seat.name + ' (' + tokName + '). Join to reclaim am. Another name? Tap Change: the new name go start from your next game.';
      $('inviteJoinBtn').textContent = 'Join as ' + seat.name;
    }
  }).catch(() => { $('inviteMeta').textContent = 'Room ' + code + '. Join when you ready.'; });
  $('inviteJoinBtn').addEventListener('click', () => {
    if (inviteInfo && (!inviteInfo.exists || inviteInfo.full)) { location.href = location.pathname; return; }
    const seatName = inviteInfo && inviteInfo.yourSeat ? inviteInfo.yourSeat.name : null;
    const joinName = name || seatName;
    if (!joinName) { revealForm('nameIn'); return; }
    if (entrySent) return;
    clearSeat();
    entrySent = true;
    joinSentFor = code;
    send('join_room', { code, name: joinName, token: selectedToken, clientId: CLIENT_ID, authToken: authToken() || undefined });
  });
  $('inviteChangeBtn').addEventListener('click', () => revealForm('nameIn'));
}

// ---------------------------------------------------------------------------
// State rendering
// ---------------------------------------------------------------------------
function showView(id) {
  for (const v of ['view-signin', 'view-landing', 'view-lobby', 'view-game']) $(v).classList.toggle('active', v === id);
  document.body.classList.toggle('in-game', id === 'view-game');
  document.body.classList.toggle('on-landing', id === 'view-landing');
  if (id !== 'view-game' && window.KPLearn) window.KPLearn.hide(true);
  paintAccountChip();
  if (id === 'view-landing' && window.KPrefreshHudWallet) window.KPrefreshHudWallet();
  if (id === 'view-game' && window.KPShell) window.KPShell.refresh('enter');
}
function focusPlayer() {
  if (!state) return null;
  if (state.mode === 'pass') return state.players.find((p) => p.id === state.turnPlayerId) || state.players[0];
  return state.players.find((p) => p.id === myId) || null;
}
function actingId() {
  if (!state) return null;
  if (state.mode === 'pass') return state.turnPlayerId;
  return myId;
}
function sendAs(type, obj) {
  const o = Object.assign({}, obj || {});
  if (state && state.mode === 'pass') o.as = o.as != null ? o.as : actingId();
  send(type, o);
}
function byId(id) { return state ? state.players.find((p) => p.id === id) : null; }

function freshPractice(kind) {
  const k = kind === 'free' ? 'free' : 'intro';
  trainingHome = false;
  leftPracticeCode = null;
  pendingLessonKind = k;
  lessonIntent = null;
  rejoinPending = false;
  entrySent = false;
  sessionLive = false;
  try { sessionStorage.removeItem('kolopolyRoomGone'); } catch (e) { /* private */ }
  hideConnBanner();
  const named = ($('nameIn') && $('nameIn').value.trim()) || rememberedName() || 'Learner';
  try { localStorage.setItem('kolopolyName', named); } catch (e) { /* private */ }
  showView('view-game');
  send('create_room', {
    name: named, token: selectedToken, mode: 'online', practice: k === 'free' ? 'free' : true, clientId: CLIENT_ID,
    settings: { gameMode: 'classic', timed: false, turnTimerSec: 0 }
  });
}
function onState(room) {
  if (trainingHome) return;
  if (leftPracticeCode && room && room.code === leftPracticeCode) return;
  if (leftPracticeCode && room && room.code !== leftPracticeCode) leftPracticeCode = null;
  if (room && room.practice && (room.practice.kind === 'intro' || room.practice.kind === 'free')) {
    pendingLessonKind = room.practice.kind;
    saveSeat();
  }
  const prev = state;
  state = room;
  hideConnBanner();
  if (room.status === 'playing') { unlockAudio(); syncWakeLock(room); }
  else releaseWakeLock();
  // End hang fix: drop the persisted seat so a refresh returns to landing
  // instead of rejoining into the result card forever. Keep the live
  // session so Play again and Leave still work on this tab.
  if (room.status === 'ended') {
    try { sessionStorage.removeItem('kolopolySeat'); } catch (e) { }
  }
  const meNow = room.players.find((p) => p.id === myId);
  if (meNow && meNow.token) { try { localStorage.setItem('kolopolyToken', meNow.token); } catch (e) { } }
  // A transfer can land while this phone is sitting on the waiting card.
  // The webhook seats the player and the room broadcast is the witness.
  if (payConfirm && payConfirm.room && room.code && payConfirm.room !== room.code) dismissPayConfirm();
  if (meNow && meNow.paidSeat && payConfirm && (payConfirm.state === 'waiting' || payConfirm.state === 'checking' || payConfirm.state === 'incomplete')) {
    try { sessionStorage.removeItem('kolopolyPayRef'); } catch (e) {}
    showPayConfirm('paid', 'Paystack confirm am. Your seat is paid, wait for the host to start.', { ref: payConfirm.ref });
    try { sfx.coin && sfx.coin(); } catch (e) {}
  }
  if (prev && prev.auction && !room.auction && room.status === 'playing') { logSfx('gavel', null, 'state'); sfx.gavel(); }
  // KP14: a fresh high bid ticks softly; the turn arriving at THIS seat
  // gets the two-note rise. Both are render beats of this state push.
  if (prev && prev.auction && room.auction && room.auction.highBid !== prev.auction.highBid) { logSfx('auctionTick', null, 'state'); sfx.auctionTick(); }
  if (prev && room.status === 'playing' && prev.turnPlayerId !== room.turnPlayerId && room.turnPlayerId) { logSfx('turnRise', null, 'turnRender'); sfx.turnRise(); }
  if (!prev || prev.status !== room.status) {
    if (room.status === 'lobby') showView('view-lobby');
    else if (room.status === 'countdown' || room.status === 'playing' || room.status === 'ended') {
      showView('view-game');
      if (room.status === 'countdown' && countdownDoneFor !== room.code + ':' + (room.startedKey || '')) {
        countdownDoneFor = room.code + ':' + (room.startedKey || '');
        runCountdown();
      }
    }
  }
  updateRoomChip(room);
  // Lesson 10: which game am I in, always on screen.
  const mp = $('modePill');
  if (room.code) {
    mp.classList.remove('hidden');
    mp.classList.add('mode-live');
    // The pill names the room's mode from its settings, which exist
    // from the lobby on. room.inf only exists once an Inflation game
    // has started, so keying the label off it called every Inflation
    // lobby "Classic" until the first roll.
    const isInf = !!(room.settings && room.settings.gameMode === 'inflation');
    const face = room.inf ? phaseFace(room.inf.phaseName) : '';
    mp.textContent = isInf ? 'Inflation' : 'Classic';
    const full = isInf
      ? (room.inf ? ('Inflation, ' + face) : 'Inflation')
      : (room.settings.timed ? 'Classic clock' : 'Classic, untimed');
    mp.title = full;
    mp.setAttribute('aria-label', full);
  } else mp.classList.add('hidden');
  syncLessonAlerts(room, prev);
  processFeed(room, prev);
  lessonDropAlerts = false;
  processPositions(room);
  funMoments(room, prev);
  showRoomEmote(room);
  showPayback(room);
  if (prev && window.KPBigDaddy && !spectator) {
    const viewer = room.mode === 'pass' ? actingId() : myId;
    const beat = window.KPBigDaddy.detect(prev, room, viewer);
    if (beat) window.KPBigDaddy.show(beat, { phase: room.inf ? room.inf.phase : 1, actorId: viewer });
    if (window.KPBigDaddy.follow) window.KPBigDaddy.follow(room, viewer);
  }
  renderOwambe(room);
  musicWanted = room.status === 'playing' || room.status === 'countdown';
  syncMusic();
  if (room.status === 'lobby') renderLobby(room);
  else { lastLobbyCode = null; lastLobbySeatIds = null; }
  if (room.status === 'playing' || room.status === 'ended' || room.status === 'countdown') renderGame(room);
  if (room.status === 'ended') renderEnd(room);
  prevStatus = room.status;
}

const PHASE_FACE = {
  'Settling': 'Calm market',
  'Inflation': 'Rent don rise',
  'Sapa': 'Sapa dey',
  'Sudden Death': 'Last round',
  'Standard': 'Calm market',
  'Squeeze': 'Rent don rise',
  'Heat': 'Market dey hot',
  'Crunch': 'Money dey tight',
  'Crisis': 'Sapa dey',
  'Meltdown': 'Fire for market',
  'Final Reckoning': 'Last round'
};
function phaseFace(name) { return PHASE_FACE[name] || name || ''; }
// ---------------------------------------------------------------------------
// Inflation, seven phases (docs/INFLATION-7.md is the contract). Client
// mirrors of the phase table for the strip, the horns and the warnings.
// The server stays the authority: salary and index are read from
// state.inf, these tables only name phases and word the rent formula.
// ---------------------------------------------------------------------------
const INF7_NAMES = ['Standard', 'Squeeze', 'Heat', 'Crunch', 'Crisis', 'Meltdown', 'Final Reckoning'];
const INF7_WATER = [50, 70, 100, 140, 250, 500, 1000];
const INF7_SALARIES = [200000, 140000, 100000, 70000, 40000, 20000, 10000];
const INF7_FORMULA = {
  1: 'printed rent only, no multiplier',
  2: 'printed rent x the lower die',
  3: 'printed rent x the higher die',
  4: 'printed rent x the two dice added together',
  5: 'printed rent x the dice sum x the lower die',
  6: 'printed rent x the dice sum x the higher die',
  7: 'printed rent x the dice sum x the dice sum again'
};
function infFormulaWords(phase) { return INF7_FORMULA[phase] || INF7_FORMULA[1]; }
function infMultFor(phase, d1, d2) {
  const lo = Math.min(d1, d2), hi = Math.max(d1, d2), sum = d1 + d2;
  switch (phase) {
    case 2: return lo;
    case 3: return hi;
    case 4: return sum;
    case 5: return sum * lo;
    case 6: return sum * hi;
    case 7: return sum * sum;
    default: return 1;
  }
}
// One worked example on the same dice every horn uses (printed rent
// 10,000, roll 3 + 4), so the table learns the shape once.
function infExampleLine(phase) {
  const name = INF7_NAMES[phase - 1] || '';
  const mult = infMultFor(phase, 3, 4);
  const verbs = {
    2: 'take the lower die (3)',
    3: 'take the higher die (4)',
    4: 'add the two dice (7)',
    5: 'add the dice (7), then x the lower die (3)',
    6: 'add the dice (7), then x the higher die (4)',
    7: 'add the dice (7), then x the sum again (7)'
  };
  return 'Example: rent ' + fmtN(10000) + ', roll 3 + 4: ' + name + ' ' + (verbs[phase] || '') + ', x' + mult + ', so ' + fmtN(10000 * mult) + '.';
}
// The strip's full line: phase, time left, next phase, formula. Rides
// the strip's title and accessible name; the visible line stays slim.
function infStripLine(room) {
  const inf = room.inf;
  if (!inf) return '';
  const name = inf.phaseName || INF7_NAMES[inf.phase - 1] || '';
  let left = '';
  const end = inf.phaseEndsAt || inf.hornAt;
  if (end) {
    const s = Math.max(0, Math.floor((end - Date.now()) / 1000));
    left = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0') + ' left. ';
  }
  const next = inf.phase < 7 ? ('Next: ' + (inf.nextPhaseName || INF7_NAMES[inf.phase]) + '. ') : 'Last phase. ';
  return name + '. ' + left + next + 'Rent: ' + infFormulaWords(inf.phase) + '. Salary ' + fmtN(inf.salary) + '.';
}
function cueBoard(e, focusIds) {
  const mine = e.playerId != null && focusIds.includes(e.playerId);
  const t = e.text || '';
  if (e.kind === 'deed' && e.amount != null) { logSfx('buy', null, 'feed'); sfx.buy(); return; }
  if (e.kind === 'card') {
    if (window.KP3D && window.KP3D.active) return;
    if (/Wahala/.test(t)) { logSfx('cardWahala', null, 'feed'); sfx.cardWahala(); }
    else { logSfx('cardFamily', null, 'feed'); sfx.cardFamily(); }
    return;
  }
  if (e.kind === 'kirikiri') {
    if (!(window.KP3D && window.KP3D.active)) { logSfx('siren', null, 'feed'); sfx.siren(); sfx.clang(0.35); }
    return;
  }
  if (e.kind === 'timeout') { logSfx('timeout', null, 'feed'); sfx.timeout(); return; }
  if (e.kind === 'auction') { logSfx('decline', null, 'feed'); sfx.decline(); return; }
  if (e.kind === 'jackpot' || e.kind === 'gameEnd') return;
  if (/mortgag|C of O don enter/i.test(t)) { logSfx('stamp', null, 'feed'); sfx.stamp(); }
  if (e.kind === 'debit' && /FIRS|Income Tax|tax/i.test(t)) { logSfx('tax', null, 'feed'); sfx.tax(); }
  if ((e.kind === 'credit' || e.kind === 'debit') && !mine) {
    logSfx(e.kind, null, 'feed');
    if (e.kind === 'credit') sfx.credit(e.amount || 10000, 480);
    else sfx.debit();
  }
}
function processFeed(room, prev) {
  const feed = room.feed || [];
  if (!feedPrimed) {
    lastFeedSeq = feed.length ? feed[feed.length - 1].seq : 0;
    feedPrimed = true;
    if (room.lastCard) lastCardSeq = room.lastCard.seq || 0;
    prevPhaseNum = room.inf ? room.inf.phase : 0;
    return;
  }
  const focusIds = room.mode === 'pass' ? room.players.map((p) => p.id) : [myId];
  for (const e of feed) {
    if (e.seq <= lastFeedSeq) continue;
    lastFeedSeq = e.seq;
    // Spoken credit announcement, receiver's phone only (Lesson 9). Debits
    // never speak. Rent names the payer; salary and the pot stay unnamed.
    // KP14: the line is computed here but SPOKEN by the alert pump, after
    // the coin cascade tail, so voice and coins never collide.
    let voiceLine = null;
    if (e.kind === 'credit' && room.mode !== 'pass' && e.playerId === myId) {
      const amt = String(Math.round(e.amount)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
      voiceLine = 'Payment received, ' + amt + ' naira';
      const other = e.otherId != null ? room.players.find((x) => x.id === e.otherId) : null;
      if (other && e.spaceName) voiceLine += ' from ' + other.name;
      voiceLine += '.';
    }
    if ((e.kind === 'credit' || e.kind === 'debit') && focusIds.includes(e.playerId)) {
      const p = room.players.find((x) => x.id === e.playerId);
      queueAlert(e.kind, e.amount, e.text, p ? p.cash : null, voiceLine);
    }
    // A purchase sounds when the deed lands in the feed, not on the
    // button tap (a tap can be refused; the feed cannot lie). The
    // mansion-build deed entry carries no amount and stays silent here:
    // its sound is the build beat.
    cueBoard(e, focusIds);
    // Kirikiri: the siren and clang ride the jailIn animation beat now
    // (retimed to the door visual); the feed keeps the buzz only.
    if (e.kind === 'kirikiri') { buzz([70, 50, 70]); }
    if (e.kind === 'timeout') toast(esc((e.auto ? '(auto) ' : '') + e.text), 5200);
    if (e.kind === 'jackpot' && e.amount < 100000) { logSfx('chime', null, 'feed'); sfx.chime(); }
    if (e.kind === 'jackpot' && e.amount >= 100000) {
      spray();
      logSfx('cheer', null, 'feed');
      sfx.cheer();
      buzz(120);
      const winner = room.players.find((x) => x.id === e.playerId);
      if (focusIds.includes(e.playerId)) {
        setTimeout(() => openShare('jackpot', { name: winner ? winner.name : 'A landlord', amount: e.amount, line: 'collect the full Owambe pot for room ' + room.code + '. Spray am for everybody.', code: room.code }), 900);
      }
    }
    if (e.kind === 'deedBig') {
      const buyer = room.players.find((x) => x.id === e.playerId);
      if (focusIds.includes(e.playerId)) {
        setTimeout(() => openShare('landlord', { name: buyer ? buyer.name : 'A landlord', amount: e.amount, line: 'don buy Banana Island. LANDLORD level don change for this table.', code: room.code }), 900);
      }
    }
    if (e.kind === 'kirikiri' && e.trips === 2) {
      const p = room.players.find((x) => x.id === e.playerId);
      if (focusIds.includes(e.playerId)) {
        setTimeout(() => openShare('kirikiri', { name: p ? p.name : 'A guest', amount: null, line: 'don check into Kirikiri for the second time this game. Frequent guest levels.', code: room.code }), 900);
      }
    }
    if (e.kind === 'phase') {
      // A phase entry that lands while the phase number has not moved
      // is the 60 second warning, not the change itself: name the
      // incoming phase, its salary and its rent formula in a toast and
      // leave the horn for the real landing.
      const phaseNow = room.inf ? room.inf.phase : 0;
      if (room.inf && phaseNow <= prevPhaseNum && phaseNow < 7) {
        const next = phaseNow + 1;
        logSfx('phase', null, 'feed'); sfx.phase();
        toast('<b>' + esc(INF7_NAMES[next - 1]) + '</b> dey come in 60 seconds. Salary go drop to ' + fmtN(INF7_SALARIES[next - 1]) + '. Rent go be ' + infFormulaWords(next) + '.', 6000);
      } else {
        // Phase 2 arrives as the landlord's letter (paper + stamp thud),
        // Phase 3 breaks like a news sting, Phase 4 tolls low, the rest
        // keep the rising tones.
        if (room.inf && room.inf.phase === 2) { logSfx('phaseLetter', null, 'feed'); sfx.phaseLetter(); }
        else if (room.inf && room.inf.phase === 3) { logSfx('newsSting', null, 'feed'); sfx.newsSting(); }
        else if (room.inf && room.inf.phase === 4) { logSfx('phaseToll', null, 'feed'); sfx.phaseToll(); }
        else sfx.phase();
        showPhaseCeremony(room, e);
        if (room.inf) prevPhaseNum = room.inf.phase;
      }
    }
  }
    if (room.lastCard && room.lastCard.seq !== lastCardSeq) {
    lastCardSeq = room.lastCard.seq;
    showCardModal(room.lastCard);
  }
  // KP14: dice sounds no longer fire on socket time. The tumble and the
  // settle are animation beats (diceStart / diceSettle) in the board
  // renderers, and the doubles horn moved into diceSettle with them.
}
function processPositions(room) {
  for (const p of room.players) {
    if (seenPositions[p.id] !== undefined && seenPositions[p.id] !== p.position && p.position === 12) nepaFlicker();
    seenPositions[p.id] = p.position;
  }
}
function showPhaseCeremony(room, entry) {
  const inf = room.inf;
  if (!inf) return;
  const o = $('phaseOverlay');
  const PW = INF7_WATER[inf.phase - 1];
  const salaryLine = 'Salary na <b>' + fmtN(inf.salary) + '</b> now.';
  const formulaLine = 'Rent na ' + infFormulaWords(inf.phase) + '.';
  const exampleLine = inf.phase >= 2 ? '<p style="margin-top:10px;">' + infExampleLine(inf.phase) + '</p>' : '';
  const waterLine = 'Pure water don reach <b>₦' + PW + '</b>.';
  let inner;
  if (inf.phase === 2) {
    // The landlord's rent increase letter (lessons doc, Upgrade 1).
    inner = '<div class="ceremony ceremony-letter">' +
      '<p class="lhead">From the Office of Your Landlord</p>' +
      '<p>Dear Tenant,</p>' +
      '<p style="margin-top:10px;">This is to inform you that your rent has been reviewed upward with immediate effect. Market forces no gree anybody, and cement no dey wait.</p>' +
      '<p style="margin-top:10px;">' + salaryLine + ' ' + formulaLine + ' ' + waterLine + '</p>' +
      exampleLine +
      '<p class="lsign">Signed,<br><b>Your Landlord</b></p>' +
      '<p class="lfoot">Na the year wey fees jump from ₦45,000 to ₦100,000 be this.</p></div>';
  } else if (inf.phase === 3) {
    // Breaking news in the May 2023 mould, with the real figures.
    inner = '<div class="ceremony ceremony-news"><div class="newsbar">BREAKING NEWS</div>' +
      '<div class="newsbody"><p class="newsline">Subsidy don go. Fuel: ₦185 don turn ₦488.</p>' +
      '<p style="margin-top:10px;">Heat don land. ' + salaryLine + ' ' + formulaLine + ' ' + waterLine + '</p>' +
      exampleLine + '</div></div>';
  } else if (inf.phase >= 4) {
    // Official notices for the squeeze's hard end: Crunch, Crisis,
    // Meltdown, and the Final Reckoning's final notice.
    const heads = { 4: 'MARKET NOTICE', 5: 'CRISIS NOTICE', 6: 'MELTDOWN NOTICE', 7: 'FINAL NOTICE' };
    const opens = {
      4: 'Crunch don land. Money don tight for everybody.',
      5: 'Crisis don land. Every landing dey bite now.',
      6: 'Meltdown don land. The market no dey reason anybody.',
      7: 'Final Reckoning. The last five minutes of the match.'
    };
    inner = '<div class="ceremony ceremony-notice"><div class="nhead">' + (heads[inf.phase] || 'OFFICIAL NOTICE') + '</div>' +
      '<p>' + (opens[inf.phase] || '') + ' ' + salaryLine + ' ' + formulaLine + ' ' + waterLine + '</p>' +
      exampleLine +
      (inf.phase === 7 ? '<p style="margin-top:10px;">No new contracts. When the horn blow, the richest landlord by net worth carry the game.</p>' : '') +
      '</div>';
  } else {
    inner = '<div class="phase-ceremony"><div class="big">PHASE ' + inf.phase + '</div><p class="lead">' + esc(entry.text) + '</p></div>';
  }
  o.innerHTML = inner;
  o.classList.add('show');
  setTimeout(() => o.classList.remove('show'), 3400);
}
function runCountdown() {
  const o = $('countOverlay');
  const num = $('countNum');
  o.classList.add('show');
  unlockAudio();
  let n = 3;
  num.textContent = n;
  logSfx('knock', null, 'countdown'); try { sfx.hop(); } catch (e) { }
  const iv = setInterval(() => {
    n -= 1;
    if (n <= 0) {
      clearInterval(iv);
      num.textContent = 'GO';
      logSfx('horn', null, 'countdown'); try { sfx.horn(); } catch (e) { }
      setTimeout(() => o.classList.remove('show'), 450);
    } else {
      num.textContent = n;
      num.style.animation = 'none'; void num.offsetWidth; num.style.animation = '';
      logSfx('hop', null, 'countdown'); try { sfx.hop(); } catch (e) { }
    }
  }, 620);
}

// ---------------------------------------------------------------------------
// Lobby
// ---------------------------------------------------------------------------
// Lobby join tracking: the seat ids seen at the last lobby render, so
// a seat that fills between renders can pop in with a soft cue instead
// of the whole list silently reshuffling. Reset when we leave the
// lobby or the room changes, so a room's first paint never plays it.
let lastLobbyCode = null;
let lastLobbySeatIds = null;
// The room settings rows the Settings sheet shows, rebuilt each render.
let lobbySettingsRows = [];
let lobbySettingsNote = '';
// Same origin, path /, so the link stays inside the installed app's scope.
function inviteLink() { return location.origin + '/?join=' + state.code; }
function renderLobby(room) {
  $('lobbyCode').textContent = room.code;
  // KP14 audit: a pass-and-play room can never be joined (join_room
  // refuses it and /api/room answers exists:false), so its code block
  // and invite machinery hide. The code is decoration there.
  const passRoom = room.mode === 'pass';
  const topEl = $('lobbyTop'); if (topEl) topEl.classList.toggle('hidden', passRoom);
  const modeLine = room.settings.gameMode === 'inflation'
    ? 'Inflation Mode · ' + ({ quick: 'Quick Bite', standard: 'Standard', fullnight: 'Full Night' }[room.settings.preset] || 'Standard') + ' preset'
    : 'Classic Mode';
  $('lobbyModeLine').textContent = modeLine + (room.mode === 'pass' ? ' · This phone (pass and play)' : room.isPublic ? ' · Public quick room' : ' · Private room') +
    (room.paid ? ' · Paid table: ' + room.paid.city + ', ' + fmtN(room.paid.fee) + ' entry' : '');
  lobbySettingsNote = $('lobbyModeLine').textContent;
  $('copyInviteBtn').innerHTML = window.icon('copy', 16) + ' Copy invite';
  $('shareInviteBtn').innerHTML = window.icon('share', 16) + ' Share';
  // The Players list is the page. One card per seat: who is in, who is
  // host, who has paid; empty seats wait with their own Invite button.
  const seatIds = room.players.map((p) => p.id);
  const joinedIds = (lastLobbyCode === room.code && lastLobbySeatIds)
    ? seatIds.filter((id) => !lastLobbySeatIds.includes(id)) : [];
  $('slotBoard').innerHTML = Array.from({ length: 6 }, (_, k) => {
    const p = room.players[k];
    if (!p) return '<div class="slot empty"><span class="slot-waiting">Waiting…</span>' +
      (passRoom ? '' : '<button class="btn small ghost slot-invite" type="button" data-invite="1">Invite</button>') + '</div>';
    const chips = [];
    if (p.isHost) chips.push('<span class="seat-chip host-chip">Host</span>');
    if (p.bot) chips.push('<span class="seat-chip">Bot</span>');
    if (room.paid && !p.bot) {
      chips.push(p.paidSeat ? '<span class="seat-chip paid-chip">Paid ' + fmtN(room.paid.fee) + '</span>'
        : p.payPending ? '<span class="seat-chip wait-chip">Payment dey go…</span>'
        : '<span class="seat-chip wait-chip">Awaiting payment</span>');
    } else if (!p.bot) {
      chips.push(room.mode === 'pass' ? '<span class="seat-chip">This phone</span>'
        : p.connected ? '<span class="seat-chip ready-chip">Ready</span>' : '<span class="seat-chip wait-chip">Away</span>');
    }
    return '<div class="slot' + (joinedIds.includes(p.id) ? ' seat-join' : '') + '"><div class="avatar" style="background:' + p.color + '">' + window.tokenArt(p.token, 36) + '</div>' +
      '<div class="seat-copy"><div class="nm">' + esc(p.name) + '</div>' +
      '<div class="seat-chips">' + chips.join('') + '</div>' +
      '<div class="meta">' + (p.bot ? 'Bot player · always ready' : room.mode === 'pass' ? 'On this phone' : p.connected ? 'Connected' : 'Disconnected') + '</div></div>' +
      (room.mode === 'pass' && myId === room.hostId && p.id !== room.hostId ? '<button class="btn small ghost" data-remove-local="' + p.id + '" style="margin-left:auto;">Remove</button>' : '') +
      (p.bot && myId === room.hostId ? '<button class="btn small ghost" data-remove-bot="' + p.id + '" style="margin-left:auto;">Remove</button>' : '') + '</div>';
  }).join('');
  $('slotBoard').querySelectorAll('[data-remove-local]').forEach((b) => b.addEventListener('click', () => send('remove_local_player', { playerId: Number(b.dataset.removeLocal) })));
  $('slotBoard').querySelectorAll('[data-remove-bot]').forEach((b) => b.addEventListener('click', () => send('remove_bot', { playerId: Number(b.dataset.removeBot) })));
  $('slotBoard').querySelectorAll('[data-invite]').forEach((b) => b.addEventListener('click', () => shareInviteLink()));
  if (joinedIds.some((id) => id !== myId)) { try { sfx.join(); } catch (e) { /* sound is a garnish */ } }
  lastLobbyCode = room.code;
  lastLobbySeatIds = seatIds;
  const countEl = $('lobbyPlayerCount'); if (countEl) countEl.textContent = room.players.length + ' of 6';
  $('passAddBox').classList.toggle('hidden', room.mode !== 'pass');
  const chips = [];
  if (room.settings.gameMode === 'inflation') {
    const ladder = (room.salaryLadder && room.salaryLadder.length) ? room.salaryLadder : [200000, 140000, 100000, 70000, 40000, 20000, 10000];
    chips.push('Salary ' + ladder.map((n) => fmtN(n)).join(' → '));
  }
    else chips.push(room.inf ? 'First phase 15 min, then 10' : (room.settings.timed ? 'Timed: 60 minutes' : 'Untimed: last landlord standing'));
  if (room.settings.doubleStart) chips.push('Double salary on exact START landing');
  if (room.settings.noRentInJail) chips.push('No rent while in Kirikiri');
  if (room.settings.firstLapNoBuy) chips.push('First lap: no buying');
  chips.push('Turn timer: ' + (room.settings.turnTimerSec ? room.settings.turnTimerSec + 's' : 'off'));
  // The settings live behind the one Settings row now, not as a stack
  // of chips competing with the players list. The row carries a short
  // summary; the sheet carries every row.
  lobbySettingsRows = chips.slice();
  if (room.settings.chaos) {
    lobbySettingsRows.push('CHAOS MODE ON: one seat go be Nepo (+₦500,000 and a free deed), one seat go be Lapo (₦1,000,000 start, first rent forgiven). Seats are picked when the game starts, nobody is ambushed after.');
  }
  const sumEl = $('lobbySettingsSum');
  if (sumEl) sumEl.textContent = (room.settings.gameMode === 'inflation' ? 'Inflation' : 'Classic') + ' · ' +
    (room.settings.timed ? 'Timed' : 'Untimed') + (room.settings.chaos ? ' · Chaos' : '');
  paintWalletNote();
  kickWallet();
  // Paid table lobby: the entry panel. Every seated human pays their
  // own seat; my Pay button shows only while my seat is unpaid, and the
  // panel explains the one rule that gates the start.
  const paidBox = $('paidBox');
  if (room.paid) {
    paidBox.classList.remove('hidden');
    const mePaid = room.players.find((p) => p.id === myId);
    const unpaidCount = room.players.filter((p) => !p.bot && !p.paidSeat).length;
    let paidHtml = '<div class="paid-panel">' +
      '<div class="paid-panel-head">' + window.icon('card', 16) + ' Paid table · ' + esc(room.paid.city) + ' · ' + fmtN(room.paid.fee) + ' entry</div>' +
      '<p class="caption">Every seat pays ' + fmtN(room.paid.fee) + ' before the game starts. Winner takes 90 percent of the pot, house keeps 10. ' +
      (room.settings && room.settings.gameMode === 'inflation'
        ? 'The game runs on the seven inflation phases and nobody fit end am early.'
        : 'The game runs on the 60 minute clock and nobody fit end am early.') +
      ' If the game no start, your entry comes back.' + (room.paid.testMode ? ' Test mode: no real money moves.' : '') + '</p>' +
      '<p class="pay-hint">If you use OPay Business (or your bank app won\'t open), choose \'Pay with Transfer\' in Paystack and send the ' + fmtN(room.paid.fee) + ' from your app to the account shown; it confirms automatically.</p>';
    if (room.paid.mode === 'off') {
      paidHtml += '<p class="caption" style="margin-top:8px;">Payments never set up yet. The house still dey finish the setup, so nobody fit pay for this table yet.</p>';
    } else if (!spectator && mePaid && !mePaid.bot && !mePaid.paidSeat && !mePaid.payPending) {
      const po = payOpen && payOpen.code === room.code ? payOpen : null;
      const payLabel = 'Pay ' + fmtN(room.paid.fee) + (room.paid.testMode ? ' · Test mode' : room.paid.mode === 'redirect' ? ' with Paystack' : '');
      if (po && po.state === 'opening') {
        paidHtml += '<button class="btn gold block pay-busy" id="paySeatBtn" disabled aria-busy="true" style="margin-top:10px;"><span class="pay-spin" aria-hidden="true"></span> Opening Paystack…</button>';
      } else if (po && po.state === 'redirect') {
        paidHtml += '<button class="btn gold block pay-busy" id="paySeatBtn" disabled aria-busy="true" style="margin-top:10px;"><span class="pay-spin" aria-hidden="true"></span> Taking you to Paystack…</button>' +
          (po.slow ? '<a class="btn ghost block pay-link" id="payLink" href="' + esc(po.url) + '" style="margin-top:8px;">Paystack never open? Tap here</a>' : '');
      } else {
        if (po && po.state === 'error') paidHtml += '<div class="pay-error" id="payError" role="alert">' + window.icon('alert', 16) + '<span>' + esc(po.message) + '</span></div>';
        paidHtml += '<button class="btn gold block" id="paySeatBtn" style="margin-top:10px;">' + (po && po.state === 'error' ? 'Try again · ' : '') + payLabel + '</button>';
      }
    } else if (!spectator && mePaid && mePaid.payPending) {
      paidHtml += '<p class="caption" style="margin-top:8px;">Your payment dey go…</p>';
    } else if (!spectator && mePaid && mePaid.paidSeat) {
      paidHtml += '<p class="caption" style="margin-top:8px;">You don pay your entry.' + (unpaidCount ? ' Waiting for ' + unpaidCount + ' more seat' + (unpaidCount === 1 ? '' : 's') + ' to pay.' : ' Everybody don pay.') + '</p>';
    }
    paidHtml += '</div>';
    paidBox.innerHTML = paidHtml;
    const payBtn = $('paySeatBtn');
    if (payBtn && !payBtn.disabled) payBtn.addEventListener('click', () => {
      payBtn.disabled = true;
      paySfx('tap');
      if (room.paid.mode === 'redirect') { initializePayment().catch(() => payFail(room.code, 'Payment no open. Try again. Nothing was charged.')); }
      else send('pay_seat', {});
    });
  } else {
    paidBox.classList.add('hidden');
    paidBox.innerHTML = '';
  }
  const isHost = myId === room.hostId;
  // One primary action: the host gets the big Start button; everybody
  // else gets a plain "Waiting for host" block in the same place.
  // Lesson 1: while the host is inside the grace window nobody can
  // start, so the button hides for the host's own returning view too.
  const canStart = (isHost || room.mode === 'pass') && !room.hostAway;
  $('startBtn').style.display = canStart ? '' : 'none';
  const waitHost = $('lobbyWaitHost');
  if (waitHost) waitHost.classList.toggle('hidden', canStart || room.mode === 'pass');
  $('startBtn').disabled = room.players.length < 2 || !!(room.paid && !room.paid.allPaid);
  $('startBtn').innerHTML = window.icon('play', 18) + ' Start game (' + room.players.length + (room.players.length === 1 ? ' player)' : ' players)');
  $('lobbyHint').textContent = room.paid && !room.paid.allPaid
    ? 'Paid table: the game starts when every seat don pay the ' + fmtN(room.paid.fee) + ' entry.'
    : room.players.length < 2
    ? 'You need at least 2 players. Share the code make your people join.'
    : isHost ? 'Everybody don enter? Start when ready.' : '';
  if (room.hostAway) {
    $('lobbyHint').textContent = 'Host step out small, room go wake when e return.';
  }
  // Bots (the owner's ask): right after the host creates a room, ask once:
  // "Wanna play with bot?" The host can still add bots later with the Add
  // bot button, up to 4 seats total. Pass and play rooms never see bots.
  const canBots = room.mode !== 'pass' && !room.paid && isHost && room.players.length < 4;
  let botAsked = false;
  try { botAsked = !!sessionStorage.getItem('kolopolyBotAsked:' + room.code); } catch (e) { /* private mode */ }
  $('botPrompt').classList.toggle('hidden', !(canBots && !botAsked && !room.players.some((p) => p.bot)));
  $('addBotBtn').classList.toggle('hidden', !canBots);
}
$('copyInviteBtn').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(inviteLink()); toast('Invite link copied. Send am give your people.'); }
  catch { toast('Copy no work. The link na: ' + inviteLink(), 6000); }
});
// KP14 audit: the lobby Share button speaks the owner's approved
// invitation copy, same as the header Share button in a room. The
// empty seats' Invite buttons speak the same words through here.
async function shareInviteLink() {
  const data = { title: 'Kolopoly', text: 'Join me to play Kolopoly. Room ' + state.code + ' dey wait for you. Break your kolo, buy the street.', url: inviteLink() };
  if (navigator.share) { try { await navigator.share(data); } catch { /* user closed */ } }
  else { try { await navigator.clipboard.writeText(data.text + '\n' + data.url); toast('Invite link copied.'); } catch { toast(data.text + ' ' + data.url, 6000); } }
}
$('shareInviteBtn').addEventListener('click', () => shareInviteLink());
$('lobbySettingsBtn').addEventListener('click', () => {
  const sheet = $('lobbySettingsSheet');
  if (!sheet) return;
  sheet.innerHTML = '<div class="grab"></div><h3 class="title">Room settings</h3>' +
    (lobbySettingsNote ? '<p class="caption">' + esc(lobbySettingsNote) + '</p>' : '') +
    '<div class="settings-rows">' + lobbySettingsRows.map((r) => '<div class="settings-row-item">' + esc(r) + '</div>').join('') + '</div>' +
    '<button class="btn block" id="lobbySheetHow" type="button" style="margin-top:12px;">How to play</button>' +
    '<button class="btn ghost block" data-close="1" type="button" style="margin-top:8px;">Close</button>';
  $('lobbySettingsScrim').classList.add('show');
  wireSheetButtons(sheet, myId);
  const how = $('lobbySheetHow');
  if (how) how.addEventListener('click', () => { closeScrim('lobbySettingsScrim'); if (window.KPHowTo) window.KPHowTo.open(); });
});
$('addLocalBtn').addEventListener('click', () => {
  const name = $('localNameIn').value.trim();
  if (!name) { toast('Type the player name first.'); return; }
  send('add_local_player', { name, token: selectedToken });
  $('localNameIn').value = '';
});
$('startBtn').addEventListener('click', () => send('start_game', {}));
function dismissBotPrompt() {
  try { if (state) sessionStorage.setItem('kolopolyBotAsked:' + state.code, '1'); } catch (e) { /* private mode */ }
  $('botPrompt').classList.add('hidden');
}
$('botAdd1').addEventListener('click', () => { send('add_bot', {}); dismissBotPrompt(); });
$('botAdd2').addEventListener('click', () => { send('add_bot', {}); setTimeout(() => send('add_bot', {}), 200); dismissBotPrompt(); });
$('botNone').addEventListener('click', () => dismissBotPrompt());
$('addBotBtn').addEventListener('click', () => send('add_bot', {}));
$('leaveLobbyBtn').addEventListener('click', () => { send('leave', {}); clearSeat(); setTimeout(() => location.reload(), 250); });
const lobbyWalletBtn = $('lobbyWalletBtn');
if (lobbyWalletBtn) lobbyWalletBtn.addEventListener('click', () => openWinnings(false));

// ---------------------------------------------------------------------------
// Game rendering
// ---------------------------------------------------------------------------
window.KPBoard.build($('board'));
window.KPBoard.onSpaceTap = (i) => onSpaceTap(i);
// KP12: the note fan is gone; one banknote glyph badges the cash segment.
{ const cb = $('cashBadge'); if (cb) cb.innerHTML = window.icon('bill', 17); }

function onSpaceTap(i) {
  if (!state || state.status !== 'playing') return;
  if (state.buildPlace && state.buildPlace.playerId === actingId()) {
    const kind = state.buildPlace.kind;
    if (window.KPBoard.canBuildHere(state, actingId(), i, kind)) {
      sendAs('build_place', { space: i, as: state.buildPlace.playerId });
      return;
    }
    toast('That ' + kind + ' no fit land there. Pick a highlighted street in the set.');
    return;
  }
  const pr = state.props[i];
  const viewer = state.mode === 'pass' ? (pr && pr.o != null ? pr.o : state.turnPlayerId) : myId;
  $('deedSheet').innerHTML = window.KPBoard.deedHTML(i, state, viewer);
  $('deedScrim').classList.add('show');
  if (window.KP3D) window.KP3D.showDeedCard(i);
  wireSheetButtons($('deedSheet'), viewer);
}
function closeScrim(id) { $(id).classList.remove('show'); }
document.querySelectorAll('.scrim').forEach((s) => s.addEventListener('click', (e) => { if (e.target === s && s.id !== 'choiceScrim') s.classList.remove('show'); }));
function wireSheetButtons(root, viewer) {
  root.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => { root.closest('.scrim').classList.remove('show'); }));
  root.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => {
    const space = Number(b.dataset.space);
    const act = b.dataset.act;
    const scrim = root.closest('.scrim');
    const as = state.mode === 'pass' ? viewer : undefined;
    const sendAct = (type, obj) => { const o = Object.assign({}, obj || {}); if (as != null) o.as = as; send(type, o); };
    // Deals sit on the deed itself. These open their own sheet.
    if (act === 'deal-swap') { if (scrim) scrim.classList.remove('show'); openTrade(null, space); return; }
    if (act === 'deal-pass') { if (scrim) scrim.classList.remove('show'); openDeedPass(space); return; }
    if (act === 'deal-loan') { if (scrim) scrim.classList.remove('show'); openDeedLoan(space); return; }
    if (act === 'deal-break') { sendAs('call_deal_break', {}); if (scrim) scrim.classList.remove('show'); return; }
    // KP14: build clicks stay silent. A click sound would lie when the
    // server refuses; the build beat sounds when the building lands.
    if (act === 'build-duplex') { sendAct('build', { space, kind: 'duplex' }); }
    if (act === 'build-mansion') { sendAct('build', { space, kind: 'mansion' }); }
    if (act === 'sell-building') sendAct('sell_building', { space });
    if (act === 'mortgage') sendAct('mortgage', { space });
    if (act === 'unmortgage') sendAct('unmortgage', { space });
    setTimeout(() => { if (scrim) scrim.classList.remove('show'); }, 120);
  }));
}

// A link hold is a wait, not a freeze: a slim banner over the board
// carries the waiting line and the live countdown, and every control
// (Log, Talk, the action bar) stays live underneath it. The banner is
// painted here and ticked by the 500ms clock in paintLinkBanner.
function paintLinkBanner(room) {
  const b = $('linkHoldBanner');
  if (!b) return;
  const lw = room && room.linkWait;
  if (!lw) { hideLinkBanner(); return; }
  const key = (lw.playerId || '') + '|' + (lw.until || '');
  if (b.getAttribute('data-lhb-key') !== key) {
    b.setAttribute('data-lhb-key', key);
    b.innerHTML = '<span class="lhb-text">Waiting for <b>' + esc(lw.name || 'a player') + '</b> to reconnect</span><span class="lhb-clock"></span>';
  }
  const clk = b.querySelector('.lhb-clock');
  const left = Math.max(0, (lw.until || 0) - Date.now());
  const s = Math.ceil(left / 1000);
  if (clk) clk.textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  b.hidden = false;
}
function hideLinkBanner() {
  const b = $('linkHoldBanner');
  if (b) { b.hidden = true; b.removeAttribute('data-lhb-key'); }
}
window.__kolopolyPaintLinkBanner = paintLinkBanner;

// A dropped seat pauses the table. The card is a paper sticker: Big Daddy
// holds the room, the missing token wears a wifi-wahala sticker, and a
// ring counts the reconnect window. The fairness rule stays behind a tap.
function renderPause(room) {
  if (window.__pauseShot) room = window.__pauseShot;
  const o = $('pauseOverlay');
  // A pause caused by a link hold never raises the full-screen card:
  // the compact banner above carries it instead, paid or free alike.
  const linkHold = !!(room.linkWait && room.status === 'playing' && room.mode !== 'pass');
  if (linkHold) paintLinkBanner(room); else hideLinkBanner();
  const show = !!(room.paused && room.status === 'playing' && room.mode !== 'pass') && !linkHold;
  $('view-game').classList.toggle('is-paused', show);
  if (window.KPBigDaddy) {
    if (show && window.KPBigDaddy.hold) window.KPBigDaddy.hold();
    else if (!show && window.KPBigDaddy.release) window.KPBigDaddy.release();
  }
  if (!show) { o.classList.remove('show'); o.innerHTML = ''; o.removeAttribute('data-pause-key'); return; }
  if (room.agreedPause) {
    // A pause the whole table voted for: its own card, naming who
    // proposed it, with the Continue proposal inside. Distinct from
    // the link-hold card below in words and in kind.
    const key = 'agreed|' + room.agreedPause.by + '|' + (room.pauseVote ? 'voting' : 'idle');
    if (o.getAttribute('data-pause-key') === key && o.classList.contains('show')) return;
    o.setAttribute('data-pause-key', key);
    const voting = !!(room.pauseVote && room.pauseVote.kind === 'resume');
    o.innerHTML = '<div class="pause-card pause-sticker" role="status">' +
      '<h3 class="pause-headline">Game don pause</h3>' +
      '<p class="pause-line"><b>' + esc(room.agreedPause.byName || 'A player') + '</b> propose am, everybody gree.</p>' +
      '<p class="pause-line">All the clocks dey frozen. No move go land till the game play back.</p>' +
      (voting
        ? '<p class="pause-line">Resume vote dey run. Check the vote card.</p>'
        : '<button class="btn big" id="pauseResumeBtn" type="button">Continue game</button>' +
          '<p class="pause-line">To play back, the other players must gree too.</p>') +
      '</div>';
    o.classList.add('show');
    return;
  }
  const missing = room.players.filter((p) => !p.connected && !p.bankrupt && !p.resigned);
  const gone = (room.linkWait && room.players.find((p) => p.id === room.linkWait.playerId)) || missing[0] || null;
  const who = (room.linkWait && room.linkWait.name) || (gone && gone.name) || 'a player';
  const key = who + '|' + (gone ? gone.token : '') + '|' + ((room.linkWait && room.linkWait.until) || '');
  if (o.getAttribute('data-pause-key') === key && o.classList.contains('show')) {
    paintPauseClock(room);
    return;
  }
  o.setAttribute('data-pause-key', key);
  const token = gone && window.tokenArt ? window.tokenArt(gone.token, 72) : '<span class="pause-letter">' + esc((who || '?').slice(0, 1)) + '</span>';
  const build = ((document.querySelector('meta[name="kolopoly-build"]') || {}).content || '');
  const daddySrc = '/mascot/daddy-clap.webp' + (build && build.indexOf('__KOLOPOLY') !== 0 ? '?v=' + build : '');
  o.innerHTML = '<div class="pause-card pause-sticker" role="status">' +
    '<div class="pause-stage">' +
      '<img class="pause-daddy" alt="" width="256" height="320" decoding="async" src="' + daddySrc + '">' +
      '<div class="pause-ring" id="pauseRing" role="timer">' +
        '<svg viewBox="0 0 120 120" aria-hidden="true">' +
          '<circle class="pause-ring-track" cx="60" cy="60" r="50"></circle>' +
          '<circle class="pause-ring-fg" id="pauseRingFg" cx="60" cy="60" r="50"></circle>' +
        '</svg>' +
        '<div class="pause-ring-num" id="pauseRingNum">Hold</div>' +
      '</div>' +
    '</div>' +
    '<div class="pause-seat">' +
      '<div class="pause-token">' + token + '</div>' +
      '<div class="pause-wahala"><span class="pause-wifi" aria-hidden="true"></span>Network don blink</div>' +
    '</div>' +
    '<h3 class="pause-headline">Big Daddy don hold am!</h3>' +
    '<p class="pause-line">Waiting for <b>' + esc(who) + '</b>.</p>' +
    '<p class="pause-line">We dey hold the whole table.</p>' +
    '<details class="pause-how"><summary>How e work</summary>' +
      '<p>Clocks dey frozen till ' + esc(who) + ' return. A paid seat wey no come back get play credit. No bot go play their game.</p>' +
    '</details></div>';
  o.classList.add('show');
  paintPauseClock(room);
}
function paintPauseClock(room) {
  const num = $('pauseRingNum');
  const fg = $('pauseRingFg');
  if (!num || !room) return;
  const until = room.linkWait && room.linkWait.until;
  const total = Math.max(1000, (room.linkWait && room.linkWait.ms) || 150000);
  const circ = 2 * Math.PI * 50;
  if (!until) { num.textContent = 'Hold'; if (fg) fg.style.strokeDashoffset = '0'; return; }
  const left = Math.max(0, until - Date.now());
  const s = Math.ceil(left / 1000);
  num.textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  if (fg) {
    fg.style.strokeDasharray = String(circ);
    fg.style.strokeDashoffset = String(circ * (1 - Math.min(1, left / total)));
  }
}
window.__kolopolyRenderPause = renderPause;

// Agreed pause votes (free tables). The ballot lives in the room
// state, so this renderer is pure: whatever the server says is pending
// is what the sheet shows, including after a backgrounded phone
// resyncs. Outcomes arrive as pauseNote toasts.
let pauseNoteSeen = 0;
let pauseVoteKey = '';
function renderVote(room) {
  const scrim = $('pauseVoteScrim');
  const sheet = $('pauseVoteSheet');
  if (!scrim || !sheet) return;
  if (room.pauseNote && room.pauseNote.seq) {
    if (pauseNoteSeen && room.pauseNote.seq !== pauseNoteSeen) toast(room.pauseNote.text);
    pauseNoteSeen = room.pauseNote.seq;
  }
  const v = room.pauseVote;
  const me = room.players.find((p) => p.id === myId);
  const amProposer = !!(v && v.by === myId);
  const amVoter = !!(v && v.needed.includes(myId));
  if (!v || room.status !== 'playing' || !me || me.bankrupt || me.resigned || (!amVoter && !amProposer)) {
    scrim.classList.remove('show');
    pauseVoteKey = '';
    return;
  }
  const key = v.kind + '|' + v.by + '|' + v.endsAt;
  const secs = Math.max(0, Math.ceil((v.endsAt - Date.now()) / 1000));
  const agreedLine = v.agreed.length + ' of ' + v.needed.length + ' don gree';
  if (pauseVoteKey === key && amVoter && !amProposer && v.agreed.includes(myId) && sheet.querySelector('[data-pv]')) {
    pauseVoteKey = ''; // I just agreed: rebuild once with the waiting view
  }
  if (pauseVoteKey !== key) {
    pauseVoteKey = key;
    const verb = v.kind === 'pause' ? 'pause the game' : 'play back';
    let body;
    if (amProposer) {
      body = '<p class="pv-line">You propose make una ' + verb + '. Dey wait for the other players to gree.</p>';
    } else if (v.agreed.includes(myId)) {
      body = '<p class="pv-line">You don gree. Dey wait for the others.</p>';
    } else {
      body = '<p class="pv-line"><b>' + esc(v.byName) + '</b> wan ' + verb + '. E go happen only if everybody gree.</p>' +
        '<div class="pv-actions"><button class="btn big" type="button" data-pv="agree">I gree</button>' +
        '<button class="btn ghost big" type="button" data-pv="decline">I no gree</button></div>';
    }
    sheet.innerHTML = '<div class="grab"></div><h3 class="title">' + (v.kind === 'pause' ? 'Pause the game?' : 'Play back?') + '</h3>' + body +
      '<p class="pv-line pv-count">Time left: <b id="pvCount">' + secs + 's</b> · <span id="pvAgreed">' + agreedLine + '</span></p>';
  } else {
    const c = $('pvCount'); if (c) c.textContent = secs + 's';
    const a = $('pvAgreed'); if (a) a.textContent = agreedLine;
  }
  scrim.classList.add('show');
}
document.addEventListener('click', (e) => {
  if (!e.target || !e.target.closest) return;
  const vb = e.target.closest('[data-pv]');
  if (vb) { send('pause_vote', { agree: vb.getAttribute('data-pv') === 'agree' }); return; }
  const rb = e.target.closest('#pauseResumeBtn');
  if (rb) send('propose_pause', { kind: 'resume' });
});
function trainingRecord() {
  try { return JSON.parse(localStorage.getItem('kolopolyTraining') || '{}'); } catch (e) { return {}; }
}
function markTraining(patch) {
  try { localStorage.setItem('kolopolyTraining', JSON.stringify(Object.assign(trainingRecord(), patch))); } catch (e) { /* private mode */ }
}
function lessonShift() {
  const vv = window.visualViewport;
  return vv ? { x: vv.offsetLeft || 0, y: vv.offsetTop || 0 } : { x: 0, y: 0 };
}
function placeGate(gate, el) {
  if (!el) {
    gate.style.left = '0px';
    gate.style.top = '0px';
    gate.style.width = '100%';
    gate.style.height = '100%';
    gate.style.background = 'transparent';
    gate.style.boxShadow = 'none';
    return;
  }
  const r = el.getBoundingClientRect();
  const pad = 6;
  const shift = lessonShift();
  gate.style.left = (r.left - pad + shift.x) + 'px';
  gate.style.top = (r.top - pad + shift.y) + 'px';
  gate.style.width = (r.width + pad * 2) + 'px';
  gate.style.height = (r.height + pad * 2) + 'px';
  gate.style.background = 'transparent';
  gate.style.boxShadow = '0 0 0 9999px rgba(36, 22, 8, 0.26)';
}
let lessonMisses = 0;
let lessonWait = 0;
let lessonToken = 0;
function lessonTarget(step) {
  if (!step) return null;
  if (step.target) {
    const all = document.querySelectorAll(step.target);
    let fallback = null;
    for (const el of all) {
      if (!fallback) fallback = el;
      if (lessonVisible(el)) return el;
    }
    if (fallback) return fallback;
  }
  if (step.action === 'tap' && !step.target) {
    const next = document.querySelector('#coachPop [data-act="next"]');
    if (next) return next;
  }
  return null;
}
function lessonVisible(el) {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return false;
  const vv = window.visualViewport;
  const h = vv ? vv.height : window.innerHeight;
  const w = vv ? vv.width : window.innerWidth;
  return r.bottom > 8 && r.top < h - 8 && r.right > 0 && r.left < w;
}
function lessonTargetGone(step) {
  if (!step || !step.target) return false;
  if (!state || state.status !== 'playing') return true;
  return !document.querySelector(step.target);
}
function lessonNudge() {
  if (state && state.practice && lessonTargetGone(state.practice)) return;
  lessonMisses += 1;
  const n = document.getElementById('coachNudge');
  if (n) n.textContent = 'No be that one, tap the glowing one';
  const ring = document.getElementById('coachRing');
  if (ring) {
    ring.classList.remove('shake');
    void ring.offsetWidth;
    ring.classList.add('shake');
  }
  const finger = document.getElementById('coachFinger');
  if (finger) finger.classList.toggle('big', lessonMisses >= 2);
  try { sfx.nudge(); } catch (e) { /* audio can be locked */ }
  try { buzz(12); } catch (e) { /* no haptics */ }
}
function lessonCloseStray(step) {
  const want = (step && step.sheet) || '';
  if (want !== 'deed') closeScrim('deedScrim');
  if (want !== 'card') closeScrim('cardScrim');
  if (want !== 'deals') closeScrim('hudScrim');
  closeScrim('listScrim');
  if (want === 'deed' && !$('deedScrim').classList.contains('show')) onSpaceTap(4);
  if (want === 'deals' && step.step === 'dealseen' && !$('hudScrim').classList.contains('show')) openHud('deals');
  if (step && step.step === 'buy' && $('deedScrim').classList.contains('show')) {
    closeScrim('deedScrim');
    if ($('deedScrim').classList.contains('show') && !document.getElementById('lessonSheetBuy')) {
      const b = document.createElement('button');
      b.id = 'lessonSheetBuy';
      b.className = 'btn green';
      b.textContent = 'Buy';
      b.addEventListener('click', () => send('buy', {}));
      $('deedSheet').appendChild(b);
    }
  }
}
function lessonRectsHit(a, b, pad) {
  const p = pad || 0;
  return a.left < b.right + p && a.right > b.left - p && a.top < b.bottom + p && a.bottom > b.top - p;
}
function parkCoach(targetEl) {
  const pop = document.getElementById('coachPop');
  if (!pop || pop.hidden) return;
  const topbar = document.querySelector('.topbar');
  const topLimit = (topbar ? topbar.getBoundingClientRect().bottom : 48) + 10;
  const done = document.body.classList.contains('train-done');
  pop.classList.toggle('coach-dock', done);
  pop.style.alignItems = '';
  pop.style.background = '';
  pop.style.width = 'auto';
  if (done) {
    pop.style.top = 'auto';
    pop.style.bottom = '0px';
    pop.style.left = '0px';
    pop.style.right = '0px';
    pop.style.padding = '12px 12px calc(12px + env(safe-area-inset-bottom))';
    pop.style.background = '#fff6e4';
    pop.style.alignItems = 'flex-start';
    pop.style.maxHeight = '78vh';
    pop.style.overflow = 'auto';
    return;
  }
  pop.style.padding = '';
  pop.style.maxHeight = '';
  pop.style.overflow = '';
  pop.style.left = '8px';
  pop.style.right = '8px';
  const cardModal = document.querySelector('#cardScrim.show');
  const r = targetEl && !pop.contains(targetEl) ? targetEl.getBoundingClientRect() : null;
  if (cardModal && (!targetEl || !cardModal.contains(targetEl))) {
    const modal = cardModal.querySelector('.modal-card');
    const tray = document.querySelector('.hud-tray');
    pop.style.left = '0px';
    pop.style.right = '0px';
    pop.style.bottom = '0px';
    pop.style.top = 'auto';
    pop.style.background = '#fff6e4';
    pop.style.padding = '10px 10px calc(12px + env(safe-area-inset-bottom))';
    const modalBottom = modal ? modal.getBoundingClientRect().bottom : 0;
    const trayTop = tray ? tray.getBoundingClientRect().top : window.innerHeight - 180;
    const h = pop.offsetHeight || 168;
    let top = window.innerHeight - h;
    if (top > trayTop - 2 && trayTop > modalBottom + 8) top = trayTop - 2;
    if (modalBottom && top < modalBottom + 8) top = modalBottom + 8;
    pop.style.top = Math.max(8, top) + 'px';
    return;
  }
  const height = pop.offsetHeight || 108;
  const cardAt = (top) => ({ left: 8, top: top, right: window.innerWidth - 8, bottom: top + height });
  if (!r || !lessonRectsHit(cardAt(topLimit), r, 12)) pop.style.top = topLimit + 'px';
  else pop.style.top = 'auto';
  pop.style.bottom = pop.style.top === 'auto' ? '8px' : 'auto';
  if (pop.style.top === 'auto' && r) {
    const parked = pop.getBoundingClientRect();
    if (lessonRectsHit(parked, r, 8)) {
      pop.style.top = topLimit + 'px';
      pop.style.bottom = 'auto';
    }
  }
  const daddy = pop.querySelector('.coach-daddy');
  const bar = topbar ? topbar.getBoundingClientRect().bottom + 6 : topLimit;
  if (daddy && pop.style.top !== 'auto') {
    const head = daddy.getBoundingClientRect().top;
    if (head < bar) pop.style.top = ((parseFloat(pop.style.top) || topLimit) + (bar - head)) + 'px';
  }
}
function placeLessonAlert(targetEl) {
  const layer = document.getElementById('alerts');
  if (!layer) return;
  const training = document.body.classList.contains('train-gate') || document.body.classList.contains('train-done');
  if (!training) {
    layer.style.top = '';
    layer.style.visibility = '';
    return;
  }
  if (!layer.querySelector('.alert-card')) {
    layer.style.visibility = '';
    return;
  }
  const card = document.getElementById('coachPop');
  const topbar = document.querySelector('.topbar');
  const floor = (topbar ? topbar.getBoundingClientRect().bottom : 48) + 8;
  const cardBox = card && !card.hidden ? card.getBoundingClientRect() : null;
  let top = floor;
  if (cardBox && cardBox.height > 24 && cardBox.top < window.innerHeight * 0.55) top = Math.ceil(cardBox.bottom + 8);
  layer.style.top = top + 'px';
  layer.style.visibility = 'visible';
  const sheet = layer.getBoundingClientRect();
  const target = targetEl ? targetEl.getBoundingClientRect() : null;
  const hitsTarget = target && lessonRectsHit(sheet, target, 12);
  const hitsCard = cardBox && lessonRectsHit(sheet, cardBox, 4);
  if (!hitsTarget && !hitsCard) return;
  if (hitsTarget && target) {
    const above = target.top - 12 - sheet.height;
    const clearOfCard = !cardBox || above >= cardBox.bottom + 4;
    if (above > floor && clearOfCard) {
      layer.style.top = above + 'px';
      return;
    }
  }
  if (hitsTarget) layer.style.visibility = 'hidden';
}
function placeFinger(el, big) {
  const finger = document.getElementById('coachFinger');
  if (!finger) return;
  if (!el) { finger.hidden = true; return; }
  const r = el.getBoundingClientRect();
  const shift = lessonShift();
  const size = big ? 40 : 26;
  finger.hidden = false;
  finger.classList.toggle('big', !!big);
  const tip = document.getElementById('learnTip');
  const tipBox = tip && !tip.hidden ? tip.getBoundingClientRect() : null;
  const card = document.getElementById('coachPop');
  const cardBox = card && !card.hidden ? card.getBoundingClientRect() : null;
  const nav = document.getElementById('secondaryBar');
  const navBox = nav ? nav.getBoundingClientRect() : null;
  const hudBoxes = [];
  document.querySelectorAll('#hudTray, .walletbar, #actionBar, #secondaryBar, .msgbar').forEach((node) => {
    const b = node.getBoundingClientRect();
    if (b.width > 8 && b.height > 8) hudBoxes.push(b);
  });
  const spots = [
    { left: r.right - size * 0.35, top: r.top - size - 2, flip: true },
    { left: r.left - size * 0.65, top: r.top - size - 2, flip: true },
    { left: r.left + Math.max(0, r.width - size - 1), top: r.top + Math.max(16, r.height - size - 8), flip: false, inside: true },
    { left: r.right + 4, top: r.top + 2, flip: false },
    { left: r.left - size - 4, top: r.top + 2, flip: false },
    { left: r.left + r.width / 2 - size / 2, top: r.bottom + 4, flip: false }
  ];
  const siblings = el.parentElement ? [...el.parentElement.children].filter((node) => node !== el) : [];
  const kiss = (box) => {
    const overlapW = Math.max(0, Math.min(box.right, r.right) - Math.max(box.left, r.left));
    const overlapH = Math.max(0, Math.min(box.bottom, r.bottom) - Math.max(box.top, r.top));
    return overlapW <= 6 || overlapH <= 6;
  };
  const fits = (s) => {
    const box = { left: s.left, top: s.top, right: s.left + size, bottom: s.top + size };
    if (box.left < 4 || box.top < 4 || box.right > window.innerWidth - 4 || box.bottom > window.innerHeight - 4) return false;
    if (!s.inside && !kiss(box)) return false;
    if (tipBox && lessonRectsHit(box, tipBox, 1)) return false;
    if (cardBox && lessonRectsHit(box, cardBox, 1)) return false;
    if (navBox && navBox.height > 8 && lessonRectsHit(box, navBox, 0)) return false;
    if (hudBoxes.some((b) => lessonRectsHit(box, b, 2))) return false;
    const notes = document.querySelectorAll('#deedSheet p, #deedSheet .kv, #deedSheet td');
    for (const note of notes) {
      const st = getComputedStyle(note);
      if (st.visibility === 'hidden' || st.display === 'none') continue;
      const b = note.getBoundingClientRect();
      if (b.height > 8 && lessonRectsHit(box, b, 0)) return false;
    }
    if (siblings.some((node) => {
      const b = node.getBoundingClientRect();
      if (b.width < 8 || b.height < 8) return false;
      const overlapW = Math.min(box.right, b.right) - Math.max(box.left, b.left);
      const overlapH = Math.min(box.bottom, b.bottom) - Math.max(box.top, b.top);
      return overlapW > 8 && overlapH > 8;
    })) return false;
    return true;
  };
  const spot = spots.find(fits) || { left: r.left + Math.max(2, (r.width - size) / 2), top: r.top + 2, flip: true };
  finger.classList.toggle('flip', !!spot.flip);
  finger.style.left = (Math.max(4, Math.min(window.innerWidth - size - 4, spot.left)) + shift.x) + 'px';
  finger.style.top = (Math.max(4, Math.min(window.innerHeight - size - 4, spot.top)) + shift.y) + 'px';
}
function lessonSpot(el, big) {
  const gate = document.getElementById('coachGate');
  const ring = document.getElementById('coachRing');
  const finger = document.getElementById('coachFinger');
  if (!gate || !ring || !finger) return;
  if (!el) {
    placeGate(gate, null);
    ring.hidden = true;
    finger.hidden = true;
    parkCoach(null);
    placeLessonAlert(null);
    return;
  }
  placeGate(gate, el);
  const r = el.getBoundingClientRect();
  const shift = lessonShift();
  const pad = 6;
  ring.hidden = false;
  ring.style.left = (r.left - pad + shift.x) + 'px';
  ring.style.top = (r.top - pad + shift.y) + 'px';
  ring.style.width = (r.width + pad * 2) + 'px';
  ring.style.height = (r.height + pad * 2) + 'px';
  parkCoach(el);
  placeLessonAlert(el);
  if (window.KPLearn && state) window.KPLearn.sync(state, myId);
  placeFinger(el, big);
}
window.KPLessonChrome = function () {
  if (!state || !state.practice || state.practice.kind === 'free' || state.practice.step === 'ready') return;
  const el = lessonTarget(state.practice);
  if (el) lessonSpot(el, lessonMisses >= 2);
};
function lessonArm(step) {
  const token = ++lessonToken;
  const started = performance.now();
  const hunt = () => {
    if (token !== lessonToken) return;
    if (!state || state.status !== 'playing' || !state.practice || state.practice.step !== step.step) return;
    lessonCloseStray(state.practice);
    const el = lessonTarget(state.practice);
    if (el) {
      if (!lessonVisible(el)) el.scrollIntoView({ block: 'center', inline: 'nearest' });
      document.querySelectorAll('.coach-live').forEach((node) => node.classList.remove('coach-live'));
      el.classList.add('coach-live');
      lessonSpot(el, lessonMisses >= 2);
      lessonWait = window.setTimeout(() => {
        if (token !== lessonToken || !state || !state.practice || state.practice.step !== step.step) return;
        const again = lessonTarget(state.practice);
        if (!again) return;
        document.querySelectorAll('.coach-live').forEach((node) => node.classList.remove('coach-live'));
        again.classList.add('coach-live');
        lessonSpot(again, lessonMisses >= 2);
      }, 340);
      return;
    }
    if (performance.now() - started > 480) {
      send('practice_recover', {});
      lessonWait = window.setTimeout(() => { if (state && state.practice) lessonArm(state.practice); }, 480);
      return;
    }
    lessonWait = window.setTimeout(hunt, 60);
  };
  if (lessonWait) window.clearTimeout(lessonWait);
  hunt();
}
function paintLessonFx() {
  const fx = document.getElementById('coachFx');
  if (fx) fx.hidden = true;
}
function clearLessonChrome() {
  lessonToken += 1;
  const pop = document.getElementById('coachPop');
  const gate = document.getElementById('coachGate');
  const ring = document.getElementById('coachRing');
  const finger = document.getElementById('coachFinger');
  const bar = document.getElementById('learnBar');
  if (pop) pop.hidden = true;
  if (gate) gate.hidden = true;
  if (ring) ring.hidden = true;
  if (finger) finger.hidden = true;
  if (bar) bar.hidden = true;
  document.body.classList.remove('train-gate', 'train-done');
  document.documentElement.style.setProperty('--coach-h', '0px');
  document.querySelectorAll('.coach-live').forEach((node) => node.classList.remove('coach-live'));
  if (window.KPLearn) window.KPLearn.hide(true);
}
function renderCoach(room) {
  let pop = document.getElementById('coachPop');
  let gate = document.getElementById('coachGate');
  if (!gate) {
    gate = document.createElement('div');
    gate.id = 'coachGate';
    document.body.appendChild(gate);
    const ring = document.createElement('div');
    ring.id = 'coachRing';
    ring.hidden = true;
    document.body.appendChild(ring);
    const finger = document.createElement('div');
    finger.id = 'coachFinger';
    finger.textContent = '👆';
    finger.hidden = true;
    document.body.appendChild(finger);
    ['daddy-stand', 'daddy-clap'].forEach((name) => { const img = new Image(); img.src = '/mascot/' + name + '.webp'; });
    if (window.visualViewport) {
      const spotAgain = () => { if (state && state.practice) lessonArm(state.practice); };
      window.visualViewport.addEventListener('resize', spotAgain);
      window.visualViewport.addEventListener('scroll', spotAgain);
    }
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && state && state.practice) lessonArm(state.practice);
    });
    window.addEventListener('orientationchange', () => {
      if (state && state.practice) window.setTimeout(() => lessonArm(state.practice), 40);
    });
    window.addEventListener('pageshow', () => {
      if (state && state.practice) lessonArm(state.practice);
    });
  }
  if (!pop) {
    pop = document.createElement('div');
    pop.id = 'coachPop';
    pop.innerHTML = '<div class="coach-bubble">' +
      '<div class="coach-row"><img class="coach-daddy" alt="" width="28" height="36">' +
      '<div class="coach-copy"><p class="coach-progress"></p><p class="coach-kicker">Training Ground</p><p class="coach-title"></p></div>' +
      '<div class="coach-nav"></div></div>' +
      '<p class="coach-line"></p><p class="coach-nudge" id="coachNudge"></p><div class="coach-actions"></div></div>';
    document.body.appendChild(pop);
    pop.addEventListener('click', (ev) => {
      const b = ev.target.closest('button');
      if (!b) return;
      if (b.dataset.act === 'next') send('practice_ack', { what: 'next' });
      if (b.dataset.act === 'skip') send('practice_skip', {});
      if (b.dataset.act === 'back') send('practice_ack', { what: 'back' });
      if (b.dataset.act === 'replay') send('practice_ack', { what: 'replay' });
      if (b.dataset.act === 'real' || b.dataset.act === 'home') exitTrainingHome();
      if (b.dataset.act === 'again') window.KPStartPractice('intro');
    });
  }
  if (!room || !room.practice) {
    pop.hidden = true;
    gate.hidden = true;
    document.body.classList.remove('train-gate', 'train-done');
    const barGone = document.getElementById('learnBar');
    if (barGone) barGone.hidden = true;
    syncTrainExit(null);
    return;
  }
  const step = room.practice;
  syncTrainExit(room);
  if (room.status === 'ended') {
    clearLessonChrome();
    return;
  }
  if (step.step === 'ready' || step.kind === 'free') markTraining({ seen: true, done: true });
  const locked = step.kind !== 'free' && step.action !== 'free' && step.action !== 'stay';
  gate.hidden = !locked;
  document.body.classList.toggle('train-gate', locked);
  pop.hidden = false;
  let bar = document.getElementById('learnBar');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'learnBar';
    bar.innerHTML = '<i></i>';
    document.body.appendChild(bar);
  }
  const frac = step.of ? Math.max(0, Math.min(1, (step.n || 1) / step.of)) : 0;
  bar.hidden = step.kind === 'free';
  const fill = bar.querySelector('i');
  if (fill) fill.style.width = Math.round(frac * 100) + '%';
  pop.querySelector('.coach-daddy').src = '/mascot/' + (step.step === 'ready' || step.step === 'adacheer' || step.step === 'built' ? 'daddy-clap' : 'daddy-stand') + '.webp';
  pop.querySelector('.coach-title').textContent = step.title || '';
  const prog = pop.querySelector('.coach-progress');
  if (prog) prog.textContent = step.of && step.kind !== 'free' ? ((step.n || 1) + '/' + step.of) : '';
  const lineEl = pop.querySelector('.coach-line');
  const bubbleOwns = !!(step.target && step.kind !== 'free' && step.step !== 'ready' && (!window.KPLearn || window.KPLearn.tipsOn()));
  lineEl.hidden = bubbleOwns;
  lineEl.textContent = bubbleOwns ? '' : (step.line || '');
  const same = pop.dataset.step === step.step && pop.dataset.replay === String(step.replay || 0);
  if (!same) {
    lessonMisses = 0;
    pop.dataset.step = step.step;
    pop.dataset.replay = String(step.replay || 0);
    const nudge = pop.querySelector('#coachNudge');
    if (nudge) nudge.textContent = '';
  }
  const actions = pop.querySelector('.coach-actions');
  const nav = pop.querySelector('.coach-nav');
  const iconNav = '<button type="button" class="btn small ghost" data-act="back" aria-label="Back" title="Back">‹</button>' +
    '<button type="button" class="btn small ghost" data-act="replay" aria-label="Replay" title="Replay">↻</button>' +
    '<button type="button" class="btn small ghost" data-act="skip" aria-label="Skip" title="Skip">»</button>';
  document.body.classList.toggle('train-done', step.step === 'ready');
  if (step.step === 'ready') {
    if (nav) nav.innerHTML = '';
    actions.innerHTML = '<div class="train-badge">TRAINED</div><button type="button" class="btn block" data-act="real">Play your first real game</button><button type="button" class="btn block ghost" data-act="again">Replay lesson</button>';
    lessonSpot(null, false);
  } else if (step.kind === 'free') {
    if (nav) nav.innerHTML = '<button type="button" class="btn small ghost" data-act="home" aria-label="Leave" title="Leave">»</button>';
    actions.innerHTML = '';
    parkCoach(null);
  } else {
    const hear = step.action === 'tap' && !step.target;
    if (nav) nav.innerHTML = iconNav;
    actions.innerHTML = hear ? '<button type="button" class="btn block" data-act="next">Next</button>' : '';
    lessonArm(step);
    parkCoach(lessonTarget(step));
  }
  paintLessonFx();
  syncCoachGap();
}
function syncCoachGap() {
  const pop = document.getElementById('coachPop');
  const docked = !pop || pop.hidden || pop.classList.contains('coach-dock') || pop.style.top === 'auto';
  const next = docked ? '0px' : ((pop.offsetHeight || 0) + 6) + 'px';
  const root = document.documentElement;
  if (root.style.getPropertyValue('--coach-h') === next) return;
  root.style.setProperty('--coach-h', next);
  window.dispatchEvent(new Event('resize'));
}

document.addEventListener('pointerup', () => {
  if (!document.body.classList.contains('train-gate') || !state || !state.practice) return;
  requestAnimationFrame(() => { if (state && state.practice) lessonCloseStray(state.practice); });
}, true);
document.addEventListener('click', (ev) => {
  if (!document.body.classList.contains('train-gate')) return;
  if (ev.target.closest('#coachPop') || ev.target.closest('.coach-live') || ev.target.closest('[data-close]') || ev.target.closest('#trainExit') || ev.target.closest('#trainLeaveSheet')) return;
  const tile = ev.target.closest('.bspace');
  if (state && state.practice && lessonTargetGone(state.practice)) {
    if (state.status !== 'playing') send('practice_skip', {});
    else send('practice_ack', { what: 'missing' });
    ev.preventDefault();
    ev.stopPropagation();
    return;
  }
  lessonNudge();
  if (tile) {
    requestAnimationFrame(() => { if (state && state.practice) lessonCloseStray(state.practice); });
  } else {
    ev.preventDefault();
    ev.stopPropagation();
  }
}, true);
document.addEventListener('click', (ev) => {
  if (!state || !state.practice) return;
  const step = state.practice;
  if (step.action === 'tap' && step.target && ev.target.closest(step.target)) send('practice_ack', { what: 'next' });
  if (ev.target.closest('#hudDeals') && step.step === 'deals') send('practice_ack', { what: 'deals' });
}, false);

window.KPStartPractice = function (kind) {
  const k = kind === 'free' ? 'free' : 'intro';
  const named = ($('nameIn') && $('nameIn').value.trim()) || rememberedName() || 'Learner';
  try { localStorage.setItem('kolopolyName', named); } catch (e) { /* private mode */ }
  markTraining({ seen: true });
  const sheet = document.getElementById('trainSheet');
  if (sheet) sheet.hidden = true;
  const offer = document.getElementById('trainOffer');
  if (offer) offer.hidden = true;
  showView('view-game');
  if (rejoinPending) {
    lessonIntent = { kind: k, replace: true };
    pendingLessonKind = k;
    return;
  }
  if (sessionLive && state && state.code) send('leave', {});
  entrySent = false;
  freshPractice(k);
};
function profileMoney(kobo) { return fmtN(Math.round((Number(kobo) || 0) / 100)); }
function paintProfile(data) {
  let sheet = document.getElementById('profileSheet');
  if (!sheet) {
    sheet = document.createElement('div');
    sheet.id = 'profileSheet';
    document.body.appendChild(sheet);
    sheet.addEventListener('click', (ev) => { if (ev.target === sheet) sheet.hidden = true; });
  }
  const stats = (data && data.stats) || { played: 0, wins: 0, losses: 0, rate: 0, biggest: 0, rivalries: [], recent: [] };
  const payouts = (data && data.payouts) || [];
  const fees = (data && data.fees) || [];
  const credit = (data && data.credit) || [];
  const rows = payouts.map((p) => {
    const word = payoutWords(p)[0];
    const canClaim = p.kind === 'prize' && !p.houseHold && !p.claimed && p.status !== 'claimed' && (p.status === 'ready' || p.status === 'failed');
    const collect = canClaim
      ? '<button type="button" class="btn small" data-collect="' + esc(p.roomCode || '') + '" data-key="' + esc(p.gameKey || '') + '">Collect</button>' : '';
    return '<div class="prof-row"><b>' + esc(p.kind || 'payout') + ' · ' + fmtN(p.amount || 0) + '</b><span>' + esc(word) + '</span>' + collect + '</div>';
  }).join('') || '<p class="caption">No prizes yet.</p>';
  const h2h = (stats.rivalries || []).map((r) => '<div class="prof-row"><b>' + esc(r.name || 'Opponent') + '</b><span>you ' + (r.wins || 0) + ' · them ' + (r.losses || 0) + '</span></div>').join('') || '<p class="caption">No head-to-head yet.</p>';
  const recent = (stats.recent || []).map((g) => '<div class="prof-row"><b>' + (g.won ? 'Win' : 'Loss') + ' · ' + esc(g.roomCode || '') + '</b><span>' + (g.opponents || []).map(esc).join(', ') + '</span></div>').join('') || '<p class="caption">No finished games on this account yet.</p>';
  const spent = credit.filter((e) => (e.kobo || 0) < 0).map((e) => '<div class="prof-row"><b>Entry · ' + profileMoney(-e.kobo) + '</b><span>' + esc(e.roomCode || '') + '</span></div>').join('');
  const feeRows = fees.map((f) => '<div class="prof-row"><b>Entry · ' + fmtN(f.amount || 0) + '</b><span>' + esc(f.status || '') + ' · ' + esc(f.roomCode || '') + '</span></div>').join('');
  const sc = data && data.signupCredit;
  const claimHtml = sc && !sc.claimed && sc.open && !(data && data.signedOut)
    ? '<button type="button" class="btn gold block" id="claimSignupCredit">Claim your free ₦200</button>' +
      '<p class="caption">Free play credit for new accounts, from a ₦20,000 pot. It pays your Lagos seat like money. The credit itself no fit commot as cash; win with it and the prize is real money.</p>'
    : '';
  sheet.hidden = false;
  sheet.innerHTML = '<div class="train-card prof-card"><p class="coach-kicker">My profile</p><h3>' + esc((data && data.email) || 'Your record') + '</h3>' +
    (data && data.signedOut ? '<p>Sign in to see your wallet. Stats stay with the email you play on.</p>' : '') +
    '<h4>Wallet</h4><p class="prof-balance">Play credit ' + profileMoney(data && data.creditKobo) + '</p>' +
    claimHtml +
    rows + spent + feeRows +
    '<h4>Stats</h4><p class="prof-balance">' + stats.played + ' played · ' + stats.wins + ' wins · ' + stats.losses + ' losses · ' + stats.rate + '%</p>' +
    '<p class="caption">Biggest win ' + fmtN(stats.biggest || 0) + '</p>' +
    '<h4>Head to head</h4>' + h2h +
    '<h4>Recent games</h4>' + recent +
    '<button type="button" class="btn block ghost" id="profileClose">Close</button></div>';
  sheet.querySelector('#profileClose').addEventListener('click', () => { sheet.hidden = true; });
  sheet.querySelectorAll('[data-collect]').forEach((b) => b.addEventListener('click', () => {
    collectPrize({ code: b.dataset.collect, prize: { gameKey: b.dataset.key } }, b);
  }));
  const claimBtn = sheet.querySelector('#claimSignupCredit');
  if (claimBtn) claimBtn.addEventListener('click', async () => {
    claimBtn.disabled = true;
    claimBtn.textContent = 'Claiming…';
    try {
      const res = await fetch('/api/credit/claim', { method: 'POST', headers: { Authorization: 'Bearer ' + authToken() } });
      const data = await res.json().catch(() => null);
      if (data && data.ok) {
        toast('Your free ₦200 play credit don land. E go pay your Lagos seat.');
        if (window.KPrefreshHudWallet) window.KPrefreshHudWallet();
        openProfile();
      } else {
        toast(esc((data && data.message) || 'The claim no go through. Try again.'));
        openProfile();
      }
    } catch (e) {
      toast('The claim no go through. Try again.');
      claimBtn.disabled = false;
      claimBtn.textContent = 'Claim your free ₦200';
    }
  });
}
async function openProfile() {
  if (!authToken()) {
    paintProfile({ signedOut: true, email: 'Not signed in', creditKobo: 0, payouts: [], fees: [], stats: { played: 0, wins: 0, losses: 0, rate: 0, biggest: 0, rivalries: [], recent: [] } });
    return;
  }
  try {
    const res = await fetch('/api/profile', { headers: { Authorization: 'Bearer ' + authToken() } });
    const data = await res.json();
    paintProfile(data && data.ok ? data : { signedOut: true, email: 'Sign in again' });
  } catch (e) {
    paintProfile({ signedOut: true, email: 'The house did not answer' });
  }
}
window.KPOpenProfile = openProfile;
window.__kolopolyPaintProfile = paintProfile;
window.KPOpenTraining = function () {
  markTraining({ seen: true });
  let sheet = document.getElementById('trainSheet');
  if (!sheet) {
    sheet = document.createElement('div');
    sheet.id = 'trainSheet';
    document.body.appendChild(sheet);
    sheet.addEventListener('click', (ev) => { if (ev.target === sheet) sheet.hidden = true; });
  }
  const done = !!trainingRecord().done;
  sheet.hidden = false;
  sheet.innerHTML = '<div class="train-card"><p class="coach-kicker">Training Ground</p><h3>Learn the table</h3>' +
    '<p>Big Daddy go teach you on the real board. No stake, nothing to collect.</p>' +
    '<button type="button" class="btn block" id="trainIntro">' + (done ? 'Replay the lesson' : 'Start the lesson') + '</button>' +
    (done ? '<button type="button" class="btn block ghost" id="trainFree">Free practice with bots</button>' : '<p class="caption">Free practice opens after you finish the lesson.</p>') +
    '<button type="button" class="btn block ghost" id="trainClose">Close</button></div>';
  sheet.querySelector('#trainIntro').addEventListener('click', () => window.KPStartPractice('intro'));
  const free = sheet.querySelector('#trainFree');
  if (free) free.addEventListener('click', () => window.KPStartPractice('free'));
  sheet.querySelector('#trainClose').addEventListener('click', () => { sheet.hidden = true; });
};
function paintLearnOffer(offer, onSkip) {
  offer.hidden = false;
  offer.innerHTML = '<div class="train-card learn-offer"><p class="coach-kicker">First time?</p><h3>Learn the table</h3>' +
    '<p>Big Daddy walks you through one short game. No sign-in. No money.</p>' +
    '<button type="button" class="btn block learn-go" id="trainOfferYes">Learn in 2 minutes</button>' +
    '<button type="button" class="learn-skip" id="trainOfferNo">I know how to play</button></div>';
  offer.querySelector('#trainOfferYes').addEventListener('click', () => {
    offer.hidden = true;
    window.__learnHolding = true;
    markTraining({ seen: true });
    window.KPStartPractice('intro');
  });
  offer.querySelector('#trainOfferNo').addEventListener('click', () => {
    offer.hidden = true;
    window.__learnHolding = false;
    markTraining({ seen: true });
    if (onSkip) onSkip();
    if (gateRequired && !authToken()) showSigninScene();
  });
}
function showLearnOffer() {
  const rec = trainingRecord();
  if (rec.seen || rec.done || loadSeat()) return;
  window.__learnHolding = true;
  let offer = document.getElementById('trainOffer');
  if (!offer) {
    offer = document.createElement('div');
    offer.id = 'trainOffer';
    document.body.appendChild(offer);
  }
  paintLearnOffer(offer);
}
function gateTraining(run) {
  const rec = trainingRecord();
  if (rec.seen || rec.done) { run(); return; }
  let offer = document.getElementById('trainOffer');
  if (!offer) {
    offer = document.createElement('div');
    offer.id = 'trainOffer';
    document.body.appendChild(offer);
  }
  window.__learnHolding = true;
  paintLearnOffer(offer, run);
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', showLearnOffer);
else showLearnOffer();
window.__kolopolyShowCard = showCardModal;

// KP13 WS4: per-seat banner copy. The server sends a key + actor +
// params; each client picks the form for its own seat. Short enough to
// stay one line in the slim message bar at 360px in the common cases.
function bannerText(b, mine) {
  const n = b.name || '';
  switch (b.key) {
    case 'opener': return mine ? 'Game don start. Na your turn, ' + n + '.' : 'Game don start. Na ' + n + ' turn.';
    case 'turn': return mine ? 'Na your turn, ' + n + '. Roll the dice.' : 'Na ' + n + ' turn. E dey roll.';
    case 'turn_jail': return mine ? 'Na your turn, ' + n + '. You dey Kirikiri.' : 'Na ' + n + ' turn. E dey Kirikiri.';
    case 'doubles': return mine ? 'Double! Na you go roll again.' : n + ' throw double. E dey roll again.';
    case 'roll_now': return mine ? 'You don free, ' + n + '. Roll the dice.' : n + ' don free. E dey roll now.';
    case 'debt': return mine ? 'You owe ' + b.amount + ' (' + b.reason + '). Sell, mortgage, trade, or declare bankruptcy.' : n + ' owes ' + b.amount + ' (' + b.reason + '). E dey raise the money.';
    case 'rescue': return mine ? 'You win the auction but money no complete. Rescue window: sell, mortgage or borrow. 45 seconds.' : n + ' win the auction but money no complete. Rescue window dey run.';
    default: return '';
  }
}
function renderGame(room) {
  // KP9: no Classic bar. The Classic match clock lives in the header room
  // chip (updateRoomChip); Inflation keeps its phase strip below.
  // Inflation bar
  const infBar = $('infBar');
  if (room.inf) {
    infBar.classList.remove('hidden');
    // KP20: the strip's water chip is a droplet plus the price, so the
    // one line fits whole at 360 (KP19 audit). The full "Pure water ₦X"
    // wording rides the chip's accessible name and title, and stays
    // untouched in the horns, sheets and explainers. The droplet is an
    // inline SVG in the icon wrapper's exact stroke style (icons.js
    // has no drop glyph; KP20's file scope is app.js and style.css).
    const pwAmt = INF7_WATER[room.inf.phase - 1];
    const priceWord = room.inf.index <= 1 ? 'Printed prices' : ('Prices ' + room.inf.index + 'x');
    // The phase name, index and water price stay in the DOM for the
    // gauge, but the bar itself is out of the layout. The clock the
    // player reads is the header chip. Deal Break and contracts live
    // on the Deals sheet, one door.
    infBar.innerHTML = '<span class="ph">' + esc(phaseFace(room.inf.phaseName)) + '</span>' +
      '<span class="idx" title="How dear things don be, against the printed board">' + priceWord + '</span>' +
      '<span class="water-chip" role="img" aria-label="Pure water ₦' + pwAmt + '" title="Pure water ₦' + pwAmt + '"><svg class="ic" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.2c2.9 3.7 6.3 7.5 6.3 11a6.3 6.3 0 1 1-12.6 0c0-3.5 3.4-7.3 6.3-11z"/><path d="M9.3 14.6a2.8 2.8 0 0 0 1.9 3.2"/></svg>₦' + pwAmt + '</span>' +
      '<span class="clk" id="infClock"></span>';
    // The full line (phase, time left, next phase, formula) rides the
    // strip's title and accessible name; the ticker keeps it fresh.
    const stripLine = infStripLine(room);
    infBar.title = stripLine;
    infBar.setAttribute('aria-label', stripLine);
    infBarShownLine = stripLine;
  } else {
    infBar.classList.add('hidden');
    infBar.title = '';
    infBar.removeAttribute('aria-label');
    infBarShownLine = '';
  }
  // KP13 WS4: addressee-directed lines render per seat from the
  // server's structured banner (key + actor), never from one shared
  // string: the actor reads the second person form, everyone else a
  // third person report. Shared factual lines (room.message) stay
  // identical everywhere, which is correct for them. On the shared
  // pass-and-play phone the acting seat is the viewer.
  let msgOut = room.message || '';
  if (room.banner && room.status === 'playing') {
    const mine = room.mode === 'pass' ? room.banner.actorId === actingId() : room.banner.actorId === myId;
    msgOut = bannerText(room.banner, mine);
  }
  $('msgText').textContent = msgOut;
  // WS3 actor cue: a small token disc in the acting player's colour at
  // the left of the message bar.
  const cueEl = $('msgCue');
  if (cueEl) {
    const cueP = room.players.find((p) => p.id === (room.banner && room.banner.actorId != null ? room.banner.actorId : room.turnPlayerId));
    if (cueP && room.status === 'playing') {
      cueEl.style.display = '';
      cueEl.style.background = cueP.color;
      cueEl.innerHTML = window.tokenArt(cueP.token, 22);
    } else cueEl.style.display = 'none';
  }
  // Players strip
  $('playersStrip').innerHTML = room.players.map((p) => {
    const loanMark = room.inf && room.inf.contracts.some((c) => c.type === 'loan' && c.borrower === p.id) ? ' · loan' : '';
    // My own chip carries my Lifeline state in its title: available or
    // spent, no new element on the strip.
    const mineChip = room.inf && p.id === (room.mode === 'pass' ? room.turnPlayerId : myId);
    const chipTitle = mineChip ? (' title="' + (p.lifelineUsed ? 'Lifeline: don use am this match' : 'Lifeline: still dey. E fit cut one big rent back to the printed price') + '"') : '';
    return '<div class="pchip' + (p.id === room.turnPlayerId ? ' turn' : '') + (p.bankrupt ? ' bankrupt' : '') + (p.inJail ? ' jailed' : '') + '"' + chipTitle + '>' +
      '<span class="avatar" style="background:' + p.color + '">' + window.tokenArt(p.token, 22) + '</span>' +
      '<span><span class="nm">' + esc(p.name) + (p.bot ? ' <span class="bot-tag">' + (p.afkTaken ? 'AFK' : 'BOT') + '</span>' : '') + (p.chaosRole ? ' (' + p.chaosRole + ')' : '') + (room.debt && room.debt.playerId === p.id ? ' <span class="sapa-tag" title="Dey raise money: others fit offer a Sapa Deal">SAPA</span>' : '') + '</span> ' +
      '<span class="cash">' + fmtN(p.cash) + '</span><span class="meta"> · ' + p.deeds + ' deeds' + loanMark + '</span></span></div>';
  }).join('');
  // Board legal highlights for build placement
  if (room.buildPlace && room.buildPlace.playerId === actingId()) {
    const set = new Set();
    for (let i = 0; i < window.KP_DATA.BOARD_SIZE; i++) if (window.KPBoard.canBuildHere(room, actingId(), i, room.buildPlace.kind)) set.add(i);
    window.KPBoard.legalSet = set;
  } else window.KPBoard.legalSet = null;
  window.KPBoard.render(room);
  paintHud(room);
  renderWallet(room);
  renderActionBar(room);
  renderAuction(room);
  renderTactical(room);
  renderPause(room);
  renderVote(room);
  renderCoach(room);
  if (window.KPLearn) window.KPLearn.onRoom(room, myId);
  maybeShowModals(room);
  // Pass and play banner on turn change
  if (room.mode === 'pass' && prevTurnPlayer !== null && prevTurnPlayer !== room.turnPlayerId && room.status === 'playing') {
    const np = byId(room.turnPlayerId);
    const b = $('passBanner');
    b.textContent = 'Pass the phone to ' + (np ? np.name : 'the next player');
    b.classList.add('show');
    setTimeout(() => b.classList.remove('show'), 2100);
  }
  prevTurnPlayer = room.turnPlayerId;
}

function paintCash(n) {
  const s = typeof n === 'number' ? fmtN(n) : String(n);
  const w = $('walletCash'); if (w) w.textContent = s;
  const h = $('hudCashAmt'); if (h) h.textContent = s;
}
function renderWallet(room) {
  const fp = focusPlayer();
  const cashBtn = $('hudCashBtn');
  if (!fp) {
    paintCash('Spectating');
    $('walletLabel').textContent = 'YOU DEY WATCH';
    if (cashBtn) cashBtn.classList.remove('warn');
    return;
  }
  $('walletLabel').textContent = (room.mode === 'pass' ? esc(fp.name).toUpperCase() + "'S CASH" : 'YOUR CASH');
  if (cashBtn) cashBtn.classList.toggle('warn', !!(fp.sapa && fp.sapa.warn));
  const target = fp.cash;
  if (displayedCash === null || Math.abs(target - displayedCash) < 1) {
    displayedCash = target;
    paintCash(target);
  } else {
    const from = displayedCash;
    const start = performance.now();
    if (cashAnim) cancelAnimationFrame(cashAnim);
    const stepFn = (t) => {
      const k = Math.min(1, (t - start) / 550);
      displayedCash = Math.round(from + (target - from) * k);
      paintCash(displayedCash);
      if (k < 1) cashAnim = requestAnimationFrame(stepFn);
    };
    cashAnim = requestAnimationFrame(stepFn);
  }
  const sapaSlot = $('sapaSlot');
  if (fp.sapa && fp.sapa.warn) {
    sapaSlot.innerHTML = '<div class="sapa-warn">' + window.icon('alert', 15) + ' Sapa dey near: one bad landing fit cost you ' + fmtN(fp.sapa.exposure) + '. Buy a Pass or arrange a loan before you roll.</div>';
  } else sapaSlot.innerHTML = '';
  // The portrait rail clears the fixed wallet bar by its real height, so
  // nothing hides behind it when the auction card or sapa warning grows it.
  const wb = document.querySelector('.walletbar');
  if (wb) document.documentElement.style.setProperty('--wallet-h', wb.offsetHeight + 'px');
}

// Lesson 4: primary action labels never mutate. The countdown lives in
// its own control beside the button, never inside the label. KP12: that
// control is a progress ring badge overlapping the pill's right end. The
// number span keeps the data-deadline contract the ticker text sweep and
// the beep pulses already speak; the ring itself depletes in the ticker.
const RING_CIRC = 116.24; // 2 * pi * 18.5, the badge's ring radius
function clockChip(deadline) {
  if (!deadline) return '';
  const s = Math.max(0, Math.round((deadline - Date.now()) / 1000));
  return '<span class="timer-ring" data-ring-deadline="' + deadline + '" role="timer" aria-label="' + s + ' seconds left">' +
    '<svg viewBox="0 0 42 42" aria-hidden="true"><circle class="ring-bg" cx="21" cy="21" r="18.5"></circle>' +
    '<circle class="ring-fg" cx="21" cy="21" r="18.5"></circle></svg>' +
    '<span class="ring-num" data-deadline="' + deadline + '">' + s + 's</span></span>';
}
function renderActionBar(room) {
  const bar = $('actionBar');
  const sec = $('secondaryBar');
  const A = actingId();
  const me = byId(A);
  const turn = byId(room.turnPlayerId);
  let html = '';
  if (spectator || !me) {
    html = '<p class="caption" style="align-self:center;">You dey watch this game as spectator.</p>';
  } else if (room.status === 'ended') {
    html = room.practice ? '' : '<p class="caption" style="align-self:center;">Game don finish. See the final table.</p>';
  } else if (room.auction) {
    html = '';
  } else if (room.debt) {
    if (room.debt.playerId === me.id) {
      html = '<button class="btn" id="abManage">' + window.icon('book', 18) + ' Raise money</button>' +
        '<button class="btn red" id="abBankrupt">' + (bankruptArmed ? 'Tap again: confirm bankruptcy' : window.icon('alert', 18) + ' Bankruptcy') + '</button>';
    } else {
      const d = byId(room.debt.playerId);
      html = '<div class="raise-offer"><p class="caption">' + esc(d ? d.name : 'A player') + ' dey raise ' + fmtN(room.debt.amount) + ' (' + esc(room.debt.reason) + ').</p>';
      if (room.mode !== 'pass' && !spectator && me && !me.bankrupt && !room.sapaOffer && d && sapaDeedsOf(room, d.id).length) {
        html += '<button class="btn gold" id="abSapa">Buy deed</button>';
      }
      html += '</div>';
    }
  } else if (room.buildPlace && room.buildPlace.playerId === me.id) {
    html = '<p class="caption" style="align-self:center;">You win the last ' + room.buildPlace.kind + '. Tap a highlighted street to place am.</p>';
  } else if (room.turnPlayerId !== me.id && room.mode !== 'pass') {
    // Not my turn: no card under the board, in any state. The message
    // bar names whose turn it is, and the dock collapses (turn-wait)
    // until play comes back to me.
    html = '';
  } else {
    // My action (online: me; pass: the turn player, acting through this phone)
    const actor = room.mode === 'pass' ? turn : me;
    if (actor.pendingChoice != null) {
      html = '<p class="caption" style="align-self:center;">You carry a mortgaged deed choice. Settle am for the popup first.</p>';
    } else if (room.phase === 'roll') {
      html = '<button class="btn green" id="abRoll">' + window.icon('dice', 20) + ' Roll dice</button>' + clockChip(room.turnDeadline);
      // Hustle (Inflation only): one extra action beside Roll on my own
      // roll step, never a permanent HUD piece. The server re-validates
      // every limit; this only decides whether the door shows.
      if (room.inf && !room.pendingBill && !room.hustle) {
        const caps = hustleCaps(room);
        const attempts = actor.hustleAttempts || 0;
        const targets = hustleTargets(room, actor);
        if (attempts >= caps.maxAttempts) {
          html += '<button class="btn ghost" id="abHustle" disabled title="You don use all your Hustle attempts for this match.">' + window.icon('spark', 18) + ' Hustle ' + attempts + '/' + caps.maxAttempts + '</button>';
        } else if (!targets.length) {
          html += '<button class="btn ghost" id="abHustle" disabled title="Nobody hold reach ' + fmtN(caps.targetMinCash) + ' cash wey dem no dey Kirikiri.">' + window.icon('spark', 18) + ' Hustle</button>';
        } else {
          html += '<button class="btn ghost" id="abHustle">' + window.icon('spark', 18) + ' Hustle' + ((actor.hustleHeat || 0) > 0 ? ' <span class="heat-pill">Heat ' + actor.hustleHeat + '/' + (caps.heatLimit || 3) + '</span>' : '') + '</button>';
        }
      }
    } else if (room.phase === 'jail') {
      html = '<button class="btn" id="abJailPay">Pay bail ' + fmtN((room.fees && room.fees.bail) || 50000) + '</button>' +
        (actor.goojf > 0 ? '<button class="btn" id="abJailCard">' + window.icon('card', 18) + ' Use Get Out card</button>' : '') +
        '<button class="btn green" id="abJailRoll">' + window.icon('dice', 20) + ' Roll for double</button>';
    } else if (room.phase === 'buy') {
      const price = room.buyPrice != null ? room.buyPrice : (room.buySpace != null ? roomAmount(room.buySpace) : 0);
      html = '<button class="btn green" id="abBuy">' + window.icon('check', 18) + ' Buy ' + fmtN(price) + '</button>' +
        '<button class="btn ghost" id="abDecline">' + window.icon('gavel', 18) + ' Send to auction</button>';
    } else if (room.phase === 'tax') {
      const quote = room.taxQuote || { flat: 200000, percent: Math.floor((actor.netWorth || 0) * 0.10), showPercent: true };
      html = '<button class="btn" id="abTaxFlat">Pay flat ' + fmtN(quote.flat) + '</button>' +
        (quote.showPercent ? '<button class="btn" id="abTaxPct">Pay 10%: ' + fmtN(quote.percent) + '</button>' : '<p class="caption">10% pass the flat bill, so flat na the only choice.</p>');
    } else if (room.phase === 'end') {
      html = '<button class="btn dark" id="abEnd">End turn</button>' + clockChip(room.turnDeadline);
    } else {
      html = '<p class="caption" style="align-self:center;">Wait small…</p>';
    }
  }
  bar.innerHTML = html;
  const view = document.getElementById('view-game');
  const waitingOut = !!(view && me && !spectator && room.mode !== 'pass' && room.status === 'playing' && !room.auction && !room.debt && room.turnPlayerId !== me.id && !(room.practice && room.practice.kind !== 'free' && !room.practice.ended));
  if (view) {
    view.classList.toggle('turn-wait', waitingOut);
    view.classList.toggle('turn-offer', !!bar.querySelector('#abSapa'));
  }
  const wire = (id, fn) => { const el = $(id); if (el) el.addEventListener('click', fn); };
  wire('abRoll', () => sendAs('roll', {}));
  wire('abHustle', () => openHustleSheet(room));
  wire('abSapa', () => openSapaOfferSheet(room));
  wire('abJailPay', () => sendAs('jail_pay', {}));
  wire('abJailCard', () => sendAs('jail_card', {}));
  wire('abJailRoll', () => sendAs('jail_roll', {}));
  wire('abBuy', () => { sendAs('buy', {}); }); // KP14: the buy sound fires on the deed feed entry, not the tap
  wire('abDecline', () => sendAs('decline', {}));
  wire('abTaxFlat', () => sendAs('tax_choice', { choice: 'flat' }));
  wire('abTaxPct', () => sendAs('tax_choice', { choice: 'percent' }));
  wire('abEnd', () => { bankruptArmed = false; sendAs('end_turn', {}); });
  wire('abManage', () => openMyDeeds());
  wire('abBankrupt', () => {
    if (!bankruptArmed) { bankruptArmed = true; renderActionBar(room); setTimeout(() => { bankruptArmed = false; if (state) renderActionBar(state); }, 3500); return; }
    bankruptArmed = false;
    sendAs('declare_bankruptcy', {});
  });
  // Secondary row (KP9): a bottom-nav icon bar. IconSax glyphs (vendored
  // under public/icons/, mapped through the icons.js helper) over 11px
  // labels. Ids, wiring and the two-tap armed states are exactly the ones
  // the old text buttons carried.
  const ubtn = (id, ic, label, armed) =>
    '<button class="ubtn' + (armed ? ' armed' : '') + '" id="' + id + '">' +
    '<span class="u-ic">' + window.icon(ic, 21) + '</span>' +
    '<span class="u-lb">' + label + '</span></button>';
  let secHtml = ubtn('sbDeeds', 'docText', 'Deeds');
  secHtml += ubtn('sbLog', 'book', 'Log');
  if (!spectator && me && room.status === 'playing') secHtml += ubtn('sbEmote', 'messages', 'Talk');
  // Lesson 11: a way out, with an honest two tap confirm. The host also
  // carries the room ending option.
  if (!spectator && me && !me.bankrupt && room.status === 'playing' && !room.paid) {
    secHtml += ubtn('sbCards', 'card', 'Cards', false);
  }
  // A seated player confirms Leave. A spectator, a bankrupt seat, and a
  // finished table get Leave immediately: it goes home and drops the watch.
  const seatedLeave = !spectator && me && !me.bankrupt && (room.status === 'playing' || room.status === 'countdown');
  const homeLeave = spectator || !me || (me && me.bankrupt) || room.status === 'ended';
  if (seatedLeave) {
    secHtml += ubtn('sbLeave', 'logout', leaveArmed ? 'Sure?' : 'Leave', leaveArmed);
    if (myId === room.hostId && !room.paid && room.status === 'playing') secHtml += ubtn('sbEndRoom', 'tickCircle', endRoomArmed ? 'Sure?' : 'End', endRoomArmed);
  } else if (homeLeave && room.status !== 'lobby') {
    secHtml += ubtn('sbLeave', 'logout', 'Leave', false);
  }
  sec.innerHTML = secHtml;
  wire('sbDeeds', () => openMyDeeds());
  wire('sbLog', () => openGist());
  wire('sbEmote', () => openEmoteWheel(room));
  wire('sbCards', () => {
    const rewards = window.KPRewards && window.KPRewards.current;
    const cards = (rewards && rewards.cards) || {};
    const names = { bail: 'Bail card', shield: 'Area Boys rent shield', double: 'Double Alert', dash: 'Danfo dash' };
    const rows = Object.keys(names).filter((id) => cards[id] > 0).map((id) =>
      '<button class="btn block" type="button" data-play-card="' + id + '" style="margin-top:8px;">' + names[id] + ' · ' + cards[id] + '</button>'
    ).join('');
    const sheet = $('listSheet');
    sheet.innerHTML = '<div class="grab"></div><h3 class="title">Power cards</h3><p class="caption">One card for this match. Free tables only.</p>' +
      (rows || '<p class="caption">You no hold a card yet. Open a pack on the shelf.</p>') +
      '<button class="btn ghost block mt8" data-close="1">Close</button>';
    $('listScrim').classList.add('show');
    wireSheetButtons(sheet, myId);
    sheet.querySelectorAll('[data-play-card]').forEach((b) => b.addEventListener('click', () => {
      send('play_card', { card: b.dataset.playCard });
      closeScrim('listScrim');
    }));
  });
  wire('sbLeave', () => {
    if (spectator || !me || me.bankrupt || room.status === 'ended') {
      leaveArmed = false;
      send('leave', {});
      clearSeat();
      releaseWakeLock();
      setTimeout(() => location.reload(), 200);
      return;
    }
    if (!leaveArmed) { leaveArmed = true; renderActionBar(room); setTimeout(() => { leaveArmed = false; if (state) renderActionBar(state); }, 4000); return; }
    leaveArmed = false;
    sendAs('resign', {});
    // A practice table stays on the finish card. A real game leaves
    // at once. Pass-and-play keeps the shared phone in the room.
    if (room.practice) return;
    if (room.mode !== 'pass') { clearSeat(); setTimeout(() => location.reload(), 250); }
  });
  wire('sbEndRoom', () => {
    if (!endRoomArmed) { endRoomArmed = true; renderActionBar(room); setTimeout(() => { endRoomArmed = false; if (state) renderActionBar(state); }, 4000); return; }
    endRoomArmed = false;
    send('end_room', {});
  });
}
// ---------------------------------------------------------------------------
// Hustle (Inflation only, docs/INFLATION-7.md section 3). The amounts the
// sheet shows are computed with the contract's own formula from the caps
// the server publishes in state.inf.hustleCaps; the server recomputes
// and validates everything when hustle_start lands.
// ---------------------------------------------------------------------------
const HUSTLE_FALLBACK = { maxAttempts: 6, cap: 200000, targetMinCash: 50000, pct: 12, minAmount: 20000, pairCap: 3, heatLimit: 3, windowSecs: 4, bigShare: 0.2, bigMaxPct: 25, finePct: 25, fineMin: 10000, fineMax: 50000, odds: { open: 0.55, defended: 0.25, timeout: 0.55 } };
function hustleFineAt(amount, caps) { return Math.min(caps.fineMax, Math.max(caps.fineMin, Math.floor(amount * caps.finePct / 100))); }
function hustleCaps(room) {
  return Object.assign({}, HUSTLE_FALLBACK, (room.inf && room.inf.hustleCaps) || {});
}
function hustleGrab(target, caps) {
  return Math.min(caps.cap, Math.max(caps.minAmount, Math.floor(target.cash * caps.pct / 100)));
}
function hustleTargets(room, actor) {
  const caps = hustleCaps(room);
  return room.players.filter((p) => p.id !== actor.id && !p.bankrupt && !p.resigned && !p.inJail && !p.hustleShielded && p.cash >= caps.targetMinCash);
}
const oddsPct = (x) => Math.round(x * 100) + '%';
function openHustleSheet(room) {
  const actor = room.mode === 'pass' ? byId(room.turnPlayerId) : byId(myId);
  if (!actor || !room.inf) return;
  const caps = hustleCaps(room);
  const attempts = actor.hustleAttempts || 0;
  const targets = hustleTargets(room, actor);
  const heat = actor.hustleHeat || 0;
  const rows = targets.map((t) => {
    const amount = hustleGrab(t, caps);
    const big = Math.min(amount * 2, Math.floor(t.cash * caps.bigMaxPct / 100), caps.cap * 2);
    return '<div class="contract-row"><div class="grow"><b>' + esc(t.name) + '</b> <span class="caption">hold ' + fmtN(t.cash) + '</span>' +
      '<p class="caption" style="margin-top:2px;">Win: <b>' + fmtN(amount) + '</b>. Big Grab: <b>' + fmtN(big) + '</b>. Caught: fine <b>' + fmtN(Math.min(hustleFineAt(amount, caps), actor.cash)) + '</b> to the Owambe pot, Heat +1.</p></div>' +
      '<button class="btn small" data-hustle-target="' + t.id + '">Hustle am</button></div>';
  }).join('');
  $('listSheet').innerHTML = '<div class="grab"></div><h3 class="title">' + window.icon('spark', 18) + ' Hustle</h3>' +
    '<p class="caption" style="margin-top:4px;">Game cash only. Pick a player wey hold cash: you fit collect ' + caps.pct + '% of their cash (min ' + fmtN(caps.minAmount) + ', max ' + fmtN(caps.cap) + '). Some wins na <b>Big Grab</b>: double. Dem get ' + caps.windowSecs + ' seconds to guard.</p>' +
    '<p class="caption" style="margin-top:6px;">Chance: <b>' + oddsPct(caps.odds.open) + '</b> if dem leave am, <b>' + oddsPct(caps.odds.defended) + '</b> if dem guard, <b>' + oddsPct(caps.odds.timeout) + '</b> if dem no answer (no answer = no guard). If dem catch you, you pay a fine (' + caps.finePct + '% of the stake, ' + fmtN(caps.fineMin) + ' to ' + fmtN(caps.fineMax) + ') into the Owambe pot and your Heat go up. <b>Heat ' + heat + '/' + caps.heatLimit + '</b>: reach ' + caps.heatLimit + ' and police carry you go Kirikiri.</p>' +
    '<p class="caption" style="margin-top:6px;">Attempts left: <b>' + Math.max(0, caps.maxAttempts - attempts) + '</b> of ' + caps.maxAttempts + '. Max ' + caps.pairCap + ' hustles on the same person. Whoever you hustle get one round of cover. Your Lifeline: ' + (actor.lifelineUsed ? 'don use am' : 'still dey') + '.</p>' +
    '<div class="mt8">' + (rows || '<p class="caption">No target dey: nobody hold reach ' + fmtN(caps.targetMinCash) + ' cash outside Kirikiri, or dem still get cover.</p>') + '</div>' +
    '<div class="btnrow"><button class="btn ghost" data-close="1">Close</button></div>';
  $('listScrim').classList.add('show');
  wireSheetButtons($('listSheet'), myId);
  $('listSheet').querySelectorAll('[data-hustle-target]').forEach((b) => b.addEventListener('click', () => {
    sendAs('hustle_start', { targetId: Number(b.dataset.hustleTarget) });
    closeScrim('listScrim');
  }));
}

// ---------------------------------------------------------------------------
// board28 fun layer (docs/BOARD28-HUSTLE-OWAMBE.md): Owambe Rush overlay,
// missed turn toast, Hustle results, Sapa Deals. The server is the only
// judge; these views only show what state says and send intents.
// ---------------------------------------------------------------------------
const funSeen = { hustle: null, owambe: null, missed: null, sapa: null, rushSeen: null };
let rushLocal = null; // { id, state, opensAt, closesAt } on THIS phone's clock
function reducedMotion() {
  try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return false; }
}
function funMoments(room, prev) {
  if (!room || room.status !== 'playing') return;
  const first = !prev; // a fresh join or reconnect never replays old news
  const nm = (id) => { const p = byId(id); return p ? esc(p.name) : 'Somebody'; };
  const mine = (id) => id === (room.mode === 'pass' ? actingId() : myId);
  const hr = room.hustleResult;
  if (hr && funSeen.hustle !== hr.id) {
    const stale = first || funSeen.hustle == null && Date.now() - hr.at > 8000;
    funSeen.hustle = hr.id;
    if (!stale) {
      const caps = hustleCaps(room);
      if (hr.outcome === 'big') {
        toast({ html: '<b>BIG GRAB!</b> ' + nm(hr.from) + ' hustle ' + fmtN(hr.amount) + ' from ' + nm(hr.to) + '. Omo!', ms: 5200 });
        sfx.cheer && sfx.cheer();
        if (!reducedMotion()) buzz([40, 40, 80]);
      } else if (hr.outcome === 'win') {
        toast({ html: '<b>Hustle land!</b> ' + nm(hr.from) + ' collect ' + fmtN(hr.amount) + ' from ' + nm(hr.to) + '.', ms: 4500 });
        sfx.credit && mine(hr.from) && sfx.credit(hr.amount);
      } else if (hr.outcome === 'jailed') {
        toast({ html: '<b>Police don catch am!</b> ' + nm(hr.from) + ' fail ' + caps.heatLimit + ' hustles: ' + fmtN(hr.fine || 0) + ' fine and straight to Kirikiri.', ms: 5200 });
      } else {
        toast({ html: (hr.outcome === 'defended' ? '<b>Guarded!</b> ' + nm(hr.to) + ' guard their money.' : '<b>Caught!</b> ' + nm(hr.to) + ' catch ' + nm(hr.from) + '.') +
          ' ' + nm(hr.from) + ' pay ' + fmtN(hr.fine || 0) + ' fine to the Owambe pot. Heat ' + hr.heat + '/' + caps.heatLimit + '.', ms: 4200 });
      }
    }
  }
  const orz = room.owambeResult;
  if (orz && funSeen.owambe !== orz.id) {
    const stale = first;
    funSeen.owambe = orz.id;
    if (!stale) {
      if (orz.winnerId != null) {
        toast({ html: '<b>' + nm(orz.winnerId) + ' won ' + fmtN(orz.amount) + '!</b> Owambe Rush, ' + Math.round((orz.reactionMs || 0)) + 'ms after GRAB.', ms: 5200 });
        if (mine(orz.winnerId)) { sfx.cheer && sfx.cheer(); if (!reducedMotion()) buzz([60, 40, 120]); }
      } else toast('Nobody grab the Owambe pot. E roll over, e dey grow.');
    }
  }
  const mt = room.missedTurn;
  if (mt && funSeen.missed !== mt.at) {
    const stale = first;
    funSeen.missed = mt.at;
    if (!stale) {
      toast({ html: mine(mt.playerId)
        ? '<b>You miss your turn.</b> Time finish: ' + fmtN(mt.fee) + ' fee enter the Owambe pot and the turn pass.'
        : '<b>' + nm(mt.playerId) + ' miss their turn.</b> ' + fmtN(mt.fee) + ' missed turn fee enter the Owambe pot.', ms: 4500 });
    }
  }
  const sr = room.sapaResult;
  if (sr && funSeen.sapa !== sr.id + ':' + sr.outcome) {
    const stale = first;
    funSeen.sapa = sr.id + ':' + sr.outcome;
    if (!stale && (mine(sr.from) || mine(sr.to) || sr.outcome === 'accepted')) {
      toast(sr.outcome === 'accepted' ? '<b>Sapa Deal done.</b> ' + nm(sr.to) + ' take ' + fmtN(sr.cash || 0) + ' from ' + nm(sr.from) + ' for the deed(s).'
        : sr.outcome === 'declined' ? 'Sapa Deal declined. ' + nm(sr.to) + ' go raise the money another way.'
        : sr.outcome === 'timeout' ? 'Sapa Deal no get answer in time. E don lapse.' : 'Sapa Deal don close.');
    }
  }
}

// Owambe Rush: a big countdown while the pot is "COMING", then a big GRAB
// button. First tap the server processes wins; early taps are refused
// without lockout. Spectators only watch.
function renderOwambe(room) {
  let el = $('owambeRush');
  const r = room && room.status === 'playing' ? room.owambe : null;
  if (!r) {
    rushLocal = null;
    if (el) { el.classList.remove('show'); el.innerHTML = ''; }
    return;
  }
  const rules = room.owambeRules || { comingSecs: 3, openSecs: 8 };
  const t = Date.now();
  if (!rushLocal || rushLocal.id !== r.id) rushLocal = { id: r.id, state: null };
  if (rushLocal.state !== r.state) {
    rushLocal.state = r.state;
    if (r.state === 'coming') { rushLocal.opensAt = t + rules.comingSecs * 1000; rushLocal.closesAt = rushLocal.opensAt + rules.openSecs * 1000; }
    else { rushLocal.closesAt = t + rules.openSecs * 1000; }
  }
  if (!el) {
    el = document.createElement('div'); el.id = 'owambeRush';
    el.setAttribute('role', 'dialog'); el.setAttribute('aria-live', 'assertive');
    document.body.appendChild(el);
  }
  const open = r.state === 'open';
  const secs = Math.max(0, Math.ceil(((open ? rushLocal.closesAt : rushLocal.opensAt) - t) / 1000));
  const sig = r.id + '|' + r.state + '|' + room.pot + '|' + (room.mode === 'pass') + '|' + spectator;
  if (el.dataset.sig !== sig) {
    el.dataset.sig = sig;
    let btns = '';
    if (!spectator) {
      if (room.mode === 'pass') {
        btns = '<div class="rush-btns">' + room.players.filter((p) => !p.bankrupt && !p.resigned).map((p) =>
          '<button class="rush-grab" data-rush-as="' + p.id + '" style="--own:' + p.color + '"' + (open ? '' : ' aria-disabled="true"') + '>GRAB<small>' + esc(p.name) + '</small></button>').join('') + '</div>';
      } else {
        const me = byId(myId);
        if (me && !me.bankrupt && !me.resigned) btns = '<div class="rush-btns"><button class="rush-grab" data-rush-as=""' + (open ? '' : ' aria-disabled="true"') + '>GRAB</button></div>';
      }
    }
    el.innerHTML = '<div class="rush-card' + (open ? ' open' : '') + '">' +
      '<div class="rush-kicker">' + (open ? 'GRAB AM NOW!' : 'OWAMBE POT DEY COME') + '</div>' +
      '<div class="rush-pot">' + fmtN(room.pot) + '</div>' +
      '<div class="rush-count" id="rushCount">' + secs + '</div>' +
      '<div class="rush-line">' + (open ? 'First tap carry everything. Fight for your life!' : 'Wait for GRAB. Early tap no count.') + '</div>' +
      btns + '</div>';
    el.querySelectorAll('[data-rush-as]').forEach((b) => b.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (!state || !state.owambe || state.owambe.state !== 'open') { b.classList.add('nope'); setTimeout(() => b.classList.remove('nope'), 250); return; }
      const o = { rushId: state.owambe.id };
      if (b.dataset.rushAs) o.as = Number(b.dataset.rushAs);
      send('owambe_grab', o);
      b.classList.add('tapped');
    }));
    if (open) { sfx.horn && sfx.horn(); if (!reducedMotion()) buzz(60); }
  } else {
    const c = $('rushCount'); if (c) c.textContent = String(secs);
  }
  el.classList.toggle('reduced', reducedMotion());
  el.classList.add('show');
}
setInterval(() => { if (state && state.owambe) renderOwambe(state); }, 250);

// Sapa Deals: while a player raises money for a debt, the others can offer
// cash for deeds. One offer at a time; the debtor answers before the timer.
function sapaDeedsOf(room, pid) {
  const out = [];
  for (let i = 0; i < window.KP_DATA.BOARD_SIZE; i++) {
    const pr = room.props[i];
    const sp = window.KP_DATA.SPACES[i];
    if (!pr || pr.o !== pid || pr.pl) continue;
    if (sp.type === 'street' && room.props.some((q, j) => q && q.b > 0 && window.KP_DATA.SPACES[j].group === sp.group)) continue;
    out.push(i);
  }
  return out;
}
function openSapaOfferSheet(room) {
  const d = room.debt && byId(room.debt.playerId);
  const me = byId(myId);
  if (!d || !me) return;
  const deeds = sapaDeedsOf(room, d.id);
  const pick = new Set();
  const draw = () => {
    const suggested = [...pick].reduce((a, i) => a + Math.floor((window.KP_DATA.SPACES[i].price || 0) * (room.props[i].m ? 0.5 : 0.8)), 0);
    $('listSheet').innerHTML = '<div class="grab"></div><h3 class="title">' + window.icon('swapH', 18) + ' Sapa Deal for ' + esc(d.name) + '</h3>' +
      '<p class="caption" style="margin-top:4px;">' + esc(d.name) + ' dey raise <b>' + fmtN(room.debt.amount) + '</b>. Offer cash for their deed(s). Dem get small time to accept; if dem no answer, the normal raise or bankrupt road continue.</p>' +
      '<div class="sapa-deeds">' + (deeds.map((i) => {
        const sp = window.KP_DATA.SPACES[i];
        return '<button class="sapa-deed' + (pick.has(i) ? ' on' : '') + '" data-sapa-deed="' + i + '"><b>' + esc(sp.name) + '</b><span>' + fmtN(sp.price) + (room.props[i].m ? ' · mortgaged' : '') + '</span></button>';
      }).join('') || '<p class="caption">No deed wey fit move now (buildings or loan pledge).</p>') + '</div>' +
      '<label class="caption" style="display:block;margin-top:8px;">Your offer (you hold ' + fmtN(me.cash) + ')</label>' +
      '<input id="sapaCash" class="input" type="number" inputmode="numeric" min="1000" step="1000" value="' + Math.min(me.cash, suggested || 0) + '">' +
      '<div class="btnrow"><button class="btn green" id="sapaSend"' + (pick.size ? '' : ' disabled') + '>Send offer</button><button class="btn ghost" data-close="1">Close</button></div>';
    wireSheetButtons($('listSheet'), myId);
    $('listSheet').querySelectorAll('[data-sapa-deed]').forEach((b) => b.addEventListener('click', () => {
      const i = Number(b.dataset.sapaDeed);
      if (pick.has(i)) pick.delete(i); else pick.add(i);
      draw();
    }));
    const sendBtn = $('sapaSend');
    if (sendBtn) sendBtn.addEventListener('click', () => {
      send('sapa_offer', { to: d.id, spaces: [...pick], cash: Math.floor(Number($('sapaCash').value) || 0) });
      closeScrim('listScrim');
    });
  };
  draw();
  $('listScrim').classList.add('show');
}
function sapaTacticalHTML(room) {
  const o = room.sapaOffer;
  if (!o || spectator) return '';
  const A = room.mode === 'pass' ? actingId() : myId;
  const from = byId(o.from), to = byId(o.to);
  const names = o.spaces.map((i) => esc(window.KP_DATA.SPACES[i].name)).join(', ');
  const clock = '<span class="turn-timer" data-deadline="' + o.endsAt + '">' + Math.max(0, Math.round((o.endsAt - Date.now()) / 1000)) + 's</span>';
  if (o.to === A || (room.mode === 'pass' && o.to === room.debt?.playerId)) {
    return '<div class="auction-card tactical-card">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;"><b class="title" style="font-size:17px;">' + window.icon('swapH', 18) + ' Sapa Deal</b>' + clock + '</div>' +
      '<p style="margin:6px 0 0;"><b>' + esc(from ? from.name : 'A player') + '</b> offer <b>' + fmtN(o.cash) + '</b> for <b>' + names + '</b>.</p>' +
      '<div class="btnrow" style="margin-top:9px;"><button class="btn green" id="sapaYes">Accept ' + fmtN(o.cash) + '</button><button class="btn ghost" id="sapaNo">Decline</button></div>' +
      '<p class="caption" style="margin-top:6px;">No answer = declined. Your debt clock no stop.</p></div>';
  }
  if (o.from === A) {
    return '<div class="auction-card tactical-card"><div style="display:flex;justify-content:space-between;align-items:center;"><b>Sapa Deal sent</b>' + clock + '</div>' +
      '<p class="caption" style="margin:6px 0 0;">' + esc(to ? to.name : 'They') + ' dey decide on ' + fmtN(o.cash) + ' for ' + names + '.</p></div>';
  }
  return '';
}
function wireSapaTactical(room) {
  const o = room.sapaOffer;
  const y = $('sapaYes'); if (y) y.addEventListener('click', () => { const m = { offerId: o.id, accept: true }; if (room.mode === 'pass') m.as = o.to; send('sapa_answer', m); });
  const n = $('sapaNo'); if (n) n.addEventListener('click', () => { const m = { offerId: o.id, accept: false }; if (room.mode === 'pass') m.as = o.to; send('sapa_answer', m); });
}

// ---------------------------------------------------------------------------
// Smart auto-end: when the turn player has nothing left to decide, the turn
// passes by itself after a short visible countdown on the End turn button.
// Any touch from that player holds the turn (the management window stays:
// building, trades, contracts and mortgage decisions all block or cancel
// it). This is only the client's own end_turn intent on a timer; the server
// rules and the 60s turn timer backstop are untouched.
// ---------------------------------------------------------------------------
const AUTO_END_MS = 6000;
let autoEnd = null; // { key, deadline }

function autoEndSheetOpen() {
  return !!document.querySelector('.scrim.show, .overlay.show');
}
function autoEndBuildAvailable(room, actor) {
  // A build counts as available when the placement is legal (full set, even
  // build, nothing mortgaged or pledged), the bank still has the building,
  // and the player can pay the printed cost. Printed cost is the floor in
  // every mode: Inflation multiplies it by a die of 1 or more, so a player
  // who cannot pay printed cannot build at all, and one who can might.
  const D = window.KP_DATA;
  for (let i = 0; i < D.SPACES.length; i++) {
    const sp = D.SPACES[i];
    if (!sp || sp.type !== 'street') continue;
    if (actor.cash < (sp.duplex || 0)) continue;
    if (room.duplexSupply > 0 && window.KPBoard.canBuildHere(room, actor.id, i, 'duplex')) return true;
    if (room.mansionSupply > 0 && window.KPBoard.canBuildHere(room, actor.id, i, 'mansion')) return true;
  }
  return false;
}
function autoEndBlocked(room) {
  if (!room || room.status !== 'playing' || room.paused || spectator) return true;
  if (room.practice && room.practice.kind !== 'free' && room.practice.action !== 'free') return true;
  const actor = byId(room.turnPlayerId);
  if (!actor || actor.bankrupt) return true;
  if (actingId() !== room.turnPlayerId) return true; // only the turn player's own client arms it
  if (room.phase !== 'end') return true; // doubles and roll-again live in the roll phase
  if (room.auction || room.debt || room.buildPlace || room.trade) return true;
  if (room.pendingBill || room.hustle) return true;
  if (actor.pendingChoice != null) return true;
  if (room.inf && (room.inf.proposal || room.inf.loanDecision || room.inf.dealBreakEndsAt)) return true;
  if (autoEndSheetOpen()) return true;
  if (autoEndBuildAvailable(room, actor)) return true;
  if (room.turnDeadline && room.turnDeadline - Date.now() < AUTO_END_MS + 1500) return true;
  if (!$('abEnd')) return true;
  return false;
}
function autoEndStrip() {
  const btn = $('abEnd');
  if (btn) { const f = btn.querySelector('.autoend-fill'); if (f) f.remove(); }
  const lbl = $('autoEndLabel');
  if (lbl) lbl.remove();
}
function autoEndCancel() {
  if (!autoEnd) return;
  autoEnd = null;
  autoEndStrip();
}
function autoEndPaint() {
  const btn = $('abEnd');
  if (!btn || !autoEnd) return;
  const left = Math.max(0, autoEnd.deadline - Date.now());
  if (!btn.querySelector('.autoend-fill')) {
    const f = document.createElement('span');
    f.className = 'autoend-fill';
    btn.appendChild(f);
  }
  btn.querySelector('.autoend-fill').style.width = (left / AUTO_END_MS * 100) + '%';
  let lbl = $('autoEndLabel');
  if (!lbl) {
    lbl = document.createElement('span');
    lbl.className = 'autoend-label';
    lbl.id = 'autoEndLabel';
    $('actionBar').appendChild(lbl);
  }
  lbl.textContent = 'Turn go pass by itself in ' + Math.ceil(left / 1000) + 's · touch anything make e wait';
}
function autoEndEvaluate() {
  const room = state;
  if (!room || autoEndBlocked(room)) { autoEndCancel(); return; }
  const key = room.turnPlayerId + '|' + (room.turnDeadline || 'x');
  if (autoEnd && autoEnd.key === key) {
    if (Date.now() >= autoEnd.deadline) {
      autoEndCancel();
      bankruptArmed = false;
      sendAs('end_turn', {});
      return;
    }
    autoEndPaint();
    return;
  }
  autoEnd = { key, deadline: Date.now() + AUTO_END_MS };
  autoEndPaint();
}
setInterval(autoEndEvaluate, 100);
// Any real touch or key press by the player holds the turn: cancel at once.
// State pushes do not fire these, so the countdown survives re-renders; a
// touch that opens a sheet also keeps it blocked while the sheet is up.
document.addEventListener('pointerdown', () => autoEndCancel(), true);
document.addEventListener('keydown', () => autoEndCancel(), true);

function roomAmount(i) { return window.KP_DATA.SPACES[i].price || 0; }

let auctionAnchor = null;
function stableAuctionEnds(a) {
  const key = a.kind + ':' + (a.space == null ? '' : a.space);
  if (!auctionAnchor || auctionAnchor.key !== key) auctionAnchor = { key, endsAt: a.endsAt };
  else if (a.endsAt > auctionAnchor.endsAt + 8000) auctionAnchor = { key, endsAt: a.endsAt };
  else if (a.endsAt < auctionAnchor.endsAt) auctionAnchor.endsAt = a.endsAt;
  return auctionAnchor.endsAt;
}
function renderAuction(room) {
  const slot = $('auctionSlot');
  const overlay = $('auctionOverlay');
  const a = room.auction;
  if (!a) {
    auctionAnchor = null;
    if (slot) slot.innerHTML = '';
    if (overlay) { overlay.classList.remove('show'); overlay.innerHTML = ''; }
    return;
  }
  const space = a.kind === 'deed' ? window.KP_DATA.SPACES[a.space] : null;
  const label = space ? space.name : (a.kind === 'duplex' ? 'The last duplex' : 'The last mansion');
  const high = a.highBidder ? byId(a.highBidder) : null;
  const bidder = room.mode === 'pass' ? (bidAs != null ? bidAs : room.turnPlayerId) : myId;
  const canBid = !spectator && a.eligible.includes(bidder) && !a.passed.includes(bidder);
  const price = space && window.KP_DATA.auctionPriceCopy ? window.KP_DATA.auctionPriceCopy(space, room.inf, a.highBid) : null;
  const priceRow = price
    ? '<div class="auction-price" style="--band:' + price.band + '"><span class="auction-price-text">' + esc(price.text) + '</span>' +
      (price.hint ? '<span class="auction-hint ' + (price.hint === 'under list' ? 'under' : 'over') + '">' + esc(price.hint) + '</span>' : '') + '</div>'
    : '';
  const phaseLine = price && price.phase ? '<p class="caption auction-phase">' + esc(price.phase) + '</p>' : '';
  const ends = stableAuctionEnds(a);
  const host = overlay || slot;
  if (slot && host !== slot) slot.innerHTML = '';
  host.innerHTML = '<div class="auction-card">' +
    '<div style="display:flex;justify-content:space-between;align-items:center;"><b class="title" style="font-size:17px;">' + window.icon('gavel', 18) + ' Auction: ' + esc(label) + '</b>' +
    '<span class="turn-timer" data-deadline="' + ends + '" data-auction-clock="1">' + Math.max(0, Math.round((ends - Date.now()) / 1000)) + 's</span></div>' +
    priceRow +
    '<p style="margin:6px 0 0;">High bid: <b>' + (a.highBid > 0 ? fmtN(a.highBid) + ' by ' + esc(high ? high.name : '') : 'no bid yet') + '</b> · Next minimum: <b>' + fmtN(a.minNext) + '</b></p>' +
    phaseLine +
    (room.mode === 'pass' ? '<p class="caption" style="margin-top:6px;">Bidding as: ' + room.players.filter((p) => a.eligible.includes(p.id) && !p.bankrupt).map((p) => '<button class="chip" data-bidas="' + p.id + '" style="' + (bidder === p.id ? 'background:var(--gold);' : '') + '">' + esc(p.name) + '</button>').join(' ') + '</p>' : '') +
    (canBid ? '<div class="bid-grid">' +
      '<button class="btn small" data-bid="' + a.minNext + '">Bid ' + fmtN(a.minNext) + '</button>' +
      '<button class="btn small ghost" data-bid="' + Math.max(a.minNext, a.highBid + 10000) + '">' + fmtN(Math.max(a.minNext, a.highBid + 10000)) + '</button>' +
      '<button class="btn small ghost" data-bid="' + Math.max(a.minNext, a.highBid + 50000) + '">' + fmtN(Math.max(a.minNext, a.highBid + 50000)) + '</button>' +
      '<button class="btn small ghost" data-bid="' + Math.max(a.minNext, a.highBid + 100000) + '">' + fmtN(Math.max(a.minNext, a.highBid + 100000)) + '</button></div>' +
      '<button class="btn small red block mt8" id="bidPass">Pass</button>'
      : '<p class="caption" style="margin-top:6px;">' + (spectator ? 'You dey watch.' : 'You don pass for this auction, or you no dey eligible.') + '</p>') +
    '</div>';
  if (overlay) overlay.classList.add('show');
  host.querySelectorAll('[data-bid]').forEach((b) => b.addEventListener('click', () => {
    const o = { amount: Number(b.dataset.bid) };
    if (room.mode === 'pass') o.as = bidder;
    send('bid', o);
  }));
  host.querySelectorAll('[data-bidas]').forEach((b) => b.addEventListener('click', () => { bidAs = Number(b.dataset.bidas); renderAuction(room); }));
  const pass = $('bidPass');
  if (pass) pass.addEventListener('click', () => { const o = {}; if (room.mode === 'pass') o.as = bidder; send('pass_bid', o); });
}

// ---------------------------------------------------------------------------
// Tactical sheets: the Lifeline bill and the Hustle defence prompt ride
// the auction overlay (same fixed sheet, same data-deadline clock text).
// They never coexist with an auction: the contract keeps only one open
// at a time, and the auction keeps the overlay while it runs.
// ---------------------------------------------------------------------------
function renderTactical(room) {
  const overlay = $('auctionOverlay');
  if (!overlay || room.auction) return;
  const A = actingId();
  let html = '';
  const bill = room.pendingBill;
  const hustle = room.hustle;
  if (bill && !spectator) {
    const sp = bill.space != null ? window.KP_DATA.SPACES[bill.space] : null;
    const spaceName = sp ? sp.name : 'one street';
    const owner = byId(bill.ownerId);
    const payer = byId(bill.playerId);
    const diceTxt = Array.isArray(bill.dice) && bill.dice.length === 2 ? ' Your dice roll ' + bill.dice[0] + ' + ' + bill.dice[1] + ' carry am x' + bill.mult + '.' : '';
    if (bill.playerId === A) {
      html = '<div class="auction-card tactical-card">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;"><b class="title" style="font-size:17px;">' + window.icon('bill', 18) + ' Lifeline bill: ' + esc(spaceName) + '</b>' +
        '<span class="turn-timer" data-deadline="' + bill.endsAt + '">' + Math.max(0, Math.round((bill.endsAt - Date.now()) / 1000)) + 's</span></div>' +
        '<p style="margin:6px 0 0;">You land for ' + esc(owner ? owner.name : 'the landlord') + ' street. Printed rent na <b>' + fmtN(bill.printed) + '</b>.' + diceTxt + ' The bill na <b>' + fmtN(bill.amount) + '</b>.</p>' +
        '<p class="caption" style="margin-top:6px;">Your Lifeline still dey. Use am and pay only the printed rent, or pay full and keep the Lifeline for a worse day.</p>' +
        '<div class="btnrow" style="margin-top:9px;"><button class="btn green" id="billUse">Use Lifeline, pay ' + fmtN(bill.printed) + '</button>' +
        '<button class="btn ghost" id="billSkip">Pay full ' + fmtN(bill.amount) + '</button></div>' +
        '<p class="caption" style="margin-top:6px;">If time finish, the full amount go pay by itself and your Lifeline stay safe.</p></div>';
    } else {
      html = '<div class="auction-card tactical-card">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;"><b class="title" style="font-size:17px;">' + window.icon('bill', 18) + ' Lifeline bill</b>' +
        '<span class="turn-timer" data-deadline="' + bill.endsAt + '">' + Math.max(0, Math.round((bill.endsAt - Date.now()) / 1000)) + 's</span></div>' +
        '<p style="margin:6px 0 0;">' + esc(payer ? payer.name : 'A player') + ' dey decide on one Lifeline bill for ' + esc(spaceName) + ': <b>' + fmtN(bill.amount) + '</b> if e no use am.</p></div>';
    }
  } else if (hustle && !spectator) {
    const targetIsMe = room.mode === 'pass' ? hustle.to === A : hustle.to === myId;
    if (targetIsMe) {
      const from = byId(hustle.from);
      if (hustle.defended == null) {
        html = '<div class="auction-card tactical-card">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;"><b class="title" style="font-size:17px;">' + window.icon('alert', 18) + ' Hustle alert</b>' +
          '<span class="turn-timer" data-deadline="' + hustle.endsAt + '">' + Math.max(0, Math.round((hustle.endsAt - Date.now()) / 1000)) + 's</span></div>' +
          '<p style="margin:6px 0 0;"><b>' + esc(from ? from.name : 'A player') + '</b> dey hustle you for <b>' + fmtN(hustle.amount) + '</b> of your cash.</p>' +
          '<p class="caption" style="margin-top:6px;">Guard am: their chance drop to ' + oddsPct(hustleCaps(room).odds.defended) + '. Leave am: ' + oddsPct(hustleCaps(room).odds.open) + '. No answer na no guard: ' + oddsPct(hustleCaps(room).odds.timeout) + '. If dem fail, dem pay fine to the Owambe pot. Answer fast!</p>' +
          '<div class="btnrow" style="margin-top:9px;"><button class="btn green" id="husGuide">Guard my money</button>' +
          '<button class="btn ghost" id="husLeave">Leave am</button></div></div>';
      } else {
        html = '<div class="auction-card tactical-card"><p style="margin:0;">You don answer. Wait for the result.</p></div>';
      }
    }
  }
  if (!html && room.sapaOffer) html = sapaTacticalHTML(room);
  if (!html) {
    if (overlay.classList.contains('show')) { overlay.classList.remove('show'); overlay.innerHTML = ''; }
    return;
  }
  overlay.innerHTML = html;
  overlay.classList.add('show');
  const use = $('billUse');
  if (use) use.addEventListener('click', () => sendAs('lifeline_use', { billId: bill.id }));
  const skip = $('billSkip');
  if (skip) skip.addEventListener('click', () => sendAs('lifeline_skip', { billId: bill.id }));
  const guide = $('husGuide');
  if (guide) guide.addEventListener('click', () => send('hustle_defend', { hustleId: hustle.id, defend: true }));
  const leave = $('husLeave');
  if (leave) leave.addEventListener('click', () => send('hustle_defend', { hustleId: hustle.id, defend: false }));
  if (room.sapaOffer) wireSapaTactical(room);
}

// ---------------------------------------------------------------------------
// Modals: drawn card, mortgaged deed choice, proposals, loan decisions
// ---------------------------------------------------------------------------
const CARD_FX_LABELS = {
  payBank: 'Pay am', repairs: 'Pay am', nepaLight: 'Settle am', lekkiRain: 'Settle am', fakeAlert: 'E don happen',
  payEach: 'Pay am', collectEach: 'Collect am', bankPays: 'Collect am', upNepa: 'Collect am', fineRefund: 'Collect am',
  freeUnmortgage: 'Use am', sapa: 'Na so e be', moveTo: 'Move', moveBack: 'Move', moveNearest: 'Move', jail: 'Go Kirikiri',
  goojf: 'Keep the card', shield: 'Keep the shield'
};
let cardRevealTimer = null;
function showCardModal(card) {
  const m = $('cardModal');
  const deckData = card.deck === 'wahala' ? window.KP_DATA.WAHALA : window.KP_DATA.FAMILY;
  const found = deckData.find((c) => c.id === card.id);
  const fxType = found && found.fx ? found.fx.type : '';
  const mood = (window.KP_DATA.cardMood && window.KP_DATA.cardMood(fxType)) || 'move';
  const caption = (window.KP_DATA.cardCaption && window.KP_DATA.cardCaption(fxType)) || 'Na so e be.';
  const daddy = mood === 'bad' ? 'daddy-jail' : (mood === 'good' ? 'daddy-money' : 'daddy-stand');
  const build = ((document.querySelector('meta[name="kolopoly-build"]') || {}).content || '');
  const src = '/mascot/' + daddy + '.webp' + (build && build.indexOf('__KOLOPOLY') !== 0 ? '?v=' + build : '');
  m.className = 'modal-card card-face card-reveal face-' + (card.deck === 'wahala' ? 'wahala' : 'family') + ' mood-' + mood;
  m.innerHTML = '<img class="card-daddy" alt="" width="96" height="120" src="' + src + '">' +
    '<p class="card-kicker">' + (mood === 'good' ? 'GOOD NEWS' : mood === 'bad' ? 'WAHALA' : 'MOVE') + '</p>' +
    '<p class="card-daddy-line">' + esc(caption) + '</p>' +
    '<p class="card-text">' + esc(card.text) + '</p>' +
    '<p class="card-hint">Tap to close</p>';
  const scrim = $('cardScrim');
  scrim.classList.add('show');
  if (window.KP3D) window.KP3D.onCardDrawn(card);
  if (!muted) {
    try {
      if (fxType === 'nepaLight') { sfx.powerDown(); buzz([40, 24, 70]); }
      else if (mood === 'good') { sfx.coinCheer(); buzz([12, 18, 12]); }
      else if (mood === 'bad') { sfx.cardWahala(); buzz([28, 46]); }
      else { sfx.cardFamily(); buzz(16); }
    } catch (e) { /* sound stays a garnish */ }
  }
  const close = () => {
    if (cardRevealTimer) clearTimeout(cardRevealTimer);
    cardRevealTimer = null;
    closeScrim('cardScrim');
    if (window.KP3D) window.KP3D.onCardResolved(card);
  };
  const ms = Math.max(4500, Math.min(7000, 3200 + String(card.text || '').length * 28));
  if (cardRevealTimer) clearTimeout(cardRevealTimer);
  cardRevealTimer = setTimeout(close, ms);
  scrim.onclick = (ev) => { if (ev.target === scrim || ev.target.closest('.card-reveal')) close(); };
}
function maybeShowModals(room) {
  // Mortgaged deed choice (from a trade or bankruptcy handover)
  const focusIds = room.mode === 'pass' ? room.players.map((p) => p.id) : [myId];
  const holder = room.players.find((p) => focusIds.includes(p.id) && p.pendingChoice != null);
  if (holder && room.status === 'playing') {
    const i = holder.pendingChoice;
    const sp = window.KP_DATA.SPACES[i];
    const m = $('choiceModal');
    m.innerHTML = '<h3 class="title">' + esc(sp.name) + ' land for your hand, but e dey mortgaged</h3>' +
      '<p class="lead" style="margin-top:8px;">' + esc(holder.name) + ', choose now: pay 10 percent interest (' + fmtN(Math.round(window.KP_DATA.mortgageOf(sp.price) * 0.10)) + ') and the deed stays mortgaged, or lift the mortgage fully for ' + fmtN(window.KP_DATA.unmortgageCost(sp.price)) + '.</p>' +
      '<div class="btnrow"><button class="btn ghost" id="choiceInterest">Pay interest</button><button class="btn" id="choiceLift">Lift mortgage</button></div>';
    $('choiceScrim').classList.add('show');
    $('choiceInterest').addEventListener('click', () => { const o = { choice: 'interest' }; if (room.mode === 'pass') o.as = holder.id; send('mortgage_choice', o); closeScrim('choiceScrim'); });
    $('choiceLift').addEventListener('click', () => { const o = { choice: 'lift' }; if (room.mode === 'pass') o.as = holder.id; send('mortgage_choice', o); closeScrim('choiceScrim'); });
  } else {
    closeScrim('choiceScrim');
  }
  // Incoming trade
  const t = room.trade;
  if (t && !spectator && (room.mode === 'pass' || t.to === myId) && t.id !== shownTradeId) {
    shownTradeId = t.id;
    const target = byId(t.to);
    if (target && target.inJail) {
      // Owner rule (2026-11-09): a jailed player cannot answer a trade.
      // The modal only explains; its buttons just close, nothing sends,
      // and the offer waits on the table for the sender to cancel or for
      // the player to comot.
      showProposalModal(tradeSummaryHTML(t, room) +
        '<p class="lead" style="margin-top:8px;">You dey Kirikiri. You no fit trade. This offer go wait till you comot, or the sender fit cancel am.</p>',
        null, null, null, t);
      return;
    }
    showProposalModal(tradeSummaryHTML(t, room),
      (honour) => {
        const o = { accept: true };
        if (honour && honour.length) o.honourPass = honour;
        if (room.mode === 'pass') o.as = t.to;
        send('trade_respond', o);
      },
      null,
      () => { const o = { accept: false }; if (room.mode === 'pass') o.as = t.to; send('trade_respond', o); },
      t);
    return;
  }
  // Incoming contract proposal
  const pr = room.inf && room.inf.proposal;
  if (pr && !spectator && (room.mode === 'pass' || pr.to === myId) && pr.id !== shownProposalId) {
    shownProposalId = pr.id;
    showProposalModal(contractSummaryHTML(pr, room), null, () => {
      const o = { accept: true }; if (room.mode === 'pass') o.as = pr.to; send('contract_respond', o);
    }, () => { const o = { accept: false }; if (room.mode === 'pass') o.as = pr.to; send('contract_respond', o); }, null, true);
    return;
  }
  // Loan decision for the lender
  const ld = room.inf && room.inf.loanDecision;
  if (ld && ld.contractId !== shownLoanDecisionId) {
    const c = room.inf.contracts.find((x) => x.id === ld.contractId);
    // Contract may already be repaid mid decision; find in active list may miss seized ones, guard:
    const lenderId = c ? c.lender : null;
    if (c && (room.mode === 'pass' || lenderId === myId)) {
      shownLoanDecisionId = ld.contractId;
      showLoanDecision(c, room);
    }
  }
}
function sideSummary(side, room) {
  const parts = [];
  if (side.cash > 0) parts.push(fmtN(side.cash));
  for (const i of side.spaces) parts.push(window.KP_DATA.SPACES[i].name);
  if (side.goojf > 0) parts.push(side.goojf + ' Get Out of Kirikiri Free card(s)');
  return parts.length ? parts.join(' + ') : 'nothing';
}
function tradeSummaryHTML(t, room) {
  const from = byId(t.from);
  const to = byId(t.to);
  let honour = '';
  if (room.inf) {
    const withPass = t.offer.spaces.filter((i) => room.inf.contracts.some((c) => c.type === 'pass' && c.street === i));
    if (withPass.length) {
      honour = '<p class="caption" style="margin-top:8px;">Pass chips dey on: ' + withPass.map((i) => window.KP_DATA.SPACES[i].name).join(', ') + '. Tick to honour them as the new owner; leave unticked and the chips die.</p>' +
        withPass.map((i) => '<label class="deed-check"><input type="checkbox" data-honour="' + i + '"><span>Honour Pass on ' + esc(window.KP_DATA.SPACES[i].name) + '</span></label>').join('');
    }
  }
  return '<h3 class="title">Trade from ' + esc(from ? from.name : '') + '</h3>' +
    '<p class="lead" style="margin-top:8px;">' + esc(from ? from.name : '') + ' gives: <b>' + esc(sideSummary(t.offer, room)) + '</b></p>' +
    '<p class="lead">' + esc(to ? to.name : '') + ' gives: <b>' + esc(sideSummary(t.request, room)) + '</b></p>' + honour +
    (t.expiresAt ? '<p class="caption">This swap contract expires in <span class="turn-timer" data-deadline="' + t.expiresAt + '"></span>.</p>' : '');
}
function contractSummaryHTML(pr, room) {
  const from = byId(pr.from);
  if (pr.kind === 'pass') {
    const sp = window.KP_DATA.SPACES[pr.terms.street];
    return '<h3 class="title">Pass contract offer</h3>' +
      '<p class="lead" style="margin-top:8px;">' + esc(from ? from.name : '') + ' wan buy <b>' + pr.terms.chips + ' Pass chip(s)</b> for <b>' + esc(sp.name) + '</b> at <b>' + fmtN(pr.terms.price) + '</b>.</p>' +
      '<p class="caption">A chip means: when they land on your ' + esc(sp.name) + ' and rent suppose fire, they pay ₦0 and one chip burns. Chips die at this phase end. If the street changes owner, chips die unless the new owner honours them.</p>';
  }
  const sp = window.KP_DATA.SPACES[pr.terms.pledgedSpace];
  const due = pr.terms.amount + Math.floor(pr.terms.amount * pr.terms.interestPct / 100);
  return '<h3 class="title">Loan contract offer</h3>' +
    '<p class="lead" style="margin-top:8px;">' + esc(from ? from.name : '') + ' wan borrow <b>' + fmtN(pr.terms.amount) + '</b> from you, security na their <b>' + esc(sp.name) + '</b> deed.</p>' +
    '<p class="caption">Pay back ' + fmtN(due) + ' before ' + pr.terms.termLaps + ' of their lap(s) finish or this phase ends, whichever first. If they default, you choose: seize ' + esc(sp.name) + ' (debt dies, non recourse) or extend once for extra 10 percent. While pledged, the deed no fit trade, mortgage, or build on its set.</p>';
}
function showProposalModal(html, onAcceptWithHonour, onAccept, onDecline, trade, isContract) {
  const m = $('proposalModal');
  m.innerHTML = html + '<div class="btnrow"><button class="btn red" id="propNo">Decline</button><button class="btn green" id="propYes">Accept</button></div>' +
    '<p class="caption center mt8">The phone should be with the player wey go answer.</p>';
  $('proposalScrim').classList.add('show');
  $('propNo').addEventListener('click', () => { closeScrim('proposalScrim'); if (onDecline) onDecline(); });
  $('propYes').addEventListener('click', () => {
    closeScrim('proposalScrim');
    if (onAcceptWithHonour) {
      const honour = Array.from(m.querySelectorAll('[data-honour]:checked')).map((c) => Number(c.dataset.honour));
      onAcceptWithHonour(honour);
    } else if (onAccept) onAccept();
  });
}
function showLoanDecision(c, room) {
  const borrower = byId(c.borrower);
  const sp = window.KP_DATA.SPACES[c.pledgedSpace];
  const m = $('proposalModal');
  m.innerHTML = '<h3 class="title">Loan don due</h3>' +
    '<p class="lead" style="margin-top:8px;">' + esc(borrower ? borrower.name : '') + ' never pay back ' + fmtN(c.dueTotal) + ' for the loan against <b>' + esc(sp.name) + '</b>. Lender, choose:</p>' +
    '<div class="btnrow"><button class="btn red" id="ldSeize">Seize ' + esc(sp.name) + '</button>' +
    (c.extended ? '' : '<button class="btn" id="ldExtend">Extend one lap (+10%)</button>') + '</div>' +
    '<p class="caption">No answer in 30 seconds: the server extends once if e never extend, otherwise e seize automatically.</p>';
  $('proposalScrim').classList.add('show');
  $('ldSeize').addEventListener('click', () => { const o = { contractId: c.id, choice: 'seize' }; if (room.mode === 'pass') o.as = c.lender; send('loan_decide', o); closeScrim('proposalScrim'); });
  const ex = $('ldExtend');
  if (ex) ex.addEventListener('click', () => { const o = { contractId: c.id, choice: 'extend' }; if (room.mode === 'pass') o.as = c.lender; send('loan_decide', o); closeScrim('proposalScrim'); });
}

// ---------------------------------------------------------------------------
// Sheets: my deeds, trade/swap, contracts board, gist
// ---------------------------------------------------------------------------
function deedRowsFor(playerId, room, picker) {
  return window.KP_DATA.OWNABLE.filter((i) => room.props[i] && room.props[i].o === playerId).map((i) => {
    const sp = window.KP_DATA.SPACES[i];
    const pr = room.props[i];
    const band = sp.type === 'street' ? window.KP_DATA.GROUPS[sp.group].color : '#3d3d3d';
    const file = window.KP_DATA.stickerFor && window.KP_DATA.stickerFor(sp);
    const stamp = (document.querySelector('meta[name="kolopoly-build"]') || {}).content || '';
    const art = file ? '<img class="deed-mini-art" alt="" src="' + file + (stamp ? '?v=' + stamp : '') + '">' : '<span class="dot" style="background:' + band + '"></span>';
    return '<div class="deed-check deed-mini' + (pr.m ? ' is-mortgaged' : '') + '">' + (picker ? '<input type="checkbox" data-deed="' + i + '">' : '') +
      art + '<span class="deed-mini-copy" style="flex:1"><b>' + esc(sp.name) + '</b>' +
      '<span class="meta"> ' + (pr.b >= 5 ? '· Mansion' : pr.b > 0 ? '· ' + pr.b + ' duplex' : '') + (pr.m ? ' · mortgaged' : '') + (pr.pl ? ' · pledged' : '') + '</span></span>' +
      (!picker ? '<button class="btn small ghost" data-open-deed="' + i + '">Open</button>' : '') + '</div>';
  }).join('') || '<p class="caption">No deeds yet.</p>';
}
function openMyDeeds() {
  const room = state;
  const me = focusPlayer();
  if (!me) return;
  $('listSheet').innerHTML = '<div class="grab"></div><h3 class="title">' + esc(me.name) + ': your deeds</h3>' +
    '<p class="caption">Cash ' + fmtN(me.cash) + ' · Net worth ' + fmtN(me.netWorth) + ' · Bank supply: ' + room.duplexSupply + ' duplexes, ' + room.mansionSupply + ' mansions · Owambe pot ' + fmtN(room.pot) + '</p>' +
    '<p class="caption">You fit build anytime, even when no be your turn. Open a deed to manage am.</p>' +
    '<div class="mt8">' + deedRowsFor(me.id, room, false) + '</div>' +
    '<div class="btnrow"><button class="btn ghost" data-close="1">Close</button></div>';
  $('listScrim').classList.add('show');
  wireSheetButtons($('listSheet'), me.id);
  $('listSheet').querySelectorAll('[data-open-deed]').forEach((b) => b.addEventListener('click', () => {
    closeScrim('listScrim');
    onSpaceTap(Number(b.dataset.openDeed));
  }));
}
function bandIsLight(hex) {
  const h = String(hex || '').replace('#', '');
  if (h.length < 6) return false;
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.55;
}
function swapDeedGrid(playerId, room) {
  const ids = window.KP_DATA.OWNABLE.filter((i) => room.props[i] && room.props[i].o === playerId);
  if (!ids.length) return '<p class="caption">No deeds yet.</p>';
  return '<div class="swap-grid">' + ids.map((i) => {
    const sp = window.KP_DATA.SPACES[i];
    const pr = room.props[i];
    const face = window.KPBoard.tileFace(i);
    const light = bandIsLight(face.band) ? ' light' : '';
    const mort = pr && pr.m ? ' is-mortgaged' : '';
    const flag = pr && pr.b >= 5 ? 'Mansion' : pr && pr.b > 0 ? (pr.b + ' duplex') : pr && pr.m ? 'Mortgaged' : pr && pr.pl ? 'Pledged' : '';
    return '<button type="button" class="swap-deed' + light + mort + '" data-deed="' + i + '" aria-pressed="false" aria-label="' + esc(sp.name) + (face.price ? ', ' + face.price : '') + '" style="--band:' + face.band + '">' +
      '<span class="swap-band"><span class="swap-name">' + esc(face.name) + '</span></span>' +
      '<span class="swap-tick" aria-hidden="true"></span>' +
      '<span class="tile-art" style="color:' + face.band + '">' + (face.sticker ? '<img class="tile-photo" alt="" src="' + face.sticker + '?v=' + ((document.querySelector('meta[name="kolopoly-build"]') || {}).content || '') + '">' : window.tileArt(face.art)) + '</span>' +
      '<span class="pr">' + (face.price || '') + (flag ? '<span class="swap-flag">' + esc(flag) + '</span>' : '') + '</span></button>';
  }).join('') + '</div>';
}
function markSwapDeed(rootId, space) {
  const b = document.querySelector('#' + rootId + ' .swap-deed[data-deed="' + space + '"]');
  if (!b) return;
  b.classList.add('on');
  b.setAttribute('aria-pressed', 'true');
}
function openTrade(presetTo, presetSpace) {
  const room = state;
  const me = focusPlayer();
  if (!me || spectator) return;
  // Owner rule (2026-11-09): the deed desk is frozen inside Kirikiri, so
  // the trade composer never opens for a jailed player. Every trade entry
  // (deed sheet swap, HUD trade, player list) funnels through here.
  if (me.inJail) { toast('You dey Kirikiri. You no fit trade.'); return; }
  const others = room.players.filter((p) => p.id !== me.id && !p.bankrupt);
  if (!others.length) { toast('No living player to trade with.'); return; }
  let partner = presetTo;
  if (partner == null && presetSpace != null && room.props[presetSpace] && room.props[presetSpace].o != null && room.props[presetSpace].o !== me.id) {
    partner = room.props[presetSpace].o;
  }
  $('listSheet').innerHTML = '<div class="grab"></div><h3 class="title">' + (room.inf ? 'Propose a swap contract' : 'Propose a trade') + '</h3>' +
    (room.mode === 'pass' ? '<label style="display:block;font-weight:800;font-size:12px;margin:10px 0 6px;">You dey act as</label><select class="textin" id="actAs">' + room.players.filter((p) => !p.bankrupt).map((p) => '<option value="' + p.id + '"' + (p.id === me.id ? ' selected' : '') + '>' + esc(p.name) + '</option>').join('') + '</select>' : '') +
    (room.inf ? '<p class="caption">For Inflation Mode, swaps na contracts: propose anytime, except during an auction, another player debt, or a pause. The other side gets 30 seconds to answer. If e no dey for contract board, e no happen.</p>' : '<p class="caption">Trades fit happen any time. Deeds with buildings for their set no fit trade until the buildings sell.</p>') +
    '<label style="display:block;font-weight:800;font-size:12px;margin:12px 0 6px;">Trade with</label>' +
    '<select class="textin" id="tradeTo">' + others.map((p) => '<option value="' + p.id + '"' + (partner != null && Number(partner) === p.id ? ' selected' : '') + '>' + esc(p.name) + '</option>').join('') + '</select>' +
    '<div class="trade-side"><div class="trade-side-h">You give</div><input class="num-in" id="giveCash" type="number" min="0" inputmode="numeric" placeholder="Cash ₦">' +
    '<div class="mt8" id="giveDeeds">' + swapDeedGrid(me.id, room) + '</div>' +
    '<label class="deed-check"><input type="number" id="giveGoojf" min="0" max="' + me.goojf + '" value="0" style="width:64px;"> <span>Get Out cards (you hold ' + me.goojf + ')</span></label></div>' +
    '<div class="trade-side"><div class="trade-side-h">You want</div><input class="num-in" id="wantCash" type="number" min="0" inputmode="numeric" placeholder="Cash ₦">' +
    '<div class="mt8" id="wantDeeds"></div>' +
    '<label class="deed-check"><input type="number" id="wantGoojf" min="0" value="0" style="width:64px;"> <span>Get Out cards</span></label></div>' +
    '<div id="honourBox"></div>' +
    '<div class="btnrow"><button class="btn ghost" data-close="1">Cancel</button><button class="btn" id="tradeGo">Propose</button></div>';
  $('listScrim').classList.add('show');
  wireSheetButtons($('listSheet'), me.id);
  const actSel = $('actAs');
  const actorId = () => (actSel ? Number(actSel.value) : me.id);
  const fillHonour = () => {
    if (!room.inf) { $('honourBox').innerHTML = ''; return; }
    const checked = Array.from($('wantDeeds').querySelectorAll('.swap-deed.on')).map((c) => Number(c.dataset.deed));
    const withPass = checked.filter((i) => room.inf.contracts.some((c) => c.type === 'pass' && c.street === i));
    $('honourBox').innerHTML = withPass.length
      ? '<p class="caption mt8">Pass chips dey on streets you dey request. Tick the ones you go honour as new owner:</p>' + withPass.map((i) => '<label class="deed-check"><input type="checkbox" data-honour-req="' + i + '"><span>Honour Pass on ' + esc(window.KP_DATA.SPACES[i].name) + '</span></label>').join('')
      : '';
  };
  const applyPreset = () => {
    if (presetSpace == null) return;
    const owner = room.props[presetSpace] && room.props[presetSpace].o;
    const side = owner === actorId() ? 'giveDeeds' : 'wantDeeds';
    markSwapDeed(side, presetSpace);
    fillHonour();
  };
  const fillWant = () => {
    const toId = Number($('tradeTo').value);
    $('wantDeeds').innerHTML = swapDeedGrid(toId, room);
    applyPreset();
  };
  const toggleCard = (b) => {
    const on = !b.classList.contains('on');
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  };
  $('giveDeeds').addEventListener('click', (e) => {
    const b = e.target.closest('.swap-deed');
    if (!b) return;
    toggleCard(b);
  });
  $('wantDeeds').addEventListener('click', (e) => {
    const b = e.target.closest('.swap-deed');
    if (!b) return;
    toggleCard(b);
    fillHonour();
  });
  $('tradeTo').addEventListener('change', fillWant);
  if (actSel) actSel.addEventListener('change', () => {
    $('giveDeeds').innerHTML = swapDeedGrid(Number(actSel.value), room);
    fillWant();
  });
  fillWant();
  $('tradeGo').addEventListener('click', () => {
    const grab = (rootId) => Array.from($(rootId).querySelectorAll('.swap-deed.on')).map((c) => Number(c.dataset.deed));
    const honour = Array.from($('listSheet').querySelectorAll('[data-honour-req]:checked')).map((c) => Number(c.dataset.honourReq));
    const o = {
      to: Number($('tradeTo').value),
      offer: { cash: Number($('giveCash').value || 0), spaces: grab('giveDeeds'), goojf: Number($('giveGoojf').value || 0) },
      request: { cash: Number($('wantCash').value || 0), spaces: grab('wantDeeds'), goojf: Number($('wantGoojf').value || 0) },
      honourPass: honour
    };
    if (room.mode === 'pass') { const sel = $('actAs'); o.as = sel ? Number(sel.value) : me.id; }
    send('trade_propose', o);
    closeScrim('listScrim');
  });
}
function openDeedPass(space) {
  const room = state;
  const me = focusPlayer();
  if (!room || !room.inf || !me) return;
  const sp = window.KP_DATA.SPACES[space];
  const ownerId = room.props[space] && room.props[space].o;
  const owner = byId(ownerId);
  $('listSheet').innerHTML = '<div class="grab"></div><h3 class="title">Buy a Pass</h3>' +
    '<p class="lead">' + esc(sp.name) + (owner ? ' · Owner: <b>' + esc(owner.name) + '</b>' : '') + '</p>' +
    '<p class="caption">A chip means: when you land here and rent suppose fire, you pay ₦0 and one chip burns. Chips die at this phase end.</p>' +
    '<div class="join-row mt8"><select class="textin" id="passChips"><option value="1">1 chip</option><option value="2">2 chips</option></select>' +
    '<input class="textin" id="passPrice" type="number" min="5000" inputmode="numeric" placeholder="Price ₦ (min 5,000)" style="text-transform:none;letter-spacing:normal;text-align:left;"></div>' +
    '<div class="btnrow"><button class="btn ghost" data-close="1">Cancel</button><button class="btn" id="passGo">Propose Pass</button></div>';
  $('listScrim').classList.add('show');
  wireSheetButtons($('listSheet'), me.id);
  $('passGo').addEventListener('click', () => {
    const o = { kind: 'pass', street: space, chips: Number($('passChips').value), price: Number($('passPrice').value || 0) };
    if (room.mode === 'pass') o.as = me.id;
    send('contract_propose', o);
    closeScrim('listScrim');
  });
}
function openDeedLoan(space) {
  const room = state;
  const me = focusPlayer();
  if (!room || !room.inf || !me) return;
  const sp = window.KP_DATA.SPACES[space];
  const lenders = room.players.filter((p) => p.id !== me.id && !p.bankrupt);
  $('listSheet').innerHTML = '<div class="grab"></div><h3 class="title">Pledge a loan</h3>' +
    '<p class="lead">Security: <b>' + esc(sp.name) + '</b></p>' +
    '<p class="caption">Phase 2 and up. Max 80 percent of the printed price (' + fmtN(Math.floor(sp.price * 0.8)) + '). Interest na one flat pick.</p>' +
    '<label style="display:block;font-weight:800;font-size:12px;margin:8px 0 6px;">Lender</label>' +
    '<select class="textin" id="loanLender">' + lenders.map((p) => '<option value="' + p.id + '">' + esc(p.name) + '</option>').join('') + '</select>' +
    '<div class="join-row mt8"><input class="textin" id="loanAmount" type="number" min="0" inputmode="numeric" placeholder="Amount ₦" style="text-transform:none;letter-spacing:normal;text-align:left;">' +
    '<select class="textin" id="loanPct"><option value="0">0%</option><option value="10" selected>10%</option><option value="20">20%</option><option value="30">30%</option></select>' +
    '<select class="textin" id="loanTerm"><option value="1">1 lap</option><option value="2" selected>2 laps</option><option value="3">3 laps</option></select></div>' +
    '<div class="btnrow"><button class="btn ghost" data-close="1">Cancel</button><button class="btn" id="loanGo">Propose loan</button></div>';
  $('listScrim').classList.add('show');
  wireSheetButtons($('listSheet'), me.id);
  $('loanGo').addEventListener('click', () => {
    const o = { kind: 'loan', to: Number($('loanLender').value), pledgedSpace: space, amount: Number($('loanAmount').value || 0), interestPct: Number($('loanPct').value), termLaps: Number($('loanTerm').value) };
    if (room.mode === 'pass') o.as = me.id;
    send('contract_propose', o);
    closeScrim('listScrim');
  });
}
function openContracts() {
  const room = state;
  if (!room.inf) return;
  const me = focusPlayer();
  const nameOf = (id) => { const p = byId(id); return p ? p.name : '?'; };
  const rows = room.inf.contracts.map((c) => {
    if (c.type === 'pass') {
      return '<div class="contract-row"><div class="grow"><b>Pass: ' + esc(window.KP_DATA.SPACES[c.street].name) + '</b>' +
        '<div class="caption">' + esc(nameOf(c.buyer)) + ' hold ' + c.chipsLeft + ' chip(s) against ' + esc(nameOf(c.seller)) + ' · bought ' + fmtN(c.price) + ' · Phase ' + c.phaseCreated + ' (dies at phase end)</div></div>' + window.icon('card', 20) + '</div>';
    }
    return '<div class="contract-row"><div class="grow"><b>Loan: ' + fmtN(c.amount) + '</b>' +
      '<div class="caption">' + esc(nameOf(c.borrower)) + ' borrow from ' + esc(nameOf(c.lender)) + ' · security: ' + esc(window.KP_DATA.SPACES[c.pledgedSpace].name) + ' · pay back ' + fmtN(c.dueTotal) + ' · laps ' + c.lapsElapsed + '/' + c.termLaps + (c.extended ? ' · extended' : '') + '</div></div>' +
      (me && c.borrower === me.id ? '<button class="btn small green" data-repay="' + c.id + '">Repay ' + fmtN(c.dueTotal) + '</button>' : '') + '</div>';
  }).join('') || '<p class="caption">No active contracts. The board is clean, for now.</p>';
  const myDeeds = window.KP_DATA.OWNABLE.filter((i) => room.props[i] && room.props[i].o === (me && me.id));
  const othersStreets = window.KP_DATA.OWNABLE.filter((i) => {
    const sp = window.KP_DATA.SPACES[i];
    return sp.type === 'street' && room.props[i] && room.props[i].o != null && room.props[i].o !== (me && me.id);
  });
  $('listSheet').innerHTML = '<div class="grab"></div><h3 class="title">Contract Board</h3>' +
    (room.mode === 'pass' ? '<label style="display:block;font-weight:800;font-size:12px;margin:10px 0 6px;">You dey act as</label><select class="textin" id="actAsC">' + room.players.filter((p) => !p.bankrupt).map((p) => '<option value="' + p.id + '"' + (me && p.id === me.id ? ' selected' : '') + '>' + esc(p.name) + '</option>').join('') + '</select>' : '') +
    '<p class="caption">Every deal for this table dey registered here, public. If e no dey for contract board, e no happen.</p>' +
    '<div class="mt8">' + rows + '</div>' +
    '<h3 class="title mt14" style="font-size:17px;">Buy a Pass</h3>' +
    '<label style="display:block;font-weight:800;font-size:12px;margin:8px 0 6px;">Street (owned by another player)</label>' +
    '<select class="textin" id="passStreet">' + othersStreets.map((i) => '<option value="' + i + '">' + esc(window.KP_DATA.SPACES[i].name) + ' (owner: ' + esc(nameOf(room.props[i].o)) + ')</option>').join('') + '</select>' +
    '<div class="join-row mt8"><select class="textin" id="passChips"><option value="1">1 chip</option><option value="2">2 chips</option></select>' +
    '<input class="textin" id="passPrice" type="number" min="5000" placeholder="Price ₦ (min 5,000)" style="text-transform:none;letter-spacing:normal;text-align:left;"></div>' +
    '<button class="btn block mt8" id="passGo">Propose Pass contract</button>' +
    '<h3 class="title mt14" style="font-size:17px;">Request a collateral loan</h3>' +
    '<p class="caption">Phase 2 and up only. Max 80 percent of the pledged deed price. Interest na one flat pick: 0, 10, 20 or 30 percent.</p>' +
    '<label style="display:block;font-weight:800;font-size:12px;margin:8px 0 6px;">Your deed as security</label>' +
    '<select class="textin" id="loanDeed">' + myDeeds.map((i) => '<option value="' + i + '">' + esc(window.KP_DATA.SPACES[i].name) + ' (price ' + fmtN(window.KP_DATA.SPACES[i].price) + ')</option>').join('') + '</select>' +
    '<label style="display:block;font-weight:800;font-size:12px;margin:8px 0 6px;">Lender</label>' +
    '<select class="textin" id="loanLender">' + room.players.filter((p) => p.id !== (me && me.id) && !p.bankrupt).map((p) => '<option value="' + p.id + '">' + esc(p.name) + '</option>').join('') + '</select>' +
    '<div class="join-row mt8"><input class="textin" id="loanAmount" type="number" min="0" placeholder="Amount ₦" style="text-transform:none;letter-spacing:normal;text-align:left;">' +
    '<select class="textin" id="loanPct"><option value="0">0%</option><option value="10" selected>10%</option><option value="20">20%</option><option value="30">30%</option></select>' +
    '<select class="textin" id="loanTerm"><option value="1">1 lap</option><option value="2" selected>2 laps</option><option value="3">3 laps</option></select></div>' +
    '<button class="btn block mt8" id="loanGo">Propose loan contract</button>' +
    '<div class="btnrow"><button class="btn ghost" data-close="1">Close</button></div>';
  $('listScrim').classList.add('show');
  wireSheetButtons($('listSheet'), me && me.id);
  const actAsC = () => { const sel = $('actAsC'); return sel ? Number(sel.value) : (me && me.id); };
  $('listSheet').querySelectorAll('[data-repay]').forEach((b) => b.addEventListener('click', () => {
    const o = { contractId: Number(b.dataset.repay) };
    if (room.mode === 'pass') o.as = actAsC();
    send('repay_loan', o);
    closeScrim('listScrim');
  }));
  $('passGo').addEventListener('click', () => {
    const o = { kind: 'pass', street: Number($('passStreet').value), chips: Number($('passChips').value), price: Number($('passPrice').value || 0) };
    if (room.mode === 'pass') o.as = actAsC();
    send('contract_propose', o);
    closeScrim('listScrim');
  });
  $('loanGo').addEventListener('click', () => {
    const o = { kind: 'loan', to: Number($('loanLender').value), pledgedSpace: Number($('loanDeed').value), amount: Number($('loanAmount').value || 0), interestPct: Number($('loanPct').value), termLaps: Number($('loanTerm').value) };
    if (room.mode === 'pass') o.as = actAsC();
    send('contract_propose', o);
    closeScrim('listScrim');
  });
}
let endSoundFor = '';
// Follow mode is retired. The home icon finds your token on the full board.
function rememberTable(room) {
  const top = room.endTable && room.endTable[0];
  if (!top || !room.code) return;
  const id = room.code + ':' + top.name + ':' + top.netWorth;
  try {
    const key = 'kolopolyRecords';
    const list = JSON.parse(localStorage.getItem(key) || '[]');
    if (list.some((r) => r.id === id)) return;
    list.unshift({ id, name: top.name, netWorth: top.netWorth, mode: room.inf ? 'Inflation' : 'Classic', at: Date.now() });
    localStorage.setItem(key, JSON.stringify(list.slice(0, 20)));
  } catch (e) { /* private mode */ }
}
function openRecords() {
  let list = [];
  try { list = JSON.parse(localStorage.getItem('kolopolyRecords') || '[]'); } catch (e) { list = []; }
  const rows = list.map((r) => '<div class="records-row"><b>' + esc(r.name) + '</b> · ' + fmtN(r.netWorth) + '<div class="caption">' + esc(r.mode) + ' · this phone</div></div>').join('');
  $('hudSheet').innerHTML = '<div class="grab"></div><h3 class="title">Top landlords</h3>' +
    '<p class="caption">Tables that finished on this phone. A shared board for every player needs a saved store. That is the next pass.</p>' +
    (rows || '<p class="caption">No table don finish on this phone yet.</p>') +
    '<div class="btnrow"><button class="btn ghost" data-close="1">Close</button></div>';
  $('hudScrim').classList.add('show');
  wireSheetButtons($('hudSheet'), myId);
}
function paintViewToggle() {
  const b = $('viewToggle');
  if (!b) return;
  b.setAttribute('aria-pressed', 'false');
  b.setAttribute('aria-label', 'Show my token on the board');
  b.innerHTML = window.icon('home', 20);
}
function syncBoardView() { paintViewToggle(); }
function paintHud(room) {
  const players = $('hudPlayers');
  if (players) players.innerHTML = window.icon('users', 20) + '<span class="hud-badge">' + room.players.length + '</span>';
  const deals = $('hudDeals');
  if (deals) deals.innerHTML = window.icon(room.inf ? 'card' : 'swapH', 20) + '<span class="hud-deals-lb">Deals</span>';
  const pauseBtn = $('hudPause');
  if (pauseBtn) {
    // Agreed pause lives on free tables only, and only mid-game; while
    // an agreed pause holds, the Continue button sits in the pause card.
    const canPause = room.status === 'playing' && !room.paid && room.mode !== 'pass' && !room.agreedPause;
    pauseBtn.style.display = canPause ? '' : 'none';
  }
  syncBoardView();
}
function openHud(kind) {
  const room = state;
  if (!room) return;
  if (kind === 'feed') { openGist(); return; }
  if (kind === 'deals') {
    $('hudSheet').innerHTML = '<div class="grab"></div><h3 class="title">Deals</h3>' +
      '<p class="caption">Trade, contracts and Deal Break. One door. Dice and landings stay with the turn.</p>' +
      '<div class="btnrow"><button class="btn" id="hudTrade">Offer a trade</button>' +
      (room.inf ? '<button class="btn" id="hudContracts">Contracts</button><button class="btn" id="hudDealBreak">Deal Break</button>' : '') +
      '<button class="btn ghost" data-close="1">Close</button></div>';
    $('hudScrim').classList.add('show');
    wireSheetButtons($('hudSheet'), myId);
    const tr = $('hudTrade'); if (tr) tr.addEventListener('click', () => { closeScrim('hudScrim'); openTrade(); });
    const ct = $('hudContracts'); if (ct) ct.addEventListener('click', () => { closeScrim('hudScrim'); openContracts(); });
    const db = $('hudDealBreak'); if (db) db.addEventListener('click', () => { closeScrim('hudScrim'); sendAs('call_deal_break', {}); });
    return;
  }
  if (kind === 'wallet') {
    const fp = focusPlayer();
    const sheet = $('hudSheet');
    const rewards = window.KPRewards && window.KPRewards.current;
    const usable = !!(room && !room.paid && room.status === 'playing' && !spectator && fp);
    const cards = (rewards && rewards.cards) || {};
    const stickers = (rewards && rewards.stickers) || [];
    const slug = {
      'lekki-toll': 'lekki-toll-gate', carter: 'carter-bridge', 'third-mainland': 'third-mainland-bridge',
      balogun: 'balogun-market', suya: 'suya-spot', 'computer-village': 'computer-village',
      tbs: 'tafawa-balewa-square', 'national-theatre': 'national-theatre', 'eko-atlantic': 'eko-atlantic',
      danfo: 'danfo', molue: 'molue', okada: 'okada', kirikiri: 'kirikiri',
      'owambe-hall': 'owambe-hall', 'marina-lights': 'marina-lights',
      'event-owambe': 'event-owambe', 'event-nepa': 'event-nepa',
      'event-toll': 'event-toll', 'event-marina': 'event-marina'
    };
    const deck = [
      { id: 'bail', name: 'Bail', line: 'Kirikiri gate don open. Walk out free.', does: 'Clears Kirikiri. One card for this match, and only on a free table.' },
      { id: 'shield', name: 'Area Boys', line: 'The boys don stand. This rent no go touch you.', does: 'The next rent misses you. One card for this match, free tables only.' },
      { id: 'double', name: 'Double Alert', line: 'Two alerts don land. Next salary na times two.', does: 'Your next salary pays double, once. Free tables only.' },
      { id: 'dash', name: 'Danfo dash', line: 'Hold tight. One fresh roll dey come.', does: 'Throw away one roll and roll again. Free tables only.' }
    ];
    const paint = (selected) => {
      const sapa = fp && fp.sapa && fp.sapa.warn
        ? '<p class="caption">Sapa dey near: one bad landing fit cost you ' + fmtN(fp.sapa.exposure) + '.</p>' : '';
      const tiles = deck.map((c) => {
        const n = cards[c.id] || 0;
        const on = selected === c.id ? ' on' : '';
        return '<button type="button" class="play-tile' + (n ? ' owned' : ' missing') + on + '" data-card="' + c.id + '">' +
          '<span class="pc-art"><img alt="" width="512" height="512" decoding="async" loading="lazy" src="/cards/' + c.id + '.webp?v=__KOLOPOLY_BUILD__">' +
          (n ? '<span class="pc-badge">x' + n + '</span>' : '<span class="pc-q">?</span>') + '</span>' +
          '<span class="pc-name">' + esc(c.name) + '</span>' +
          '<span class="pc-line">' + esc(c.line) + '</span></button>';
      }).join('');
      const held = stickers.filter((s) => s.count > 0).slice(0, 4);
      const ownedN = stickers.filter((s) => s.count > 0).length;
      const total = stickers.length || 15;
      const pct = Math.round(100 * ownedN / total);
      const fan = (held.length ? held : stickers.slice(0, 3)).map((s) =>
        '<img alt="" width="64" height="64" decoding="async" loading="lazy" src="/stickers/' + (slug[s.id] || s.id) + '.webp?v=__KOLOPOLY_BUILD__">').join('');
      const picked = deck.find((c) => c.id === selected);
      const have = picked ? (cards[picked.id] || 0) : 0;
      const detail = picked
        ? '<div class="card-detail" id="cardDetail"><p class="pc-name">' + esc(picked.name) + '</p><p class="pc-line">' + esc(picked.does) + '</p>' +
          (have && usable
            ? '<button type="button" class="btn block" id="cashUse">Use ' + esc(picked.name) + '</button>'
            : '<p class="caption">' + (have ? 'Free tables only. This card no go play here.' : 'You no hold this card yet.') + '</p>') +
          '</div>'
        : '';
      sheet.innerHTML = '<div class="grab"></div><h3 class="title">' + (fp ? esc($('walletLabel').textContent) : 'Cash') + '</h3>' +
        '<p class="lead">' + (fp ? fmtN(fp.cash) : 'Spectating') + '</p>' + sapa +
        '<div class="cash-grid">' + tiles +
        '<button type="button" class="album-book" id="cashAlbum">' +
        '<span class="fan">' + fan + '</span>' +
        '<span class="pc-name">Sticker album</span>' +
        '<span class="prog" aria-hidden="true"><span style="width:' + pct + '%"></span></span>' +
        '<span class="pc-line">' + ownedN + '/' + total + ' stickers</span></button></div>' +
        detail +
        '<div class="btnrow"><button class="btn ghost" data-close="1">Close</button></div>';
      wireSheetButtons(sheet, myId);
      sheet.querySelectorAll('[data-card]').forEach((b) => b.addEventListener('click', () => paint(b.dataset.card)));
      const album = $('cashAlbum');
      if (album) album.addEventListener('click', () => {
        closeScrim('hudScrim');
        if (window.KPRewards && window.KPRewards.openAlbum) window.KPRewards.openAlbum();
      });
      const use = $('cashUse');
      if (use && picked) use.addEventListener('click', () => {
        send('play_card', { card: picked.id });
        closeScrim('hudScrim');
      });
      const box = $('cardDetail');
      if (box) box.scrollIntoView({ block: 'nearest' });
    };
    $('hudScrim').classList.add('show');
    paint(null);
    return;
  }
  const meId = focusPlayer() ? focusPlayer().id : null;
  const rows = room.players.map((p) => {
    const marks = (p.id === room.turnPlayerId ? ' · turn' : '') + (p.inJail ? ' · Kirikiri' : '') + (p.bankrupt ? ' · out' : '') + (p.bot ? ' · ' + (p.afkTaken ? 'AFK' : 'BOT') : '');
    const self = meId != null && p.id === meId;
    return '<button type="button" class="hud-sheet-row" data-opp="' + p.id + '"' + (self ? ' data-self="1"' : '') + '><span class="avatar" style="background:' + p.color + '">' + window.tokenArt(p.token, 32) + '</span>' +
      '<div class="grow"><b>' + esc(p.name) + '</b><div class="caption">' + p.deeds + ' deeds' + marks + '</div></div>' +
      '<span class="cash">' + fmtN(p.cash) + '</span></button>';
  }).join('');
  $('hudSheet').innerHTML = '<div class="grab"></div><h3 class="title">Players</h3>' + rows +
    '<p class="caption">Tap a player. Trade or look at their deeds.</p>' +
    '<div class="btnrow"><button class="btn ghost" data-close="1">Close</button></div>';
  $('hudScrim').classList.add('show');
  wireSheetButtons($('hudSheet'), myId);
  $('hudSheet').querySelectorAll('[data-opp]').forEach((row) => row.addEventListener('click', () => openOpponent(Number(row.dataset.opp))));
}
function openOpponent(playerId) {
  const room = state;
  const p = byId(playerId);
  const me = focusPlayer();
  if (!room || !p) return;
  if (me && p.id === me.id) { openMyDeeds(); return; }
  const dead = !!p.bankrupt;
  $('hudSheet').innerHTML = '<div class="grab"></div><div id="oppMenu" data-player="' + p.id + '">' +
    '<h3 class="title">' + esc(p.name) + (p.bot ? ' <span class="bot-tag">' + (p.afkTaken ? 'AFK' : 'BOT') + '</span>' : '') + '</h3>' +
    '<p class="caption">' + p.deeds + ' deeds · ' + fmtN(p.cash) + (dead ? ' · out of the table' : '') + '</p>' +
    '<p class="caption" id="oppRival"></p>' +
    '<div class="btnrow"><button class="btn" id="oppTrade"' + (dead ? ' disabled' : '') + '>Offer a trade</button>' +
    '<button class="btn" id="oppStickers">Trade a sticker</button>' +
    '<button class="btn" id="oppDeeds">View deeds</button></div>' +
    '<div class="btnrow"><button class="btn ghost" id="oppBack">Back</button><button class="btn ghost" data-close="1">Close</button></div></div>';
  wireSheetButtons($('hudSheet'), myId);
  const back = $('oppBack');
  if (back) back.addEventListener('click', () => openHud('players'));
  const trade = $('oppTrade');
  if (trade) trade.addEventListener('click', () => { closeScrim('hudScrim'); openTrade(p.id); });
  const deeds = $('oppDeeds');
  if (deeds) deeds.addEventListener('click', () => { closeScrim('hudScrim'); openTheirDeeds(p.id); });
  const rival = $('oppRival');
  const rows = window.__kpRivalries || [];
  const key = p.accountId ? ('acct:' + p.accountId) : '';
  const hit = key && rows.find((r) => r.id === key);
  if (rival) rival.textContent = hit ? ('Head to head: you ' + (hit.wins || 0) + ', them ' + (hit.losses || 0) + '. Rent you paid ' + fmtN(hit.youPaid || 0) + '.') : 'No head-to-head yet.';
  const stick = $('oppStickers');
  if (stick) stick.addEventListener('click', () => openStickerTrade(key, p.name));
}
async function openStickerTrade(otherId, name) {
  const id = (typeof CLIENT_ID !== 'undefined') ? CLIENT_ID : '';
  let info = { yours: [], theirs: [], open: [] };
  if (otherId && id) {
    try {
      const res = await fetch('/api/rewards/trade/preview', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId: id, other: otherId })
      });
      const body = await res.json();
      if (body && body.ok) info = body;
    } catch (e) { /* the sheet can still explain */ }
  }
  paintTrade(info, otherId, name);
}
const TRADE_FILE = {
  'lekki-toll': 'lekki-toll-gate', carter: 'carter-bridge', 'third-mainland': 'third-mainland-bridge',
  balogun: 'balogun-market', suya: 'suya-spot', 'computer-village': 'computer-village',
  tbs: 'tafawa-balewa-square', 'national-theatre': 'national-theatre', 'eko-atlantic': 'eko-atlantic',
  danfo: 'danfo', molue: 'molue', okada: 'okada', kirikiri: 'kirikiri',   'owambe-hall': 'owambe-hall',
  'marina-lights': 'marina-lights',
  'event-owambe': 'event-owambe',
  'event-nepa': 'event-nepa',
  'event-toll': 'event-toll',
  'event-marina': 'event-marina'
};
function tradeArt(id) {
  return '/stickers/' + (TRADE_FILE[id] || id) + '.webp?v=__KOLOPOLY_BUILD__';
}
function tradeTile(s, side) {
  return '<button type="button" class="trade-tile" data-side="' + side + '" data-id="' + esc(s.id) + '">' +
    '<img alt="" width="512" height="512" decoding="async" src="' + tradeArt(s.id) + '">' +
    '<span class="trade-count">×' + s.count + '</span>' +
    '<span class="trade-name">' + esc(s.name) + '</span></button>';
}
function tradeStageCard(s, empty) {
  if (!s) return '<div class="trade-face empty"><span>' + empty + '</span></div>';
  return '<div class="trade-face"><img alt="" src="' + tradeArt(s.id) + '"><span class="trade-count">×' + s.count + '</span><span class="trade-name">' + esc(s.name) + '</span></div>';
}
function paintTrade(info, otherId, name) {
  const yours = info.yours || [];
  const theirs = info.theirs || [];
  let give = yours[0] ? yours[0].id : '';
  let want = theirs[0] ? theirs[0].id : '';
  const find = (rows, id) => rows.find((s) => s.id === id) || null;
  function draw() {
    $('hudSheet').innerHTML = '<div class="grab"></div><h3 class="title">Trade a sticker</h3>' +
      '<p class="caption">Only a duplicate fit move. ' + esc(name || 'Your person') + ' must confirm.</p>' +
      '<div class="trade-pair">' + tradeStageCard(find(yours, give), 'Your duplicate') +
        '<span class="trade-arrow" aria-hidden="true">⇄</span>' +
        tradeStageCard(find(theirs, want), 'Their duplicate') + '</div>' +
      '<p class="trade-k">Your duplicates</p><div class="trade-grid">' +
        (yours.map((s) => tradeTile(s, 'give')).join('') || '<p class="caption">No duplicate yet.</p>') + '</div>' +
      '<p class="trade-k">Their duplicates</p><div class="trade-grid">' +
        (theirs.map((s) => tradeTile(s, 'want')).join('') || '<p class="caption">Them no get extra yet.</p>') + '</div>' +
      '<button type="button" class="btn gold block" id="tradeSend">Send offer</button>' +
      '<p class="caption" id="tradeNote"></p>' +
      '<div class="btnrow"><button class="btn ghost" data-close="1">Close</button></div>';
    $('hudSheet').querySelectorAll('.trade-tile').forEach((b) => {
      if ((b.dataset.side === 'give' && b.dataset.id === give) || (b.dataset.side === 'want' && b.dataset.id === want)) b.classList.add('on');
      b.addEventListener('click', () => {
        if (b.dataset.side === 'give') give = b.dataset.id;
        else want = b.dataset.id;
        draw();
      });
    });
    wireSheetButtons($('hudSheet'), myId);
    const sendBtn = $('tradeSend');
    if (sendBtn) sendBtn.addEventListener('click', async () => {
      const note = $('tradeNote');
      if (!give || !want) { if (note) note.textContent = 'Pick two duplicates first.'; return; }
      const id = (typeof CLIENT_ID !== 'undefined') ? CLIENT_ID : '';
      let out = null;
      try {
        const res = await fetch('/api/rewards/trade', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ clientId: id, to: otherId, give, want })
        });
        out = await res.json();
      } catch (e) { out = null; }
      if (note) note.textContent = out && out.ok ? 'Offer don go. Them go confirm.' : ((out && out.message) || 'That trade no send.');
    });
  }
  $('hudScrim').classList.add('show');
  draw();
}
window.KPShowTrade = paintTrade;
function openTheirDeeds(playerId) {
  const room = state;
  const p = byId(playerId);
  if (!room || !p) return;
  $('listSheet').innerHTML = '<div class="grab"></div><h3 class="title">' + esc(p.name) + ': deeds</h3>' +
    '<p class="caption">Look only. Their hand, not yours.</p>' +
    '<div class="mt8">' + deedRowsFor(p.id, room, false) + '</div>' +
    '<div class="btnrow"><button class="btn ghost" data-close="1">Close</button></div>';
  $('listScrim').classList.add('show');
  wireSheetButtons($('listSheet'), myId);
  $('listSheet').querySelectorAll('[data-open-deed]').forEach((b) => b.addEventListener('click', () => {
    closeScrim('listScrim');
    onSpaceTap(Number(b.dataset.openDeed));
  }));
}
function openGist() {
  const room = state;
  const items = (room.feed || []).slice().reverse().map((e) =>
    '<div class="feed-item"><span class="k">' + esc(e.kind) + '</span><div>' + esc((e.auto ? '(auto) ' : '') + e.text) + '</div></div>').join('') || '<p class="caption">Nothing don happen yet.</p>';
  $('listSheet').innerHTML = '<div class="grab"></div><h3 class="title">Wahala log</h3><p class="caption">Wetin don happen for this table. No be chat.</p><div class="mt8">' + items + '</div>' +
    '<div class="btnrow"><button class="btn ghost" data-close="1">Close</button></div>';
  $('listScrim').classList.add('show');
  wireSheetButtons($('listSheet'), myId);
}

// ---------------------------------------------------------------------------
// End screen and share cards
// ---------------------------------------------------------------------------
function renderEnd(room) {
  const o = $('endOverlay');
  if (!room.endTable) { o.classList.remove('show'); return; }
  unlockAudio();
  releaseWakeLock();
  try { sessionStorage.removeItem('kolopolySeat'); } catch (e) { }
  rememberTable(room);
  if (endSoundFor !== (room.code || '') + ':' + (room.winner && room.winner.playerId)) {
    endSoundFor = (room.code || '') + ':' + (room.winner && room.winner.playerId);
    const won = !!(room.winner && (room.winner.playerId === myId || room.mode === 'pass'));
    try { if (won) { logSfx('cheer', null, 'end'); sfx.cheer(); } else { logSfx('lose', null, 'end'); sfx.lose(); } } catch (e) { }
  }
  const trainingEndEarly = !!(room.practice && (room.practice.kind === 'intro' || room.practice.kind === 'free'));
  const rows = room.endTable.map((r, idx) =>
    '<li class="end-row' + (idx === 0 ? ' winner' : '') + '">' +
    '<div class="end-rank">' + (idx === 0 ? window.icon('crown', 22) : String(idx + 1)) + '</div>' +
    '<span class="end-token">' + window.tokenArt(r.token, 32) + '</span>' +
    '<div class="end-who"><div class="end-top"><div class="end-name">' + esc(r.name) + (r.bot || r.afkTaken ? ' <span class="bot-tag">BOT</span>' : '') + (r.resigned ? ' <span class="end-flag">resigned</span>' : r.bankrupt ? ' <span class="end-flag">out</span>' : '') + '</div>' +
    '<div class="end-worth">' + fmtN(r.netWorth) + '</div></div>' +
    '<div class="end-title">' + esc(r.title) + '</div>' +
    (r.lessons && r.lessons.length ? r.lessons.map((l) => '<p class="end-lessons">' + esc(l) + '</p>').join('') : '') +
    '</div></li>').join('');
  const hasReal = room.endTable.some((r) => r.realNetWorth != null);
  const realRows = hasReal ? room.endTable.slice().sort((a, b) => b.realNetWorth - a.realNetWorth).map((r, idx) =>
    '<li class="end-row"><div class="end-rank">' + (idx + 1) + '</div><div class="end-who"><div class="end-name">' + esc(r.name) + '</div><div class="end-title">Cash ' + fmtN(r.realCash) + ' at Phase 1 power</div></div><div class="end-worth">' + fmtN(r.realNetWorth) + '</div></li>').join('') : '';
  const winName = room.winner ? room.winner.name : (room.endTable[0] && room.endTable[0].name) || 'Nobody';
  // Inflation record (cosmetic only): a finished Inflation game counts
  // once toward my local record when I sat it out to the end without
  // resigning. The block shows the phase I reached, any milestone
  // badges this game newly earned, and my standing bests. Badges are
  // honour only: no cash, no goods, no naira attached.
  let infEndHtml = '';
  if (room.inf && !spectator && room.mode !== 'pass' && myId != null) {
    const myRow = room.endTable.find((r) => r.playerId === myId);
    const mySeat = byId(myId);
    if (myRow && !myRow.resigned) {
      const key = (room.code || '') + ':' + (room.startedKey || '') + ':' + myRow.netWorth;
      if (!infEndSummary || infEndSummary.key !== key) {
        const phaseReached = (mySeat && mySeat.phaseSurvived) || room.inf.phase || 1;
        const rec = (window.KPRetention && typeof window.KPRetention.recordInflationGame === 'function')
          ? window.KPRetention.recordInflationGame({
            gameKey: key,
            phaseReached,
            won: !!(room.winner && room.winner.playerId === myId),
            netWorth: myRow.netWorth || 0,
            lifelineUsed: !!(mySeat && mySeat.lifelineUsed),
            hustledTimes: (mySeat && mySeat.hustledTimes) || 0,
            topHalf: (room.endTable.indexOf(myRow) + 1) <= Math.ceil(room.endTable.length / 2)
          })
          : null;
        infEndSummary = { key, rec, phase: phaseReached };
      }
      const rec = infEndSummary.rec;
      infEndHtml = '<p class="end-note">You reach ' + esc(INF7_NAMES[infEndSummary.phase - 1] || ('Phase ' + infEndSummary.phase)) + '.</p>' +
        (rec && rec.newBadges && rec.newBadges.length
          ? '<div class="end-badges">' + rec.newBadges.map((b) => '<span class="badge-chip">' + window.icon('spark', 13) + ' ' + esc(b) + '</span>').join('') + '</div>' +
            '<p class="end-note">New badge' + (rec.newBadges.length > 1 ? 's' : '') + ' for your shelf. Na honour, no be money.</p>'
          : '') +
        (rec && rec.profile
          ? '<p class="end-note">Your best: phase ' + esc(INF7_NAMES[rec.profile.bestPhase - 1] || String(rec.profile.bestPhase)) + ' · net worth ' + fmtN(rec.profile.bestNetWorth) + ' · ' + rec.profile.wins + ' Inflation win' + (rec.profile.wins === 1 ? '' : 's') + (rec.profile.chain > 1 ? ' · rematch chain x' + rec.profile.chain : '') + '</p>'
          : '');
    }
  }
  const trainingEnd = trainingEndEarly;
  o.innerHTML = '<div class="end-card' + (trainingEnd ? ' train-end' : '') + '">' +
    (trainingEnd
      ? '<div class="train-badge">TRAINED</div><h2 class="end-headline">You are trained. Play for real.</h2>'
      : '') +
    '<p class="end-kicker">FINAL TABLE</p>' +
    '<h2 class="end-headline">' + esc(winName) + ' na the real landlord</h2>' +
    (room.endReason === 'resignation' ? '<p class="end-reason">Won by resignation.</p>' : '') +
    (room.endReason === 'abandoned' ? '<p class="end-reason">Everybody leave the table, so the room close.</p>' : '') +
    (room.endReason === 'host' ? '<p class="end-reason">The host end the room.</p>' : '') +
    (trainingEnd ? '' : paidPrizeHtml(room)) +
    '<div class="end-tables">' +
      '<section class="end-panel"><h3 class="end-panel-title">The table</h3><p class="end-panel-sub">Net worth, highest first</p>' +
        '<ol class="end-board">' + rows + '</ol></section>' +
      (hasReal ? '<section class="end-panel"><h3 class="end-panel-title">Buying power</h3><p class="end-panel-sub">Same money at Phase 1 prices</p>' +
        '<ol class="end-board">' + realRows + '</ol>' +
        '<p class="end-note">The naira on the table and the naira wey fit buy the same thing no be the same number.</p></section>' : '') +
    '</div>' +
    (room.dealOfGame ? '<p class="end-deal">Deal of the Game: ' + esc(room.dealOfGame) + '</p>' : '') +
    (room.interestLine ? '<p class="end-note">' + esc(room.interestLine) + '</p>' : '') +
    (room.bankerGhost ? '<p class="end-note">Banker: ' + esc(room.bankerGhost) + ', wey inflation first catch. The ghost run the announcements, no money power.</p>' : '') +
    (trainingEnd ? '' : infEndHtml) +
    (trainingEnd ? '' : '<p class="end-note" id="endWalletNote">Wallet holds your prize and any entry that comes back. Add your bank there and the house sends it.</p>') +
    (function () {
      const eq = window.KPRewards && window.KPRewards.current && window.KPRewards.current.equipped;
      if (!eq) return '';
      const bits = [eq.token, eq.board, eq.daddy, eq.celebrate].filter(Boolean);
      return bits.length ? '<p class="end-note">Your look: ' + bits.map((id) => esc(id.replace(/-/g, ' '))).join(' · ') + '</p>' : '';
    })() +
    (trainingEnd || !(window.KPRetention && window.KPRetention.endInstallHtml) ? '' : window.KPRetention.endInstallHtml()) +
    (trainingEnd
      ? '<div class="end-actions train-end-actions"><button class="btn block" id="endReal">Play your first real game</button>' +
        '<button class="btn block ghost" id="endReplay">Replay lesson</button>' +
        '<button class="btn block ghost" id="endLeave">Leave</button></div></div>'
      : '<div class="btnrow end-actions"><button class="btn" id="endShare">Final Table card</button>' +
        '<button class="btn" id="endProfile">My profile</button>' +
        '<button class="btn" id="endWallet">Wallet</button>' +
        '<button class="btn green" id="endAgain">Play again</button></div>' +
        '<button class="btn ghost mt8 end-leave" id="endLeave">Leave</button></div>');
  o.classList.add('show');
  if (trainingEnd) {
    const real = $('endReal');
    if (real) real.addEventListener('click', () => exitTrainingHome());
    const replay = $('endReplay');
    if (replay) replay.addEventListener('click', () => { o.classList.remove('show'); window.KPStartPractice('intro'); });
  } else {
    const collect = $('endCollect');
    if (collect) collect.addEventListener('click', () => collectPrize(room, collect));
    const endWallet = $('endWallet');
    if (endWallet) endWallet.addEventListener('click', () => openWinnings(false));
    const endProfile = $('endProfile');
    if (endProfile) endProfile.addEventListener('click', () => openProfile());
    paintWalletNote();
    kickWallet();
  }
  if (!trainingEnd && window.KPInstall) {
    const topRow = room.endTable && room.endTable[0];
    const wonGame = !!(topRow && myId != null && topRow.playerId === myId);
    if (window.KPInstall.celebrate) window.KPInstall.celebrate(wonGame ? 'win' : 'finish');
    else if (window.KPInstall.noteGame) window.KPInstall.noteGame();
  }
  if (!trainingEnd && window.KPRetention && window.KPRetention.bindEndInstall) window.KPRetention.bindEndInstall();
  const endShare = $('endShare');
  if (endShare) endShare.addEventListener('click', () => {
    openShare('final', {
      rows: room.endTable.map((r, idx) => ({ name: r.name, netWorth: r.netWorth, title: r.title, crown: idx === 0, bot: !!(r.bot || r.afkTaken), token: r.token })),
      deal: room.dealOfGame, code: room.code
    });
  });
  const endAgain = $('endAgain');
  if (endAgain) endAgain.addEventListener('click', () => {
    o.classList.remove('show');
    // Play again needs a live seat again: rejoin path is not used; host
    // play_again resets the room and clients keep myId/sessionLive.
    send('play_again', {});
  });
  $('endLeave').addEventListener('click', () => {
    if (trainingEnd) { exitTrainingHome(); return; }
    send('leave', {});
    clearSeat();
    releaseWakeLock();
    setTimeout(() => location.reload(), 200);
  });
  if (window.KPRetention) window.KPRetention.onWin(!!(room.winner && myId && room.winner.playerId === myId));
}
window.__kolopolyRenderEnd = renderEnd;
// The paid table's prize on the final table: a gold prize plate for
// the winner with the collect button, a plain line for everybody else.
function paidPrizeHtml(room) {
  const pz = room.prize;
  if (!pz) return '';
  const iWon = myId != null && pz.winnerId === myId && !spectator;
  const split = 'Pot ' + fmtN(pz.pot) + ' · ' + pz.players + ' players · house ' + fmtN(pz.house);
  if (iWon) {
    return '<div class="p2e-prize win">' +
      '<div class="p2e-prize-k">' + window.icon('crown', 16) + ' You win the ' + esc(pz.city) + ' table</div>' +
      '<div class="p2e-prize-v">' + fmtN(pz.winner) + '</div>' +
      '<div class="p2e-prize-sub">' + split + '</div>' +
      (pz.testMode ? '<div class="p2e-prize-sub">Test mode: no real money move.</div>'
        : (pz.review ? '<div class="p2e-prize-sub">The bot held your seat at the end, so the house go check the game before paying.</div>' : '') +
          '<button class="btn gold block" id="endCollect" type="button">' + window.icon('card', 16) + ' Collect to my bank</button>') +
      '</div>';
  }
  return '<div class="p2e-prize">' +
    '<div class="p2e-prize-k">' + esc(pz.city) + ' table prize</div>' +
    '<div class="p2e-prize-line">' + esc(pz.winnerName) + ' win <b>' + fmtN(pz.winner) + '</b></div>' +
    '<div class="p2e-prize-sub">' + split + (pz.testMode ? ' · test mode, no real money' : '') + '</div></div>';
}
let shareCanvas = null;
function openShare(kind, data) {
  shareCanvas = window.KPBoard.drawShareCard(kind, data);
  const o = $('shareOverlay');
  o.innerHTML = '<div class="share-canvas-box"></div>' +
    '<div class="btnrow" style="max-width:430px;width:100%;"><button class="btn" id="shareGo">Share card</button>' +
    '<button class="btn ghost" id="shareDl">Download</button>' +
    '<button class="btn ghost" id="shareClose">Close</button></div>';
  o.querySelector('.share-canvas-box').appendChild(shareCanvas);
  o.classList.add('show');
  $('shareClose').addEventListener('click', () => o.classList.remove('show'));
  $('shareDl').addEventListener('click', () => {
    const a = document.createElement('a');
    a.download = 'kolopoly-' + kind + '.png';
    a.href = shareCanvas.toDataURL('image/png');
    a.click();
  });
  $('shareGo').addEventListener('click', () => {
    shareCanvas.toBlob(async (blob) => {
      const file = new File([blob], 'kolopoly-' + kind + '.png', { type: 'image/png' });
      if (navigator.share && navigator.canShare && navigator.canShare({ files: [file] })) {
        try { await navigator.share({ files: [file], title: 'KOLOPOLY' }); } catch { /* closed */ }
      } else {
        const a = document.createElement('a');
        a.download = 'kolopoly-' + kind + '.png';
        a.href = shareCanvas.toDataURL('image/png');
        a.click();
        toast('Sharing no dey for this browser, so the card download instead.');
      }
    });
  });
}
window.__kolopolyShareCard = openShare;

// Sheets dismiss with a downward swipe too, like every app users know.
// (Modal cards carry forced choices and stay button-only.)
document.querySelectorAll('.sheet').forEach((sh) => {
  let y0 = null;
  sh.addEventListener('touchstart', (e) => { y0 = e.touches[0].clientY; }, { passive: true });
  sh.addEventListener('touchend', (e) => {
    if (y0 == null) return;
    const dy = e.changedTouches[0].clientY - y0;
    y0 = null;
    if (dy > 70 && sh.scrollTop <= 0) { const sc = sh.closest('.scrim'); if (sc) sc.classList.remove('show'); }
  }, { passive: true });
});

// ---------------------------------------------------------------------------
// Clock beeps (Lesson 7): every live clock that belongs to this player
// beeps inside its last 10 seconds: soft ticks each second, firmer ticks in
// the final 3, one final beep at zero, and the timer chip pulses with each
// beep. One pattern for the turn timer, the Kirikiri roll prompt (same
// deadline), auctions, deal and choice clocks. Mute governs all of it.
// window.__kpBeeps counts fired beeps so tests can prove them without ears.
// ---------------------------------------------------------------------------
window.__kpBeeps = 0;
const beepSeen = {};
function beepTick(secsLeft, final) {
  window.__kpBeeps += 1;
  // KP14: soft sine pips, no square buzz. The final second gets two
  // brighter pings.
  if (final) { tone({ f: 1560, dur: 0.08, vol: 0.06 }); tone({ f: 1560, at: 0.12, dur: 0.13, vol: 0.06 }); }
  else if (secsLeft <= 3) tone({ f: 1420, dur: 0.055, vol: 0.042 });
  else tone({ f: 1180, dur: 0.04, vol: 0.02 });
}
function pulseDeadline(endsAt) {
  document.querySelectorAll('[data-deadline]').forEach((el) => {
    if (Math.abs(Number(el.dataset.deadline) - endsAt) < 1600) {
      el.classList.remove('pulse');
      void el.offsetWidth;
      el.classList.add('pulse');
      setTimeout(() => el.classList.remove('pulse'), 340);
      // KP12: the whole ring badge pulses, not just its number.
      const ring = el.closest('.timer-ring');
      if (ring) {
        ring.classList.remove('pulse');
        void ring.offsetWidth;
        ring.classList.add('pulse');
        setTimeout(() => ring.classList.remove('pulse'), 340);
      }
    }
  });
}
function clockCandidates() {
  const out = [];
  const room = state;
  if (!room || room.status !== 'playing' || spectator) return out;
  const mine = actingId();
  if (room.turnDeadline && (room.turnPlayerId === mine || (room.debt && room.debt.playerId === mine))) out.push({ key: 'turn', endsAt: room.turnDeadline });
  if (room.auction) out.push({ key: 'auction', endsAt: room.auction.endsAt });
  if (room.pendingBill && room.pendingBill.playerId === mine) out.push({ key: 'bill', endsAt: room.pendingBill.endsAt });
  if (room.hustle && room.hustle.defended == null && (room.mode === 'pass' ? room.hustle.to === mine : room.hustle.to === myId)) out.push({ key: 'hustleDef', endsAt: room.hustle.endsAt });
  const pr = room.inf && room.inf.proposal;
  if (pr && (room.mode === 'pass' || pr.to === myId)) out.push({ key: 'proposal', endsAt: pr.endsAt });
  const ld = room.inf && room.inf.loanDecision;
  if (ld) {
    const c = room.inf.contracts.find((x) => x.id === ld.contractId);
    if (c && (room.mode === 'pass' || c.lender === myId)) out.push({ key: 'loan', endsAt: ld.endsAt });
  }
  if (room.trade && room.trade.expiresAt && (room.mode === 'pass' || room.trade.to === myId)) out.push({ key: 'trade', endsAt: room.trade.expiresAt });
  if (room.debt && room.debt.rescueEndsAt && room.debt.playerId === mine) out.push({ key: 'rescue', endsAt: room.debt.rescueEndsAt });
  if (room.sapaOffer && room.sapaOffer.to === mine) out.push({ key: 'sapa', endsAt: room.sapaOffer.endsAt });
  return out;
}
function runClockBeeps() {
  if (muted || !state || state.paused) return;
  for (const c of clockCandidates()) {
    const s = Math.ceil((c.endsAt - Date.now()) / 1000);
    let rec = beepSeen[c.key];
    if (!rec || Math.abs(rec.endsAt - c.endsAt) > 1500) { rec = beepSeen[c.key] = { endsAt: c.endsAt, s: 99 }; }
    if (s >= 1 && s <= 10 && rec.s !== s) { rec.s = s; beepTick(s, false); pulseDeadline(c.endsAt); }
    else if (s <= 0 && rec.s !== 0) { rec.s = 0; beepTick(0, true); pulseDeadline(c.endsAt); }
  }
}

// Ticker: countdown labels and clock beeps, no full re-render.
setInterval(() => {
  runClockBeeps();
  document.querySelectorAll('[data-deadline]').forEach((el) => {
    const left = Math.max(0, Math.round((Number(el.dataset.deadline) - Date.now()) / 1000));
    el.textContent = left + 's';
  });
  // KP12: the turn ring depletes against the room's turn timer length.
  document.querySelectorAll('.timer-ring').forEach((rg) => {
    const dl = Number(rg.getAttribute('data-ring-deadline'));
    const total = Math.max(1, (state && state.settings && state.settings.turnTimerSec) || 60);
    const leftS = Math.max(0, (dl - Date.now()) / 1000);
    const fg = rg.querySelector('.ring-fg');
    if (fg) fg.style.strokeDashoffset = (RING_CIRC * (1 - Math.min(1, leftS / total))).toFixed(1);
  });
  const clk = $('infClock');
  if (clk && state && state.inf) {
    if (state.inf.phaseEndsAt) {
      const s = Math.max(0, Math.floor((state.inf.phaseEndsAt - Date.now()) / 1000));
      clk.textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
    } else if (state.inf.hornAt) {
      const s = Math.max(0, Math.floor((state.inf.hornAt - Date.now()) / 1000));
      clk.textContent = 'Horn in ' + Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
    } else clk.textContent = 'Phase open';
    // Keep the strip's full line (title + accessible name) honest as
    // the clock runs, and flag the final 60 seconds of a phase.
    const bar = $('infBar');
    if (bar && state.status === 'playing') {
      const line = infStripLine(state);
      if (line && line !== infBarShownLine) {
        infBarShownLine = line;
        bar.title = line;
        bar.setAttribute('aria-label', line);
      }
      const remain = state.inf.phaseEndsAt ? state.inf.phaseEndsAt - Date.now() : null;
      bar.classList.toggle('warn', remain != null && remain <= 60000 && remain > 0 && state.inf.phase < 7);
    }
  }
  // KP9: the match clock ticks inside the header room chip.
  if (state) updateRoomChip(state);
  if (state && state.paused) paintPauseClock(window.__pauseShot || state);
  if (state && state.linkWait) paintLinkBanner(state);
}, 500);

// KP14: UI taps are a faint tick, delegated on pointerdown so the tick
// lands with the press, not the release. Buttons that carry their own
// beats (actions, bids, the audio and graphics controls, anything in
// the action bar or auction panel) are skipped.
document.addEventListener('pointerdown', (e) => {
  const b = e.target && e.target.closest ? e.target.closest('.ubtn, .btn, [data-close], #shareBtn') : null;
  if (!b || b.disabled) return;
  if (b.hasAttribute('data-act') || b.hasAttribute('data-bid')) return;
  if (b.id === 'muteBtn' || b.id === 'tierBtn') return;
  if (b.closest('#actionBar') || b.closest('#auctionSlot') || b.closest('#auctionOverlay') || b.closest('#hudTray')) return;
  logSfx('tap', null, 'ui');
  sfx.tap();
}, true);

const tray = $('hudTray');
if (tray) tray.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || b.id === 'viewToggle') return;
  if (b.id === 'hudPlayers') openHud('players');
  else if (b.id === 'hudCashBtn') {
    if (!(state && state.practice && state.practice.kind !== 'free' && state.practice.action !== 'free')) openHud('wallet');
  }
  else if (b.id === 'hudDeals') openHud('deals');
  else if (b.id === 'hudPause') send('propose_pause', { kind: 'pause' });
});
const viewBtn = $('viewToggle');
if (viewBtn) viewBtn.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  const found = window.KP3D && typeof KP3D.pingToken === 'function' && KP3D.pingToken(myId);
  toast(found ? 'Your token dey flash. The board stays full.' : 'Your token no dey on the board yet.');
});
const recordsBtn = $('recordsBtn');
if (recordsBtn) recordsBtn.addEventListener('click', () => openRecords());
paintViewToggle();
connect();

// ---------------------------------------------------------------------------
// Landing sticker rebuild (presentation only): the dice name filler, the
// mode rules sheets and the Toll Holiday live marker. No game state lives
// here; the dice writes through the same input the player types in, and
// the rules sheet only reads the captions the cards already carried.
// ---------------------------------------------------------------------------
(function () {
  const FUN_NAMES = ['Baba Suwe', 'Naija Ninja', 'Mama Put Boss', 'Danfo Driver', 'Owambe Queen', 'Suya Master', 'Area Coordinator', 'Jollof Baron', 'Kolo Breaker', 'Lekki Landlord', 'Abuja Big Boy', 'Warri Sharp Guy', 'Ibadan Investor', 'PH Money', 'Kano Merchant', 'Enugu Eagle'];
  const dice = $('nameDice');
  const nameEl = $('nameIn');
  const ghost = $('nameGhost');
  const reducedMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  // The name machine: while the field is empty, fun names cycle inside
  // the field itself (the ghost line). The dice slot-spins the same
  // line and lands one name as the real value. Once a name is typed,
  // remembered or landed, the cycling stops for good and a typed name
  // is never overwritten.
  let nameSettled = !!(nameEl && nameEl.value);
  let nameSpinning = false;
  let ghostIdx = Math.floor(Math.random() * FUN_NAMES.length);
  function showGhost(text) {
    if (!ghost) return;
    ghost.textContent = text;
    ghost.classList.remove('swap'); void ghost.offsetWidth; ghost.classList.add('swap');
  }
  function stopCycler() {
    nameSettled = true;
    if (ghost) ghost.textContent = '';
  }
  function landName(next) {
    if (!nameEl) return;
    nameEl.value = next;
    nameEl.dispatchEvent(new Event('input', { bubbles: true }));
    nameEl.dispatchEvent(new Event('change', { bubbles: true }));
    if (typeof window.__kpUiTap === 'function') window.__kpUiTap('big');
    stopCycler();
  }
  if (nameEl) nameEl.addEventListener('input', () => { if (nameEl.value) stopCycler(); });
  if (nameEl && ghost && !nameSettled) {
    nameEl.removeAttribute('placeholder');
    showGhost(FUN_NAMES[ghostIdx]);
    if (!reducedMotion) setInterval(() => {
      if (nameSettled || nameSpinning || nameEl.value || document.hidden) return;
      const landing = $('view-landing');
      if (landing && !landing.classList.contains('active')) return;
      ghostIdx = (ghostIdx + 1 + Math.floor(Math.random() * 3)) % FUN_NAMES.length;
      showGhost(FUN_NAMES[ghostIdx]);
    }, 2000);
  }
  if (dice) dice.addEventListener('click', () => {
    if (!nameEl || nameSpinning) return;
    let next = FUN_NAMES[Math.floor(Math.random() * FUN_NAMES.length)];
    if (next === nameEl.value) next = FUN_NAMES[(FUN_NAMES.indexOf(next) + 1) % FUN_NAMES.length];
    if (reducedMotion || !ghost) { landName(next); return; }
    nameSpinning = true;
    dice.classList.add('rolling');
    nameEl.value = '';
    let ticks = 0;
    const spin = setInterval(() => {
      ticks++;
      showGhost(FUN_NAMES[Math.floor(Math.random() * FUN_NAMES.length)]);
      if (ticks % 2 === 0 && typeof window.__kpUiTap === 'function') window.__kpUiTap('small');
      if (ticks >= 9) {
        clearInterval(spin);
        nameSpinning = false;
        dice.classList.remove('rolling');
        landName(next);
      }
    }, 70);
  });

  const MODE_INFO = {
    optTimed: { title: 'Timed game, 60 minutes', body: 'At the horn, richest net worth wins. Inflation Mode runs on its own phase clock instead.' },
    optDoubleStart: { title: 'Double salary on exact START landing', body: 'Off by default. Inflation Mode no dey allow am at all.' },
    optNoRentJail: { title: 'No rent while owner dey Kirikiri', body: 'Off by default: rent still flows to players inside.' },
    optFirstLap: { title: 'First lap, no buying', body: 'Off by default: everybody must complete one lap before any purchase.' },
    optChaos: { title: 'Nepo / Lapo Chaos seats', body: 'Off by default, never for quick play. One seat starts rich with a free deed, one seat starts poor with first rent forgiven.' },
    optVoice: { title: 'Voice alert for payments received', body: 'On by default. When money land for a player, their phone announces am out loud: Payment received, plus the exact amount. Every player fit switch voice off for their own phone.' },
    optBigDaddy: { title: 'Big Daddy pop-ups', body: 'On by default. Big Daddy slides in for a big rent, the pot, Kirikiri, a new salary. He never blocks your turn. This phone only.' },
    presetSel: { title: 'Inflation preset', body: 'Rent multiplies by your dice from Phase 2. Passage rights and collateral loans run as registered contracts.' },
    optTimer: { title: 'Turn decision timer', body: 'How long a player gets on each turn to decide before the game moves on. Pick No timer for a fully relaxed game.' },
    tollHoliday: { title: 'Toll Holiday', body: 'While Toll Holiday is live, toll gates charge nothing: you pass free. It is a weekly event the game switches on by itself, not a room setting, so there is no switch for it here. The Today rail on this page shows the event of the week.' }
  };
  const sheet = $('modeInfoSheet');
  const sheetTitle = $('modeInfoTitle');
  const sheetBody = $('modeInfoBody');
  function closeInfo() {
    if (!sheet) return;
    sheet.classList.remove('open');
    sheet.hidden = true;
  }
  function openInfo(key) {
    const info = MODE_INFO[key];
    if (!info || !sheet || !sheetTitle || !sheetBody) return;
    sheetTitle.textContent = info.title;
    sheetBody.textContent = info.body;
    sheet.hidden = false;
    requestAnimationFrame(() => sheet.classList.add('open'));
  }
  document.querySelectorAll('.mode-info').forEach((b) => b.addEventListener('click', (e) => {
    e.stopPropagation();
    openInfo(b.dataset.info);
  }));
  if (sheet) {
    sheet.addEventListener('click', (e) => { if (e.target === sheet) closeInfo(); });
    const x = $('modeInfoClose');
    if (x) x.addEventListener('click', closeInfo);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !sheet.hidden) closeInfo(); });
  }

  // Toll Holiday live marker: mirrors the Today rail event banner, which
  // the retention view paints from the server event of the week. When the
  // banner is showing Toll Holiday, the card shows its LIVE pill; any
  // other week, or no banner, the pill stays hidden.
  const tollPill = $('tollLivePill');
  const eventBanner = $('eventBanner');
  function syncTollPill() {
    if (!tollPill || !eventBanner) return;
    const live = !eventBanner.classList.contains('hidden') && /toll holiday/i.test(eventBanner.textContent || '');
    tollPill.classList.toggle('hidden', !live);
  }
  if (eventBanner && window.MutationObserver) {
    new MutationObserver(syncTollPill).observe(eventBanner, { childList: true, attributes: true, attributeFilter: ['class'] });
  }
  syncTollPill();
})();
