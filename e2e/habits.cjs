// Habits and recurring tasks over time (pausing, changing the schedule, snoozing, starting offline), and
// TRUCE clocks that shouldn't run: overnight, while closed.
const {chromium} = require('playwright');
const {rows, row} = require('./util.cjs');
const assert = require('assert');
const BASE = process.env.E2E_BASE || 'http://localhost:3300', step = s => console.log('✓', s);
const pad = n => String(n).padStart(2, '0'), HOUR = 36e5;
const T0 = new Date(); T0.setHours(15, 0, 0, 0);
const at = (n, h = 0, m = 0) => { const d = new Date(T0); d.setDate(d.getDate() + n); d.setHours(h, m, 0, 0); return d; };
const dk = n => { const d = at(n); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const dow = n => (at(n).getDay() + 6) % 7 + 1;
const newKey = () => Array.from({length: 20}, () => '0123456789ABCDEFGHJKMNPQRSTVWXYZ'[Math.random() * 32 | 0]).join('');
const li = name => `#view .task:has-text("${name}")`, main = name => `${li(name)} .task-main`;
const rule = o => ({id: 'r1', name: 'Gym', freq: 'daily', days: [], dom: 1, start: dk(-9), urgency: 2, impact: 2, habit: true, paused: false, lastGen: dk(0), createdAt: +at(-9), updatedAt: 1, ...o});
const did = n => ({id: 'r1-x' + n, ruleId: 'r1', seq: 20 - n, name: 'Gym', urgency: 2, impact: 2, day: dk(-n), done: true, doneAt: +at(-n, 9), createdAt: +at(-n, 8), noTruce: true, updatedAt: 1});

(async () => {
  const b = await chromium.launch(), errs = [];
  const open = async (key, when, seed = {}) => {
    const c = await b.newContext({viewport: {width: 1100, height: 900}}), p = await c.newPage();
    p.setDefaultTimeout(10000); p.on('pageerror', e => errs.push(e.message));
    await p.clock.install({time: when});
    await p.addInitScript(([k, s]) => { if (localStorage.getItem('seeded')) return; localStorage.setItem('seeded', '1'); if (k) localStorage.setItem('td.key', JSON.stringify(k)); for (const n in s) localStorage.setItem(n, JSON.stringify(s[n])); }, [key, seed]);
    await p.goto(BASE); await p.clock.resume(); await p.waitForTimeout(700);
    return p;
  };
  const wake = async (p, when) => { if (when) await p.clock.setSystemTime(when); await p.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); dispatchEvent(new Event('focus')); }); await p.waitForTimeout(700); };
  const settled = async p => { for (let i = 0; i < 60; i++) { await p.waitForTimeout(150); if (await p.textContent('#syncText') === 'Synced') { await p.waitForTimeout(450); if (await p.textContent('#syncText') === 'Synced') return; } } throw new Error('did not settle: ' + await p.textContent('#syncText')); };
  const add = async (p, name, high) => { if (high) { await p.click('label[for="add-u-3"]'); await p.click('label[for="add-i-3"]'); } await p.fill('#taskName', name); await p.press('#taskName', 'Enter'); await p.waitForTimeout(100); };
  const named = (p, n) => row(p, t => t.name === n), chip = async (p, n) => ((await p.$$eval(`${li(n)} .tc`, e => e.map(x => x.textContent)))[0] || '');
  const recur = p => p.evaluate(() => { document.querySelector('#recurBox').open = true; });
  const strip = async p => { await p.click('[data-view="done"]'); const r = await p.evaluate(() => { const h = document.querySelector('.habit'), c = [...h.querySelectorAll('.hs')].slice(-10); return {days: c.map(x => x.className.replace('hs ', '')[0]).join(''), stats: h.querySelector('.h-stats').textContent, tip: c[7].dataset.tt}; }); await p.click('[data-view="day"]'); return r; };
  const close = (...ps) => Promise.all(ps.map(p => p.context().close()));

  { // ---------- pausing (d done, m missed, p due today, o not expected) ----------
    const p = await open(null, at(0, 10), {'td.rules': [rule({lastGen: dk(-1)})], 'td.tasks': [9, 8, 7, 6, 5, 4, 3, 2, 1].map(did)});
    assert.equal((await strip(p)).days, 'dddddddddp'); await recur(p); await p.click('[data-ract="pause"]');
    await wake(p, at(5, 10)); let s = await strip(p); assert.equal(s.days, 'ddddoooooo'); assert.match(s.stats, /9 in a row · 100%/); assert.match(s.tip, /paused/);
    assert.equal((await rows(p)).filter(t => t.missed).length, 0, 'the copy that was open when it was paused isn’t a miss');
    await p.click('[data-ract="pause"]'); await p.waitForTimeout(800); s = await strip(p); assert.equal(s.days, 'ddddooooop'); assert.match(s.stats, /9 in a row · 100%/);
    assert.equal((await rows(p)).filter(t => !t.done).length, 1, 'back today');
    await wake(p, at(7, 10)); s = await strip(p); assert.equal(s.days.slice(-3), 'mmp', 'after that, a skipped day counts again');
    step('days a habit is paused aren’t misses and don’t break the streak');
    await close(p);

    const q = await open(null, at(0, 10), {'td.rules': [rule({freq: 'weekly', days: [dow(-2)], start: dk(-30), lastGen: dk(-9), paused: true, updatedAt: +at(-6)})]});
    await recur(q); await q.click('[data-ract="pause"]'); await q.waitForTimeout(900); assert.equal((await rows(q)).length, 0); assert.match(await q.textContent('.rule-meta'), /Next: /);
    step('resuming a habit paused before this update doesn’t record a miss from the pause');
    await close(q);
  }

  { // ---------- changing the schedule ----------
    const days = [dow(0), dow(-2), dow(-4)].sort(), p = await open(null, at(0, 20), {'td.rules': [rule({freq: 'weekly', days, start: dk(-6)})], 'td.tasks': [0, 2, 4].map(did)});
    const s0 = await strip(p); await recur(p); await p.click('[data-ract="edit"]'); await p.click('label[for="rule-freq-daily"]'); await p.click('#ruleForm button[type=submit]'); await p.waitForTimeout(500);
    const s1 = await strip(p); assert.deepEqual([s1.days, s1.stats], [s0.days, s0.stats]);
    await p.click('[data-ract="edit"]'); await p.click('label[for="rule-freq-weekdays"]'); await p.click('#ruleForm button[type=submit]'); await p.waitForTimeout(400); assert.equal((await rows(p, 'rules'))[0].was.length, 1, 'changed twice in a day: one earlier schedule');
    await p.click('[data-ract="edit"]'); await p.click('label[for="rule-freq-daily"]'); await p.click('#ruleForm button[type=submit]'); await wake(p, at(2, 9));
    const s2 = await strip(p); assert.equal(s2.days.slice(-2), 'mp', 'the new schedule counts from the day it was set');
    step('a new schedule doesn’t add misses to past days');
    await close(p);
  }

  { // ---------- snoozing a habit; priority; planned and snoozed clocks ----------
    const p = await open(null, at(0, 10), {'td.rules': [rule({lastGen: dk(-1)})]});
    await p.click(main('Gym')); await p.click('#editSnooze'); assert.equal(await p.locator('.snz-note').count(), 0); await p.fill('#snzReason', 'sore'); await p.click('#snoozePop [role=menuitem]');
    await wake(p, at(1, 9)); await p.waitForTimeout(500); assert.equal(await p.locator(`${li('Gym')}:not(.done)`).count(), 1);
    await wake(p, at(2, 9)); await p.waitForTimeout(500); assert.equal((await rows(p)).filter(t => !t.done && t.day === dk(2)).length, 1);
    step('a daily habit snoozed to tomorrow is tomorrow’s copy, not a second one');
    await close(p);

    const q = await open(null, at(0, 10)); await recur(q); await q.fill('#ruleName', 'Water plants'); await q.click('label[for="rule-freq-daily"]'); await q.click('#ruleForm button[type=submit]'); await q.waitForTimeout(700);
    assert.equal((await named(q, 'Water plants')).truce.res, 72 * HOUR);
    await q.click('[data-ract="edit"]'); await q.click('label[for="rule-u-3"]'); await q.click('label[for="rule-i-3"]'); await q.click('#ruleForm button[type=submit]'); await q.waitForTimeout(500);
    assert.equal((await named(q, 'Water plants')).truce.res, 4 * HOUR); step('raising a recurring task’s priority gives its open ticket the new targets');

    await q.click('[data-nav="next"]'); await add(q, 'Submit form', true); await q.click('[data-nav="today"]'); await add(q, 'Sign lease', true);
    assert.equal((await named(q, 'Submit form')).truce.start, +at(1, 9));
    await q.click(main('Sign lease')); await q.click('#editSnooze'); assert.match(await q.textContent('.snz-note'), /9\sAM that day/); await q.fill('#snzReason', 'office shut'); await q.click('#snoozePop [role=menuitem]');
    await wake(q, at(1, 8)); assert.equal(await chip(q, 'Submit form'), '', 'not started'); assert.match(await chip(q, 'Sign lease'), /TRUCE paused until 9:00\sAM/);
    await q.click(main('Sign lease')); assert.match(await q.textContent('#editTruce'), /Resume now/); await q.keyboard.press('Escape');
    await wake(q, at(1, 9, 10)); assert.match(await chip(q, 'Submit form'), /Respond in 5 min/); assert.match(await chip(q, 'Sign lease'), /Resolve in 3 h 5\d min/);
    await add(q, 'Right now', true); assert.match(await chip(q, 'Right now'), /Respond in 15 min/); step('planned and snoozed tickets start their clocks at 9 am');
    await q.click('[data-nav="next"]'); await add(q, 'Moved plan', true); await q.click(main('Moved plan')); await q.fill('#editDay', dk(6)); assert.ok(!(await q.isVisible('#editDayNote'))); await q.click('#editForm button[type=submit]');
    await q.waitForTimeout(100); assert.equal((await named(q, 'Moved plan')).truce.start, +at(6, 9)); step('moving a ticket that hasn’t started moves its clock too');
    await close(q);

    const T = o => ({urgency: 3, impact: 3, done: false, notes: '', updatedAt: 1, createdAt: +at(-1, 10), ...o}), tr = (start, x) => ({start, resp: 9e5, res: 4 * HOUR, learnedResp: 0, learnedRes: 0, ...x});
    const o = await open(null, at(0, 10), {'td.tasks': [T({id: 'a', seq: 1, name: 'Planned before', day: dk(2), truce: tr(+at(2))}),
      T({id: 'b', seq: 2, name: 'Snoozed before', day: dk(3), truce: tr(+at(-1, 10)), ackAt: +at(-1, 11), comments: [{at: +at(-1, 11), kind: 'snooze', to: dk(3), text: 'x'}], pauses: [{from: +at(-1, 11), until: +at(3), reason: 'snooze', note: 'x'}]}),
      T({id: 'c', seq: 3, name: 'With hours', day: dk(2), truce: tr(+at(2), {wh: {d: [1, 2, 3, 4, 5, 6, 7], f: 600, t: 1080}})})]});
    const by = Object.fromEntries((await rows(o)).map(t => [t.id, t])); assert.equal(by.a.truce.start, +at(2, 9)); assert.equal(by.b.pauses[0].until, +at(3, 9)); assert.equal(by.c.truce.start, +at(2), 'your own hours decide');
    step('tickets planned or snoozed before this update move to 9 am as well');
    await close(o);
  }

  { // ---------- reopening; a guest's waiting time ----------
    const p = await open(null, at(0, 10), {'td.requests': [{id: 'gabc1234', name: 'Paint fence', urgency: 3, impact: 3, submittedAt: +at(0, 4), updatedAt: 1}]});
    await add(p, 'Fix bike'); await p.clock.setSystemTime(at(0, 12)); await p.click(`${li('Fix bike')} .check`); await p.waitForTimeout(200);
    await p.click('[data-req-act="accept"]'); const resp = async () => { await p.click(main('Paint fence')); return (await p.textContent('#editTruce .tr-row')).replace(/\s+/g, ' '); };
    assert.match(await resp(), /Missed by 7 h 45 min/); await p.click('label[for="edit-i-2"]'); await p.click('#editForm button[type=submit]'); assert.match(await resp(), /Missed by 7 h/); await p.keyboard.press('Escape');
    step('changing a guest ticket’s priority keeps how long they waited');
    await wake(p, at(10, 10)); await p.click('[data-view="done"]'); await p.click(`${li('Fix bike')} .check`); await p.waitForTimeout(500); await p.click('[data-view="day"]');
    assert.match(await chip(p, 'Fix bike'), /Resolve in 2 d 22 h/); let t = await named(p, 'Fix bike'); assert.equal(t.day, dk(10)); assert.ok(!t.carriedFrom); assert.equal(await p.locator(`${li('Fix bike')} .stale-bar`).count(), 0);
    await p.click('#toast button'); await p.waitForTimeout(200); t = await named(p, 'Fix bike'); assert.deepEqual([t.done, t.day, t.pauses.length], [true, dk(0), 0], 'Undo puts it back as it was');
    await p.click('[data-view="done"]'); assert.doesNotMatch(await p.textContent('[aria-label="TRUCE"]'), /1pause/);
    step('time spent closed doesn’t count when a ticket is reopened');
    await close(p);
  }

  { // ---------- starting without a connection ----------
    const key = newKey(), p = await open(key, at(0, 10), {'td.rules': [rule({habit: false, lastGen: dk(-1), name: 'Standup'})]}); await settled(p); await p.click(`${li('Standup')} .check`); await settled(p);
    const B = await open(key, at(0, 10)); await settled(B);
    await p.evaluate(() => navigator.serviceWorker.ready.then(() => 1)); await p.waitForTimeout(500);
    await p.context().setOffline(true); await p.clock.setSystemTime(at(1, 8)); await p.reload(); await p.clock.setSystemTime(at(1, 8)); await p.waitForTimeout(1500);
    assert.equal(await p.locator(`${li('Standup')}:not(.done)`).count(), 1, 'today’s list is there offline');
    await wake(B, at(1, 8)); await settled(B); await B.click(`${li('Standup')}:not(.done) .check`); await settled(B);
    await p.context().setOffline(false); await wake(p, at(1, 9)); await settled(p); await wake(B); await settled(B);
    for (const x of [p, B]) { const t = (await rows(x)).filter(t => t.day === dk(1)); assert.deepEqual([t.length, t[0].done], [1, true], 'done on the other device stays done, no second copy'); }
    step('recurring tasks appear when the app is opened offline, and give way to other devices later');
    await close(p, B);
  }
  console.log('errors:', errs.length ? errs : 'none'); assert.equal(errs.length, 0);
  await b.close();
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
