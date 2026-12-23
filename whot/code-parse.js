'use strict';

// Matches the 6-character table code alphabet used by newCode() in whot/server.js
// (excludes confusing characters I, L, O, 0, 1).
const TABLE_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const TABLE_CODE_RE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/;
const ROOM_LINK_RE = /(?:https?:\/\/)?whot\.kolopoly\.fun\/r\/([A-Za-z0-9]{6})(?=$|[\/?#\s.,!;)\]])/i;

function isValidTableCode(code) {
  return typeof code === 'string' && TABLE_CODE_RE.test(code.toUpperCase());
}

/**
 * Extract a valid 6-character Whot table code from clipboard text.
 * Accepts either a standalone 6-char code or a whot.kolopoly.fun/r/CODE link
 * (including inside a short invite message). Returns uppercase code or null.
 */
function parseJoinCode(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 500) return null;

  const linkMatch = trimmed.match(ROOM_LINK_RE);
  if (linkMatch) {
    const candidate = linkMatch[1].toUpperCase();
    return TABLE_CODE_RE.test(candidate) ? candidate : null;
  }

  const direct = trimmed.toUpperCase();
  if (TABLE_CODE_RE.test(direct)) return direct;
  return null;
}

module.exports = {
  TABLE_CODE_ALPHABET,
  TABLE_CODE_RE,
  isValidTableCode,
  parseJoinCode,
};
