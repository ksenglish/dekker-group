// New Zealand public holidays, worked out rather than typed in.
//
// A budget spread across "weekdays" counts Christmas Day and Waitangi Day as
// days the business was supposed to earn on, which is how December ends up
// looking like a bad month instead of a short one.
//
// Everything here is computed from the rules, so there is no table to run out
// in 2031 — except Matariki, which follows the Māori lunar calendar and is
// set in law year by year rather than by any rule a calendar can apply. That
// one is the schedule as legislated, and a year past the end of it returns
// nothing rather than a guessed Friday: a date invented here would quietly
// move a month's budget and nobody would know where it came from.
//
// Sources: Holidays Act 2003 ss 44–45 for the weekend transfers, and
// Schedule 1 of Te Ture mō te Hararei Tūmatanui o te Kāhui o Matariki 2022
// for the Matariki dates (cross-checked against Te Papa's published table).

const pad = n => String(n).padStart(2, '0');
export const dayKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// ── Matariki ────────────────────────────────────────────────────────────────
// Schedule 1, as enacted: every one of them a Friday.
const MATARIKI = {
  2022: '06-24', 2023: '07-14', 2024: '06-28', 2025: '06-20', 2026: '07-10',
  2027: '06-25', 2028: '07-14', 2029: '07-06', 2030: '06-21', 2031: '07-11',
  2032: '07-02', 2033: '06-24', 2034: '07-07', 2035: '06-29', 2036: '07-18',
  2037: '07-10', 2038: '06-25', 2039: '07-15', 2040: '07-06', 2041: '07-19',
  2042: '07-11', 2043: '07-03', 2044: '06-24', 2045: '07-07', 2046: '06-29',
  2047: '07-19', 2048: '07-03', 2049: '06-25', 2050: '07-15', 2051: '06-30',
  2052: '06-21',
};

export const MATARIKI_LAST_YEAR = 2052;

// ── The moving feasts ───────────────────────────────────────────────────────

// Meeus/Jones/Butcher, the standard Gregorian Easter.
function easterSunday(year) {
  const a = year % 19;
  const b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(year, month - 1, day);
}

function nthMonday(year, month0, n) {
  const d = new Date(year, month0, 1);
  d.setDate(1 + ((8 - d.getDay()) % 7) + (n - 1) * 7);
  return d;
}

const shift = (date, days) => {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
};

// ── Mondayisation ───────────────────────────────────────────────────────────
//
// Two different rules, and the difference matters. Christmas Day, Boxing Day,
// New Year's Day and 2 January come in pairs, so a weekend one moves Saturday
// to Monday and Sunday to *Tuesday* — otherwise both halves of a pair would
// land on the same Monday and the business would lose a day it is owed.
// Waitangi Day and ANZAC Day stand alone, so either weekend day moves to the
// following Monday.
function mondayise(date, paired) {
  const dow = date.getDay();
  if (dow === 6) return shift(date, 2);              // Saturday → Monday
  if (dow === 0) return shift(date, paired ? 2 : 1); // Sunday → Tuesday or Monday
  return date;
}

// The regional one. Dekker Group is in Tauranga, and the Bay of Plenty keeps
// Auckland's day: the Monday nearest 29 January. Regional anniversaries are
// custom rather than a single statutory timetable, so this is the one date
// here worth checking against what the yard actually does.
function anniversaryDay(year) {
  const base = new Date(year, 0, 29);
  let offset = (1 - base.getDay() + 7) % 7; // days forward to a Monday
  if (offset > 3) offset -= 7;              // ...unless back is nearer
  return shift(base, offset);
}

// ── The year ────────────────────────────────────────────────────────────────
//
// Returns the days actually taken off, in date order. `observed` is the day
// the business is shut; `actual` is only set when the holiday was moved, so a
// panel can say "Boxing Day (26 Dec), observed Monday" rather than leaving
// somebody to wonder why the 28th is a holiday.
export function holidaysInYear(year) {
  const out = [];
  const add = (name, date, actual) => out.push({
    name,
    key: dayKey(date),
    actual: actual && dayKey(actual) !== dayKey(date) ? dayKey(actual) : null,
  });

  const ny = new Date(year, 0, 1);
  const ny2 = new Date(year, 0, 2);
  add("New Year's Day", mondayise(ny, true), ny);
  add('Day after New Year', mondayise(ny2, true), ny2);
  add('Anniversary Day', anniversaryDay(year));

  const wait = new Date(year, 1, 6);
  add('Waitangi Day', mondayise(wait, false), wait);

  const easter = easterSunday(year);
  add('Good Friday', shift(easter, -2));
  add('Easter Monday', shift(easter, 1));

  const anzac = new Date(year, 3, 25);
  add('ANZAC Day', mondayise(anzac, false), anzac);

  add("King's Birthday", nthMonday(year, 5, 1));

  const mat = MATARIKI[year];
  if (mat) {
    const [m, d] = mat.split('-').map(Number);
    add('Matariki', new Date(year, m - 1, d));
  }

  add('Labour Day', nthMonday(year, 9, 4));

  const xmas = new Date(year, 11, 25);
  const boxing = new Date(year, 11, 26);
  add('Christmas Day', mondayise(xmas, true), xmas);
  add('Boxing Day', mondayise(boxing, true), boxing);

  return out.sort((a, b) => (a.key < b.key ? -1 : 1));
}

// Worked out once per year and kept, because the Schedule asks for this on
// every move of the calendar.
const cache = new Map();
export function holidayMap(year) {
  if (!cache.has(year)) {
    cache.set(year, new Map(holidaysInYear(year).map(h => [h.key, h.name])));
  }
  return cache.get(year);
}

// Mondayisation can move a holiday out of its own week but never out of its
// own year: the furthest anything travels is Boxing Day on a Sunday, taken on
// the 28th. So a month only ever has to ask its own year.
export function holidaysInMonth(year, month0) {
  const prefix = `${year}-${pad(month0 + 1)}`;
  return holidaysInYear(year).filter(h => h.key.startsWith(prefix));
}

export function isHoliday(date) {
  return holidayMap(date.getFullYear()).has(dayKey(date));
}

export function holidayName(date) {
  return holidayMap(date.getFullYear()).get(dayKey(date)) || null;
}
