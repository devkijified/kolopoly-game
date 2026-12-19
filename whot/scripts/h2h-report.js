// Read-only head-to-head report. Never writes any file.
// Usage: WHOT_DATA_DIR=/var/lib/whot node whot/scripts/h2h-report.js
const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.WHOT_DATA_DIR || '/var/lib/whot';
const file = path.join(DATA_DIR, 'h2h.json');
let doc = { pairs: {}, backfill: null };
try {
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (parsed && typeof parsed === 'object') doc = parsed;
} catch (e) {
  console.log('No h2h.json found in ' + DATA_DIR);
  process.exit(0);
}
const pairs = Object.values(doc.pairs || {}).sort((x, y) => (y.games || 0) - (x.games || 0));
function dateText(ts) {
  if (!ts) return 'never';
  return new Date(ts).toLocaleDateString('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Lagos'
  });
}
for (const pair of pairs) {
  const nameA = (pair.names && pair.names[pair.a]) || 'Player';
  const nameB = (pair.names && pair.names[pair.b]) || 'Player';
  const winsA = (pair.wins && pair.wins[pair.a]) || 0;
  const winsB = (pair.wins && pair.wins[pair.b]) || 0;
  console.log(
    nameA + ' vs ' + nameB + ': ' + winsA + '-' + winsB +
    ' (' + (pair.games || 0) + ((pair.games || 0) === 1 ? ' game, ' : ' games, ') + (pair.free || 0) + ' free, ' +
    (pair.staked || 0) + ' staked, last ' + dateText(pair.lastPlayedAt) + ')'
  );
}
if (!pairs.length) console.log('No head-to-head records yet.');
if (doc.backfill) {
  console.log('Backfill: ' + doc.backfill.games + ' games, ' + doc.backfill.skipped +
    ' skipped, done ' + dateText(doc.backfill.doneAt));
} else {
  console.log('Backfill: not done yet.');
}
