// When a recurring task is due, on plain YYYY-MM-DD days. The app works this out for itself
// (public/index.html, "recurrence"); the morning summary needs it too, because the day's copies only
// exist once the app has been opened. test/recur-core.test.mjs checks that the two agree.
//
// A rule: { freq, days: [1..7 Mon..Sun], dom, start, lastGen, paused, habit,
//           was: [{ until, freq, days, dom, start }]   earlier schedules, for the days before `until`
//           off: [{ from, to }] }                      paused days, `to` not included
const DAY = 864e5;
const num = k => Date.parse(k + 'T00:00:00Z') / DAY;
export const addDays = (k, n) => new Date((num(k) + n) * DAY).toISOString().slice(0, 10);
const dowOf = k => (new Date(num(k) * DAY).getUTCDay() + 6) % 7 + 1;
const weekOf = k => (num(k) - dowOf(k) + 1) / 7;
const FREQS = ['daily', 'weekdays', 'weekly', 'biweekly', 'monthly'];
const isDay = k => /^\d{4}-\d{2}-\d{2}$/.test(k || '') && !Number.isNaN(num(k));

export const validRule = r => !!r && typeof r.name === 'string' && [1, 2, 3].includes(r.urgency) && [1, 2, 3].includes(r.impact) && FREQS.includes(r.freq) && isDay(r.start);
const list = a => (Array.isArray(a) ? a.filter(x => x && typeof x === 'object') : []);

export function isDue(r, k) {
  const s = list(r.was).find(x => k < x.until) || r;
  if (k < s.start) return false;
  const dow = dowOf(k), days = Array.isArray(s.days) ? s.days : [];
  switch (s.freq) {
    case 'daily': return true;
    case 'weekdays': return dow <= 5;
    case 'weekly': return days.includes(dow);
    case 'biweekly': return days.includes(dow) && (weekOf(k) - weekOf(s.start)) % 2 === 0;
    case 'monthly': {
      const [y, m, d] = k.split('-').map(Number), last = new Date(Date.UTC(y, m, 0)).getUTCDate();
      return d === Math.min(s.dom || 1, last);
    }
  }
  return false;
}
export const isOff = (r, k) => list(r.off).some(x => k >= x.from && (!x.to || k < x.to));

export function latestDue(r, today) {
  const first = list(r.was).reduce((a, s) => (s.start < a ? s.start : a), r.start);
  for (let n = 0; n <= 62; n++) {
    const k = addDays(today, -n);
    if ((r.lastGen && k <= r.lastGen) || k < first) return null;
    if (isDue(r, k) && !isOff(r, k)) return k;
  }
  return null;
}

// Tickets the app will add the next time it's opened: recurring tasks that are due and have no copy yet.
export function dueCopies(rules, openTasks, today) {
  const out = [];
  for (const r of rules) {
    if (!validRule(r) || r.paused) continue;
    const day = latestDue(r, today);
    if (!day || (r.habit && day !== today)) continue;                    // an earlier habit day is over: missed
    const mine = openTasks.filter(t => t.ruleId === r.id);
    if (r.habit ? mine.some(t => t.day === today) : mine.length) continue;
    out.push({ name: r.name, urgency: r.urgency, impact: r.impact, day, ruleId: r.id });
  }
  return out;
}
