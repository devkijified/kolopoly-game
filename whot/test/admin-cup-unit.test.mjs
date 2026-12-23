import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createAdminOps } = require('../admin-ops');

test('awardWeeklyCup is idempotent per week and credits funded (non-withdrawable) wallet balance', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'whot-cup-unit-'));
  try {
    const accounts = {
      u1: { accountId: 'u1', name: 'Ada', balanceKobo: 0, fundedKobo: 0, ledger: [] },
      u2: { accountId: 'u2', name: 'Tunde', balanceKobo: 0, fundedKobo: 0, ledger: [] }
    };
    const streaks = {
      accounts: {
        u1: { accountId: 'u1', name: 'Ada', weekly: { weekKey: '2026-12-14', wins: 5, games: 6 }, badges: [], updatedAt: 100 },
        u2: { accountId: 'u2', name: 'Tunde', weekly: { weekKey: '2026-12-14', wins: 3, games: 5 }, badges: [], updatedAt: 200 }
      },
      weeklyCupWinners: {}
    };
    const ops = createAdminOps({
      DATA_DIR: tmp, HOUSE: 10, FREE_IDLE_MS: 43200000, payMode: 'test',
      rooms: new Map(), sockets: new Map(), presence: new Map(),
      namesStore: { doc: { names: { u1: 'Ada', u2: 'Tunde' } }, save() {} },
      detailsStore: { doc: { accounts: {} }, save() {} },
      leaderboardStore: { doc: { players: {} }, save() {} },
      streaksStore: { doc: streaks, save() { return true; } },
      balancesStore: { doc: { accounts, withdrawals: {}, gifts: {}, giftAudit: [] }, save() { return true; } },
      payouts: { get() { return null; } },
      balanceAccount: (id) => accounts[id],
      balanceOf: (id) => accounts[id].balanceKobo,
      fundedOf: (id) => accounts[id].fundedKobo,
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
      naira: (k) => '₦' + Math.floor(k / 100),
      lagosDay: () => '2026-12-23',
      dayNumber: (d) => Math.round(Date.UTC(...d.split('-').map((x, i) => i === 1 ? Number(x) - 1 : Number(x))) / 86400000),
      awardBadge: (p, id) => { if (!p.badges.some((b) => b.id === id)) p.badges.push({ id, at: Date.now() }); },
      voidStakedRoom: () => {}, queueRefund: () => {}, releaseBalanceStake: () => {},
      closeIdleFreeRoom: () => false, roomLastActivityAt: () => 0, persistRooms: () => {},
      broadcast: () => {}, auditRoom: () => {}, announceRoom: () => {},
      adminToken: () => 'tok', adminOk: () => true, clientIp: () => '127.0.0.1',
      allow: () => true, readJson: async () => ({}), json: () => {}, moneyView: () => ({}), playerById: () => null
    });

    // Enable funded rewards
    ops.getSettings().weeklyCup.rewards = { enabled: true, place1Kobo: 200000, place2Kobo: 100000, place3Kobo: 0 };

    const first = ops.awardWeeklyCup('2026-12-14', 'admin');
    assert.equal(first.ok, true);
    assert.equal(first.alreadyAwarded, false);
    assert.equal(first.newCredits, 2);
    assert.equal(accounts.u1.balanceKobo, 200000);
    assert.equal(accounts.u1.fundedKobo, 200000, 'reward must be funded (non-withdrawable)');
    assert.equal(accounts.u2.balanceKobo, 100000);
    assert.equal(accounts.u2.fundedKobo, 100000);
    assert.ok(streaks.accounts.u1.badges.some((b) => b.id === 'weekly-cup'));

    // Re-award same week -> strictly idempotent, no double credit!
    const second = ops.awardWeeklyCup('2026-12-14', 'admin');
    assert.equal(second.ok, true);
    assert.equal(second.alreadyAwarded, true);
    assert.equal(second.newCredits, 0);
    assert.equal(accounts.u1.balanceKobo, 200000);
    assert.equal(accounts.u1.fundedKobo, 200000);
    assert.equal(accounts.u2.balanceKobo, 100000);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
