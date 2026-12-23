import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PUB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const app = fs.readFileSync(path.join(PUB, 'app.js'), 'utf8');
const voice = fs.readFileSync(path.join(PUB, 'voice.js'), 'utf8');

test('background audio: app pauses music/SFX and suspends the AudioContext when hidden', () => {
  assert.match(app, /function hideAudio\(\)/);
  assert.match(app, /audioCtx\.suspend\(\)/);
  assert.match(app, /if \(customSrc\) \{ try \{ customSrc\.pause\(\); \}/);
  assert.match(app, /document\.addEventListener\('visibilitychange', \(\) => \{\s*if \(document\.visibilityState === 'hidden'\) hideAudio\(\);/);
  assert.match(app, /window\.addEventListener\('pagehide', hideAudio\)/);
  assert.match(app, /document\.addEventListener\('freeze', hideAudio\)/);
});

test('background audio: no SFX or music scheduling while hidden', () => {
  for (const fn of ['beep', 'cardSnap', 'sfx']) {
    const at = app.indexOf('function ' + fn + '(');
    assert.ok(at > 0, fn);
    assert.match(app.slice(at, at + 120), /audioHidden\) return;/, fn + ' skips while hidden');
  }
  assert.match(app, /function scheduleMusic\(\) \{\s*if \(!audioCtx \|\| state\.soundMode !== 'all' \|\| audioHidden\) return;/);
  assert.match(app, /function unlockAudio\(\) \{\s*if \(audioHidden\) return;/);
});

test('background audio: music resumes only when the player had music on', () => {
  assert.match(app, /window\.addEventListener\('pageshow', showAudio\)/);
  const body = app.slice(app.indexOf('function showAudio()'), app.indexOf("window.addEventListener('pagehide', hideAudio)"));
  assert.match(body, /if \(state\.soundMode !== 'all' \|\| location\.pathname\.startsWith\('\/admin'\)\) return;/);
  // Never writes the saved preference.
  assert.doesNotMatch(app.slice(app.indexOf('let audioHidden = false;'), app.indexOf('function applySoundMode()')), /store\.set\('whot_sound'/);
});

test('background audio: no lock-screen media session for music', () => {
  assert.match(app, /ms\.metadata = null;/);
  assert.match(app, /ms\.setActionHandler\(a, null\)/);
  assert.doesNotMatch(app + voice, /mediaSession\.metadata = new /);
});

test('background audio: voice releases push-to-talk and silences remote voice while hidden', () => {
  assert.match(voice, /return v\.backgrounded \|\| v\.muteAll/);
  assert.match(voice, /if \(hidden\) stopPtt\(\);/);
  assert.match(voice, /window\.addEventListener\('pagehide', \(\) => setBackgrounded\(true\)\)/);
  assert.match(voice, /setBackgrounded,/);
});
