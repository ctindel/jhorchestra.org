/** Date helpers: ISO yyyy-mm-dd strings, all arithmetic in UTC so DST never shifts a day. */
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isIso(s) {
  if (typeof s !== 'string' || !ISO_RE.test(s)) return false;
  const d = toDate(s);
  return fmt(d) === s;
}
export function toDate(iso) {
  const m = ISO_RE.exec(iso);
  if (!m) throw new Error(`not an ISO date (yyyy-mm-dd): ${JSON.stringify(iso)}`);
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
}
const fmt = (d) => d.toISOString().slice(0, 10);
export function addDays(iso, n) {
  const d = toDate(iso);
  d.setUTCDate(d.getUTCDate() + n);
  return fmt(d);
}
export const diffDays = (a, b) => Math.round((toDate(a) - toDate(b)) / 86400000);
export const weekdayIndex = (iso) => toDate(iso).getUTCDay();
export const weekdayName = (iso) => WEEKDAYS[weekdayIndex(iso)];
/** 'M/D' (no year), used in task titles, matching the Asana history ("12/9"). */
export const mdy = (iso) => `${+iso.slice(5, 7)}/${+iso.slice(8, 10)}`;
export const compact = (iso) => iso.replaceAll('-', '');
/** Mon..Sun week containing iso: [monday, sunday]. */
export function weekOf(iso) {
  const dow = (weekdayIndex(iso) + 6) % 7;
  const mon = addDays(iso, -dow);
  return [mon, addDays(mon, 6)];
}
/** Season starts in August (matches jho-drive). */
export function seasonOf(iso) {
  const y = +iso.slice(0, 4);
  const start = +iso.slice(5, 7) >= 8 ? y : y - 1;
  return `${start}-${start + 1}`;
}
/**
 * Giving Tuesday for a calendar year: the Tuesday after US Thanksgiving, the 4th Thursday of November (Thursday + 5 days).
 * 2026 -> 2026-12-01. Computed, never looked up, so a wrong year cannot pass silently.
 */
export function givingTuesdayIso(year) {
  const firstThursday = 1 + ((4 - new Date(Date.UTC(year, 10, 1)).getUTCDay() + 7) % 7);
  const thanksgiving = firstThursday + 21;
  return addDays(`${year}-11-${String(thanksgiving).padStart(2, '0')}`, 5);
}
export function todayIso(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}
