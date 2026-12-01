// Players stats for the ops desk: headline counts, returning, per-day
// uniques and the peak day, all from a fake retention file. The OPS
// exclusion list drops named test devices from every count.
// Run: node test-ops-players.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRetention, lagosDay } from './retention.js';

let checks = 0;
let failures = 0;
function check(name, cond, extra) {
  checks += 1;
  if (cond) console.log('  ok ' + checks + ' - ' + name);
  else {
    failures += 1;
    console.log('  FAIL ' + checks + ' - ' + name + (extra ? ' :: ' + extra : ''));
  }
}

function addDays(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + n);
  return dt.toISOString().slice(0, 10);
}
const t0 = lagosDay(new Date());
const t1 = addDays(t0, -1);
const t2 = addDays(t0, -2);
const t9 = addDays(t0, -9);

function player(id, days, extra) {
  const playedDays = {};
  for (const d of days) playedDays[d] = true;
  return Object.assign({
    clientId: id,
    claimedBy: null,
    name: id,
    playedDays,
    lastClaimDay: null,
    claimCount: 0,
    stats: { played: days.length, wins: 0 }
  }, extra || {});
}

const players = {
  ada: player('ada', [t0, t1], { claimedBy: 'a_ada' }),
  bola: player('bola', [t0]),
  chidi: player('chidi', [t2, t9], { claimedBy: 'a_chidi' }),
  dara: player('dara', [], { lastClaimDay: t0 }),
  e1: player('e1', [t9]),
  e2: player('e2', [t9]),
  e3: player('e3', [t9]),
  e4: player('e4', [t9]),
  e5: player('e5', [t9]),
  'qa-device': player('qa-device', [t0, t1], { claimedBy: 'a_qa' })
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kp-ops-players-'));
const file = path.join(dir, 'retention.json');
fs.writeFileSync(file, JSON.stringify({ players, tokens: {}, stats: {} }));

const all = createRetention({ file, test: true, env: {} });
const s = all.opsPlayerStats();
check('total counts every device on the shelf', s.total === 10, JSON.stringify(s));
check('have played counts anyone with a played day', s.havePlayed === 9);
check('signed in counts claimedBy links', s.signedIn === 3);
check('returning counts two or more played days', s.returning === 3);
check('active today counts played today plus claimed today', s.activeToday === 4);
check('active last 7 days uses the roster window', s.active7d === 5);
check('peak is the busiest day on record', s.peak && s.peak.day === t9 && s.peak.count === 6, JSON.stringify(s.peak));
check('no exclusions configured reads as includes test devices', s.includesTest === true && s.excluded === 0);

const rows = all.opsDays(7);
const byDay = Object.fromEntries(rows.map((r) => [r.day, r]));
check('the 7 day series carries unique players per day', byDay[t0] && byDay[t0].players === 3 && byDay[t1].players === 2 && byDay[t2].players === 1, JSON.stringify(byDay[t0]));

const clean = createRetention({ file, test: true, env: { OPS_EXCLUDE_IDS: 'qa-device, nobody' } });
const c = clean.opsPlayerStats();
check('the exclusion list drops the named device from the total', c.total === 9, JSON.stringify(c));
check('excluded devices leave the other counts too', c.havePlayed === 8 && c.signedIn === 2 && c.returning === 2 && c.activeToday === 3 && c.active7d === 4);
check('the peak survives exclusion when the peak day is clean', c.peak && c.peak.day === t9 && c.peak.count === 6);
check('exclusion is reported, not silent', c.includesTest === false && c.excluded === 1);
const cleanRows = Object.fromEntries(clean.opsDays(7).map((r) => [r.day, r]));
check('the series drops excluded devices too', cleanRows[t0] && cleanRows[t0].players === 2, JSON.stringify(cleanRows[t0]));

console.log('---');
console.log('checks: ' + checks + ', failures: ' + failures);
process.exit(failures ? 1 : 0);
