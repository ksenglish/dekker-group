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
// Mon–Fri, because that is the shape of the week the budget was built around;
// a Saturday booked in is revenue with no budget against it, which is the
// honest reading of overtime rather than a Saturday that is always behind.
//
// Per day of its own month, deliberately, so a week straddling the turn of a
// month takes some of each. A week of five days across February and March
// does not get a share of whichever month happened to be on screen.

const isWorkday = d => d.getDay() >= 1 && d.getDay() <= 5;

export function workdaysInMonth(year, month0) {
  let n = 0;
  const d = new Date(year, month0, 1);
  while (d.getMonth() === month0) {
    if (isWorkday(d)) n++;
    d.setDate(d.getDate() + 1);
  }
  return n;
}

// What one working day of `date`'s month is worth against a monthly figure.
export function perWorkdayCents(monthlyCents, date) {
  if (!(monthlyCents > 0)) return 0;
  const n = workdaysInMonth(date.getFullYear(), date.getMonth());
  return n ? monthlyCents / n : 0;
}

// The share of a monthly figure that belongs to [from, to], both inclusive.
// Dates are Date objects; the caller owns the timezone, which on this calendar
// is always the browser's own.
export function prorate(monthlyCents, from, to) {
  if (!(monthlyCents > 0) || !from || !to) return 0;
  let total = 0;
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  const last = new Date(to.getFullYear(), to.getMonth(), to.getDate());
  // A guard rather than a limit: a calendar range is days or weeks, and a
  // loop over a mistyped century should stop rather than hang the tab.
  for (let i = 0; d <= last && i < 1000; i++) {
    if (isWorkday(d)) total += perWorkdayCents(monthlyCents, d);
    d.setDate(d.getDate() + 1);
  }
  return Math.round(total);
}
