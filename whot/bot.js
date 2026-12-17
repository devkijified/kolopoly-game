'use strict';
// Whot bot. Picks one legal move from the same playable list a human
// sees. It never reads another player's hand, only card counts, so a
// bot seat plays with the same information as a person at the table.

const { SHAPES, cardValue, playableCards } = require('./engine');

// The shape the bot holds most of once the Whot card leaves its hand.
// Ties go to the shape worth more, then to the first shape in order,
// so the call is steady and testable. No shape at all calls Circle.
function bestCalledShape(hand, playedId) {
  const counts = {};
  const worth = {};
  for (const shape of SHAPES) {
    counts[shape] = 0;
    worth[shape] = 0;
  }
  for (const card of hand) {
    if (card.id === playedId || card.shape === 'whot') continue;
    counts[card.shape] = (counts[card.shape] || 0) + 1;
    worth[card.shape] = (worth[card.shape] || 0) + cardValue(card);
  }
  let best = 'circle';
  for (const shape of SHAPES) {
    if (
      counts[shape] > counts[best] ||
      (counts[shape] === counts[best] && worth[shape] > worth[best])
    ) {
      best = shape;
    }
  }
  return best;
}

function nextPlayerId(state, playerId) {
  const ids = state.playerIds;
  const at = ids.indexOf(playerId);
  if (at === -1) return null;
  for (let step = 1; step <= ids.length; step++) {
    const id = ids[(at + step) % ids.length];
    if (id !== playerId && !state.eliminated.includes(id)) return id;
  }
  return null;
}

function isAttack(state, card) {
  if (card.value === 2) return true;
  if (card.value === 5 && !state.rules.noPick3) return true;
  if (card.value === 14) return true;
  if (card.value === 8) return true; // suspension, or hold on in custom rules
  if (card.value === 1) return true; // hold on keeps the next player waiting
  return false;
}

// chooseMove(state, playerId, rng)
// Returns { type: 'play', cardId, calledShape? } or { type: 'draw' }.
function chooseMove(state, playerId, rng) {
  const random = typeof rng === 'function' ? rng : Math.random;
  if (!state || state.finished) return { type: 'draw' };
  const hand = state.hands[playerId] || [];
  const playable = playableCards(state, playerId);
  if (playable.length === 0) return { type: 'draw' };

  // Facing a penalty, the only playable cards are defending 2s. Shed
  // the Star 2 first when held, it counts double in a hand count.
  if (state.pendingPick > 0) {
    const defence = playable.slice().sort((a, b) => cardValue(b) - cardValue(a))[0];
    return { type: 'play', cardId: defence.id };
  }

  const nextId = nextPlayerId(state, playerId);
  const nextCount = nextId ? (state.hands[nextId] || []).length : 99;

  // Keep Whot in hand while there is another legal play and playing
  // it would not leave the bot on Last Card or Check Up.
  let candidates = playable;
  const nonWhot = playable.filter((card) => card.shape !== 'whot');
  if (nonWhot.length > 0 && hand.length > 2) candidates = nonWhot;

  let best = null;
  let bestScore = -Infinity;
  for (const card of candidates) {
    // Shed heavy cards first, so a hand count hurts less.
    let score = cardValue(card);
    // An extra turn is worth a little on its own.
    if (card.value === 1 || card.value === 14) score += 3;
    if (card.value === 8 && state.rules.eightHoldOn) score += 3;
    // When the next player is about to go out, stop them. Pick cards
    // and General Market bury them; Hold On and Suspension simply
    // refuse them the turn.
    if (nextCount === 1 && isAttack(state, card)) {
      if (card.value === 2 || (card.value === 5 && !state.rules.noPick3)) score += 40;
      else if (card.value === 14) score += 34;
      else score += 28;
    } else if (nextCount === 2 && isAttack(state, card)) {
      score += 8;
    }
    // Staying on a shape the bot still holds keeps its next turn
    // alive when the table comes back around.
    if (card.shape !== 'whot') {
      const sameShapeLeft = hand.filter((c) => c.id !== card.id && c.shape === card.shape).length;
      score += Math.min(sameShapeLeft, 3) * 0.5;
    }
    // A whisper of chance so equal cards do not always fall the
    // same way across games.
    score += random() * 0.01;
    if (score > bestScore) {
      bestScore = score;
      best = card;
    }
  }

  const move = { type: 'play', cardId: best.id };
  if (best.shape === 'whot') move.calledShape = bestCalledShape(hand, best.id);
  return move;
}

module.exports = { chooseMove };
