'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const FULL_DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DEFAULT_TEASE_PRESETS = [
  'The Market is about to humble you 😂',
  'Pick two, no hard feelings',
  'Are your cards scared of mine?',
  'Last card! Catch me if you can',
  'It is over for you, just watch',
  'Is that really how you want to lose?',
  'Hold on, let me finish this',
  'General Market has arrived',
  'Check up! No way out',
  'Are you playing or just praying?',
  'That move just sealed your fate',
  'Your turn, clock is ticking',
  'Bringing the heat now 🌶️',
  'Your luck just ran out',
  'Whot! Calling the next shape',
  'Suspension for you, take a breather',
  'Pick three and enjoy the view',
  'I run this table 👑',
  'You have not seen anything yet',
  'Good game, better luck next round'
];
const DEFAULT_TEASE_EMOJIS = ['😂', '🔥', '👀', '😤', '👏'];
const DEFAULT_QM_STAKES = [0, 100, 200, 500, 1000, 2000, 5000];
const DEFAULT_QM_COUNTS = [2, 4];

const MAX_WALLET_ADJUST_KOBO = 50000000; // ₦500,000
const MIN_WALLET_ADJUST_KOBO = 100;      // ₦1
const MAX_CUP_REWARD_KOBO = 10000000;    // ₦100,000 per place

function defaultSettings() {
  return {
    weeklyCup: {
      enabled: true,
      name: 'Weekly Cup',
      window: { startDay: 1, endDay: 0, tz: 'WAT', label: 'Mon–Sun WAT' },
      placesShown: 10,
      qualifyingGames: 'free', // 'free' | 'staked' | 'all'
      minGames: 3,
      badgePlaces: 3,          // 0, 1, or 3
      autoAward: false,        // OFF by default; only ever awards the week that just ended
      rewards: {
        enabled: false,
        place1Kobo: 0,
        place2Kobo: 0,
        place3Kobo: 0
      }
    },
    quickMatch: {
      stakes: DEFAULT_QM_STAKES.slice(),
      playerCounts: DEFAULT_QM_COUNTS.slice()
    },
    teases: {
      presets: DEFAULT_TEASE_PRESETS.slice(),
      emojis: DEFAULT_TEASE_EMOJIS.slice()
    },
    bans: {}
  };
}

function windowLabel(startDay) {
  const s = ((Number(startDay) % 7) + 7) % 7;
  const e = (s + 6) % 7;
  return DAY_NAMES[s] + '–' + DAY_NAMES[e] + ' WAT';
}

function cleanReason(v, minLen = 3, maxLen = 200) {
  const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  if (s.length < minLen || s.length > maxLen || /[\u0000-\u001f]/.test(s)) return null;
  return s;
}

function validIntKobo(v, minKobo, maxKobo) {
  if (typeof v === 'boolean' || v == null || Array.isArray(v) || typeof v === 'object') return null;
  if (typeof v === 'string' && !/^\d+$/.test(v.trim())) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || !Number.isInteger(n)) return null;
  if (n < minKobo || n > maxKobo) return null;
  return n;
}

function createAdminOps(deps) {
  const {
    DATA_DIR, HOUSE, FREE_IDLE_MS, payMode,
    rooms, sockets, presence,
    namesStore, detailsStore, leaderboardStore, streaksStore, balancesStore, payouts,
    balanceAccount, balanceOf, fundedOf, adjustFunded, ledgerMove, withBalanceLock,
    bankDetailsFor, referralStats, displayName, naira,
    lagosDay, dayNumber, awardBadge,
    voidStakedRoom, queueRefund, releaseBalanceStake, closeIdleFreeRoom,
    roomLastActivityAt, persistRooms, broadcast, auditRoom, announceRoom,
    adminToken, adminOk, clientIp, allow, readJson, json,
    moneyView, playerById, adminPayouts, dva
  } = deps;

  const settingsFile = path.join(DATA_DIR, 'admin-settings.json');
  const auditFile = path.join(DATA_DIR, 'admin-audit.jsonl');

  function mergeSettings(raw) {
    const def = defaultSettings();
    if (!raw || typeof raw !== 'object') return def;
    const wc = raw.weeklyCup && typeof raw.weeklyCup === 'object' ? raw.weeklyCup : {};
    const win = wc.window && typeof wc.window === 'object' ? wc.window : {};
    const startDay = Number.isInteger(win.startDay) && win.startDay >= 0 && win.startDay <= 6 ? win.startDay : 1;
    const endDay = (startDay + 6) % 7;
    const rw = wc.rewards && typeof wc.rewards === 'object' ? wc.rewards : {};
    const qm = raw.quickMatch && typeof raw.quickMatch === 'object' ? raw.quickMatch : {};
    const ts = raw.teases && typeof raw.teases === 'object' ? raw.teases : {};
    return {
      weeklyCup: {
        enabled: wc.enabled !== false,
        name: typeof wc.name === 'string' && wc.name.trim() ? wc.name.trim().slice(0, 60) : def.weeklyCup.name,
        window: {
          startDay,
          endDay,
          tz: 'WAT',
          label: typeof win.label === 'string' && win.label.trim() ? win.label.trim().slice(0, 32) : windowLabel(startDay)
        },
        placesShown: Number.isInteger(wc.placesShown) && wc.placesShown >= 3 && wc.placesShown <= 50 ? wc.placesShown : 10,
        qualifyingGames: ['free', 'staked', 'all'].includes(wc.qualifyingGames) ? wc.qualifyingGames : 'free',
        minGames: Number.isInteger(wc.minGames) && wc.minGames >= 1 && wc.minGames <= 50 ? wc.minGames : 3,
        badgePlaces: [0, 1, 3].includes(Number(wc.badgePlaces)) ? Number(wc.badgePlaces) : 3,
        autoAward: wc.autoAward === true,
        rewards: {
          enabled: !!rw.enabled,
          place1Kobo: Number.isInteger(rw.place1Kobo) && rw.place1Kobo >= 0 ? rw.place1Kobo : 0,
          place2Kobo: Number.isInteger(rw.place2Kobo) && rw.place2Kobo >= 0 ? rw.place2Kobo : 0,
          place3Kobo: Number.isInteger(rw.place3Kobo) && rw.place3Kobo >= 0 ? rw.place3Kobo : 0
        }
      },
      quickMatch: {
        stakes: Array.isArray(qm.stakes) && qm.stakes.length ? qm.stakes.slice() : def.quickMatch.stakes,
        playerCounts: Array.isArray(qm.playerCounts) && qm.playerCounts.length ? qm.playerCounts.slice() : def.quickMatch.playerCounts
      },
      teases: {
        presets: Array.isArray(ts.presets) && ts.presets.length ? ts.presets.slice() : def.teases.presets,
        emojis: Array.isArray(ts.emojis) && ts.emojis.length ? ts.emojis.slice() : def.teases.emojis
      },
      bans: raw.bans && typeof raw.bans === 'object' ? Object.assign({}, raw.bans) : {}
    };
  }

  let settings = defaultSettings();
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    settings = mergeSettings(parsed);
  } catch (e) { /* first boot */ }

  function saveSettings() {
    try {
      fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
      const tmp = settingsFile + '.' + process.pid + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(settings, null, 2));
      fs.renameSync(tmp, settingsFile);
      return true;
    } catch (e) {
      console.log('Admin settings could not be saved: ' + (e && e.message));
      return false;
    }
  }

  function appendAudit(entry) {
    const row = {
      id: 'aud_' + crypto.randomBytes(6).toString('hex'),
      at: Date.now(),
      who: entry.who || 'admin',
      action: String(entry.action || 'unknown'),
      target: entry.target != null ? String(entry.target) : null,
      reason: entry.reason != null ? String(entry.reason) : null,
      before: entry.before !== undefined ? entry.before : null,
      after: entry.after !== undefined ? entry.after : null,
      ip: entry.ip || null
    };
    try {
      fs.mkdirSync(path.dirname(auditFile), { recursive: true });
      fs.appendFileSync(auditFile, JSON.stringify(row) + '\n', 'utf8');
    } catch (e) {
      console.log('Admin audit append failed: ' + (e && e.message));
    }
    return row;
  }

  function readAudit({ limit = 100, action = '', q = '' } = {}) {
    let text = '';
    try { text = fs.readFileSync(auditFile, 'utf8'); } catch (e) { return []; }
    const lines = text.split('\n').filter(Boolean);
    const out = [];
    const ql = String(q || '').trim().toLowerCase();
    const act = String(action || '').trim();
    const cap = Math.min(500, Math.max(1, Number(limit) || 100));
    for (let i = lines.length - 1; i >= 0 && out.length < cap; i--) {
      let row;
      try { row = JSON.parse(lines[i]); } catch (e) { continue; }
      if (act && row.action !== act) continue;
      if (ql) {
        const hay = [row.action, row.target, row.reason, row.who].filter(Boolean).join(' ').toLowerCase();
        if (!hay.includes(ql)) continue;
      }
      out.push(row);
    }
    return out;
  }

  // ---- Week key helper respecting configured cup window (WAT) ----
  function cupWeekKey(ts, startDayOverride) {
    const startDay = Number.isInteger(startDayOverride)
      ? startDayOverride
      : (settings.weeklyCup.window ? settings.weeklyCup.window.startDay : 1);
    const day = lagosDay(ts);
    const n = dayNumber(day);
    const dow = new Date(n * 86400000).getUTCDay();
    const offset = (dow - startDay + 7) % 7;
    const startNum = n - offset;
    const d = new Date(startNum * 86400000);
    const pad = (x) => String(x).padStart(2, '0');
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
  }

  function prevCupWeekKey(currentKey) {
    const n = dayNumber(currentKey || cupWeekKey());
    if (n == null) return cupWeekKey(Date.now() - 7 * 86400000);
    const d = new Date((n - 7) * 86400000);
    const pad = (x) => String(x).padStart(2, '0');
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
  }

  function formatWeekRange(weekKey) {
    const n = dayNumber(weekKey);
    if (n == null) return String(weekKey || '');
    const s = new Date(n * 86400000);
    const e = new Date((n + 6) * 86400000);
    const sd = s.getUTCDate(), sm = MONTH_NAMES[s.getUTCMonth()], sy = s.getUTCFullYear();
    const ed = e.getUTCDate(), em = MONTH_NAMES[e.getUTCMonth()], ey = e.getUTCFullYear();
    if (sy === ey && sm === em) return sd + '–' + ed + ' ' + sm + ' ' + sy;
    if (sy === ey) return sd + ' ' + sm + ' – ' + ed + ' ' + em + ' ' + sy;
    return sd + ' ' + sm + ' ' + sy + ' – ' + ed + ' ' + em + ' ' + ey;
  }

  function cupStandingsForWeek(weekKey, limit) {
    const doc = streaksStore.doc;
    const cap = limit || settings.weeklyCup.placesShown || 10;
    const minGames = Number.isInteger(settings.weeklyCup.minGames) ? settings.weeklyCup.minGames : 3;
    const rows = [];
    for (const p of Object.values(doc.accounts || {})) {
      if (!p || !p.accountId || String(p.accountId).startsWith('g_')) continue;
      let stats = null;
      if (p.weeklyHistory && p.weeklyHistory[weekKey] && p.weeklyHistory[weekKey].games > 0) {
        stats = p.weeklyHistory[weekKey];
      } else if (p.weekly && p.weekly.weekKey === weekKey && p.weekly.games > 0) {
        stats = p.weekly;
      }
      if (!stats) continue;
      const games = stats.games || 0;
      const wins = stats.wins || 0;
      rows.push({
        id: p.accountId,
        name: p.name || (namesStore.doc.names && namesStore.doc.names[p.accountId]) || 'Player',
        games,
        wins,
        qualifies: games >= minGames && wins > 0,
        streak: p.winStreak || 0,
        bestStreak: p.bestWinStreak || 0,
        wonKobo: 0,
        updatedAt: stats.updatedAt || p.updatedAt || 0,
        hasCupBadge: Array.isArray(p.badges) && p.badges.some((b) => b.id === 'weekly-cup')
      });
    }
    rows.sort((a, b) => (b.wins - a.wins) || (a.games - b.games) || (a.updatedAt - b.updatedAt));
    return rows.slice(0, cap).map((r, idx) => ({
      rank: idx + 1,
      id: r.id,
      name: r.name,
      games: r.games,
      wins: r.wins,
      qualifies: r.qualifies,
      streak: r.streak,
      bestStreak: r.bestStreak,
      wonKobo: r.wonKobo,
      hasCupBadge: r.hasCupBadge
    }));
  }

  function cupPrizeNote(cup) {
    const c = cup || settings.weeklyCup;
    const startDay = c.window && Number.isInteger(c.window.startDay) ? c.window.startDay : 1;
    const endDay = (startDay + 6) % 7;
    const runLine = 'Runs ' + FULL_DAY_NAMES[startDay] + ' 00:00 to ' + FULL_DAY_NAMES[endDay] + ' 23:59 (Lagos time).';
    const qualLine = c.qualifyingGames === 'staked' ? 'Only staked games count.'
      : c.qualifyingGames === 'all' ? 'Free and staked games count.'
      : 'Only free games count.';
    const minG = Number.isInteger(c.minGames) ? c.minGames : 3;
    const minLine = 'Players need at least ' + minG + (minG === 1 ? ' game' : ' games') + ' to qualify.';
    const bp = [0, 1, 3].includes(Number(c.badgePlaces)) ? Number(c.badgePlaces) : 3;
    const badgeLine = bp === 3 ? 'Top 3 get a badge.'
      : bp === 1 ? '1st place gets a badge.'
      : 'No badges awarded.';
    const rw = c.rewards || {};
    const parts = [];
    if (rw.enabled) {
      if (rw.place1Kobo > 0) parts.push('1st gets ' + naira(rw.place1Kobo));
      if (rw.place2Kobo > 0) parts.push('2nd gets ' + naira(rw.place2Kobo));
      if (rw.place3Kobo > 0) parts.push('3rd gets ' + naira(rw.place3Kobo));
    }
    const prizeLine = parts.length
      ? parts.join(', ') + ' game credit (can be played, not withdrawn).'
      : 'No wallet prizes.';
    return runLine + ' ' + qualLine + ' ' + minLine + ' ' + badgeLine + ' ' + prizeLine;
  }

  function publicCupMeta() {
    const c = settings.weeklyCup;
    return {
      enabled: !!c.enabled,
      name: c.name,
      windowLabel: (c.window && c.window.label) || windowLabel(c.window ? c.window.startDay : 1),
      placesShown: c.placesShown,
      qualifyingGames: c.qualifyingGames,
      minGames: Number.isInteger(c.minGames) ? c.minGames : 3,
      badgePlaces: [0, 1, 3].includes(Number(c.badgePlaces)) ? Number(c.badgePlaces) : 3,
      autoAward: c.autoAward === true,
      rewards: {
        enabled: !!(c.rewards && c.rewards.enabled),
        place1Kobo: (c.rewards && c.rewards.enabled) ? (c.rewards.place1Kobo || 0) : 0,
        place2Kobo: (c.rewards && c.rewards.enabled) ? (c.rewards.place2Kobo || 0) : 0,
        place3Kobo: (c.rewards && c.rewards.enabled) ? (c.rewards.place3Kobo || 0) : 0
      },
      prizeNote: cupPrizeNote(c)
    };
  }

  function previewWeeklyCup(weekKey) {
    const wk = String(weekKey || prevCupWeekKey(cupWeekKey())).trim();
    const currentWk = cupWeekKey();
    const justEndedWk = prevCupWeekKey(currentWk);
    const isJustEnded = wk === justEndedWk;
    const doc = streaksStore.doc;
    const existing = (doc.weeklyCupWinners && doc.weeklyCupWinners[wk]) || null;
    const cup = settings.weeklyCup;
    const minGames = Number.isInteger(cup.minGames) ? cup.minGames : 3;
    const badgePlaces = [0, 1, 3].includes(Number(cup.badgePlaces)) ? Number(cup.badgePlaces) : 3;
    const rw = cup.rewards || {};
    const rewardByPlace = rw.enabled
      ? [rw.place1Kobo || 0, rw.place2Kobo || 0, rw.place3Kobo || 0]
      : [0, 0, 0];

    const allStandings = cupStandingsForWeek(wk, 100);
    const eligible = allStandings.filter((r) => r.wins > 0 && r.games >= minGames);
    const excluded = allStandings.filter((r) => !(r.wins > 0 && r.games >= minGames)).map((r) => ({
      accountId: r.id,
      name: r.name,
      wins: r.wins,
      games: r.games,
      reason: r.games < minGames
        ? 'Played ' + r.games + ' of ' + minGames + ' required games'
        : 'No wins'
    }));

    const winners = [];
    let totalCreditKobo = 0;
    let newCreditKobo = 0;
    for (let idx = 0; idx < Math.min(3, eligible.length); idx++) {
      const row = eligible[idx];
      const place = idx + 1;
      const rewardKobo = rewardByPlace[idx] || 0;
      const badge = place <= badgePlaces;
      const ledgerId = 'weekly-cup:' + wk + ':place-' + place + ':' + row.id;
      const acct = (balancesStore.doc && balancesStore.doc.accounts && balancesStore.doc.accounts[row.id]) || null;
      const alreadyCredited = !!(acct && Array.isArray(acct.ledger) && acct.ledger.some((e) => e.id === ledgerId));
      const prof = (doc.accounts && doc.accounts[row.id]) || null;
      const alreadyHasBadge = !!(prof && Array.isArray(prof.badges) && prof.badges.some((b) => b.id === 'weekly-cup'));
      totalCreditKobo += rewardKobo;
      if (rewardKobo > 0 && !alreadyCredited) newCreditKobo += rewardKobo;
      winners.push({
        place,
        accountId: row.id,
        name: row.name,
        wins: row.wins,
        games: row.games,
        badge,
        alreadyHasBadge,
        rewardKobo,
        alreadyCredited
      });
    }

    return {
      ok: true,
      weekKey: wk,
      weekLabel: formatWeekRange(wk),
      currentWeekKey: currentWk,
      justEndedWeekKey: justEndedWk,
      isJustEnded,
      alreadyAwarded: !!existing,
      cupName: cup.name,
      minGames,
      badgePlaces,
      rewardsEnabled: !!rw.enabled,
      winners,
      excluded,
      totalCreditKobo,
      newCreditKobo
    };
  }

  // Idempotent award for the week that just ended ONLY.
  // Never backfills older weeks and never awards the current (in-progress) week.
  // Credits top 1..3 as funded wallet credit (playable, NOT withdrawable)
  // using deterministic ledger IDs so re-running never double-credits.
  function awardWeeklyCup(weekKey, actor) {
    const wk = String(weekKey || prevCupWeekKey(cupWeekKey())).trim();
    const justEndedWk = prevCupWeekKey(cupWeekKey());
    if (wk !== justEndedWk) {
      return {
        ok: false,
        status: 400,
        error: 'not-just-ended',
        message: 'Only the week that just ended (' + formatWeekRange(justEndedWk) + ') can be awarded.'
      };
    }
    const doc = streaksStore.doc;
    if (!doc.accounts || typeof doc.accounts !== 'object') doc.accounts = {};
    if (!doc.weeklyCupWinners || typeof doc.weeklyCupWinners !== 'object') doc.weeklyCupWinners = {};

    const prev = previewWeeklyCup(wk);
    if (!prev.winners.length) {
      return {
        ok: false,
        status: 400,
        error: 'no-standings',
        message: 'No players qualified for ' + prev.weekLabel + ' (need at least ' + prev.minGames + ' games and 1 win).'
      };
    }

    const existing = doc.weeklyCupWinners[wk] || null;
    const cup = settings.weeklyCup;
    const awardedPlaces = [];
    let newCredits = 0;

    for (const w of prev.winners) {
      const prof = doc.accounts[w.accountId];
      if (w.badge && prof) awardBadge(prof, 'weekly-cup');
      let credited = false;
      let alreadyCredited = false;
      if (w.rewardKobo > 0) {
        const ledgerId = 'weekly-cup:' + wk + ':place-' + w.place + ':' + w.accountId;
        const acct = balanceAccount(w.accountId, w.name);
        const existed = (acct.ledger || []).some((e) => e.id === ledgerId);
        const entry = ledgerMove(w.accountId, {
          id: ledgerId,
          kind: 'cup-reward',
          deltaKobo: w.rewardKobo,
          roomCode: 'CUP',
          gameKey: 'cup-' + wk,
          name: w.name,
          why: cup.name + ' (' + prev.weekLabel + ') — #' + w.place + ' place prize (game credit)'
        });
        if (entry) {
          if (!existed) {
            adjustFunded(w.accountId, w.rewardKobo);
            credited = true;
            newCredits += 1;
          } else {
            alreadyCredited = true;
          }
        }
      }
      awardedPlaces.push({
        place: w.place,
        accountId: w.accountId,
        name: w.name,
        wins: w.wins,
        games: w.games,
        badgeAwarded: !!w.badge,
        rewardKobo: w.rewardKobo,
        credited,
        alreadyCredited
      });
    }

    const champ = prev.winners[0];
    const record = {
      weekKey: wk,
      weekLabel: prev.weekLabel,
      cupName: cup.name,
      accountId: champ.accountId,
      name: champ.name,
      wins: champ.wins,
      games: champ.games,
      places: awardedPlaces,
      awardedAt: existing ? existing.awardedAt : Date.now(),
      lastReawardedAt: existing ? Date.now() : null,
      awardedBy: actor || 'admin'
    };
    doc.weeklyCupWinners[wk] = record;
    streaksStore.save();
    return {
      ok: true,
      status: 200,
      alreadyAwarded: !!existing,
      newCredits,
      winner: record
    };
  }

  // Opt-in automatic award for the week that just ended ONLY.
  // Never runs when autoAward is false (default), never backfills earlier weeks.
  function maybeAutoAwardJustEndedWeek() {
    const doc = streaksStore.doc;
    if (!doc.weeklyCupWinners || typeof doc.weeklyCupWinners !== 'object') doc.weeklyCupWinners = {};
    const wkNow = cupWeekKey();
    const justEndedWk = prevCupWeekKey(wkNow);
    if (settings.weeklyCup.enabled && settings.weeklyCup.autoAward === true && !doc.weeklyCupWinners[justEndedWk]) {
      const out = awardWeeklyCup(justEndedWk, 'auto');
      if (out.ok) {
        appendAudit({
          who: 'auto',
          action: 'cup.auto-award',
          target: justEndedWk,
          reason: 'Automatic award when week ended',
          before: { alreadyAwarded: false },
          after: out.winner
        });
      }
    }
    const keys = Object.keys(doc.weeklyCupWinners).filter((k) => k < wkNow).sort();
    return keys.length ? doc.weeklyCupWinners[keys[keys.length - 1]] : null;
  }

  function previewUndoWeeklyCup(weekKey) {
    const wk = String(weekKey || prevCupWeekKey(cupWeekKey())).trim();
    const doc = streaksStore.doc;
    const winnersMap = (doc.weeklyCupWinners && typeof doc.weeklyCupWinners === 'object') ? doc.weeklyCupWinners : {};
    const rec = winnersMap[wk];
    if (!rec) {
      return { ok: false, status: 404, error: 'not-awarded', message: 'No award found for that week.' };
    }
    const places = Array.isArray(rec.places) && rec.places.length
      ? rec.places
      : (rec.accountId ? [{ place: 1, accountId: rec.accountId, name: rec.name || 'Player', wins: rec.wins || 0, games: rec.games || 0, badgeAwarded: true, rewardKobo: 0 }] : []);

    // Check if a player earned a badge in another (still-active) awarded week
    const heldFromOtherWeek = (accountId) => {
      for (const [otherWk, otherRec] of Object.entries(winnersMap)) {
        if (otherWk === wk || !otherRec) continue;
        if (Array.isArray(otherRec.places) && otherRec.places.length) {
          if (otherRec.places.some((p) => p.accountId === accountId && p.badgeAwarded !== false)) return true;
        } else if (otherRec.accountId === accountId) {
          return true;
        }
      }
      return false;
    };

    const items = [];
    let totalAwardedKobo = 0;
    let totalReclaimKobo = 0;
    let totalSpentKobo = 0;
    let badgesToRemove = 0;

    for (const pl of places) {
      const aid = pl.accountId;
      const prof = (doc.accounts && doc.accounts[aid]) || null;
      const hasBadgeNow = !!(prof && Array.isArray(prof.badges) && prof.badges.some((b) => b.id === 'weekly-cup'));
      const badgeFromThisWeek = pl.badgeAwarded !== false && (pl.place === 1 || pl.badgeAwarded === true);
      const keepForOtherWeek = heldFromOtherWeek(aid);
      const willRemoveBadge = hasBadgeNow && badgeFromThisWeek && !keepForOtherWeek;
      if (willRemoveBadge) badgesToRemove += 1;

      const ledgerId = 'weekly-cup:' + wk + ':place-' + pl.place + ':' + aid;
      const undoLedgerId = 'weekly-cup-undo:' + wk + ':place-' + pl.place + ':' + aid;
      const acct = (balancesStore.doc && balancesStore.doc.accounts && balancesStore.doc.accounts[aid]) || null;
      const rewardTx = acct && Array.isArray(acct.ledger) ? acct.ledger.find((e) => e.id === ledgerId) : null;
      const undoTx = acct && Array.isArray(acct.ledger) ? acct.ledger.find((e) => e.id === undoLedgerId) : null;
      const awardedKobo = rewardTx ? Math.max(0, Number(rewardTx.deltaKobo) || 0) : 0;

      let reclaimKobo = 0;
      let spentKobo = 0;
      if (awardedKobo > 0 && !undoTx) {
        const curFunded = Math.max(0, Number(fundedOf(aid)) || 0);
        const curBal = Math.max(0, Number(balanceOf(aid)) || 0);
        reclaimKobo = Math.min(awardedKobo, curFunded, curBal);
        spentKobo = Math.max(0, awardedKobo - reclaimKobo);
      }

      totalAwardedKobo += awardedKobo;
      totalReclaimKobo += reclaimKobo;
      totalSpentKobo += spentKobo;

      items.push({
        place: pl.place,
        accountId: aid,
        name: pl.name || (prof && prof.name) || (namesStore.doc.names && namesStore.doc.names[aid]) || 'Player',
        hasBadgeNow,
        willRemoveBadge,
        badgeKeptForOtherWeek: hasBadgeNow && badgeFromThisWeek && keepForOtherWeek,
        awardedKobo,
        reclaimKobo,
        spentKobo,
        alreadyUndone: !!undoTx
      });
    }

    return {
      ok: true,
      status: 200,
      weekKey: wk,
      weekLabel: rec.weekLabel || formatWeekRange(wk),
      cupName: rec.cupName || settings.weeklyCup.name,
      awardedAt: rec.awardedAt || null,
      items,
      badgesToRemove,
      totalAwardedKobo,
      totalReclaimKobo,
      totalSpentKobo
    };
  }

  function undoWeeklyCup(weekKey, reason, actor) {
    const wk = String(weekKey || prevCupWeekKey(cupWeekKey())).trim();
    const cleanedReason = cleanReason(reason, 2, 200);
    if (!cleanedReason) {
      return { ok: false, status: 400, error: 'reason', message: 'Enter a short reason (at least 2 characters).' };
    }
    const prev = previewUndoWeeklyCup(wk);
    if (!prev.ok) return prev;

    const doc = streaksStore.doc;
    const beforeRec = JSON.parse(JSON.stringify(doc.weeklyCupWinners[wk]));
    let badgesRemoved = 0;
    let totalReclaimedKobo = 0;
    let totalUnrecoverableKobo = 0;

    for (const item of prev.items) {
      if (item.willRemoveBadge) {
        const prof = doc.accounts && doc.accounts[item.accountId];
        if (prof && Array.isArray(prof.badges)) {
          prof.badges = prof.badges.filter((b) => b.id !== 'weekly-cup');
          badgesRemoved += 1;
        }
      }
      if (item.reclaimKobo > 0) {
        const undoLedgerId = 'weekly-cup-undo:' + wk + ':place-' + item.place + ':' + item.accountId;
        const acct = balanceAccount(item.accountId, item.name);
        const existed = (acct.ledger || []).some((e) => e.id === undoLedgerId);
        if (!existed) {
          const entry = ledgerMove(item.accountId, {
            id: undoLedgerId,
            kind: 'cup-reward-undo',
            deltaKobo: -item.reclaimKobo,
            roomCode: 'CUP',
            gameKey: 'cup-undo-' + wk,
            name: item.name,
            why: 'Undo ' + prev.cupName + ' (' + prev.weekLabel + ') prize — ' + cleanedReason
          });
          if (entry) {
            adjustFunded(item.accountId, -item.reclaimKobo);
            totalReclaimedKobo += item.reclaimKobo;
          }
        }
      }
      totalUnrecoverableKobo += item.spentKobo;
    }

    delete doc.weeklyCupWinners[wk];
    streaksStore.save();

    return {
      ok: true,
      status: 200,
      weekKey: wk,
      weekLabel: prev.weekLabel,
      before: beforeRec,
      badgesRemoved,
      totalReclaimedKobo,
      totalUnrecoverableKobo,
      items: prev.items
    };
  }

  // ---- Ban helpers ----
  function isBanned(accountId) {
    if (!accountId || String(accountId).startsWith('g_')) return null;
    const rec = settings.bans && settings.bans[accountId];
    return rec && rec.bannedAt ? rec : null;
  }

  // ---- Security helpers: CSRF same-origin + rate limit ----
  function checkOrigin(req) {
    const origin = req.headers.origin;
    const referer = req.headers.referer;
    const expected = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();
    if (!expected) return true;
    if (origin) {
      let host = '';
      try { host = new URL(origin).host.toLowerCase(); } catch (e) { return false; }
      if (!host || host !== expected) return false;
    } else if (referer) {
      let host = '';
      try { host = new URL(referer).host.toLowerCase(); } catch (e) { return false; }
      if (!host || host !== expected) return false;
    }
    return true;
  }

  function requireAdminWrite(req, res) {
    if (!adminToken()) {
      json(res, 503, { ok: false, error: 'locked', message: 'Admin is locked until KP_ADMIN_TOKEN is set.' });
      return false;
    }
    if (!adminOk(req)) {
      json(res, 401, { ok: false, error: 'auth', message: 'Open the desk first.' });
      return false;
    }
    if (!checkOrigin(req)) {
      json(res, 403, { ok: false, error: 'origin', message: 'Cross-origin admin write blocked.' });
      return false;
    }
    const ip = clientIp(req);
    if (!allow('admin-write:' + ip, 60, 60 * 1000)) {
      json(res, 429, { ok: false, error: 'rate', message: 'Too many admin writes. Wait a moment and try again.' });
      return false;
    }
    return true;
  }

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

  // ---- Player aggregation helper ----
  function allPlayerIds() {
    const ids = new Set();
    for (const id of Object.keys(balancesStore.doc.accounts || {})) ids.add(id);
    for (const id of Object.keys(namesStore.doc.names || {})) ids.add(id);
    for (const id of Object.keys(streaksStore.doc.accounts || {})) ids.add(id);
    for (const id of Object.keys(detailsStore.doc.accounts || {})) ids.add(id);
    for (const id of Object.keys(settings.bans || {})) ids.add(id);
    return [...ids].filter((id) => id && !String(id).startsWith('g_'));
  }

  function playerSummary(id) {
    const bal = (balancesStore.doc.accounts || {})[id] || null;
    const prof = (streaksStore.doc.accounts || {})[id] || null;
    const lb = (leaderboardStore.doc.players || {})[id] || null;
    const ban = isBanned(id);
    const total = bal ? Math.max(0, Math.round(bal.balanceKobo) || 0) : 0;
    const funded = bal ? Math.min(Math.max(0, Math.round(bal.fundedKobo) || 0), total) : 0;
    const withdrawable = Math.max(0, total - funded);
    const name = (namesStore.doc.names && namesStore.doc.names[id]) || (bal && bal.name) || (prof && prof.name) || (lb && lb.name) || 'Player';
    return {
      accountId: id,
      name,
      email: (bal && bal.email) || null,
      balanceKobo: total,
      fundedKobo: funded,
      withdrawableKobo: withdrawable,
      games: (prof && prof.games) || (lb && lb.games) || 0,
      wins: (prof && prof.wins) || (lb && lb.wins) || 0,
      joinedAt: (bal && bal.firstSeenAt) || null,
      banned: !!ban,
      banReason: ban ? ban.reason : null,
      bannedAt: ban ? ban.bannedAt : null,
      hasCupBadge: !!(prof && Array.isArray(prof.badges) && prof.badges.some((b) => b.id === 'weekly-cup')),
      dva: dva ? dva.getForAccount(id) : null
    };
  }

  // ---- Withdrawal normalization ----
  function normalizedWithdrawalStatus(w) {
    const s = String(w && w.status || 'queued');
    if (s === 'paid' || s === 'paid-manual') return 'paid';
    if (s === 'rejected' || s === 'returned') return 'returned';
    if (s === 'failed') return 'failed';
    if (s === 'processing' || s === 'sent' || s === 'sending') return 'processing';
    return 'requested';
  }

  function withdrawalRow(w) {
    const details = w.accountId ? bankDetailsFor(w.accountId) : null;
    const queueRow = w.payoutId ? payouts.get(w.payoutId) : null;
    const masked = queueRow && (queueRow.bank || queueRow.claimedBank) || null;
    const bank = masked || details ? {
      bankName: (masked && masked.bankName) || (details && details.bankName) || '',
      accountName: (masked && masked.accountName) || (details && details.accountName) || '',
      last4: (masked && masked.last4) || (details ? details.accountNumber.slice(-4) : ''),
      accountNumber: details ? details.accountNumber : null
    } : null;
    const acct = (balancesStore.doc.accounts || {})[w.accountId] || null;
    return {
      id: w.id,
      payoutId: w.payoutId || null,
      accountId: w.accountId,
      name: (namesStore.doc.names && namesStore.doc.names[w.accountId]) || (acct && acct.name) || 'Player',
      email: (acct && acct.email) || null,
      amountKobo: w.amountKobo,
      rawStatus: w.status,
      status: normalizedWithdrawalStatus(w),
      bank,
      note: w.note || null,
      requestedAt: w.at || null,
      updatedAt: w.updatedAt || w.at || null,
      paidAt: w.paidAt || null,
      rejectedAt: w.rejectedAt || null,
      failedAt: w.failedAt || null,
      paystack: adminPayouts ? adminPayouts.payoutView(w) : null
    };
  }

  // ---- Gift unspent check ----
  function canReverseGift(giftKey, gift) {
    if (!gift || gift.reversedAt) return { ok: false, reason: 'Already reversed.' };
    const recAcct = (balancesStore.doc.accounts || {})[gift.to];
    if (!recAcct) return { ok: false, reason: 'Recipient account not found.' };
    const curBal = balanceOf(gift.to);
    const curFunded = fundedOf(gift.to);
    if (curBal < gift.amountKobo || curFunded < gift.amountKobo) {
      return { ok: false, reason: 'Recipient has already spent part or all of this gift.' };
    }
    // Check if recipient had any debit after the gift landed that reduced funded balance below the gift amount
    const ledger = recAcct.ledger || [];
    const giftEntryIdx = ledger.findIndex((e) => e.id === 'gift-in:' + giftKey);
    if (giftEntryIdx >= 0) {
      for (let i = giftEntryIdx + 1; i < ledger.length; i++) {
        const e = ledger[i];
        if (e.deltaKobo < 0 && (e.fundedPartKobo || 0) > 0) {
          // If recipient spent funded money after receiving this gift and current funded < total received since then, refuse
          if (curFunded < gift.amountKobo) {
            return { ok: false, reason: 'Recipient has already spent from funded balance.' };
          }
          // Strictly: if any funded spend occurred after the gift was received, check whether balance before gift covered it
          const fundedBefore = Math.max(0, (ledger[giftEntryIdx].balanceAfterKobo || 0) - gift.amountKobo);
          if ((e.fundedPartKobo || 0) > fundedBefore) {
            return { ok: false, reason: 'Recipient already spent part of this gift.' };
          }
        }
      }
    }
    return { ok: true, reason: null };
  }

  // ---- Dashboard computation ----
  function computeDashboard() {
    const today = lagosDay();
    let liveGames = 0;
    let lobbies = 0;
    let staleFreeTables = 0;
    let todayStakesKobo = 0;
    let todayHouseFeesKobo = 0;
    const now = Date.now();
    const onlineIds = new Set();

    for (const set of sockets.values()) {
      for (const rec of set) {
        if (rec.playerId) onlineIds.add(rec.playerId);
      }
    }
    for (const [pid, set] of presence.entries()) {
      if (set && set.size > 0) onlineIds.add(pid);
    }

    for (const room of rooms.values()) {
      if (room.status === 'playing') liveGames += 1;
      else if (room.status === 'lobby') lobbies += 1;
      if (room.stakeNaira === 0 && (room.status === 'playing' || room.status === 'lobby')) {
        const lastAt = roomLastActivityAt(room);
        if (lastAt && now - lastAt > FREE_IDLE_MS) staleFreeTables += 1;
      }
      if (room.stakeNaira > 0 && lagosDay(room.createdAt) === today && room.status !== 'cancelled') {
        const m = moneyView(room);
        todayStakesKobo += m.potKobo || 0;
        if (room.status === 'finished') {
          todayHouseFeesKobo += m.houseKobo || 0;
        }
      }
    }

    let pendingWithdrawalsCount = 0;
    let pendingWithdrawalsKobo = 0;
    for (const w of Object.values(balancesStore.doc.withdrawals || {})) {
      const st = normalizedWithdrawalStatus(w);
      if (st === 'requested' || st === 'processing') {
        pendingWithdrawalsCount += 1;
        pendingWithdrawalsKobo += w.amountKobo || 0;
      }
    }

    const wk = cupWeekKey();
    const standings = cupStandingsForWeek(wk, 3);
    return {
      ok: true,
      liveGames,
      lobbies,
      playersOnline: onlineIds.size,
      todayStakesKobo,
      todayHouseFeesKobo,
      pendingWithdrawalsCount,
      pendingWithdrawalsKobo,
      staleFreeTables,
      totalPlayers: allPlayerIds().length,
      bannedCount: Object.keys(settings.bans || {}).length,
      housePercent: HOUSE,
      housePercentReadOnly: true,
      payMode,
      payoutMode: process.env.KP_PAYOUT_MODE === 'auto' ? 'auto' : 'manual',
      dvaTopups: dva ? dva.recentSummary(15) : { credits: [], unmatched: [], totalAccounts: 0, lastSweepAt: 0 },
      cup: {
        enabled: settings.weeklyCup.enabled,
        name: settings.weeklyCup.name,
        weekKey: wk,
        leader: standings[0] || null
      }
    };
  }

  // ---- HTTP Router for new /api/admin/* endpoints ----
  // Returns true if handled, false otherwise.
  function handleRequest(req, res, pathname, url, guard) {
    if (!pathname.startsWith('/api/admin/')) return false;

    if (pathname === '/api/admin/dva/reconcile' && req.method === 'POST') {
      if (!requireAdminWrite(req, res)) return true;
      if (!dva) { json(res, 503, { ok: false, error: 'not-set-up', message: 'DVA is not set up.' }); return true; }
      guard(async () => {
        const out = await dva.reconcile();
        json(res, 200, Object.assign({ ok: true }, out));
      });
      return true;
    }

    // 1. Dashboard
    if (pathname === '/api/admin/dashboard' && req.method === 'GET') {
      if (!requireAdminRead(req, res)) return true;
      const dash = computeDashboard();
      if (!adminPayouts) { json(res, 200, dash); return true; }
      guard(async () => {
        dash.paystackBalance = await adminPayouts.balance(url.searchParams.get('fresh') === '1');
        dash.paystackPayouts = adminPayouts.enabled;
        json(res, 200, dash);
      });
      return true;
    }

    if (pathname === '/api/admin/paystack/balance' && req.method === 'GET') {
      if (!requireAdminRead(req, res)) return true;
      guard(async () => {
        const b = adminPayouts ? await adminPayouts.balance(url.searchParams.get('fresh') === '1') : { ok: false, balanceKobo: null, message: 'Paystack payouts are not set up.' };
        json(res, 200, Object.assign({ enabled: !!(adminPayouts && adminPayouts.enabled) }, b));
      });
      return true;
    }

    // 2. Weekly Cup
    if (pathname === '/api/admin/cup' && req.method === 'GET') {
      if (!requireAdminRead(req, res)) return true;
      const wk = cupWeekKey();
      const prevWk = prevCupWeekKey(wk);
      const badgeHolders = Object.values(streaksStore.doc.accounts || {})
        .filter((p) => p && p.accountId && Array.isArray(p.badges) && p.badges.some((b) => b.id === 'weekly-cup'))
        .map((p) => ({
          accountId: p.accountId,
          name: p.name || (namesStore.doc.names && namesStore.doc.names[p.accountId]) || 'Player',
          badgeAt: (p.badges.find((b) => b.id === 'weekly-cup') || {}).at || null
        }));
      const history = Object.values(streaksStore.doc.weeklyCupWinners || {})
        .map((w) => Object.assign({}, w, { weekLabel: w.weekLabel || formatWeekRange(w.weekKey) }))
        .sort((a, b) => String(b.weekKey || '').localeCompare(String(a.weekKey || '')));
      json(res, 200, {
        ok: true,
        settings: settings.weeklyCup,
        prizeNote: cupPrizeNote(settings.weeklyCup),
        currentWeekKey: wk,
        currentWeekLabel: formatWeekRange(wk),
        prevWeekKey: prevWk,
        prevWeekLabel: formatWeekRange(prevWk),
        prevAwarded: !!(streaksStore.doc.weeklyCupWinners && streaksStore.doc.weeklyCupWinners[prevWk]),
        prevPreview: previewWeeklyCup(prevWk),
        currentStandings: cupStandingsForWeek(wk, settings.weeklyCup.placesShown),
        prevStandings: cupStandingsForWeek(prevWk, settings.weeklyCup.placesShown),
        history,
        badgeHolders
      });
      return true;
    }

    if (pathname === '/api/admin/cup/preview' && req.method === 'GET') {
      if (!requireAdminRead(req, res)) return true;
      const wk = String(url.searchParams.get('weekKey') || prevCupWeekKey(cupWeekKey())).trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(wk)) {
        json(res, 400, { ok: false, message: 'Invalid week selected.' }); return true;
      }
      json(res, 200, previewWeeklyCup(wk));
      return true;
    }

    if (pathname === '/api/admin/cup/undo-preview' && req.method === 'GET') {
      if (!requireAdminRead(req, res)) return true;
      const wk = String(url.searchParams.get('weekKey') || prevCupWeekKey(cupWeekKey())).trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(wk)) {
        json(res, 400, { ok: false, message: 'Invalid week selected.' }); return true;
      }
      const out = previewUndoWeeklyCup(wk);
      json(res, out.status || 200, out);
      return true;
    }

    if (pathname === '/api/admin/cup' && req.method === 'PUT') {
      if (!requireAdminWrite(req, res)) return true;
      guard(async () => {
        let body;
        try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false, message: 'Bad JSON body.' }); return; }
        const before = JSON.parse(JSON.stringify(settings.weeklyCup));
        const enabled = body.enabled !== undefined ? !!body.enabled : before.enabled;
        const name = body.name !== undefined ? String(body.name || '').replace(/\s+/g, ' ').trim() : before.name;
        if (name.length < 2 || name.length > 60 || /monopoly/i.test(name)) {
          json(res, 400, { ok: false, message: 'Weekly Cup name must be 2 to 60 characters.' }); return;
        }
        const placesShown = body.placesShown !== undefined ? Number(body.placesShown) : before.placesShown;
        if (!Number.isInteger(placesShown) || placesShown < 3 || placesShown > 50) {
          json(res, 400, { ok: false, message: 'Leaderboard size must be a whole number from 3 to 50.' }); return;
        }
        const qualifyingGames = body.qualifyingGames !== undefined ? String(body.qualifyingGames) : before.qualifyingGames;
        if (!['free', 'staked', 'all'].includes(qualifyingGames)) {
          json(res, 400, { ok: false, message: 'Games that count must be free, staked, or all.' }); return;
        }
        const minGames = body.minGames !== undefined ? Number(body.minGames) : (Number.isInteger(before.minGames) ? before.minGames : 3);
        if (!Number.isInteger(minGames) || minGames < 1 || minGames > 50) {
          json(res, 400, { ok: false, message: 'Minimum games to qualify must be a whole number from 1 to 50.' }); return;
        }
        const badgePlaces = body.badgePlaces !== undefined ? Number(body.badgePlaces) : (Number.isInteger(before.badgePlaces) ? before.badgePlaces : 3);
        if (![0, 1, 3].includes(badgePlaces)) {
          json(res, 400, { ok: false, message: 'Badges awarded must be 0, 1, or 3.' }); return;
        }
        const autoAward = body.autoAward !== undefined ? (body.autoAward === true) : (before.autoAward === true);
        const startDay = body.window && body.window.startDay !== undefined
          ? Number(body.window.startDay)
          : (body.startDay !== undefined ? Number(body.startDay) : before.window.startDay);
        if (!Number.isInteger(startDay) || startDay < 0 || startDay > 6) {
          json(res, 400, { ok: false, message: 'Week start day must be Sunday through Saturday.' }); return;
        }
        const endDay = (startDay + 6) % 7;
        const rwIn = body.rewards && typeof body.rewards === 'object' ? body.rewards : before.rewards;
        const rwEnabled = !!rwIn.enabled;
        const p1 = validIntKobo(rwIn.place1Kobo !== undefined ? rwIn.place1Kobo : before.rewards.place1Kobo, 0, MAX_CUP_REWARD_KOBO);
        const p2 = validIntKobo(rwIn.place2Kobo !== undefined ? rwIn.place2Kobo : before.rewards.place2Kobo, 0, MAX_CUP_REWARD_KOBO);
        const p3 = validIntKobo(rwIn.place3Kobo !== undefined ? rwIn.place3Kobo : before.rewards.place3Kobo, 0, MAX_CUP_REWARD_KOBO);
        if (p1 === null || p2 === null || p3 === null) {
          json(res, 400, { ok: false, message: 'Prizes must be whole amounts between ₦0 and ₦100,000.' }); return;
        }
        settings.weeklyCup = {
          enabled,
          name,
          window: { startDay, endDay, tz: 'WAT', label: windowLabel(startDay) },
          placesShown,
          qualifyingGames,
          minGames,
          badgePlaces,
          autoAward,
          rewards: { enabled: rwEnabled, place1Kobo: p1, place2Kobo: p2, place3Kobo: p3 }
        };
        // Saving settings NEVER awards or backfills any week.
        saveSettings();
        appendAudit({ action: 'cup.update', target: 'weeklyCup', before, after: settings.weeklyCup, ip: clientIp(req) });
        json(res, 200, { ok: true, settings: settings.weeklyCup, prizeNote: cupPrizeNote(settings.weeklyCup) });
      });
      return true;
    }

    if (pathname === '/api/admin/cup/award' && req.method === 'POST') {
      if (!requireAdminWrite(req, res)) return true;
      guard(async () => {
        let body = {};
        try { body = await readJson(req); } catch (e) { body = {}; }
        const wk = String(body.weekKey || prevCupWeekKey(cupWeekKey())).trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(wk)) {
          json(res, 400, { ok: false, message: 'Invalid week selected.' }); return;
        }
        const out = await withBalanceLock(() => awardWeeklyCup(wk, 'admin'));
        if (out.ok) {
          appendAudit({
            action: 'cup.award',
            target: wk,
            reason: body.reason ? String(body.reason).slice(0, 200) : 'Manual Weekly Cup award',
            before: { alreadyAwarded: out.alreadyAwarded },
            after: out.winner,
            ip: clientIp(req)
          });
        }
        json(res, out.status, out);
      });
      return true;
    }

    if (pathname === '/api/admin/cup/undo' && req.method === 'POST') {
      if (!requireAdminWrite(req, res)) return true;
      guard(async () => {
        let body = {};
        try { body = await readJson(req); } catch (e) { body = {}; }
        const wk = String(body.weekKey || prevCupWeekKey(cupWeekKey())).trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(wk)) {
          json(res, 400, { ok: false, message: 'Invalid week selected.' }); return;
        }
        const out = await withBalanceLock(() => undoWeeklyCup(wk, body.reason, 'admin'));
        if (out.ok) {
          appendAudit({
            action: 'cup.undo',
            target: wk,
            reason: cleanReason(body.reason, 2, 200),
            before: out.before,
            after: {
              weekKey: out.weekKey,
              badgesRemoved: out.badgesRemoved,
              totalReclaimedKobo: out.totalReclaimedKobo,
              totalUnrecoverableKobo: out.totalUnrecoverableKobo,
              items: out.items
            },
            ip: clientIp(req)
          });
        }
        json(res, out.status, out);
      });
      return true;
    }

    if (pathname === '/api/admin/cup/revoke-badge' && req.method === 'POST') {
      if (!requireAdminWrite(req, res)) return true;
      guard(async () => {
        let body;
        try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false, message: 'Bad JSON body.' }); return; }
        const accountId = String(body.accountId || '').trim();
        const reason = cleanReason(body.reason || 'Revoked by admin', 2, 200);
        const prof = (streaksStore.doc.accounts || {})[accountId];
        if (!prof || !Array.isArray(prof.badges) || !prof.badges.some((b) => b.id === 'weekly-cup')) {
          json(res, 404, { ok: false, message: 'That player does not hold the Weekly Cup badge.' }); return;
        }
        const beforeBadges = prof.badges.map((b) => b.id);
        prof.badges = prof.badges.filter((b) => b.id !== 'weekly-cup');
        streaksStore.save();
        appendAudit({
          action: 'cup.revoke-badge',
          target: accountId,
          reason,
          before: { badges: beforeBadges },
          after: { badges: prof.badges.map((b) => b.id) },
          ip: clientIp(req)
        });
        json(res, 200, { ok: true, accountId, message: 'Weekly Cup badge revoked.' });
      });
      return true;
    }

    // 3. Players / Accounts
    if (pathname === '/api/admin/players' && req.method === 'GET') {
      if (!requireAdminRead(req, res)) return true;
      const q = String(url.searchParams.get('q') || '').trim().toLowerCase();
      const filter = String(url.searchParams.get('filter') || 'all');
      let list = allPlayerIds().map(playerSummary);
      if (filter === 'banned') list = list.filter((p) => p.banned);
      if (q) {
        list = list.filter((p) =>
          p.name.toLowerCase().includes(q) ||
          (p.email && p.email.toLowerCase().includes(q)) ||
          p.accountId.toLowerCase().includes(q)
        );
      }
      list.sort((a, b) => (b.balanceKobo - a.balanceKobo) || (b.games - a.games) || a.name.localeCompare(b.name));
      json(res, 200, { ok: true, total: list.length, players: list.slice(0, 200) });
      return true;
    }

    const playerMatch = pathname.match(/^\/api\/admin\/players\/([^/]+)$/);
    if (playerMatch && req.method === 'GET') {
      if (!requireAdminRead(req, res)) return true;
      const id = decodeURIComponent(playerMatch[1]);
      if (!allPlayerIds().includes(id)) {
        json(res, 404, { ok: false, message: 'Player not found.' }); return true;
      }
      const summary = playerSummary(id);
      const bal = (balancesStore.doc.accounts || {})[id] || null;
      const prof = (streaksStore.doc.accounts || {})[id] || null;
      const details = bankDetailsFor(id);
      const playerRooms = [...rooms.values()]
        .filter((r) => r.players.some((p) => p.id === id))
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, 30)
        .map((r) => ({
          code: r.code,
          status: r.status,
          stakeNaira: r.stakeNaira,
          won: r.winnerId === id,
          prizeKobo: r.winnerId === id ? (r.prizeKobo || 0) : 0,
          createdAt: r.createdAt
        }));
      json(res, 200, {
        ok: true,
        player: Object.assign({}, summary, {
          badges: prof && Array.isArray(prof.badges) ? prof.badges : [],
          dayStreak: prof ? prof.dayStreak : 0,
          winStreak: prof ? prof.winStreak : 0,
          bank: details ? { bankName: details.bankName, accountName: details.accountName, last4: details.accountNumber.slice(-4) } : null,
          referral: bal ? referralStats(id) : null,
          ledger: bal ? (bal.ledger || []).slice(-100).reverse() : [],
          gamesHistory: playerRooms
        })
      });
      return true;
    }

    if (playerMatch && req.method === 'PATCH') {
      if (!requireAdminWrite(req, res)) return true;
      const id = decodeURIComponent(playerMatch[1]);
      guard(async () => {
        if (!allPlayerIds().includes(id)) {
          json(res, 404, { ok: false, message: 'Player not found.' }); return;
        }
        let body;
        try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false, message: 'Bad JSON body.' }); return; }
        const action = String(body.action || '');
        const before = playerSummary(id);

        if (action === 'rename' || action === 'reset-name') {
          const nextName = action === 'reset-name'
            ? ('Player ' + id.replace(/[^a-zA-Z0-9]/g, '').slice(-4).toUpperCase())
            : displayName(body.name);
          if (!nextName) {
            json(res, 400, { ok: false, message: 'Display name must be 2 to 40 characters.' }); return;
          }
          namesStore.doc.names[id] = nextName;
          namesStore.save();
          if (balancesStore.doc.accounts && balancesStore.doc.accounts[id]) {
            balancesStore.doc.accounts[id].name = nextName;
            balancesStore.save();
          }
          if (streaksStore.doc.accounts && streaksStore.doc.accounts[id]) {
            streaksStore.doc.accounts[id].name = nextName;
            streaksStore.save();
          }
          if (leaderboardStore.doc.players && leaderboardStore.doc.players[id]) {
            leaderboardStore.doc.players[id].name = nextName;
            leaderboardStore.save();
          }
          const after = playerSummary(id);
          appendAudit({
            action: 'player.' + action,
            target: id,
            reason: body.reason ? String(body.reason).slice(0, 200) : null,
            before: { name: before.name },
            after: { name: after.name },
            ip: clientIp(req)
          });
          json(res, 200, { ok: true, player: after });
          return;
        }

        if (action === 'ban') {
          const reason = cleanReason(body.reason);
          if (!reason) {
            json(res, 400, { ok: false, message: 'Enter a reason (at least 3 characters) to ban this player.' }); return;
          }
          settings.bans[id] = { bannedAt: Date.now(), reason, by: 'admin' };
          saveSettings();
          const after = playerSummary(id);
          appendAudit({
            action: 'player.ban',
            target: id,
            reason,
            before: { banned: before.banned },
            after: { banned: true, reason },
            ip: clientIp(req)
          });
          json(res, 200, { ok: true, player: after });
          return;
        }

        if (action === 'unban') {
          delete settings.bans[id];
          saveSettings();
          const after = playerSummary(id);
          appendAudit({
            action: 'player.unban',
            target: id,
            reason: body.reason ? String(body.reason).slice(0, 200) : 'Unbanned by admin',
            before: { banned: before.banned, banReason: before.banReason },
            after: { banned: false },
            ip: clientIp(req)
          });
          json(res, 200, { ok: true, player: after });
          return;
        }

        json(res, 400, { ok: false, message: 'Unknown player action.' });
      });
      return true;
    }

    // 4. Wallet Manual Credit / Debit
    if (pathname === '/api/admin/wallet/adjust' && req.method === 'POST') {
      if (!requireAdminWrite(req, res)) return true;
      guard(async () => {
        let body;
        try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false, message: 'Bad JSON body.' }); return; }
        const accountId = String(body.accountId || '').trim();
        const direction = String(body.direction || '');
        const bucket = String(body.bucket || '');
        const amountKobo = validIntKobo(body.amountKobo, MIN_WALLET_ADJUST_KOBO, MAX_WALLET_ADJUST_KOBO);
        const reason = cleanReason(body.reason);
        if (!accountId || String(accountId).startsWith('g_') || !allPlayerIds().includes(accountId)) {
          json(res, 404, { ok: false, message: 'Player account not found.' }); return;
        }
        if (!['credit', 'debit'].includes(direction)) {
          json(res, 400, { ok: false, message: 'Direction must be credit or debit.' }); return;
        }
        if (!['funded', 'winnings'].includes(bucket)) {
          json(res, 400, { ok: false, message: 'Bucket must be funded or winnings.' }); return;
        }
        if (amountKobo === null) {
          json(res, 400, { ok: false, message: 'Amount must be whole kobo between ₦1 and ₦500,000.' }); return;
        }
        if (!reason) {
          json(res, 400, { ok: false, message: 'A reason (3 to 200 characters) is required.' }); return;
        }

        const out = await withBalanceLock(() => {
          const acct = balanceAccount(accountId, namesStore.doc.names[accountId] || '');
          const beforeBal = {
            balanceKobo: balanceOf(accountId),
            fundedKobo: fundedOf(accountId),
            withdrawableKobo: Math.max(0, balanceOf(accountId) - fundedOf(accountId))
          };
          if (direction === 'debit') {
            if (bucket === 'funded' && beforeBal.fundedKobo < amountKobo) {
              return { status: 400, body: { ok: false, message: 'Funded balance is only ' + naira(beforeBal.fundedKobo) + '.' } };
            }
            if (bucket === 'winnings' && beforeBal.withdrawableKobo < amountKobo) {
              return { status: 400, body: { ok: false, message: 'Winnings balance is only ' + naira(beforeBal.withdrawableKobo) + '.' } };
            }
            if (beforeBal.balanceKobo < amountKobo) {
              return { status: 400, body: { ok: false, message: 'Total balance is only ' + naira(beforeBal.balanceKobo) + '.' } };
            }
          }
          const deltaKobo = direction === 'credit' ? amountKobo : -amountKobo;
          const entryId = 'admin-' + direction + ':' + String(body.key || (Date.now() + '-' + crypto.randomBytes(4).toString('hex')));
          const existed = (acct.ledger || []).some((e) => e.id === entryId);
          const entry = ledgerMove(accountId, {
            id: entryId,
            kind: direction === 'credit' ? 'admin-credit' : 'admin-debit',
            deltaKobo,
            roomCode: 'ADMIN',
            name: acct.name,
            email: acct.email || null,
            why: reason,
            note: 'bucket:' + bucket,
            fundedPartKobo: bucket === 'funded' ? amountKobo : 0
          });
          if (!entry) {
            return { status: 400, body: { ok: false, message: 'Could not apply wallet adjustment.' } };
          }
          if (!existed && bucket === 'funded') {
            adjustFunded(accountId, deltaKobo);
          }
          const afterBal = {
            balanceKobo: balanceOf(accountId),
            fundedKobo: fundedOf(accountId),
            withdrawableKobo: Math.max(0, balanceOf(accountId) - fundedOf(accountId))
          };
          return {
            status: 200,
            beforeBal,
            afterBal,
            body: { ok: true, entry, balance: afterBal }
          };
        });

        if (out.status === 200) {
          appendAudit({
            action: 'wallet.' + direction,
            target: accountId,
            reason,
            before: out.beforeBal,
            after: Object.assign({ bucket, amountKobo }, out.afterBal),
            ip: clientIp(req)
          });
        }
        json(res, out.status, out.body);
      });
      return true;
    }

    // 5a. Paystack payouts for one withdrawal
    const psMatch = pathname.match(/^\/api\/admin\/withdrawals\/([^/]+)\/paystack\/(preview|send|check|otp|resend-otp)$/);
    if (psMatch && req.method === 'POST') {
      if (!adminPayouts) { json(res, 503, { ok: false, message: 'Paystack payouts are not set up.' }); return true; }
      if (!requireAdminWrite(req, res)) return true;
      const wdId = decodeURIComponent(psMatch[1]);
      const op = psMatch[2];
      const ip = clientIp(req);
      if (!allow('admin-paystack:' + ip, 30, 60 * 1000)) {
        json(res, 429, { ok: false, error: 'rate', message: 'Too many Paystack payout actions. Wait a moment and try again.' });
        return true;
      }
      guard(async () => {
        let body = {};
        try { body = (await readJson(req)) || {}; } catch (e) { body = {}; }
        let out;
        if (op === 'preview') out = await adminPayouts.preview(wdId, ip);
        else if (op === 'send') out = await adminPayouts.send(wdId, ip);
        else if (op === 'check') out = await adminPayouts.check(wdId, ip);
        else if (op === 'otp') out = await adminPayouts.finalizeOtp(wdId, body.otp, ip);
        else out = await adminPayouts.resendOtp(wdId, ip);
        json(res, out.status, out.body);
      });
      return true;
    }

    // 5. Withdrawals
    if (pathname === '/api/admin/withdrawals' && req.method === 'GET') {
      if (!requireAdminRead(req, res)) return true;
      const statusFilter = String(url.searchParams.get('status') || 'all');
      let rows = Object.values(balancesStore.doc.withdrawals || {})
        .map(withdrawalRow)
        .sort((a, b) => (b.requestedAt || 0) - (a.requestedAt || 0));
      if (statusFilter !== 'all') {
        rows = rows.filter((r) => r.status === statusFilter);
      }
      if (!adminPayouts) { json(res, 200, { ok: true, withdrawals: rows }); return true; }
      guard(async () => {
        const bal = await adminPayouts.balance(url.searchParams.get('fresh') === '1');
        json(res, 200, { ok: true, withdrawals: rows, paystackBalance: bal, paystackPayouts: adminPayouts.enabled });
      });
      return true;
    }

    const wdMatch = pathname.match(/^\/api\/admin\/withdrawals\/([^/]+)\/status$/);
    if (wdMatch && req.method === 'POST') {
      if (!requireAdminWrite(req, res)) return true;
      const wdId = decodeURIComponent(wdMatch[1]);
      guard(async () => {
        let body;
        try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false, message: 'Bad JSON body.' }); return; }
        const nextStatus = String(body.status || '');
        if (!['processing', 'paid', 'returned'].includes(nextStatus)) {
          json(res, 400, { ok: false, message: 'Status must be processing, paid, or returned.' }); return;
        }
        const out = await withBalanceLock(() => {
          const w = (balancesStore.doc.withdrawals || {})[wdId] ||
            Object.values(balancesStore.doc.withdrawals || {}).find((x) => x.payoutId === wdId);
          if (!w) return { status: 404, body: { ok: false, message: 'Withdrawal not found.' } };
          if (adminPayouts && adminPayouts.inFlight(w)) {
            return { status: 409, body: { ok: false, message: 'Paystack is handling this withdrawal (' + w.ps.state + '). Use Check status instead.' } };
          }
          const cur = normalizedWithdrawalStatus(w);
          const before = { status: cur, rawStatus: w.status, paidAt: w.paidAt || null, note: w.note || null };

          if (nextStatus === 'processing') {
            if (cur === 'paid' || cur === 'returned') {
              return { status: 409, body: { ok: false, message: 'Cannot move a ' + cur + ' withdrawal to processing.' } };
            }
            w.status = 'processing';
            w.updatedAt = Date.now();
            if (body.note) w.note = String(body.note).slice(0, 200);
            balancesStore.save();
            return { status: 200, before, after: { status: 'processing', updatedAt: w.updatedAt }, body: { ok: true, withdrawal: withdrawalRow(w) } };
          }

          if (nextStatus === 'paid') {
            if (cur === 'returned') {
              return { status: 409, body: { ok: false, message: 'This withdrawal was already returned to wallet.' } };
            }
            if (cur === 'paid') {
              return { status: 200, before, after: before, body: { ok: true, already: true, withdrawal: withdrawalRow(w) } };
            }
            const now = Date.now();
            w.status = 'paid';
            w.paidAt = now;
            w.updatedAt = now;
            if (body.note) w.note = String(body.note).slice(0, 200);
            if (w.payoutId) {
              try { payouts.markManual(w.payoutId, body.note || 'Paid by house'); } catch (e) {}
            }
            balancesStore.save();
            return { status: 200, before, after: { status: 'paid', paidAt: now }, body: { ok: true, withdrawal: withdrawalRow(w) } };
          }

          // nextStatus === 'returned'
          const reason = cleanReason(body.reason || body.note);
          if (!reason) {
            return { status: 400, body: { ok: false, message: 'A reason (at least 3 characters) is required to return a withdrawal.' } };
          }
          if (cur === 'paid') {
            return { status: 409, body: { ok: false, message: 'This withdrawal was already paid and cannot be returned.' } };
          }
          if (cur === 'failed') {
            return { status: 200, before, after: before, body: { ok: true, already: true, withdrawal: withdrawalRow(w), balanceKobo: balanceOf(w.accountId) } };
          }
          if (cur === 'returned') {
            return { status: 200, before, after: before, body: { ok: true, already: true, withdrawal: withdrawalRow(w), balanceKobo: balanceOf(w.accountId) } };
          }
          const now = Date.now();
          w.status = 'rejected';
          w.rejectedAt = now;
          w.updatedAt = now;
          w.note = reason;
          const entry = ledgerMove(w.accountId, {
            id: 'withdraw-reject:' + w.id,
            kind: 'withdraw-rejected',
            deltaKobo: w.amountKobo,
            roomCode: 'WALLET',
            gameKey: 'withdraw-' + w.id,
            why: 'Withdrawal returned to winnings: ' + reason
          });
          // Returns to winnings (withdrawable), NOT funded!
          balancesStore.save();
          return {
            status: 200,
            before,
            after: { status: 'returned', rejectedAt: now, reason, balanceKobo: balanceOf(w.accountId), withdrawableKobo: Math.max(0, balanceOf(w.accountId) - fundedOf(w.accountId)) },
            body: { ok: true, withdrawal: withdrawalRow(w), entry, balanceKobo: balanceOf(w.accountId) }
          };
        });

        if (out.status === 200 && !out.body.already) {
          appendAudit({
            action: 'withdrawal.' + nextStatus,
            target: wdId,
            reason: body.reason || body.note || null,
            before: out.before,
            after: out.after,
            ip: clientIp(req)
          });
        }
        json(res, out.status, out.body);
      });
      return true;
    }

    // 6. Rooms / Tables
    if (pathname === '/api/admin/rooms' && req.method === 'GET') {
      if (!requireAdminRead(req, res)) return true;
      const statusFilter = String(url.searchParams.get('status') || 'all');
      const now = Date.now();
      let list = [...rooms.values()].sort((a, b) => b.createdAt - a.createdAt);
      if (statusFilter !== 'all') list = list.filter((r) => r.status === statusFilter);
      const rows = list.slice(0, 100).map((r) => {
        const lastAt = roomLastActivityAt(r);
        const isStaleFree = r.stakeNaira === 0 && (r.status === 'playing' || r.status === 'lobby') && !!lastAt && (now - lastAt > FREE_IDLE_MS);
        return {
          code: r.code,
          status: r.status,
          stakeNaira: r.stakeNaira,
          maxPlayers: r.maxPlayers,
          quickMatch: !!r.quickMatch,
          isPrivate: !!r.isPrivate,
          players: r.players.map((p) => ({
            id: p.id, name: p.name, isBot: !!p.isBot, paid: !!p.paid, connected: !!p.connected
          })),
          winnerName: r.winnerId ? ((playerById(r, r.winnerId) || {}).name || null) : null,
          prizeKobo: r.prizeKobo || 0,
          voidReason: r.voidReason || null,
          createdAt: r.createdAt,
          lastActivityAt: lastAt || r.createdAt,
          isStaleFree
        };
      });
      json(res, 200, { ok: true, rooms: rows });
      return true;
    }

    if (pathname === '/api/admin/rooms/close-stale-free' && req.method === 'POST') {
      if (!requireAdminWrite(req, res)) return true;
      guard(async () => {
        let body = {};
        try { body = await readJson(req); } catch (e) { body = {}; }
        const now = Date.now();
        const closed = [];
        for (const room of rooms.values()) {
          if (closeIdleFreeRoom(room, now)) {
            closed.push(room.code);
          }
        }
        appendAudit({
          action: 'rooms.close-stale-free',
          target: 'free-tables',
          reason: body.reason ? String(body.reason).slice(0, 200) : 'Close stale free tables',
          before: null,
          after: { count: closed.length, codes: closed },
          ip: clientIp(req)
        });
        json(res, 200, { ok: true, count: closed.length, codes: closed, message: closed.length ? ('Closed ' + closed.length + ' stale free table(s).') : 'No stale free tables to close.' });
      });
      return true;
    }

    const roomDetailMatch = pathname.match(/^\/api\/admin\/rooms\/([A-Za-z0-9]+)$/);
    if (roomDetailMatch && req.method === 'GET') {
      if (!requireAdminRead(req, res)) return true;
      const room = rooms.get(roomDetailMatch[1].toUpperCase());
      if (!room) { json(res, 404, { ok: false, message: 'Room not found.' }); return true; }
      json(res, 200, {
        ok: true,
        room: {
          code: room.code,
          status: room.status,
          stakeNaira: room.stakeNaira,
          maxPlayers: room.maxPlayers,
          quickMatch: !!room.quickMatch,
          rules: room.rules,
          rulesLocked: !!room.rulesLocked,
          players: room.players.map((p) => ({
            id: p.id, name: p.name, email: p.email || null, isBot: !!p.isBot,
            paid: !!p.paid, connected: !!p.connected, paymentRef: p.paymentRef || null,
            balanceStakeKobo: p.balanceStakeKobo || 0
          })),
          winnerName: room.winnerId ? ((playerById(room, room.winnerId) || {}).name || null) : null,
          prizeKobo: room.prizeKobo || 0,
          voidReason: room.voidReason || null,
          createdAt: room.createdAt,
          lastActivityAt: roomLastActivityAt(room),
          audit: (room.audit || []).slice(-30)
        }
      });
      return true;
    }

    const roomCancelMatch = pathname.match(/^\/api\/admin\/rooms\/([A-Za-z0-9]+)\/cancel$/);
    if (roomCancelMatch && req.method === 'POST') {
      if (!requireAdminWrite(req, res)) return true;
      const code = roomCancelMatch[1].toUpperCase();
      guard(async () => {
        let body;
        try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false, message: 'Bad JSON body.' }); return; }
        const reason = cleanReason(body.reason);
        if (!reason) {
          json(res, 400, { ok: false, message: 'A reason (at least 3 characters) is required to cancel a table.' }); return;
        }
        const out = await withBalanceLock(() => {
          const room = rooms.get(code);
          if (!room) return { status: 404, body: { ok: false, message: 'Room not found.' } };
          if (room.status === 'finished' || room.status === 'cancelled') {
            return { status: 409, body: { ok: false, message: 'Table is already ' + room.status + '.' } };
          }
          const before = { status: room.status, stakeNaira: room.stakeNaira, paidCount: room.players.filter((p) => p.paid).length };
          if (room.status === 'playing' && room.game && !room.game.finished) {
            if (room.stakeNaira > 0) {
              voidStakedRoom(room, 'Cancelled by admin: ' + reason, 'admin-cancel', 'admin');
            } else {
              room.status = 'cancelled';
              room.voidReason = 'Cancelled by admin: ' + reason;
              room.game.finished = true;
              room.game.finishReason = 'voided';
              room.game.winnerId = null;
              room.winnerId = null;
              room.turnDeadline = null;
              auditRoom(room, 'admin-cancelled', { reason });
              announceRoom(room, 'voided', room.voidReason, null);
              persistRooms();
              broadcast(room);
            }
          } else {
            // Lobby cancel with refunds through existing refund helpers
            for (const p of room.players) {
              if (p.isBot) continue;
              if (p.paid && p.paymentRef) queueRefund(room, p, p.paymentRef, 'Table cancelled by admin: ' + reason);
              else releaseBalanceStake(room, p, 'Table cancelled by admin: ' + reason);
            }
            room.status = 'cancelled';
            room.voidReason = 'Cancelled by admin: ' + reason;
            auditRoom(room, 'admin-cancelled', { reason });
            announceRoom(room, 'voided', room.voidReason, null);
            persistRooms();
            broadcast(room);
          }
          return {
            status: 200,
            before,
            after: { status: room.status, voidReason: room.voidReason },
            body: { ok: true, code: room.code, status: room.status, message: 'Table ' + room.code + ' cancelled and any paid stakes refunded.' }
          };
        });
        if (out.status === 200) {
          appendAudit({
            action: 'room.cancel',
            target: code,
            reason,
            before: out.before,
            after: out.after,
            ip: clientIp(req)
          });
        }
        json(res, out.status, out.body);
      });
      return true;
    }

    // 7. Quick Match Settings
    if (pathname === '/api/admin/settings/quick-match' && req.method === 'GET') {
      if (!requireAdminRead(req, res)) return true;
      json(res, 200, {
        ok: true,
        quickMatch: settings.quickMatch,
        housePercent: HOUSE,
        housePercentReadOnly: true
      });
      return true;
    }

    if (pathname === '/api/admin/settings/quick-match' && req.method === 'PUT') {
      if (!requireAdminWrite(req, res)) return true;
      guard(async () => {
        let body;
        try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false, message: 'Bad JSON body.' }); return; }
        if (!Array.isArray(body.stakes) || !body.stakes.length || body.stakes.length > 12) {
          json(res, 400, { ok: false, message: 'Provide 1 to 12 allowed stakes.' }); return;
        }
        const stakesSet = new Set();
        for (const v of body.stakes) {
          const n = Number(v);
          if (!Number.isInteger(n) || (n !== 0 && (n < 100 || n > 50000))) {
            json(res, 400, { ok: false, message: 'Each stake must be 0 (Free) or a whole Naira amount from ₦100 to ₦50,000.' }); return;
          }
          stakesSet.add(n);
        }
        if (!Array.isArray(body.playerCounts) || !body.playerCounts.length) {
          json(res, 400, { ok: false, message: 'Pick at least one player count (2, 3, or 4).' }); return;
        }
        const countsSet = new Set();
        for (const c of body.playerCounts) {
          const n = Number(c);
          if (![2, 3, 4].includes(n)) {
            json(res, 400, { ok: false, message: 'Player counts must be 2, 3, or 4.' }); return;
          }
          countsSet.add(n);
        }
        const before = JSON.parse(JSON.stringify(settings.quickMatch));
        settings.quickMatch = {
          stakes: [...stakesSet].sort((a, b) => a - b),
          playerCounts: [...countsSet].sort((a, b) => a - b)
        };
        saveSettings();
        appendAudit({
          action: 'settings.quick-match',
          target: 'quickMatch',
          before,
          after: settings.quickMatch,
          ip: clientIp(req)
        });
        json(res, 200, { ok: true, quickMatch: settings.quickMatch, housePercent: HOUSE });
      });
      return true;
    }

    // 8. Gifts
    if (pathname === '/api/admin/gifts' && req.method === 'GET') {
      if (!requireAdminRead(req, res)) return true;
      const q = String(url.searchParams.get('q') || '').trim().toLowerCase();
      const status = String(url.searchParams.get('status') || 'all');
      const rows = [];
      for (const [giftKey, g] of Object.entries(balancesStore.doc.gifts || {})) {
        const fromName = (namesStore.doc.names && namesStore.doc.names[g.from]) || g.from;
        const toName = (namesStore.doc.names && namesStore.doc.names[g.to]) || g.to;
        const revCheck = canReverseGift(giftKey, g);
        const st = g.reversedAt ? 'reversed' : 'active';
        rows.push({
          giftKey,
          from: g.from,
          fromName,
          to: g.to,
          toName,
          amountKobo: g.amountKobo,
          note: g.note || null,
          at: g.at,
          status: st,
          reversedAt: g.reversedAt || null,
          reverseReason: g.reverseReason || null,
          canReverse: revCheck.ok,
          cannotReverseReason: revCheck.reason
        });
      }
      if (status === 'refused' || status === 'all') {
        for (const a of (balancesStore.doc.giftAudit || [])) {
          if (!a.refused) continue;
          rows.push({
            giftKey: null,
            from: a.from,
            fromName: (namesStore.doc.names && namesStore.doc.names[a.from]) || a.from || 'Player',
            to: a.to,
            toName: (namesStore.doc.names && namesStore.doc.names[a.to]) || a.to || 'Player',
            amountKobo: a.amountKobo || 0,
            note: a.reason || a.note || null,
            at: a.at,
            status: 'refused',
            canReverse: false,
            cannotReverseReason: 'Refused gift'
          });
        }
      }
      let filtered = rows;
      if (status !== 'all') filtered = filtered.filter((r) => r.status === status);
      if (q) {
        filtered = filtered.filter((r) =>
          r.fromName.toLowerCase().includes(q) ||
          r.toName.toLowerCase().includes(q) ||
          String(r.note || '').toLowerCase().includes(q)
        );
      }
      filtered.sort((a, b) => (b.at || 0) - (a.at || 0));
      json(res, 200, { ok: true, gifts: filtered.slice(0, 200) });
      return true;
    }

    const giftRevMatch = pathname.match(/^\/api\/admin\/gifts\/([^/]+)\/reverse$/);
    if (giftRevMatch && req.method === 'POST') {
      if (!requireAdminWrite(req, res)) return true;
      const giftKey = decodeURIComponent(giftRevMatch[1]);
      guard(async () => {
        let body;
        try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false, message: 'Bad JSON body.' }); return; }
        const reason = cleanReason(body.reason);
        if (!reason) {
          json(res, 400, { ok: false, message: 'A reason (at least 3 characters) is required to reverse a gift.' }); return;
        }
        const out = await withBalanceLock(() => {
          const gift = (balancesStore.doc.gifts || {})[giftKey];
          if (!gift) return { status: 404, body: { ok: false, message: 'Gift not found.' } };
          const check = canReverseGift(giftKey, gift);
          if (!check.ok) return { status: 409, body: { ok: false, message: check.reason } };

          const senderAcct = balanceAccount(gift.from);
          const origOut = (senderAcct.ledger || []).find((e) => e.id === 'gift-out:' + giftKey);
          const restoreFunded = origOut ? (origOut.fundedPartKobo || 0) : 0;

          const debit = ledgerMove(gift.to, {
            id: 'gift-rev-out:' + giftKey,
            kind: 'gift-reversed',
            deltaKobo: -gift.amountKobo,
            roomCode: 'ADMIN',
            why: 'Gift reversed by admin: ' + reason
          });
          if (!debit) return { status: 409, body: { ok: false, message: 'Recipient balance could not cover reversal.' } };
          adjustFunded(gift.to, -gift.amountKobo);

          const credit = ledgerMove(gift.from, {
            id: 'gift-rev-in:' + giftKey,
            kind: 'gift-reversed',
            deltaKobo: gift.amountKobo,
            roomCode: 'ADMIN',
            fundedPartKobo: restoreFunded,
            why: 'Gift reversed by admin: ' + reason
          });
          if (credit && restoreFunded > 0) adjustFunded(gift.from, restoreFunded);

          gift.reversedAt = Date.now();
          gift.reverseReason = reason;
          balancesStore.save();
          return {
            status: 200,
            before: { status: 'active', amountKobo: gift.amountKobo, from: gift.from, to: gift.to },
            after: { status: 'reversed', reversedAt: gift.reversedAt, reason },
            body: { ok: true, giftKey, message: 'Gift reversed and returned to sender.' }
          };
        });
        if (out.status === 200) {
          appendAudit({
            action: 'gift.reverse',
            target: giftKey,
            reason,
            before: out.before,
            after: out.after,
            ip: clientIp(req)
          });
        }
        json(res, out.status, out.body);
      });
      return true;
    }

    // 9. Tease Presets & Emoji List
    if (pathname === '/api/admin/settings/teases' && req.method === 'GET') {
      if (!requireAdminRead(req, res)) return true;
      json(res, 200, { ok: true, teases: settings.teases });
      return true;
    }

    if (pathname === '/api/admin/settings/teases' && req.method === 'PUT') {
      if (!requireAdminWrite(req, res)) return true;
      guard(async () => {
        let body;
        try { body = await readJson(req); } catch (e) { json(res, 400, { ok: false, message: 'Bad JSON body.' }); return; }
        const presetsIn = body.presets !== undefined ? body.presets : settings.teases.presets;
        const emojisIn = body.emojis !== undefined ? body.emojis : settings.teases.emojis;
        if (!Array.isArray(presetsIn) || !presetsIn.length || presetsIn.length > 40) {
          json(res, 400, { ok: false, message: 'Provide between 1 and 40 tease presets.' }); return;
        }
        const presets = [];
        for (const item of presetsIn) {
          const s = String(item == null ? '' : item).replace(/\s+/g, ' ').trim();
          if (s.length < 2 || s.length > 100 || /[\u0000-\u001f]/.test(s)) {
            json(res, 400, { ok: false, message: 'Each tease line must be 2 to 100 characters.' }); return;
          }
          presets.push(s);
        }
        if (!Array.isArray(emojisIn) || !emojisIn.length || emojisIn.length > 20) {
          json(res, 400, { ok: false, message: 'Provide between 1 and 20 emoji reactions.' }); return;
        }
        const emojis = [];
        for (const item of emojisIn) {
          const s = String(item == null ? '' : item).trim();
          if (s.length < 1 || s.length > 8 || /[\u0000-\u001f]/.test(s)) {
            json(res, 400, { ok: false, message: 'Each emoji reaction must be 1 to 8 characters.' }); return;
          }
          emojis.push(s);
        }
        const before = JSON.parse(JSON.stringify(settings.teases));
        settings.teases = { presets, emojis };
        saveSettings();
        appendAudit({
          action: 'settings.teases',
          target: 'teases',
          before: { presetCount: before.presets.length, emojis: before.emojis },
          after: { presetCount: presets.length, emojis },
          ip: clientIp(req)
        });
        json(res, 200, { ok: true, teases: settings.teases });
      });
      return true;
    }

    // 10. Audit Log
    if (pathname === '/api/admin/audit' && req.method === 'GET') {
      if (!requireAdminRead(req, res)) return true;
      const limit = Number(url.searchParams.get('limit') || 100);
      const action = url.searchParams.get('action') || '';
      const q = url.searchParams.get('q') || '';
      json(res, 200, { ok: true, entries: readAudit({ limit, action, q }) });
      return true;
    }

    return false;
  }

  return {
    getSettings: () => settings,
    publicCupMeta,
    cupWeekKey,
    prevCupWeekKey,
    cupStandingsForWeek,
    cupPrizeNote,
    formatWeekRange,
    previewWeeklyCup,
    awardWeeklyCup,
    maybeAutoAwardJustEndedWeek,
    previewUndoWeeklyCup,
    undoWeeklyCup,
    isBanned,
    checkOrigin,
    appendAudit,
    readAudit,
    handleRequest
  };
}

module.exports = { createAdminOps, DEFAULT_TEASE_PRESETS, DEFAULT_TEASE_EMOJIS };
