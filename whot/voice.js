'use strict';
const crypto = require('crypto');

const STAKED_VOICE_RULE = 'Voice chat is only available in 2-player staked games and free games.';
const DEFAULT_STUN_URLS = [
  'stun:stun.l.google.com:19302',
  'stun:stun1.l.google.com:19302',
];
const VOICE_MSG_TYPES = new Set([
  'voice_join',
  'voice_leave',
  'voice_offer',
  'voice_answer',
  'voice_ice',
  'voice_speaking',
]);

function voicePolicy(room, playerId) {
  if (!room) {
    return { allowed: false, code: 'no_room', message: 'No table with that code.' };
  }
  if (room.status !== 'lobby' && room.status !== 'playing') {
    return { allowed: false, code: 'ended', message: 'Voice chat ends when the game finishes.' };
  }
  const players = Array.isArray(room.players) ? room.players : [];
  const me = players.find((p) => p && p.id === playerId);
  if (!me) {
    return { allowed: false, code: 'not_member', message: 'You are not at this table.' };
  }
  if (me.isBot) {
    return { allowed: false, code: 'bot', message: 'Bots do not use voice chat.' };
  }
  if (Number(room.stakeNaira) > 0) {
    if (Number(room.maxPlayers) !== 2 || players.length > 2) {
      return { allowed: false, code: 'staked_multiplayer', message: STAKED_VOICE_RULE };
    }
  }
  return { allowed: true, code: 'ok', message: '' };
}

function createTurnCredentials(userId, env = process.env) {
  const ttl = Math.max(60, Math.min(86400, Math.round(Number(env.WHOT_TURN_TTL) || 3600)));
  const secret = String(env.WHOT_TURN_SECRET || '').trim();
  const rawUrls = String(env.WHOT_TURN_URLS || '').trim();
  const turnHost = String(env.WHOT_TURN_HOST || '').trim();
  const stunRaw = String(env.WHOT_STUN_URLS || '').trim();

  const stunUrls = stunRaw
    ? stunRaw.split(',').map((s) => s.trim()).filter(Boolean)
    : DEFAULT_STUN_URLS.slice();

  const iceServers = [];
  if (stunUrls.length) {
    iceServers.push({ urls: stunUrls });
  }

  let turnUrls = [];
  if (rawUrls) {
    turnUrls = rawUrls.split(',').map((s) => s.trim()).filter(Boolean);
  } else if (turnHost) {
    turnUrls = [
      'turn:' + turnHost + ':3478?transport=udp',
      'turn:' + turnHost + ':3478?transport=tcp',
      'turns:' + turnHost + ':5349?transport=tcp',
    ];
  }

  if (secret && turnUrls.length) {
    const safeId = String(userId || 'anon').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 48) || 'anon';
    const expiresAt = Math.floor(Date.now() / 1000) + ttl;
    const username = expiresAt + ':' + safeId;
    const credential = crypto.createHmac('sha1', secret).update(username).digest('base64');
    iceServers.push({
      urls: turnUrls,
      username,
      credential,
    });
  }

  return {
    ttl,
    iceServers,
    hasTurn: Boolean(secret && turnUrls.length),
  };
}

function isVoiceMessage(type) {
  return VOICE_MSG_TYPES.has(type);
}

function voicePeersInRoom(room, sockets, excludePlayerId) {
  const set = sockets.get(room.code);
  if (!set) return [];
  const ids = new Set();
  for (const r of set) {
    if (!r.voiceReady || !r.playerId || r.playerId === excludePlayerId) continue;
    const pl = (room.players || []).find((p) => p.id === r.playerId && !p.isBot);
    if (pl) ids.add(pl.id);
  }
  return [...ids];
}

function sendToPlayer(room, sockets, sendTo, targetId, payload) {
  const set = sockets.get(room.code);
  if (!set) return false;
  let sent = false;
  for (const r of set) {
    if (r.playerId === targetId) {
      sendTo(r, payload);
      sent = true;
    }
  }
  return sent;
}

function broadcastVoice(room, sockets, sendTo, excludePlayerId, payload) {
  const set = sockets.get(room.code);
  if (!set) return;
  for (const r of set) {
    if (excludePlayerId && r.playerId === excludePlayerId) continue;
    sendTo(r, payload);
  }
}

function handleVoiceSignal(rec, msg, { sockets, sendTo, allow }) {
  const room = rec && rec.room;
  const playerId = rec && rec.playerId;
  const policy = voicePolicy(room, playerId);
  if (!policy.allowed) {
    sendTo(rec, { type: 'voice_error', code: policy.code, message: policy.message });
    return;
  }

  if (msg.type === 'voice_join') {
    if (!allow('voice-join:' + playerId, 30, 60000)) {
      sendTo(rec, { type: 'voice_error', code: 'rate_limit', message: 'Too many voice requests. Wait a moment.' });
      return;
    }
    rec.voiceReady = true;
    const peers = voicePeersInRoom(room, sockets, playerId);
    sendTo(rec, { type: 'voice_peers', peers });
    broadcastVoice(room, sockets, sendTo, playerId, { type: 'voice_peer_joined', from: playerId });
    return;
  }

  if (msg.type === 'voice_leave') {
    const wasReady = !!rec.voiceReady;
    rec.voiceReady = false;
    rec.voiceSpeaking = false;
    if (wasReady) {
      broadcastVoice(room, sockets, sendTo, playerId, { type: 'voice_peer_left', from: playerId });
    }
    return;
  }

  if (msg.type === 'voice_speaking') {
    if (!allow('voice-speak:' + playerId, 120, 60000)) return;
    const speaking = Boolean(msg.speaking);
    rec.voiceSpeaking = speaking;
    broadcastVoice(room, sockets, sendTo, playerId, {
      type: 'voice_speaking',
      from: playerId,
      speaking,
    });
    return;
  }

  // Targeted WebRTC signaling: voice_offer, voice_answer, voice_ice
  if (!allow('voice-sig:' + playerId, 240, 60000)) {
    sendTo(rec, { type: 'voice_error', code: 'rate_limit', message: 'Voice signaling is busy. Wait a moment.' });
    return;
  }
  const targetId = String(msg.to || '');
  if (!targetId || targetId === playerId) {
    sendTo(rec, { type: 'voice_error', code: 'bad_target', message: 'Invalid voice target.' });
    return;
  }
  const targetPolicy = voicePolicy(room, targetId);
  if (!targetPolicy.allowed) {
    sendTo(rec, { type: 'voice_error', code: targetPolicy.code, message: targetPolicy.message });
    return;
  }

  if (msg.type === 'voice_offer' || msg.type === 'voice_answer') {
    const sdp = msg.sdp;
    const expectedType = msg.type === 'voice_offer' ? 'offer' : 'answer';
    if (!sdp || typeof sdp !== 'object' || sdp.type !== expectedType || typeof sdp.sdp !== 'string' || sdp.sdp.length > 12000) {
      sendTo(rec, { type: 'voice_error', code: 'bad_sdp', message: 'Invalid voice signal.' });
      return;
    }
    sendToPlayer(room, sockets, sendTo, targetId, {
      type: msg.type,
      from: playerId,
      sdp: { type: sdp.type, sdp: sdp.sdp },
    });
    return;
  }

  if (msg.type === 'voice_ice') {
    const cand = msg.candidate;
    if (cand !== null && cand !== undefined) {
      if (typeof cand !== 'object' || typeof cand.candidate !== 'string' || cand.candidate.length > 2000) {
        sendTo(rec, { type: 'voice_error', code: 'bad_ice', message: 'Invalid voice candidate.' });
        return;
      }
      sendToPlayer(room, sockets, sendTo, targetId, {
        type: 'voice_ice',
        from: playerId,
        candidate: {
          candidate: cand.candidate,
          sdpMid: cand.sdpMid == null ? null : String(cand.sdpMid).slice(0, 64),
          sdpMLineIndex: cand.sdpMLineIndex == null ? null : Number(cand.sdpMLineIndex),
        },
      });
    }
  }
}

function onVoiceLeave(room, playerId, { sockets, sendTo }) {
  if (!room || !playerId) return;
  broadcastVoice(room, sockets, sendTo, playerId, { type: 'voice_peer_left', from: playerId });
}

function onVoiceRoomEnd(room, { sockets, sendTo }) {
  if (!room) return;
  const set = sockets.get(room.code);
  if (set) {
    for (const r of set) {
      r.voiceReady = false;
      r.voiceSpeaking = false;
    }
  }
  broadcastVoice(room, sockets, sendTo, null, { type: 'voice_ended' });
}

async function handleVoiceHttp(req, res, url, { rooms, identity, allow, readBody, json, env }) {
  let body = {};
  if (req.method === 'POST') {
    try { body = await readBody(req); } catch (e) { json(res, 400, { ok: false, message: 'Bad request body.' }); return; }
  }
  const who = identity(req, body);
  if (!who) {
    json(res, 401, { ok: false, error: 'auth', message: 'Sign in or enter your name first.' });
    return;
  }
  if (!allow('voice-ice:' + who.id, 30, 60000)) {
    json(res, 429, { ok: false, error: 'rate_limit', message: 'Too many requests. Wait a moment.' });
    return;
  }
  const code = String((body && body.code) || url.searchParams.get('code') || '').trim().toUpperCase();
  const room = rooms.get(code);
  if (!room) {
    json(res, 404, { ok: false, error: 'not_found', message: 'No table with that code.' });
    return;
  }
  const policy = voicePolicy(room, who.id);
  if (!policy.allowed) {
    json(res, 403, { ok: false, allowed: false, code: policy.code, message: policy.message });
    return;
  }
  const creds = createTurnCredentials(who.id, env || process.env);
  json(res, 200, {
    ok: true,
    allowed: true,
    ttl: creds.ttl,
    hasTurn: creds.hasTurn,
    iceServers: creds.iceServers,
  });
}

module.exports = {
  STAKED_VOICE_RULE,
  voicePolicy,
  createTurnCredentials,
  isVoiceMessage,
  handleVoiceSignal,
  handleVoiceHttp,
  onVoiceLeave,
  onVoiceRoomEnd,
};
