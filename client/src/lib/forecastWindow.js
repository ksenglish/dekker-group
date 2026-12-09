// The dates behind each button on the Forecast's period row.
//
// Whole months, every one of them. These used to run from today — "next
// month" meant the next thirty days — which was readable enough while every
// period was a span of time, and stopped being readable the moment one of
// them was called This month: This month and Next month both answered
// "December", because the second was the 9th of December to the 9th of
// January and December is where the work was.
//
// The deeper trouble was the quieter one. A window starting mid-month puts a
// row labelled "December 2026" on screen holding three weeks of December,
// while the same row under This month holds all of it. Two buttons, one
// month, two figures, and nothing on screen saying why. A report grouped by
// month should deal in months.
//
// Pure date arithmetic, kept out of the page so the thing that went wrong
// can be checked without a browser.

const pad = n => String(n).padStart(2, '0');
const key = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// `offset` is how many months from `today`'s the window starts; `count` is
// how many months it covers.
export function monthWindow(offset, count, today = new Date()) {
  const first = new Date(today.getFullYear(), today.getMonth() + offset, 1);
  // Day 0 of the month after the last one is the last one's final day, which
  // gets February and the thirty-day months right without being asked.
  const last = new Date(first.getFullYear(), first.getMonth() + count, 0);
  return { from: key(first), to: key(last) };
}

export function windowFor(span, today = new Date()) {
  // Next month is the month called January, not the next thirty days.
  if (span === 'month') return monthWindow(1, 1, today);
  // The longer spans start from the month being worked rather than the one
  // after it: what is left of December is part of what the next three months
  // are worth, and dropping it to make the label literal would hide work the
  // business is about to do.
  if (span === 'quarter') return monthWindow(0, 3, today);
  if (span === 'year') return monthWindow(0, 12, today);
  if (span === 'back') return monthWindow(-3, 7, today);
  // 'this', and anything unrecognised: the month being worked.
  return monthWindow(0, 1, today);
}
