// Several devices (and tabs) on one desk: nothing a device does by itself may undo what someone did
// elsewhere, and two people's edits of the same ticket are both kept.
const {chromium} = require('playwright');
const {rows, row} = require('./util.cjs');
const assert = require('assert');
const BASE = process.env.E2E_BASE || 'http://localhost:3300', step = s => console.log('✓', s);
const pad = n => String(n).padStart(2, '0'), HOUR = 36e5;
const T0 = new Date(); T0.setHours(15, 0, 0, 0);
const at = (n, h = 0) => { const d = new Date(T0); d.setDate(d.getDate() + n); d.setHours(h, 0, 0, 0); return d; };
const dk = n => { const d = at(n); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const newKey = () => Array.from({length: 20}, () => '0123456789ABCDEFGHJKMNPQRSTVWXYZ'[Math.random() * 32 | 0]).join('');

(async () => {
  const b = await chromium.launch(), errs = [];
  const device = async (key, when = T0) => {
    const c = await b.newContext({viewport: {width: 1100, height: 900}}), p = await c.newPage();
    p.on('pageerror', e => errs.push(e.message));
    await p.clock.install({time: when});
    await p.addInitScript(k => { if (k && !localStorage.getItem('td.key')) localStorage.setItem('td.key', JSON.stringify(k)); }, key);
    await p.goto(BASE); await p.clock.resume(); await p.waitForTimeout(700);
    return p;
  };
  const wake = async (p, when) => { if (when) await p.clock.setSystemTime(when); await p.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); dispatchEvent(new Event('focus')); }); };
  const settled = async p => { for (let i = 0; i < 60; i++) { await p.waitForTimeout(150); if (await p.textContent('#syncText') === 'Synced') { await p.waitForTimeout(450); if (await p.textContent('#syncText') === 'Synced') return; } } throw new Error('did not settle: ' + await p.textContent('#syncText')); };
  const add = async (p, name) => { await p.fill('#taskName', name); await p.press('#taskName', 'Enter'); };
  const li = name => `#view .task:has-text("${name}")`;
  const snooze = async (p, name, day, why) => {
    await p.click(`${li(name)} .task-main`); await p.click('#editSnooze');
    await p.fill('#snzReason', why); await p.fill('#snzDay', day); await p.press('#snzReason', 'Enter');
    assert.equal(await p.evaluate(() => document.activeElement.dataset.snz), 'pick', 'Enter goes to the date you chose, not to Tomorrow');
    await p.keyboard.press('Enter'); await p.waitForTimeout(200);
  };
  const named = (p, n) => row(p, t => t.name === n);
  const slow = (p, ms) => p.route('**/api/sync', async r => { await new Promise(x => setTimeout(x, ms)); await r.continue().catch(() => {}); });

  { // ---------- the reported bug ----------
    const key = newKey(), A = await device(key);
    await add(A, 'Renew passport'); await settled(A);
    const B = await device(key); await settled(B);
    await snooze(B, 'Renew passport', dk(12), 'waiting for photos'); await settled(B);
    let t = await named(B, 'Renew passport');
    assert.equal(t.day, dk(12)); assert.equal(t.pauses.length, 1);
    assert.deepEqual([t.pauses[0].reason, t.pauses[0].until, t.pauses[0].from], ['snooze', +at(12), t.comments[0].at], 'TRUCE paused from the snooze to the start of that day');
    await slow(A, 1500);                              // the first answer after a night is slow: the database was asleep
    await wake(A, at(1, 8)); await A.waitForTimeout(700);
    await settled(A);
    await wake(B, at(1, 9)); await settled(B);
    for (const p of [A, B]) {
      t = await named(p, 'Renew passport');
      assert.equal(t.day, dk(12)); assert.equal(t.comments[0].text, 'waiting for photos'); assert.equal(t.pauses.length, 1);
      assert.equal(await p.locator(`${li('Renew passport')}`).count(), 0, 'not on the next day’s list');
      assert.match(await p.textContent('.snoozed summary'), /Snoozed\s*1/);
    }
    step('a ticket snoozed to a later date stays snoozed when another device left open overnight wakes up');

    // the same, with that device offline all along
    await A.unroute('**/api/sync'); await A.context().setOffline(true);
    await add(B, 'Call the bank'); await settled(B);
    await A.context().setOffline(false); await wake(A); await settled(A); await A.context().setOffline(true);
    await snooze(B, 'Call the bank', dk(9), 'closed for the holidays'); await settled(B);
    await wake(A, at(2, 8)); await A.waitForTimeout(1500);
    assert.equal((await named(A, 'Call the bank')).day, dk(2), 'offline, A can only carry it over');
    await A.context().setOffline(false); await wake(A); await settled(A); await wake(B, at(2, 9)); await settled(B);
    for (const p of [A, B]) { t = await named(p, 'Call the bank'); assert.equal(t.day, dk(9)); assert.equal(t.pauses.length, 1); }
    step('…and when it was offline and had already carried the ticket over');

    // the snooze itself is made offline and arrives after the other device carried the ticket over
    await add(A, 'Book dentist'); await settled(A); await wake(B); await settled(B);
    await B.context().setOffline(true); await snooze(B, 'Book dentist', dk(20), 'after payday');
    await wake(A, at(3, 8)); await A.waitForTimeout(900); await settled(A);
    assert.equal((await named(A, 'Book dentist')).day, dk(3));
    await B.context().setOffline(false); await wake(B, at(3, 9)); await settled(B); await wake(A); await settled(A);
    for (const p of [A, B]) { t = await named(p, 'Book dentist'); assert.equal(t.day, dk(20)); assert.equal(t.comments.length, 1); assert.equal(t.pauses.length, 1); }
    step('a snooze made offline wins over a carry-over that reached the server first');
    await A.context().close(); await B.context().close();
  }

  { // ---------- edits of one ticket on two devices ----------
    const key = newKey(), A = await device(key); await add(A, 'Plan trip'); await settled(A);
    const B = await device(key); await settled(B);
    await A.context().setOffline(true); await B.context().setOffline(true);
    await snooze(A, 'Plan trip', dk(5), 'need dates from Sam');
    await B.waitForTimeout(1100);
    await B.click(`${li('Plan trip')} .task-main`); await B.fill('#editNotes', 'Trains, not flights'); await B.click('label[for="edit-u-3"]');
    await B.click('[data-tr="pause"]'); await B.selectOption('#pzReason', 'waiting'); await B.click('[data-tr="dopause"]');
    await B.click('#editForm button[type="submit"]'); await B.waitForTimeout(200);
    await A.context().setOffline(false); await wake(A); await settled(A);
    await B.context().setOffline(false); await wake(B); await settled(B); await wake(A); await settled(A);
    const [x, y] = [await named(A, 'Plan trip'), await named(B, 'Plan trip')];
    assert.deepEqual(x, y, 'both devices end up with the same ticket');
    assert.equal(x.day, dk(5)); assert.equal(x.notes, 'Trains, not flights'); assert.equal(x.urgency, 3);
    assert.deepEqual(x.comments.map(c => c.text), ['need dates from Sam']); assert.deepEqual(x.pauses.map(p => p.reason).sort(), ['snooze', 'waiting']);
    step('two devices editing the same ticket: snooze, notes, priority, comments and pauses are all kept');

    await A.context().setOffline(true); await B.context().setOffline(true);
    await A.click('.snoozed summary'); await A.click('.snoozed [data-act="unsnooze"]'); await A.waitForTimeout(150); await A.click(`${li('Plan trip')} .check`);
    await B.waitForTimeout(900); await B.click('.snoozed summary'); await B.click('.snoozed [data-act="edit"]'); await B.fill('#editNotes', 'Trains only'); await B.click('#editForm button[type="submit"]');
    await A.context().setOffline(false); await wake(A); await settled(A);
    await B.context().setOffline(false); await wake(B); await settled(B); await wake(A); await settled(A);
    for (const p of [A, B]) { const t = await named(p, 'Plan trip'); assert.equal(t.done, true); assert.equal(t.notes, 'Trains only'); }
    step('finishing a ticket on one device survives a later note from another');

    // undoing a snooze on one device isn't brought back by the other
    await add(A, 'Water plants'); await settled(A); await wake(B); await settled(B);
    await snooze(A, 'Water plants', dk(4), 'rain all week'); await settled(A); await wake(B); await settled(B);
    await A.context().setOffline(true); await A.click('#toast button'); await A.waitForTimeout(150);
    await B.click('.snoozed summary').catch(() => {}); if (!(await B.isVisible('.snoozed [data-act="edit"]'))) await B.click('.snoozed summary');
    await B.click('.snoozed [data-act="edit"]'); await B.fill('#editNotes', 'Balcony too'); await B.click('#editForm button[type="submit"]'); await settled(B);
    await A.context().setOffline(false); await wake(A); await settled(A); await wake(B); await settled(B);
    for (const p of [A, B]) { const t = await named(p, 'Water plants'); assert.equal(t.day, dk(0)); assert.deepEqual([t.comments.length, t.pauses.length, t.notes], [0, 0, 'Balcony too']); }
    step('undoing a snooze isn’t brought back by an edit elsewhere');
    await A.context().close(); await B.context().close();
  }

  { // ---------- recurring copies ----------
    const key = newKey(), A = await device(key);
    await A.click('#openRecur'); await A.fill('#ruleName', 'Stretch'); await A.click('label[for="rule-freq-daily"]'); await A.click('#ruleForm button[type="submit"]'); await A.waitForTimeout(500);
    await A.click(`${li('Stretch')} .check`); await settled(A);
    const B = await device(key); await settled(B);
    await wake(B, at(1, 7)); await B.waitForTimeout(700); await settled(B);
    await B.click(`${li('Stretch')} .check`); await settled(B);           // done early on B
    await slow(A, 1200); await wake(A, at(1, 9)); await A.waitForTimeout(500); await settled(A);
    await wake(B, at(1, 10)); await settled(B);
    for (const p of [A, B]) { const t = (await rows(p)).filter(t => t.name === 'Stretch' && t.day === dk(1)); assert.equal(t.length, 1); assert.equal(t[0].done, true, 'stays done'); }
    await B.click('#tab-day'); await B.click(`${li('Stretch')} .del`); await settled(B);
    step('a recurring task finished on one device isn’t reopened by another waking up later');
    await A.context().close(); await B.context().close();
  }

  { // ---------- an outdated tab from before this version ----------
    const key = newKey(), A = await device(key); await add(A, 'Old tab ticket'); await settled(A);
    const old = await named(A, 'Old tab ticket');
    await snooze(A, 'Old tab ticket', dk(8), 'not yet'); await settled(A);
    const r = await A.evaluate(async ([key, body]) => (await fetch('/api/sync', {method: 'POST', headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + key}, body: JSON.stringify({since: 0, changes: [{kind: 'tasks', id: body.id, body, deleted: false, updatedAt: body.updatedAt}]})})).json(),
      [key, {...old, day: dk(1), carriedFrom: dk(0), updatedAt: +at(1, 0)}]);
    assert.equal(r.changes.find(c => c.id === old.id).body.day, dk(8));
    step('a tab still running the previous version can’t undo a snooze either');
    await A.context().close();
  }

  { // ---------- two tabs, no sync; storage survives reloads and moves over from localStorage ----------
    const c = await b.newContext(), p1 = await c.newPage(), p2 = await c.newPage();
    for (const p of [p1, p2]) { p.on('pageerror', e => errs.push(e.message)); await p.goto(BASE); await p.waitForTimeout(400); }
    await add(p1, 'From tab one'); await p2.waitForSelector(li('From tab one'));
    await add(p2, 'From tab two'); await p1.waitForSelector(li('From tab two'));
    await p1.click(`${li('From tab two')} .check`); await p2.waitForTimeout(300);
    await p1.reload(); await p1.waitForTimeout(400);
    const all = await rows(p1); assert.deepEqual(all.map(t => t.name).sort(), ['From tab one', 'From tab two']); assert.equal(all.find(t => t.name === 'From tab two').done, true);
    assert.equal(await p1.evaluate(() => localStorage.getItem('td.tasks')), null);
    step('two tabs on one device keep each other’s changes');
    await p2.close();
    await p1.evaluate(t => localStorage.setItem('td.tasks', JSON.stringify(t)), [{id: 'legacy', seq: 9, name: 'From the old version', urgency: 1, impact: 3, day: dk(0), done: false, doneAt: null, notes: '', createdAt: Date.now() - 5 * HOUR, updatedAt: 5}]);
    await p1.reload(); await p1.waitForSelector(li('From the old version'));
    assert.equal((await rows(p1)).length, 3); assert.equal(await p1.evaluate(() => localStorage.getItem('td.tasks')), null);
    step('tickets saved by the previous version move over once, nothing lost');
    await c.close();

    // no IndexedDB at all: still works, in localStorage
    const c2 = await b.newContext(), q = await c2.newPage(); q.on('pageerror', e => errs.push(e.message));
    await q.addInitScript(() => { IDBFactory.prototype.open = () => { throw new Error('blocked'); }; });
    await q.goto(BASE); await q.waitForTimeout(300); await add(q, 'No database here'); await q.waitForTimeout(200);
    await q.reload(); await q.waitForSelector(li('No database here'));
    step('a browser that blocks IndexedDB falls back to localStorage');
    await c2.close();
  }

  { // ---------- a new version is picked up without a manual refresh ----------
    const A = await device(null); let tag = '"v1"';
    await A.route(BASE + '/', async r => r.request().method() === 'HEAD' ? r.fulfill({status: 200, headers: {etag: tag}}) : r.continue());
    await A.reload(); await A.waitForTimeout(400); await A.evaluate(() => { window.samePage = true; });
    const same = () => A.evaluate(() => !!window.samePage);
    await wake(A, at(0, 16)); await A.waitForTimeout(200); await wake(A, at(0, 17)); await A.waitForTimeout(400);
    assert.ok(await same(), 'same version: no reload');
    tag = '"v2"'; await A.fill('#taskName', 'half typed'); await wake(A, at(0, 18)); await A.waitForTimeout(400);
    assert.ok(await same(), 'not while you’re typing');
    await A.fill('#taskName', ''); await wake(A, at(0, 19)); await A.waitForTimeout(1000);
    assert.equal(await same(), false, 'reloaded');
    step('a window left open reloads itself after an update, but never in the middle of something');
    await A.context().close();
  }
  console.log('errors:', errs.length ? errs : 'none'); assert.equal(errs.length, 0);
  await b.close();
})().catch(e => { console.error('FAIL', e.stack); process.exit(1); });
