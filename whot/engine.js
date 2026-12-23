'use strict';
// Nigerian Whot engine. Pure game state and rules, no I/O. The server
// owns rooms, sockets, timers and money; this module owns the cards.
// Every move is validated here, and publicState is the only view a
// client should ever receive, because it never carries other hands.

const SHAPES = ['circle', 'triangle', 'cross', 'square', 'star'];

// The standard 54 card deck, shape by shape.
const DECK_VALUES = {
  circle: [1, 2, 3, 4, 5, 7, 8, 10, 11, 12, 13, 14],
  triangle: [1, 2, 3, 4, 5, 7, 8, 10, 11, 12, 13, 14],
  cross: [1, 2, 3, 5, 7, 10, 11, 13, 14],
  square: [1, 2, 3, 5, 7, 10, 11, 13, 14],
  star: [1, 2, 3, 4, 5, 7, 8]
};
const WHOT_COUNT = 5;

// Values that do something beyond matching. A starting card is never
// one of these, so the first player faces a plain match.
const ACTION_VALUES = [1, 2, 5, 8, 14, 20];

function isActionCard(card) {
  return !!card && ACTION_VALUES.includes(card.value);
}

function buildDeck(rules) {
  const deck = [];
  for (const shape of SHAPES) {
    for (const value of DECK_VALUES[shape]) {
      deck.push({ id: shape + '-' + value, shape, value });
    }
  }
  // Custom rule No Whot 20 deals a 49 card deck with no wild cards.
  if (!(rules && rules.noWhot20 === true)) {
    for (let i = 1; i <= WHOT_COUNT; i++) {
      deck.push({ id: 'whot-20-' + i, shape: 'whot', value: 20 });
    }
  }
  return deck;
}

// Rules always come out in one shape. Standard mode forces every
// toggle off, whatever was passed in. If mode is missing but a toggle
// is on, the room is treated as custom so a host choice is not lost.
function normalizeRules(input) {
  const src = input && typeof input === 'object' ? input : {};
  const toggles = {
    noPick3: src.noPick3 === true,
    noBlockPick2: src.noBlockPick2 === true,
    eightHoldOn: src.eightHoldOn === true,
    noWhot20: src.noWhot20 === true,
    noReshuffle: src.noReshuffle === true,
    callLastCard: src.callLastCard === true
  };
  let mode = 'standard';
  if (src.mode === 'custom') mode = 'custom';
  else if (src.mode == null && (toggles.noPick3 || toggles.noBlockPick2 || toggles.eightHoldOn || toggles.noWhot20 || toggles.noReshuffle || toggles.callLastCard)) mode = 'custom';
  if (mode === 'standard') {
    return { mode, noPick3: false, noBlockPick2: false, eightHoldOn: false, noWhot20: false, noReshuffle: false, callLastCard: false };
  }
  return { mode, ...toggles };
}

// Hand count value: a Star counts double its face, Whot counts 20,
// everything else counts its face.
function cardValue(card) {
  if (!card) return 0;
  if (card.shape === 'whot' || card.value === 20) return 20;
  if (card.shape === 'star') return card.value * 2;
  return card.value;
}

function handValue(cards) {
  return (cards || []).reduce((sum, card) => sum + cardValue(card), 0);
}

function shuffle(cards, rng) {
  const out = cards.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

function copyCard(card) {
  return card ? { id: card.id, shape: card.shape, value: card.value } : null;
}

// createGame({ playerIds, rules, rng, deck })
// Deals 5 cards each, flips 1 non-action starting card to the discard
// pile, and leaves the rest as the Market. A supplied deck is used in
// order (deal from the front, then the first non-action card starts),
// which is how tests build exact tables. Without one, a fresh deck
// is shuffled with rng.
function createGame(opts) {
  const options = opts || {};
  const playerIds = Array.isArray(options.playerIds) ? options.playerIds.slice() : [];
  if (playerIds.length < 2 || playerIds.length > 6) {
    throw new Error('Whot needs 2 to 6 players.');
  }
  if (new Set(playerIds).size !== playerIds.length) {
    throw new Error('Whot player ids must be unique.');
  }
  const rng = typeof options.rng === 'function' ? options.rng : Math.random;
  const rules = normalizeRules(options.rules);
  let pile;
  if (Array.isArray(options.deck)) {
    pile = options.deck.map(copyCard);
    if (rules.noWhot20) pile = pile.filter((card) => card.shape !== 'whot' && card.value !== 20);
  } else {
    pile = shuffle(buildDeck(rules), rng);
  }
  if (pile.length < playerIds.length * 5 + 1) {
    throw new Error('Not enough cards to deal this Whot game.');
  }

  const hands = {};
  for (const id of playerIds) hands[id] = [];
  for (let round = 0; round < 5; round++) {
    for (const id of playerIds) hands[id].push(pile.shift());
  }
  let startAt = pile.findIndex((card) => !isActionCard(card));
  if (startAt === -1) startAt = 0; // a hand-built deck with no plain card still starts
  const starting = pile.splice(startAt, 1)[0];

  const state = {
    playerIds,
    rules,
    hands,
    market: pile,
    discard: [starting],
    currentIndex: 0,
    calledShape: null,
    pendingPick: 0,
    pendingKind: null,
    holdOnChain: false,
    winnerId: null,
    finished: false,
    finishReason: null,
    eliminated: [],
    lastCardUncalled: {},
    turnCount: 0,
    lastEvent: null
  };
  // Kept off the enumerable surface so a serialized state stays plain
  // data. If a state is reloaded without it, shuffles fall back to
  // Math.random.
  Object.defineProperty(state, 'rng', { value: rng, writable: true, enumerable: false, configurable: true });
  return state;
}

function currentPlayerId(state) {
  if (!state || !Array.isArray(state.playerIds) || state.playerIds.length === 0) return null;
  return state.playerIds[state.currentIndex] != null ? state.playerIds[state.currentIndex] : null;
}

function topCard(state) {
  if (!state || !Array.isArray(state.discard) || state.discard.length === 0) return null;
  return state.discard[state.discard.length - 1];
}

function activeIds(state) {
  return state.playerIds.filter((id) => !state.eliminated.includes(id));
}

function isPlayable(state, card) {
  // A pending pick comes first: the chain never dodges Pick Two or Three.
  if (state.pendingPick > 0) {
    return state.pendingKind === 2 && !state.rules.noBlockPick2 && card.value === 2;
  }
  if (card.shape === 'whot' || card.value === 20) return true;
  // Hold On chain: on the immediate follow-up turn, any 1 or 8 plays
  // regardless of shape, on top of the usual shape or number match.
  // States saved before this rule have no flag and read as chain off.
  if (state.holdOnChain === true && (card.value === 1 || card.value === 8)) return true;
  const top = topCard(state);
  if (!top) return true;
  if (state.calledShape) return card.shape === state.calledShape;
  // 1 and 8 match each other across every shape, for whoever holds
  // the turn: the Hold On follow-up, the next player after a draw,
  // or the player after an 8 Suspension. Pending picks and a called
  // shape are handled above and still win.
  if ((top.value === 1 || top.value === 8) && (card.value === 1 || card.value === 8)) return true;
  return card.shape === top.shape || card.value === top.value;
}

function playableCards(state, playerId) {
  if (!state || state.finished) return [];
  if (!state.playerIds.includes(playerId)) return [];
  if (state.eliminated.includes(playerId)) return [];
  if (currentPlayerId(state) !== playerId) return [];
  return (state.hands[playerId] || []).filter((card) => isPlayable(state, card));
}

// Move the turn forward by a number of active seats, skipping anyone
// who has forfeited. Two steps in a 2 player game lands back on the
// same player, which is exactly how Suspension plays there.
function clearUncalledIfSafe(state) {
  if (!state || !state.lastCardUncalled) return;
  for (const id of Object.keys(state.lastCardUncalled)) {
    if (state.eliminated.includes(id) || (state.hands[id] || []).length !== 1) {
      delete state.lastCardUncalled[id];
    }
  }
}

function markLastCard(state, playerId, events) {
  if (state.rules && state.rules.callLastCard) {
    if (!state.lastCardUncalled) state.lastCardUncalled = {};
    state.lastCardUncalled[playerId] = true;
  } else {
    events.push({ kind: 'last-card', playerId, text: 'Last Card!' });
  }
}

function advance(state, steps) {
  const total = state.playerIds.length;
  let left = steps;
  let index = state.currentIndex;
  let guard = 0;
  while (left > 0 && guard < total * 4 + 4) {
    index = (index + 1) % total;
    guard++;
    if (!state.eliminated.includes(state.playerIds[index])) left--;
  }
  state.currentIndex = index;
  const nextId = state.playerIds[index];
  if (state.lastCardUncalled && nextId && state.lastCardUncalled[nextId]) {
    delete state.lastCardUncalled[nextId];
  }
}

function fail(error, message) {
  return { ok: false, error, message };
}

function recordEvents(state, events) {
  if (events.length > 0) state.lastEvent = events[events.length - 1];
  return events;
}

function finish(state, winnerId, reason) {
  state.winnerId = winnerId;
  state.finished = true;
  state.finishReason = reason;
  state.pendingPick = 0;
  state.pendingKind = null;
  state.calledShape = null;
  state.holdOnChain = false;
}

function handValuesOf(state) {
  const values = {};
  for (const id of activeIds(state)) values[id] = handValue(state.hands[id] || []);
  return values;
}

// Lowest hand value wins, then fewest cards, then earliest seat.
function countWinner(state) {
  let best = null;
  for (const id of activeIds(state)) {
    const hand = state.hands[id] || [];
    const value = handValue(hand);
    if (
      best === null ||
      value < best.value ||
      (value === best.value && hand.length < best.count)
    ) {
      best = { id, value, count: hand.length };
    }
  }
  return best ? best.id : null;
}

function tenderedHandsOf(state) {
  const hands = {};
  for (const id of activeIds(state)) hands[id] = (state.hands[id] || []).map(copyCard);
  return hands;
}

function finishByCount(state, events) {
  const winnerId = countWinner(state);
  const values = handValuesOf(state);
  finish(state, winnerId, 'count');
  events.push({
    kind: 'count-finish',
    playerId: winnerId,
    text: 'The Market is finished. Hands are counted.',
    handValues: values,
    tenderedHands: tenderedHandsOf(state)
  });
  return winnerId;
}

// Cards the Market can still supply: what is in it, plus the discard
// pile under the top card, which can be reshuffled back in.
function marketSupply(state) {
  if (state.rules && state.rules.noReshuffle) return state.market.length;
  return state.market.length + Math.max(0, state.discard.length - 1);
}

// Draw count cards into a hand. The caller checks supply first, so
// this never draws part of a penalty and then gives up.
function drawInto(state, playerId, count, events) {
  let drawn = 0;
  while (drawn < count) {
    if (state.market.length === 0) {
      if (state.rules && state.rules.noReshuffle) break;
      const top = state.discard.pop();
      const rng = typeof state.rng === 'function' ? state.rng : Math.random;
      state.market = shuffle(state.discard, rng);
      state.discard = top ? [top] : [];
      events.push({
        kind: 'reshuffle',
        playerId,
        text: 'The discard pile is shuffled back into the Market.'
      });
    }
    const card = state.market.shift();
    if (!card) break;
    state.hands[playerId].push(card);
    drawn++;
  }
  return drawn;
}

function shapeName(shape) {
  return shape ? shape.charAt(0).toUpperCase() + shape.slice(1) : '';
}

function cardName(card) {
  if (card.shape === 'whot') return 'Whot 20';
  return shapeName(card.shape) + ' ' + card.value;
}

// playCard(state, playerId, cardId, calledShape)
// Validates the turn, the card and the match, then applies the card
// effect. A final card wins at once, even an action card, and no
// penalty is left pending after the win.
function playCard(state, playerId, cardId, calledShape) {
  if (!state || state.finished) return fail('finished', 'This game is already finished.');
  if (!state.playerIds.includes(playerId)) return fail('unknown-player', 'That player is not in this game.');
  if (state.eliminated.includes(playerId)) return fail('eliminated', 'That player has left this game.');
  if (currentPlayerId(state) !== playerId) return fail('not-your-turn', 'It is not your turn yet.');

  const hand = state.hands[playerId] || [];
  const at = hand.findIndex((card) => card.id === cardId);
  if (at === -1) return fail('card-not-in-hand', 'That card is not in your hand.');
  const card = hand[at];
  if (!isPlayable(state, card)) {
    if (state.pendingPick > 0) {
      return fail('not-playable', 'You must pick ' + state.pendingPick + ' from the Market.');
    }
    return fail('not-playable', 'That card does not match the card on the table.');
  }
  const isWhot = card.shape === 'whot' || card.value === 20;
  const isFinalCard = hand.length === 1;
  if (isWhot && !isFinalCard && !SHAPES.includes(calledShape)) {
    return fail('called-shape-required', 'Pick the shape you want: Circle, Triangle, Cross, Square or Star.');
  }

  if (state.lastCardUncalled && state.lastCardUncalled[playerId]) {
    delete state.lastCardUncalled[playerId];
  }
  hand.splice(at, 1);
  state.discard.push(card);
  state.turnCount++;
  // The chain belongs to the follow-up turn this card creates, if any.
  // A 1 always holds on. An 8 holds on under eightHoldOn, and in a
  // 2 player game where Suspension lands the turn back on the player.
  // Every other card, including General Market, leaves the chain off.
  state.holdOnChain =
    card.value === 1 ||
    (card.value === 8 && (state.rules.eightHoldOn || activeIds(state).length === 2));
  const events = [{ kind: 'play', playerId, text: 'Played ' + cardName(card) + '.', card: copyCard(card) }];

  if (isFinalCard) {
    finish(state, playerId, 'checkup');
    events.push({ kind: 'check-up', playerId, text: 'Check Up!' });
    recordEvents(state, events);
    return { ok: true, events };
  }

  const wasDefending = state.pendingPick > 0 && state.pendingKind === 2 && card.value === 2;

  if (isWhot) {
    state.calledShape = calledShape;
    events.push({
      kind: 'whot-called',
      playerId,
      text: 'Whot! ' + shapeName(calledShape) + ' is called.',
      card: copyCard(card),
      calledShape
    });
    advance(state, 1);
  } else {
    state.calledShape = null;
    if (card.value === 1) {
      events.push({ kind: 'hold-on', playerId, text: 'Hold On. Play again.', card: copyCard(card) });
      // Turn stays with this player.
    } else if (card.value === 2) {
      state.pendingPick = wasDefending ? state.pendingPick + 2 : 2;
      state.pendingKind = 2;
      events.push({
        kind: 'pick-two',
        playerId,
        text: wasDefending
          ? 'Blocked. Pick ' + state.pendingPick + ' moves to the next player.'
          : 'Pick Two.',
        card: copyCard(card),
        pendingPick: state.pendingPick
      });
      advance(state, 1);
    } else if (card.value === 5 && !state.rules.noPick3) {
      state.pendingPick = 3;
      state.pendingKind = 3;
      events.push({
        kind: 'pick-three',
        playerId,
        text: 'Pick Three.',
        card: copyCard(card),
        pendingPick: state.pendingPick
      });
      advance(state, 1);
    } else if (card.value === 8 && state.rules.eightHoldOn) {
      events.push({ kind: 'hold-on', playerId, text: 'Hold On. Play again.', card: copyCard(card) });
      // Turn stays with this player at every table size.
    } else if (card.value === 8) {
      events.push({ kind: 'suspension', playerId, text: 'Suspension. Next player is skipped.', card: copyCard(card) });
      advance(state, 2);
    } else if (card.value === 14) {
      const others = activeIds(state).filter((id) => id !== playerId);
      if (state.rules.noReshuffle) {
        const draws = [];
        for (const id of others) {
          if (state.market.length === 0) break;
          drawInto(state, id, 1, events);
          draws.push({ playerId: id, count: 1 });
        }
        events.push({
          kind: 'general-market',
          playerId,
          text: 'General Market. Everyone else picks one. Play again.',
          card: copyCard(card),
          draws
        });
        clearUncalledIfSafe(state);
        if (hand.length === 1) markLastCard(state, playerId, events);
        if (state.market.length === 0) finishByCount(state, events);
        recordEvents(state, events);
        return { ok: true, events };
      }
      if (marketSupply(state) < others.length) {
        clearUncalledIfSafe(state);
        if (hand.length === 1) markLastCard(state, playerId, events);
        finishByCount(state, events);
        recordEvents(state, events);
        return { ok: true, events };
      }
      const draws = [];
      for (const id of others) {
        drawInto(state, id, 1, events);
        draws.push({ playerId: id, count: 1 });
      }
      events.push({
        kind: 'general-market',
        playerId,
        text: 'General Market. Everyone else picks one. Play again.',
        card: copyCard(card),
        draws
      });
      // Turn stays with this player.
    } else {
      advance(state, 1);
    }
  }

  clearUncalledIfSafe(state);
  if (hand.length === 1) {
    markLastCard(state, playerId, events);
  }
  recordEvents(state, events);
  return { ok: true, events };
}

// drawCards(state, playerId)
// The current player picks from the Market: the full pending penalty
// when one is aimed at them, otherwise one card. Either way the turn
// passes. If the Market and the reshuffle together cannot supply the
// full draw, nobody draws part of it; the round ends on hand count.
function drawCards(state, playerId) {
  if (!state || state.finished) return { ...fail('finished', 'This game is already finished.'), events: [], drawn: 0 };
  if (!state.playerIds.includes(playerId)) return { ...fail('unknown-player', 'That player is not in this game.'), events: [], drawn: 0 };
  if (state.eliminated.includes(playerId)) return { ...fail('eliminated', 'That player has left this game.'), events: [], drawn: 0 };
  if (currentPlayerId(state) !== playerId) return { ...fail('not-your-turn', 'It is not your turn yet.'), events: [], drawn: 0 };

  const need = state.pendingPick > 0 ? state.pendingPick : 1;
  const events = [];
  state.turnCount++;
  state.holdOnChain = false;

  if (state.rules && state.rules.noReshuffle) {
    const wasPendingNR = state.pendingPick > 0;
    const drawnNR = drawInto(state, playerId, Math.min(need, state.market.length), events);
    state.pendingPick = 0;
    state.pendingKind = null;
    clearUncalledIfSafe(state);
  if (drawnNR > 0) {
      events.push({
        kind: 'draw',
        playerId,
        text: wasPendingNR ? 'Picked ' + drawnNR + ' from the Market.' : 'Picked one from the Market.',
        count: drawnNR
      });
    }
    if (state.market.length === 0) {
      finishByCount(state, events);
    } else {
      advance(state, 1);
    }
    recordEvents(state, events);
    return { ok: true, events, drawn: drawnNR };
  }

  if (marketSupply(state) < need) {
    finishByCount(state, events);
    recordEvents(state, events);
    return { ok: true, events, drawn: 0 };
  }

  const wasPending = state.pendingPick > 0;
  const drawn = drawInto(state, playerId, need, events);
  clearUncalledIfSafe(state);
  state.pendingPick = 0;
  state.pendingKind = null;
  events.push({
    kind: 'draw',
    playerId,
    text: wasPending ? 'Picked ' + drawn + ' from the Market.' : 'Picked one from the Market.',
    count: drawn
  });
  advance(state, 1);
  recordEvents(state, events);
  return { ok: true, events, drawn };
}

// forfeit(state, playerId)
// The player leaves the round. A penalty aimed at them is cleared,
// the turn moves on if it was theirs, and one player left standing
// wins the round.
function forfeit(state, playerId) {
  if (!state || state.finished) return { ...fail('finished', 'This game is already finished.'), events: [] };
  if (!state.playerIds.includes(playerId)) return { ...fail('unknown-player', 'That player is not in this game.'), events: [] };
  if (state.eliminated.includes(playerId)) return { ...fail('eliminated', 'That player has already left this game.'), events: [] };

  const wasCurrent = currentPlayerId(state) === playerId;
  state.eliminated.push(playerId);
  const events = [{ kind: 'forfeit', playerId, text: 'Left the game.' }];

  if (wasCurrent) state.holdOnChain = false;
  if (wasCurrent && state.pendingPick > 0) {
    state.pendingPick = 0;
    state.pendingKind = null;
  }

  const remaining = activeIds(state);
  if (remaining.length === 1) {
    finish(state, remaining[0], 'forfeit');
    events.push({ kind: 'win', playerId: remaining[0], text: 'Wins the round.' });
  } else if (wasCurrent) {
    advance(state, 1);
  }
  recordEvents(state, events);
  return { ok: true, events };
}

function callLastCard(state, playerId) {
  if (!state || state.finished) return fail('finished', 'This game is already finished.');
  if (!(state.rules && state.rules.callLastCard)) return fail('not-enabled', 'Call Last card is not enabled at this table.');
  if (!state.playerIds.includes(playerId)) return fail('unknown-player', 'That player is not in this game.');
  if (state.eliminated.includes(playerId)) return fail('eliminated', 'That player has left this game.');
  const hand = state.hands[playerId] || [];
  if (hand.length !== 1 || !(state.lastCardUncalled && state.lastCardUncalled[playerId])) {
    return fail('not-needed', 'You do not need to call Last Card right now.');
  }
  delete state.lastCardUncalled[playerId];
  const events = [{ kind: 'last-card', playerId, text: 'Last Card!' }];
  recordEvents(state, events);
  return { ok: true, events };
}

function catchLastCard(state, catcherId, targetId) {
  if (!state || state.finished) return { ...fail('finished', 'This game is already finished.'), events: [], drawn: 0 };
  if (!(state.rules && state.rules.callLastCard)) return { ...fail('not-enabled', 'Call Last card is not enabled at this table.'), events: [], drawn: 0 };
  if (!state.playerIds.includes(catcherId)) return { ...fail('unknown-player', 'That player is not in this game.'), events: [], drawn: 0 };
  if (state.eliminated.includes(catcherId)) return { ...fail('eliminated', 'That player has left this game.'), events: [], drawn: 0 };
  if (!targetId || targetId === catcherId || !state.playerIds.includes(targetId) || state.eliminated.includes(targetId)) {
    return { ...fail('invalid-target', 'Pick an opponent who forgot to call Last Card.'), events: [], drawn: 0 };
  }
  const hand = state.hands[targetId] || [];
  if (hand.length !== 1 || !(state.lastCardUncalled && state.lastCardUncalled[targetId])) {
    return { ...fail('not-catchable', 'That player cannot be caught right now.'), events: [], drawn: 0 };
  }
  delete state.lastCardUncalled[targetId];
  const events = [];
  let drawn = 0;
  if (state.rules.noReshuffle) {
    drawn = drawInto(state, targetId, Math.min(2, state.market.length), events);
  } else {
    const avail = Math.min(2, marketSupply(state));
    if (avail > 0) drawn = drawInto(state, targetId, avail, events);
  }
  events.push({
    kind: 'last-card-caught',
    playerId: catcherId,
    targetId,
    count: drawn,
    text: 'Caught without calling Last Card! Pick ' + drawn + '.'
  });
  clearUncalledIfSafe(state);
  if ((state.rules.noReshuffle && state.market.length === 0) || (!state.rules.noReshuffle && marketSupply(state) === 0 && drawn < 2)) {
    finishByCount(state, events);
  }
  recordEvents(state, events);
  return { ok: true, events, drawn };
}

// The only state a client may see. The viewer's own hand, counts for
// everyone else, and hand values only once the round is finished.
function publicState(state, viewerId) {
  const isPlayer = !!viewerId && state.playerIds.includes(viewerId);
  const cardCounts = {};
  for (const id of state.playerIds) cardCounts[id] = (state.hands[id] || []).length;
  return {
    yourHand: isPlayer ? (state.hands[viewerId] || []).map(copyCard) : [],
    topCard: copyCard(topCard(state)),
    calledShape: state.calledShape,
    marketCount: state.market.length,
    discardCount: state.discard.length,
    currentPlayerId: currentPlayerId(state),
    pendingPick: state.pendingPick,
    pendingKind: state.pendingKind,
    holdOnChain: state.holdOnChain === true,
    playableIds: isPlayer ? playableCards(state, viewerId).map((card) => card.id) : [],
    winnerId: state.winnerId,
    finished: state.finished,
    finishReason: state.finishReason,
    cardCounts,
    lastCardIds: activeIds(state).filter((id) => (state.hands[id] || []).length === 1),
    lastCardUncalledIds: (state.rules && state.rules.callLastCard)
      ? activeIds(state).filter((id) => !!(state.lastCardUncalled && state.lastCardUncalled[id]) && (state.hands[id] || []).length === 1)
      : [],
    eliminated: state.eliminated.slice(),
    handValues: state.finished ? handValuesOf(state) : null,
    tenderedHands: state.finished ? tenderedHandsOf(state) : null
  };
}

module.exports = {
  SHAPES,
  ACTION_VALUES,
  isActionCard,
  buildDeck,
  normalizeRules,
  cardValue,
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
};
