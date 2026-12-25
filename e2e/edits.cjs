// The ticket sheet never loses or overwrites anything; linking with a mistyped key; ticket numbers,
// Recently deleted, exports, past days, quick capture.
const {chromium} = require('playwright');
const {rows, row} = require('./util.cjs');
const assert = require('assert'), fs = require('fs');
const BASE = process.env.E2E_BASE || 'http://localhost:3300', step = s => console.log('✓', s);
const pad = n => String(n).padStart(2, '0');
const T0 = new Date(); T0.setHours(15, 0, 0, 0);
const at = (n, h = 0, m = 0) => { const d = new Date(T0); d.setDate(d.getDate() + n); d.setHours(h, m, 0, 0); return d; };
const dk = n => { const d = at(n); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const newKey = () => Array.from({length: 20}, () => '0123456789ABCDEFGHJKMNPQRSTVWXYZ'[Math.random() * 32 | 0]).join('');
const li = name => `#view .task:has-text("${name}")`, main = name => `${li(name)} .task-main`, SAVE = '#editForm button[type="submit"]';

(async () => {
  const b = await chromium.launch(), errs = [];
  const open = async (key, when = T0, seed = {}) => {
    const c = await b.newContext({viewport: {width: 1100, height: 900}, acceptDownloads: true}), p = await c.newPage();
    p.setDefaultTimeout(10000); p.on('pageerror', e => errs.push(e.message));
    await p.clock.install({time: when});
    await p.addInitScript(([k, s]) => { if (localStorage.getItem('seeded')) return; localStorage.setItem('seeded', '1'); if (k) localStorage.setItem('td.key', JSON.stringify(k)); for (const n in s) localStorage.setItem(n, JSON.stringify(s[n])); }, [key, seed]);
    await p.goto(BASE); await p.clock.resume(); await p.waitForTimeout(700);
    return p;
  };
  const wake = async (p, when) => { if (when) await p.clock.setSystemTime(when); await p.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); dispatchEvent(new Event('focus')); }); };
  const settled = async p => { for (let i = 0; i < 60; i++) { await p.waitForTimeout(150); if (await p.textContent('#syncText') === 'Synced') { await p.waitForTimeout(450); if (await p.textContent('#syncText') === 'Synced') return; } } throw new Error('did not settle: ' + await p.textContent('#syncText')); };
  const add = async (p, name) => { await p.fill('#taskName', name); await p.press('#taskName', 'Enter'); await p.waitForTimeout(80); };
  const named = (p, n) => row(p, t => t.name === n);
  const close = (...ps) => Promise.all(ps.map(p => p.context().close()));

  { // ---------- a sheet left open while the ticket changes elsewhere ----------
    const key = newKey(), A = await open(key); await add(A, 'Renew passport'); await add(A, 'Call Sam'); await settled(A);
    const B = await open(key); await settled(B);
    await A.click(main('Renew passport')); await settled(A); await wake(B); await settled(B);
    await A.fill('#editNotes', 'bring the old one');
    await B.click(main('Renew passport')); await B.click('#editSnooze'); await B.fill('#snzReason', 'waiting for photos'); await B.fill('#snzDay', dk(12)); await B.click('[data-snz="pick"]'); await settled(B);
    await wake(A); await settled(A);
    assert.equal(await A.inputValue('#editDay'), dk(12), 'the open sheet shows the new day'); assert.equal(await A.inputValue('#editNotes'), 'bring the old one', 'and keeps what you were typing');
    assert.match(await A.textContent('#editTruce'), /Paused: Snoozed: waiting for photos/);
    await A.click(SAVE); await settled(A); await wake(B); await settled(B);
    for (const p of [A, B]) { const t = await named(p, 'Renew passport'); assert.equal(t.day, dk(12), 'still snoozed'); assert.equal(t.notes, 'bring the old one'); assert.equal(t.pauses[0].endedAt, undefined); }
    step('saving a sheet that was open while the ticket was snoozed elsewhere keeps the snooze');

    await A.click(main('Call Sam')); await settled(A); await wake(B); await settled(B);
    await B.click(main('Call Sam')); await B.fill('#editName', 'Call Sam about rent'); await B.click('label[for="edit-u-3"]'); await B.click(SAVE); await settled(B);
    await wake(A); await settled(A); assert.equal(await A.inputValue('#editName'), 'Call Sam about rent'); assert.ok(await A.isChecked('#edit-u-3'));
    await A.fill('#editNotes', 'after 5pm'); await A.click(SAVE);
    const t = await named(A, 'Call Sam about rent'); assert.deepEqual([t.urgency, t.notes], [3, 'after 5pm']);
    await A.click(main('Call Sam about rent')); await settled(A); await wake(B); await settled(B);
    await B.click(`${li('Call Sam about rent')} .check`); await settled(B); await wake(A); await settled(A);
    assert.equal(await A.textContent('#editDone'), 'Reopen', 'the buttons follow too'); await A.keyboard.press('Escape');
    step('other edits from elsewhere are kept and shown in the open sheet');
    await close(A, B);
  }

  { // ---------- typing is never thrown away ----------
    const p = await open(); await add(p, 'Plan trip'); await add(p, 'Fix tap');
    const type = async (name, text) => { await p.click(main(name)); await p.fill('#editNotes', text); }, notes = async n => (await named(p, n)).notes;
    await type('Plan trip', 'one'); const bx = await p.locator('#editNotes').boundingBox();
    await p.mouse.move(bx.x + 100, bx.y + 15); await p.mouse.down(); await p.mouse.move(20, bx.y + 15, {steps: 5}); await p.mouse.up(); await p.waitForTimeout(100);
    assert.ok(await p.isVisible('#editDlg'), 'dragging a selection out of the sheet leaves it open');
    await p.mouse.click(5, 5); await p.waitForTimeout(150); assert.ok(!(await p.isVisible('#editDlg'))); assert.equal(await notes('Plan trip'), 'one'); assert.match(await p.textContent('#toast'), /Saved T-001/);
    await p.click('#toast button'); await p.waitForTimeout(150); assert.equal(await notes('Plan trip'), '', 'Undo takes it back');
    await type('Plan trip', 'two'); await p.keyboard.press('Escape'); await p.waitForTimeout(150);
    assert.equal(await notes('Plan trip'), ''); assert.match(await p.textContent('#toast'), /without saving/); await p.click('#toast button'); await p.waitForTimeout(150); assert.equal(await notes('Plan trip'), 'two', 'and can still be saved');
    await type('Plan trip', 'three'); await p.click('#editClose'); await p.waitForTimeout(100); await p.click('#toast button'); await p.waitForTimeout(150); assert.equal(await notes('Plan trip'), 'three');
    await p.click(main('Plan trip')); await p.keyboard.press('Escape'); await p.waitForTimeout(100); assert.ok(!(await p.isVisible('#editDlg'))); assert.equal(await p.locator('#toast.show').count(), 0, 'nothing typed, nothing asked');
    step('leaving the sheet: pressing outside saves with Undo, × and Esc offer to save, a drag doesn’t close it');
    await type('Plan trip', 'four'); await p.click('#editSnooze'); await p.fill('#snzReason', 'later'); await p.click('#snoozePop [role=menuitem]'); await p.waitForTimeout(150);
    let t = await named(p, 'Plan trip'); assert.deepEqual([t.day, t.notes], [dk(1), 'four']);
    await type('Fix tap', 'landlord did it'); await p.click('#editDrop'); await p.waitForTimeout(150); t = await named(p, 'Fix tap'); assert.deepEqual([t.dropped, t.notes], [true, 'landlord did it']);
    step('Snooze and Drop keep what you typed');
    await close(p);

    const q = await open(null, at(0, 23, 50), {'td.tasks': [{id: 'old1', seq: 1, name: 'Old one', urgency: 2, impact: 2, day: dk(0), carriedFrom: dk(-4), done: false, createdAt: +at(-4, 9), updatedAt: 1}]});
    await q.click(main('Old one')); await wake(q, at(1, 0, 10)); await q.waitForTimeout(700); await q.fill('#editNotes', 'late'); await q.click(SAVE); await q.waitForTimeout(500);
    t = await named(q, 'Old one'); assert.deepEqual([t.day, t.carriedFrom, t.notes], [dk(1), dk(-4), 'late']);
    step('a sheet saved after midnight keeps how long the ticket has been carried');
    await close(q);
  }

  { // ---------- linking ----------
    const key = newKey(), A = await open(key); await add(A, 'Laptop one'); await settled(A);
    const wrong = key.slice(0, 19) + (key[19] === '7' ? '8' : '7'), B = await open(null, at(0, 15, 5)); await add(B, 'Phone one'); await add(B, 'Phone two');
    await B.click('#sync'); await B.click('[data-sync="have"]'); await B.fill('#joinKey', wrong); await B.click('#joinForm button'); await B.waitForSelector('.link-err');
    assert.match(await B.textContent('.link-err'), /No desk uses that key, so nothing was linked/); assert.equal(await B.textContent('#syncText'), 'This device'); assert.equal(await B.inputValue('#joinKey'), wrong, 'the key stays in the box to correct');
    await B.fill('#joinKey', key); await B.click('#joinForm button'); await settled(B); await B.keyboard.press('Escape'); await settled(B);
    assert.deepEqual((await rows(B)).map(t => t.seq).sort(), [1, 2, 3], 'each ticket has its own number'); assert.equal((await named(B, 'Laptop one')).seq, 1, 'the one opened first keeps it');
    await wake(A); await settled(A); assert.deepEqual((await rows(A)).map(t => [t.name, t.seq]).sort(), (await rows(B)).map(t => [t.name, t.seq]).sort());
    await B.click('#sync'); await B.click('[data-sync="unlink"]'); await B.click('[data-sync="unlink-yes"]'); await B.keyboard.press('Escape');
    await A.goto(BASE + '/#join=' + wrong); await A.waitForTimeout(500); await A.click('[data-sync="join-yes"]'); await A.waitForSelector('.link-err'); await A.keyboard.press('Escape');
    await settled(A); assert.equal((await rows(A)).length, 3, 'a wrong key doesn’t cost a linked device its desk');
    step('a mistyped sync key is caught before anything is linked; merged tickets get their own numbers');

    // deleted here, edited later there: the ticket lives on and leaves the bin
    const C = await open(key); await settled(C); await C.context().setOffline(true);
    await A.click(main('Laptop one')); await A.click('#editDelete'); await settled(A); await C.clock.setSystemTime(at(0, 17));
    await C.click(main('Laptop one')); await C.fill('#editNotes', 'newer'); await C.click(SAVE); await C.context().setOffline(false); await wake(C); await settled(C); await wake(A); await settled(A);
    for (const p of [A, C]) { assert.equal((await named(p, 'Laptop one')).notes, 'newer'); assert.equal((await rows(p, 'trash')).length, 0); }
    step('a ticket that lives on after being deleted elsewhere isn’t in Recently deleted as well');
    await close(A, B, C);
  }

  { // ---------- numbers, exports, past days, capture, working hours ----------
    const p = await open(); await add(p, 'One'); await add(p, 'Two'); await p.click(main('Two')); await p.click('#editDelete'); await add(p, 'Three');
    await p.click('#openMore'); await p.click('[data-trash-act="restore"]'); await p.click('#moreClose'); await p.waitForTimeout(150);
    assert.deepEqual((await rows(p)).map(t => [t.name, t.seq]).sort(), [['One', 1], ['Three', 3], ['Two', 2]]);
    step('a deleted ticket’s number isn’t handed out while it can be restored');

    await add(p, '=HYPERLINK("http://example.com","Click")'); await p.click(`${li('HYPERLINK')} .check`); await p.click(main('Three')); await p.click('#editDrop');
    const csv = async () => { await p.click('#doneExport'); const label = await p.textContent('[data-exp="completed"]'); const [d] = await Promise.all([p.waitForEvent('download'), p.click('[data-exp="completed"]')]); return {label, name: d.suggestedFilename(), text: fs.readFileSync(await d.path(), 'utf8')}; };
    await p.click('[data-view="done"]'); let f = await csv(); assert.match(f.label, /Completed tickets/); assert.match(f.text, /,"'=HYPERLINK\(/, 'text, not a formula'); assert.doesNotMatch(f.text, /Three/);
    await p.click('[data-dropped]'); f = await csv(); assert.match(f.label, /Dropped tickets/); assert.match(f.name, /dropped/); assert.match(f.text, /Three/); assert.doesNotMatch(f.text, /HYPERLINK/); assert.match(f.text.split('\r\n')[0], /,Dropped,/);
    step('exports follow the Dropped filter, and a ticket name can’t run as a formula');

    await p.click('[data-view="day"]'); for (let i = 0; i < 6; i++) await p.click('[data-nav="prev"]');
    assert.match(await p.textContent('#addingTo'), /past day. New tasks go to today/); await add(p, 'Went swimming');
    const t = await named(p, 'Went swimming'); assert.equal(t.day, dk(0)); assert.ok(!t.carriedFrom); assert.ok(await p.isVisible(li('Went swimming')), 'and you see it there');
    step('adding while looking at a past day says so and goes to today, not carried over');

    await p.click('#openMore'); await p.click('label:has(#whOn)'); await p.fill('#whFrom', '18:00'); await p.fill('#whTo', '00:00'); await p.click('#truceForm button[type=submit]'); await p.waitForTimeout(150);
    assert.match(await p.textContent('#toast'), /TRUCE settings saved/); assert.ok(await p.evaluate(() => !!document.querySelector('#toast').closest('dialog')), 'messages show inside an open sheet'); assert.equal(await p.inputValue('#whTo'), '00:00');
    assert.equal((await row(p, x => x.id === 'truce', 'settings')).hours.t, 1440);
    await p.fill('#whTo', '17:00'); await p.click('#truceForm button[type=submit]'); assert.match(await p.textContent('#toast'), /end later the same day/); await p.click('#moreClose');
    step('working hours can end at midnight');

    for (const [hash, want] of [['Get%20a%2050%%20discount', 'Get a 50% discount'], ['100%', '100%'], ['caf%C3%A9+at+5', 'café at 5']]) { await p.evaluate(h => { location.hash = 'new=' + h; }, hash); await p.waitForTimeout(150); assert.equal(await p.inputValue('#taskName'), want); }
    step('quick-add links may contain a bare %');
    await close(p);

    const g = await open(null, T0, {'td.requests': [{id: 'gabc1234', name: 'Paint fence', urgency: 2, impact: 2, submittedAt: +at(0, 14), updatedAt: 1}]});
    await g.click('[data-req-act="edit"]'); await g.press('#reqName', 'Home'); await g.keyboard.type('Please '); await g.clock.runFor(61000);
    await g.evaluate(() => { const c = new BroadcastChannel('ticketdesk'); c.postMessage([['tasks', 'tx', {id: 'tx', seq: 9, name: 'From another tab', urgency: 2, impact: 2, day: document.querySelector('[aria-current="date"]').dataset.goto, done: false, createdAt: Date.now(), updatedAt: 5}]]); });
    await g.waitForSelector(li('From another tab')); await g.keyboard.type('quickly: '); assert.equal(await g.inputValue('#reqName'), 'Please quickly: Paint fence');
    step('editing a guest request keeps the cursor while the page updates around it');
    await close(g);
  }
  console.log('errors:', errs.length ? errs : 'none'); assert.equal(errs.length, 0);
  await b.close();
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
