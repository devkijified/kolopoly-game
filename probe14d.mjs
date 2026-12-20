// Throwaway probe: why does a seated play_again not fire after an ended inflation game?
import WebSocket from 'ws';
import { spawn } from 'child_process';
const PORT = 4216;
const server = spawn('node', ['server.js'], { cwd: '/home/hatch/workspace/kolopoly-game', env: { ...process.env, PORT: String(PORT), KP_TEST: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((res) => server.stdout.on('data', (d) => { if (String(d).includes('listening')) res(); }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function client(name) {
  const c = { name, state: null, playerId: null, errors: [] };
  c.ws = new WebSocket('ws://127.0.0.1:' + PORT);
  c.ws.on('message', (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.type === 'joined') { c.playerId = m.playerId; c.code = m.code; }
    if (m.type === 'state') c.state = m.room;
    if (m.type === 'error') c.errors.push(m.message);
  });
  c.send = (t, o) => c.ws.send(JSON.stringify(Object.assign({ type: t }, o || {})));
  c.open = new Promise((r) => c.ws.on('open', r));
  return c;
}
const a = client('Ada'); await a.open;
a.send('create_room', { name: 'Ada', token: 'danfo', mode: 'online', settings: { gameMode: 'inflation', preset: 'quick', timed: false, turnTimerSec: 0 } });
await sleep(600);
const code = a.state.code;
const b = client('Bola'); await b.open;
b.send('join_room', { code, name: 'Bola', token: 'keke' });
await sleep(600);
a.send('start_game', {});
await sleep(800);
console.log('status', a.state.status, 'turn', a.state.turnPlayerId, 'players', a.state.players.map((p) => p.id + ':' + p.name));
const loser = a.state.players.find((p) => p.id !== a.state.turnPlayerId);
(a.state.turnPlayerId === a.playerId ? b : a); // noop
const loserClient = loser.id === a.playerId ? a : b;
loserClient.send('leave', {});
await sleep(900);
console.log('after leave status', a.state.status, 'endReason', a.state.endReason);
a.send('start_game', {});
await sleep(500);
console.log('after start_game probe, host errors', JSON.stringify(a.errors));
a.send('play_again', {});
await sleep(900);
console.log('after host play_again status', a.state.status, 'host errors', JSON.stringify(a.errors), 'bola errors', JSON.stringify(b.errors));
server.kill();
process.exit(0);
