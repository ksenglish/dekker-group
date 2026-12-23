// How often a recurring job repeats (server: services/repeatJobs.js). The
// short ones, weekly to monthly, put the next visit in the diary by
// themselves; the long ones give it a due date for the office to book.
export const REPEAT_OPTIONS = [
  ['weekly', 'Weekly (7 days)'],
  ['fortnightly', 'Fortnightly (14 days)'],
  ['four_weekly', 'Every 4 weeks (28 days)'],
  ['monthly', 'Monthly'],
  ['quarterly', 'Quarterly'],
  ['biannual', 'Every 6 months'],
  ['annual', 'Annual'],
];

const LABELS = Object.fromEntries(REPEAT_OPTIONS);
export const repeatLabel = v => LABELS[v] || v || '';
export const repeatBooksDiary = v => ['weekly', 'fortnightly', 'four_weekly', 'monthly'].includes(v);
