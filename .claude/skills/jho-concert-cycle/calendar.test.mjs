import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { proposeCalendar, holidayInfo, usHolidays, parseArgs, applyCorrections } from './propose-calendar.mjs';

const H = JSON.parse(readFileSync(new URL('./reference/history.json', import.meta.url))).concerts;
const active = (cal) => cal.rehearsals.filter((r) => !r.skipped).map((r) => r.iso);
const sect = (cal) => cal.rehearsals.find((r) => r.kind === 'sectionals')?.iso ?? null;

test('Mar 18 2026 is reproduced exactly by the defaults (dates and sectionals)', () => {
  const cal = proposeCalendar({ iso: '2026-03-18' });
  assert.deepEqual(active(cal), H['2026-03-18'].rehearsals);
  assert.equal(sect(cal), H['2026-03-18'].sectionals);
  assert.equal(cal.rehearsals.at(-1).kind, 'dress');
});

test('May 20 2026: dates reproduced exactly; default sectionals (#4, 4/21) matches neither historic candidate', () => {
  const cal = proposeCalendar({ iso: '2026-05-20' });
  assert.deepEqual(active(cal), H['2026-05-20'].rehearsals);
  assert.equal(sect(cal), '2026-04-21');
  assert.ok(!['2026-04-14', '2026-04-28'].includes(sect(cal)), 'history is ambiguous; user must choose 4/14 or 4/28');
});

test('Dec 10 2025: Thanksgiving rule gets close; the user must also skip 10/14 (unexplained)', () => {
  const dflt = proposeCalendar({ iso: '2025-12-10' });
  assert.equal(dflt.rehearsals.find((r) => r.iso === '2025-11-25').skipped, true, 'Thanksgiving week auto-skipped');
  assert.equal(dflt.count, 8);
  assert.deepEqual(active(dflt).filter((d) => !H['2025-12-10'].rehearsals.includes(d)), ['2025-10-14']);
  assert.deepEqual(H['2025-12-10'].rehearsals.filter((d) => !active(dflt).includes(d)), ['2025-10-07']);
  assert.equal(sect(dflt), '2025-11-04', 'sectionals #4 lands on the right date even with R1 off by a week');
  const fixed = proposeCalendar({ iso: '2025-12-10', skip: ['2025-10-14'] });
  assert.deepEqual(active(fixed), H['2025-12-10'].rehearsals, 'one user skip extends the cycle and reproduces history');
  assert.equal(fixed.count, 8);
});

test('Veterans Day on a Tuesday and Presidents Day week are flagged, not skipped (history rehearsed on both)', () => {
  assert.equal(holidayInfo('2025-11-11').skip, false);
  assert.match(holidayInfo('2025-11-11').flags.join(), /Veterans Day/);
  assert.equal(holidayInfo('2026-02-17').skip, false);
  assert.match(holidayInfo('2026-02-17').flags.join(), /Presidents/);
});

test('holiday rule set: Thanksgiving, Christmas and New Year weeks auto-skip; Election Day flagged only', () => {
  assert.ok(holidayInfo('2026-11-24').skip);
  assert.ok(holidayInfo('2026-12-22').skip);
  assert.ok(holidayInfo('2026-12-29').skip);
  assert.ok(!holidayInfo('2026-11-03').skip);
  assert.match(holidayInfo('2026-11-03').flags.join(), /Election/);
  assert.equal(usHolidays(2026).find((h) => h.thanksgiving).iso, '2026-11-26');
});

test('Dec 9 2026: 8 rehearsals, 11/24 skipped, first 10/13, sectionals #4 = Election Day flagged', () => {
  const cal = proposeCalendar({ iso: '2026-12-09' });
  assert.equal(cal.count, 8);
  assert.equal(cal.first, '2026-10-13');
  assert.equal(cal.dress, '2026-12-08');
  assert.equal(sect(cal), '2026-11-03');
  assert.ok(cal.warnings.some((w) => /Election/.test(w)));
});

test('skipping a week extends the cycle so there are still 8; --add counts toward the 8', () => {
  const cal = proposeCalendar({ iso: '2026-03-18', skip: ['2026-02-10'] });
  assert.equal(cal.count, 8);
  assert.equal(cal.first, '2026-01-20');
  const added = proposeCalendar({ iso: '2026-03-18', add: [{ iso: '2026-03-12', kind: 'regular' }] });
  assert.equal(added.count, 8);
  assert.equal(added.first, '2026-02-03');
});

test('user-added sectionals overrides the default #4; sectionalsIndex null disables', () => {
  const cal = proposeCalendar({ iso: '2026-05-20', add: [{ iso: '2026-04-14', kind: 'sectionals' }] });
  assert.equal(sect(cal), '2026-04-14');
  assert.equal(cal.rehearsals.filter((r) => r.kind === 'sectionals').length, 1);
  assert.equal(sect(proposeCalendar({ iso: '2026-05-20', sectionalsIndex: null })), null);
});

test('--keep overrides an auto-skip (Thanksgiving week kept)', () => {
  const cal = proposeCalendar({ iso: '2026-12-09', keep: ['2026-11-24'] });
  assert.ok(active(cal).includes('2026-11-24'));
  assert.equal(cal.first, '2026-10-20');
});

test('--first-rehearsal forces R1 and warns when the count is not 8', () => {
  const cal = proposeCalendar({ iso: '2026-05-20', firstRehearsal: '2026-04-07' });
  assert.equal(cal.first, '2026-04-07');
  assert.equal(cal.count, 7);
  assert.ok(cal.warnings.some((w) => /7 rehearsals/.test(w)));
});

test('July pops (Sunday): two Tuesdays at T-12 and T-5, no dress, no sectionals; matches 2025 and 2026 history', () => {
  for (const iso of ['2025-07-06', '2026-07-05']) {
    const cal = proposeCalendar({ iso });
    assert.equal(cal.variant, 'summer');
    assert.deepEqual(active(cal), H[iso].rehearsals);
    assert.equal(cal.dress, null);
    assert.equal(sect(cal), null);
  }
});

test('rejects impossible input', () => {
  assert.throws(() => proposeCalendar({ iso: '2026-02-30' }), /real ISO date/);
  assert.throws(() => proposeCalendar({ iso: '2026-12-09', skip: ['2026-12-31'] }), /after the concert/);
  assert.throws(() => proposeCalendar({ iso: '2026-12-09', firstRehearsal: '2026-12-08' }), /before the dress/);
});

test('CLI argument parsing and corrections file merge', () => {
  const o = parseArgs(['--iso', '2025-12-10', '--skip', '2025-10-14,2025-11-25', '--add', '2025-10-07:regular']);
  assert.deepEqual(o.skip, ['2025-10-14', '2025-11-25']);
  const m = applyCorrections(o, { skip: ['2025-09-30'], add: [{ iso: '2025-10-01' }] });
  assert.equal(m.skip.length, 3);
  assert.equal(m.add.length, 2);
  assert.throws(() => parseArgs(['--bogus']), /unknown argument/);
});

test('dress rehearsal in an auto-skip week keeps no "auto-skipped" note and warns; --skip <dress> errors', () => {
  const cal = proposeCalendar({ iso: '2026-11-25' }); // dress Tue 11/24 = Thanksgiving week
  const dress = cal.rehearsals.find((r) => r.kind === 'dress');
  assert.equal(dress.skipped, false);
  assert.doesNotMatch(dress.note, /auto-skipped/);
  assert.ok(cal.warnings.some((w) => /dress rehearsal 2026-11-24 falls in Thanksgiving week/.test(w)));
  assert.throws(() => proposeCalendar({ iso: '2026-12-09', skip: ['2026-12-08'] }), /dress rehearsal/);
});

test('--skip/--keep dates that are never evaluated or ineffective produce warnings', () => {
  const cal = proposeCalendar({ iso: '2026-12-09', skip: ['2026-06-02', '2026-11-04'], keep: ['2026-10-20'] });
  assert.ok(cal.warnings.some((w) => /--skip 2026-06-02 was never evaluated/.test(w)));
  assert.ok(cal.warnings.some((w) => /--skip 2026-11-04 was never evaluated.*Wednesday/.test(w)));
  assert.ok(cal.warnings.some((w) => /--keep 2026-10-20: .*no effect/.test(w)));
});

test('summer variant emits no dress and no sectionals kinds, with variant in the cycle fields', async () => {
  const { toCycleFields } = await import('./propose-calendar.mjs');
  const f = toCycleFields(proposeCalendar({ iso: '2026-07-05' }));
  assert.equal(f.variant, 'summer');
  assert.ok(f.rehearsals.every((r) => r.kind === 'regular'));
  assert.equal(toCycleFields(proposeCalendar({ iso: '2026-12-09' })).variant, 'standard');
});
