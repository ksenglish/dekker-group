// Is what is booked enough? Shared by the Forecast report, where the two
// figures are set, and the Schedule, where the answer is wanted.
//
// Budget is the month that has to be covered. Target is the month worth
// having. Both are monthly and both exclude GST, which is what the diary is
// counted in.
//
// Red is behind budget, green is target or better, amber is the ground
// between them. Exactly on target is green: a target hit is not a near miss.
// Exactly on budget is amber, because budget is the floor and standing on the
// floor is not falling through it.

export const RED = 'red';
export const AMBER = 'amber';
export const GREEN = 'green';

export const LIGHT_COLOURS = {
  [RED]:   { background: '#fef2f2', border: '#dc2626', text: '#991b1b' },
  [AMBER]: { background: '#fffbeb', border: '#d97706', text: '#92400e' },
  [GREEN]: { background: '#f0fdf4', border: '#16a34a', text: '#166534' },
};

export const LIGHT_WORDS = {
  [RED]:   'Behind budget',
  [AMBER]: 'Covering the budget',
  [GREEN]: 'On target',
};

export function lightFor(revenueCents, budgetCents, targetCents) {
  if (!(budgetCents > 0) || !(targetCents > 0)) return null;
  if (revenueCents >= targetCents) return GREEN;
  if (revenueCents < budgetCents) return RED;
  return AMBER;
}

// ── Pro-rating a month onto a day or a week ─────────────────────────────────
//
// A monthly figure cannot judge a Tuesday on its own, so it is spread across
// the working days of its own month and the days on screen are added back up.
//
// The monthly figure itself does NOT shrink for a short month. Rent, wages
// and the yard do not shut down for Christmas, so a December with thirteen
// working days still has a whole month to cover — it just has to cover it out
// of fewer days, which is exactly what a day in December being worth more
// than a day in March says. A month that is short is a month under pressure,
// and the figures should show that rather than quietly excuse it.
//
// A working day is a weekday that is not a public holiday and not a day the
// business has said it is shut. Everything else carries no budget at all: a
// Saturday or a Christmas Day with work booked on it is revenue with nothing
// against it, which is the honest reading of overtime rather than a day that
// is permanently behind.
//
// Per day of its own month, deliberately, so a week straddling the turn of a
// month takes some of each. A week of five days across February and March
// does not get a share of whichever month happened to be on screen.

// Spelled with the extension, unlike most imports here: this module and the
// holiday calendar under it are arithmetic about money, and the suite that
// checks them runs under plain Node, which does not resolve a bare specifier.
import { dayKey, holidayMap } from './nzHolidays.js';

// Days the business has said it is shut, as a Set of YYYY-MM-DD. Built once
// by the caller and passed down, because the Schedule asks this of every day
// on the calendar and a closure list is a handful of ranges.
export function closedDays(closures) {
  const out = new Set();
  for (const c of closures || []) {
    if (!c?.from || !c?.to || c.to < c.from) continue;
    const d = new Date(c.from + 'T00:00:00');
    const last = new Date(c.to + 'T00:00:00');
    for (let i = 0; d <= last && i < 400; i++) {
      out.add(dayKey(d));
      d.setDate(d.getDate() + 1);
    }
  }
  return out;
}

export function isWorkingDay(date, closed) {
  const dow = date.getDay();
  if (dow === 0 || dow === 6) return false;
  const key = dayKey(date);
  if (holidayMap(date.getFullYear()).has(key)) return false;
  return !(closed && closed.has(key));
}

export function workdaysInMonth(year, month0, closed) {
  let n = 0;
  const d = new Date(year, month0, 1);
  while (d.getMonth() === month0) {
    if (isWorkingDay(d, closed)) n++;
    d.setDate(d.getDate() + 1);
  }
  return n;
}

// Everything a month is made of, for the Working Days panel to show its
// working rather than assert a number.
export function monthShape(year, month0, closures) {
  const closed = closedDays(closures);
  let weekdays = 0, holidays = 0, shut = 0;
  const d = new Date(year, month0, 1);
  const names = [];
  while (d.getMonth() === month0) {
    const dow = d.getDay();
    if (dow !== 0 && dow !== 6) {
      weekdays++;
      const name = holidayMap(year).get(dayKey(d));
      if (name) { holidays++; names.push({ key: dayKey(d), name }); }
      else if (closed.has(dayKey(d))) shut++;
    }
    d.setDate(d.getDate() + 1);
  }
  return { weekdays, holidays, shut, names, working: weekdays - holidays - shut };
}

// What one working day of `date`'s month is worth against a monthly figure.
export function perWorkdayCents(monthlyCents, date, closed) {
  if (!(monthlyCents > 0)) return 0;
  const n = workdaysInMonth(date.getFullYear(), date.getMonth(), closed);
  return n ? monthlyCents / n : 0;
}

// The share of a monthly figure that belongs to [from, to], both inclusive.
// Dates are Date objects; the caller owns the timezone, which on this calendar
// is always the browser's own.
export function prorate(monthlyCents, from, to, closed) {
  if (!(monthlyCents > 0) || !from || !to) return 0;
  let total = 0;
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  const last = new Date(to.getFullYear(), to.getMonth(), to.getDate());
  // A guard rather than a limit: a calendar range is days or weeks, and a
  // loop over a mistyped century should stop rather than hang the tab.
  for (let i = 0; d <= last && i < 1000; i++) {
    if (isWorkingDay(d, closed)) total += perWorkdayCents(monthlyCents, d, closed);
    d.setDate(d.getDate() + 1);
  }
  return Math.round(total);
}
