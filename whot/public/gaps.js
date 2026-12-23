// Block iOS pinch zoom (Safari ignores user-scalable=no); double-tap zoom is off via touch-action.
['gesturestart','gesturechange','gestureend'].forEach(function (t) { document.addEventListener(t, function (e) { e.preventDefault(); }, { passive: false }); });
/* Research-gaps UI module for Kolopoly Whot.
   Self-contained helpers for items 6, 8, 9, 10, 11, 12, 13. */
(function () {
  const QM_STAKES = [0, 100, 200, 500, 1000, 2000, 5000];
  let qmState = { stakeNaira: 0, maxPlayers: 2, busy: false, error: '' };
  let qmWaitStart = 0;
  let qmWaitCode = null;
  let qmTimer = null;
  let joinPreview = { code: '', loading: false, room: null, error: '' };
  let previewSeq = 0;

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function fmtNaira(n) {
    const v = Math.round(Number(n) || 0);
    return '₦' + v.toLocaleString('en-NG');
  }
  function fmtKobo(k) {
    return fmtNaira(Math.round((Number(k) || 0) / 100));
  }
  function fmtLagosTime(ts) {
    if (!ts) return '';
    try {
      return new Date(ts).toLocaleString('en-GB', {
        day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
        timeZone: 'Africa/Lagos'
      }) + ' WAT';
    } catch (e) {
      return new Date(ts).toLocaleString();
    }
  }
  function rulesList(rules) {
    if (!rules || rules.mode !== 'custom') return ['Standard rules'];
    const out = [];
    if (rules.noPick3) out.push('No Pick 3');
    if (rules.noBlockPick2) out.push('No blocking Pick 2');
    if (rules.eightHoldOn) out.push('8 and 1 are Hold On');
    if (rules.noWhot20) out.push('No Whot 20');
    if (rules.noReshuffle) out.push('End at 0 Market');
    if (rules.callLastCard) out.push('Call Last card');
    return out.length ? out : ['Standard rules'];
  }
  function ruleChipsCompact(rules) {
    const list = rulesList(rules);
    if (list.length === 1 && list[0] === 'Standard rules') {
      return '<div class="open-row-rules"><span class="chip green">Standard rules</span></div>';
    }
    return '<div class="open-row-rules">' +
      list.map((t) => '<span class="chip">' + esc(t) + '</span>').join('') + '</div>';
  }
  /* Open-table card: at most 3 chips. More than 3 rules -> first 2 + "+N rules". */
  function ruleChipsCard(rules) {
    const list = rulesList(rules);
    if (list.length === 1 && list[0] === 'Standard rules') {
      return '<span class="open-row-rules"><span class="chip green">Standard rules</span></span>';
    }
    let chips;
    if (list.length > 3) {
      chips = list.slice(0, 2).map((t) => '<span class="chip">' + esc(t) + '</span>').join('') +
        '<span class="chip more">+' + (list.length - 2) + ' rules</span>';
    } else {
      chips = list.map((t) => '<span class="chip">' + esc(t) + '</span>').join('');
    }
    return '<span class="open-row-rules">' + chips + '</span>';
  }
  const AVATAR_COLORS = ['#128a4b', '#2563eb', '#d92b2b', '#7c3aed', '#ea7b0c', '#0f766e'];
  function avatarColor(name) {
    const s = String(name || '');
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return AVATAR_COLORS[h % AVATAR_COLORS.length];
  }
  function payoutBreakdown(stakeNaira, maxPlayers, housePercent) {
    const s = Math.max(0, Math.round(Number(stakeNaira) || 0));
    const n = Math.max(2, Math.round(Number(maxPlayers) || 2));
    const fee = Number(housePercent) || 10;
    const pot = s * n;
    const winnerGets = Math.round(pot * (1 - fee / 100));
    return { stake: s, maxPlayers: n, housePercent: fee, pot, winnerGets };
  }

  /* ---- Item 6: Table rules before joining or paying ---- */
  function openRoomRowHtml(r, helpers) {
    const stake = Number(r.stakeNaira) || 0;
    const house = Number(r.housePercent) || (helpers && helpers.housePercent) || 10;
    const money = payoutBreakdown(stake, r.maxPlayers, house);
    const initials = (helpers && helpers.initials) ? helpers.initials(r.hostName) : String(r.hostName || 'W').slice(0, 2).toUpperCase();
    const color = avatarColor(r.hostName);
    return '<button class="room-row open-card" data-action="gaps-open-preview" data-code="' + esc(r.code) + '" aria-label="View ' + esc(r.hostName) + ' table, ' + (stake ? fmtNaira(stake) + ' stake' : 'free') + '">' +
      '<span class="open-card-top">' +
        '<span class="avatar-dot open-card-avatar" style="background:' + color + '">' + esc(initials) + '</span>' +
        '<span class="host open-card-host">' + esc(r.hostName) + '</span>' +
        '<span class="stake-pill' + (stake ? ' money' : '') + '">' + (stake ? fmtNaira(stake) : 'Free') + '</span>' +
      '</span>' +
      '<span class="meta open-card-meta">' + esc(r.players) + ' of ' + esc(r.maxPlayers) + ' players · Code ' + esc(r.code) + '</span>' +
      ruleChipsCard(r.rules) +
      (stake > 0 ? '<span class="open-row-payout">Winner gets ' + fmtNaira(money.winnerGets) + '</span>' : '') +
      '</button>';
  }

  function previewCardHtml(r, defaultHouse) {
    if (!r) return '';
    const stake = Number(r.stakeNaira) || 0;
    const house = Number(r.housePercent) || defaultHouse || 10;
    const money = payoutBreakdown(stake, r.maxPlayers, house);
    return '<div class="preview-card">' +
      '<div class="preview-card-head">' +
        '<span class="preview-card-title">' + esc(r.hostName || 'Host') + "'s table · " + esc(r.code) + '</span>' +
        '<span class="stake-pill' + (stake ? ' money' : '') + '">' + (stake ? fmtNaira(stake) : 'Free') + '</span>' +
      '</div>' +
      '<div class="preview-card-meta">' + esc(r.players) + ' of ' + esc(r.maxPlayers) + ' players · ' + (stake ? 'Staked table' : 'Free table') + '</div>' +
      (stake > 0
        ? '<div class="preview-money-grid">' +
            '<div class="preview-money-cell"><span>Stake</span><b>' + fmtNaira(stake) + '</b></div>' +
            '<div class="preview-money-cell"><span>House fee</span><b>' + esc(money.housePercent) + '%</b></div>' +
            '<div class="preview-money-cell"><span>Winner gets</span><b>' + fmtNaira(money.winnerGets) + '</b></div>' +
          '</div>'
        : '') +
      '<div style="font-size:12px;font-weight:600;color:var(--ink-soft);margin-bottom:4px">Table rules</div>' +
      ruleChipsCompact(r.rules) +
    '</div>';
  }

  function joinSheetHtml(appState, helpers) {
    const code = String(appState.joinCode || '').trim().toUpperCase();
    const defaultHouse = Number(appState.config && appState.config.housePercent) || 10;
    let previewHtml = '';
    if (joinPreview.loading && joinPreview.code === code) {
      previewHtml = '<div class="muted small" style="margin:8px 0">Checking table rules...</div>';
    } else if (joinPreview.room && joinPreview.code === code) {
      previewHtml = previewCardHtml(joinPreview.room, defaultHouse);
    } else if (joinPreview.error && joinPreview.code === code && code.length >= 6) {
      previewHtml = '<div class="form-error" role="alert">' + esc(joinPreview.error) + '</div>';
    }
    return helpers.sheetHead('Join by code') +
      '<div class="sheet-body"><label class="field"><span>Table code</span>' +
      '<input type="text" id="join-code" class="code-input" maxlength="8" placeholder="CODE" autocomplete="off" value="' + esc(appState.joinCode || '') + '"></label>' +
      '<div id="join-preview-slot">' + previewHtml + '</div>' +
      (appState.joinError ? '<div class="form-error" role="alert" id="join-error">' + esc(appState.joinError) + '</div>' : '') +
      '<button class="btn btn-green btn-block btn-big" data-action="join-code">Join table</button></div>';
  }

  async function fetchJoinPreview(code, api, defaultHouse) {
    const clean = String(code || '').trim().toUpperCase();
    if (clean.length < 4) {
      joinPreview = { code: clean, loading: false, room: null, error: '' };
      const slot = document.getElementById('join-preview-slot');
      if (slot) slot.innerHTML = '';
      return;
    }
    const seq = ++previewSeq;
    joinPreview = { code: clean, loading: true, room: null, error: '' };
    const slot = document.getElementById('join-preview-slot');
    if (slot) slot.innerHTML = '<div class="muted small" style="margin:8px 0">Checking table rules...</div>';
    try {
      const data = await api('/api/rooms/' + encodeURIComponent(clean) + '/preview');
      if (seq !== previewSeq) return;
      joinPreview = { code: clean, loading: false, room: data.room || null, error: '' };
      const s2 = document.getElementById('join-preview-slot');
      if (s2 && data.room) s2.innerHTML = previewCardHtml(data.room, defaultHouse);
    } catch (e) {
      if (seq !== previewSeq) return;
      joinPreview = { code: clean, loading: false, room: null, error: e.message || 'Table not found.' };
      const s2 = document.getElementById('join-preview-slot');
      if (s2) s2.innerHTML = clean.length >= 6 ? '<div class="form-error" role="alert">' + esc(joinPreview.error) + '</div>' : '';
    }
  }

  function openTablePreviewSheet(roomRow, appState, helpers) {
    const defaultHouse = Number(appState.config && appState.config.housePercent) || 10;
    const staked = Number(roomRow.stakeNaira) > 0;
    helpers.openSheet(
      helpers.sheetHead('Table details') +
      '<div class="sheet-body">' +
        previewCardHtml(roomRow, defaultHouse) +
        (staked ? '<p class="muted small" style="margin:0 0 12px">You only pay your stake inside the lobby before the match starts.</p>' : '') +
        '<button class="btn btn-green btn-block btn-big" data-action="gaps-confirm-join" data-code="' + esc(roomRow.code) + '">Join table</button>' +
        '<button class="btn btn-block" style="margin-top:8px;min-height:44px" data-action="close-sheet">Cancel</button>' +
      '</div>'
    );
  }

  /* ---- Item 8: Quick match by stake ---- */
  function quickMatchSheetHtml(appState, helpers) {
    const signedIn = !!appState.player;
    const house = Number(appState.config && appState.config.housePercent) || 10;
    const qmCfg = (appState.config && appState.config.quickMatch) || {};
    const stakes = Array.isArray(qmCfg.stakes) && qmCfg.stakes.length ? qmCfg.stakes : QM_STAKES;
    const counts = Array.isArray(qmCfg.playerCounts) && qmCfg.playerCounts.length ? qmCfg.playerCounts : [2, 4];
    if (!stakes.includes(qmState.stakeNaira)) qmState.stakeNaira = stakes[0];
    if (!counts.includes(qmState.maxPlayers)) qmState.maxPlayers = counts[0];
    const money = payoutBreakdown(qmState.stakeNaira, qmState.maxPlayers, house);
    const chips = stakes.map((v) =>
      '<button type="button" class="stake-chip' + (qmState.stakeNaira === v ? ' on' : '') +
      '" data-action="gaps-qm-stake" data-value="' + v + '">' + (v === 0 ? 'Free' : fmtNaira(v)) + '</button>'
    ).join('');
    const needsAuth = qmState.stakeNaira > 0 && !signedIn;
    return helpers.sheetHead('Quick match') +
      '<div class="sheet-body">' +
        '<p class="muted small" style="margin:0 0 12px">We seat you at an open public table with the same stake and player count, or open one and wait. Standard rules.</p>' +
        '<div class="seg-label">Stake</div>' +
        '<div class="stake-grid">' + chips + '</div>' +
        '<div class="seg-label" style="margin-top:12px">Players</div>' +
        '<div class="seg" role="group" aria-label="Players">' +
          counts.map((c) => '<button type="button" class="seg-btn' + (qmState.maxPlayers === c ? ' on' : '') + '" data-action="gaps-qm-players" data-value="' + c + '">' + c + ' players</button>').join('') +
        '</div>' +
        (qmState.stakeNaira > 0
          ? '<div class="preview-money-grid" style="margin-top:12px">' +
              '<div class="preview-money-cell"><span>Stake</span><b>' + fmtNaira(qmState.stakeNaira) + '</b></div>' +
              '<div class="preview-money-cell"><span>House fee</span><b>' + esc(money.housePercent) + '%</b></div>' +
              '<div class="preview-money-cell"><span>Winner gets</span><b>' + fmtNaira(money.winnerGets) + '</b></div>' +
            '</div>' +
            '<p class="muted small" style="margin:6px 0 0">Real players only — bots never sit at staked tables.</p>'
          : '<p class="muted small" style="margin:10px 0 0">Free match. If no one joins within 30 seconds, you can switch to playing a bot.</p>') +
        (qmState.error ? '<div class="form-error" role="alert" style="margin-top:10px">' + esc(qmState.error) + '</div>' : '') +
        (needsAuth
          ? '<button class="btn btn-gold btn-block btn-big" style="margin-top:14px" data-action="open-auth">Sign in for staked quick match</button>'
          : '<button class="btn btn-gold btn-block btn-big" style="margin-top:14px" data-action="gaps-qm-go"' + (qmState.busy ? ' disabled' : '') + '>' +
              (qmState.busy ? 'Finding players…' : 'Find match') + '</button>') +
      '</div>';
  }

  function startQmWait(code, onTick) {
    if (qmWaitCode !== code) {
      qmWaitCode = code;
      qmWaitStart = Date.now();
    }
    if (qmTimer) clearInterval(qmTimer);
    qmTimer = setInterval(() => {
      if (typeof onTick === 'function') onTick();
    }, 1000);
  }
  function stopQmWait() {
    qmWaitCode = null;
    qmWaitStart = 0;
    if (qmTimer) { clearInterval(qmTimer); qmTimer = null; }
  }

  function quickMatchWaitHtml(room, isHost) {
    if (!room || room.status !== 'lobby' || !room.quickMatch) {
      stopQmWait();
      return '';
    }
    const count = (room.players || []).length;
    if (count >= room.maxPlayers) {
      stopQmWait();
      return '';
    }
    if (qmWaitCode !== room.code) {
      qmWaitCode = room.code;
      qmWaitStart = Date.now();
    }
    const elapsedSec = Math.floor((Date.now() - qmWaitStart) / 1000);
    const isFree = !(Number(room.stakeNaira) > 0);
    const offerBot = isFree && isHost && elapsedSec >= 30;
    const waitNote = isFree
      ? (offerBot
          ? 'Still looking for players. You can keep waiting or play a bot now.'
          : 'Waiting for ' + (room.maxPlayers - count) + ' more ' + (room.maxPlayers - count === 1 ? 'player' : 'players') + '… (bot option in ' + Math.max(0, 30 - elapsedSec) + 's)')
      : 'Waiting for ' + (room.maxPlayers - count) + ' more real ' + (room.maxPlayers - count === 1 ? 'player' : 'players') + ' at ' + fmtNaira(room.stakeNaira) + '. Bots never join staked tables.';
    return '<div class="qm-wait-card" id="qm-wait-card" role="status">' +
      '<div class="qm-wait-head"><span class="qm-pulse" aria-hidden="true"></span>' +
      '<span class="qm-wait-title">Finding players… (' + esc(count) + ' of ' + esc(room.maxPlayers) + ')</span></div>' +
      '<p class="qm-wait-sub">' + esc(waitNote) + '</p>' +
      '<div class="qm-wait-actions">' +
        (offerBot ? '<button class="btn btn-gold" data-action="gaps-qm-bot">Play a bot instead</button>' : '') +
        '<button class="btn" data-action="leave-room">Cancel</button>' +
      '</div></div>';
  }

  /* ---- Item 9: WhatsApp-ready invites ---- */
  function buildLobbyShareText(room, shareUrl) {
    const host = ((room.players || []).find((p) => p.id === room.hostId) || {}).name || 'A friend';
    const stake = Number(room.stakeNaira) || 0;
    const stakeText = stake > 0 ? fmtNaira(stake) + ' stake' : 'Free table';
    const rules = rulesList(room.rules).join(', ');
    return 'Join ' + host + "'s Whot table on Kolopoly! " + stakeText + ' · ' +
      (room.maxPlayers || 2) + ' players · ' + rules + '. Play here: ' + shareUrl;
  }
  function buildWinShareText(room) {
    const stake = Number(room.stakeNaira) || 0;
    const url = location.origin + '/';
    if (stake > 0 && room.prizeKobo > 0) {
      return 'I just won ' + fmtKobo(room.prizeKobo) + ' at Whot on Kolopoly! Think you can beat me? Play now: ' + url;
    }
    return 'I just won a game of Whot on Kolopoly! Think you can beat me? Play now: ' + url;
  }
  function waUrl(text) {
    return 'https://wa.me/?text=' + encodeURIComponent(text);
  }
  function lobbyWhatsAppBtnHtml(room, shareUrl) {
    const text = buildLobbyShareText(room, shareUrl);
    return '<a class="btn btn-wa" href="' + esc(waUrl(text)) + '" target="_blank" rel="noopener" data-action="gaps-share-wa" data-kind="lobby">Share on WhatsApp</a>';
  }
  function winWhatsAppBtnHtml(room) {
    if (!room || !room.winnerId || room.winnerId !== room.youId) return '';
    const text = buildWinShareText(room);
    return '<a class="btn btn-wa btn-block" href="' + esc(waUrl(text)) + '" target="_blank" rel="noopener" data-action="gaps-share-wa" data-kind="win">Share on WhatsApp</a>';
  }
  async function triggerWhatsAppShare(kind, room, shareUrl) {
    const text = kind === 'win' ? buildWinShareText(room) : buildLobbyShareText(room, shareUrl);
    const url = kind === 'win' ? (location.origin + '/') : shareUrl;
    const title = kind === 'win' ? 'I won at Kolopoly Whot!' : 'Join my Kolopoly Whot table';
    if (navigator.share) {
      try {
        await navigator.share({ title, text, url });
        return;
      } catch (e) {
        if (e && e.name === 'AbortError') return;
      }
    }
    window.open(waUrl(text), '_blank', 'noopener');
  }

  /* ---- Item 10: Payout status as a trust signal ---- */
  function withdrawalsPanelHtml(balance) {
    const list = (balance && Array.isArray(balance.withdrawals)) ? balance.withdrawals : [];
    const rows = list.length
      ? list.map((w) => {
          const st = w.status || 'requested';
          const label = w.statusLabel || (st === 'paid' ? 'Paid' : st === 'processing' ? 'Processing' : st === 'rejected' ? 'Returned to wallet' : 'Requested');
          const reqTime = fmtLagosTime(w.requestedAt || w.at);
          const paidLine = st === 'paid' && w.paidAt ? ' · Paid ' + fmtLagosTime(w.paidAt) : (st === 'processing' && w.updatedAt ? ' · Updated ' + fmtLagosTime(w.updatedAt) : '');
          return '<div class="wd-row">' +
            '<span class="grow"><b>' + fmtKobo(w.amountKobo) + '</b>' +
            '<span class="p-meta" style="display:block">Requested ' + esc(reqTime) + esc(paidLine) + '</span></span>' +
            '<span class="wd-status ' + esc(st) + '">' + esc(label) + '</span></div>';
        }).join('')
      : '<div class="empty-note">No withdrawals yet. Winnings you withdraw will show here with live status.</div>';
    return '<div class="panel" id="withdrawals-panel"><h2>Withdrawals</h2>' +
      '<div class="wd-trust-note">Withdrawals are paid by hand, usually within 24 hours.</div>' +
      rows + '</div>';
  }

  /* ---- Item 11: Fair play page (/fair-play) ---- */
  function fairPlayLinkHtml(label) {
    return '<button type="button" class="fair-link-bar" data-action="gaps-open-fair-play">' +
      '<span>🛡️ ' + esc(label || 'Fair play, shuffle check & payouts') + '</span>' +
      '<span aria-hidden="true">→</span></button>';
  }
  function renderFairPlay(topbarHtml) {
    return '<div class="wrap fair-page-wrap">' + (topbarHtml || '') +
      '<div class="panel">' +
        '<h1 style="margin:0 0 6px;font-size:24px">Fair play on Kolopoly Whot</h1>' +
        '<p class="muted" style="margin:0">Plain facts about how staked tables, shuffles, fees and payouts work.</p>' +

        '<div class="fair-section">' +
          '<h3>1. Real people in staked games</h3>' +
          '<p>Every opponent at a staked table is a real signed-in person. Bots are disabled in staked rooms and never take over AFK or empty seats.</p>' +
        '</div>' +

        '<div class="fair-section">' +
          '<h3>2. Locked, checkable shuffle</h3>' +
          '<p>Before the first card is dealt, the server generates a random 32-byte seed, shuffles the deck, and posts a SHA-256 commitment in the table feed: <span class="fair-code-sample">Fair shuffle locked. Code …</span>. Once the match ends, tap <b>Check the shuffle</b> on the result card to reveal the seed and dealt card order and verify in your browser that SHA-256 of <span class="fair-code-sample">seed:dealtOrder</span> matches the code published before play.</p>' +
        '</div>' +

        '<div class="fair-section">' +
          '<h3>3. House fee</h3>' +
          '<p>Staked tables carry a flat <b>10% house fee</b> on the total pot. The winner receives the remaining 90% directly in their Whot wallet.</p>' +
        '</div>' +

        '<div class="fair-section">' +
          '<h3>4. Manual withdrawals</h3>' +
          '<p>Winnings land in your Whot wallet. Withdrawals to your Nigerian bank account are paid by hand, usually within 24 hours, and each withdrawal shows its status (Requested, Processing, Paid) with timestamps on your Wallet screen. Funded money and gifts are for playing and cannot be withdrawn as winnings.</p>' +
        '</div>' +

        '<div class="fair-section">' +
          '<h3>5. Disconnects, ready check &amp; refunds</h3>' +
          '<p>Before a staked match deals, every paid player must be online at the table and confirm they are ready. If someone is absent at the start or never plays a turn, the match is voided and all stakes are refunded. If a player disconnects mid-match, the turn clock freezes while they reconnect — no bot ever plays for them.</p>' +
        '</div>' +

        '<button class="btn btn-gold btn-block btn-big" style="margin-top:16px" data-action="go-home">Back to Whot</button>' +
      '</div></div>';
  }

  /* ---- Item 12: Optional Last card call / Catch bar ---- */
  function lastCardBarHtml(room) {
    if (!room || room.status !== 'playing' || !room.game || room.game.finished) return '';
    if (!(room.rules && room.rules.callLastCard)) return '';
    const uncalled = Array.isArray(room.game.lastCardUncalledIds) ? room.game.lastCardUncalledIds : [];
    if (!uncalled.length) return '';
    const buttons = [];
    if (uncalled.includes(room.youId)) {
      buttons.push('<button type="button" class="btn btn-lastcard" data-action="gaps-call-last-card">Last card!</button>');
    }
    for (const id of uncalled) {
      if (id === room.youId) continue;
      const opp = (room.players || []).find((p) => p.id === id);
      const name = opp ? opp.name : 'Opponent';
      buttons.push('<button type="button" class="btn btn-catch" data-action="gaps-catch-last-card" data-target-id="' + esc(id) + '">Catch ' + esc(name) + '! (+2)</button>');
    }
    return buttons.length ? '<div class="lastcard-bar">' + buttons.join('') + '</div>' : '';
  }

  /* ---- Item 13: Weekly cup banner (reads admin settings) ---- */
  function weeklyCupBannerHtml(meta) {
    const last = meta && meta.lastWinner;
    const cup = (meta && meta.cup) || {};
    const title = cup.name || 'Free Weekly Cup';
    if (cup.enabled === false) {
      return '<div class="cup-banner">' +
        '<div class="cup-banner-title">🏆 ' + esc(title) + '</div>' +
        '<p class="cup-banner-sub">The Weekly Cup is paused right now. Check back next week.</p>' +
        (last ? '<div class="cup-last-winner">' + "Last week's winner: " + esc(last.name) + ' (' + esc(last.wins) + (last.wins === 1 ? ' win' : ' wins') + ')</div>' : '') +
        '</div>';
    }
    const places = cup.placesShown || 10;
    const winLabel = cup.windowLabel || 'Mon–Sun WAT';
    const qual = cup.qualifyingGames === 'staked' ? 'staked games only'
      : cup.qualifyingGames === 'all' ? 'all games (free and staked)'
      : 'free games only';
    const rw = cup.rewards && cup.rewards.enabled ? cup.rewards : null;
    const rewardParts = [];
    if (rw) {
      if (rw.place1Kobo > 0) rewardParts.push('1st: ' + fmtKobo(rw.place1Kobo));
      if (rw.place2Kobo > 0) rewardParts.push('2nd: ' + fmtKobo(rw.place2Kobo));
      if (rw.place3Kobo > 0) rewardParts.push('3rd: ' + fmtKobo(rw.place3Kobo));
    }
    const prizeLine = rewardParts.length
      ? 'Rewards: <b>' + esc(rewardParts.join(' · ')) + '</b> in playable wallet credit (not withdrawable), plus the Weekly Cup badge for #1.'
      : 'No cash prizes — the #1 winner earns the Weekly Cup badge on their profile.';
    return '<div class="cup-banner">' +
      '<div class="cup-banner-title">🏆 ' + esc(title) + '</div>' +
      '<p class="cup-banner-sub">Top ' + esc(places) + ' by wins in <b>' + esc(qual) + '</b> (' + esc(winLabel) + '). Guests and bots excluded. ' + prizeLine + '</p>' +
      (last ? '<div class="cup-last-winner">' + "Last week's winner: " + esc(last.name) + ' (' + esc(last.wins) + (last.wins === 1 ? ' win' : ' wins') + ')</div>' : '') +
      '</div>';
  }

  window.WhotGaps = {
    qmState,
    openRoomRowHtml,
    previewCardHtml,
    joinSheetHtml,
    fetchJoinPreview,
    openTablePreviewSheet,
    quickMatchSheetHtml,
    quickMatchWaitHtml,
    startQmWait,
    stopQmWait,
    lobbyWhatsAppBtnHtml,
    winWhatsAppBtnHtml,
    triggerWhatsAppShare,
    withdrawalsPanelHtml,
    fairPlayLinkHtml,
    renderFairPlay,
    lastCardBarHtml,
    weeklyCupBannerHtml
  };
})();
