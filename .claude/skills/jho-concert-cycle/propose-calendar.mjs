#!/usr/bin/env node
/**
 * propose-calendar — proposes rehearsal dates for a concert date, from the contract's default rules. Pure functions
 * plus a CLI. The output is a PROPOSAL: the user corrects it (--skip / --add / --keep / corrections file) before
 * anything downstream (plan.mjs, Asana) uses it.
 *
 * Default rules (standard cycle)
 *   - rehearsals on Tuesdays; dress rehearsal = the day before the concert (Tuesday for a Wednesday concert)
 *   - 8 rehearsals including the dress; first = dress - 49 days when nothing is skipped
 *   - going back from the dress in 7-day steps; a skipped week is not counted, so the cycle extends one week earlier
 *     (the Dec 2025 pattern: 8 rehearsals over 9 weeks)
 *   - sectionals = the 4th rehearsal (override with sectionalsIndex; user-added "sectionals" date wins)
 * Summer variant (Sunday pops, or --variant summer): the two Tuesdays before the concert, no dress, no sectionals.
 *
 * Holiday rules (Monday..Sunday week containing the Tuesday)
 *   AUTO-SKIP (proposal drops the week, user may --keep it): Thanksgiving week; the week containing Dec 25;
 *     the week containing Jan 1.
 *   FLAG ONLY (kept, but noted so the user decides): any other US federal holiday in that week (MLK, Presidents',
 *     Memorial, Juneteenth, Jul 4, Labor, Columbus/Indigenous Peoples', Veterans Day), and Election Day when the
 *     rehearsal Tuesday is Election Day (school/church buildings are often polling sites).
 *   Why flag-only: history shows rehearsals held in Presidents' Day week (Feb 17 2026) and on Veterans Day itself
 *   (Nov 11 2025), so skipping every holiday week would be wrong. NOT modeled: religious holidays (e.g. the unexplained
 *   Oct 14 2025 gap), school breaks, one-off absences. The user supplies those.
 */
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { addDays, weekdayIndex, weekdayName, weekOf, isIso, mdy } from './dates.mjs';

export const DEFAULTS = { count: 8, sectionalsIndex: 4 };
export const HOLIDAY_RULES = [
  'AUTO-SKIP: Thanksgiving week (Mon..Sun containing the 4th Thursday of November)',
  'AUTO-SKIP: the week containing December 25',
  'AUTO-SKIP: the week containing January 1',
  'FLAG ONLY: other US federal holidays in the rehearsal week (MLK, Presidents, Memorial, Juneteenth, Jul 4, Labor, Columbus/Indigenous Peoples, Veterans)',
  'FLAG ONLY: Election Day when it is the rehearsal Tuesday',
  'NOT MODELED: religious holidays, school breaks, one-off absences; the user supplies these via --skip',
];

/** nth weekday (0=Sun) of month (1-12); n=-1 for last. */
function nthWeekday(year, month, dow, n) {
  const p = (x) => String(x).padStart(2, '0');
  if (n > 0) {
    const first = `${year}-${p(month)}-01`;
    const shift = (dow - weekdayIndex(first) + 7) % 7;
    return addDays(first, shift + 7 * (n - 1));
  }
  const nextMonth = month === 12 ? `${year + 1}-01-01` : `${year}-${p(month + 1)}-01`;
  const last = addDays(nextMonth, -1);
  return addDays(last, -((weekdayIndex(last) - dow + 7) % 7));
}

/** US federal holidays for a year (actual dates, not "observed"), plus Election Day. [{iso,name,election?}] */
export function usHolidays(year) {
  const p = (x) => String(x).padStart(2, '0');
  const first = nthWeekday(year, 11, 1, 1);
  return [
    { iso: `${year}-01-01`, name: "New Year's Day" },
    { iso: nthWeekday(year, 1, 1, 3), name: 'Martin Luther King Jr. Day' },
    { iso: nthWeekday(year, 2, 1, 3), name: "Presidents' Day" },
    { iso: nthWeekday(year, 5, 1, -1), name: 'Memorial Day' },
    { iso: `${year}-06-19`, name: 'Juneteenth' },
    { iso: `${year}-07-04`, name: 'Independence Day' },
    { iso: nthWeekday(year, 9, 1, 1), name: 'Labor Day' },
    { iso: nthWeekday(year, 10, 1, 2), name: "Columbus Day / Indigenous Peoples' Day" },
    { iso: `${year}-11-11`, name: 'Veterans Day' },
    { iso: nthWeekday(year, 11, 4, 4), name: 'Thanksgiving', thanksgiving: true },
    { iso: `${year}-12-25`, name: 'Christmas Day' },
    { iso: addDays(first, 1), name: 'Election Day', election: true },
  ];
}

/** Holiday assessment for a rehearsal date: { skip: bool, reasons: [..] (why skipped), flags: [..] (notes) }. */
export function holidayInfo(iso) {
  const [mon, sun] = weekOf(iso);
  const years = new Set([+mon.slice(0, 4), +sun.slice(0, 4)]);
  const out = { skip: false, reasons: [], flags: [] };
  for (const y of years) {
    for (const h of usHolidays(y)) {
      const inWeek = h.iso >= mon && h.iso <= sun;
      if (h.election) {
        if (h.iso === iso) out.flags.push('Election Day: building may be a polling site; confirm');
        continue;
      }
      if (!inWeek) continue;
      if (h.thanksgiving) { out.skip = true; out.reasons.push('Thanksgiving week'); }
      else if (h.name === 'Christmas Day') { out.skip = true; out.reasons.push('Christmas week'); }
      else if (h.name === "New Year's Day") { out.skip = true; out.reasons.push("New Year's week"); }
      else out.flags.push(`${h.name} ${h.iso === iso ? 'is this day' : `week (${mdy(h.iso)})`}`);
    }
  }
  return out;
}

const check = (cond, msg) => { if (!cond) throw new Error(msg); };

/**
 * @param {object} o { iso, variant?, skip?:[iso], keep?:[iso], add?:[{iso,kind,note}], firstRehearsal?, sectionalsIndex?, count? }
 * @returns {{iso,variant,dress,first,rehearsals:[{iso,weekday,kind,skipped,note,flags}],warnings:[string]}}
 */
export function proposeCalendar(o) {
  check(isIso(o.iso), `concert date must be a real ISO date, got ${JSON.stringify(o.iso)}`);
  const T = o.iso;
  const variant = o.variant ?? (weekdayIndex(T) === 0 ? 'summer' : 'standard');
  check(['standard', 'summer'].includes(variant), `variant must be standard|summer, got ${variant}`);
  const summer = variant === 'summer';
  const count = o.count ?? (summer ? 2 : DEFAULTS.count);
  const sectionalsIndex = summer ? null : (o.sectionalsIndex === undefined ? DEFAULTS.sectionalsIndex : o.sectionalsIndex);
  const skip = new Set(o.skip ?? []);
  const keep = new Set(o.keep ?? []);
  for (const d of [...skip, ...keep, ...(o.add ?? []).map((a) => a.iso), ...(o.firstRehearsal ? [o.firstRehearsal] : [])]) {
    check(isIso(d), `not an ISO date in corrections: ${JSON.stringify(d)}`);
    check(d <= T, `${d} is after the concert ${T}`);
  }
  const warnings = [];
  const entries = new Map(); // iso -> entry

  const note = (e, parts) => { e.note = [e.note, ...parts].filter(Boolean).join('; '); };
  const evaluate = (d, isDress = false) => {
    const h = holidayInfo(d);
    if (isDress) {
      const e = { iso: d, weekday: weekdayName(d), kind: 'dress', skipped: false, note: '', flags: [...h.flags] };
      if (h.skip) warnings.push(`dress rehearsal ${d} falls in ${h.reasons.join(', ')}: it is kept; confirm the building is available`);
      if (e.flags.length) note(e, e.flags);
      return e;
    }
    const e = { iso: d, weekday: weekdayName(d), kind: 'regular', skipped: false, note: '', flags: [...h.flags] };
    if (skip.has(d)) { e.skipped = true; note(e, ['skipped by user']); }
    else if (h.skip && !keep.has(d)) { e.skipped = true; note(e, [`auto-skipped: ${h.reasons.join(', ')}`]); }
    else if (h.skip) note(e, [`kept by user despite ${h.reasons.join(', ')}`]);
    if (e.flags.length) note(e, e.flags);
    return e;
  };
  const active = () => [...entries.values()].filter((e) => !e.skipped);

  let dress = null;
  if (!summer) {
    dress = addDays(T, -1);
    if (skip.has(dress)) throw new Error(`--skip ${dress}: that is the dress rehearsal (the day before the concert); move the concert date instead`);
    const e = evaluate(dress, true); // the dress rehearsal is never auto-skipped
    note(e, ['dress rehearsal (day before concert)']);
    if (weekdayName(dress) !== 'Tuesday') warnings.push(`dress rehearsal ${dress} is a ${weekdayName(dress)}, not a Tuesday: confirm`);
    entries.set(dress, e);
  }
  for (const a of o.add ?? []) {
    check(['regular', 'sectionals', 'dress'].includes(a.kind ?? 'regular'), `bad kind for ${a.iso}: ${a.kind}`);
    const e = entries.get(a.iso) ?? evaluate(a.iso);
    e.skipped = false; e.kind = a.kind ?? 'regular';
    note(e, [a.note || 'added by user']);
    entries.set(a.iso, e);
  }
  if (o.firstRehearsal) {
    check(!dress || o.firstRehearsal < dress, `first rehearsal ${o.firstRehearsal} must be before the dress ${dress}`);
    const last = dress ?? T;
    for (let d = o.firstRehearsal; d < last; d = addDays(d, 7)) if (!entries.has(d)) entries.set(d, evaluate(d));
    if (weekdayName(o.firstRehearsal) !== 'Tuesday') warnings.push(`first rehearsal ${o.firstRehearsal} is a ${weekdayName(o.firstRehearsal)}`);
    const n = active().length;
    if (n !== count) warnings.push(`first rehearsal given: ${n} rehearsals result, not the default ${count}`);
  } else {
    // Backward fill from the last Tuesday-slot before the concert (dress for standard; latest Tuesday before T for summer).
    let d = dress ? addDays(dress, -7) : addDays(T, -((weekdayIndex(T) - 2 + 7) % 7 || 7));
    if (summer) { // first candidate is the nearest Tuesday strictly before the concert
      if (!entries.has(d)) entries.set(d, evaluate(d));
      d = addDays(d, -7);
    }
    for (let guard = 0; active().length < count && guard < 40; guard++, d = addDays(d, -7)) {
      if (entries.has(d)) continue;
      entries.set(d, evaluate(d));
    }
    if (active().length < count) warnings.push(`could not reach ${count} rehearsals`);
  }

  for (const d of [...skip, ...keep]) {
    const kind = skip.has(d) ? '--skip' : '--keep';
    if (!entries.has(d)) warnings.push(`${kind} ${d} was never evaluated (not a rehearsal week in this cycle${weekdayName(d) !== 'Tuesday' ? `; it is a ${weekdayName(d)}` : ''}): ignored`);
    else if (weekdayName(d) !== 'Tuesday') warnings.push(`${kind} ${d} is a ${weekdayName(d)}, not a Tuesday`);
    else if (keep.has(d) && !holidayInfo(d).skip) warnings.push(`--keep ${d}: that week is not auto-skipped, so --keep has no effect`);
  }
  const rehearsals = [...entries.values()].sort((a, b) => a.iso.localeCompare(b.iso));
  const act = rehearsals.filter((r) => !r.skipped);
  if (sectionalsIndex && !act.some((r) => r.kind === 'sectionals')) {
    const pick = act[sectionalsIndex - 1];
    if (pick && pick.kind !== 'dress') { pick.kind = 'sectionals'; note(pick, [`sectionals = rehearsal #${sectionalsIndex} (default; confirm)`]); }
    else warnings.push(`no rehearsal #${sectionalsIndex} for sectionals`);
  }
  for (const r of rehearsals) if (r.flags.length && !r.skipped) warnings.push(`${r.iso}: ${r.flags.join(', ')}`);
  return { iso: T, variant, dress, first: act[0]?.iso ?? null, count: act.length, rehearsals, warnings };
}

/** Shape stored in cycle.json: [{iso, kind, skipped, note}]. */
/** Everything propose-calendar contributes to cycle.json: variant (standard|summer) and rehearsals.
 *  Summer/pops: variant 'summer', no 'dress' and no 'sectionals' kinds: consumers must treat "no dress" as valid. */
export const toCycleFields = (cal) => ({ variant: cal.variant, rehearsals: toCycleRehearsals(cal) });
export const toCycleRehearsals = (cal) => cal.rehearsals.map(({ iso, kind, skipped, note }) => ({ iso, kind, skipped, note }));

export function formatTable(cal) {
  const lines = [`Proposed rehearsal calendar for ${cal.iso} (${weekdayName(cal.iso)}), variant ${cal.variant}: ${cal.count} rehearsals, first ${cal.first}`,
    '', '  #  date        day        kind        status    note'];
  let n = 0;
  for (const r of cal.rehearsals) {
    const num = r.skipped ? ' -' : String(++n).padStart(2);
    lines.push(`${num}   ${r.iso}  ${r.weekday.padEnd(9)}  ${r.kind.padEnd(10)}  ${(r.skipped ? 'SKIPPED' : 'ok').padEnd(8)}  ${r.note}`);
  }
  if (cal.warnings.length) lines.push('', 'Check these:', ...cal.warnings.map((w) => `  - ${w}`));
  lines.push('', 'Correct with: --skip <iso,..>  --add <iso:kind,..>  --keep <iso,..>  --first-rehearsal <iso>  --corrections <file.json>');
  return lines.join('\n');
}

function parseList(v) { return v ? v.split(',').map((s) => s.trim()).filter(Boolean) : []; }
export function parseArgs(argv) {
  const o = { skip: [], add: [], keep: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { check(i + 1 < argv.length, `${a} needs a value`); return argv[++i]; };
    if (a === '--iso') o.iso = val();
    else if (a === '--conductor') o.conductor = val();
    else if (a === '--first-rehearsal') o.firstRehearsal = val();
    else if (a === '--skip') o.skip.push(...parseList(val()));
    else if (a === '--keep') o.keep.push(...parseList(val()));
    else if (a === '--add') o.add.push(...parseList(val()).map((s) => { const [iso, kind] = s.split(':'); return { iso, kind: kind || 'regular' }; }));
    else if (a === '--sectionals-index') o.sectionalsIndex = +val();
    else if (a === '--variant') o.variant = val();
    else if (a === '--corrections') o.correctionsFile = val();
    else if (a === '--json') o.json = true;
    else throw new Error(`unknown argument ${a}`);
  }
  return o;
}

/** Merge a corrections file ({skip,keep,add,firstRehearsal,sectionalsIndex,variant}) under CLI options. */
export function applyCorrections(o, c) {
  return { ...o, skip: [...o.skip, ...(c.skip ?? [])], keep: [...o.keep, ...(c.keep ?? [])], add: [...o.add, ...(c.add ?? [])],
    firstRehearsal: o.firstRehearsal ?? c.firstRehearsal, sectionalsIndex: o.sectionalsIndex ?? c.sectionalsIndex, variant: o.variant ?? c.variant };
}

async function main() {
  let o = parseArgs(process.argv.slice(2));
  check(o.iso, 'usage: propose-calendar.mjs --iso <concert date> [--conductor ..] [--first-rehearsal ..] [--skip ..] [--add iso:kind,..] [--keep ..] [--corrections f.json] [--json]');
  if (o.correctionsFile) o = applyCorrections(o, JSON.parse(await readFile(o.correctionsFile, 'utf8')));
  const cal = proposeCalendar(o);
  console.log(o.json ? JSON.stringify(cal, null, 2) : formatTable(cal));
  if (!o.json) console.log('\nHoliday rules:\n' + HOLIDAY_RULES.map((r) => `  ${r}`).join('\n'));
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main().catch((e) => { console.error(`error: ${e.message}`); process.exit(1); });
