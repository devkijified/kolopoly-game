(function () {
  'use strict';

  const STAKED_DISABLED_LINE = 'Voice chat is only available in 2-player staked games and free games.';
  const MUTE_ALL_KEY = 'whot_voice_mute_all';
  const MUTE_PEERS_KEY = 'whot_voice_muted_peers';

  const host = () => window.__whotVoiceHost || null;

  function loadBool(key) {
    try { return localStorage.getItem(key) === '1'; } catch (e) { return false; }
  }
  function saveBool(key, val) {
    try { localStorage.setItem(key, val ? '1' : '0'); } catch (e) {}
  }
  function loadMutedPeers() {
    try {
      const raw = localStorage.getItem(MUTE_PEERS_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return new Set(Array.isArray(arr) ? arr.map(String) : []);
    } catch (e) { return new Set(); }
  }
  function saveMutedPeers(set) {
    try { localStorage.setItem(MUTE_PEERS_KEY, JSON.stringify([...set])); } catch (e) {}
  }

  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function micSvg(muted) {
    if (muted) {
      return '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<line x1="2" y1="2" x2="22" y2="22"/>' +
        '<path d="M18.89 13.23A7.12 7.12 0 0 0 19 12v-2"/>' +
        '<path d="M5 10v2a7 7 0 0 0 12 5"/>' +
        '<path d="M15 9.34V5a3 3 0 0 0-5.68-1.33"/>' +
        '<path d="M9 9v3a3 3 0 0 0 5.12 2.12"/>' +
        '<line x1="12" y1="19" x2="12" y2="22"/>' +
        '</svg>';
    }
    return '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<rect x="9" y="2" width="6" height="11" rx="3"/>' +
      '<path d="M5 10v2a7 7 0 0 0 14 0v-2"/>' +
      '<line x1="12" y1="19" x2="12" y2="22"/>' +
      '</svg>';
  }

  function speakerSvg(muted) {
    if (muted) {
      return '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>' +
        '<line x1="22" y1="9" x2="16" y2="15"/>' +
        '<line x1="16" y1="9" x2="22" y2="15"/>' +
        '</svg>';
    }
    return '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>' +
      '<path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>' +
      '<path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>' +
      '</svg>';
  }

  const v = {
    roomCode: '',
    room: null,
    enabled: false,
    joining: false,
    pttHeld: false,
    micDenied: false,
    micError: '',
    needsAudioUnlock: false,
    backgrounded: false,
    muteAll: loadBool(MUTE_ALL_KEY),
    mutedPeers: loadMutedPeers(),
    localStream: null,
    iceServers: null,
    iceExpiresAt: 0,
    peers: new Map(), // peerId -> { pc, audioEl, pendingIce: [], connected: false }
    earlyIce: new Map(), // peerId -> candidate[] received before RTCPeerConnection exists
    speaking: new Set(), // peerIds currently speaking (including local youId)
    sheetOpen: false,
    controlsEl: null,
    pttBtn: null,
    menuBtn: null,
    audioRoot: null,
  };

  function getAudioRoot() {
    if (v.audioRoot && v.audioRoot.isConnected) return v.audioRoot;
    let root = document.getElementById('voice-audio-root');
    if (!root) {
      root = document.createElement('div');
      root.id = 'voice-audio-root';
      root.setAttribute('aria-hidden', 'true');
      document.body.appendChild(root);
    }
    v.audioRoot = root;
    return root;
  }

  function roomVoiceStatus(room) {
    if (!room) return { allowed: false, reason: '' };
    if (room.status !== 'lobby' && room.status !== 'playing') {
      return { allowed: false, reason: 'Voice chat ends when the game finishes.' };
    }
    if (Number(room.stakeNaira) > 0) {
      const count = (room.players || []).length;
      if (Number(room.maxPlayers) !== 2 || count > 2) {
        return { allowed: false, reason: STAKED_DISABLED_LINE };
      }
    }
    return { allowed: true, reason: '' };
  }

  function isPeerMuted(peerId) {
    // While the app is in the background, every remote voice is silent.
    return v.backgrounded || v.muteAll || v.mutedPeers.has(String(peerId));
  }

  function updateMusicDuck() {
    const h = host();
    if (!h || typeof h.setMusicDuck !== 'function') return;
    let active = v.pttHeld;
    if (!active) {
      for (const id of v.speaking) {
        if (v.room && id === v.room.youId) { active = true; break; }
        if (!isPeerMuted(id)) { active = true; break; }
      }
    }
    h.setMusicDuck(active);
  }

  function applySpeakingClasses() {
    const room = v.room;
    if (!room) return;
    const opps = document.querySelectorAll('.opp[data-player-id]');
    opps.forEach((el) => {
      const pid = el.getAttribute('data-player-id');
      const isTalk = v.speaking.has(pid) && !isPeerMuted(pid);
      el.classList.toggle('voice-speaking', isTalk);
    });
    const myDot = document.querySelector('.you-row .avatar-dot');
    if (myDot) {
      myDot.classList.toggle('voice-speaking', v.pttHeld || v.speaking.has(room.youId));
    }
    updateMusicDuck();
  }

  function applyAudioMuteStates() {
    for (const [peerId, rec] of v.peers.entries()) {
      if (rec.audioEl) {
        rec.audioEl.muted = isPeerMuted(peerId);
      }
    }
    updateControlsAppearance();
    applySpeakingClasses();
  }

  function unlockRemoteAudioPlayback() {
    const h = host();
    if (h && typeof h.unlockAudio === 'function') {
      try { h.unlockAudio(); } catch (e) {}
    }
    let stillBlocked = false;
    for (const [peerId, rec] of v.peers.entries()) {
      if (!rec.audioEl) continue;
      rec.audioEl.muted = isPeerMuted(peerId);
      const p = rec.audioEl.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          stillBlocked = true;
          v.needsAudioUnlock = true;
          renderUnlockPill();
        });
      }
    }
    if (!stillBlocked && v.needsAudioUnlock) {
      v.needsAudioUnlock = false;
      renderUnlockPill();
    }
  }

  function renderUnlockPill() {
    const existing = document.getElementById('voice-unlock-pill');
    const zone = document.querySelector('.turn-zone');
    if (!v.needsAudioUnlock || !zone || v.muteAll) {
      if (existing) existing.remove();
      return;
    }
    if (!existing) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'voice-unlock-pill';
      btn.className = 'voice-unlock-pill';
      btn.textContent = 'Tap to hear voice chat';
      btn.addEventListener('click', () => {
        v.needsAudioUnlock = false;
        unlockRemoteAudioPlayback();
        renderUnlockPill();
      });
      zone.appendChild(btn);
    }
  }

  async function fetchIceServers(code) {
    if (v.iceServers && Date.now() < v.iceExpiresAt - 60000) {
      return v.iceServers;
    }
    const h = host();
    if (!h) return [{ urls: ['stun:stun.l.google.com:19302'] }];
    const st = h.getState();
    const res = await h.api('/api/voice/ice', {
      body: { code, guestId: st.guestId, name: st.name },
    });
    v.iceServers = Array.isArray(res.iceServers) && res.iceServers.length
      ? res.iceServers
      : [{ urls: ['stun:stun.l.google.com:19302'] }];
    v.iceExpiresAt = Date.now() + (Number(res.ttl) || 3600) * 1000;
    return v.iceServers;
  }

  async function ensureMicStream() {
    if (v.localStream && v.localStream.getAudioTracks().some((t) => t.readyState === 'live')) {
      return v.localStream;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      v.micDenied = true;
      v.micError = 'This browser does not support microphone voice chat.';
      updateControlsAppearance();
      throw new Error(v.micError);
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
      // Push-to-talk: keep mic muted until actively held.
      stream.getAudioTracks().forEach((t) => { t.enabled = false; });
      v.localStream = stream;
      v.micDenied = false;
      v.micError = '';
      return stream;
    } catch (err) {
      v.micDenied = true;
      const name = err && err.name ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        v.micError = 'Microphone access was denied. Allow mic permission in your browser settings to talk.';
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        v.micError = 'No microphone was found on this device.';
      } else {
        v.micError = 'Could not start the microphone. Check your browser permissions.';
      }
      updateControlsAppearance();
      const h = host();
      if (h) h.toast(v.micError);
      throw err;
    }
  }

  function sendSignal(msg) {
    const h = host();
    if (!h) return;
    h.wsSend(msg);
  }

  function closePeer(peerId) {
    const rec = v.peers.get(peerId);
    if (!rec) return;
    v.peers.delete(peerId);
    v.earlyIce.delete(peerId);
    v.speaking.delete(peerId);
    try { rec.pc.onicecandidate = null; rec.pc.ontrack = null; rec.pc.onconnectionstatechange = null; rec.pc.close(); } catch (e) {}
    if (rec.audioEl) {
      try { rec.audioEl.pause(); rec.audioEl.srcObject = null; rec.audioEl.remove(); } catch (e) {}
    }
    applySpeakingClasses();
    if (v.sheetOpen) renderVoiceSheet();
  }

  async function ensurePeer(peerId, shouldOffer) {
    const room = v.room;
    if (!room || !peerId || peerId === room.youId) return null;
    const pl = (room.players || []).find((p) => p.id === peerId);
    if (!pl || pl.isBot) return null;

    let rec = v.peers.get(peerId);
    if (rec && rec.pc && rec.pc.signalingState !== 'closed') {
      return rec;
    }
    if (rec) closePeer(peerId);

    const iceServers = await fetchIceServers(room.code);
    const pc = new RTCPeerConnection({ iceServers });

    const audioEl = document.createElement('audio');
    audioEl.autoplay = true;
    audioEl.playsInline = true;
    audioEl.setAttribute('playsinline', '');
    audioEl.setAttribute('webkit-playsinline', '');
    audioEl.muted = isPeerMuted(peerId);
    getAudioRoot().appendChild(audioEl);

    rec = { pc, audioEl, pendingIce: [], connected: false };
    v.peers.set(peerId, rec);

    if (shouldOffer) {
      try {
        const tr = pc.addTransceiver('audio', { direction: 'sendrecv' });
        if (v.pttHeld && v.localStream) {
          const track = v.localStream.getAudioTracks()[0];
          if (track) tr.sender.replaceTrack(track).catch(() => {});
        }
      } catch (e) {
        if (v.localStream) {
          v.localStream.getAudioTracks().forEach((track) => pc.addTrack(track, v.localStream));
        }
      }
    }

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        sendSignal({
          type: 'voice_ice',
          to: peerId,
          candidate: {
            candidate: ev.candidate.candidate,
            sdpMid: ev.candidate.sdpMid,
            sdpMLineIndex: ev.candidate.sdpMLineIndex,
          },
        });
      }
    };

    pc.ontrack = (ev) => {
      const stream = (ev.streams && ev.streams[0]) ? ev.streams[0] : new MediaStream([ev.track]);
      audioEl.srcObject = stream;
      audioEl.muted = isPeerMuted(peerId);
      const p = audioEl.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          v.needsAudioUnlock = true;
          renderUnlockPill();
        });
      }
    };

    pc.onconnectionstatechange = () => {
      const st = pc.connectionState;
      rec.connected = st === 'connected';
      if (st === 'failed' || st === 'closed') {
        closePeer(peerId);
      } else if (v.sheetOpen) {
        renderVoiceSheet();
      }
    };

    if (shouldOffer) {
      const offer = await pc.createOffer({ offerToReceiveAudio: true });
      await pc.setLocalDescription(offer);
      sendSignal({
        type: 'voice_offer',
        to: peerId,
        sdp: { type: offer.type, sdp: offer.sdp },
      });
    }
    return rec;
  }

  async function enableVoice() {
    const room = v.room;
    const status = roomVoiceStatus(room);
    if (!status.allowed) {
      const h = host();
      if (h && status.reason) h.toast(status.reason);
      return false;
    }
    if (v.enabled && v.localStream) return true;
    if (v.joining) return false;
    v.joining = true;
    try {
      await ensureMicStream();
      await fetchIceServers(room.code);
      v.enabled = true;
      // Sync track state across existing peers (no renegotiation needed with sendrecv transceivers).
      syncLocalTrackToPeers(v.pttHeld);
      sendSignal({ type: 'voice_join' });
      updateControlsAppearance();
      return true;
    } catch (e) {
      return false;
    } finally {
      v.joining = false;
    }
  }

  function syncLocalTrackToPeers(talking) {
    const track = talking && v.localStream ? (v.localStream.getAudioTracks()[0] || null) : null;
    for (const rec of v.peers.values()) {
      if (!rec.pc || rec.pc.signalingState === 'closed') continue;
      const transceivers = rec.pc.getTransceivers ? rec.pc.getTransceivers() : [];
      const audioTr = transceivers.find((t) => (t.receiver && t.receiver.track && t.receiver.track.kind === 'audio') || (t.sender && (!t.sender.track || t.sender.track.kind === 'audio')));
      if (audioTr && audioTr.sender && typeof audioTr.sender.replaceTrack === 'function') {
        audioTr.sender.replaceTrack(track).catch(() => {});
      }
    }
  }

  function setLocalTalking(talking) {
    const room = v.room;
    if (!room) talking = false;
    if (talking && (!v.enabled || !v.localStream)) return;
    const changed = v.pttHeld !== talking;
    v.pttHeld = talking;
    if (v.localStream) {
      v.localStream.getAudioTracks().forEach((t) => { t.enabled = talking; });
    }
    syncLocalTrackToPeers(talking);
    if (room && room.youId) {
      if (talking) v.speaking.add(room.youId);
      else v.speaking.delete(room.youId);
    }
    if (changed && v.enabled) {
      sendSignal({ type: 'voice_speaking', speaking: talking });
    }
    updateControlsAppearance();
    applySpeakingClasses();
  }

  async function startPtt(ev) {
    if (ev && ev.cancelable) ev.preventDefault();
    unlockRemoteAudioPlayback();
    const room = v.room;
    const status = roomVoiceStatus(room);
    if (!status.allowed) {
      const h = host();
      if (h && status.reason) h.toast(status.reason);
      return;
    }
    const wasEnabled = v.enabled;
    if (!wasEnabled) {
      const ok = await enableVoice();
      if (!ok) return;
      // On very first tap that triggered a permission prompt, do not get stuck talking
      // if the user already lifted their finger while answering the browser dialog.
      if (!v._pointerStillDown) return;
    }
    if (v.backgrounded || document.visibilityState === 'hidden') return;
    setLocalTalking(true);
  }

  function stopPtt() {
    v._pointerStillDown = false;
    if (v.pttHeld) setLocalTalking(false);
  }

  function teardown(sendLeave) {
    stopPtt();
    if (sendLeave && v.enabled && v.roomCode) {
      sendSignal({ type: 'voice_leave' });
    }
    for (const peerId of [...v.peers.keys()]) {
      closePeer(peerId);
    }
    if (v.localStream) {
      v.localStream.getTracks().forEach((t) => { try { t.stop(); } catch (e) {} });
      v.localStream = null;
    }
    v.enabled = false;
    v.joining = false;
    v.speaking.clear();
    v.earlyIce.clear();
    v.needsAudioUnlock = false;
    v.iceServers = null;
    v.iceExpiresAt = 0;
    v.roomCode = '';
    v.room = null;
    updateMusicDuck();
    renderUnlockPill();
  }

  function ensureControlsDom() {
    if (v.controlsEl) return v.controlsEl;
    const wrap = document.createElement('div');
    wrap.className = 'voice-controls';
    wrap.id = 'voice-controls';

    const ptt = document.createElement('button');
    ptt.type = 'button';
    ptt.className = 'voice-ptt-btn';
    ptt.id = 'voice-ptt-btn';
    ptt.setAttribute('aria-label', 'Hold to talk');
    ptt.title = 'Hold to talk';
    ptt.innerHTML = micSvg(false);

    const onDown = (ev) => {
      v._pointerStillDown = true;
      startPtt(ev);
    };
    ptt.addEventListener('pointerdown', onDown);
    ptt.addEventListener('contextmenu', (ev) => ev.preventDefault());
    ptt.addEventListener('keydown', (ev) => {
      if ((ev.key === ' ' || ev.key === 'Enter') && !ev.repeat) {
        v._pointerStillDown = true;
        startPtt(ev);
      }
    });
    ptt.addEventListener('keyup', (ev) => {
      if (ev.key === ' ' || ev.key === 'Enter') stopPtt();
    });

    const menu = document.createElement('button');
    menu.type = 'button';
    menu.className = 'voice-menu-btn';
    menu.id = 'voice-menu-btn';
    menu.setAttribute('aria-label', 'Voice settings and mute');
    menu.title = 'Voice settings';
    menu.innerHTML = speakerSvg(v.muteAll);
    menu.addEventListener('click', () => {
      unlockRemoteAudioPlayback();
      openVoiceSheet();
    });

    wrap.appendChild(ptt);
    wrap.appendChild(menu);

    v.controlsEl = wrap;
    v.pttBtn = ptt;
    v.menuBtn = menu;
    return wrap;
  }

  function updateControlsAppearance() {
    if (!v.pttBtn || !v.menuBtn) return;
    const status = roomVoiceStatus(v.room);
    v.pttBtn.classList.toggle('disabled', !status.allowed);
    v.pttBtn.classList.toggle('ready', status.allowed && v.enabled && !v.pttHeld);
    v.pttBtn.classList.toggle('talking', status.allowed && v.pttHeld);
    v.pttBtn.classList.toggle('denied', status.allowed && v.micDenied);
    v.pttBtn.innerHTML = micSvg(!status.allowed || v.micDenied);
    v.pttBtn.setAttribute('aria-pressed', v.pttHeld ? 'true' : 'false');
    v.pttBtn.setAttribute('aria-label', !status.allowed ? status.reason : (v.pttHeld ? 'Talking, release to stop' : 'Hold to talk'));

    v.menuBtn.classList.toggle('all-muted', v.muteAll);
    v.menuBtn.innerHTML = speakerSvg(v.muteAll) + (v.enabled && !v.muteAll ? '<span class="voice-dot" aria-hidden="true"></span>' : '');
  }

  function openVoiceSheet() {
    v.sheetOpen = true;
    renderVoiceSheet();
  }

  function renderVoiceSheet() {
    const h = host();
    if (!h || !v.room) return;
    const status = roomVoiceStatus(v.room);
    const humans = (v.room.players || []).filter((p) => !p.isBot && p.id !== v.room.youId);

    let statusText = 'Voice is off until you hold the mic button. Release to stop talking.';
    let statusClass = 'voice-sheet-status';
    if (!status.allowed) {
      statusText = status.reason;
      statusClass = 'voice-sheet-status warn';
    } else if (v.micDenied && v.micError) {
      statusText = v.micError;
      statusClass = 'voice-sheet-status warn';
    } else if (v.enabled) {
      statusText = 'Voice is ready. Hold the mic button at the table to talk.';
    }

    const peerRows = humans.length
      ? humans.map((p) => {
          const muted = isPeerMuted(p.id);
          const rec = v.peers.get(p.id);
          const isTalk = v.speaking.has(p.id) && !muted;
          const meta = muted ? 'Muted' : (isTalk ? 'Speaking now' : (rec && rec.connected ? 'Connected' : (p.connected ? 'At table' : 'Offline')));
          return '<div class="voice-peer-row">' +
            '<div class="voice-peer-info">' +
            '<span class="voice-peer-name">' + escHtml(p.name) + '</span>' +
            '<span class="voice-peer-meta' + (isTalk ? ' speaking' : '') + '">' + escHtml(meta) + '</span>' +
            '</div>' +
            '<button type="button" class="voice-mute-toggle' + (muted ? ' muted' : '') + '" data-voice-mute-peer="' + escHtml(p.id) + '">' +
            (muted ? 'Unmute' : 'Mute') + '</button></div>';
        }).join('')
      : '<p class="muted" style="margin-top:10px">No other players at this table yet. Bots do not use voice.</p>';

    const html = '<div class="sheet-head"><h3>Voice chat</h3>' +
      '<button type="button" class="x-btn" data-action="close-sheet" aria-label="Close">✕</button></div>' +
      '<div class="sheet-body">' +
      '<p class="' + statusClass + '">' + escHtml(statusText) + '</p>' +
      '<button type="button" class="toggle-row" id="voice-mute-all-toggle" role="switch" aria-checked="' + (v.muteAll ? 'true' : 'false') + '">' +
      '<span class="grow"><span class="t-title">Mute all voice</span>' +
      '<span class="t-sub" style="display:block">Silence everyone at the table. Saved on this device.</span></span>' +
      '<span class="switch" aria-hidden="true"></span></button>' +
      '<div class="voice-peer-list">' + peerRows + '</div>' +
      '</div>';

    h.openSheet(html);
    const allBtn = document.getElementById('voice-mute-all-toggle');
    if (allBtn) {
      allBtn.addEventListener('click', () => {
        v.muteAll = !v.muteAll;
        saveBool(MUTE_ALL_KEY, v.muteAll);
        applyAudioMuteStates();
        renderVoiceSheet();
      });
    }
    document.querySelectorAll('[data-voice-mute-peer]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pid = btn.getAttribute('data-voice-mute-peer');
        if (!pid) return;
        if (v.mutedPeers.has(pid)) v.mutedPeers.delete(pid);
        else v.mutedPeers.add(pid);
        saveMutedPeers(v.mutedPeers);
        applyAudioMuteStates();
        renderVoiceSheet();
      });
    });
  }

  // Global release listeners so holding PTT survives re-renders & touch cancellation.
  window.addEventListener('pointerup', stopPtt);
  window.addEventListener('pointercancel', stopPtt);
  window.addEventListener('blur', stopPtt);
  function setBackgrounded(hidden) {
    hidden = !!hidden;
    if (hidden) stopPtt();
    if (v.backgrounded === hidden) return;
    v.backgrounded = hidden;
    for (const [peerId, rec] of v.peers.entries()) {
      if (!rec.audioEl) continue;
      try {
        if (hidden) { rec.audioEl.muted = true; rec.audioEl.pause(); }
        else {
          rec.audioEl.muted = isPeerMuted(peerId);
          const p = rec.audioEl.play();
          if (p && p.catch) p.catch(() => { v.needsAudioUnlock = true; });
        }
      } catch (e) {}
    }
    updateControlsAppearance();
  }
  document.addEventListener('visibilitychange', () => {
    setBackgrounded(document.visibilityState === 'hidden');
  });
  window.addEventListener('pagehide', () => setBackgrounded(true));
  window.addEventListener('pageshow', () => setBackgrounded(document.visibilityState === 'hidden'));
  document.addEventListener('freeze', () => setBackgrounded(true));
  document.addEventListener('click', (ev) => {
    const t = ev.target && ev.target.closest ? ev.target.closest('[data-action="close-sheet"], [data-action="backdrop"]') : null;
    if (t) v.sheetOpen = false;
  });

  window.WhotVoice = {
    syncTable(room) {
      if (!room || room.status === 'finished' || room.status === 'cancelled') {
        if (v.roomCode) teardown(false);
        return;
      }
      if (v.roomCode && v.roomCode !== room.code) {
        teardown(true);
      }
      v.roomCode = room.code;
      v.room = room;

      const status = roomVoiceStatus(room);
      if (!status.allowed && v.enabled) {
        teardown(false);
        v.roomCode = room.code;
        v.room = room;
      }

      // Clean up peers who left the room.
      const memberIds = new Set((room.players || []).filter((p) => !p.isBot).map((p) => p.id));
      for (const peerId of [...v.peers.keys()]) {
        if (!memberIds.has(peerId)) closePeer(peerId);
      }

      const turnLine = document.querySelector('.turn-line');
      if (turnLine) {
        const controls = ensureControlsDom();
        const teaseFab = turnLine.querySelector('.tease-fab');
        if (teaseFab) turnLine.insertBefore(controls, teaseFab);
        else turnLine.appendChild(controls);
        updateControlsAppearance();
      }

      const turnZone = document.querySelector('.turn-zone');
      if (turnZone) {
        let note = document.getElementById('voice-disabled-note');
        if (!status.allowed && status.reason) {
          if (!note) {
            note = document.createElement('div');
            note.id = 'voice-disabled-note';
            note.className = 'voice-disabled-note';
            note.setAttribute('role', 'status');
            turnZone.appendChild(note);
          }
          note.textContent = status.reason;
        } else if (note) {
          note.remove();
        }
      }

      renderUnlockPill();
      applySpeakingClasses();
    },

    onWsReconnect() {
      if (v.enabled && v.room && roomVoiceStatus(v.room).allowed) {
        // Close stale peer connections and rejoin cleanly on the fresh socket.
        for (const peerId of [...v.peers.keys()]) closePeer(peerId);
        sendSignal({ type: 'voice_join' });
      }
    },

    onLeave() {
      teardown(true);
    },

    async onSignal(msg) {
      if (!msg || !v.room) return;
      const room = v.room;
      const status = roomVoiceStatus(room);

      if (msg.type === 'voice_ended') {
        teardown(false);
        return;
      }
      if (msg.type === 'voice_error') {
        const h = host();
        if (h && msg.message) h.toast(msg.message);
        return;
      }
      if (!status.allowed) return;

      if (msg.type === 'voice_peers' && Array.isArray(msg.peers)) {
        for (const peerId of msg.peers) {
          if (peerId === room.youId) continue;
          const shouldOffer = String(room.youId) < String(peerId);
          try { await ensurePeer(peerId, shouldOffer); } catch (e) {}
        }
        return;
      }

      if (msg.type === 'voice_peer_joined' && msg.from && msg.from !== room.youId) {
        // Even if we haven't tapped mic yet, we can receive their audio unless muted.
        const shouldOffer = String(room.youId) < String(msg.from);
        if (v.enabled || !shouldOffer) {
          try { await ensurePeer(msg.from, shouldOffer); } catch (e) {}
        } else {
          // Join as receive-only peer if we are the offerer side so we can hear them.
          try { await ensurePeer(msg.from, true); } catch (e) {}
        }
        return;
      }

      if (msg.type === 'voice_peer_left' && msg.from) {
        closePeer(msg.from);
        return;
      }

      if (msg.type === 'voice_speaking' && msg.from) {
        if (msg.speaking) v.speaking.add(msg.from);
        else v.speaking.delete(msg.from);
        applySpeakingClasses();
        if (v.sheetOpen) renderVoiceSheet();
        return;
      }

      if (msg.type === 'voice_offer' && msg.from && msg.sdp) {
        try {
          const rec = await ensurePeer(msg.from, false);
          if (!rec) return;
          await rec.pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
          const early = v.earlyIce.get(msg.from) || [];
          v.earlyIce.delete(msg.from);
          for (const c of early.concat(rec.pendingIce.splice(0))) {
            try { await rec.pc.addIceCandidate(new RTCIceCandidate(c)); } catch (e) {}
          }
          if (rec.pc.getTransceivers) {
            rec.pc.getTransceivers().forEach((t) => {
              if (t.receiver && t.receiver.track && t.receiver.track.kind === 'audio') {
                t.direction = 'sendrecv';
                if (v.pttHeld && v.localStream) {
                  const track = v.localStream.getAudioTracks()[0];
                  if (track) t.sender.replaceTrack(track).catch(() => {});
                }
              }
            });
          }
          const answer = await rec.pc.createAnswer();
          await rec.pc.setLocalDescription(answer);
          sendSignal({
            type: 'voice_answer',
            to: msg.from,
            sdp: { type: answer.type, sdp: answer.sdp },
          });
        } catch (e) {}
        return;
      }

      if (msg.type === 'voice_answer' && msg.from && msg.sdp) {
        const rec = v.peers.get(msg.from);
        if (!rec) return;
        try {
          await rec.pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
          for (const c of rec.pendingIce.splice(0)) {
            try { await rec.pc.addIceCandidate(new RTCIceCandidate(c)); } catch (e) {}
          }
        } catch (e) {}
        return;
      }

      if (msg.type === 'voice_ice' && msg.from && msg.candidate) {
        const rec = v.peers.get(msg.from);
        if (!rec) {
          if (!v.earlyIce.has(msg.from)) v.earlyIce.set(msg.from, []);
          const buf = v.earlyIce.get(msg.from);
          if (buf.length < 64) buf.push(msg.candidate);
          return;
        }
        if (rec.pc.remoteDescription && rec.pc.remoteDescription.type) {
          try { await rec.pc.addIceCandidate(new RTCIceCandidate(msg.candidate)); } catch (e) {}
        } else {
          rec.pendingIce.push(msg.candidate);
        }
      }
    },

    // Diagnostic helper for automated WebRTC verification.
    async getStatsSummary() {
      const out = {};
      for (const [peerId, rec] of v.peers.entries()) {
        const stats = await rec.pc.getStats();
        let inboundAudioBytes = 0;
        let inboundPackets = 0;
        let outboundAudioBytes = 0;
        let outboundPackets = 0;
        stats.forEach((r) => {
          if (r.type === 'inbound-rtp' && r.kind === 'audio') {
            inboundAudioBytes += Number(r.bytesReceived || 0);
            inboundPackets += Number(r.packetsReceived || 0);
          }
          if (r.type === 'outbound-rtp' && r.kind === 'audio') {
            outboundAudioBytes += Number(r.bytesSent || 0);
            outboundPackets += Number(r.packetsSent || 0);
          }
        });
        out[peerId] = {
          connectionState: rec.pc.connectionState,
          iceConnectionState: rec.pc.iceConnectionState,
          inboundAudioBytes,
          inboundPackets,
          outboundAudioBytes,
          outboundPackets,
        };
      }
      return out;
    },

    openSheet: openVoiceSheet,
    setBackgrounded,
    _state: v,
  };
})();
