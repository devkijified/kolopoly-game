/* Upgraded Whot Admin Desk UI — self-contained mobile-friendly module */
(function () {
  'use strict';

  const TABS = [
    { id: 'dashboard', label: 'Dashboard' },
    { id: 'cup', label: 'Weekly Cup' },
    { id: 'banners', label: 'Banners' },
    { id: 'players', label: 'Players' },
    { id: 'withdrawals', label: 'Withdrawals' },
    { id: 'tables', label: 'Tables' },
    { id: 'gifts', label: 'Gifts' },
    { id: 'settings', label: 'Settings' },
    { id: 'audit', label: 'Audit' }
  ];

  const FULL_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const DAYS = [
    { v: 1, label: 'Monday to Sunday (Lagos time)' },
    { v: 0, label: 'Sunday to Saturday (Lagos time)' },
    { v: 5, label: 'Friday to Thursday (Lagos time)' },
    { v: 6, label: 'Saturday to Friday (Lagos time)' }
  ];

  const ui = {
    unlocked: false,
    checking: false,
    totpStatus: null, // null | { enrolled, ... }
    tab: 'dashboard',
    busy: false,
    flash: null, // { ok: boolean, text: string }
    dashboard: null,
    cup: null,
    cupForm: null,
    cupAwardSheet: null,
    cupUndoSheet: null,
    players: [],
    playerQ: '',
    playerFilter: 'all',
    selectedPlayer: null,
    walletForm: { direction: 'credit', bucket: 'funded', amountNaira: '', reason: '' },
    withdrawals: [],
    wdFilter: 'all',
    legacyQueue: null,
    psBalance: null,
    psEnabled: false,
    psConfirm: null, // { id, preview, balance, sending }
    psOtp: {}, // withdrawalId -> typed otp
    rooms: [],
    roomFilter: 'all',
    selectedRoom: null,
    gifts: [],
    giftQ: '',
    giftFilter: 'all',
    qmForm: null,
    teaseForm: null,
    music: null,
    audit: [],
    auditQ: '',
    confirm: null, // { title, body, requireReason, confirmLabel, danger, onConfirm }
    bound: false,
    lockMode: 'totp', // totp | recovery | setup-qr
    lockCode: '',
    lockBusy: false,
    lockNote: null, // { ok: boolean, text: string }
    setup: null,
    resetSetup: null,
    recoveryCodes: null,
    musicUrl: '',
    musicPreview: false
  };

  let appCtx = null;

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function fmtKobo(kobo) {
    const n = Math.round(Number(kobo) || 0);
    const sign = n < 0 ? '-' : '';
    const whole = Math.floor(Math.abs(n) / 100);
    return sign + '₦' + String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  function fmtNaira(naira) {
    const n = Math.round(Number(naira) || 0);
    return '₦' + String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  function fmtWat(ts) {
    if (!ts) return '—';
    try {
      return new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Africa/Lagos',
        month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false
      }).format(new Date(ts)) + ' WAT';
    } catch (e) {
      return new Date(ts).toISOString();
    }
  }

  async function req(method, url, body) {
    const opts = { method, credentials: 'same-origin', headers: {} };
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(url, opts);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.message || data.error || ('Request failed (' + res.status + ')'));
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  let toastTimer = null;
  function setFlash(ok, text) {
    ui.flash = { ok, text };
    clearTimeout(toastTimer);
    paint();
    toastTimer = setTimeout(() => { ui.flash = null; const t = document.getElementById('adm-toast'); if (t) t.remove(); }, 4500);
  }
  function toastHtml() {
    if (!ui.flash) return '';
    return '<div id="adm-toast" class="adm-toast ' + (ui.flash.ok ? 'adm-toast-ok' : 'adm-toast-err') + '" role="' + (ui.flash.ok ? 'status' : 'alert') + '" aria-live="polite">' +
      '<span>' + esc(ui.flash.text) + '</span><button type="button" class="adm-toast-x" data-adm="toast-close" aria-label="Dismiss">\u00d7</button></div>';
  }

  async function loadTabData(tab) {
    const t = tab || ui.tab;
    try {
      if (t === 'dashboard') {
        const [dash, mus] = await Promise.all([
          req('GET', '/api/admin/dashboard'),
          req('GET', '/api/admin/music').catch(() => null)
        ]);
        ui.dashboard = dash;
        ui.psBalance = dash.paystackBalance || null;
        ui.psEnabled = !!dash.paystackPayouts;
        ui.music = mus;
      } else if (t === 'cup') {
        ui.cup = await req('GET', '/api/admin/cup');
        const s = ui.cup.settings;
        ui.cupForm = {
          enabled: !!s.enabled,
          name: s.name || 'Weekly Cup',
          startDay: s.window ? s.window.startDay : 1,
          placesShown: s.placesShown || 10,
          qualifyingGames: s.qualifyingGames || 'free',
          minGames: Number.isInteger(s.minGames) ? s.minGames : 3,
          badgePlaces: [0, 1, 3].includes(Number(s.badgePlaces)) ? Number(s.badgePlaces) : 3,
          autoAward: s.autoAward === true,
          rewardsEnabled: !!(s.rewards && s.rewards.enabled),
          p1Naira: Math.floor(((s.rewards && s.rewards.place1Kobo) || 0) / 100),
          p2Naira: Math.floor(((s.rewards && s.rewards.place2Kobo) || 0) / 100),
          p3Naira: Math.floor(((s.rewards && s.rewards.place3Kobo) || 0) / 100)
        };
      } else if (t === 'players') {
        const qs = new URLSearchParams();
        if (ui.playerQ) qs.set('q', ui.playerQ);
        if (ui.playerFilter !== 'all') qs.set('filter', ui.playerFilter);
        const data = await req('GET', '/api/admin/players?' + qs.toString());
        ui.players = data.players || [];
      } else if (t === 'withdrawals') {
        const qs = ui.wdFilter !== 'all' ? ('?status=' + encodeURIComponent(ui.wdFilter)) : '';
        const [wds, q] = await Promise.all([
          req('GET', '/api/admin/withdrawals' + qs),
          req('GET', '/api/admin/queue').catch(() => null)
        ]);
        ui.withdrawals = wds.withdrawals || [];
        ui.psBalance = wds.paystackBalance || null;
        ui.psEnabled = !!wds.paystackPayouts;
        ui.legacyQueue = q;
      } else if (t === 'tables') {
        const qs = ui.roomFilter !== 'all' ? ('?status=' + encodeURIComponent(ui.roomFilter)) : '';
        const data = await req('GET', '/api/admin/rooms' + qs);
        ui.rooms = data.rooms || [];
      } else if (t === 'gifts') {
        const qs = new URLSearchParams();
        if (ui.giftQ) qs.set('q', ui.giftQ);
        if (ui.giftFilter !== 'all') qs.set('status', ui.giftFilter);
        const data = await req('GET', '/api/admin/gifts?' + qs.toString());
        ui.gifts = data.gifts || [];
      } else if (t === 'settings') {
        const [qm, ts, mus] = await Promise.all([
          req('GET', '/api/admin/settings/quick-match'),
          req('GET', '/api/admin/settings/teases'),
          req('GET', '/api/admin/music').catch(() => null)
        ]);
        ui.qmForm = {
          stakes: (qm.quickMatch.stakes || []).slice(),
          playerCounts: (qm.quickMatch.playerCounts || []).slice(),
          housePercent: qm.housePercent,
          newStake: ''
        };
        ui.teaseForm = {
          presets: (ts.teases.presets || []).slice(),
          emojis: (ts.teases.emojis || []).slice(),
          newPreset: '',
          newEmoji: ''
        };
        ui.music = mus;
      } else if (t === 'banners' && window.WhotAdminBanners) {
        window.WhotAdminBanners.init({ req, paint, setFlash, esc });
        await window.WhotAdminBanners.load();
      } else if (t === 'audit') {
        const qs = new URLSearchParams({ limit: '100' });
        if (ui.auditQ) qs.set('q', ui.auditQ);
        const data = await req('GET', '/api/admin/audit?' + qs.toString());
        ui.audit = data.entries || [];
      }
      ui.unlocked = true;
      if (!ui.totpStatus) await checkTotpStatus();
    } catch (e) {
      if (e && (e.status === 401 || e.status === 503)) {
        ui.unlocked = false;
        await checkTotpStatus();
      } else {
        setFlash(false, e.message || 'Could not load admin data.');
      }
    }
    paint();
  }

  async function checkTotpStatus() {
    // A failed status check is not 'not enrolled'. On a phone the first
    // fetch can die while the radio wakes; falling back to the admin-key
    // gate then reads as stuck. Retry, and keep status unknown (null)
    // so the gate shows Checking with a retry, never the wrong gate.
    for (let i = 0; i < 3; i++) {
      try {
        ui.totpStatus = await req('GET', '/api/admin/totp/status');
        return;
      } catch (e) {
        if (i < 2) await new Promise((r) => setTimeout(r, 600 * (i + 1)));
      }
    }
    ui.totpStatus = null;
    ui.lockNote = { ok: false, text: 'Could not reach the desk. Check your connection, then tap Try again.' };
  }

  async function openPlayerDetail(id) {
    try {
      const data = await req('GET', '/api/admin/players/' + encodeURIComponent(id));
      ui.selectedPlayer = data.player;
      ui.walletForm = { direction: 'credit', bucket: 'funded', amountNaira: '', reason: '' };
      paint();
    } catch (e) {
      setFlash(false, e.message);
    }
  }

  async function openRoomDetail(code) {
    try {
      const data = await req('GET', '/api/admin/rooms/' + encodeURIComponent(code));
      ui.selectedRoom = data.room;
      paint();
    } catch (e) {
      setFlash(false, e.message);
    }
  }

  function openConfirm(cfg) {
    ui.confirm = Object.assign({ reasonValue: '' }, cfg);
    paint();
  }

  /* ---------------- Renderers ---------------- */

  function renderUnlock() {
    const enrolled = ui.totpStatus && ui.totpStatus.enrolled;
    const head = '<div class="adm-wrap">' +
      '<div class="adm-header"><h1 class="adm-title">Whot Desk</h1>' +
      '<a class="adm-btn-sm" href="/" data-action="go-home">Back to Whot</a></div>' +
      '<div class="adm-card"><h2>Unlock Admin Desk</h2>';
    let body = '';
    if (!ui.totpStatus) {
      body = '<p class="adm-note">Checking the desk...</p>' +
        (ui.lockNote ? '<p class="adm-note" role="status" style="color:#ffb3ab">' + esc(ui.lockNote.text) + '</p>' : '') +
        '<button type="button" class="adm-btn-sm adm-btn-gold" style="width:100%" data-adm="totp-retry">Try again</button>';
    } else if (ui.lockMode === 'setup-qr' && ui.setup) {
      body = setupQrHtml();
    } else if (enrolled && ui.lockMode === 'recovery') {
      body = '<p class="adm-note">Enter one of your recovery codes.</p>' +
        '<div class="adm-field"><label for="adm-rec-code">Recovery code</label>' +
        '<input id="adm-rec-code" class="adm-input" autocomplete="one-time-code" autocapitalize="characters" placeholder="ABCDE-12345"></div>' +
        '<button type="button" class="adm-btn-sm adm-btn-gold" style="width:100%" data-adm="recovery-verify">Unlock with recovery code</button>' +
        '<button type="button" class="adm-link" data-adm="lock-mode" data-val="totp">Use Authenticator code instead</button>';
    } else if (enrolled) {
      body = '<p class="adm-note">Enter the 6-digit code from your Authenticator app. It opens by itself at 6 digits.</p>' +
        '<div class="adm-field"><label for="adm-totp-code">Authenticator code</label>' +
        '<input id="adm-totp-code" class="adm-input" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="123456" value="' + esc(ui.lockCode) + '"' + (ui.lockBusy ? ' disabled' : '') + '></div>' +
        (ui.lockNote ? '<p class="adm-note" role="status" style="color:' + (ui.lockNote.ok ? '#7ee2a8' : '#ffb3ab') + '">' + esc(ui.lockNote.text) + '</p>' : '') +
        '<button type="button" class="adm-btn-sm adm-btn-gold" style="width:100%" data-adm="totp-verify"' + (ui.lockBusy ? ' disabled' : '') + '>' + (ui.lockBusy ? 'Checking code...' : 'Unlock with Authenticator') + '</button>' +
        '<button type="button" class="adm-link" data-adm="lock-mode" data-val="recovery">Use a recovery code</button>';
    } else {
      body = '<p class="adm-note">Enter your Whot admin key to open the desk.</p>' +
        '<div class="adm-field"><label for="adm-key-input">Admin key</label>' +
        '<input id="adm-key-input" type="password" class="adm-input" placeholder="Admin key"></div>' +
        '<button type="button" class="adm-btn-sm adm-btn-gold" style="width:100%" data-adm="unlock-key">Open Desk</button>' +
        '<button type="button" class="adm-btn-sm" style="width:100%;margin-top:8px" data-adm="setup-start">Set up Authenticator</button>';
    }
    return head + body + '</div></div>' + toastHtml();
  }

  function setupQrHtml() {
    const d = ui.setup;
    return '<h3>Scan with your Authenticator app</h3>' +
      '<div class="adm-qr">' + (d.qr || '') + '</div>' +
      '<p class="adm-note">Key: <b style="overflow-wrap:anywhere">' + esc(String(d.secret || '').replace(/(.{4})/g, '$1 ').trim()) + '</b></p>' +
      '<div class="adm-field"><label for="adm-setup-code">6-digit code from the app</label>' +
      '<input id="adm-setup-code" class="adm-input" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="123456"></div>' +
      '<button type="button" class="adm-btn-sm adm-btn-gold" style="width:100%" data-adm="setup-confirm">Confirm</button>' +
      '<button type="button" class="adm-link" data-adm="lock-mode" data-val="totp">Cancel</button>';
  }

  function renderRecoveryCodes() {
    if (!ui.recoveryCodes) return '';
    return '<div class="adm-modal-backdrop" style="z-index:990">' +
      '<div class="adm-sheet"><div class="adm-sheet-head"><h3>Save your recovery codes</h3></div>' +
      '<p class="adm-note">Each code works once if you lose your Authenticator. Store them somewhere safe.</p>' +
      '<pre class="adm-recovery-list">' + esc(ui.recoveryCodes.join('\n')) + '</pre>' +
      '<button type="button" class="adm-btn-sm adm-btn-gold" style="width:100%" data-adm="recovery-done">I saved them</button>' +
      '</div></div>';
  }

  function renderResetSheet() {
    const d = ui.resetSetup;
    if (!d) return '';
    return '<div class="adm-modal-backdrop" style="z-index:985">' +
      '<div class="adm-sheet"><div class="adm-sheet-head"><h3>Scan the new QR code</h3>' +
      '<button type="button" class="adm-btn-sm" data-adm="reset-cancel">Cancel</button></div>' +
      '<div class="adm-qr">' + (d.qr || '') + '</div>' +
      '<p class="adm-note">Key: <b style="overflow-wrap:anywhere">' + esc(String(d.secret || '').replace(/(.{4})/g, '$1 ').trim()) + '</b></p>' +
      '<div class="adm-field"><label for="adm-reset-code">6-digit code from the app</label>' +
      '<input id="adm-reset-code" class="adm-input" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="123456"></div>' +
      '<button type="button" class="adm-btn-sm adm-btn-gold" style="width:100%" data-adm="reset-confirm">Confirm new Authenticator</button>' +
      '</div></div>';
  }

  function psBalanceCard() {
    const b = ui.psBalance;
    let val = '—';
    let sub = '';
    if (!ui.psEnabled) { val = 'Not set up'; sub = 'Paystack key is not set on the server.'; }
    else if (b && b.ok) { val = fmtKobo(b.balanceKobo); sub = 'Available for Paystack payouts'; }
    else { val = 'Unavailable'; sub = (b && b.message) || 'Could not read the Paystack balance.'; }
    return '<div class="adm-card adm-ps-balance">' +
      '<div class="adm-ps-balance-main"><span class="adm-kpi-label">Paystack balance</span>' +
      '<span class="adm-ps-balance-val">' + esc(val) + '</span>' +
      '<span class="adm-kpi-sub">' + esc(sub) + '</span></div>' +
      '<button type="button" class="adm-btn-sm" data-adm="ps-balance-refresh">Refresh</button>' +
    '</div>';
  }

  function renderDvaTopupsCard(info) {
    const credits = (info && Array.isArray(info.credits)) ? info.credits : [];
    const unmatched = (info && Array.isArray(info.unmatched)) ? info.unmatched : [];
    const unmRows = unmatched.map((u) =>
      '<div class="adm-row-card"><div class="adm-row-top"><div>' +
        '<div class="adm-row-title">' + fmtKobo(u.amountKobo) + ' · ' + esc(u.email || u.customerCode || 'Unknown') + '</div>' +
        '<div class="adm-row-meta">Ref: ' + esc(u.reference) + ' · ' + fmtTime(u.at) + '</div>' +
      '</div><span class="adm-pill adm-pill-warn">Unmatched</span></div></div>'
    ).join('');
    const crRows = credits.map((c) =>
      '<div class="adm-row-card"><div class="adm-row-top"><div>' +
        '<div class="adm-row-title">' + esc(c.name) + ' · ' + fmtKobo(c.amountKobo) + '</div>' +
        '<div class="adm-row-meta">Ref: ' + esc(c.reference) + ' · ' + fmtTime(c.at) + '</div>' +
      '</div><span class="adm-pill adm-pill-ok">Credited</span></div></div>'
    ).join('');
    return '<div class="adm-card">' +
      '<h2>Bank transfer top-ups' + (unmatched.length ? ' <span class="adm-pill adm-pill-warn">' + esc(unmatched.length) + ' unmatched</span>' : '') + '</h2>' +
      ((unmRows || crRows) ? (unmRows + crRows) : '<div class="adm-empty">No bank transfer top-ups yet.</div>') +
    '</div>';
  }

  function renderDashboard() {
    const d = ui.dashboard;
    if (!d) return '<div class="adm-card"><div class="adm-empty">Loading dashboard…</div></div>';
    return '<div class="adm-kpi-grid">' +
      '<div class="adm-kpi"><span class="adm-kpi-label">Live games</span><span class="adm-kpi-val">' + esc(d.liveGames) + '</span></div>' +
      '<div class="adm-kpi"><span class="adm-kpi-label">Open lobbies</span><span class="adm-kpi-val">' + esc(d.lobbies) + '</span></div>' +
      '<div class="adm-kpi"><span class="adm-kpi-label">Players online</span><span class="adm-kpi-val">' + esc(d.playersOnline) + '</span></div>' +
      '<div class="adm-kpi"><span class="adm-kpi-label">Today stakes</span><span class="adm-kpi-val">' + fmtKobo(d.todayStakesKobo) + '</span></div>' +
      '<div class="adm-kpi"><span class="adm-kpi-label">Today house fees</span><span class="adm-kpi-val">' + fmtKobo(d.todayHouseFeesKobo) + '</span></div>' +
      '<div class="adm-kpi"><span class="adm-kpi-label">Pending withdrawals</span><span class="adm-kpi-val">' + esc(d.pendingWithdrawalsCount) + '</span><span class="adm-kpi-sub">' + fmtKobo(d.pendingWithdrawalsKobo) + '</span></div>' +
    '</div>' +
    psBalanceCard() +
    '<div class="adm-card">' +
      '<h2>Desk Overview <span class="adm-pill adm-pill-gold">House fee ' + esc(d.housePercent) + '% (read-only)</span></h2>' +
      '<p class="adm-note">Payments: <b>' + esc(d.payMode) + '</b> · Payouts: <b>' + esc(d.payoutMode) + '</b> · Players: <b>' + esc(d.totalPlayers) + '</b> · Banned: <b>' + esc(d.bannedCount) + '</b></p>' +
      (d.cup
        ? '<p class="adm-note">Weekly Cup: <b>' + esc(d.cup.name) + '</b> (' + (d.cup.enabled ? 'On' : 'Paused') + ', week ' + esc(d.cup.weekKey) + ')' +
          (d.cup.leader ? ' · Leader: <b>' + esc(d.cup.leader.name) + '</b> (' + esc(d.cup.leader.wins) + ' wins)' : '') + '</p>'
        : '') +
      '<div class="adm-row-actions">' +
        '<button type="button" class="adm-btn-sm" data-adm="close-stale-free">Close stale free tables (' + esc(d.staleFreeTables) + ')</button>' +
        '<button type="button" class="adm-btn-sm adm-btn-gold" data-adm="tab" data-tab="cup">Weekly Cup settings</button>' +
        '<button type="button" class="adm-btn-sm" data-adm="tab" data-tab="withdrawals">Review withdrawals</button>' +
      '</div>' +
    '</div>' +
    renderDvaTopupsCard(d.dvaTopups);
  }

  function cupSummaryText(f) {
    if (!f) return '';
    if (!f.enabled) return 'The Weekly Cup is turned off. Players will not see a weekly table or earn weekly prizes.';
    const startDay = ((Number(f.startDay) % 7) + 7) % 7;
    const endDay = (startDay + 6) % 7;
    const runLine = 'Runs ' + FULL_DAYS[startDay] + ' 00:00 to ' + FULL_DAYS[endDay] + ' 23:59 (Lagos time).';
    const qualLine = f.qualifyingGames === 'staked' ? 'Only staked games count.'
      : f.qualifyingGames === 'all' ? 'Free and staked games count.'
      : 'Only free games count.';
    const minG = Math.max(1, Math.round(Number(f.minGames) || 3));
    const minLine = 'Players need at least ' + minG + (minG === 1 ? ' game' : ' games') + ' to qualify.';
    const bp = Number(f.badgePlaces);
    const badgeLine = bp === 3 ? 'Top 3 get a badge.'
      : bp === 1 ? '1st place gets a badge.'
      : 'No badges awarded.';
    const prizes = [];
    if (f.rewardsEnabled) {
      const p1 = Math.max(0, Math.round(Number(f.p1Naira) || 0));
      const p2 = Math.max(0, Math.round(Number(f.p2Naira) || 0));
      const p3 = Math.max(0, Math.round(Number(f.p3Naira) || 0));
      if (p1 > 0) prizes.push('1st gets ' + fmtNaira(p1));
      if (p2 > 0) prizes.push('2nd gets ' + fmtNaira(p2));
      if (p3 > 0) prizes.push('3rd gets ' + fmtNaira(p3));
    }
    const prizeLine = prizes.length
      ? prizes.join(', ') + ' game credit (can be played, not withdrawn).'
      : 'No wallet prizes.';
    const autoLine = f.autoAward
      ? 'Awards automatically when the week ends.'
      : 'Awards only when you tap Preview & award.';
    return runLine + ' ' + qualLine + ' ' + minLine + ' ' + badgeLine + ' ' + prizeLine + ' ' + autoLine;
  }

  function renderCup() {
    const c = ui.cup;
    const f = ui.cupForm;
    if (!c || !f) return '<div class="adm-card"><div class="adm-empty">Loading Weekly Cup…</div></div>';
    const dayOpts = DAYS.map((d) => '<option value="' + d.v + '"' + (Number(f.startDay) === d.v ? ' selected' : '') + '>' + esc(d.label) + '</option>').join('');
    const qualOpts = [
      { v: 'free', label: 'Free games only' },
      { v: 'staked', label: 'Staked games only' },
      { v: 'all', label: 'All games (free and staked)' }
    ].map((o) => '<option value="' + o.v + '"' + (f.qualifyingGames === o.v ? ' selected' : '') + '>' + esc(o.label) + '</option>').join('');
    const badgeOpts = [
      { v: 3, label: 'Top 3 players' },
      { v: 1, label: '1st place only' },
      { v: 0, label: 'No badges' }
    ].map((o) => '<option value="' + o.v + '"' + (Number(f.badgePlaces) === o.v ? ' selected' : '') + '>' + esc(o.label) + '</option>').join('');

    const standRows = (c.currentStandings || []).length
      ? c.currentStandings.map((r) =>
          '<div class="adm-row-card"><div class="adm-row-top">' +
            '<div><div class="adm-row-title">#' + esc(r.rank) + ' ' + esc(r.name) + (r.hasCupBadge ? ' 🏆' : '') + '</div>' +
            (!r.qualifies ? '<div class="adm-row-meta">Needs ' + esc(f.minGames) + ' games and 1 win to qualify</div>' : '') + '</div>' +
            '<span class="adm-pill adm-pill-gold">' + esc(r.wins) + ' W · ' + esc(r.games) + ' G</span></div></div>'
        ).join('')
      : '<div class="adm-empty">No qualifying games this week yet.</div>';

    const prevRows = (c.prevStandings || []).length
      ? c.prevStandings.slice(0, 5).map((r) =>
          '<div class="adm-row-card"><div class="adm-row-top">' +
            '<div><div class="adm-row-title">#' + esc(r.rank) + ' ' + esc(r.name) + '</div>' +
            (!r.qualifies ? '<div class="adm-row-meta">Did not qualify (min ' + esc(f.minGames) + ' games &amp; 1 win)</div>' : '') + '</div>' +
            '<span class="adm-pill adm-pill-muted">' + esc(r.wins) + ' W · ' + esc(r.games) + ' G</span></div></div>'
        ).join('')
      : '<div class="adm-empty">No games recorded for last week.</div>';

    const holderRows = (c.badgeHolders || []).length
      ? c.badgeHolders.map((h) =>
          '<div class="adm-row-card"><div class="adm-row-top">' +
            '<div><div class="adm-row-title">🏆 ' + esc(h.name) + '</div>' +
            '<div class="adm-row-meta">Earned ' + esc(fmtWat(h.badgeAt)) + '</div>' +
            '<div class="adm-row-meta">' + esc(h.accountId) + '</div></div>' +
            '<button type="button" class="adm-btn-sm adm-btn-danger" data-adm="cup-revoke-ask" data-id="' + esc(h.accountId) + '" data-name="' + esc(h.name) + '">Revoke</button>' +
          '</div></div>'
        ).join('')
      : '<div class="adm-empty">No players currently hold the Weekly Cup badge.</div>';

    const histRows = (c.history || []).length
      ? c.history.slice(0, 8).map((w) => {
          const prizeSum = Array.isArray(w.places) ? w.places.reduce((s, p) => s + (p.rewardKobo || 0), 0) : 0;
          return '<div class="adm-row-card"><div class="adm-row-top">' +
            '<div><div class="adm-row-title">' + esc(w.weekLabel || w.weekKey) + ' — ' + esc(w.name) + '</div>' +
            '<div class="adm-row-meta">' + esc(w.wins) + ' wins' + (prizeSum > 0 ? ' · Prizes ' + fmtKobo(prizeSum) : ' · Badge only') + ' · Awarded ' + esc(fmtWat(w.awardedAt)) + '</div></div>' +
            '<span class="adm-pill adm-pill-ok">Awarded</span>' +
          '</div>' +
          '<div class="adm-row-actions">' +
            '<button type="button" class="adm-btn-sm adm-btn-danger" data-adm="cup-undo-preview" data-week="' + esc(w.weekKey) + '">Undo this week’s award</button>' +
          '</div></div>';
        }).join('')
      : '<div class="adm-empty">No past Weekly Cup awards yet.</div>';

    const prevLabel = c.prevWeekLabel || c.prevWeekKey;
    const curLabel = c.currentWeekLabel || c.currentWeekKey;

    return '<div class="adm-card">' +
      '<h2>Weekly Cup Settings</h2>' +
      '<div id="cup-live-summary" class="adm-summary-box">' +
        '<span class="adm-summary-label">How it works</span>' +
        '<span id="cup-live-summary-text">' + esc(cupSummaryText(f)) + '</span>' +
      '</div>' +

      '<div class="adm-toggle-group">' +
        '<label class="adm-toggle"><span>Weekly Cup active</span><input type="checkbox" id="cup-enabled"' + (f.enabled ? ' checked' : '') + '></label>' +
        '<div class="adm-helper">Turn the Weekly Cup on or off for players.</div>' +
      '</div>' +

      '<div class="adm-field"><label for="cup-name">Weekly Cup name</label>' +
        '<input id="cup-name" class="adm-input" value="' + esc(f.name) + '" maxlength="60">' +
        '<div class="adm-helper">Shown to players at the top of the weekly table.</div>' +
      '</div>' +

      '<div class="adm-field"><label for="cup-window">Week runs</label>' +
        '<select id="cup-window" class="adm-select">' + dayOpts + '</select>' +
        '<div class="adm-helper">Start and end days for each week, in Lagos time.</div>' +
      '</div>' +

      '<div class="adm-field"><label for="cup-qual">Games that count</label>' +
        '<select id="cup-qual" class="adm-select">' + qualOpts + '</select>' +
        '<div class="adm-helper">Choose which matches count toward the Weekly Cup table.</div>' +
      '</div>' +

      '<div class="adm-grid-2">' +
        '<div class="adm-field"><label for="cup-min-games">Minimum games to qualify</label>' +
          '<input id="cup-min-games" type="number" min="1" max="50" class="adm-input" value="' + esc(f.minGames) + '">' +
          '<div class="adm-helper">Players must play at least this many games in the week to win a prize or badge.</div>' +
        '</div>' +
        '<div class="adm-field"><label for="cup-places">Leaderboard size</label>' +
          '<input id="cup-places" type="number" min="3" max="50" class="adm-input" value="' + esc(f.placesShown) + '">' +
          '<div class="adm-helper">How many players are shown on the weekly table.</div>' +
        '</div>' +
      '</div>' +

      '<div class="adm-field"><label for="cup-badges">Badges awarded to</label>' +
        '<select id="cup-badges" class="adm-select">' + badgeOpts + '</select>' +
        '<div class="adm-helper">Winners get the Weekly Cup trophy badge on their profile.</div>' +
      '</div>' +

      '<div class="adm-toggle-group">' +
        '<label class="adm-toggle"><span>Give game credit prizes</span><input type="checkbox" id="cup-rw-enabled"' + (f.rewardsEnabled ? ' checked' : '') + '></label>' +
        '<div class="adm-helper">Send playable game credit to top finishers (can be played, not withdrawn).</div>' +
      '</div>' +

      '<div class="adm-grid-3">' +
        '<div class="adm-field"><label for="cup-p1">1st place prize (₦)</label><input id="cup-p1" type="number" min="0" max="100000" class="adm-input" value="' + esc(f.p1Naira) + '"></div>' +
        '<div class="adm-field"><label for="cup-p2">2nd place prize (₦)</label><input id="cup-p2" type="number" min="0" max="100000" class="adm-input" value="' + esc(f.p2Naira) + '"></div>' +
        '<div class="adm-field"><label for="cup-p3">3rd place prize (₦)</label><input id="cup-p3" type="number" min="0" max="100000" class="adm-input" value="' + esc(f.p3Naira) + '"></div>' +
      '</div>' +
      '<div class="adm-helper" style="margin-top:-4px;margin-bottom:12px">Amounts are in Naira (₦). Leave 0 for no prize.</div>' +

      '<div class="adm-toggle-group">' +
        '<label class="adm-toggle"><span>Award automatically when the week ends</span><input type="checkbox" id="cup-auto-award"' + (f.autoAward ? ' checked' : '') + '></label>' +
        '<div class="adm-helper">Off by default. When on, only the week that just ended is awarded automatically — never earlier weeks.</div>' +
      '</div>' +

      '<button type="button" class="adm-btn-sm adm-btn-gold" style="width:100%" data-adm="cup-save">Save Weekly Cup settings</button>' +
    '</div>' +

    '<div class="adm-card">' +
      '<h2>This Week <span class="adm-pill adm-pill-muted">' + esc(curLabel) + '</span></h2>' +
      standRows +
    '</div>' +

    '<div class="adm-card">' +
      '<h2>Last Week <span class="adm-pill ' + (c.prevAwarded ? 'adm-pill-ok' : 'adm-pill-muted') + '">' + esc(prevLabel) + (c.prevAwarded ? ' · Awarded' : '') + '</span></h2>' +
      prevRows +
      '<div class="adm-row-actions">' +
        (!c.prevAwarded
          ? '<button type="button" class="adm-btn-sm adm-btn-gold" style="flex:1 1 180px" data-adm="cup-award-preview" data-week="' + esc(c.prevWeekKey) + '">Preview &amp; award last week</button>'
          : '<button type="button" class="adm-btn-sm adm-btn-danger" style="flex:1 1 180px" data-adm="cup-undo-preview" data-week="' + esc(c.prevWeekKey) + '">Undo this week’s award</button>') +
      '</div>' +
      '<p class="adm-note">' + (c.prevAwarded ? 'Last week has already been awarded. You can undo it to remove badges and take back unspent prize credit.' : 'You will see every winner, badge, and prize amount before confirming.') + '</p>' +
    '</div>' +

    '<div class="adm-card"><h2>Weekly Cup Badge Holders</h2>' + holderRows + '</div>' +
    '<div class="adm-card"><h2>Award History</h2>' + histRows + '</div>';
  }
  function renderPlayers() {
    const chips = [
      { id: 'all', label: 'All players' },
      { id: 'banned', label: 'Banned' }
    ].map((c) => '<button type="button" class="adm-chip' + (ui.playerFilter === c.id ? ' active' : '') + '" data-adm="player-filter" data-val="' + c.id + '">' + esc(c.label) + '</button>').join('');

    const rows = ui.players.length
      ? ui.players.map((p) =>
          '<div class="adm-row-card">' +
            '<div class="adm-row-top">' +
              '<div>' +
                '<div class="adm-row-title">' + esc(p.name) + (p.hasCupBadge ? ' 🏆' : '') + '</div>' +
                '<div class="adm-row-meta">' + esc(p.email || p.accountId) + ' · ' + esc(p.wins) + 'W/' + esc(p.games) + 'G</div>' +
                '<div class="adm-row-meta">Total <b>' + fmtKobo(p.balanceKobo) + '</b> (Funded ' + fmtKobo(p.fundedKobo) + ' · Winnings ' + fmtKobo(p.withdrawableKobo) + ')</div>' +
                (p.dva && p.dva.accountNumber ? '<div class="adm-row-meta">Transfer acct: <b>' + esc(p.dva.bankName || 'Bank') + ' · ' + esc(p.dva.accountNumber) + '</b></div>' : '') +
              '</div>' +
              (p.banned ? '<span class="adm-pill adm-pill-danger">Banned</span>' : '<span class="adm-pill adm-pill-ok">Active</span>') +
            '</div>' +
            '<div class="adm-row-actions">' +
              '<button type="button" class="adm-btn-sm adm-btn-gold" data-adm="player-open" data-id="' + esc(p.accountId) + '">Manage / Wallet</button>' +
            '</div>' +
          '</div>'
        ).join('')
      : '<div class="adm-empty">No matching players.</div>';

    return '<div class="adm-card">' +
      '<h2>Players &amp; Accounts</h2>' +
      '<div class="adm-field"><input id="adm-player-q" class="adm-input" placeholder="Search name, email or ID…" value="' + esc(ui.playerQ) + '"></div>' +
      '<div class="adm-chips">' + chips + '</div>' +
      rows +
    '</div>';
  }

  function renderWithdrawals() {
    const filters = [
      { id: 'all', label: 'All' },
      { id: 'requested', label: 'Requested' },
      { id: 'processing', label: 'Processing' },
      { id: 'paid', label: 'Paid' },
      { id: 'returned', label: 'Returned' },
      { id: 'failed', label: 'Failed' }
    ].map((c) => '<button type="button" class="adm-chip' + (ui.wdFilter === c.id ? ' active' : '') + '" data-adm="wd-filter" data-val="' + c.id + '">' + esc(c.label) + '</button>').join('');

    const pillCls = (st) => st === 'paid' ? 'adm-pill-ok' : (st === 'returned' || st === 'failed') ? 'adm-pill-danger' : st === 'processing' ? 'adm-pill-warn' : 'adm-pill-gold';

    const rows = ui.withdrawals.length
      ? ui.withdrawals.map((w) => {
          const bankStr = w.bank ? (w.bank.bankName + ' · ' + (w.bank.accountNumber || ('••••' + w.bank.last4)) + ' · ' + w.bank.accountName) : 'No bank details';
          const ps = w.paystack || null;
          const psState = ps ? ps.state : null;
          const inFlight = psState === 'sending' || psState === 'processing' || psState === 'otp';
          const canAct = (w.status === 'requested' || w.status === 'processing') && !inFlight;
          const canSend = canAct && !!w.bank;
          let psLine = '';
          if (psState === 'otp') psLine = '<div class="adm-ps-line adm-ps-line-warn">Paystack is waiting for the transfer OTP.</div>';
          else if (inFlight) psLine = '<div class="adm-ps-line">Sent via Paystack · waiting for the bank to confirm.</div>';
          else if (psState === 'paid') psLine = '<div class="adm-ps-line adm-ps-line-ok">Paid via Paystack.</div>';
          else if (w.status === 'failed') psLine = '<div class="adm-ps-line adm-ps-line-err">' + esc(ps && ps.failReason ? ps.failReason : 'Paystack transfer failed.') + ' Returned to winnings.</div>';
          else if (ps && ps.lastError) psLine = '<div class="adm-ps-line adm-ps-line-err">Last Paystack error: ' + esc(ps.lastError) + '</div>';
          const pillText = psState === 'otp' && w.status === 'processing' ? 'OTP needed' : w.status;
          let actions = '';
          if (canAct) {
            actions = '<div class="adm-row-actions">' +
              (canSend ? '<button type="button" class="adm-btn-sm adm-btn-gold" data-adm="ps-send-ask" data-id="' + esc(w.id) + '">Send via Paystack</button>' : '') +
              (w.status === 'requested' ? '<button type="button" class="adm-btn-sm" data-adm="wd-processing" data-id="' + esc(w.id) + '">Processing</button>' : '') +
              '<button type="button" class="adm-btn-sm adm-btn-ok" data-adm="wd-paid-ask" data-id="' + esc(w.id) + '" data-label="' + esc(w.name + ' (' + fmtKobo(w.amountKobo) + ')') + '">Mark Paid</button>' +
              '<button type="button" class="adm-btn-sm adm-btn-danger" data-adm="wd-return-ask" data-id="' + esc(w.id) + '" data-label="' + esc(w.name + ' (' + fmtKobo(w.amountKobo) + ')') + '">Return to wallet</button>' +
            '</div>';
          } else if (inFlight) {
            actions = '<div class="adm-row-actions">' +
              '<button type="button" class="adm-btn-sm" data-adm="ps-check" data-id="' + esc(w.id) + '">Check status</button>' +
            '</div>';
            if (psState === 'otp') {
              actions += '<div class="adm-ps-otp">' +
                '<input id="adm-ps-otp-' + esc(w.id) + '" class="adm-input" inputmode="numeric" autocomplete="one-time-code" maxlength="8" placeholder="OTP from Paystack" value="' + esc(ui.psOtp[w.id] || '') + '" data-ps-otp="' + esc(w.id) + '">' +
                '<div class="adm-row-actions">' +
                  '<button type="button" class="adm-btn-sm adm-btn-gold" data-adm="ps-otp" data-id="' + esc(w.id) + '">Confirm OTP</button>' +
                  '<button type="button" class="adm-btn-sm" data-adm="ps-resend-otp" data-id="' + esc(w.id) + '">Resend OTP</button>' +
                '</div></div>';
            }
          }
          return '<div class="adm-row-card">' +
            '<div class="adm-row-top">' +
              '<div>' +
                '<div class="adm-row-title">' + esc(w.name) + ' — ' + fmtKobo(w.amountKobo) + '</div>' +
                '<div class="adm-row-meta">' + esc(bankStr) + '</div>' +
                '<div class="adm-row-meta">Requested ' + esc(fmtWat(w.requestedAt)) + (w.paidAt ? ' · Paid ' + esc(fmtWat(w.paidAt)) : '') + (w.note && w.status !== 'failed' ? ' · ' + esc(w.note) : '') + '</div>' +
              '</div>' +
              '<span class="adm-pill ' + pillCls(w.status) + '">' + esc(pillText) + '</span>' +
            '</div>' +
            psLine +
            actions +
          '</div>';
        }).join('')
      : '<div class="adm-empty">No withdrawals in this view.</div>';

    // Also show pending stake refunds from legacy queue if any
    const refunds = (ui.legacyQueue && Array.isArray(ui.legacyQueue.payouts))
      ? ui.legacyQueue.payouts.filter((p) => p.kind === 'refund' && (p.canRefundCard || p.canRefundWallet))
      : [];
    const refundCard = refunds.length
      ? '<div class="adm-card"><h2>Pending Stake Refunds</h2>' +
          refunds.map((p) =>
            '<div class="adm-row-card"><div class="adm-row-top">' +
              '<div><div class="adm-row-title">' + esc(p.name) + ' — ' + fmtKobo(p.amountKobo) + '</div>' +
              '<div class="adm-row-meta">Room ' + esc(p.roomCode) + ' · ' + esc(p.why || 'Refund') + '</div></div>' +
              '<span class="adm-pill adm-pill-warn">' + esc(p.status) + '</span></div>' +
              '<div class="adm-row-actions">' +
                (p.canRefundWallet ? '<button type="button" class="adm-btn-sm adm-btn-ok" data-adm="refund-choice" data-id="' + esc(p.id) + '" data-choice="wallet">Refund to wallet</button>' : '') +
                (p.canRefundCard ? '<button type="button" class="adm-btn-sm" data-adm="refund-choice" data-id="' + esc(p.id) + '" data-choice="card">Refund to card</button>' : '') +
              '</div></div>'
          ).join('') + '</div>'
      : '';

    return psBalanceCard() +
    '<div class="adm-card">' +
      '<h2>Withdrawals</h2>' +
      '<div class="adm-chips">' + filters + '</div>' +
      rows +
    '</div>' + refundCard;
  }

  function renderTables() {
    const filters = [
      { id: 'all', label: 'All' },
      { id: 'playing', label: 'Live' },
      { id: 'lobby', label: 'Lobby' },
      { id: 'finished', label: 'Finished' },
      { id: 'cancelled', label: 'Cancelled' }
    ].map((c) => '<button type="button" class="adm-chip' + (ui.roomFilter === c.id ? ' active' : '') + '" data-adm="room-filter" data-val="' + c.id + '">' + esc(c.label) + '</button>').join('');

    const pillCls = (st) => st === 'playing' ? 'adm-pill-ok' : st === 'lobby' ? 'adm-pill-gold' : st === 'cancelled' ? 'adm-pill-danger' : 'adm-pill-muted';

    const rows = ui.rooms.length
      ? ui.rooms.map((r) => {
          const canCancel = r.status === 'playing' || r.status === 'lobby';
          const pNames = (r.players || []).map((p) => p.name + (p.paid ? ' ✓' : '')).join(', ');
          return '<div class="adm-row-card">' +
            '<div class="adm-row-top">' +
              '<div>' +
                '<div class="adm-row-title">' + esc(r.code) + ' · ' + (r.stakeNaira > 0 ? fmtNaira(r.stakeNaira) + ' stake' : 'Free') + (r.quickMatch ? ' · Quick' : '') + '</div>' +
                '<div class="adm-row-meta">' + esc(r.players.length + '/' + r.maxPlayers) + ' players: ' + esc(pNames || 'None') + '</div>' +
                '<div class="adm-row-meta">Created ' + esc(fmtWat(r.createdAt)) + (r.winnerName ? ' · Winner: ' + esc(r.winnerName) : '') + (r.isStaleFree ? ' · Stale free' : '') + '</div>' +
              '</div>' +
              '<span class="adm-pill ' + pillCls(r.status) + '">' + esc(r.status) + '</span>' +
            '</div>' +
            '<div class="adm-row-actions">' +
              '<button type="button" class="adm-btn-sm" data-adm="room-open" data-code="' + esc(r.code) + '">View</button>' +
              (canCancel ? '<button type="button" class="adm-btn-sm adm-btn-danger" data-adm="room-cancel-ask" data-code="' + esc(r.code) + '" data-stake="' + esc(r.stakeNaira) + '">Cancel &amp; refund</button>' : '') +
            '</div>' +
          '</div>';
        }).join('')
      : '<div class="adm-empty">No tables found.</div>';

    return '<div class="adm-card">' +
      '<h2>Rooms &amp; Tables <button type="button" class="adm-btn-sm" data-adm="close-stale-free">Close stale free</button></h2>' +
      '<div class="adm-chips">' + filters + '</div>' +
      rows +
    '</div>';
  }

  function renderGifts() {
    const filters = [
      { id: 'all', label: 'All' },
      { id: 'active', label: 'Active' },
      { id: 'reversed', label: 'Reversed' },
      { id: 'refused', label: 'Refused' }
    ].map((c) => '<button type="button" class="adm-chip' + (ui.giftFilter === c.id ? ' active' : '') + '" data-adm="gift-filter" data-val="' + c.id + '">' + esc(c.label) + '</button>').join('');

    const rows = ui.gifts.length
      ? ui.gifts.map((g) => {
          const pill = g.status === 'active' ? 'adm-pill-ok' : g.status === 'reversed' ? 'adm-pill-warn' : 'adm-pill-danger';
          return '<div class="adm-row-card">' +
            '<div class="adm-row-top">' +
              '<div>' +
                '<div class="adm-row-title">' + esc(g.fromName) + ' → ' + esc(g.toName) + ' (' + fmtKobo(g.amountKobo) + ')</div>' +
                '<div class="adm-row-meta">' + esc(fmtWat(g.at)) + (g.note ? ' · ' + esc(g.note) : '') + (g.reverseReason ? ' · Reversed: ' + esc(g.reverseReason) : '') + '</div>' +
              '</div>' +
              '<span class="adm-pill ' + pill + '">' + esc(g.status) + '</span>' +
            '</div>' +
            (g.giftKey && g.status === 'active'
              ? '<div class="adm-row-actions">' +
                  (g.canReverse
                    ? '<button type="button" class="adm-btn-sm adm-btn-danger" data-adm="gift-rev-ask" data-key="' + esc(g.giftKey) + '" data-label="' + esc(g.fromName + ' → ' + g.toName + ' ' + fmtKobo(g.amountKobo)) + '">Reverse unspent gift</button>'
                    : '<span class="adm-note" style="margin:0">' + esc(g.cannotReverseReason || 'Already spent') + '</span>') +
                '</div>'
              : '') +
          '</div>';
        }).join('')
      : '<div class="adm-empty">No gifts found.</div>';

    return '<div class="adm-card">' +
      '<h2>Gifts</h2>' +
      '<div class="adm-field"><input id="adm-gift-q" class="adm-input" placeholder="Search sender, recipient or note…" value="' + esc(ui.giftQ) + '"></div>' +
      '<div class="adm-chips">' + filters + '</div>' +
      rows +
    '</div>';
  }

  function renderSettings() {
    const qm = ui.qmForm;
    const ts = ui.teaseForm;
    if (!qm || !ts) return '<div class="adm-card"><div class="adm-empty">Loading settings…</div></div>';

    const stakeChips = qm.stakes.map((s) =>
      '<button type="button" class="adm-chip active" data-adm="qm-rm-stake" data-val="' + s + '">' +
      (s === 0 ? 'Free' : fmtNaira(s)) + ' ✕</button>'
    ).join('');

    const countChips = [2, 3, 4].map((c) => {
      const on = qm.playerCounts.includes(c);
      return '<button type="button" class="adm-chip' + (on ? ' active' : '') + '" data-adm="qm-toggle-count" data-val="' + c + '">' + c + ' players</button>';
    }).join('');

    const teaseRows = ts.presets.map((line, i) =>
      '<div class="adm-tease-row">' +
        '<input class="adm-input" data-adm-tease-idx="' + i + '" value="' + esc(line) + '" maxlength="100">' +
        '<button type="button" class="adm-btn-sm" data-adm="tease-up" data-i="' + i + '"' + (i === 0 ? ' disabled' : '') + '>↑</button>' +
        '<button type="button" class="adm-btn-sm" data-adm="tease-down" data-i="' + i + '"' + (i === ts.presets.length - 1 ? ' disabled' : '') + '>↓</button>' +
        '<button type="button" class="adm-btn-sm adm-btn-danger" data-adm="tease-del" data-i="' + i + '">✕</button>' +
      '</div>'
    ).join('');

    const emojiChips = ts.emojis.map((em, i) =>
      '<button type="button" class="adm-chip active" data-adm="emoji-del" data-i="' + i + '">' + esc(em) + ' ✕</button>'
    ).join('');

    return '<div class="adm-card">' +
      '<h2>Money Rules <span class="adm-pill adm-pill-gold">Read-only</span></h2>' +
      '<p class="adm-note">House fee is locked at <b>' + esc(qm.housePercent) + '%</b>. Money rules cannot be edited from the admin panel.</p>' +
    '</div>' +
    '<div class="adm-card">' +
      '<h2>Quick Match Settings</h2>' +
      '<label class="adm-note" style="display:block;margin-bottom:6px">Allowed stakes (tap a chip to remove)</label>' +
      '<div class="adm-chips">' + stakeChips + '</div>' +
      '<div class="adm-tease-row" style="margin-bottom:10px">' +
        '<input id="adm-qm-new-stake" type="number" min="0" max="50000" class="adm-input" placeholder="Add stake in ₦ (0 for Free)" value="' + esc(qm.newStake) + '">' +
        '<button type="button" class="adm-btn-sm" data-adm="qm-add-stake">Add</button>' +
      '</div>' +
      '<label class="adm-note" style="display:block;margin-bottom:6px">Allowed player counts</label>' +
      '<div class="adm-chips">' + countChips + '</div>' +
      '<button type="button" class="adm-btn-sm adm-btn-gold" style="width:100%" data-adm="qm-save">Save Quick Match settings</button>' +
    '</div>' +
    '<div class="adm-card">' +
      '<h2>Tease Presets &amp; Emojis</h2>' +
      '<h3>Emoji reactions</h3>' +
      '<div class="adm-chips">' + emojiChips + '</div>' +
      '<div class="adm-tease-row" style="margin-bottom:12px">' +
        '<input id="adm-new-emoji" class="adm-input" placeholder="Add emoji (e.g. 😎)" maxlength="8" value="' + esc(ts.newEmoji) + '">' +
        '<button type="button" class="adm-btn-sm" data-adm="emoji-add">Add</button>' +
      '</div>' +
      '<h3>Tease lines (' + ts.presets.length + ')</h3>' +
      teaseRows +
      '<div class="adm-tease-row" style="margin-top:8px">' +
        '<input id="adm-new-preset" class="adm-input" placeholder="Add new tease line…" maxlength="100" value="' + esc(ts.newPreset) + '">' +
        '<button type="button" class="adm-btn-sm" data-adm="tease-add">Add</button>' +
      '</div>' +
      '<button type="button" class="adm-btn-sm adm-btn-gold" style="width:100%;margin-top:10px" data-adm="tease-save">Save Tease settings</button>' +
    '</div>' +
    renderMusic();
  }

  let previewAudio = null;
  function stopMusicPreview() {
    if (previewAudio) { try { previewAudio.pause(); } catch (e) {} previewAudio = null; }
    ui.musicPreview = false;
  }

  async function musicPost(path, body) {
    const out = await req('POST', path, body);
    ui.music = out;
    return out;
  }

  function renderMusic() {
    const m = ui.music || { custom: false, name: 'Default', source: 'Built in', volume: 60 };
    const size = m.sizeBytes ? (m.sizeBytes > 1048576 ? (m.sizeBytes / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(m.sizeBytes / 1024)) + ' KB') : '';
    const len = m.durationSec ? Math.floor(m.durationSec / 60) + ':' + String(Math.round(m.durationSec % 60)).padStart(2, '0') : '';
    const meta = [m.custom ? m.source : 'Built in', size, len].filter(Boolean).join(' \u00b7 ');
    const vol = m.volume == null ? 60 : m.volume;
    return '<div class="adm-card">' +
      '<h2>Ambient Music</h2>' +
      '<p class="adm-note">Replace the background track every player hears. It loops softly under the game.</p>' +
      '<p style="margin:8px 0;overflow-wrap:anywhere"><b>' + esc(m.custom ? m.name : 'Default') + '</b> <span class="adm-note">' + esc(meta) + '</span></p>' +
      '<div class="adm-row-actions" style="align-items:center">' +
        '<button type="button" class="adm-btn-sm" data-adm="music-preview">' + (ui.musicPreview ? 'Stop preview' : 'Preview') + '</button>' +
        '<label class="adm-note" style="display:inline-flex;align-items:center;gap:8px;margin:0">Volume' +
        '<input id="adm-music-volume" type="range" min="10" max="100" step="5" value="' + esc(vol) + '" style="width:90px">' +
        '<span id="adm-music-volume-val">' + esc(vol) + '%</span></label>' +
      '</div>' +
      '<div class="adm-field" style="margin-top:10px"><label for="adm-music-url">Paste audio link</label>' +
        '<input id="adm-music-url" type="url" inputmode="url" class="adm-input" placeholder="https://example.com/track.mp3" autocomplete="off" value="' + esc(ui.musicUrl) + '"></div>' +
      '<button type="button" class="adm-btn-sm adm-btn-gold" style="width:100%" data-adm="music-use">Use this track</button>' +
      '<div class="adm-row-actions" style="margin-top:10px">' +
        '<label class="adm-btn-sm" style="flex:1;display:inline-flex;align-items:center;justify-content:center;cursor:pointer">Upload file' +
        '<input id="adm-music-file" type="file" accept=".mp3,.m4a,.aac,.wav,audio/mpeg,audio/mp4,audio/wav" hidden></label>' +
        '<button type="button" class="adm-btn-sm" style="flex:1 1 120px" data-adm="music-reset"' + (m.custom ? '' : ' disabled') + '>Back to default</button>' +
      '</div>' +
    '</div>';
  }

  function renderAudit() {
    const rows = ui.audit.length
      ? ui.audit.map((a) =>
          '<div class="adm-row-card">' +
            '<div class="adm-row-top">' +
              '<div><div class="adm-row-title">' + esc(a.action) + (a.target ? ' · ' + esc(a.target) : '') + '</div>' +
              '<div class="adm-row-meta">' + esc(fmtWat(a.at)) + ' · ' + esc(a.who || 'admin') + (a.reason ? ' · ' + esc(a.reason) : '') + '</div></div>' +
            '</div>' +
            (a.before || a.after
              ? '<div class="adm-diff">' +
                  (a.before ? 'before: ' + esc(JSON.stringify(a.before)) + '\n' : '') +
                  (a.after ? 'after:  ' + esc(JSON.stringify(a.after)) : '') +
                '</div>'
              : '') +
          '</div>'
        ).join('')
      : '<div class="adm-empty">No admin audit entries yet.</div>';

    return '<div class="adm-card">' +
      '<h2>Admin Audit Log (Append-Only)</h2>' +
      '<div class="adm-field"><input id="adm-audit-q" class="adm-input" placeholder="Filter by action, target or reason…" value="' + esc(ui.auditQ) + '"></div>' +
      rows +
    '</div>';
  }

  function renderPlayerSheet() {
    const p = ui.selectedPlayer;
    if (!p) return '';
    const wf = ui.walletForm;
    const ledgerHtml = (p.ledger || []).length
      ? p.ledger.slice(0, 20).map((e) =>
          '<div class="adm-row-card"><div class="adm-row-top">' +
            '<div><div class="adm-row-title">' + esc(e.kind) + ' (' + (e.deltaKobo >= 0 ? '+' : '') + fmtKobo(e.deltaKobo) + ')</div>' +
            '<div class="adm-row-meta">' + esc(e.why || '') + ' · ' + esc(fmtWat(e.at)) + '</div></div>' +
            '<span class="adm-pill adm-pill-muted">' + fmtKobo(e.balanceAfterKobo) + '</span></div></div>'
        ).join('')
      : '<div class="adm-empty">No ledger entries.</div>';

    const gamesHtml = (p.gamesHistory || []).length
      ? p.gamesHistory.slice(0, 10).map((g) =>
          '<div class="adm-row-card"><div class="adm-row-top">' +
            '<div><div class="adm-row-title">' + esc(g.code) + ' · ' + (g.stakeNaira ? fmtNaira(g.stakeNaira) : 'Free') + '</div>' +
            '<div class="adm-row-meta">' + esc(g.status) + ' · ' + esc(fmtWat(g.createdAt)) + '</div></div>' +
            (g.won ? '<span class="adm-pill adm-pill-ok">Won</span>' : '<span class="adm-pill adm-pill-muted">' + esc(g.status) + '</span>') +
          '</div></div>'
        ).join('')
      : '<div class="adm-empty">No recent tables.</div>';

    return '<div class="adm-modal-backdrop" data-adm-backdrop="player">' +
      '<div class="adm-sheet">' +
        '<div class="adm-sheet-head"><h3>' + esc(p.name) + '</h3>' +
        '<button type="button" class="adm-btn-sm" data-adm="close-player">Close</button></div>' +
        '<p class="adm-note">' + esc(p.email || p.accountId) + ' · ' + esc(p.wins) + 'W/' + esc(p.games) + 'G · ' + (p.banned ? '<b style="color:#ff9c9c">BANNED: ' + esc(p.banReason) + '</b>' : 'Active') + '</p>' +
        '<div class="adm-kpi-grid">' +
          '<div class="adm-kpi"><span class="adm-kpi-label">Total</span><span class="adm-kpi-val">' + fmtKobo(p.balanceKobo) + '</span></div>' +
          '<div class="adm-kpi"><span class="adm-kpi-label">Funded</span><span class="adm-kpi-val">' + fmtKobo(p.fundedKobo) + '</span></div>' +
          '<div class="adm-kpi"><span class="adm-kpi-label">Winnings</span><span class="adm-kpi-val">' + fmtKobo(p.withdrawableKobo) + '</span></div>' +
        '</div>' +
        '<h3>Account actions</h3>' +
        '<div class="adm-tease-row" style="margin-bottom:8px">' +
          '<input id="adm-rename-input" class="adm-input" value="' + esc(p.name) + '" maxlength="40">' +
          '<button type="button" class="adm-btn-sm" data-adm="player-rename">Rename</button>' +
        '</div>' +
        '<div class="adm-row-actions" style="margin-bottom:12px">' +
          '<button type="button" class="adm-btn-sm" data-adm="player-reset-name">Reset name</button>' +
          (p.banned
            ? '<button type="button" class="adm-btn-sm adm-btn-ok" data-adm="player-unban">Unban player</button>'
            : '<button type="button" class="adm-btn-sm adm-btn-danger" data-adm="player-ban-ask">Ban player</button>') +
        '</div>' +
        '<h3>Manual Wallet Credit / Debit</h3>' +
        '<div class="adm-grid-2">' +
          '<div class="adm-field"><label for="adm-w-dir">Action</label><select id="adm-w-dir" class="adm-select">' +
            '<option value="credit"' + (wf.direction === 'credit' ? ' selected' : '') + '>Credit (+)</option>' +
            '<option value="debit"' + (wf.direction === 'debit' ? ' selected' : '') + '>Debit (−)</option>' +
          '</select></div>' +
          '<div class="adm-field"><label for="adm-w-bucket">Bucket</label><select id="adm-w-bucket" class="adm-select">' +
            '<option value="funded"' + (wf.bucket === 'funded' ? ' selected' : '') + '>Funded (playable)</option>' +
            '<option value="winnings"' + (wf.bucket === 'winnings' ? ' selected' : '') + '>Winnings (withdrawable)</option>' +
          '</select></div>' +
        '</div>' +
        '<div class="adm-field"><label for="adm-w-amt">Amount (₦, whole Naira)</label><input id="adm-w-amt" type="number" min="1" max="500000" class="adm-input" value="' + esc(wf.amountNaira) + '" placeholder="e.g. 500"></div>' +
        '<div class="adm-field"><label for="adm-w-reason">Reason (required)</label><input id="adm-w-reason" class="adm-input" value="' + esc(wf.reason) + '" placeholder="Why is this adjustment being made?" maxlength="200"></div>' +
        '<button type="button" class="adm-btn-sm adm-btn-gold" style="width:100%;margin-bottom:12px" data-adm="wallet-adjust-ask">Review &amp; apply wallet adjustment</button>' +
        '<h3>Wallet Ledger</h3>' + ledgerHtml +
        '<h3>Recent Games</h3>' + gamesHtml +
      '</div></div>';
  }

  function renderRoomSheet() {
    const r = ui.selectedRoom;
    if (!r) return '';
    const pHtml = (r.players || []).map((p) =>
      '<div class="adm-row-card"><div class="adm-row-top">' +
        '<div><div class="adm-row-title">' + esc(p.name) + (p.isBot ? ' (Bot)' : '') + '</div>' +
        '<div class="adm-row-meta">' + (p.paid ? 'Paid' : 'Unpaid') + ' · ' + (p.connected ? 'Online' : 'Offline') + (p.balanceStakeKobo ? ' · Wallet ' + fmtKobo(p.balanceStakeKobo) : '') + '</div></div>' +
      '</div></div>'
    ).join('');
    return '<div class="adm-modal-backdrop" data-adm-backdrop="room">' +
      '<div class="adm-sheet">' +
        '<div class="adm-sheet-head"><h3>Table ' + esc(r.code) + '</h3>' +
        '<button type="button" class="adm-btn-sm" data-adm="close-room">Close</button></div>' +
        '<p class="adm-note">Status: <b>' + esc(r.status) + '</b> · Stake: <b>' + (r.stakeNaira ? fmtNaira(r.stakeNaira) : 'Free') + '</b> · Created ' + esc(fmtWat(r.createdAt)) + '</p>' +
        (r.voidReason ? '<p class="adm-note">Reason: ' + esc(r.voidReason) + '</p>' : '') +
        '<h3>Players</h3>' + pHtml +
      '</div></div>';
  }

  function renderPsConfirmSheet() {
    const c = ui.psConfirm;
    if (!c) return '';
    const p = c.preview || {};
    const bal = c.balance;
    const low = bal && bal.ok && bal.balanceKobo < p.amountKobo;
    return '<div class="adm-modal-backdrop" style="z-index:985" data-adm-backdrop="ps-confirm">' +
      '<div class="adm-sheet" role="dialog" aria-label="Send via Paystack">' +
        '<div class="adm-sheet-head"><h3>Send via Paystack</h3>' +
        '<button type="button" class="adm-btn-sm" data-adm="ps-cancel">Cancel</button></div>' +
        '<div class="adm-ps-amount">' + fmtKobo(p.amountKobo) + '</div>' +
        '<dl class="adm-ps-dl">' +
          '<dt>Bank</dt><dd>' + esc(p.bankName) + ' · ' + esc(p.accountNumber) + '</dd>' +
          '<dt>Name saved by player</dt><dd>' + esc(p.storedName) + '</dd>' +
          '<dt>Name on bank account</dt><dd>' + esc(p.resolvedName) + ' ' + (p.nameMatch ? '<span class="adm-pill adm-pill-ok">Match</span>' : '<span class="adm-pill adm-pill-danger">Mismatch</span>') + '</dd>' +
          '<dt>Paystack balance</dt><dd>' + (bal && bal.ok ? fmtKobo(bal.balanceKobo) : 'Unavailable') + '</dd>' +
        '</dl>' +
        (low ? '<div class="adm-banner adm-banner-err">The Paystack balance is lower than this payout. Top it up, or the send will be refused and nothing moves.</div>' : '') +
        '<p class="adm-note">The money leaves the Paystack balance and goes to this bank account. It is only sent once.</p>' +
        '<div class="adm-row-actions">' +
          '<button type="button" class="adm-btn-sm" style="flex:1 1 120px" data-adm="ps-cancel">Cancel</button>' +
          '<button type="button" class="adm-btn-sm adm-btn-gold" style="flex:1 1 120px" data-adm="ps-send-go"' + (c.sending ? ' disabled' : '') + '>' + (c.sending ? 'Sending…' : 'Send ' + fmtKobo(p.amountKobo)) + '</button>' +
        '</div>' +
      '</div></div>';
  }

  function renderConfirmSheet() {
    const c = ui.confirm;
    if (!c) return '';
    return '<div class="adm-modal-backdrop" style="z-index:980" data-adm-backdrop="confirm">' +
      '<div class="adm-sheet">' +
        '<div class="adm-sheet-head"><h3>' + esc(c.title) + '</h3>' +
        '<button type="button" class="adm-btn-sm" data-adm="confirm-cancel">Cancel</button></div>' +
        '<p class="adm-note" style="font-size:13px;color:var(--text,#f5f2e9)">' + esc(c.body) + '</p>' +
        (c.requireReason
          ? '<div class="adm-field"><label for="adm-confirm-reason">Reason (required)</label>' +
            '<input id="adm-confirm-reason" class="adm-input" value="' + esc(c.reasonValue || '') + '" placeholder="Enter reason…" maxlength="200"></div>'
          : '') +
        (c.requireCode
          ? '<div class="adm-field"><label for="adm-confirm-code">Authenticator code</label>' +
            '<input id="adm-confirm-code" class="adm-input" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="123456" value="' + esc(c.codeValue || '') + '"></div>'
          : '') +
        '<div class="adm-row-actions">' +
          '<button type="button" class="adm-btn-sm" style="flex:1 1 120px" data-adm="confirm-cancel">Cancel</button>' +
          '<button type="button" class="adm-btn-sm ' + (c.danger ? 'adm-btn-danger' : 'adm-btn-gold') + '" style="flex:1 1 120px" data-adm="confirm-go">' + esc(c.confirmLabel || 'Confirm') + '</button>' +
        '</div>' +
      '</div></div>';
  }

  function renderCupAwardSheet() {
    const s = ui.cupAwardSheet;
    if (!s) return '';
    const p = s.preview;
    const winnersHtml = (p.winners && p.winners.length)
      ? p.winners.map((w) =>
          '<div class="adm-row-card"><div class="adm-row-top">' +
            '<div><div class="adm-row-title">#' + esc(w.place) + ' ' + esc(w.name) + (w.badge ? ' 🏆' : '') + '</div>' +
            '<div class="adm-row-meta">' + esc(w.wins) + ' wins · ' + esc(w.games) + ' games' +
              (w.badge ? ' · Gets Weekly Cup badge' : '') + '</div></div>' +
            '<span class="adm-pill ' + (w.rewardKobo > 0 ? 'adm-pill-gold' : 'adm-pill-muted') + '">' +
              (w.rewardKobo > 0 ? fmtKobo(w.rewardKobo) : 'Badge only') +
            '</span>' +
          '</div></div>'
        ).join('')
      : '<div class="adm-empty">No players met the minimum of ' + esc(p.minGames) + ' games with a win for ' + esc(p.weekLabel) + '.</div>';

    const exclHtml = (p.excluded && p.excluded.length)
      ? '<h3>Did not qualify</h3>' + p.excluded.slice(0, 6).map((x) =>
          '<div class="adm-row-card"><div class="adm-row-top">' +
            '<div><div class="adm-row-title">' + esc(x.name) + '</div>' +
            '<div class="adm-row-meta">' + esc(x.wins) + ' W · ' + esc(x.games) + ' G — ' + esc(x.reason) + '</div></div>' +
          '</div></div>'
        ).join('')
      : '';

    const canConfirm = p.isJustEnded && p.winners && p.winners.length > 0 && !s.busy;

    return '<div class="adm-modal-backdrop" style="z-index:982" data-adm-backdrop="cup-award">' +
      '<div class="adm-sheet" role="dialog" aria-label="Award Weekly Cup">' +
        '<div class="adm-sheet-head"><h3>Award ' + esc(p.weekLabel) + '</h3>' +
        '<button type="button" class="adm-btn-sm" data-adm="cup-award-cancel">Cancel</button></div>' +
        '<p class="adm-note" style="color:var(--text,#f5f2e9)">Review who gets a badge and game credit for <b>' + esc(p.cupName) + '</b> before confirming.</p>' +
        (p.totalCreditKobo > 0
          ? '<div class="adm-summary-box"><span class="adm-summary-label">Total game credit</span>' + fmtKobo(p.newCreditKobo) + ' playable credit (cannot be withdrawn).</div>'
          : '') +
        winnersHtml +
        exclHtml +
        '<div class="adm-row-actions">' +
          '<button type="button" class="adm-btn-sm" style="flex:1 1 120px" data-adm="cup-award-cancel">Cancel</button>' +
          '<button type="button" class="adm-btn-sm adm-btn-gold" style="flex:1 1 140px" data-adm="cup-award-go"' + (canConfirm ? '' : ' disabled') + '>' +
            (s.busy ? 'Awarding…' : 'Confirm &amp; award') +
          '</button>' +
        '</div>' +
      '</div></div>';
  }

  function renderCupUndoSheet() {
    const s = ui.cupUndoSheet;
    if (!s) return '';
    const p = s.preview;
    const rowsHtml = (p.items && p.items.length)
      ? p.items.map((it) => {
          const parts = [];
          if (it.willRemoveBadge) parts.push('Badge will be removed');
          else if (it.badgeKeptForOtherWeek) parts.push('Keeps badge from another week');
          else if (!it.hasBadgeNow) parts.push('Badge already removed');
          if (it.awardedKobo > 0) {
            parts.push('Take back ' + fmtKobo(it.reclaimKobo) + ' unspent');
            if (it.spentKobo > 0) parts.push(fmtKobo(it.spentKobo) + ' already spent (cannot be taken back)');
          } else {
            parts.push('No wallet credit given');
          }
          return '<div class="adm-row-card"><div class="adm-row-top">' +
            '<div><div class="adm-row-title">#' + esc(it.place) + ' ' + esc(it.name) + '</div>' +
            '<div class="adm-row-meta">' + esc(parts.join(' · ')) + '</div></div>' +
            (it.reclaimKobo > 0 ? '<span class="adm-pill adm-pill-danger">−' + fmtKobo(it.reclaimKobo) + '</span>' : '<span class="adm-pill adm-pill-muted">₦0</span>') +
          '</div></div>';
        }).join('')
      : '<div class="adm-empty">No player records in this award.</div>';

    return '<div class="adm-modal-backdrop" style="z-index:982" data-adm-backdrop="cup-undo">' +
      '<div class="adm-sheet" role="dialog" aria-label="Undo Weekly Cup award">' +
        '<div class="adm-sheet-head"><h3>Undo ' + esc(p.weekLabel) + '</h3>' +
        '<button type="button" class="adm-btn-sm" data-adm="cup-undo-cancel">Cancel</button></div>' +
        '<p class="adm-note" style="color:var(--text,#f5f2e9)">This removes the Weekly Cup badges for this week and takes back only unspent game credit.</p>' +
        (p.totalSpentKobo > 0
          ? '<div class="adm-warn-box"><b>' + fmtKobo(p.totalSpentKobo) + '</b> was already spent by players and cannot be taken back. <b>' + fmtKobo(p.totalReclaimKobo) + '</b> unspent credit will be taken back.</div>'
          : '') +
        rowsHtml +
        '<div class="adm-field"><label for="adm-cup-undo-reason">Reason (required)</label>' +
          '<input id="adm-cup-undo-reason" class="adm-input" value="' + esc(s.reason || '') + '" placeholder="Why are you undoing this award?" maxlength="200">' +
        '</div>' +
        '<div class="adm-row-actions">' +
          '<button type="button" class="adm-btn-sm" style="flex:1 1 120px" data-adm="cup-undo-cancel">Cancel</button>' +
          '<button type="button" class="adm-btn-sm adm-btn-danger" style="flex:1 1 140px" data-adm="cup-undo-go"' + (s.busy ? ' disabled' : '') + '>' +
            (s.busy ? 'Undoing…' : 'Undo award') +
          '</button>' +
        '</div>' +
      '</div></div>';
  }

  function paint() {
    const root = document.getElementById('app');
    if (!root || location.pathname !== '/admin') return;
    if (!ui.unlocked) {
      // Never repaint under the owner's thumbs: a background paint while
      // the code box is focused drops focus and the keyboard on iOS.
      const active = document.activeElement;
      if (active && active.id === 'adm-totp-code' && !ui.lockBusy && ui.lockCode.length < 6) return;
      root.innerHTML = renderUnlock();
      return;
    }
    const tabBar = '<div class="adm-tabs" role="tablist">' +
      TABS.map((t) => '<button type="button" role="tab" class="adm-tab' + (ui.tab === t.id ? ' active' : '') + '" data-adm="tab" data-tab="' + t.id + '">' + esc(t.label) + '</button>').join('') +
      '</div>';

    let body = '';
    if (ui.tab === 'dashboard') body = renderDashboard();
    else if (ui.tab === 'cup') body = renderCup();
    else if (ui.tab === 'players') body = renderPlayers();
    else if (ui.tab === 'withdrawals') body = renderWithdrawals();
    else if (ui.tab === 'tables') body = renderTables();
    else if (ui.tab === 'gifts') body = renderGifts();
    else if (ui.tab === 'settings') body = renderSettings();
    else if (ui.tab === 'banners' && window.WhotAdminBanners) body = window.WhotAdminBanners.render();
    else if (ui.tab === 'audit') body = renderAudit();

    root.innerHTML = '<div class="adm-wrap">' +
      '<div class="adm-header">' +
        '<h1 class="adm-title">Whot Desk</h1>' +
        '<div class="adm-head-actions">' +
          '<button type="button" class="adm-btn-sm" data-adm="refresh">Refresh</button>' +
          (ui.totpStatus && ui.totpStatus.enrolled ? '<button type="button" class="adm-btn-sm" data-adm="reset-totp-ask">Reset Authenticator</button>' : '') +
          '<button type="button" class="adm-btn-sm adm-btn-danger" data-adm="lock">Lock</button>' +
        '</div>' +
      '</div>' +
      tabBar +
      (ui.flash && ui.confirm ? '<div class="adm-banner ' + (ui.flash.ok ? 'adm-banner-ok' : 'adm-banner-err') + '">' + esc(ui.flash.text) + '</div>' : '') +
      body +
      '<p class="footer-note" style="margin-top:14px"><a href="/" data-action="go-home">Back to Whot</a></p>' +
    '</div>' +
    renderPlayerSheet() +
    renderRoomSheet() +
    renderCupAwardSheet() +
    renderCupUndoSheet() +
    renderConfirmSheet() +
    renderPsConfirmSheet() +
    renderResetSheet() +
    renderRecoveryCodes() +
    toastHtml();
    if (ui.tab === 'banners' && window.WhotAdminBanners) window.WhotAdminBanners.afterPaint();
  }

  async function submitTotp() {
    if (ui.lockBusy || ui.unlocked) return;
    const code = String(ui.lockCode || '').replace(/\D/g, '').slice(0, 6);
    if (code.length !== 6) {
      ui.lockNote = { ok: false, text: 'Enter the 6-digit code from your Authenticator app.' };
      paint();
      return;
    }
    ui.lockBusy = true;
    ui.lockNote = { ok: true, text: 'Checking code...' };
    paint();
    try {
      await req('POST', '/api/admin/totp/login', { code });
      ui.lockNote = { ok: true, text: 'Welcome back.' };
      ui.unlocked = true;
      await loadTabData(ui.tab);
      if (!ui.unlocked) {
        ui.lockCode = '';
        ui.lockNote = { ok: false, text: 'Code worked, but this phone did not keep the sign-in. Open whot.kolopoly.fun/admin direct and try the next code.' };
        paint();
      }
    } catch (e) {
      ui.lockCode = '';
      ui.lockNote = { ok: false, text: (e && e.message) || 'That code did not work. Try the next code.' };
      paint();
      const inp = document.getElementById('adm-totp-code');
      if (inp) inp.focus();
    } finally {
      ui.lockBusy = false;
      if (!ui.unlocked) paint();
    }
  }

  /* ---------------- Event delegation ---------------- */

  function bindEvents() {
    if (ui.bound) return;
    ui.bound = true;

    let searchTimer = null;
    document.addEventListener('input', (ev) => {
      if (location.pathname !== '/admin') return;
      const t = ev.target;
      if (!t) return;
      if (ui.tab === 'banners' && window.WhotAdminBanners && window.WhotAdminBanners.handleInput(ev)) return;
      if (t.id === 'adm-totp-code') {
        ui.lockCode = String(t.value || '').replace(/\D/g, '').slice(0, 6);
        if (t.value !== ui.lockCode) t.value = ui.lockCode;
        if (ui.lockCode.length === 6) submitTotp();
      } else if (t.id === 'adm-player-q') {
        ui.playerQ = t.value;
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => loadTabData('players'), 220);
      } else if (t.id === 'adm-gift-q') {
        ui.giftQ = t.value;
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => loadTabData('gifts'), 220);
      } else if (t.id === 'adm-audit-q') {
        ui.auditQ = t.value;
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => loadTabData('audit'), 220);
      } else if (t.hasAttribute && t.hasAttribute('data-ps-otp')) {
        ui.psOtp[t.getAttribute('data-ps-otp')] = t.value;
      } else if (t.id === 'adm-cup-undo-reason' && ui.cupUndoSheet) {
        ui.cupUndoSheet.reason = t.value;
      } else if (ui.cupForm && (t.id === 'cup-name' || t.id === 'cup-min-games' || t.id === 'cup-places' || t.id === 'cup-p1' || t.id === 'cup-p2' || t.id === 'cup-p3')) {
        if (t.id === 'cup-name') ui.cupForm.name = t.value;
        else if (t.id === 'cup-min-games') ui.cupForm.minGames = Number(t.value) || 1;
        else if (t.id === 'cup-places') ui.cupForm.placesShown = Number(t.value) || 10;
        else if (t.id === 'cup-p1') ui.cupForm.p1Naira = Number(t.value) || 0;
        else if (t.id === 'cup-p2') ui.cupForm.p2Naira = Number(t.value) || 0;
        else if (t.id === 'cup-p3') ui.cupForm.p3Naira = Number(t.value) || 0;
        const sumEl = document.getElementById('cup-live-summary-text');
        if (sumEl) sumEl.textContent = cupSummaryText(ui.cupForm);
      } else if (t.id === 'adm-confirm-reason' && ui.confirm) {
        ui.confirm.reasonValue = t.value;
      } else if (t.id === 'adm-confirm-code' && ui.confirm) {
        ui.confirm.codeValue = t.value;
      } else if (t.id === 'adm-w-amt') {
        ui.walletForm.amountNaira = t.value;
      } else if (t.id === 'adm-w-reason') {
        ui.walletForm.reason = t.value;
      } else if (t.id === 'adm-qm-new-stake' && ui.qmForm) {
        ui.qmForm.newStake = t.value;
      } else if (t.id === 'adm-new-emoji' && ui.teaseForm) {
        ui.teaseForm.newEmoji = t.value;
      } else if (t.id === 'adm-music-url') {
        ui.musicUrl = t.value;
      } else if (t.id === 'adm-music-volume') {
        const v = document.getElementById('adm-music-volume-val'); if (v) v.textContent = t.value + '%';
      } else if (t.id === 'adm-new-preset' && ui.teaseForm) {
        ui.teaseForm.newPreset = t.value;
      } else if (t.hasAttribute('data-adm-tease-idx') && ui.teaseForm) {
        const idx = Number(t.getAttribute('data-adm-tease-idx'));
        if (idx >= 0 && idx < ui.teaseForm.presets.length) ui.teaseForm.presets[idx] = t.value;
      }
    });

    document.addEventListener('keydown', (ev) => {
      if (location.pathname !== '/admin' || ev.key !== 'Enter' || !ev.target) return;
      const map = { 'adm-totp-code': 'totp-verify', 'adm-key-input': 'unlock-key', 'adm-rec-code': 'recovery-verify', 'adm-setup-code': 'setup-confirm', 'adm-reset-code': 'reset-confirm', 'adm-music-url': 'music-use' };
      const a = map[ev.target.id];
      if (!a) return;
      const b = document.querySelector('[data-adm="' + a + '"]');
      if (b) { ev.preventDefault(); b.click(); }
    });

    document.addEventListener('change', async (ev) => {
      if (location.pathname !== '/admin') return;
      const t = ev.target;
      if (!t) return;
      if (ui.tab === 'banners' && window.WhotAdminBanners && await window.WhotAdminBanners.handleChange(ev)) return;
      if (t.id === 'adm-music-file') {
        const file = t.files && t.files[0];
        if (!file) return;
        stopMusicPreview();
        try {
          const res = await fetch('/api/admin/music/upload', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'Content-Type': file.type || 'application/octet-stream', 'x-file-name': encodeURIComponent(file.name) },
            body: file
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || data.ok === false) throw new Error(data.message || 'That track could not be used.');
          ui.music = data;
          setFlash(true, 'Track is live. Players crossfade to it.');
        } catch (e) { setFlash(false, e.message || 'That track could not be used.'); }
        return;
      }
      if (t.id === 'adm-music-volume') {
        try {
          await musicPost('/api/admin/music/volume', { volume: Number(t.value) });
          setFlash(true, 'Music volume set to ' + Number(t.value) + '%.');
        } catch (e) { setFlash(false, e.message || 'Volume could not be changed.'); }
        return;
      }
      if (ui.cupForm && (t.id === 'cup-enabled' || t.id === 'cup-window' || t.id === 'cup-qual' || t.id === 'cup-badges' || t.id === 'cup-rw-enabled' || t.id === 'cup-auto-award')) {
        if (t.id === 'cup-enabled') ui.cupForm.enabled = !!t.checked;
        else if (t.id === 'cup-window') ui.cupForm.startDay = Number(t.value);
        else if (t.id === 'cup-qual') ui.cupForm.qualifyingGames = t.value;
        else if (t.id === 'cup-badges') ui.cupForm.badgePlaces = Number(t.value);
        else if (t.id === 'cup-rw-enabled') ui.cupForm.rewardsEnabled = !!t.checked;
        else if (t.id === 'cup-auto-award') ui.cupForm.autoAward = !!t.checked;
        const sumEl = document.getElementById('cup-live-summary-text');
        if (sumEl) sumEl.textContent = cupSummaryText(ui.cupForm);
        return;
      }
      if (t.id === 'adm-w-dir') ui.walletForm.direction = t.value;
      else if (t.id === 'adm-w-bucket') ui.walletForm.bucket = t.value;
    });

    document.addEventListener('click', async (ev) => {
      if (location.pathname !== '/admin') return;
      if (ui.tab === 'banners' && window.WhotAdminBanners && await window.WhotAdminBanners.handleClick(ev)) return;
      const el = ev.target.closest('[data-adm]');
      if (!el) return;
      const act = el.getAttribute('data-adm');
      ui.flash = null;

      try {
        if (act === 'unlock-key') {
          const inp = document.getElementById('adm-key-input');
          await req('POST', '/api/admin/unlock', { token: inp ? inp.value : '' });
          ui.unlocked = true;
          await loadTabData(ui.tab);
          return;
        }
        if (act === 'totp-verify') {
          const inp = document.getElementById('adm-totp-code');
          if (inp) ui.lockCode = String(inp.value || '').replace(/\D/g, '').slice(0, 6);
          await submitTotp();
          return;
        }
        if (act === 'music-preview') {
          if (ui.musicPreview) { stopMusicPreview(); paint(); return; }
          const m = ui.music;
          if (m && m.custom && m.url) {
            previewAudio = new Audio(m.url);
            previewAudio.loop = true;
            previewAudio.volume = ((m.volume == null ? 60 : m.volume) / 100) * 0.5;
            try { await previewAudio.play(); } catch (e) { previewAudio = null; setFlash(false, 'Could not play the preview.'); return; }
          }
          ui.musicPreview = true;
          setFlash(true, m && m.custom ? 'Playing preview.' : 'Players hear the built-in lounge music. Set a custom track to preview it here.');
          return;
        }
        if (act === 'music-use') {
          const url = (ui.musicUrl || '').trim();
          if (!/^https?:\/\//i.test(url)) { setFlash(false, 'Paste a full audio link starting with https://'); return; }
          stopMusicPreview();
          await musicPost('/api/admin/music/url', { url });
          ui.musicUrl = '';
          setFlash(true, 'Track is live. Players crossfade to it.');
          return;
        }
        if (act === 'music-reset') {
          stopMusicPreview();
          await musicPost('/api/admin/music/reset', {});
          setFlash(true, 'Back to the built-in lounge music.');
          return;
        }
        if (act === 'toast-close') { ui.flash = null; paint(); return; }
        if (act === 'totp-retry') { ui.lockNote = null; paint(); await checkTotpStatus(); if (ui.totpStatus) ui.lockNote = null; paint(); return; }
        if (act === 'lock-mode') { ui.lockMode = el.getAttribute('data-val') || 'totp'; if (ui.lockMode !== 'setup-qr') ui.setup = null; paint(); return; }
        if (act === 'recovery-verify') {
          const inp = document.getElementById('adm-rec-code');
          await req('POST', '/api/admin/totp/recovery', { code: (inp ? inp.value : '').trim() });
          ui.lockMode = 'totp';
          ui.unlocked = true;
          await loadTabData(ui.tab);
          setFlash(true, 'Desk unlocked with a recovery code.');
          return;
        }
        if (act === 'setup-start') {
          const inp = document.getElementById('adm-key-input');
          const out = await req('POST', '/api/admin/totp/setup', { token: inp ? inp.value : '' });
          ui.setup = { secret: out.secret, setupId: out.setupId, qr: out.qr };
          ui.lockMode = 'setup-qr';
          paint();
          return;
        }
        if (act === 'setup-confirm') {
          const inp = document.getElementById('adm-setup-code');
          const out = await req('POST', '/api/admin/totp/confirm', { code: (inp ? inp.value : '').trim(), setupId: ui.setup && ui.setup.setupId });
          ui.setup = null;
          ui.lockMode = 'totp';
          ui.recoveryCodes = out.recovery || [];
          await checkTotpStatus();
          ui.unlocked = true;
          await loadTabData(ui.tab);
          setFlash(true, 'Authenticator is set up. Desk unlocked.');
          return;
        }
        if (act === 'recovery-done') {
          ui.recoveryCodes = null;
          paint();
          return;
        }
        if (act === 'reset-totp-ask') {
          openConfirm({
            title: 'Reset Authenticator',
            body: 'Enter the current 6-digit Authenticator code to get a new QR code.',
            confirmLabel: 'Continue',
            danger: false,
            requireCode: true,
            onConfirm: async (code) => {
              const out = await req('POST', '/api/admin/totp/reset', { code });
              ui.resetSetup = { secret: out.secret, setupId: out.setupId, qr: out.qr };
              paint();
            }
          });
          return;
        }
        if (act === 'reset-confirm') {
          const inp = document.getElementById('adm-reset-code');
          const out = await req('POST', '/api/admin/totp/confirm', { code: (inp ? inp.value : '').trim(), setupId: ui.resetSetup && ui.resetSetup.setupId });
          ui.resetSetup = null;
          ui.recoveryCodes = out.recovery || [];
          await checkTotpStatus();
          try { await req('GET', '/api/admin/dashboard'); ui.unlocked = true; } catch (e) { ui.unlocked = false; }
          paint();
          setFlash(true, ui.unlocked ? 'New Authenticator saved.' : 'New Authenticator saved. Unlock with the new code.');
          return;
        }
        if (act === 'reset-cancel') { ui.resetSetup = null; paint(); return; }
        if (act === 'lock') {
          await req('POST', '/api/admin/lock', {});
          ui.unlocked = false;
          ui.selectedPlayer = null;
          ui.selectedRoom = null;
          ui.confirm = null;
          await checkTotpStatus();
          paint();
          return;
        }
        if (act === 'refresh') { await loadTabData(ui.tab); if (ui.unlocked) setFlash(true, 'Refreshed.'); return; }
        if (act === 'tab') {
          ui.tab = el.getAttribute('data-tab') || 'dashboard';
          await loadTabData(ui.tab);
          return;
        }

        // Cup
        if (act === 'cup-save') {
          const payload = {
            enabled: !!document.getElementById('cup-enabled').checked,
            name: document.getElementById('cup-name').value.trim(),
            window: { startDay: Number(document.getElementById('cup-window').value) },
            placesShown: Number(document.getElementById('cup-places').value),
            qualifyingGames: document.getElementById('cup-qual').value,
            minGames: Number(document.getElementById('cup-min-games').value),
            badgePlaces: Number(document.getElementById('cup-badges').value),
            autoAward: !!document.getElementById('cup-auto-award').checked,
            rewards: {
              enabled: !!document.getElementById('cup-rw-enabled').checked,
              place1Kobo: Math.round(Number(document.getElementById('cup-p1').value || 0)) * 100,
              place2Kobo: Math.round(Number(document.getElementById('cup-p2').value || 0)) * 100,
              place3Kobo: Math.round(Number(document.getElementById('cup-p3').value || 0)) * 100
            }
          };
          await req('PUT', '/api/admin/cup', payload);
          await loadTabData('cup');
          setFlash(true, 'Weekly Cup settings saved.');
          return;
        }
        if (act === 'cup-award-preview') {
          const wk = el.getAttribute('data-week');
          const preview = await req('GET', '/api/admin/cup/preview?weekKey=' + encodeURIComponent(wk));
          ui.cupAwardSheet = { weekKey: wk, preview, busy: false };
          paint();
          return;
        }
        if (act === 'cup-award-cancel') {
          ui.cupAwardSheet = null;
          paint();
          return;
        }
        if (act === 'cup-award-go' && ui.cupAwardSheet) {
          const wk = ui.cupAwardSheet.weekKey;
          ui.cupAwardSheet.busy = true;
          paint();
          try {
            const out = await req('POST', '/api/admin/cup/award', { weekKey: wk });
            ui.cupAwardSheet = null;
            await loadTabData('cup');
            setFlash(true, 'Awarded ' + (out.winner.weekLabel || wk) + ' to ' + out.winner.name + '.');
          } catch (err) {
            if (ui.cupAwardSheet) ui.cupAwardSheet.busy = false;
            throw err;
          }
          return;
        }
        if (act === 'cup-undo-preview') {
          const wk = el.getAttribute('data-week');
          const preview = await req('GET', '/api/admin/cup/undo-preview?weekKey=' + encodeURIComponent(wk));
          ui.cupUndoSheet = { weekKey: wk, preview, reason: '', busy: false };
          paint();
          return;
        }
        if (act === 'cup-undo-cancel') {
          ui.cupUndoSheet = null;
          paint();
          return;
        }
        if (act === 'cup-undo-go' && ui.cupUndoSheet) {
          const wk = ui.cupUndoSheet.weekKey;
          const reason = (ui.cupUndoSheet.reason || '').trim();
          if (reason.length < 2) {
            setFlash(false, 'Enter a short reason before undoing.');
            return;
          }
          ui.cupUndoSheet.busy = true;
          paint();
          try {
            const out = await req('POST', '/api/admin/cup/undo', { weekKey: wk, reason });
            ui.cupUndoSheet = null;
            await loadTabData('cup');
            const msg = 'Undid ' + (out.weekLabel || wk) + ': removed ' + out.badgesRemoved + ' badge(s) and took back ' + fmtKobo(out.totalReclaimedKobo) +
              (out.totalUnrecoverableKobo > 0 ? ' (' + fmtKobo(out.totalUnrecoverableKobo) + ' already spent).' : '.');
            setFlash(true, msg);
          } catch (err) {
            if (ui.cupUndoSheet) ui.cupUndoSheet.busy = false;
            throw err;
          }
          return;
        }
        if (act === 'cup-revoke-ask') {
          const id = el.getAttribute('data-id');
          const name = el.getAttribute('data-name');
          openConfirm({
            title: 'Revoke Weekly Cup Badge',
            body: 'Remove the Weekly Cup badge from ' + name + '?',
            requireReason: true,
            confirmLabel: 'Revoke badge',
            danger: true,
            onConfirm: async (reason) => {
              await req('POST', '/api/admin/cup/revoke-badge', { accountId: id, reason });
              await loadTabData('cup');
              setFlash(true, 'Badge revoked from ' + name + '.');
            }
          });
          return;
        }

        // Players
        if (act === 'player-filter') { ui.playerFilter = el.getAttribute('data-val'); await loadTabData('players'); return; }
        if (act === 'player-open') { await openPlayerDetail(el.getAttribute('data-id')); return; }
        if (act === 'close-player') { ui.selectedPlayer = null; paint(); return; }
        if (act === 'player-rename' && ui.selectedPlayer) {
          const name = (document.getElementById('adm-rename-input') || {}).value || '';
          await req('PATCH', '/api/admin/players/' + encodeURIComponent(ui.selectedPlayer.accountId), { action: 'rename', name });
          await openPlayerDetail(ui.selectedPlayer.accountId);
          await loadTabData('players');
          setFlash(true, 'Display name updated.');
          return;
        }
        if (act === 'player-reset-name' && ui.selectedPlayer) {
          await req('PATCH', '/api/admin/players/' + encodeURIComponent(ui.selectedPlayer.accountId), { action: 'reset-name' });
          await openPlayerDetail(ui.selectedPlayer.accountId);
          await loadTabData('players');
          setFlash(true, 'Display name reset.');
          return;
        }
        if (act === 'player-ban-ask' && ui.selectedPlayer) {
          const p = ui.selectedPlayer;
          openConfirm({
            title: 'Ban ' + p.name,
            body: 'Banned players cannot create tables, join tables, or withdraw.',
            requireReason: true,
            confirmLabel: 'Ban player',
            danger: true,
            onConfirm: async (reason) => {
              await req('PATCH', '/api/admin/players/' + encodeURIComponent(p.accountId), { action: 'ban', reason });
              await openPlayerDetail(p.accountId);
              await loadTabData('players');
              setFlash(true, p.name + ' has been banned.');
            }
          });
          return;
        }
        if (act === 'player-unban' && ui.selectedPlayer) {
          const p = ui.selectedPlayer;
          await req('PATCH', '/api/admin/players/' + encodeURIComponent(p.accountId), { action: 'unban' });
          await openPlayerDetail(p.accountId);
          await loadTabData('players');
          setFlash(true, p.name + ' unbanned.');
          return;
        }
        if (act === 'wallet-adjust-ask' && ui.selectedPlayer) {
          const p = ui.selectedPlayer;
          const wf = ui.walletForm;
          const nairaAmt = Number(wf.amountNaira);
          if (!Number.isInteger(nairaAmt) || nairaAmt < 1) {
            setFlash(false, 'Enter a whole Naira amount (at least ₦1).'); return;
          }
          if (!wf.reason || wf.reason.trim().length < 3) {
            setFlash(false, 'Enter a reason (at least 3 characters).'); return;
          }
          const amountKobo = nairaAmt * 100;
          openConfirm({
            title: 'Confirm Wallet ' + (wf.direction === 'credit' ? 'Credit' : 'Debit'),
            body: (wf.direction === 'credit' ? 'Credit +' : 'Debit −') + fmtNaira(nairaAmt) + ' (' + wf.bucket + ') on ' + p.name + '. Reason: "' + wf.reason.trim() + '". This appends a permanent ledger entry.',
            confirmLabel: wf.direction === 'credit' ? 'Apply credit' : 'Apply debit',
            danger: wf.direction === 'debit',
            onConfirm: async () => {
              await req('POST', '/api/admin/wallet/adjust', {
                accountId: p.accountId,
                direction: wf.direction,
                bucket: wf.bucket,
                amountKobo,
                reason: wf.reason.trim()
              });
              await openPlayerDetail(p.accountId);
              await loadTabData('players');
              setFlash(true, 'Wallet adjustment recorded in ledger.');
            }
          });
          return;
        }

        // Paystack payouts
        if (act === 'ps-balance-refresh') {
          await loadTabData(ui.tab);
          const b = ui.psBalance;
          if (b && b.ok) setFlash(true, 'Paystack balance: ' + fmtKobo(b.balanceKobo) + '.');
          else setFlash(false, (b && b.message) || 'Could not read the Paystack balance.');
          return;
        }
        if (act === 'ps-send-ask') {
          const id = el.getAttribute('data-id');
          try {
            const out = await req('POST', '/api/admin/withdrawals/' + encodeURIComponent(id) + '/paystack/preview', {});
            ui.psConfirm = { id, preview: out.preview, balance: out.balance, sending: false };
            paint();
          } catch (e) {
            await loadTabData('withdrawals');
            setFlash(false, e.message || 'Could not check this bank account.');
          }
          return;
        }
        if (act === 'ps-cancel') { if (ui.psConfirm && ui.psConfirm.sending) return; ui.psConfirm = null; paint(); return; }
        if (act === 'ps-send-go' && ui.psConfirm) {
          const c = ui.psConfirm;
          if (c.sending) return;
          c.sending = true;
          paint();
          let ok = false; let msg = '';
          try {
            const out = await req('POST', '/api/admin/withdrawals/' + encodeURIComponent(c.id) + '/paystack/send', {});
            ok = true; msg = out.message || 'Sent to Paystack.';
          } catch (e) {
            msg = e.message || 'Paystack send failed.';
          }
          ui.psConfirm = null;
          await loadTabData('withdrawals');
          setFlash(ok, msg);
          return;
        }
        if (act === 'ps-check') {
          const id = el.getAttribute('data-id');
          try {
            const out = await req('POST', '/api/admin/withdrawals/' + encodeURIComponent(id) + '/paystack/check', {});
            await loadTabData('withdrawals');
            setFlash(true, out.message || 'Status checked.');
          } catch (e) {
            await loadTabData('withdrawals');
            setFlash(false, e.message || 'Could not check status.');
          }
          return;
        }
        if (act === 'ps-otp') {
          const id = el.getAttribute('data-id');
          const inp = document.getElementById('adm-ps-otp-' + id);
          const otp = ((inp ? inp.value : ui.psOtp[id]) || '').trim();
          if (!/^[0-9]{4,8}$/.test(otp)) { setFlash(false, 'Enter the OTP Paystack sent.'); return; }
          try {
            const out = await req('POST', '/api/admin/withdrawals/' + encodeURIComponent(id) + '/paystack/otp', { otp });
            delete ui.psOtp[id];
            await loadTabData('withdrawals');
            setFlash(true, out.message || 'OTP accepted.');
          } catch (e) {
            setFlash(false, e.message || 'OTP was not accepted.');
          }
          return;
        }
        if (act === 'ps-resend-otp') {
          const id = el.getAttribute('data-id');
          try {
            const out = await req('POST', '/api/admin/withdrawals/' + encodeURIComponent(id) + '/paystack/resend-otp', {});
            setFlash(true, out.message || 'Paystack sent a new OTP.');
          } catch (e) {
            setFlash(false, e.message || 'Could not resend the OTP.');
          }
          return;
        }

        // Withdrawals
        if (act === 'wd-filter') { ui.wdFilter = el.getAttribute('data-val'); await loadTabData('withdrawals'); return; }
        if (act === 'wd-processing') {
          await req('POST', '/api/admin/withdrawals/' + encodeURIComponent(el.getAttribute('data-id')) + '/status', { status: 'processing' });
          await loadTabData('withdrawals');
          setFlash(true, 'Marked as Processing.');
          return;
        }
        if (act === 'wd-paid-ask') {
          const id = el.getAttribute('data-id');
          const label = el.getAttribute('data-label');
          openConfirm({
            title: 'Mark Withdrawal Paid',
            body: 'Confirm bank payout sent for ' + label + '?',
            confirmLabel: 'Mark Paid',
            danger: false,
            onConfirm: async () => {
              await req('POST', '/api/admin/withdrawals/' + encodeURIComponent(id) + '/status', { status: 'paid' });
              await loadTabData('withdrawals');
              setFlash(true, 'Marked Paid.');
            }
          });
          return;
        }
        if (act === 'wd-return-ask') {
          const id = el.getAttribute('data-id');
          const label = el.getAttribute('data-label');
          openConfirm({
            title: 'Return Withdrawal to Wallet',
            body: 'Return ' + label + ' back to the player\'s withdrawable winnings balance?',
            requireReason: true,
            confirmLabel: 'Return to wallet',
            danger: true,
            onConfirm: async (reason) => {
              await req('POST', '/api/admin/withdrawals/' + encodeURIComponent(id) + '/status', { status: 'returned', reason });
              await loadTabData('withdrawals');
              setFlash(true, 'Withdrawal returned to winnings.');
            }
          });
          return;
        }
        if (act === 'refund-choice') {
          const id = el.getAttribute('data-id');
          const choice = el.getAttribute('data-choice');
          const out = await req('POST', '/api/admin/payouts/refund-choice', { id, choice });
          await loadTabData('withdrawals');
          setFlash(true, out.message || 'Refund processed.');
          return;
        }

        // Tables
        if (act === 'room-filter') { ui.roomFilter = el.getAttribute('data-val'); await loadTabData('tables'); return; }
        if (act === 'room-open') { await openRoomDetail(el.getAttribute('data-code')); return; }
        if (act === 'close-room') { ui.selectedRoom = null; paint(); return; }
        if (act === 'close-stale-free') {
          const out = await req('POST', '/api/admin/rooms/close-stale-free', {});
          await loadTabData(ui.tab);
          setFlash(true, out.message || 'Checked stale free tables.');
          return;
        }
        if (act === 'room-cancel-ask') {
          const code = el.getAttribute('data-code');
          const stake = Number(el.getAttribute('data-stake') || 0);
          openConfirm({
            title: 'Cancel Table ' + code,
            body: stake > 0
              ? 'Cancel staked table ' + code + ' and refund all paid stakes through the refund queue / wallet?'
              : 'Cancel free table ' + code + '?',
            requireReason: true,
            confirmLabel: 'Cancel table',
            danger: true,
            onConfirm: async (reason) => {
              const out = await req('POST', '/api/admin/rooms/' + encodeURIComponent(code) + '/cancel', { reason });
              await loadTabData('tables');
              setFlash(true, out.message || 'Table cancelled.');
            }
          });
          return;
        }

        // Gifts
        if (act === 'gift-filter') { ui.giftFilter = el.getAttribute('data-val'); await loadTabData('gifts'); return; }
        if (act === 'gift-rev-ask') {
          const key = el.getAttribute('data-key');
          const label = el.getAttribute('data-label');
          openConfirm({
            title: 'Reverse Unspent Gift',
            body: 'Reverse ' + label + ' back to the sender? Only works if the recipient has not spent it.',
            requireReason: true,
            confirmLabel: 'Reverse gift',
            danger: true,
            onConfirm: async (reason) => {
              await req('POST', '/api/admin/gifts/' + encodeURIComponent(key) + '/reverse', { reason });
              await loadTabData('gifts');
              setFlash(true, 'Gift reversed.');
            }
          });
          return;
        }

  // Settings — Quick Match & Teases
        if (act === 'qm-rm-stake' && ui.qmForm) {
          const v = Number(el.getAttribute('data-val'));
          if (ui.qmForm.stakes.length <= 1) { setFlash(false, 'Keep at least one stake.'); return; }
          ui.qmForm.stakes = ui.qmForm.stakes.filter((x) => x !== v);
          setFlash(true, 'Stake removed from the list. Tap Save Quick Match settings to apply.'); return;
        }
        if (act === 'qm-add-stake' && ui.qmForm) {
          const v = Number(ui.qmForm.newStake);
          if (!Number.isInteger(v) || (v !== 0 && (v < 100 || v > 50000))) {
            setFlash(false, 'Enter 0 (Free) or ₦100–₦50,000.'); return;
          }
          if (!ui.qmForm.stakes.includes(v)) ui.qmForm.stakes.push(v);
          ui.qmForm.stakes.sort((a, b) => a - b);
          ui.qmForm.newStake = '';
          setFlash(true, 'Stake added to the list. Tap Save Quick Match settings to apply.'); return;
        }
        if (act === 'qm-toggle-count' && ui.qmForm) {
          const v = Number(el.getAttribute('data-val'));
          if (ui.qmForm.playerCounts.includes(v)) {
            if (ui.qmForm.playerCounts.length <= 1) { setFlash(false, 'Keep at least one player count.'); return; }
            ui.qmForm.playerCounts = ui.qmForm.playerCounts.filter((x) => x !== v);
          } else {
            ui.qmForm.playerCounts.push(v);
            ui.qmForm.playerCounts.sort((a, b) => a - b);
          }
          setFlash(true, 'Player counts changed. Tap Save Quick Match settings to apply.'); return;
        }
        if (act === 'qm-save' && ui.qmForm) {
          await req('PUT', '/api/admin/settings/quick-match', {
            stakes: ui.qmForm.stakes,
            playerCounts: ui.qmForm.playerCounts
          });
          setFlash(true, 'Quick Match settings saved.');
          return;
        }
        if (act === 'emoji-del' && ui.teaseForm) {
          const i = Number(el.getAttribute('data-i'));
          if (ui.teaseForm.emojis.length <= 1) { setFlash(false, 'Keep at least one emoji.'); return; }
          ui.teaseForm.emojis.splice(i, 1);
          paint(); return;
        }
        if (act === 'emoji-add' && ui.teaseForm) {
          const s = (ui.teaseForm.newEmoji || '').trim();
          if (!s || s.length > 8) { setFlash(false, 'Enter a valid emoji.'); return; }
          if (ui.teaseForm.emojis.includes(s)) { setFlash(false, 'That emoji is already in the list.'); return; }
          ui.teaseForm.emojis.push(s);
          ui.teaseForm.newEmoji = '';
          paint(); return;
        }
        if (act === 'tease-up' && ui.teaseForm) {
          const i = Number(el.getAttribute('data-i'));
          if (i > 0) { const tmp = ui.teaseForm.presets[i - 1]; ui.teaseForm.presets[i - 1] = ui.teaseForm.presets[i]; ui.teaseForm.presets[i] = tmp; }
          paint(); return;
        }
        if (act === 'tease-down' && ui.teaseForm) {
          const i = Number(el.getAttribute('data-i'));
          if (i < ui.teaseForm.presets.length - 1) { const tmp = ui.teaseForm.presets[i + 1]; ui.teaseForm.presets[i + 1] = ui.teaseForm.presets[i]; ui.teaseForm.presets[i] = tmp; }
          paint(); return;
        }
        if (act === 'tease-del' && ui.teaseForm) {
          const i = Number(el.getAttribute('data-i'));
          if (ui.teaseForm.presets.length <= 1) { setFlash(false, 'Keep at least one tease line.'); return; }
          ui.teaseForm.presets.splice(i, 1);
          paint(); return;
        }
        if (act === 'tease-add' && ui.teaseForm) {
          const s = (ui.teaseForm.newPreset || '').trim();
          if (s.length < 2) { setFlash(false, 'Tease line must be at least 2 characters.'); return; }
          if (ui.teaseForm.presets.includes(s)) { setFlash(false, 'That tease line is already in the list.'); return; }
          ui.teaseForm.presets.push(s);
          ui.teaseForm.newPreset = '';
          paint(); return;
        }
        if (act === 'tease-save' && ui.teaseForm) {
          await req('PUT', '/api/admin/settings/teases', {
            presets: ui.teaseForm.presets,
            emojis: ui.teaseForm.emojis
          });
          setFlash(true, 'Tease presets and emojis saved.');
          return;
        }

        // Confirm sheet
        if (act === 'confirm-cancel') { ui.confirm = null; paint(); return; }
        if (act === 'confirm-go' && ui.confirm) {
          const c = ui.confirm;
          const reason = (c.reasonValue || '').trim();
          if (c.requireReason && reason.length < 3) {
            setFlash(false, 'Enter a reason (at least 3 characters).');
            return;
          }
          const codeVal = (c.codeValue || '').trim();
          if (c.requireCode && !/^[0-9]{6}$/.test(codeVal)) {
            setFlash(false, 'Enter the 6-digit Authenticator code.');
            return;
          }
          ui.confirm = null;
          paint();
          await c.onConfirm(c.requireCode ? codeVal : reason);
          return;
        }
      } catch (e) {
        setFlash(false, e.message || 'Action failed.');
      }
    });
  }

  function render(ctx) {
    appCtx = ctx || appCtx;
    bindEvents();
    if (!ui.unlocked && !ui.checking) {
      ui.checking = true;
      loadTabData(ui.tab).finally(() => { ui.checking = false; });
    }
    paint();
  }

  window.WhotAdmin = { render, loadTabData, ui };
})();
