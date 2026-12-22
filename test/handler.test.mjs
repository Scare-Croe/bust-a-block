// node test/handler.test.mjs   (Node 22.6+ with --experimental-strip-types, or Node 23.6+)
import assert from 'node:assert/strict';
import { handle } from '../supabase/functions/deepzero/handler.ts';

const rows = new Map();
const store = {
  async getPlayer(pid) { const r = rows.get(pid); return r ? structuredClone(r) : null; },
  async countPlayers() { return rows.size; },
  async savePlayer(r) { rows.set(r.pid, structuredClone(r)); },
  async deletePlayer(pid) { rows.delete(pid); },
  async listPublic() { return [...rows.values()].map(({ pid, created, ...p }) => structuredClone(p)); },
  async getEpoch() { return 'ep1'; },
};
let n = 0;
const call = (method, route, body, query = '', ip = 'ip' + n++) =>
  handle({ method, route, query: new URLSearchParams(query), bodyText: body === undefined ? '' : JSON.stringify(body), ip }, store, 1000);
const PID = 'a'.repeat(32), PID2 = 'b'.repeat(32);

let r = await call('GET', '/health');
assert.equal(r.status, 200); assert.equal(r.body.deepzero, true); assert.equal(r.body.epoch, 'ep1');

r = await call('POST', '/api/nick', { pid: PID, nick: 'Ab' });
assert.equal(r.status, 400);
r = await call('POST', '/api/nick', { pid: 'zz', nick: 'Digger' });
assert.equal(r.status, 400);
r = await call('POST', '/api/nick', { pid: PID, nick: 'Digger' });
assert.equal(r.status, 200); assert.equal(r.body.pub.length, 12);

r = await call('POST', '/api/submit', { pid: PID, nick: 'Digger', best: { deepest: 50.9, bogus: 5, peakDps: -1 }, weapon: 'Laser' });
assert.equal(r.status, 200); assert.deepEqual(r.body.improved, ['deepest']);
r = await call('POST', '/api/submit', { pid: PID, nick: 'Digger', best: { deepest: 40 } });
assert.deepEqual(r.body.improved, []);            // lower is ignored
r = await call('POST', '/api/submit', { pid: PID, nick: 'Digger', best: { deepest: 60, bosses: 12 }, weapon: 'Rail Gun' });
assert.deepEqual(r.body.improved.sort(), ['bosses', 'deepest']);
assert.equal(rows.get(PID).best.deepest, 60); assert.equal(rows.get(PID).weapon, 'Rail Gun');
r = await call('POST', '/api/submit', { pid: PID, nick: 'Digger', best: { bogus: 5 } });
assert.equal(r.status, 400);

await call('POST', '/api/submit', { pid: PID2, nick: 'Digger', best: { deepest: 70 } }); // same nickname is allowed
r = await call('GET', '/api/leaderboard', undefined, 'stat=deepest&limit=10');
assert.equal(r.status, 200); assert.equal(r.body.total, 2);
assert.equal(r.body.players[0].best.deepest, 70);
assert.equal(r.body.leaders.deepest.value, 70);
assert.ok(!JSON.stringify(r.body).includes(PID), 'secret id must never be returned');
assert.ok(!('pid' in r.body.players[0]));

r = await call('POST', '/api/leave', { pid: PID });
assert.equal(r.status, 200); assert.equal(rows.has(PID), false);
r = await call('POST', '/api/leave', { pid: 'nope' });
assert.equal(r.status, 400);

r = await handle({ method: 'POST', route: '/api/submit', query: new URLSearchParams(), bodyText: 'x'.repeat(3000), ip: 'big' }, store, 1000);
assert.equal(r.status, 413);
r = await handle({ method: 'POST', route: '/api/submit', query: new URLSearchParams(), bodyText: '{bad', ip: 'bad' }, store, 1000);
assert.equal(r.status, 400);
r = await call('GET', '/nope'); assert.equal(r.status, 404);

for (let i = 0; i < 30; i++) await call('POST', '/api/leave', { pid: 'x' }, '', 'flood');
r = await call('POST', '/api/leave', { pid: 'x' }, '', 'flood');
assert.equal(r.status, 429);
console.log('all handler tests passed');
