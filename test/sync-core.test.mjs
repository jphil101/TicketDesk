// Runs against a real Postgres. Point TEST_DATABASE_URL at a throwaway database:
//   TEST_DATABASE_URL=postgres://localhost:5432/ticketdesk_test npm test
// Skipped when TEST_DATABASE_URL is not set.
import test from 'node:test';
import assert from 'node:assert/strict';
import { handleSync, handleRekey, normalizeKey, deskIdFor, MAX_CHANGES, PULL_LIMIT } from '../lib/sync-core.js';
import { handleGuest } from '../lib/guest-core.js';

const url = process.env.TEST_DATABASE_URL;
const skip = !url && 'TEST_DATABASE_URL not set';

let pool, query;
if (url) {
  const { default: pg } = await import('pg');
  pool = new pg.Pool({ connectionString: url, max: 6 });
  query = (t, p) => pool.query(t, p).then(r => r.rows);
}

const KEY_A = 'TD-7K3QX-M2PZD-9VBNH-4RWEA';
const KEY_B = 'td 0000011111222223333344444'.slice(0, 2) + 'ABCDEFGHJKMNPQRSTVWX';
const call = (key, body, env) => handleSync({ query, auth: key ? 'Bearer ' + key : undefined, body, env });
const task = (id, name, updatedAt, extra = {}) => ({ kind: 'tasks', id, updatedAt, body: { id, name, urgency: 2, impact: 2, day: '2026-11-04', done: false, updatedAt, ...extra } });

test('key normalisation', () => {
  assert.equal(normalizeKey('TD-7K3QX-M2PZD-9VBNH-4RWEA'), '7K3QXM2PZD9VBNH4RWEA');
  assert.equal(normalizeKey('7k3qx m2pzd 9vbnh 4rwea'), '7K3QXM2PZD9VBNH4RWEA');
  assert.equal(normalizeKey('7K3QX-M2PZD-9VBNH-4RWEO'), '7K3QXM2PZD9VBNH4RWE0', 'O reads as zero');
  assert.equal(normalizeKey('short'), null);
  assert.equal(normalizeKey('7K3QX-M2PZD-9VBNH-4RWEU'), null, 'U is not in the alphabet');
  assert.notEqual(deskIdFor('A'.repeat(20)), deskIdFor('A'.repeat(20), 'pepper'));
});

test('database variable lookup', async () => {
  const { findDatabaseUrl } = await import('../lib/db.js');
  assert.equal(findDatabaseUrl({ DATABASE_URL: 'a', POSTGRES_URL: 'b' }).name, 'DATABASE_URL');
  assert.equal(findDatabaseUrl({ POSTGRES_URL: 'b' }).name, 'POSTGRES_URL');
  assert.equal(findDatabaseUrl({ TICKETDESK_DATABASE_URL: 'c', TICKETDESK_DATABASE_URL_UNPOOLED: 'd' }).name, 'TICKETDESK_DATABASE_URL');
  assert.equal(findDatabaseUrl({ DATABASE_URL_UNPOOLED: 'd', POSTGRES_URL_NON_POOLING: 'e' }), null);
  assert.equal(findDatabaseUrl({ DATABASE_URL: '' }), null);
});

test('sync against Postgres', { skip }, async t => {
  for (const t of ['push_subs', 'desk_settings', 'guest_links']) await query('drop table if exists ' + t, []);
  await query('drop table if exists items', []);
  await query('drop table if exists desks', []);

  await t.test('rejects missing and malformed keys', async () => {
    assert.equal((await call(null, {})).status, 401);
    assert.equal((await call('nope', {})).status, 401);
  });

  await t.test('validates changes', async () => {
    assert.equal((await call(KEY_A, { changes: [{ kind: 'x', id: 'a', updatedAt: 1, body: {} }] })).status, 400);
    assert.equal((await call(KEY_A, { changes: [{ kind: 'tasks', id: 'a/b', updatedAt: 1, body: {} }] })).status, 400);
    assert.equal((await call(KEY_A, { changes: [{ kind: 'tasks', id: 'a', updatedAt: 1 }] })).status, 400);
    assert.equal((await call(KEY_A, { changes: Array(MAX_CHANGES + 1).fill(task('a', 'x', 1)) })).status, 413);
    assert.equal((await call(KEY_A, '{bad json')).status, 400);
  });

  let cursorA = 0;
  await t.test('push then pull from a second device', async () => {
    const r = await call(KEY_A, { since: 0, changes: [task('t1', 'Fix login', 100), task('t2', 'Budget', 100)] });
    assert.equal(r.status, 200);
    assert.equal(r.json.changes.length, 2);
    cursorA = r.json.cursor;
    const other = await call(KEY_A, { since: 0 });
    assert.deepEqual(other.json.changes.map(c => c.body.name).sort(), ['Budget', 'Fix login']);
  });

  await t.test('settings items sync like any other', async () => {
    const r = await call(KEY_A, { changes: [{ kind: 'settings', id: 'truce', updatedAt: 150, body: { id: 'truce', targets: { 1: { resp: 600000, res: 7200000 } } } }] });
    assert.equal(r.status, 200);
    assert.equal(r.json.changes.find(c => c.kind === 'settings').body.targets[1].res, 7200000);
    cursorA = r.json.cursor;
  });

  await t.test('desks are isolated', async () => {
    const r = await call(KEY_B, { since: 0 });
    assert.equal(r.status, 200);
    assert.equal(r.json.changes.length, 0);
  });

  await t.test('last writer wins on updatedAt', async () => {
    await call(KEY_A, { changes: [task('t1', 'Fix login (newer)', 300)] });
    const stale = await call(KEY_A, { since: cursorA, changes: [task('t1', 'Fix login (stale)', 200)] });
    const t1 = stale.json.changes.find(c => c.id === 't1');
    assert.equal(t1.body.name, 'Fix login (newer)');
    cursorA = stale.json.cursor;
  });

  await t.test('a change made from an outdated version is refused, and the current row comes back', async () => {
    const K = 'TD-VVVVV-WWWWW-XXXXX-YYYYY', from = (id, name, at, baseAt, extra) => ({ ...task(id, name, at, extra), baseAt });
    let r = await call(K, { since: 0, changes: [from('v', 'one', 100, 0)] });
    assert.deepEqual(r.json.conflicts, []);
    r = await call(K, { since: 0, changes: [from('v', 'two', 200, 100)] });
    assert.deepEqual(r.json.conflicts, []);
    r = await call(K, { since: 0, changes: [from('v', 'two', 200, 100)] });
    assert.deepEqual(r.json.conflicts, [], 'the same change sent again is fine');
    r = await call(K, { since: r.json.cursor, changes: [from('v', 'late, but from version one', 900, 100), from('w', 'new', 900, 0)] });
    assert.deepEqual(r.json.conflicts.map(c => [c.id, c.body.name, c.updatedAt]), [['v', 'two', 200]]);
    assert.deepEqual(r.json.changes.map(c => c.id), ['w'], 'the rest of the push still counts');
    r = await call(K, { since: 0, changes: [from('v', 'merged', 901, 200)] });
    assert.equal(r.json.changes.find(c => c.id === 'v').body.name, 'merged');
    // creating something that exists, or was deleted, is a conflict too
    await call(K, { changes: [{ kind: 'tasks', id: 'w', updatedAt: 950, baseAt: 900, deleted: true }] });
    r = await call(K, { since: 0, changes: [from('w', 'recurring copy', 999, 0)] });
    assert.deepEqual(r.json.conflicts.map(c => [c.id, c.deleted, c.body]), [['w', true, null]]);
    assert.equal((await call(K, { changes: [from('v', 'x', 1000, -1)] })).status, 400);
  });

  await t.test('two devices writing from the same version: exactly one gets through', async () => {
    const K = 'TD-VVVVV-WWWWW-XXXXX-ZZZZZ';
    await call(K, { changes: [{ ...task('r', 'start', 100), baseAt: 0 }] });
    const out = await Promise.all(Array.from({ length: 6 }, (_, i) => call(K, { changes: [{ ...task('r', 'dev' + i, 200 + i), baseAt: 100 }] })));
    assert.equal(out.filter(o => o.json.conflicts.length === 0).length, 1);
  });

  await t.test('an old app version can’t carry over a ticket that was snoozed elsewhere', async () => {
    const K = 'TD-VVVVV-WWWWW-XXXXX-00000';
    await call(K, { changes: [task('s', 'Passport', 100, { day: '2026-12-01' })] });
    await call(K, { changes: [task('s', 'Passport', 200, { day: '2026-12-20', comments: [{ at: 200, kind: 'snooze', to: '2026-12-20', text: 'photos' }] })] });
    const carry = await call(K, { since: 0, changes: [task('s', 'Passport', 900, { day: '2026-12-02', carriedFrom: '2026-12-01' })] });
    assert.equal(carry.json.changes[0].body.day, '2026-12-20');
    // but it can still move it by hand, or carry it once it knows about the snooze
    const known = await call(K, { since: 0, changes: [task('s', 'Passport', 950, { day: '2026-12-02', carriedFrom: '2026-12-01', comments: [{ at: 200 }] })] });
    assert.equal(known.json.changes[0].body.day, '2026-12-02');
    await call(K, { changes: [task('odd', 'x', 1, { comments: 'not a list' }), task('odd2', 'x', 1)] });
    assert.equal((await call(K, { changes: [task('odd', 'y', 2, { comments: 7, carriedFrom: '2026-12-01' })] })).status, 200);
  });

  await t.test('deletes travel as tombstones', async () => {
    await call(KEY_A, { changes: [{ kind: 'tasks', id: 't2', updatedAt: 400, deleted: true }] });
    const r = await call(KEY_A, { since: cursorA });
    const t2 = r.json.changes.find(c => c.id === 't2');
    assert.equal(t2.deleted, true);
    assert.equal(t2.body, null);
    // An older edit can't resurrect it
    await call(KEY_A, { changes: [task('t2', 'Budget again', 350)] });
    const all = await call(KEY_A, { since: 0 });
    assert.equal(all.json.changes.find(c => c.id === 't2').deleted, true);
  });

  await t.test('pages never split a revision and never skip rows', async () => {
    const KEY_C = 'TD-ZZZZZ-YYYYY-XXXXX-WWWWW';
    const total = 1700;
    for (let off = 0; off < total; off += MAX_CHANGES) {
      const batch = Array.from({ length: Math.min(MAX_CHANGES, total - off) }, (_, n) => task('p' + (off + n), 'Item ' + (off + n), 10));
      assert.equal((await call(KEY_C, { changes: batch })).status, 200);
    }
    const seen = new Set();
    let cursor = 0, pages = 0, more = true;
    while (more) {
      const r = await call(KEY_C, { since: cursor });
      r.json.changes.forEach(c => seen.add(c.id));
      assert.ok(r.json.changes.length <= PULL_LIMIT);
      cursor = r.json.cursor; more = r.json.hasMore; pages++;
      assert.ok(pages < 10, 'pagination terminates');
    }
    assert.equal(seen.size, total);
    assert.ok(pages >= 2);
  });

  await t.test('concurrent pushes keep revisions ordered per desk', async () => {
    const KEY_D = 'TD-11111-22222-33333-44444';
    const start = (await call(KEY_D, { since: 0 })).json.cursor;
    await Promise.all(Array.from({ length: 12 }, (_, n) => call(KEY_D, { changes: [task('c' + n, 'Concurrent ' + n, 50 + n)] })));
    const r = await call(KEY_D, { since: start });
    assert.equal(r.json.changes.length, 12);
    const revs = r.json.changes.map(c => c.rev);
    assert.equal(new Set(revs).size, 12, 'each push gets its own revision');
  });

  await t.test('cursor ahead of the server resets', async () => {
    const r = await call(KEY_A, { since: 10_000_000 });
    assert.equal(r.json.reset, true);
    assert.ok(r.json.changes.length >= 2);
  });

  await t.test('ALLOW_NEW_DESKS=false blocks unknown keys only', async () => {
    const env = { ALLOW_NEW_DESKS: 'false' };
    assert.equal((await call('TD-99999-88888-77777-66666', {}, env)).status, 403);
    assert.equal((await call(KEY_A, {}, env)).status, 200);
  });

  await t.test('changing the sync key moves the desk and retires the old key', async () => {
    const OLD = 'TD-AAAAA-BBBBB-CCCCC-DDDDD', NEW = 'TD-EEEEE-FFFFF-GGGGG-HHHHH';
    await call(OLD, { changes: [task('k1', 'Keep me', 10), { kind: 'trash', id: 'k9', updatedAt: 11, body: { id: 'k9', task: { name: 'Binned' }, deletedAt: 11 } }] });
    const before = await call(OLD, { since: 0 });
    const link = await handleGuest({ query, auth: 'Bearer ' + OLD, body: { action: 'create', mode: 'submit', ttlMinutes: 60 } });
    const rk = (auth, newKey, env) => handleRekey({ query, auth: 'Bearer ' + auth, body: { action: 'rekey', newKey }, env });
    assert.equal((await rk(OLD, 'nope')).status, 400);
    assert.equal((await rk(OLD, OLD)).status, 400);
    assert.equal((await rk(OLD, KEY_A)).status, 409, 'cannot take over an existing desk');
    const r = await rk(OLD, NEW, { ALLOW_NEW_DESKS: 'false' });
    assert.equal(r.status, 200); assert.equal(r.json.items, 2);
    const old = await call(OLD, { since: 0 });
    assert.equal(old.status, 410); assert.equal(old.json.code, 'key_replaced');
    assert.equal((await call(OLD, { since: 0 }, { ALLOW_NEW_DESKS: 'true' })).status, 410, 'the old key never opens a fresh desk');
    const moved = await call(NEW, { since: 0 });
    assert.deepEqual(moved.json.changes.map(c => c.id).sort(), ['k1', 'k9']);
    assert.equal(moved.json.cursor, before.json.cursor, 'cursors carry over, so devices need no full re-download');
    assert.equal((await handleGuest({ query, auth: 'Guest ' + link.json.token, body: { action: 'info' } })).status, 200, 'the guest link moves too');
    assert.equal((await call(NEW, { changes: [task('k2', 'After', 20)] })).status, 200);
  });

  await t.test('looking a key up never opens a desk', async () => {
    const TYPO = 'TD-7K3QX-7K3QX-7K3QX-7K3QY', look = (k, env) => call(k, { action: 'check' }, env), n = async () => (await query('select count(*)::int as n from desks', []))[0].n;
    const before = await n(), miss = await look(TYPO);
    assert.equal(miss.status, 404); assert.equal(miss.json.code, 'no_desk'); assert.equal(await n(), before);
    assert.equal((await look(TYPO, { ALLOW_NEW_DESKS: 'false' })).status, 404);
    assert.equal((await look(KEY_A)).status, 200); assert.equal((await look('TD-AAAAA-BBBBB-CCCCC-DDDDD')).status, 410); assert.equal((await look('nope')).status, 401);
  });

  await t.test('the key itself is never stored', async () => {
    const rows = await query('select desk from desks', []);
    assert.ok(rows.every(r => !r.desk.includes('7K3QX')));
  });

  await pool.end();
});
