// Snoozing and TRUCE, the Snoozed list, finding tickets, guests following their tickets, and the guest
// link on every linked device.
const {chromium, devices} = require('playwright');
const {rows, row} = require('./util.cjs');
const assert = require('assert');
const BASE = process.env.E2E_BASE || 'http://localhost:3300', step = s => console.log('✓', s);
const pad = n => String(n).padStart(2, '0'), HOUR = 36e5, DAY = 864e5;
const mid = n => { const d = new Date(); d.setDate(d.getDate() + n); d.setHours(0, 0, 0, 0); return +d; };
const dk = n => { const d = new Date(mid(n)); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const newKey = () => Array.from({length: 20}, () => '0123456789ABCDEFGHJKMNPQRSTVWXYZ'[Math.random() * 32 | 0]).join('');

(async () => {
  const b = await chromium.launch(), errs = [];
  const open = async (opts = {}, key) => {
    const c = await b.newContext({viewport: {width: 1100, height: 900}, ...opts}), p = await c.newPage();
    p.on('pageerror', e => errs.push(e.message));
    if (key) await p.addInitScript(k => { if (!localStorage.getItem('td.key')) localStorage.setItem('td.key', JSON.stringify(k)); }, key);
    return p;
  };
  const seed = async (p, tasks) => { await p.goto(BASE); await p.evaluate(t => localStorage.setItem('td.tasks', JSON.stringify(t)), tasks); await p.reload(); await p.waitForTimeout(900); };
  const li = name => `#view .task:has-text("${name}")`, byId = (p, id) => row(p, t => t.id === id);
  const now = Date.now(), truce = (start, extra) => ({start, resp: HOUR, res: DAY, learnedResp: 0, learnedRes: 0, ...extra});
  const T = (id, seq, name, x = {}) => ({id, seq, name, urgency: 2, impact: 3, day: dk(0), done: false, doneAt: null, notes: '', createdAt: now - 2 * HOUR, updatedAt: 1, truce: truce(now - 2 * HOUR), ...x});

  { // ---------- snoozing pauses TRUCE ----------
    const p = await open();
    await seed(p, [T('a', 1, 'Fix the gate'),
      T('old', 2, 'Snoozed before the update', {createdAt: now - 3 * DAY, day: dk(6), ackAt: now - 2 * DAY, truce: truce(now - 3 * DAY), comments: [{at: now - 2 * DAY, kind: 'snooze', to: dk(6), text: 'parts on order'}]}),
      T('gone', 3, 'Finished after a snooze', {createdAt: now - 6 * DAY, day: dk(-1), ackAt: now - 5.5 * DAY, truce: truce(now - 6 * DAY), done: true, doneAt: mid(-1) + 2 * HOUR, comments: [{at: now - 5.5 * DAY, kind: 'snooze', to: dk(-1), text: 'on holiday'}]})]);
    let t = await byId(p, 'old');
    assert.deepEqual([t.pauses.length, t.pauses[0].from, t.pauses[0].until], [1, now - 2 * DAY, mid(6) + 9 * HOUR], 'tickets snoozed earlier get their pause');
    await p.click('#tab-done'); assert.match(await p.textContent('#doneResults'), /Within TRUCE/); await p.click('#tab-day');
    step('tickets snoozed before this update are paused too, and finished ones are no longer counted as missed');

    await p.click(`${li('Fix the gate')} .task-main`);
    await p.click('[data-quick="7"]'); assert.ok(await p.isVisible('#editDayNote'), 'moving the day says the clock keeps running');
    await p.click('[data-quick="0"]'); assert.ok(!(await p.isVisible('#editDayNote')));
    await p.click('#editSnooze'); await p.fill('#snzReason', 'waiting for Sam'); await p.fill('#snzDay', dk(5)); await p.click('[data-snz="pick"]'); await p.waitForTimeout(200);
    assert.match(await p.textContent('#toast'), /TRUCE paused/);
    t = await byId(p, 'a'); assert.equal(t.pauses[0].until, mid(5) + 9 * HOUR); assert.equal(await p.locator(li('Fix the gate')).count(), 0);
    assert.match(await p.textContent('.snoozed summary'), /Snoozed\s*2/);
    await p.click('.snoozed summary'); assert.match(await p.textContent('.snoozed li[data-id="a"]'), /waiting for Sam/);
    await p.click('.snoozed li[data-id="a"] [data-act="edit"]');
    assert.match(await p.textContent('#editTruce'), /Paused: Snoozed: waiting for Sam/); assert.match(await p.textContent('#editTruce'), /Resolution.*Paused/s);
    await p.fill('#editDay', dk(2)); await p.click('#editForm button[type="submit"]'); await p.waitForTimeout(150);
    t = await byId(p, 'a'); assert.equal(t.pauses[0].endedAt, mid(2) + 9 * HOUR, 'brought forward by hand: paused only until the new day');
    await p.click('.snoozed li[data-id="a"] [data-act="unsnooze"]'); await p.waitForTimeout(200);
    t = await byId(p, 'a'); assert.equal(t.day, dk(0)); assert.ok(t.pauses[0].endedAt <= Date.now()); assert.match(await p.textContent(`${li('Fix the gate')} .tc`), /Resolve in/);
    await p.click('#toast button'); await p.waitForTimeout(150); t = await byId(p, 'a'); assert.equal(t.day, dk(2)); assert.equal(t.pauses[0].endedAt, mid(2) + 9 * HOUR);
    step('snoozing pauses TRUCE until that day; moving it forward or bringing it back restarts the clock; undo works');

    // snoozing twice and a manual pause underneath: no time is taken off twice
    await p.click('.snoozed li[data-id="a"] [data-act="unsnooze"]'); await p.waitForTimeout(150);
    await p.click(`${li('Fix the gate')} .task-main`); await p.click('[data-tr="pause"]'); await p.selectOption('#pzFor', String(3 * DAY)); await p.click('[data-tr="dopause"]'); await p.click('#editSnooze');
    await p.click('[data-reason="waiting for Sam"]'); assert.equal(await p.inputValue('#snzReason'), 'waiting for Sam'); await p.click('#snoozePop [data-snz]'); await p.waitForTimeout(200);
    await p.click('.snoozed li[data-id="a"] [data-act="edit"]');
    const left = (await p.textContent('#editTruce .tr-row:nth-of-type(3) .tr-s')).trim(); assert.match(left, /^Paused · (21|22) h left$/, left);
    await p.keyboard.press('Escape');
    step('overlapping pauses are counted once');
    await p.context().close();
  }

  { // ---------- find ----------
    const p = await open({...devices['iPhone 13']});
    await seed(p, [T('o', 12, 'Renew car insurance'), T('n', 13, 'Email the school', {notes: 'Ask about the insurance form\nand the trip'}), T('d', 14, 'Compare insurance quotes', {done: true, doneAt: now - 40 * DAY, createdAt: now - 41 * DAY}),
      T('x', 15, 'Old insurance claim', {done: true, dropped: true, doneAt: now - DAY}), T('c', 16, 'Paint fence', {day: dk(3), comments: [{at: now - 1000, kind: 'snooze', to: dk(3), text: 'Insurance visit first'}]})]);
    await p.click('#openFind'); await p.waitForTimeout(150);
    const names = () => p.$$eval('#findOut .task-name', e => e.map(x => x.textContent));
    await p.fill('#findQ', 'INSURANCE');
    assert.deepEqual(await names(), ['Renew car insurance', 'Email the school', 'Paint fence', 'Old insurance claim', 'Compare insurance quotes']);
    assert.match(await p.textContent('#findOut'), /Snoozed to/); assert.match(await p.textContent('#findOut'), /Dropped/); assert.equal((await p.$$('#findOut .snip')).length, 2);
    await p.fill('#findQ', 'insurance form'); assert.deepEqual(await names(), ['Email the school']);
    await p.fill('#findQ', 't-014'); assert.deepEqual(await names(), ['Compare insurance quotes']);
    await p.fill('#findQ', '<b>'); assert.match(await p.textContent('#findOut'), /No ticket matches “<b>”/);
    await p.fill('#findQ', '12'); assert.equal((await names())[0], 'Renew car insurance');
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'header fits the phone');
    await p.press('#findQ', 'Enter'); await p.waitForTimeout(200);
    assert.ok(await p.isVisible('#editDlg')); assert.equal(await p.inputValue('#editName'), 'Renew car insurance');
    step('find: every ticket by name, note, comment or number, on a phone too');
    await p.context().close();
  }

  { // ---------- simpler tickets ----------
    const key = newKey(), A = await open({}, key), B = await open({...devices['iPhone 13']}, key);
    const refresh = async p => { await p.evaluate(() => dispatchEvent(new Event('focus'))); await p.waitForTimeout(900); };
    await A.goto(BASE); await A.waitForTimeout(700); await A.fill('#taskName', 'Row text'); await A.press('#taskName', 'Enter'); await A.waitForTimeout(900);
    const text = p => p.textContent(`${li('Row text')} .task-meta`);
    assert.doesNotMatch(await text(A), /urgency|impact/); assert.match(await A.getAttribute(`${li('Row text')} .pbadge`, 'title'), /Medium urgency, Medium impact/);
    await A.click('#openMore'); assert.ok(await A.isChecked('#simpleTgl'), 'on by default'); await A.click('#simpleTgl'); await A.click('#moreClose');
    assert.match(await text(A), /Med urgency · Med impact/); await A.waitForTimeout(900);
    await B.goto(BASE); await B.waitForTimeout(1200); assert.match(await text(B), /Med urgency · Med impact/, 'the other device follows');
    await B.click('#sync'); assert.ok(!(await B.isChecked('#simpleTgl'))); await B.click('#simpleTgl'); await B.waitForTimeout(900); await B.click('#moreClose'); assert.doesNotMatch(await text(B), /urgency/);
    await A.click('#openMore'); await refresh(A); assert.ok(await A.isChecked('#simpleTgl'), 'an open Settings sheet follows too'); await A.click('#moreClose');
    await A.reload(); await A.waitForTimeout(700); assert.doesNotMatch(await text(A), /urgency/);
    await A.click(`${li('Row text')} .check`); await A.waitForTimeout(200); assert.match(await text(A), /P3/);
    step('Settings: simpler tickets on by default, can be switched off, and syncs');
    await A.context().close(); await B.context().close();
  }

  { // ---------- guests ----------
    const key = newKey(), A = await open({}, key), B = await open({}, key);
    await A.goto(BASE); await A.waitForTimeout(800); await B.goto(BASE); await B.waitForTimeout(800);
    await A.click('#openGuests'); await A.click('[data-g="create"]'); await A.waitForSelector('#gLinkText'); const link = (await A.textContent('#gLinkText')).trim(); await A.waitForTimeout(1200);
    await B.evaluate(() => dispatchEvent(new Event('focus'))); await B.waitForTimeout(700); await B.click('#openGuests'); await B.waitForSelector('#gqr svg');
    assert.equal((await B.textContent('#gLinkText')).trim(), link);
    const stored = await A.evaluate(async key => (await (await fetch('/api/sync', {method: 'POST', headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + key}, body: JSON.stringify({since: 0, changes: []})})).text()), key);
    assert.ok(stored.includes('guestlink')); assert.ok(!stored.includes(link.split('#guest=')[1]), 'the server only holds a locked copy');
    step('the guest link and its QR code show on every linked device; the server can’t read it');
    await A.click('#guestClose'); await B.click('#guestClose');

    const G = await open(); await G.goto(link); await G.waitForSelector('#gTask');
    for (const n of ['Mend the tap', 'Sweep the yard']) { await G.fill('#gTask', n); await G.click('#gSend'); await G.waitForTimeout(400); }
    const refresh = async p => { await p.evaluate(() => dispatchEvent(new Event('focus'))); await p.waitForTimeout(900); };
    const status = async n => (await G.textContent(`#gSent .req:has-text("${n}") .req-status`)).trim();
    await refresh(A);
    for (const n of ['Mend the tap', 'Sweep the yard']) { await A.click(`.inbox-sec .req:has-text("${n}") [data-req-act="accept"]`); await A.waitForTimeout(200); }
    await A.waitForTimeout(1000); await refresh(G); assert.deepEqual([await status('Mend the tap'), await status('Sweep the yard')], ['Added', 'Added']);
    await A.click(`${li('Mend the tap')} .check`); await A.click(`${li('Sweep the yard')} .task-main`); await A.click('#editDrop'); await A.waitForTimeout(1200);
    await refresh(G); assert.deepEqual([await status('Mend the tap'), await status('Sweep the yard')], ['Done', 'Closed']);
    step('guests see their ticket go from Added to Done, or Closed if it was dropped');
    // changing the key keeps the shared link readable
    await A.click('#openMore'); await A.click('[data-sync="rekey"]'); await A.click('[data-sync="rekey-yes"]'); await A.waitForTimeout(1500);
    const k2 = (await A.textContent('#keyText')).replace(/^TD|-/g, ''); assert.notEqual(k2, key);
    const C = await open({}, k2); await C.goto(BASE); await C.waitForTimeout(1200); await C.click('#openGuests'); await C.waitForSelector('#gLinkText'); assert.equal((await C.textContent('#gLinkText')).trim(), link);
    await C.click('[data-g="stop"]'); await C.waitForTimeout(1200); await C.click('#guestClose');
    assert.equal((await rows(C, 'settings')).filter(x => x.id === 'guestlink').length, 0);
    step('…still there after changing the sync key, and gone once sharing stops');
    for (const p of [A, B, C, G]) await p.context().close();
  }
  console.log('errors:', errs.length ? errs : 'none'); assert.equal(errs.length, 0);
  await b.close();
})().catch(e => { console.error('FAIL', e.stack); process.exit(1); });
