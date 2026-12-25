// The recurrence rules, and that the server's copy agrees with the one in the app.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isDue, isOff, latestDue, dueCopies, addDays } from '../lib/recur-core.js';

const rule = o => ({ id: 'r', name: 'Gym', freq: 'daily', days: [], dom: 1, start: '2026-01-01', urgency: 2, impact: 2, ...o });

test('schedules, earlier schedules and paused days', () => {
  assert.equal(isDue(rule({ freq: 'weekly', days: [5] }), '2026-12-25'), true);
  assert.equal(isDue(rule({ freq: 'weekdays' }), '2026-12-26'), false);
  assert.equal(isDue(rule({ freq: 'monthly', dom: 31 }), '2027-02-28'), true, 'last day of a short month');
  assert.equal(isDue(rule({ freq: 'biweekly', days: [1], start: '2026-12-07' }), '2026-12-14'), false);
  assert.equal(isDue(rule({ freq: 'biweekly', days: [1], start: '2026-12-07' }), '2026-12-21'), true);
  const changed = rule({ was: [{ until: '2026-12-20', freq: 'weekly', days: [1], start: '2026-12-01' }] });
  assert.equal(isDue(changed, '2026-12-18'), false, 'a Friday under the old schedule');
  assert.equal(isDue(changed, '2026-12-14'), true); assert.equal(isDue(changed, '2026-12-20'), true, 'the new schedule from its first day');
  const paused = rule({ lastGen: '2026-12-10', off: [{ from: '2026-12-11', to: '2026-12-25' }] });
  assert.equal(isOff(paused, '2026-12-24'), true); assert.equal(isOff(paused, '2026-12-25'), false);
  assert.equal(latestDue({ ...paused, freq: 'weekly', days: [3] }, '2026-12-25'), null, 'nothing owed from the pause');
});

test('copies the app will make', () => {
  const D = '2026-12-25', names = (rules, tasks = []) => dueCopies(rules, tasks, D).map(t => `${t.name} ${t.day}`);
  assert.deepEqual(names([rule({ lastGen: '2026-12-24' })]), ['Gym 2026-12-25']);
  assert.deepEqual(names([rule({ lastGen: D })]), [], 'already made');
  assert.deepEqual(names([rule({ lastGen: '2026-12-24', paused: true })]), []);
  assert.deepEqual(names([rule({ lastGen: '2026-12-20', freq: 'weekly', days: [3] })]), ['Gym 2026-12-23'], 'due on a day the app wasn’t opened');
  assert.deepEqual(names([rule({ lastGen: '2026-12-20', freq: 'weekly', days: [3], habit: true })]), [], 'for a habit that day is over');
  assert.deepEqual(names([rule({ lastGen: '2026-12-24' })], [{ ruleId: 'r', day: '2026-12-24' }]), [], 'the open copy moves forward instead');
  assert.deepEqual(names([rule({ lastGen: '2026-12-24', habit: true })], [{ ruleId: 'r', day: D }]), [], 'a habit snoozed to today');
  assert.deepEqual(names([{ id: 'x' }, null, rule({ start: 'soon' }), rule({ freq: 'hourly' }), rule({ was: 7, off: 'x', days: 3, freq: 'weekly' })]), [], 'malformed rules are ignored');
});

test('the app and the server agree on when things are due', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const cut = (from, to) => { const a = html.indexOf(from), b = html.indexOf(to, a); assert.ok(a > 0 && b > a, from); return html.slice(a, b); };
  const app = new Function(`${cut('const pad = ', 'const todayKey')}${cut('const isoDow', 'const doneKey')}${cut('const schedOn', 'function nextDue')}; return { isDue, isOff, latestDue };`)();
  let seed = 7; const rnd = n => (seed = (seed * 48271) % 2147483647) % n;
  const sched = () => ({ freq: ['daily', 'weekdays', 'weekly', 'biweekly', 'monthly'][rnd(5)], days: [1, 2, 3, 4, 5, 6, 7].filter(() => rnd(3) === 0), dom: 1 + rnd(31), start: addDays('2026-01-15', rnd(300)) });
  for (let i = 0; i < 400; i++) {
    const cut1 = addDays('2026-06-01', rnd(200)), off = addDays('2026-06-01', rnd(200));
    const r = rule({ ...sched(), was: rnd(2) ? [{ until: cut1, ...sched() }] : undefined, off: rnd(2) ? [{ from: off, to: addDays(off, rnd(30)) }] : undefined, lastGen: rnd(2) ? addDays('2026-06-01', rnd(200)) : null });
    for (let n = 0; n < 40; n++) {
      const k = addDays('2026-05-01', rnd(330));
      assert.equal(isDue(r, k), app.isDue(r, k), JSON.stringify([r, k])); assert.equal(isOff(r, k), app.isOff(r, k)); assert.equal(latestDue(r, k), app.latestDue(r, k), JSON.stringify([r, k]));
    }
  }
});
