// Notifications against a real Postgres, with a local fake push service and a fake email API.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { handleSync, handleRekey } from '../lib/sync-core.js';
import { handleGuest } from '../lib/guest-core.js';
import { handleNotify, handleDigest, DIGEST_UTC, localDay, workSpan, pastTruce, tzOffsetMs } from '../lib/notify-core.js';

const ece = createRequire(import.meta.url)('http_ece');
const url = process.env.TEST_DATABASE_URL;
const skip = !url && 'TEST_DATABASE_URL not set';

test('digest schedule in vercel.json matches the app', () => {
  const v = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url)));
  const [min, hour] = v.crons.find(c => c.path === '/api/digest').schedule.split(' ');
  assert.equal(`${hour.padStart(2, '0')}:${min.padStart(2, '0')}`, DIGEST_UTC);
});

test('local day follows the time zone', () => {
  const t = new Date('2026-11-05T22:30:00Z');
  assert.equal(localDay('UTC', t), '2026-11-05');
  assert.equal(localDay('Asia/Kolkata', t), '2026-11-06');
  assert.equal(localDay('America/Los_Angeles', t), '2026-11-05');
  assert.equal(localDay('Not/AZone', t), '2026-11-05');
});

test('working hours: only time inside them counts', () => {
  const H = 3600e3, wh = { d: [1, 2, 3, 4, 5], f: 540, t: 1080 };          // Mon–Fri 09:00–18:00
  const at = (iso) => Date.parse(iso + 'Z');
  // Fri 13 Nov 2026 17:00 → Mon 16 Nov 10:00 UTC = 1 h Friday + 1 h Monday
  assert.equal(workSpan(at('2026-11-13T17:00:00'), at('2026-11-16T10:00:00'), wh), 2 * H);
  assert.equal(workSpan(at('2026-11-13T17:00:00'), at('2026-11-16T10:00:00'), null), 65 * H);
  assert.equal(workSpan(at('2026-11-14T08:00:00'), at('2026-11-15T20:00:00'), wh), 0, 'a whole weekend counts for nothing');
  // the same moments seen from India (UTC+5:30): Fri 22:30 → Mon 15:30 local = 6.5 h of Monday
  const ist = tzOffsetMs('Asia/Kolkata', new Date('2026-11-13T17:00:00Z'));
  assert.equal(ist, 5.5 * H);
  assert.equal(workSpan(at('2026-11-13T17:00:00'), at('2026-11-16T10:00:00'), wh, ist), 6.5 * H);
  const ticket = { truce: { start: at('2026-11-13T17:00:00'), res: 4 * H, wh } };
  assert.equal(pastTruce(ticket, at('2026-11-16T10:00:00')), false, '2 working hours used of 4');
  assert.equal(pastTruce(ticket, at('2026-11-16T13:30:00')), true, '5.5 working hours used of 4');
  assert.equal(pastTruce({ ...ticket, pauses: [{ from: at('2026-11-16T09:00:00'), until: at('2026-11-16T12:00:00') }] }, at('2026-11-16T13:30:00')), false, 'a 3 h pause in working time buys it back');
  // snoozed Friday 18:00 to Wednesday, with a shorter pause inside it: the overlap isn't taken off twice
  const snoozed = { truce: { start: at('2026-11-13T17:00:00'), res: 4 * H, wh }, pauses: [
    { from: at('2026-11-13T18:00:00'), until: at('2026-11-18T00:00:00'), reason: 'snooze' }, { from: at('2026-11-16T09:00:00'), until: at('2026-11-17T18:00:00') }] };
  assert.equal(pastTruce(snoozed, at('2026-11-17T17:00:00')), false, 'snoozed: never late');
  assert.equal(pastTruce(snoozed, at('2026-11-18T11:30:00')), false, '1 h before + 2.5 h after the snooze');
  assert.equal(pastTruce(snoozed, at('2026-11-18T12:30:00')), true, '1 h before + 3.5 h after the snooze');
  assert.equal(pastTruce({ truce: { start: at('2026-11-13T17:00:00'), res: 4 * H } }, at('2026-11-13T22:00:00')), true, 'no hours set: around the clock');
});

test('notifications', { skip }, async t => {
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  const query = (s, p) => pool.query(s, p).then(r => r.rows);

  // fake push service: records and decrypts what it receives
  const got = [];
  const devices = {};
  const pushSrv = http.createServer((req, res) => {
    const chunks = []; req.on('data', c => chunks.push(c)); req.on('end', () => {
      const id = req.url.split('/').pop(), d = devices[id];
      if (id === 'gone') { res.writeHead(410); return res.end(); }
      let payload = null;
      try { payload = JSON.parse(ece.decrypt(Buffer.concat(chunks), { version: 'aes128gcm', privateKey: d.ecdh, authSecret: d.auth }).toString()); } catch {}
      got.push({ id, auth: req.headers.authorization || '', payload });
      res.writeHead(201); res.end();
    });
  });
  // fake Resend
  const mails = [];
  const mailSrv = http.createServer((req, res) => {
    let b = ''; req.on('data', c => b += c); req.on('end', () => { mails.push({ auth: req.headers.authorization, ...JSON.parse(b) }); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"id":"x"}'); });
  });
  await new Promise(r => pushSrv.listen(0, r)); await new Promise(r => mailSrv.listen(0, r));
  const PUSH = `http://127.0.0.1:${pushSrv.address().port}/push/`;
  const env = { ALLOW_HTTP_PUSH: '1', RESEND_API_KEY: 're_test', RESEND_API_URL: `http://127.0.0.1:${mailSrv.address().port}/emails` };
  const device = id => {
    const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys(); const auth = crypto.randomBytes(16);
    devices[id] = { ecdh, auth };
    return { endpoint: PUSH + id, keys: { p256dh: ecdh.getPublicKey('base64url'), auth: auth.toString('base64url') } };
  };
  const OWNER = 'Bearer TD-RRRRR-SSSSS-TTTTT-VVVVV';
  const owner = (body, e = env) => handleNotify({ query, auth: OWNER, body, env: e });
  await handleSync({ query, auth: OWNER, body: { since: 0 } });
  await query('delete from push_subs', []); await query('delete from desk_settings', []);

  const phone = device('phone'), laptop = device('laptop');

  await t.test('status creates push keys once and reports nothing on yet', async () => {
    const s1 = await owner({ action: 'status', endpoint: phone.endpoint });
    const s2 = await owner({ action: 'status' });
    assert.equal(s1.status, 200);
    assert.equal(s1.json.publicKey, s2.json.publicKey, 'keys are stable');
    assert.equal(s1.json.device, null);
    assert.equal(s1.json.emailAvailable, true);
    assert.equal((await owner({ action: 'status' }, {})).json.emailAvailable, false);
    assert.equal((await handleNotify({ query, auth: undefined, body: { action: 'status' }, env })).status, 401);
  });

  await t.test('subscribe validates input and stores preferences', async () => {
    assert.equal((await owner({ action: 'subscribe', subscription: { endpoint: 'ftp://x', keys: phone.keys } })).status, 400);
    assert.equal((await owner({ action: 'subscribe', subscription: phone }, {})).status, 400, 'http endpoints only allowed in tests');
    assert.equal((await owner({ action: 'subscribe', subscription: phone, tz: 'Asia/Kolkata', prefs: { guest: true, digest: true } })).status, 200);
    assert.equal((await owner({ action: 'subscribe', subscription: laptop, tz: 'Asia/Kolkata', prefs: { guest: false, digest: true } })).status, 200);
    assert.deepEqual((await owner({ action: 'status', endpoint: laptop.endpoint })).json.device.prefs, { guest: false, digest: true });
  });

  await t.test('test push is delivered and decrypts', async () => {
    got.length = 0;
    const r = await owner({ action: 'test', endpoint: phone.endpoint });
    assert.deepEqual(r.json, { sent: 1, failed: 0 });
    assert.equal(got[0].id, 'phone');
    assert.match(got[0].auth, /^vapid t=/);
    assert.equal(got[0].payload.body, 'Notifications are working on this device.');
  });

  await t.test('a guest ticket notifies devices that want it, and emails', async () => {
    await owner({ action: 'email', address: 'me@example.com', guest: true, digest: true, tz: 'Asia/Kolkata' });
    assert.equal((await owner({ action: 'email', address: 'not-an-email' })).status, 400);
    const link = await handleGuest({ query, auth: OWNER, body: { action: 'create', mode: 'submit', ttlMinutes: 60 }, env });
    got.length = 0; mails.length = 0;
    const s = await handleGuest({ query, auth: 'Guest ' + link.json.token, body: { action: 'submit', name: 'Printer jammed', urgency: 3, impact: 3, from: 'Sam' }, env });
    assert.equal(s.status, 200); assert.match(s.json.id, /^g/);
    assert.deepEqual(got.map(g => g.id), ['phone'], 'laptop opted out of guest alerts');
    assert.equal(got[0].payload.title, 'New ticket from Sam');
    assert.equal(got[0].payload.body, 'P1 Critical · Printer jammed');
    assert.equal(mails.length, 1);
    assert.equal(mails[0].to[0], 'me@example.com');
    assert.equal(mails[0].auth, 'Bearer re_test');
    assert.match(mails[0].subject, /Printer jammed/);

    // guest can see the status of what they sent
    const info = await handleGuest({ query, auth: 'Guest ' + link.json.token, body: { action: 'info', ids: [s.json.id, 'gnotreal123'] }, env });
    assert.deepEqual(info.json.statuses, { [s.json.id]: 'waiting', gnotreal123: 'reviewed' });
    const now = Date.now();
    await handleSync({ query, auth: OWNER, body: { changes: [{ kind: 'requests', id: s.json.id, updatedAt: now + 5, body: { id: s.json.id, name: 'Printer jammed', urgency: 3, impact: 3, status: 'added', resolvedAt: now } }] } });
    const info2 = await handleGuest({ query, auth: 'Guest ' + link.json.token, body: { action: 'info', ids: [s.json.id] }, env });
    assert.equal(info2.json.statuses[s.json.id], 'added');
    const st = await handleGuest({ query, auth: OWNER, body: { action: 'status' }, env });
    assert.equal(st.json.pending, 0, 'resolved requests no longer count as pending');
  });

  await t.test('daily summary: once per local day, skips empty desks, respects opt-outs', async () => {
    const day = localDay('Asia/Kolkata');
    await handleSync({ query, auth: OWNER, body: { changes: [
      { kind: 'tasks', id: 'd1', updatedAt: 1, body: { id: 'd1', name: 'Pay invoice', urgency: 3, impact: 3, day, done: false } },
      { kind: 'tasks', id: 'd2', updatedAt: 1, body: { id: 'd2', name: 'Old thing', urgency: 2, impact: 2, day: '2020-01-01', done: false } },
      { kind: 'tasks', id: 'd3', updatedAt: 1, body: { id: 'd3', name: 'Done thing', urgency: 1, impact: 1, day, done: true } },
      { kind: 'tasks', id: 'd4', updatedAt: 1, body: { id: 'd4', name: 'Late one', urgency: 1, impact: 1, day, done: false, truce: { start: Date.now() - 10 * 3600e3, resp: 3600e3, res: 4 * 3600e3 }, pauses: [{ from: Date.now() - 9 * 3600e3, until: Date.now() - 8 * 3600e3, reason: 'waiting' }] } },
      { kind: 'tasks', id: 'd5', updatedAt: 1, body: { id: 'd5', name: 'Paused long', urgency: 1, impact: 1, day, done: false, truce: { start: Date.now() - 5 * 3600e3, resp: 3600e3, res: 4 * 3600e3 }, pauses: [{ from: Date.now() - 4 * 3600e3, until: Date.now() + 3600e3, reason: 'blocked' }] } },
    ] } });
    got.length = 0; mails.length = 0;
    const r = await handleDigest({ query, env });
    assert.deepEqual(r.json, { pushed: 2, emailed: 1, skipped: 0 });
    assert.match(got[0].payload.body, /^4 open today \(1 P1\) · 1 carried over · 1 past TRUCE$/);
    assert.match(mails[0].text, /P1  Pay invoice/);
    assert.match(mails[0].text, /Old thing  \(carried over\)/);
    assert.doesNotMatch(mails[0].text, /Done thing/);
    const again = await handleDigest({ query, env });
    assert.deepEqual(again.json, { pushed: 0, emailed: 0, skipped: 3 }, 'not twice on the same day');

    await owner({ action: 'prefs', endpoint: phone.endpoint, prefs: { guest: true, digest: false } });
    await query('update push_subs set last_digest = null', []); await query('update desk_settings set last_digest = null', []);
    got.length = 0;
    await handleDigest({ query, env });
    assert.deepEqual(got.map(g => g.id), ['laptop'], 'phone opted out of the summary');
  });

  await t.test('daily summary: what will be on today’s list, before the app has been opened', async () => {
    const auth = 'Bearer TD-MMMMM-NNNNN-PPPPP-QQQQQ', now = new Date('2026-12-25T02:00:00Z'), day = '2026-12-25';
    const put = (kind, id, body) => ({ kind, id, updatedAt: 1, body: { id, urgency: 2, impact: 2, ...body } }), daily = { freq: 'daily', days: [], start: '2026-12-01', lastGen: '2026-12-24' };
    await handleSync({ query, auth, body: { changes: [
      put('rules', 'gym', { ...daily, name: 'Gym', habit: true }), put('rules', 'standup', { ...daily, name: 'Standup', urgency: 3 }), put('rules', 'off', { ...daily, name: 'Paused one', paused: true }), put('rules', 'odd', { name: 7 }),
      put('tasks', 'g24', { name: 'Gym', ruleId: 'gym', day: '2026-12-24', done: false, noTruce: true }),
      put('tasks', 'later', { name: 'Tax return', urgency: 3, impact: 3, day: '2027-01-09', done: false }), put('tasks', 'now', { name: 'Post parcel', day, done: false }),
    ] } });
    await handleNotify({ query, auth, env, body: { action: 'email', address: 'me@example.com', tz: 'UTC' } });
    mails.length = 0; await handleDigest({ query, env, now });
    const m = mails.find(x => x.to[0] === 'me@example.com');
    assert.match(m.subject, /: 3 open today \(1 P2\)$/, m.subject);
    assert.match(m.text, /Gym/); assert.match(m.text, /P2 {2}Standup/); assert.doesNotMatch(m.text, /Tax return|Paused one|carried/);
    await query('delete from desk_settings where email = $1', ['me@example.com']);
  });

  await t.test('changing the sync key turns notifications off everywhere but on the device that did it', async () => {
    const fresh = () => 'TD-' + Array.from({ length: 4 }, () => crypto.randomBytes(5).reduce((s, b) => s + '0123456789ABCDEFGHJKMNPQRSTVWXYZ'[b % 32], '')).join('-');          // a replaced key stays replaced, so new ones each run
    const K1 = fresh(), K2 = fresh(), mine = device('mine'), other = device('other'), as = (k, body) => handleNotify({ query, env, auth: 'Bearer ' + k, body });
    for (const s of [mine, other]) assert.equal((await as(K1, { action: 'subscribe', subscription: s, tz: 'UTC' })).status, 200);
    assert.equal((await handleRekey({ query, env, auth: 'Bearer ' + K1, body: { action: 'rekey', newKey: K2, endpoint: mine.endpoint } })).status, 200);
    assert.ok((await as(K2, { action: 'status', endpoint: mine.endpoint })).json.device); assert.equal((await as(K2, { action: 'status', endpoint: other.endpoint })).json.device, null);
    const link = await handleGuest({ query, env, auth: 'Bearer ' + K2, body: { action: 'create', mode: 'submit', ttlMinutes: 60 } });
    got.length = 0; await handleGuest({ query, env, auth: 'Guest ' + link.json.token, body: { action: 'submit', name: 'Private', urgency: 2, impact: 2 } });
    assert.deepEqual(got.map(g => g.id), ['mine']);
    await query('delete from push_subs where endpoint = $1', [mine.endpoint]);
  });

  await t.test('CRON_SECRET is enforced when set', async () => {
    assert.equal((await handleDigest({ query, env: { ...env, CRON_SECRET: 's3cret' } })).status, 401);
    assert.equal((await handleDigest({ query, auth: 'Bearer s3cret', env: { ...env, CRON_SECRET: 's3cret' } })).status, 200);
  });

  await t.test('dead subscriptions are removed; unsubscribe works', async () => {
    const gone = device('gone');
    await owner({ action: 'subscribe', subscription: gone, tz: 'UTC' });
    const r = await owner({ action: 'test' });
    assert.equal(r.json.failed, 1);
    assert.equal((await query('select 1 from push_subs where endpoint = $1', [gone.endpoint])).length, 0);
    await owner({ action: 'unsubscribe', endpoint: laptop.endpoint });
    assert.equal((await owner({ action: 'status', endpoint: laptop.endpoint })).json.device, null);
  });

  pushSrv.close(); mailSrv.close();
  await pool.end();
});
