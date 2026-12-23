import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createAdminOps } = require('../admin-ops');

function makeFixture(opts = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'whot-cup-unit-'));
  const accounts = opts.accounts || {
    u1: { accountId: 'u1', name: 'Ada', balanceKobo: 0, fundedKobo: 0, ledger: [] },
    u2: { accountId: 'u2', name: 'Tunde', balanceKobo: 0, fundedKobo: 0, ledger: [] },
    u3: { accountId: 'u3', name: 'Sade', balanceKobo: 0, fundedKobo: 0, ledger: [] }
  };
  const streaks = opts.streaks || {
    accounts: {
      u1: { accountId: 'u1', name: 'Ada', weekly: { weekKey: '2026-12-14', wins: 5, games: 6 }, badges: [], updatedAt: 100 },
      u2: { accountId: 'u2', name: 'Tunde', weekly: { weekKey: '2026-12-14', wins: 3, games: 5 }, badges: [], updatedAt: 200 },
      u3: { accountId: 'u3', name: 'Sade', weekly: { weekKey: '2026-12-14', wins: 2, games: 2 }, badges: [], updatedAt: 300 }
    },
    weeklyCupWinners: {}
  };
  const names = {};
  for (const [id, a] of Object.entries(accounts)) names[id] = a.name;

  const ops = createAdminOps({
    DATA_DIR: tmp, HOUSE: 10, FREE_IDLE_MS: 43200000, payMode: 'test',
    rooms: new Map(), sockets: new Map(), presence: new Map(),
    namesStore: { doc: { names }, save() {} },
    detailsStore: { doc: { accounts: {} }, save() {} },
    leaderboardStore: { doc: { players: {} }, save() {} },
    streaksStore: { doc: streaks, save() { return true; } },
    balancesStore: { doc: { accounts, withdrawals: {}, gifts: {}, giftAudit: [] }, save() { return true; } },
    payouts: { get() { return null; } },
    balanceAccount: (id) => accounts[id],
    balanceOf: (id) => accounts[id] ? accounts[id].balanceKobo : 0,
    fundedOf: (id) => accounts[id] ? accounts[id].fundedKobo : 0,
    adjustFunded: (id, d) => { accounts[id].fundedKobo += d; return accounts[id].fundedKobo; },
    ledgerMove: (id, entry) => {
      const a = accounts[id];
      const ex = a.ledger.find((e) => e.id === entry.id);
      if (ex) return ex;
      a.balanceKobo += entry.deltaKobo;
      const row = Object.assign({ balanceAfterKobo: a.balanceKobo, at: Date.now() }, entry);
      a.ledger.push(row);
      return row;
    },
    withBalanceLock: (fn) => fn(),
    bankDetailsFor: () => null,
    referralStats: () => null,
    displayName: (v) => v,
    naira: (k) => '₦' + Math.floor(k / 100).toLocaleString('en-US'),
    lagosDay: () => opts.today || '2026-12-23',
    dayNumber: (d) => Math.round(Date.UTC(...d.split('-').map((x, i) => i === 1 ? Number(x) - 1 : Number(x))) / 86400000),
    awardBadge: (p, id) => { if (!p.badges.some((b) => b.id === id)) p.badges.push({ id, at: Date.now() }); },
    voidStakedRoom: () => {}, queueRefund: () => {}, releaseBalanceStake: () => {},
    closeIdleFreeRoom: () => false, roomLastActivityAt: () => 0, persistRooms: () => {},
    broadcast: () => {}, auditRoom: () => {}, announceRoom: () => {},
    adminToken: () => 'tok', adminOk: () => true, clientIp: () => '127.0.0.1',
    allow: () => true, readJson: async () => ({}), json: () => {}, moneyView: () => ({}), playerById: () => null
  });
  return { tmp, accounts, streaks, ops, cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

test('awardWeeklyCup is idempotent per week, enforces minGames, and credits funded (non-withdrawable) balance', () => {
  const { accounts, streaks, ops, cleanup } = makeFixture();
  try {
    ops.getSettings().weeklyCup.rewards = { enabled: true, place1Kobo: 200000, place2Kobo: 100000, place3Kobo: 50000 };
    ops.getSettings().weeklyCup.minGames = 3;
    ops.getSettings().weeklyCup.badgePlaces = 3;

    // Preview matches actual award (u3 has only 2 games < minGames 3, so excluded!)
    const prev = ops.previewWeeklyCup('2026-12-14');
    assert.equal(prev.isJustEnded, true);
    assert.equal(prev.winners.length, 2);
    assert.equal(prev.winners[0].accountId, 'u1');
    assert.equal(prev.winners[0].rewardKobo, 200000);
    assert.equal(prev.winners[1].accountId, 'u2');
    assert.equal(prev.winners[1].rewardKobo, 100000);
    assert.equal(prev.excluded.length, 1);
    assert.equal(prev.excluded[0].accountId, 'u3');

    const first = ops.awardWeeklyCup('2026-12-14', 'admin');
    assert.equal(first.ok, true);
    assert.equal(first.alreadyAwarded, false);
    assert.equal(first.newCredits, 2);
    assert.equal(first.winner.places.length, prev.winners.length);
    assert.equal(accounts.u1.balanceKobo, 200000);
    assert.equal(accounts.u1.fundedKobo, 200000, 'reward must be funded (non-withdrawable)');
    assert.equal(accounts.u2.balanceKobo, 100000);
    assert.equal(accounts.u2.fundedKobo, 100000);
    assert.equal(accounts.u3.balanceKobo, 0, 'u3 had fewer than minGames so gets nothing');
    assert.ok(streaks.accounts.u1.badges.some((b) => b.id === 'weekly-cup'));
    assert.ok(streaks.accounts.u2.badges.some((b) => b.id === 'weekly-cup'));
    assert.equal(streaks.accounts.u3.badges.some((b) => b.id === 'weekly-cup'), false);

    // Re-award same week -> strictly idempotent, no double credit!
    const second = ops.awardWeeklyCup('2026-12-14', 'admin');
    assert.equal(second.ok, true);
    assert.equal(second.alreadyAwarded, true);
    assert.equal(second.newCredits, 0);
    assert.equal(accounts.u1.balanceKobo, 200000);
    assert.equal(accounts.u1.fundedKobo, 200000);
    assert.equal(accounts.u2.balanceKobo, 100000);
  } finally {
    cleanup();
  }
});

test('never auto-awards past weeks by default; rejects awarding older or current week', () => {
  const { accounts, streaks, ops, cleanup } = makeFixture({
    streaks: {
      accounts: {
        u1: { accountId: 'u1', name: 'Ada', weekly: { weekKey: '2026-12-07', wins: 8, games: 10 }, badges: [], updatedAt: 100 },
        u2: { accountId: 'u2', name: 'Tunde', weekly: { weekKey: '2026-12-14', wins: 4, games: 5 }, badges: [], updatedAt: 200 }
      },
      weeklyCupWinners: {}
    }
  });
  try {
    // Default autoAward is false -> maybeAutoAwardJustEndedWeek does NOTHING
    assert.equal(ops.getSettings().weeklyCup.autoAward, false);
    const autoRes = ops.maybeAutoAwardJustEndedWeek();
    assert.equal(autoRes, null);
    assert.deepEqual(streaks.weeklyCupWinners, {});
    assert.equal(streaks.accounts.u1.badges.length, 0);
    assert.equal(streaks.accounts.u2.badges.length, 0);

    // Cannot award an older past week (2026-12-07) or current week (2026-12-21)
    const oldTry = ops.awardWeeklyCup('2026-12-07', 'admin');
    assert.equal(oldTry.ok, false);
    assert.equal(oldTry.error, 'not-just-ended');

    const curTry = ops.awardWeeklyCup('2026-12-21', 'admin');
    assert.equal(curTry.ok, false);
    assert.equal(curTry.error, 'not-just-ended');

    // Opt-in autoAward awards ONLY the just-ended week (2026-12-14), NEVER earlier week (2026-12-07)
    ops.getSettings().weeklyCup.autoAward = true;
    ops.getSettings().weeklyCup.rewards = { enabled: true, place1Kobo: 100000, place2Kobo: 0, place3Kobo: 0 };
    const autoOn = ops.maybeAutoAwardJustEndedWeek();
    assert.ok(autoOn);
    assert.equal(autoOn.weekKey, '2026-12-14');
    assert.equal(autoOn.accountId, 'u2');
    assert.equal(streaks.weeklyCupWinners['2026-12-07'], undefined, 'earlier week must NEVER be backfilled');
    assert.equal(streaks.accounts.u1.badges.length, 0, 'earlier week player must NOT get badge');
    assert.equal(accounts.u2.balanceKobo, 100000);

    // Running again is a no-op
    ops.maybeAutoAwardJustEndedWeek();
    assert.equal(accounts.u2.balanceKobo, 100000);
  } finally {
    cleanup();
  }
});

test('undoWeeklyCup removes badges and takes back ONLY unspent prize credit', () => {
  const { accounts, streaks, ops, cleanup } = makeFixture();
  try {
    ops.getSettings().weeklyCup.rewards = { enabled: true, place1Kobo: 200000, place2Kobo: 100000, place3Kobo: 0 };
    const awarded = ops.awardWeeklyCup('2026-12-14', 'admin');
    assert.equal(awarded.ok, true);
    assert.equal(accounts.u1.balanceKobo, 200000);
    assert.equal(accounts.u2.balanceKobo, 100000);

    // Simulate u1 spending ₦800 (80,000 kobo) of their ₦2,000 funded prize; u2 spent nothing
    accounts.u1.balanceKobo -= 80000;
    accounts.u1.fundedKobo -= 80000;

    // Preview undo shows exact unspent reclaim vs already spent
    const up = ops.previewUndoWeeklyCup('2026-12-14');
    assert.equal(up.ok, true);
    assert.equal(up.badgesToRemove, 2);
    assert.equal(up.totalReclaimKobo, 220000); // u1 120,000 + u2 100,000
    assert.equal(up.totalSpentKobo, 80000);    // u1 80,000 spent

    // Execute undo
    const undone = ops.undoWeeklyCup('2026-12-14', 'Wrong week awarded', 'admin');
    assert.equal(undone.ok, true);
    assert.equal(undone.badgesRemoved, 2);
    assert.equal(undone.totalReclaimedKobo, 220000);
    assert.equal(undone.totalUnrecoverableKobo, 80000);
    assert.equal(accounts.u1.balanceKobo, 0);
    assert.equal(accounts.u1.fundedKobo, 0);
    assert.equal(accounts.u2.balanceKobo, 0);
    assert.equal(accounts.u2.fundedKobo, 0);
    assert.equal(streaks.accounts.u1.badges.some((b) => b.id === 'weekly-cup'), false);
    assert.equal(streaks.accounts.u2.badges.some((b) => b.id === 'weekly-cup'), false);
    assert.equal(streaks.weeklyCupWinners['2026-12-14'], undefined);
  } finally {
    cleanup();
  }
});

test('admin CSS prevents iOS input zoom (>=16px) and avoids Monopoly/developer copy', () => {
  const css = fs.readFileSync(path.join(process.cwd(), 'public/admin.css'), 'utf8');
  const js = fs.readFileSync(path.join(process.cwd(), 'public/admin.js'), 'utf8');
  assert.match(css, /font-size:\s*16px\s*!important/, 'admin inputs must be >=16px to prevent iOS Safari zoom');
  assert.equal(/Idempotent per week/i.test(js), false, 'no developer wording in Weekly Cup UI');
  assert.equal(/Award current week/i.test(js), false, 'must not offer Award current week button');
  assert.equal(/monopoly/i.test(js), false, 'never use forbidden word');
});
