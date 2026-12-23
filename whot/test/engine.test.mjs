import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const engine = require('../engine');
const { chooseMove } = require('../bot');

const {
  SHAPES,
  buildDeck,
  normalizeRules,
  handValue,
  createGame,
  currentPlayerId,
  topCard,
  playableCards,
  playCard,
  drawCards,
  callLastCard,
  catchLastCard,
  forfeit,
  publicState
} = engine;

let seq = 0;
function C(shape, value) {
  seq += 1;
  return { id: shape + '-' + value + '-t' + seq, shape, value };
}
function fillerMarket(n) {
  const cards = [];
  for (let i = 0; i < n; i++) cards.push(C('circle', 3));
  return cards;
}
// Build a state object directly so each rule sits on an exact table.
function makeState(opts) {
  const hands = opts.hands;
  const playerIds = Object.keys(hands);
  const discard = (opts.discardBelow || []).concat([opts.top]);
  return {
    playerIds,
    rules: normalizeRules(opts.rules),
    hands,
    market: opts.market != null ? opts.market : fillerMarket(20),
    discard,
    currentIndex: opts.current ? playerIds.indexOf(opts.current) : 0,
    calledShape: opts.calledShape || null,
    pendingPick: opts.pendingPick || 0,
    pendingKind: opts.pendingKind || null,
    winnerId: null,
    finished: false,
    finishReason: null,
    eliminated: opts.eliminated || [],
    turnCount: 0,
    lastEvent: null
  };
}
function kinds(result) {
  return result.events.map((e) => e.kind);
}
function seededRng(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('deck is the standard 54 with per-shape counts and 5 whots', () => {
  const deck = buildDeck();
  assert.equal(deck.length, 54);
  assert.equal(new Set(deck.map((c) => c.id)).size, 54);
  const count = (shape) => deck.filter((c) => c.shape === shape).length;
  assert.equal(count('circle'), 12);
  assert.equal(count('triangle'), 12);
  assert.equal(count('cross'), 9);
  assert.equal(count('square'), 9);
  assert.equal(count('star'), 7);
  assert.equal(count('whot'), 5);
  assert.ok(deck.filter((c) => c.shape === 'whot').every((c) => c.value === 20));
  const values = (shape) => deck.filter((c) => c.shape === shape).map((c) => c.value);
  assert.deepEqual(values('circle'), [1, 2, 3, 4, 5, 7, 8, 10, 11, 12, 13, 14]);
  assert.deepEqual(values('triangle'), [1, 2, 3, 4, 5, 7, 8, 10, 11, 12, 13, 14]);
  assert.deepEqual(values('cross'), [1, 2, 3, 5, 7, 10, 11, 13, 14]);
  assert.deepEqual(values('square'), [1, 2, 3, 5, 7, 10, 11, 13, 14]);
  assert.deepEqual(values('star'), [1, 2, 3, 4, 5, 7, 8]);
  assert.deepEqual(SHAPES, ['circle', 'triangle', 'cross', 'square', 'star']);
});

test('normalizeRules: standard forces toggles off, custom keeps them', () => {
  assert.deepEqual(normalizeRules(null), { mode: 'standard', noPick3: false, noBlockPick2: false, eightHoldOn: false, noWhot20: false, noReshuffle: false, callLastCard: false });
  assert.deepEqual(
    normalizeRules({ mode: 'standard', noPick3: true, noBlockPick2: true, eightHoldOn: true, noWhot20: true }),
    { mode: 'standard', noPick3: false, noBlockPick2: false, eightHoldOn: false, noWhot20: false, noReshuffle: false, callLastCard: false }
  );
  assert.deepEqual(
    normalizeRules({ mode: 'custom', noPick3: true, eightHoldOn: true }),
    { mode: 'custom', noPick3: true, noBlockPick2: false, eightHoldOn: true, noWhot20: false, noReshuffle: false, callLastCard: false }
  );
  assert.equal(normalizeRules({ noPick3: true }).mode, 'custom');
  assert.equal(normalizeRules({ noWhot20: true }).mode, 'custom');
  assert.equal(normalizeRules({ mode: 'custom' }).noPick3, false);
});

test('noWhot20: 49 card deck with zero Whot 20 cards', () => {
  const rules = normalizeRules({ mode: 'custom', noWhot20: true });
  assert.equal(rules.noWhot20, true);
  const deck = buildDeck(rules);
  assert.equal(deck.length, 49);
  assert.equal(deck.filter((c) => c.shape === 'whot' || c.value === 20).length, 0);
  assert.equal(new Set(deck.map((c) => c.id)).size, 49);
  // Standard deck is untouched.
  assert.equal(buildDeck().length, 54);
  assert.equal(buildDeck(normalizeRules({ mode: 'standard', noWhot20: true })).length, 54);
  // A dealt game holds 49 cards in total and no wild card anywhere.
  const game = createGame({ playerIds: ['a', 'b', 'c', 'd', 'e', 'f'], rules, rng: seededRng(7) });
  const all = Object.values(game.hands).flat().concat(game.market, game.discard);
  assert.equal(all.length, 49);
  assert.equal(all.filter((c) => c.shape === 'whot' || c.value === 20).length, 0);
  assert.equal(game.rules.noWhot20, true);
});

test('handValue: star counts double, whot counts 20', () => {
  assert.equal(handValue([C('star', 8), C('circle', 3), C('whot', 20)]), 16 + 3 + 20);
  assert.equal(handValue([]), 0);
  assert.equal(handValue([C('triangle', 14)]), 14);
});

test('createGame deals 5 each, flips a non-action starter, rest is market', () => {
  const state = createGame({ playerIds: ['a', 'b'], rng: seededRng(7) });
  assert.equal(state.hands.a.length, 5);
  assert.equal(state.hands.b.length, 5);
  assert.equal(state.discard.length, 1);
  assert.ok(![1, 2, 5, 8, 14, 20].includes(topCard(state).value));
  assert.equal(state.market.length, 54 - 11);
  assert.equal(currentPlayerId(state), 'a');
  assert.equal(state.calledShape, null);
  assert.equal(state.pendingPick, 0);
  assert.equal(state.finished, false);
  const all = [...state.hands.a, ...state.hands.b, ...state.market, ...state.discard];
  assert.equal(new Set(all.map((c) => c.id)).size, 54);

  const six = createGame({ playerIds: ['a', 'b', 'c', 'd', 'e', 'f'], rng: seededRng(9) });
  assert.ok(Object.values(six.hands).every((h) => h.length === 5));
  assert.equal(six.market.length, 54 - 31);
  assert.ok(![1, 2, 5, 8, 14, 20].includes(topCard(six).value));
});

test('createGame with a supplied deck deals in order and skips action starters', () => {
  const deck = [];
  for (let i = 0; i < 10; i++) deck.push(C('circle', 3));
  const action = C('triangle', 1);
  const starter = C('square', 10);
  const rest = C('cross', 7);
  deck.push(action, starter, rest);
  const state = createGame({ playerIds: ['a', 'b'], deck });
  assert.equal(state.hands.a[0].id, deck[0].id);
  assert.equal(state.hands.b[0].id, deck[1].id);
  assert.equal(topCard(state).id, starter.id);
  assert.deepEqual(state.market.map((c) => c.id), [action.id, rest.id]);
});

test('createGame rejects bad tables', () => {
  assert.throws(() => createGame({ playerIds: ['a'] }));
  assert.throws(() => createGame({ playerIds: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] }));
  assert.throws(() => createGame({ playerIds: ['a', 'a'] }));
});

test('match by shape or number; illegal and out of turn plays are rejected', () => {
  const byShape = C('circle', 11);
  const byNumber = C('triangle', 10);
  const illegal = C('square', 7);
  const state = makeState({
    hands: { a: [byShape, byNumber, illegal], b: [C('cross', 3), C('cross', 7)] },
    top: C('circle', 10)
  });
  assert.deepEqual(playableCards(state, 'a').map((c) => c.id), [byShape.id, byNumber.id]);
  assert.deepEqual(playableCards(state, 'b'), []);

  const bad = playCard(state, 'a', illegal.id);
  assert.equal(bad.ok, false);
  assert.equal(state.hands.a.length, 3);
  assert.equal(currentPlayerId(state), 'a');

  const early = playCard(state, 'b', state.hands.b[0].id);
  assert.equal(early.ok, false);
  assert.equal(early.error, 'not-your-turn');

  const ghost = playCard(state, 'a', 'no-such-card');
  assert.equal(ghost.ok, false);
  assert.equal(ghost.error, 'card-not-in-hand');

  const ok = playCard(state, 'a', byNumber.id);
  assert.equal(ok.ok, true);
  assert.equal(topCard(state).id, byNumber.id);
  assert.equal(currentPlayerId(state), 'b');
});

test('drawing one card passes the turn', () => {
  const state = makeState({
    hands: { a: [C('square', 7)], b: [C('cross', 3)] },
    top: C('circle', 10)
  });
  const before = state.market.length;
  const result = drawCards(state, 'a');
  assert.equal(result.ok, true);
  assert.equal(result.drawn, 1);
  assert.equal(state.hands.a.length, 2);
  assert.equal(state.market.length, before - 1);
  assert.equal(currentPlayerId(state), 'b');
  assert.equal(drawCards(state, 'a').ok, false);
});

test('1 is Hold On: same player plays again', () => {
  const one = C('circle', 1);
  const next = C('circle', 11);
  const state = makeState({
    hands: { a: [one, next, C('square', 7)], b: [C('cross', 3), C('cross', 7)] },
    top: C('circle', 10)
  });
  const result = playCard(state, 'a', one.id);
  assert.equal(result.ok, true);
  assert.ok(kinds(result).includes('hold-on'));
  assert.equal(currentPlayerId(state), 'a');
  assert.equal(playCard(state, 'a', next.id).ok, true);
  assert.equal(currentPlayerId(state), 'b');
});

test('2 is Pick Two and can be defended, stacking to 4', () => {
  const twoA = C('circle', 2);
  const twoB = C('triangle', 2);
  const state = makeState({
    hands: {
      a: [twoA, C('square', 7), C('square', 10)],
      b: [twoB, C('cross', 3), C('cross', 7)],
      c: [C('star', 3), C('star', 4)]
    },
    top: C('circle', 10)
  });
  const first = playCard(state, 'a', twoA.id);
  assert.ok(kinds(first).includes('pick-two'));
  assert.equal(state.pendingPick, 2);
  assert.equal(state.pendingKind, 2);
  assert.equal(currentPlayerId(state), 'b');
  // Only a defending 2 is playable for b.
  assert.deepEqual(playableCards(state, 'b').map((c) => c.id), [twoB.id]);
  assert.equal(playCard(state, 'b', state.hands.b[1].id).ok, false);

  const defend = playCard(state, 'b', twoB.id);
  assert.equal(defend.ok, true);
  assert.equal(state.pendingPick, 4);
  assert.equal(currentPlayerId(state), 'c');

  const drawn = drawCards(state, 'c');
  assert.equal(drawn.drawn, 4);
  assert.equal(state.hands.c.length, 6);
  assert.equal(state.pendingPick, 0);
  assert.equal(state.pendingKind, null);
  assert.equal(currentPlayerId(state), 'a'); // c lost the turn to the pick
});

test('undefended Pick Two draws 2 and loses the turn', () => {
  const two = C('circle', 2);
  const state = makeState({
    hands: { a: [two, C('square', 7)], b: [C('cross', 3), C('cross', 7)] },
    top: C('circle', 10)
  });
  playCard(state, 'a', two.id);
  const result = drawCards(state, 'b');
  assert.equal(result.drawn, 2);
  assert.equal(state.hands.b.length, 4);
  assert.equal(currentPlayerId(state), 'a');
});

test('5 is Pick Three: no defence, draw 3, lose the turn', () => {
  const five = C('circle', 5);
  const state = makeState({
    hands: {
      a: [five, C('square', 7)],
      b: [C('triangle', 5), C('cross', 3)]
    },
    top: C('circle', 10)
  });
  const result = playCard(state, 'a', five.id);
  assert.ok(kinds(result).includes('pick-three'));
  assert.equal(state.pendingPick, 3);
  assert.equal(state.pendingKind, 3);
  assert.deepEqual(playableCards(state, 'b'), []);
  assert.equal(playCard(state, 'b', state.hands.b[0].id).ok, false);
  assert.equal(drawCards(state, 'b').drawn, 3);
  assert.equal(state.hands.b.length, 5);
  assert.equal(currentPlayerId(state), 'a');
});

test('8 is Suspension: skips next in 3 players, play again in 2', () => {
  const eight = C('circle', 8);
  const three = makeState({
    hands: {
      a: [eight, C('square', 7)],
      b: [C('cross', 3), C('cross', 7)],
      c: [C('star', 3), C('star', 4)]
    },
    top: C('circle', 10)
  });
  const result = playCard(three, 'a', eight.id);
  assert.ok(kinds(result).includes('suspension'));
  assert.equal(currentPlayerId(three), 'c');

  const eight2 = C('circle', 8);
  const two = makeState({
    hands: { a: [eight2, C('circle', 11)], b: [C('cross', 3), C('cross', 7)] },
    top: C('circle', 10)
  });
  playCard(two, 'a', eight2.id);
  assert.equal(currentPlayerId(two), 'a');
});

test('14 is General Market: others draw 1, player plays again', () => {
  const fourteen = C('circle', 14);
  const state = makeState({
    hands: {
      a: [fourteen, C('circle', 11), C('square', 7)],
      b: [C('cross', 3), C('cross', 7)],
      c: [C('star', 3), C('star', 4)]
    },
    top: C('circle', 10)
  });
  const result = playCard(state, 'a', fourteen.id);
  assert.ok(kinds(result).includes('general-market'));
  assert.equal(state.hands.b.length, 3);
  assert.equal(state.hands.c.length, 3);
  assert.equal(state.hands.a.length, 2);
  assert.equal(currentPlayerId(state), 'a');
});

test('20 Whot needs a called shape and the call is enforced', () => {
  const whot = C('whot', 20);
  const state = makeState({
    hands: {
      a: [whot, C('square', 7)],
      b: [C('triangle', 11), C('circle', 3), C('whot', 20)]
    },
    top: C('circle', 10)
  });
  assert.equal(playCard(state, 'a', whot.id).ok, false);
  assert.equal(playCard(state, 'a', whot.id, 'banana').ok, false);
  assert.equal(state.hands.a.length, 2); // rejected plays keep the card

  const result = playCard(state, 'a', whot.id, 'triangle');
  assert.equal(result.ok, true);
  assert.ok(kinds(result).includes('whot-called'));
  assert.equal(state.calledShape, 'triangle');
  assert.equal(currentPlayerId(state), 'b');
  // Only the called shape, or another Whot, answers the call.
  assert.deepEqual(
    playableCards(state, 'b').map((c) => c.id),
    [state.hands.b[0].id, state.hands.b[2].id]
  );
  assert.equal(playCard(state, 'b', state.hands.b[1].id).ok, false);
  assert.equal(playCard(state, 'b', state.hands.b[0].id).ok, true);
  assert.equal(state.calledShape, null);
});

test('Last Card is announced at one card, Check Up wins the round', () => {
  const first = C('circle', 11);
  const last = C('circle', 12);
  const state = makeState({
    hands: { a: [first, last], b: [C('cross', 3), C('cross', 7)] },
    top: C('circle', 10)
  });
  const result = playCard(state, 'a', first.id);
  const lastCard = result.events.find((e) => e.kind === 'last-card');
  assert.ok(lastCard);
  assert.equal(lastCard.text, 'Last Card!');
  assert.deepEqual(publicState(state, 'b').lastCardIds, ['a']);

  drawCards(state, 'b');
  const win = playCard(state, 'a', last.id);
  assert.equal(win.ok, true);
  const checkUp = win.events.find((e) => e.kind === 'check-up');
  assert.ok(checkUp);
  assert.equal(checkUp.text, 'Check Up!');
  assert.equal(state.finished, true);
  assert.equal(state.winnerId, 'a');
  assert.equal(state.finishReason, 'checkup');
  assert.equal(playCard(state, 'b', state.hands.b[0].id).ok, false);
});

test('a final action card wins at once with nothing pending', () => {
  const two = C('circle', 2);
  const state = makeState({
    hands: { a: [two], b: [C('cross', 3), C('cross', 7)] },
    top: C('circle', 10)
  });
  const result = playCard(state, 'a', two.id);
  assert.equal(result.ok, true);
  assert.ok(kinds(result).includes('check-up'));
  assert.equal(state.finished, true);
  assert.equal(state.pendingPick, 0);
  assert.equal(state.hands.b.length, 2);

  const fourteen = C('circle', 14);
  const gm = makeState({
    hands: { a: [fourteen], b: [C('cross', 3)], c: [C('star', 3)] },
    top: C('circle', 10)
  });
  playCard(gm, 'a', fourteen.id);
  assert.equal(gm.finished, true);
  assert.equal(gm.hands.b.length, 1);
  assert.equal(gm.hands.c.length, 1);

  const whot = C('whot', 20);
  const whotWin = makeState({
    hands: { a: [whot], b: [C('cross', 3)] },
    top: C('circle', 10)
  });
  assert.equal(playCard(whotWin, 'a', whot.id).ok, true);
  assert.equal(whotWin.winnerId, 'a');
});

test('market reshuffle keeps the top card and refills the market', () => {
  const below1 = C('triangle', 3);
  const below2 = C('square', 7);
  const top = C('circle', 10);
  const state = makeState({
    hands: { a: [C('square', 11)], b: [C('cross', 3)] },
    top,
    discardBelow: [below1, below2],
    market: []
  });
  const result = drawCards(state, 'a');
  assert.equal(result.ok, true);
  assert.equal(result.drawn, 1);
  assert.ok(kinds(result).includes('reshuffle'));
  assert.equal(topCard(state).id, top.id);
  assert.equal(state.discard.length, 1);
  assert.equal(state.market.length, 1);
  assert.equal(state.hands.a.length, 2);
  const drawnId = state.hands.a[1].id;
  assert.ok([below1.id, below2.id].includes(drawnId));
});

test('reshuffle can land in the middle of a penalty draw', () => {
  const state = makeState({
    hands: { a: [C('square', 11)], b: [C('cross', 3)] },
    top: C('circle', 2),
    discardBelow: [C('triangle', 3), C('square', 7), C('cross', 10), C('star', 3)],
    market: [C('circle', 3)],
    current: 'a',
    pendingPick: 4,
    pendingKind: 2
  });
  const result = drawCards(state, 'a');
  assert.equal(result.drawn, 4);
  assert.ok(kinds(result).includes('reshuffle'));
  assert.equal(state.hands.a.length, 5);
  assert.equal(state.pendingPick, 0);
  assert.equal(currentPlayerId(state), 'b');
});

test('market exhaustion ends on hand count, star double and whot 20', () => {
  const state = makeState({
    hands: {
      a: [C('star', 8), C('circle', 3)], // 16 + 3 = 19
      b: [C('whot', 20), C('circle', 1)] // 20 + 1 = 21
    },
    top: C('circle', 10),
    market: []
  });
  const result = drawCards(state, 'a');
  assert.equal(result.ok, true);
  assert.equal(result.drawn, 0);
  assert.equal(state.hands.a.length, 2); // no partial draw
  assert.equal(state.finished, true);
  assert.equal(state.finishReason, 'count');
  assert.equal(state.winnerId, 'a');
  const finish = result.events.find((e) => e.kind === 'count-finish');
  assert.ok(finish);
  assert.deepEqual(finish.handValues, { a: 19, b: 21 });
});

test('count finish tiebreaks: fewest cards, then earliest seat', () => {
  const fewest = makeState({
    hands: {
      a: [C('star', 5)], // 10 in one card
      b: [C('circle', 4), C('cross', 3), C('square', 3)] // 10 in three cards
    },
    top: C('circle', 10),
    market: [],
    current: 'b'
  });
  drawCards(fewest, 'b');
  assert.equal(fewest.winnerId, 'a');

  const earliest = makeState({
    hands: {
      a: [C('circle', 10)],
      b: [C('triangle', 10)],
      c: [C('cross', 13), C('square', 13)]
    },
    top: C('square', 11),
    market: [],
    current: 'c'
  });
  drawCards(earliest, 'c');
  assert.equal(earliest.winnerId, 'a');
});

test('general market with no supply finishes on count, nobody draws part', () => {
  const fourteen = C('circle', 14);
  const state = makeState({
    hands: {
      a: [fourteen, C('circle', 3)],
      b: [C('cross', 4), C('cross', 7)],
      c: [C('star', 4), C('square', 7)]
    },
    top: C('circle', 10),
    market: []
  });
  const result = playCard(state, 'a', fourteen.id);
  assert.equal(result.ok, true);
  assert.equal(state.finished, true);
  assert.equal(state.finishReason, 'count');
  assert.ok(kinds(result).includes('count-finish'));
  assert.ok(!kinds(result).includes('general-market'));
  assert.equal(state.hands.b.length, 2);
  assert.equal(state.hands.c.length, 2);
  assert.equal(state.winnerId, 'a'); // 3 against 11 and 15
});

test('custom noPick3: 5 is a plain number card', () => {
  const five = C('circle', 5);
  const state = makeState({
    hands: { a: [five, C('square', 7)], b: [C('cross', 3), C('cross', 7)] },
    top: C('circle', 10),
    rules: { mode: 'custom', noPick3: true }
  });
  const result = playCard(state, 'a', five.id);
  assert.equal(result.ok, true);
  assert.ok(!kinds(result).includes('pick-three'));
  assert.equal(state.pendingPick, 0);
  assert.equal(currentPlayerId(state), 'b');
});

test('custom noBlockPick2: a held 2 cannot defend', () => {
  const twoA = C('circle', 2);
  const twoB = C('triangle', 2);
  const state = makeState({
    hands: { a: [twoA, C('square', 7)], b: [twoB, C('cross', 3)] },
    top: C('circle', 10),
    rules: { mode: 'custom', noBlockPick2: true }
  });
  playCard(state, 'a', twoA.id);
  assert.equal(state.pendingPick, 2);
  assert.deepEqual(playableCards(state, 'b'), []);
  assert.equal(playCard(state, 'b', twoB.id).ok, false);
  assert.equal(drawCards(state, 'b').drawn, 2);
  assert.equal(state.hands.b.length, 4);
  assert.equal(currentPlayerId(state), 'a');
});

test('custom eightHoldOn: 8 holds on at every table size', () => {
  const eight = C('circle', 8);
  const state = makeState({
    hands: {
      a: [eight, C('circle', 11), C('square', 7)],
      b: [C('cross', 3), C('cross', 7)],
      c: [C('star', 3), C('star', 4)]
    },
    top: C('circle', 10),
    rules: { mode: 'custom', eightHoldOn: true }
  });
  const result = playCard(state, 'a', eight.id);
  assert.ok(kinds(result).includes('hold-on'));
  assert.ok(!kinds(result).includes('suspension'));
  assert.equal(currentPlayerId(state), 'a');
});

test('hold on chain: 1 Square chains any 8 regardless of shape', () => {
  const one = C('square', 1);
  const eight = C('circle', 8);
  const match = C('square', 7);
  const dead = C('triangle', 3);
  const state = makeState({
    hands: {
      a: [one, eight, match, dead],
      b: [C('cross', 3), C('cross', 7)],
      c: [C('star', 3), C('star', 4)]
    },
    top: C('square', 10)
  });
  assert.equal(playCard(state, 'a', one.id).ok, true);
  assert.equal(currentPlayerId(state), 'a');
  assert.equal(state.holdOnChain, true);
  assert.equal(publicState(state, 'a').holdOnChain, true);
  const playable = playableCards(state, 'a').map((card) => card.id);
  assert.ok(playable.includes(eight.id));
  assert.ok(playable.includes(match.id));
  assert.ok(!playable.includes(dead.id));
  // Standard rules, 3 players: the chained 8 is Suspension, so b is
  // skipped and the chain ends with the turn.
  const result = playCard(state, 'a', eight.id);
  assert.equal(result.ok, true);
  assert.ok(kinds(result).includes('suspension'));
  assert.equal(currentPlayerId(state), 'c');
  assert.equal(state.holdOnChain, false);
});

test('hold on chain: 8 Triangle chains 1 Cross when eightHoldOn is on', () => {
  const eight = C('triangle', 8);
  const one = C('cross', 1);
  const normal = C('cross', 11);
  const state = makeState({
    hands: {
      a: [eight, one, normal, C('square', 3)],
      b: [C('cross', 3), C('cross', 7)],
      c: [C('star', 3), C('star', 4)]
    },
    top: C('triangle', 10),
    rules: { mode: 'custom', eightHoldOn: true }
  });
  assert.equal(playCard(state, 'a', eight.id).ok, true);
  assert.equal(state.holdOnChain, true);
  assert.ok(playableCards(state, 'a').some((card) => card.id === one.id));
  // The chained 1 holds on again, so the chain continues.
  assert.equal(playCard(state, 'a', one.id).ok, true);
  assert.equal(currentPlayerId(state), 'a');
  assert.equal(state.holdOnChain, true);
  // A normal matching card ends the chain and passes the turn.
  assert.equal(playCard(state, 'a', normal.id).ok, true);
  assert.equal(currentPlayerId(state), 'b');
  assert.equal(state.holdOnChain, false);
});

test('hold on chain: repeated 1 and 8 cards keep the chain alive', () => {
  const cards = [C('square', 1), C('circle', 1), C('triangle', 8), C('star', 8)];
  const normal = C('star', 11);
  const state = makeState({
    hands: {
      a: cards.concat([normal, C('square', 3)]),
      b: [C('cross', 3), C('cross', 7)],
      c: [C('star', 3), C('star', 4)]
    },
    top: C('square', 10),
    rules: { mode: 'custom', eightHoldOn: true }
  });
  for (const card of cards) {
    assert.equal(playCard(state, 'a', card.id).ok, true, card.shape + ' ' + card.value);
    assert.equal(currentPlayerId(state), 'a');
    assert.equal(state.holdOnChain, true);
  }
  assert.equal(playCard(state, 'a', normal.id).ok, true);
  assert.equal(currentPlayerId(state), 'b');
  assert.equal(state.holdOnChain, false);
});

test('hold on chain: ends after a normal card, next player gets no chain', () => {
  const one = C('square', 1);
  const normal = C('square', 11);
  const bOne = C('circle', 1);
  const state = makeState({
    hands: {
      a: [one, normal, C('triangle', 3)],
      b: [bOne, C('cross', 7)],
      c: [C('star', 3), C('star', 4)]
    },
    top: C('square', 10)
  });
  playCard(state, 'a', one.id);
  assert.equal(playCard(state, 'a', normal.id).ok, true);
  assert.equal(state.holdOnChain, false);
  assert.equal(currentPlayerId(state), 'b');
  // Circle 1 does not match Square 11 and there is no chain to save it.
  assert.equal(playCard(state, 'b', bOne.id).ok, false);
});

test('hold on chain: no chain on a normal turn or in an old saved state', () => {
  const one = C('circle', 1);
  const eight = C('triangle', 8);
  const state = makeState({
    hands: {
      a: [one, eight, C('star', 3)],
      b: [C('cross', 3), C('cross', 7)]
    },
    top: C('square', 10)
  });
  // makeState builds the pre-chain shape: no holdOnChain field at all.
  assert.equal('holdOnChain' in state, false);
  assert.equal(publicState(state, 'a').holdOnChain, false);
  assert.deepEqual(playableCards(state, 'a'), []);
  assert.equal(playCard(state, 'a', one.id).ok, false);
  assert.equal(playCard(state, 'a', eight.id).ok, false);
});

test('hold on chain: 8 starter needs eightHoldOn, except in 2 players', () => {
  // Standard, 3 players: 8 is Suspension and starts no chain.
  const eight = C('circle', 8);
  const cOne = C('square', 1);
  const three = makeState({
    hands: {
      a: [eight, C('square', 7)],
      b: [C('cross', 3), C('cross', 7)],
      c: [cOne, C('star', 4)]
    },
    top: C('circle', 10)
  });
  playCard(three, 'a', eight.id);
  assert.equal(currentPlayerId(three), 'c');
  assert.equal(three.holdOnChain, false);
  // No chain, but 1 still matches 8 across shapes for whoever holds
  // the turn, so c can play the 1 Square on the 8 Circle.
  assert.equal(playCard(three, 'c', cOne.id).ok, true);

  // Standard, 2 players: Suspension lands back on a, so a can chain.
  const eight2 = C('circle', 8);
  const one2 = C('square', 1);
  const two = makeState({
    hands: {
      a: [eight2, one2, C('square', 11)],
      b: [C('cross', 3), C('cross', 7)]
    },
    top: C('circle', 10)
  });
  playCard(two, 'a', eight2.id);
  assert.equal(currentPlayerId(two), 'a');
  assert.equal(two.holdOnChain, true);
  assert.equal(playCard(two, 'a', one2.id).ok, true);
  assert.equal(two.holdOnChain, true);
});

test('hold on chain: drawing on the follow-up turn ends the chain', () => {
  const one = C('square', 1);
  const state = makeState({
    hands: {
      a: [one, C('triangle', 3)],
      b: [C('cross', 3), C('cross', 7)]
    },
    top: C('square', 10)
  });
  playCard(state, 'a', one.id);
  assert.equal(state.holdOnChain, true);
  assert.equal(drawCards(state, 'a').ok, true);
  assert.equal(state.holdOnChain, false);
  assert.equal(currentPlayerId(state), 'b');
});

test('hold on chain: a pending pick takes precedence over the chain', () => {
  const one = C('circle', 1);
  const two = C('triangle', 2);
  const state = makeState({
    hands: {
      a: [C('square', 7), C('square', 10)],
      b: [one, two, C('cross', 7)],
      c: [C('star', 3), C('star', 4)]
    },
    top: C('circle', 2),
    current: 'b',
    pendingPick: 2,
    pendingKind: 2
  });
  // Even with the chain flag set, only the defending 2 may play.
  state.holdOnChain = true;
  assert.deepEqual(playableCards(state, 'b').map((card) => card.id), [two.id]);
  assert.equal(playCard(state, 'b', one.id).ok, false);
  assert.equal(playCard(state, 'b', two.id).ok, true);
  assert.equal(state.pendingPick, 4);
  assert.equal(state.holdOnChain, false);
});

test('all three custom toggles combined in one flow', () => {
  const five = C('circle', 5);
  const two = C('circle', 2);
  const eight = C('circle', 8);
  const eleven = C('circle', 11);
  const state = makeState({
    hands: {
      a: [five, eight, eleven, C('square', 7)],
      b: [two, C('cross', 3)],
      c: [C('triangle', 2), C('star', 3), C('star', 4)]
    },
    top: C('circle', 10),
    rules: { mode: 'custom', noPick3: true, noBlockPick2: true, eightHoldOn: true }
  });
  // noPick3: the 5 just passes the turn.
  playCard(state, 'a', five.id);
  assert.equal(state.pendingPick, 0);
  assert.equal(currentPlayerId(state), 'b');
  // b matches the shape with a 2.
  playCard(state, 'b', two.id);
  assert.equal(state.pendingPick, 2);
  assert.equal(currentPlayerId(state), 'c');
  // noBlockPick2: c holds a 2 but must still pick.
  assert.deepEqual(playableCards(state, 'c'), []);
  assert.equal(drawCards(state, 'c').drawn, 2);
  assert.equal(currentPlayerId(state), 'a');
  // eightHoldOn: the 8 keeps the turn with a instead of skipping b.
  const result = playCard(state, 'a', eight.id);
  assert.ok(kinds(result).includes('hold-on'));
  assert.equal(currentPlayerId(state), 'a');
  assert.equal(playCard(state, 'a', eleven.id).ok, true);
  assert.equal(currentPlayerId(state), 'b');
});

test('publicState never leaks other hands', () => {
  const mine = C('circle', 11);
  const theirs = C('square', 13);
  const state = makeState({
    hands: { a: [mine, C('circle', 12)], b: [theirs, C('cross', 7)] },
    top: C('circle', 10)
  });
  const viewA = publicState(state, 'a');
  assert.deepEqual(viewA.yourHand.map((c) => c.id), state.hands.a.map((c) => c.id));
  assert.ok(!JSON.stringify(viewA).includes(theirs.id));
  assert.deepEqual(viewA.cardCounts, { a: 2, b: 2 });
  assert.equal(viewA.marketCount, state.market.length);
  assert.equal(viewA.currentPlayerId, 'a');
  assert.deepEqual(viewA.playableIds, state.hands.a.map((c) => c.id));
  assert.equal(viewA.handValues, null);
  assert.equal(viewA.topCard.id, topCard(state).id);

  const spectator = publicState(state, null);
  assert.deepEqual(spectator.yourHand, []);
  assert.deepEqual(spectator.playableIds, []);
  assert.ok(!JSON.stringify(spectator).includes(mine.id));
  assert.ok(!JSON.stringify(spectator).includes(theirs.id));

  const viewB = publicState(state, 'b');
  assert.deepEqual(viewB.playableIds, []); // not b turn
  assert.ok(!JSON.stringify(viewB).includes(mine.id));

  // Hand values appear only once finished.
  state.finished = true;
  state.winnerId = 'a';
  state.finishReason = 'checkup';
  assert.deepEqual(publicState(state, 'b').handValues, { a: 23, b: 20 });
});

test('forfeit: turn moves, pending clears, last player standing wins', () => {
  const state = makeState({
    hands: {
      a: [C('circle', 11), C('circle', 12)],
      b: [C('cross', 3), C('cross', 7)],
      c: [C('star', 3), C('star', 4)]
    },
    top: C('circle', 10)
  });
  // Non-current forfeit leaves the turn where it is.
  assert.equal(forfeit(state, 'c').ok, true);
  assert.equal(currentPlayerId(state), 'a');
  assert.equal(forfeit(state, 'c').ok, false);
  assert.deepEqual(playableCards(state, 'c'), []);
  // Advance skips the eliminated seat.
  playCard(state, 'a', state.hands.a[0].id);
  assert.equal(currentPlayerId(state), 'b');
  playCard(state, 'b', C('cross', 3).id); // not in hand, rejected, still b
  assert.equal(currentPlayerId(state), 'b');
  // b leaves, a is the last one standing.
  const result = forfeit(state, 'b');
  assert.equal(result.ok, true);
  assert.equal(state.finished, true);
  assert.equal(state.winnerId, 'a');
  assert.equal(state.finishReason, 'forfeit');
});

test('forfeit by the player facing a penalty clears the penalty', () => {
  const state = makeState({
    hands: {
      a: [C('circle', 11), C('circle', 12)],
      b: [C('cross', 3), C('cross', 7)],
      c: [C('star', 3), C('star', 4)]
    },
    top: C('circle', 2),
    current: 'b',
    pendingPick: 4,
    pendingKind: 2
  });
  assert.equal(forfeit(state, 'b').ok, true);
  assert.equal(state.pendingPick, 0);
  assert.equal(state.pendingKind, null);
  assert.equal(currentPlayerId(state), 'c');
  assert.equal(state.finished, false);
});

test('bot defends Pick Two, sheds the star 2 first', () => {
  const starTwo = C('star', 2);
  const state = makeState({
    hands: { a: [C('circle', 2), starTwo, C('square', 7)], b: [C('cross', 3)] },
    top: C('triangle', 2),
    pendingPick: 2,
    pendingKind: 2
  });
  const move = chooseMove(state, 'a', seededRng(1));
  assert.deepEqual(move, { type: 'play', cardId: starTwo.id });
});

test('bot draws when it cannot defend or has no playable card', () => {
  const pickThree = makeState({
    hands: { a: [C('circle', 5), C('square', 7)], b: [C('cross', 3)] },
    top: C('triangle', 5),
    pendingPick: 3,
    pendingKind: 3
  });
  assert.deepEqual(chooseMove(pickThree, 'a', seededRng(1)), { type: 'draw' });

  const noBlock = makeState({
    hands: { a: [C('circle', 2), C('square', 7)], b: [C('cross', 3)] },
    top: C('triangle', 2),
    pendingPick: 2,
    pendingKind: 2,
    rules: { mode: 'custom', noBlockPick2: true }
  });
  assert.deepEqual(chooseMove(noBlock, 'a', seededRng(1)), { type: 'draw' });

  const stuck = makeState({
    hands: { a: [C('square', 7), C('cross', 11)], b: [C('cross', 3)] },
    top: C('circle', 10)
  });
  assert.deepEqual(chooseMove(stuck, 'a', seededRng(1)), { type: 'draw' });
});

test('bot keeps Whot while it has another play, calls its best shape when forced', () => {
  const whot = C('whot', 20);
  const plain = C('circle', 11);
  const keep = makeState({
    hands: { a: [whot, plain, C('triangle', 3), C('triangle', 4)], b: [C('cross', 3), C('cross', 7)] },
    top: C('circle', 10)
  });
  assert.equal(chooseMove(keep, 'a', seededRng(1)).cardId, plain.id);

  const forcedWhot = C('whot', 20);
  const forced = makeState({
    hands: {
      a: [forcedWhot, C('triangle', 3), C('triangle', 4), C('square', 7)],
      b: [C('cross', 3), C('cross', 7)]
    },
    top: C('circle', 10)
  });
  const move = chooseMove(forced, 'a', seededRng(1));
  assert.equal(move.cardId, forcedWhot.id);
  assert.equal(move.calledShape, 'triangle');
});

test('bot attacks a next player on Last Card and sheds heavy cards', () => {
  const two = C('circle', 2);
  const heavy = C('circle', 13);
  const state = makeState({
    hands: { a: [heavy, two, C('square', 7)], b: [C('cross', 3)] },
    top: C('circle', 10)
  });
  assert.equal(chooseMove(state, 'a', seededRng(1)).cardId, two.id);

  const shed = makeState({
    hands: { a: [C('circle', 3), C('circle', 13), C('square', 7)], b: [C('cross', 3), C('cross', 7), C('cross', 10)] },
    top: C('circle', 10)
  });
  assert.equal(chooseMove(shed, 'a', seededRng(1)).cardId, shed.hands.a[1].id);
});

test('bot against bot: every move is legal until the round ends', () => {
  const rng = seededRng(42);
  const state = createGame({ playerIds: ['a', 'b', 'c'], rng });
  let moves = 0;
  while (!state.finished && moves < 2000) {
    const playerId = currentPlayerId(state);
    const move = chooseMove(state, playerId, rng);
    const result = move.type === 'play'
      ? playCard(state, playerId, move.cardId, move.calledShape)
      : drawCards(state, playerId);
    assert.equal(result.ok, true, 'illegal bot move at step ' + moves + ': ' + JSON.stringify(move));
    moves += 1;
  }
  assert.ok(moves > 0);
  if (state.finished) assert.ok(state.playerIds.includes(state.winnerId));
});

test('1 and 8 match each other for the next player after a draw on Hold On', () => {
  const one = C('circle', 1);
  const eight = C('square', 8);
  const state = makeState({
    hands: { a: [one, C('cross', 4)], b: [eight, C('triangle', 6)] },
    top: C('circle', 7),
    current: 'a'
  });
  assert.equal(playCard(state, 'a', one.id).ok, true);
  assert.equal(currentPlayerId(state), 'a', 'Hold On keeps the turn');
  assert.equal(drawCards(state, 'a').ok, true);
  assert.equal(currentPlayerId(state), 'b', 'draw passes the turn');
  const playable = playableCards(state, 'b').map((c) => c.id);
  assert.ok(playable.includes(eight.id), '8 Square is playable on 1 Circle for player b');
  assert.equal(playCard(state, 'b', eight.id).ok, true);
  assert.equal(topCard(state).id, eight.id);
});

test('1 plays on 8 of another shape after a 3-player Suspension', () => {
  const eight = C('circle', 8);
  const one = C('square', 1);
  const state = makeState({
    hands: {
      a: [eight, C('cross', 4)],
      b: [C('triangle', 6), C('star', 3)],
      c: [one, C('cross', 9)]
    },
    top: C('circle', 7),
    current: 'a'
  });
  assert.equal(playCard(state, 'a', eight.id).ok, true);
  assert.equal(currentPlayerId(state), 'c', 'Suspension skips b');
  const playable = playableCards(state, 'c').map((c) => c.id);
  assert.ok(playable.includes(one.id), '1 Square is playable on 8 Circle for player c');
  assert.equal(playCard(state, 'c', one.id).ok, true);
  assert.equal(currentPlayerId(state), 'c', 'the played 1 is Hold On, c goes again');
});

test('8 plays on 1 and 1 plays on 8 across shapes on a plain turn', () => {
  const eight = C('triangle', 8);
  let state = makeState({
    hands: { a: [C('cross', 4)], b: [eight, C('star', 6)] },
    top: C('circle', 1),
    current: 'b'
  });
  assert.ok(playableCards(state, 'b').some((c) => c.id === eight.id));
  assert.equal(playCard(state, 'b', eight.id).ok, true);

  const one = C('star', 1);
  state = makeState({
    hands: { a: [C('cross', 4)], b: [one, C('square', 6)] },
    top: C('cross', 8),
    current: 'b'
  });
  assert.ok(playableCards(state, 'b').some((c) => c.id === one.id));
  assert.equal(playCard(state, 'b', one.id).ok, true);
});

test('1/8 cross-match never dodges a pending pick or a called shape', () => {
  const eight = C('square', 8);
  let state = makeState({
    hands: { a: [C('cross', 4)], b: [eight, C('triangle', 6)] },
    top: C('circle', 1),
    current: 'b',
    pendingPick: 2,
    pendingKind: 2
  });
  assert.equal(playableCards(state, 'b').length, 0, 'pending Pick Two still blocks the 8');
  assert.equal(playCard(state, 'b', eight.id).ok, false);

  const one = C('square', 1);
  state = makeState({
    hands: { a: [C('cross', 4)], b: [one, C('triangle', 6)] },
    top: C('whot', 20),
    current: 'b',
    calledShape: 'circle'
  });
  assert.equal(playableCards(state, 'b').length, 0, 'called shape still binds the 1');
  assert.equal(playCard(state, 'b', one.id).ok, false);
});

test('bot can pick a cross-shape 1 or 8 through playableCards', () => {
  const eight = C('square', 8);
  const state = makeState({
    hands: { a: [C('cross', 4)], b: [eight] },
    top: C('circle', 1),
    current: 'b'
  });
  const move = chooseMove(state, 'b');
  assert.equal(move.type, 'play');
  assert.equal(move.cardId, eight.id);
});

test('End at 0 Market: drawing the last card ends on lowest total, no reshuffle', () => {
  const last = C('cross', 3);
  const state = makeState({
    hands: { a: [C('circle', 4)], b: [C('star', 5), C('whot', 20)] },
    top: C('circle', 7),
    current: 'a',
    market: [last],
    discardBelow: [C('square', 9), C('triangle', 10)],
    rules: { mode: 'custom', noReshuffle: true }
  });
  const result = drawCards(state, 'a');
  assert.equal(result.ok, true);
  assert.equal(result.drawn, 1);
  assert.equal(state.finished, true);
  assert.equal(state.finishReason, 'count');
  assert.equal(state.market.length, 0);
  assert.equal(state.discard.length, 3, 'discard pile was not reshuffled');
  assert.ok(!result.events.some((e) => e.kind === 'reshuffle'));
  // a: 4 + 3 = 7. b: star 5 double = 10, plus Whot 20 = 30.
  assert.equal(state.winnerId, 'a');
  const pub = publicState(state, 'b');
  assert.deepEqual(pub.handValues, { a: 7, b: 30 });
  assert.equal(pub.tenderedHands.a.length, 2);
  assert.equal(pub.tenderedHands.b.length, 2);
  assert.ok(pub.tenderedHands.b.some((c) => c.value === 20));
});

test('End at 0 Market: Pick Two draw takes what is left, then ends', () => {
  const state = makeState({
    hands: { a: [C('circle', 4)], b: [C('square', 6)] },
    top: C('circle', 2),
    current: 'b',
    market: [C('cross', 11)],
    pendingPick: 2,
    pendingKind: 2,
    rules: { mode: 'custom', noReshuffle: true }
  });
  const result = drawCards(state, 'b');
  assert.equal(result.ok, true);
  assert.equal(result.drawn, 1, 'drew the one card left of the two owed');
  assert.equal(state.finished, true);
  assert.equal(state.finishReason, 'count');
  // a: 4. b: 6 + 11 = 17.
  assert.equal(state.winnerId, 'a');
});

test('End at 0 Market: Pick Three empties the Market exactly and ends', () => {
  const state = makeState({
    hands: { a: [C('circle', 13)], b: [C('square', 6)] },
    top: C('circle', 5),
    current: 'b',
    market: [C('cross', 3), C('triangle', 3), C('star', 1)],
    pendingPick: 3,
    pendingKind: 3,
    rules: { mode: 'custom', noReshuffle: true }
  });
  const result = drawCards(state, 'b');
  assert.equal(result.drawn, 3);
  assert.equal(state.finished, true);
  assert.equal(state.finishReason, 'count');
  // a: 13. b: 6 + 3 + 3 + star 1 double 2 = 14.
  assert.equal(state.winnerId, 'a');
});

test('End at 0 Market: General Market empties the Market and ends', () => {
  const general = C('circle', 14);
  const state = makeState({
    hands: {
      a: [general, C('circle', 4)],
      b: [C('square', 6)],
      c: [C('triangle', 9)]
    },
    top: C('circle', 7),
    current: 'a',
    market: [C('cross', 3)],
    rules: { mode: 'custom', noReshuffle: true }
  });
  const result = playCard(state, 'a', general.id);
  assert.equal(result.ok, true);
  assert.equal(state.finished, true);
  assert.equal(state.finishReason, 'count');
  assert.equal(state.market.length, 0);
  // a: 4. b: 6 + 3 = 9 (drew the last card). c: 9 (nothing left).
  assert.equal(state.winnerId, 'a');
  const pub = publicState(state, 'a');
  assert.deepEqual(pub.handValues, { a: 4, b: 9, c: 9 });
});

test('End at 0 Market: game continues while cards remain in the Market', () => {
  const state = makeState({
    hands: { a: [C('circle', 4)], b: [C('square', 6)] },
    top: C('circle', 7),
    current: 'a',
    market: [C('cross', 3), C('triangle', 3)],
    rules: { mode: 'custom', noReshuffle: true }
  });
  const result = drawCards(state, 'a');
  assert.equal(result.drawn, 1);
  assert.equal(state.finished, false);
  assert.equal(currentPlayerId(state), 'b');
});

test('Standard mode still reshuffles and forces noReshuffle off', () => {
  assert.equal(normalizeRules({ mode: 'standard', noReshuffle: true }).noReshuffle, false);
  assert.equal(normalizeRules({ noReshuffle: true }).mode, 'custom');
  const state = makeState({
    hands: { a: [C('circle', 4)], b: [C('square', 6)] },
    top: C('circle', 7),
    current: 'a',
    market: [C('cross', 3)],
    discardBelow: [C('square', 9), C('triangle', 10), C('star', 4)]
  });
  assert.equal(drawCards(state, 'a').drawn, 1);
  assert.equal(state.finished, false);
  assert.equal(currentPlayerId(state), 'b');
  const second = drawCards(state, 'b');
  assert.equal(second.drawn, 1);
  assert.equal(state.finished, false, 'reshuffle supplied the draw');
  assert.ok(second.events.some((e) => e.kind === 'reshuffle'));
});

test('optional Call Last card rule: call prevents catch, uncalled allows catch (+2), clears on next turn', () => {
  const deck = [
    // deal 5 each to a, b (10 cards), then start card, then market
    { id: 'c1', shape: 'circle', value: 3 }, { id: 'b1', shape: 'circle', value: 4 },
    { id: 'c2', shape: 'circle', value: 7 }, { id: 'b2', shape: 'circle', value: 10 },
    { id: 'c3', shape: 'circle', value: 11 }, { id: 'b3', shape: 'circle', value: 12 },
    { id: 'c4', shape: 'circle', value: 13 }, { id: 'b4', shape: 'triangle', value: 3 },
    { id: 'c5', shape: 'triangle', value: 4 }, { id: 'b5', shape: 'triangle', value: 7 },
    { id: 's0', shape: 'circle', value: 9 },
    { id: 'm1', shape: 'square', value: 3 }, { id: 'm2', shape: 'square', value: 7 },
    { id: 'm3', shape: 'star', value: 3 }, { id: 'm4', shape: 'star', value: 4 }
  ];
  // 1) Catch succeeds when player drops to 1 card without calling
  const g1 = createGame({ playerIds: ['a', 'b'], rules: { mode: 'custom', callLastCard: true }, deck });
  assert.equal(g1.rules.callLastCard, true);
  // Trim a's hand to 2 cards so next play drops to 1
  g1.hands.a = [{ id: 'c1', shape: 'circle', value: 3 }, { id: 'c5', shape: 'triangle', value: 4 }];
  const p1 = playCard(g1, 'a', 'c1');
  assert.equal(p1.ok, true);
  assert.deepEqual(publicState(g1, 'a').lastCardUncalledIds, ['a']);
  assert.ok(!p1.events.some((e) => e.kind === 'last-card'), 'no auto Last Card event when callLastCard is on');
  const caught = catchLastCard(g1, 'b', 'a');
  assert.equal(caught.ok, true);
  assert.equal(caught.drawn, 2);
  assert.equal(g1.hands.a.length, 3);
  assert.deepEqual(publicState(g1, 'a').lastCardUncalledIds, []);

  // 2) Calling Last card prevents being caught
  const g2 = createGame({ playerIds: ['a', 'b'], rules: { mode: 'custom', callLastCard: true }, deck });
  g2.hands.a = [{ id: 'c1', shape: 'circle', value: 3 }, { id: 'c5', shape: 'triangle', value: 4 }];
  playCard(g2, 'a', 'c1');
  const called = callLastCard(g2, 'a');
  assert.equal(called.ok, true);
  assert.deepEqual(publicState(g2, 'a').lastCardUncalledIds, []);
  const lateCatch = catchLastCard(g2, 'b', 'a');
  assert.equal(lateCatch.ok, false);

  // 3) Reaching next turn clears catchability
  const g3 = createGame({ playerIds: ['a', 'b'], rules: { mode: 'custom', callLastCard: true }, deck });
  g3.hands.a = [{ id: 'c1', shape: 'circle', value: 3 }, { id: 'c5', shape: 'triangle', value: 4 }];
  playCard(g3, 'a', 'c1');
  assert.deepEqual(publicState(g3, 'b').lastCardUncalledIds, ['a']);
  // b plays a card -> turn advances back to a -> a is no longer catchable
  const pb = playCard(g3, 'b', 'b1');
  assert.equal(pb.ok, true);
  assert.deepEqual(publicState(g3, 'b').lastCardUncalledIds, []);
  assert.equal(catchLastCard(g3, 'b', 'a').ok, false);

  // 4) Standard rules are unaffected (callLastCard off by default)
  const gStd = createGame({ playerIds: ['a', 'b'], rules: { mode: 'standard' }, deck });
  assert.equal(gStd.rules.callLastCard, false);
  gStd.hands.a = [{ id: 'c1', shape: 'circle', value: 3 }, { id: 'c5', shape: 'triangle', value: 4 }];
  const pStd = playCard(gStd, 'a', 'c1');
  assert.ok(pStd.events.some((e) => e.kind === 'last-card'), 'standard rules still auto-shout Last Card');
  assert.deepEqual(publicState(gStd, 'a').lastCardUncalledIds, []);
  assert.equal(catchLastCard(gStd, 'b', 'a').ok, false);
});
