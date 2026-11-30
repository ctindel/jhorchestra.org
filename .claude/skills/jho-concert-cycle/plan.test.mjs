import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildPlan, createSkeleton, ancestors, renderMarkdown, PlanError, loadTemplate, loadOwners, loadAnnual, fillComputed, confirmPlan, unconfirmedItems, annualAnchorDates, resolveAnnual } from './plan.mjs';
import { confine, ensureConcertDir, safeWrite, planHash, sha256 } from './safe.mjs';
import { addDays, weekdayName, givingTuesdayIso, seasonOf } from './dates.mjs';

const TODAY = '2026-11-28';
const read = (f) => JSON.parse(readFileSync(new URL(f, import.meta.url)));
const template = read('./template.json');
const owners = read('./owners.json');
const annual = read('./annual.json');

function cycle(iso, extra = {}) {
  const c = createSkeleton(iso);
  delete c._unconfirmed;
  return { ...c, time: '7:30 PM', venue: { name: 'Blessed Sacrament Church', address: '34-43 93rd St', parking: true }, repertoire: [{ composer: 'X', work: 'Y' }], ...extra };
}
const plan = (c, o = {}) => buildPlan(c, { template, owners, annual, today: TODAY, ...o });
const SOLO = [{ name: 'Nicholas Pappone', instrument: 'Violin' }];
const dec = plan(cycle('2026-12-09', { soloists: SOLO }));
const noSolo = plan(cycle('2027-03-17'));
const july = plan(cycle('2026-07-05'), { today: '2026-01-01' });
const get = (p, key) => p.tasks.find((t) => t.key === key);
const ids = (p) => new Set(p.tasks.map((t) => t.id));

test('template ids are unique and every blockedBy target exists', () => {
  const all = template.tasks.map((t) => t.id);
  assert.equal(new Set(all).size, all.length);
  for (const t of template.tasks) for (const b of [...t.blockedBy, ...(t.blockedByFirst ?? [])]) assert.ok(all.includes(b.replace(/\[.*\]$/, '')), `${t.id} -> ${b}`);
  for (const t of template.tasks) assert.ok(template.groups.includes(t.group));
});

test('required coverage tasks are all present for a concert with a soloist', () => {
  const need = ['T011', 'T014', 'T016', 'T017', 'T018', 'T019', 'T120', 'T151', 'T121', 'T121i', 'T124', 'T126', 'T126p', 'T127', 'T102', 'T108', 'T109', 'T113', 'T113w', 'T114', 'T115', 'T116', 'T122', 'T160', 'T161', 'T162', 'T084a', 'T084', 'T117', 'T032', 'T034', 'T051'];
  for (const n of need) assert.ok(ids(dec).has(n), `missing ${n}`);
  const groups = new Set(dec.tasks.map((t) => t.group));
  for (const g of ['Personnel', 'Repertoire', 'Rehearsal Orders', 'Venue', 'Program Book', 'Promotional Flyer and IG Square', 'Website & Mailchimp', 'Fundraising/Donations', 'Legal/Payments & Reimbursements', 'Post-concert']) assert.ok(groups.has(g), g);
});

test('Dec 9 2026 expands with resolved dates, owners and counts', () => {
  assert.equal(dec.anchors.R1, '2026-10-13');
  assert.equal(get(dec, 'T121').due, '2026-10-20');
  assert.equal(get(dec, 'T034').due, '2026-08-12');
  assert.equal(get(dec, 'T034').owner.name, 'Alex Wen');
  assert.equal(get(dec, 'T121').owner.name, 'Chad Tindel');
  assert.equal(dec.counts.violations, 0);
  assert.equal(dec.counts.tasks, dec.tasks.length);
});

test('poster is blocked by venue contracted (via insurance), repertoire sign-off, soloist confirmed and headshot/bio', () => {
  const direct = get(dec, 'T121').blockedBy;
  for (const b of ['T083', 'T014', 'T051', 'T120']) assert.ok(direct.includes(b), b);
  const anc = new Set(ancestors(dec, 'T121').map((t) => t.key));
  for (const b of ['T080', 'T082', 'T084a', 'T084', 'T083', 'T012', 'T014', 'T051']) assert.ok(anc.has(b), `ancestor ${b}`);
  assert.ok(get(dec, 'T083').blockedBy.includes('T084'), 'insurance sent blocks contract signing by default');
  assert.ok(get(dec, 'T084').blockedBy.includes('T084a'));
  assert.equal(get(dec, 'T084').venueDependent, true);
  assert.match(get(dec, 'T084').flags.join(), /venue-dependent/);
  for (const k of ['T122', 'T126', 'T124', 'T160', 'T121i']) assert.ok(get(dec, k).blockedBy.includes('T121'), `${k} blocked by poster`);
});

test('without soloists, soloist tasks vanish and the poster has no soloist blockers; plan is still valid', () => {
  for (const n of ['T051', 'T120', 'T041', 'T151']) assert.ok(!ids(noSolo).has(n), n);
  assert.deepEqual([...get(noSolo, 'T121').blockedBy].sort(), ['T014', 'T083', 'T085']);
  assert.equal(noSolo.counts.violations, 0);
  assert.ok(noSolo.unknown.some((u) => /soloists/.test(u)), 'asks to confirm there are no guest artists');
});

test('three MailChimp to-dos, no drafting task, correct deps and offsets', () => {
  const mc = dec.tasks.filter((t) => /MailChimp/.test(t.title));
  assert.deepEqual(mc.map((t) => t.id).sort(), ['T160', 'T161', 'T162']);
  for (const t of mc) { assert.equal(t.role, 'mailchimp'); assert.equal(t.skill, null); assert.ok(!/draft(?!ing)/i.test(t.title)); }
  assert.deepEqual(get(dec, 'T160').blockedBy, ['T121']);
  assert.deepEqual(get(dec, 'T161').blockedBy, ['T160']);
  assert.deepEqual(get(dec, 'T162').blockedBy, ['T161']);
  assert.equal(get(dec, 'T161').due, '2026-12-02');
  assert.equal(get(dec, 'T162').due, '2026-12-09');
  assert.ok(!dec.tasks.some((t) => /mailchimp/i.test(t.title) && t.skill === 'jho-email-drafts'));
});

test('email drafts: system "Draft doc ready" then the sender fills in and sends; reminders have no draft task', () => {
  const draft = dec.tasks.filter((t) => /^Draft doc/.test(t.title));
  assert.ok(draft.length >= 10);
  for (const t of draft) { assert.equal(t.role, 'system'); assert.equal(t.skill, 'jho-email-drafts'); }
  assert.match(get(dec, 'T034').title, /fills in details and sends/);
  assert.ok(get(dec, 'T034').blockedBy.includes('T032'));
  assert.ok(get(dec, 'T069').blockedBy.includes('T068'));
  assert.match(get(dec, 'T069').title, /amplify block/);
  assert.ok(get(dec, 'T069').blockedBy.includes('T126p'), 'amplify block waits for the live posts');
  assert.deepEqual(get(dec, 'T127').blockedBy, ['T126p']);
});

test('rehearsal-order family: one pair per non-dress rehearsal; draft Rk-7, send Saturday Rk-3; chained', () => {
  const sends = dec.tasks.filter((t) => t.id === 'T066');
  const drafts = dec.tasks.filter((t) => t.id === 'T065');
  assert.equal(sends.length, 7);
  assert.equal(drafts.length, 7);
  for (const s of sends) assert.equal(weekdayName(s.due), 'Saturday');
  sends.forEach((s, i) => assert.equal(s.due, addDays(dec.calendar.filter((r) => r.kind !== 'dress')[i].iso, -3)));
  assert.deepEqual([...get(dec, 'T065[1]').blockedBy].sort(), ['T048', 'T060']);
  assert.deepEqual(get(dec, 'T065[2]').blockedBy, ['T066[1]']);
  assert.ok(get(dec, 'T066[1]').blockedBy.includes('T064'));
  assert.match(get(dec, 'T066[4]').title, /sectionals rehearsal order/);
});

test('dependency graph is acyclic and every blocker is due on or before its dependent (all three scenarios)', () => {
  for (const p of [dec, noSolo, july]) {
    const due = new Map(p.tasks.map((t) => [t.key, t.due]));
    for (const t of p.tasks) for (const b of t.blockedBy) { assert.ok(due.has(b)); assert.ok(due.get(b) <= t.due, `${b} (${due.get(b)}) after ${t.key} (${t.due})`); }
    assert.equal(p.violations.length, 0);
  }
});

test('a cyclic template is refused', () => {
  const t = { ...template, tasks: template.tasks.map((x) => (x.id === 'T010' ? { ...x, blockedBy: ['T014'] } : x)) };
  assert.throws(() => plan(cycle('2026-12-09'), { template: t }), /dependency cycle/);
});

test('a blocker due after its dependent is FLAGGED, never silently reordered', () => {
  const t = { ...template, tasks: template.tasks.map((x) => (x.id === 'T088' ? { ...x, blockedBy: ['T133'] } : x)) };
  const p = plan(cycle('2026-12-09'), { template: t });
  assert.ok(p.violations.some((v) => v.task === 'T088' && v.blocker === 'T133'));
  assert.match(get(p, 'T088').flags.join(), /DEPENDENCY ORDER/);
  assert.equal(get(p, 'T088').due, '2026-12-06', 'due date unchanged');
});

test('impossible anchors and cycle data are refused', () => {
  const bad = (c, re) => assert.throws(() => plan(c), (e) => e instanceof PlanError && re.test(e.message));
  bad(cycle('2026-12-09', { rehearsals: [] }), /no rehearsals/);
  bad(cycle('2026-12-09', { rehearsals: [{ iso: '2026-12-10', kind: 'regular', skipped: false }] }), /after the concert/);
  bad(cycle('2026-12-09', { interestForm: { sendIso: '2026-08-12', deadlineIso: '2026-08-01' } }), /deadline must be after/);
  bad(cycle('2026-12-09', { interestForm: { sendIso: '2026-12-01' } }), /on\/after the first rehearsal/);
  bad({ ...cycle('2026-12-09'), iso: '2026-02-31' }, /real date/);
  const noSec = cycle('2026-12-09'); noSec.rehearsal.sectionalsIndex = null; noSec.rehearsals.forEach((r) => { if (r.kind === 'sectionals') r.kind = 'regular'; });
  const t = { ...template, tasks: template.tasks.map((x) => (x.id === 'T061' ? { ...x, when: [] } : x)) };
  assert.throws(() => plan(noSec, { template: t }), /anchor Rs is not defined/);
});

test('Victoria Yam is the strings coordinator only: she owns strings-personnel tasks, never LC, signature or cc', () => {
  // Nov 29 2026 minutes: she is NOT on the leadership committee.
  const holders = Object.entries(owners.roles).filter(([, r]) => /Victoria/.test(JSON.stringify(r))).map(([k]) => k);
  assert.deepEqual(holders, ['stringsPersonnel'], 'Victoria appears in owners.json only as stringsPersonnel');
  assert.notEqual(owners.roles.lc.name, 'Victoria Yam');
  const emailCfg = read('../jho-email-drafts/templates/_config.json');
  assert.ok(!emailCfg.lcNames.some((n) => /Victoria|Yam|\bVY\b/.test(n)), 'no LC signature or cc for Victoria');
  assert.doesNotMatch(JSON.stringify(emailCfg.ownerFallback), /Victoria|Yam|\bVY\b/);
  for (const p of [dec, noSolo, july]) {
    for (const t of p.tasks) if (/Victoria/.test(t.owner.name ?? '')) assert.equal(t.role, 'stringsPersonnel', t.key);
    assert.doesNotMatch(JSON.stringify(p.owners.lc), /Victoria/);
    assert.doesNotMatch(JSON.stringify(p), /\bVY\b/, 'no former-member initials anywhere');
  }
  assert.doesNotMatch(readFileSync(new URL('./template.json', import.meta.url), 'utf8') + readFileSync(new URL('./annual.json', import.meta.url), 'utf8'), /\bVY\b|Victoria/i);
});

test('Nov 29 2026 owner map: music, website, program book, venue, insurance and the personnel split', () => {
  const o = (id) => get(dec, id).owner.name;
  // Leadership decision 2026-11-29 overrides the minutes: all library work goes to Libby.
  for (const id of ['T016', 'T017', 'T018', 'T019', 'T022']) assert.equal(o(id), 'Libby', `musicLibrarian ${id}`);
  for (const id of ['T122', 'T117']) assert.equal(o(id), 'David de la Nuez', `website ${id}`);
  const ann = (id) => dec.annual.find((x) => x.id === id);
  assert.equal(ann('A010').owner, 'David de la Nuez');
  assert.equal(ann('A011').owner, 'David de la Nuez');
  for (const id of ['T103', 'T109', 'T128']) assert.equal(o(id), 'Libby', `programBook ${id}`);
  assert.equal(o('T111'), 'Vivi', 'copy editor stays Vivi');
  for (const id of ['T080', 'T082', 'T083', 'T085', 'T088', 'T080r']) assert.equal(o(id), 'Wenqi Li', `venue ${id}`);
  assert.equal(o('T089'), 'Wenqi Li', 'overnight equipment follows venue');
  for (const id of ['T084a', 'T084']) assert.equal(o(id), 'Chad Tindel', `insuranceLiaison ${id}`);
  assert.equal(ann('A005').owner, 'Chad Tindel', 'annual certificate of insurance');
  assert.equal(o('T043'), 'Victoria Yam', 'String gaps');
  assert.equal(o('T044'), 'Wenqi Li', 'Brass/WW gaps');
  assert.equal(o('T044b'), 'Alice Petre', 'percussion and keyboard gaps');
  assert.equal(o('T046'), 'Wenqi Li', 'brass and wind parts');
  assert.equal(o('T050'), 'Wenqi Li', 'ringer finalized stays coordinator');
  assert.equal(o('T038'), 'Wenqi Li', 'other personnel stays coordinator');
  assert.equal(o('T121'), 'Chad Tindel', 'design defaults unchanged');
  assert.equal(o('T126'), 'Alice Petre', 'social defaults unchanged');
  assert.equal(o('T160'), 'Chad Tindel', 'mailchimp unchanged');
  assert.equal(o('T152'), 'Chad Tindel', 'payments unchanged');
  assert.equal(o('T068'), 'Chad Tindel', 'system role (draft generation) unchanged');
});

test('coordinator defaults to Wenqi Li and every owners.json default is flagged pendingGroupDecision', () => {
  const p = plan(cycle('2026-12-09'));
  assert.equal(p.owners.coordinator.name, 'Wenqi Li');
  assert.equal(p.owners.coordinator.default, true);
  for (const [role, o] of Object.entries(p.owners)) if (o.source === 'owners.json default') { assert.equal(o.default, true, role); assert.equal(o.pendingGroupDecision, true, role); }
  for (const [role, o] of Object.entries(owners.roles)) { assert.equal(o.default, true, role); assert.equal(o.pendingGroupDecision, true, role); }
  assert.equal(get(p, 'T035').owner.name, 'Wenqi Li');
  assert.equal(get(p, 'T035').owner.pendingGroupDecision, true);
});

test('ownersOverride wins and clears the default flag', () => {
  const p = plan(cycle('2026-12-09', { ownersOverride: { coordinator: 'Sam Example', venue: { name: 'Alex Wen' } } }));
  assert.equal(get(p, 'T035').owner.name, 'Sam Example');
  assert.equal(get(p, 'T035').owner.default, false);
  assert.equal(get(p, 'T080').owner.name, 'Alex Wen');
});

test('the plan carries no contact data: no email anywhere, and a local email file cannot change the plan or its hash', () => {
  assert.doesNotMatch(readFileSync(new URL('./owners.json', import.meta.url), 'utf8'), /@/);
  // Organisation addresses appear in task notes (for example personnel@), which is fine; OWNERS must carry no contact data.
  for (const p of [dec, noSolo, july]) {
    assert.doesNotMatch(JSON.stringify(p.owners), /@/, 'no owner in the plan has an email address');
    for (const t of p.tasks) {
      assert.doesNotMatch(JSON.stringify(t.owner), /@/, `${t.key} owner has an email address`);
      assert.deepEqual(Object.keys(t.owner).filter((k) => /mail|phone|address/i.test(k)), [], t.key);
    }
  }
  const same = plan(cycle('2026-12-09', { soloists: SOLO }));
  const withLocal = plan(cycle('2026-12-09', { soloists: SOLO }), { owners: { ...owners, localEmails: { 'Alice Petre': 'alice@example.com' } } });
  assert.equal(planHash(withLocal), planHash(same), 'emails are resolved at --create time, so the hash ignores them');
  assert.equal(planHash(same), planHash(dec));
  assert.equal(JSON.stringify(withLocal.owners), JSON.stringify(dec.owners));
  assert.ok(dec.unassigned.some((u) => u.key === 'T021'));
  assert.ok(dec.unassigned.some((u) => u.key === 'T014'));
});

test('cycle.json ownersOverride cannot carry an email (emails live in owners.local.json only)', () => {
  assert.throws(() => plan(cycle('2026-12-09', { ownersOverride: { venue: { name: 'Wenqi Li', email: 'w@example.com' } } })), /has an email/);
  assert.equal(get(plan(cycle('2026-12-09', { ownersOverride: { venue: { name: 'Wenqi Li', asana: true } } })), 'T080').owner.name, 'Wenqi Li');
});

test('loadLocalEmails: missing file is empty; non-email values are refused', async () => {
  const { loadLocalEmails } = await import('./plan.mjs');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'loc-'));
  assert.deepEqual(await loadLocalEmails(dir), {}, 'no file, no emails');
  writeFileSync(path.join(dir, 'owners.local.json'), JSON.stringify({ 'Chad Tindel': 'chad@example.com' }));
  assert.deepEqual(await loadLocalEmails(dir), { 'Chad Tindel': 'chad@example.com' });
  writeFileSync(path.join(dir, 'owners.local.json'), JSON.stringify({ 'Chad Tindel': 'not an email' }));
  await assert.rejects(() => loadLocalEmails(dir), /not an email address/);
});

test('Wenqi July pops: Wenqi conducts and sends; no dress, sectionals or program book; outdoor tasks appear', () => {
  assert.equal(july.variant, 'summer');
  assert.equal(get(july, 'T034').owner.name, 'Wenqi Li');
  assert.equal(get(july, 'T071').owner.name, 'Wenqi Li');
  assert.equal(get(july, 'T016').owner.name, 'Libby', 'library is Libby for every variant, summer pops included');
  for (const n of ['T061', 'T062', 'T067', 'T086', 'T089', 'T100', 'T109', 'T114', 'T116', 'T117']) assert.ok(!ids(july).has(n), n);
  for (const n of ['T070', 'T087']) assert.ok(ids(july).has(n), n);
  assert.equal(july.tasks.filter((t) => t.id === 'T066').length, 2);
  assert.doesNotMatch(get(july, 'T068').title, /dress/);
  assert.equal(july.anchors.R1, '2026-06-23');
});

test('overdue flagging relative to today', () => {
  assert.ok(get(dec, 'T080').overdue);
  assert.match(get(dec, 'T080').flags.join(), /OVERDUE/);
  assert.ok(!get(dec, 'T162').overdue);
  assert.equal(dec.counts.overdue, dec.tasks.filter((t) => t.due < TODAY).length);
  assert.ok(dec.counts.overdue > 50);
  assert.equal(plan(cycle('2026-12-09', { soloists: SOLO }), { today: '2026-01-01' }).counts.overdue, 0);
  assert.match(renderMarkdown(dec), /OVERDUE/);
});

test('program archive uses the WEB pdf, after final program PDFs exist', () => {
  const t = get(dec, 'T117');
  assert.ok(t.blockedBy.includes('T113w'));
  assert.ok(!t.blockedBy.includes('T113'));
  assert.match(t.title, /20261209_JHO_Program\.pdf/);
  assert.match(t.title + t.notes, /WEB PDF/);
  assert.ok(get(dec, 'T114').blockedBy.includes('T113'), 'printer depends on the print PDF');
  assert.ok(!get(dec, 'T114').blockedBy.includes('T113w'));
});

test('annual and next-cycle items are listed, not created as tasks', () => {
  assert.ok(dec.annual.length >= 9);
  assert.ok(dec.annual.every((a) => a.belongsIn === '2026-2027 Programming'));
  assert.ok(dec.annual.some((a) => /ASCAP/.test(a.title)));
  assert.ok(dec.annual.some((a) => /YTD/.test(a.title)));
  assert.ok(!dec.tasks.some((t) => /ASCAP|YTD|AD contract|Artistic Director contract|TRCS permits/.test(t.title)));
  assert.match(renderMarkdown(dec), /belongs in 2026-2027 Programming/);
});

test('equipment-overnight task: venue-owned, due 3 weeks before dress, waits for the contract, dress-only', () => {
  const t = get(dec, 'T089');
  assert.ok(t, 'present for a concert with a dress rehearsal');
  assert.match(t.title, /leave equipment in place overnight and all day between the dress rehearsal and the performance/);
  assert.equal(t.owner.name, 'Wenqi Li', 'venue role (Nov 29 2026 minutes)');
  assert.equal(t.due, addDays(dec.anchors.D, -21), 'default 21 days before dress');
  assert.ok(t.due < dec.anchors.D, 'answer is due before the dress rehearsal');
  assert.ok(t.blockedBy.includes('T083'), 'waits for the venue contract');
  assert.ok(get(noSolo, 'T089'), 'standard Wednesday concert without soloists keeps it');
  assert.ok(!ids(july).has('T089'), 'summer pops has no dress rehearsal, so the task is skipped');
});

test('run-of-show draft (T068) waits for the equipment answer in standard variant only', () => {
  assert.ok(get(dec, 'T068').blockedBy.includes('T089'));
  assert.ok(!get(july, 'T068').blockedBy.includes('T089'));
});

test('Squarespace annual items: the one-time card replacement precedes the card check, which precedes the annual bill; not in the concert project', () => {
  const a = (id) => dec.annual.find((x) => x.id === id);
  assert.equal(a('A010').owner, 'David de la Nuez');
  assert.equal(a('A010').due, null, 'one-time card replacement has no anchor (free-text when)');
  assert.equal(a('A011').owner, 'David de la Nuez');
  assert.deepEqual(a('A011').blockedBy, ['A010', 'A032']);
  assert.match(a('A010').notes, /one-time/i, 'one-time recorded in notes: the schema has no flag');
  assert.match(a('A011').when, /annual/i);
  assert.doesNotMatch(a('A011').when, /TBD/, 'renewal date is known (Sep 11, read 2026-11-29)');
  assert.match(a('A011').notes, /renews Sep 11, \$348\/yr \(read 2026-11-29\); confirm payment went through/);
  assert.match(renderMarkdown(dec), /A011 .* after A010, A032/);
  assert.ok(!dec.tasks.some((t) => /Squarespace bill|replacement debit card/.test(t.title)));
});

test('Squarespace renewal: the card check is one month (31 days) before the Sep 11 renewal, owned by payments (Chad), and blocks the bill', () => {
  const a = (id) => dec.annual.find((x) => x.id === id);
  assert.equal(a('A032').owner, 'Chad Tindel', 'payments role: Chad holds the Asana task');
  assert.equal(a('A032').anchor, 'squarespaceRenewal');
  assert.equal(a('A032').offset, -31);
  assert.equal(a('A032').due, '2026-08-11', 'season 2026-2027: Aug 11 2026 (PAST on 2026-11-29)');
  assert.equal(a('A011').due, '2026-09-11', 'season 2026-2027: Sep 11 2026 (PAST on 2026-11-29)');
  assert.deepEqual(a('A011').blockedBy.filter((b) => b === 'A032'), ['A032']);
  assert.deepEqual(dec.annualViolations, [], 'the card check is due before the bill it blocks');
});

test('squarespaceRenewal anchor: Sep 11 of the season start year; Sep 11 2027 belongs to season 2027-2028 and is that season\'s renewal', () => {
  assert.equal(annualAnchorDates(annual.anchors, 2026).squarespaceRenewal, '2026-09-11');
  assert.equal(annualAnchorDates(annual.anchors, 2027).squarespaceRenewal, '2027-09-11');
  assert.equal(seasonOf('2027-09-11'), '2027-2028', 'Sep falls inside the season that starts that August');
  assert.equal(seasonOf('2027-07-31'), '2026-2027', 'the day before the season change stays in 2026-2027');
  const next = plan(cycle('2027-12-08'), { today: '2027-01-01' }).annual;
  assert.equal(next.find((x) => x.id === 'A011').due, '2027-09-11', 'the 2027-2028 plan has the Sep 11 2027 bill');
  assert.equal(next.find((x) => x.id === 'A032').due, '2027-08-11', 'and the card check on Aug 11 2027 (matches the Asana task)');
  assert.equal(next.find((x) => x.id === 'A011').past, false, 'not past on 2027-01-01');
  assert.equal(next.find((x) => x.id === 'A032').past, false);
});

test('annual dependencies reference real items and form no cycle', () => {
  const annualIds = new Set(annual.tasks.map((a) => a.id));
  const byId = new Map(annual.tasks.map((a) => [a.id, a]));
  for (const a of annual.tasks) for (const b of a.blockedBy ?? []) assert.ok(annualIds.has(b), `${a.id} -> ${b}`);
  const state = new Map();
  const visit = (id) => {
    if (state.get(id) === 'done') return;
    assert.notEqual(state.get(id), 'open', `annual dependency cycle at ${id}`);
    state.set(id, 'open');
    for (const b of byId.get(id).blockedBy ?? []) visit(b);
    state.set(id, 'done');
  };
  for (const a of annual.tasks) visit(a.id);
});

/**
 * Independent oracle for the task count: a template task is in the plan when its `when` flags all hold for this concert;
 * a perRehearsal family expands to one task per active rehearsal that is not in its skipKinds. Flags come from the
 * fixture (soloists) and from the plan's own calendar and variant.
 */
function expectedTaskCount(p, { soloists }) {
  const flags = { soloists, paidSoloists: soloists, summer: p.variant === 'summer', notSummer: p.variant !== 'summer',
    sectionals: p.calendar.some((r) => r.kind === 'sectionals'), dress: p.calendar.some((r) => r.kind === 'dress'), venueNew: false };
  return template.tasks.reduce((n, t) => {
    if (!(t.when ?? []).every((f) => flags[f])) return n;
    if (t.recurrence === 'perRehearsal') return n + p.calendar.filter((r) => !(t.skipKinds ?? []).includes(r.kind)).length;
    return n + 1;
  }, 0);
}

test('task counts match the template-driven oracle for each fixture (variant, soloists and dress rehearsal decide what is in)', () => {
  assert.equal(dec.counts.tasks, expectedTaskCount(dec, { soloists: true }));
  assert.equal(noSolo.counts.tasks, expectedTaskCount(noSolo, { soloists: false }));
  assert.equal(july.counts.tasks, expectedTaskCount(july, { soloists: false }));
  assert.ok(!ids(july).has('T089') && ids(dec).has('T089'), 'the dress-only task drops out of the summer pops');
  assert.ok(!ids(noSolo).has('T051') && ids(dec).has('T051'), 'the soloist tasks drop out without soloists');
});

test('template and annual sizes after the GoFundMe campaign additions (guards against silent loss of items)', () => {
  assert.equal(template.tasks.length, 105);
  // 19 before the GoFundMe pass (A001-A015, N001-N004); A020-A031 (12 new) added; A012 updated, not duplicated.
  assert.equal(annual.tasks.length, 32);
  // + A032 (Squarespace card check, Nov 29 2026 request). A016-A019 are unused gaps in the id sequence, left as they are.
});

test('Giving Tuesday is the Tuesday after the 4th Thursday of November (computed, checked against an independent oracle)', () => {
  assert.equal(givingTuesdayIso(2026), '2026-12-01', 'the 2026 Giving Tuesday');
  assert.equal(givingTuesdayIso(2025), '2025-12-02', 'Thanksgiving 2025 is Nov 27');
  assert.equal(givingTuesdayIso(2028), '2028-11-28', 'Thanksgiving 2028 is Nov 23');
  for (let y = 2020; y <= 2040; y++) {
    const gt = givingTuesdayIso(y);
    assert.equal(weekdayName(gt), 'Tuesday', `${gt} is a Tuesday`);
    const thu = addDays(gt, -5);
    assert.equal(weekdayName(thu), 'Thursday', `${thu} is a Thursday`);
    assert.ok(+thu.slice(8) >= 22 && +thu.slice(8) <= 28, `${thu} is the 4th Thursday (day 22-28), not an earlier or later one`);
    assert.equal(thu.slice(0, 7), `${y}-11`, 'Thanksgiving falls in November of the same year');
  }
});

test('annual anchors: the season starts Aug 1; launch Jul 1 before it; mid-season and end-of-season in the second year', () => {
  assert.deepEqual(annualAnchorDates(annual.anchors, 2026), {
    seasonStart: '2026-08-01', launch: '2026-07-01', givingTuesday: '2026-12-01', midSeason: '2027-02-15', seasonEnd: '2027-06-15',
    squarespaceRenewal: '2026-09-11',
  });
  assert.throws(() => annualAnchorDates({ bad: { year: 'start', md: '02-30' } }, 2026), /md must be a real MM-DD/);
  assert.throws(() => annualAnchorDates({ bad: { year: 'middle', md: '02-01' } }, 2026), /year must be "start" or "end"/);
  assert.throws(() => annualAnchorDates({ bad: { rule: 'lastFriday' } }, 2026), /unknown rule/);
});

test('resolveAnnual rejects duplicate annual ids, naming the id', () => {
  const dup = { anchors: annual.anchors, tasks: [{ id: 'A900', title: 'x', role: 'lc', when: 'x' }, { id: 'A900', title: 'y', role: 'lc', when: 'y' }] };
  assert.throws(() => resolveAnnual(dup, 2026, TODAY), /annual A900: duplicate id/);
});

test('resolveAnnual rejects a blockedBy that names no annual id, naming both ends', () => {
  const bad = { anchors: annual.anchors, tasks: [{ id: 'A900', title: 'x', role: 'lc', when: 'x', blockedBy: ['A999'] }] };
  assert.throws(() => resolveAnnual(bad, 2026, TODAY), /annual A900: blockedBy A999 is not an annual id/);
});

test('resolveAnnual cycle check covers UNDATED items: a cycle between two items with no anchor (A010/A011 style) fails', () => {
  const undated = { anchors: annual.anchors, tasks: [
    { id: 'A900', title: 'x', role: 'lc', when: 'x', blockedBy: ['A901'] },
    { id: 'A901', title: 'y', role: 'lc', when: 'y', blockedBy: ['A900'] },
  ] };
  assert.throws(() => resolveAnnual(undated, 2026, TODAY), /annual dependency cycle: A900 -> A901 -> A900/);
});

test('resolveAnnual cycle check: a longer cycle through dated items fails, and a self-loop fails', () => {
  const ring = { anchors: annual.anchors, tasks: [
    { id: 'A900', title: 'x', role: 'lc', when: 'x', anchor: 'launch', offset: 0, blockedBy: ['A901'] },
    { id: 'A901', title: 'y', role: 'lc', when: 'y', anchor: 'launch', offset: 0, blockedBy: ['A902'] },
    { id: 'A902', title: 'z', role: 'lc', when: 'z', anchor: 'launch', offset: 0, blockedBy: ['A900'] },
  ] };
  assert.throws(() => resolveAnnual(ring, 2026, TODAY), /annual dependency cycle: A900 -> A901 -> A902 -> A900/);
  const self = { anchors: annual.anchors, tasks: [{ id: 'A900', title: 'x', role: 'lc', when: 'x', blockedBy: ['A900'] }] };
  assert.throws(() => resolveAnnual(self, 2026, TODAY), /annual dependency cycle: A900 -> A900/);
});

test('resolveAnnual accepts the real annual.json: no duplicates, every edge resolves, no cycle', () => {
  assert.equal(resolveAnnual(annual, 2026, TODAY).list.length, annual.tasks.length);
});

test('GoFundMe annual items: due dates follow the launch (Jul 1), season start and Giving Tuesday, and each is editable by its offset', () => {
  const a = (id) => dec.annual.find((x) => x.id === id);
  const due = Object.fromEntries(['A012', 'A020', 'A021', 'A022', 'A023', 'A024', 'A025', 'A026', 'A027', 'A028', 'A029', 'A030', 'A031'].map((id) => [id, a(id).due]));
  assert.deepEqual(due, {
    A012: '2026-12-01', A020: '2026-06-01', A021: '2026-06-15', A022: '2026-06-17', A023: '2026-06-21', A024: '2026-06-21',
    A025: '2026-06-28', A026: '2026-07-01', A027: '2026-07-01', A028: '2026-07-01', A029: '2026-07-02', A030: '2027-02-15', A031: '2027-06-15',
  });
  // Items the GoFundMe pass did not date keep no due date (their free-text when is the only schedule).
  assert.equal(a('A001').due, null);
  assert.equal(a('A015').due, null);
  // Editable: the offset in annual.json is the only input (no date is hard-coded in plan.mjs).
  const moved = structuredClone(annual);
  moved.tasks.find((t) => t.id === 'A021').offset = -20;
  assert.equal(plan(cycle('2026-12-09'), { annual: moved }).annual.find((x) => x.id === 'A021').due, '2026-06-11');
});

test('GoFundMe annual items: owners follow the roles (fundraising defaults to Wenqi Li; JHBG liaison, design, website, social, mailchimp, amplify named)', () => {
  const a = (id) => dec.annual.find((x) => x.id === id);
  assert.equal(a('A020').owner, 'Wenqi Li', 'fundraising defaults to Wenqi (leadership decision 2026-11-29)');
  assert.equal(a('A021').owner, 'Chad Tindel', 'jhbgLiaison creates the campaign by hand');
  assert.equal(a('A022').owner, 'Chad Tindel', 'design');
  assert.equal(a('A026').owner, 'David de la Nuez', 'website: donate page');
  assert.equal(a('A027').owner, 'Alice Petre', 'social posts');
  assert.equal(a('A028').owner, 'Chad Tindel', 'mailchimp');
  assert.equal(a('A029').owner, 'Chad Tindel', 'amplify');
  for (const x of annual.tasks) assert.ok(owners.roles[x.role], `${x.id} role ${x.role} exists in owners.json`);
});

test('GoFundMe annual items: dependencies are in due order (no violations), the campaign is created before its graphics, and the archive precedes the donate-page change', () => {
  assert.deepEqual(dec.annualViolations, []);
  const a = (id) => annual.tasks.find((x) => x.id === id);
  assert.deepEqual(a('A022').blockedBy, ['A021']);
  assert.deepEqual(a('A023').blockedBy, ['A022']);
  assert.deepEqual(a('A026').blockedBy, ['A021', 'A025']);
  assert.deepEqual(a('A012').blockedBy, ['A022'], 'the Giving Tuesday push depends on the set');
  // A deliberately late blocker is reported, not silently reordered.
  const bad = structuredClone(annual);
  bad.tasks.find((t) => t.id === 'A025').offset = 5;
  const p = plan(cycle('2026-12-09'), { annual: bad });
  assert.deepEqual(p.annualViolations.map((v) => `${v.task}<-${v.blocker}`), ['A026<-A025']);
  assert.match(renderMarkdown(p), /DEPENDENCY ORDER \(annual\): A026 .* is after A025/);
});

test('GoFundMe annual items: past dates are marked PAST relative to today', () => {
  const md = renderMarkdown(dec);
  assert.match(md, /A021 .*due 2026-06-15 \(PAST\)/, 'the 2026 launch steps are already past on 2026-11-28');
  assert.match(md, /A030 .*due 2027-02-15: /, 'the mid-season update is in the future');
  assert.doesNotMatch(md, /A030 .*\(PAST\)/);
});

test('annual anchors: an item with an unknown anchor fails loudly, naming the item and the known anchors', () => {
  const bad = structuredClone(annual);
  bad.tasks.find((t) => t.id === 'A020').anchor = 'lastWeek';
  assert.throws(() => plan(cycle('2026-12-09'), { annual: bad }), /annual A020: unknown anchor "lastWeek"/);
  const frac = structuredClone(annual);
  frac.tasks.find((t) => t.id === 'A020').offset = 1.5;
  assert.throws(() => plan(cycle('2026-12-09'), { annual: frac }), /offset must be a whole number of days/);
});

test('Nov 29 2026 annual items: Giving Tuesday, grants, donor liaison (Wenqi by default), JHBG re-connections (Chad); not created as tasks', () => {
  const a = (id) => dec.annual.find((x) => x.id === id);
  assert.match(a('A012').title, /^Giving Tuesday campaign \(graphics via jho-instagram make-giving, GoFundMe post, social posts, email\)$/);
  assert.match(a('A012').when, /Dec 1/);
  assert.equal(a('A012').owner, 'Wenqi Li', 'fundraising defaults to Wenqi');
  assert.equal(a('A013').owner, 'Wenqi Li', 'grantWriter defaults to Wenqi');
  assert.equal(a('A014').owner, 'Wenqi Li', 'donorLiaison defaults to Wenqi');
  assert.equal(a('A015').owner, 'Chad Tindel', 'JHBG liaison');
  assert.doesNotMatch(readFileSync(new URL('./annual.json', import.meta.url), 'utf8'), /\bVY\b|Victoria/i);
  assert.ok(!dec.tasks.some((t) => /Giving Tuesday|Grant writing|Donor list|JHBG \/ representative/.test(t.title)));
  assert.match(renderMarkdown(dec), /A012 .* \[Wenqi Li\]/, 'annual items show their owner');
});

test('per-concert additions: volunteers and crew block door logistics, door donations extend T140, reception follows first venue contact, posters printed 3 weeks out', () => {
  const T = dec.anchors.T;
  assert.ok(get(dec, 'T088').blockedBy.includes('T088v'), 'door volunteers block T088');
  assert.equal(get(dec, 'T088v').due, addDays(T, -14));
  assert.equal(get(dec, 'T088c').due, addDays(T, -14));
  for (const k of ['T088v', 'T088c']) assert.deepEqual(get(dec, k).blockedBy, ['T085'], k);
  assert.ok(get(dec, 'T140').blockedBy.includes('T140a'), 'T140 is linked to the donation plan');
  assert.equal(get(dec, 'T140a').role, 'fundraising');
  assert.equal(get(dec, 'T080r').due, get(dec, 'T080').due, 'same timing as the first venue contact');
  assert.deepEqual(get(dec, 'T080r').blockedBy, ['T080']);
  assert.equal(get(dec, 'T121pr').due, addDays(T, -21), 'print about 3 weeks before the concert');
  assert.deepEqual(get(dec, 'T121pr').blockedBy, ['T121']);
  assert.equal(get(dec, 'T121pr').owner.name, 'Wenqi Li');
  assert.equal(get(dec, 'T121pr').skill, 'jho-concert-poster');
});

test('leadership decision 2026-11-29: no real role is unnamed, so the only unassigned tasks are lc, bowings and copyEditor (intent: group and external roles are not Asana assignees)', () => {
  assert.equal(dec.counts.needsOwner, 0);
  assert.deepEqual(dec.needsOwner, []);
  for (const [role, cfg] of Object.entries(owners.roles)) if (!cfg.followsRole) assert.ok(cfg.name, `${role} has a name`);
  const unassignedRoles = [...new Set(dec.tasks.filter((t) => dec.unassigned.some((u) => u.key === t.key)).map((t) => t.role))].sort();
  assert.deepEqual(unassignedRoles, ['bowings', 'copyEditor', 'lc']);
  assert.deepEqual(dec.unassigned.map((u) => u.key).sort(), ['T014', 'T021', 'T108', 'T111', 'T112']);
  assert.equal(dec.counts.unassigned, 5);
  assert.equal(dec.counts.unassigned, dec.unassigned.length);
  for (const k of ['T088c', 'T088v', 'T140a']) assert.equal(get(dec, k).owner.name, 'Wenqi Li', `${k} defaults to Wenqi`);
  for (const k of ['T100', 'T101']) assert.equal(get(dec, k).owner.name, 'Libby', `${k} program notes`);
});

test('a null owner (synthetic: a role with no name yet) is unassigned, listed under Needs an owner, and never printed as the word null', () => {
  // No real role is unnamed any more, so the null-owner path is exercised with a synthetic owners.json override.
  const synth = { ...owners, roles: { ...owners.roles, volunteerCoordinator: { ...owners.roles.volunteerCoordinator, name: null }, fundraising: { ...owners.roles.fundraising, name: null } } };
  const p = plan(cycle('2026-12-09', { soloists: SOLO }), { owners: synth });
  assert.deepEqual(p.needsOwner.map((t) => t.key).sort(), ['T088c', 'T088v', 'T140a']);
  for (const k of ['T088c', 'T088v', 'T140a']) assert.ok(p.unassigned.some((u) => u.key === k && u.reason === 'no owner named yet'), k);
  assert.equal(p.counts.needsOwner, 3);
  assert.equal(p.unassigned.filter((u) => u.owner).some((u) => u.key === 'T088v'), false, 'needs-owner items are not listed as external');
  const md = renderMarkdown(p);
  assert.match(md, /## Needs an owner[\s\S]*T088v[\s\S]*## Unassigned \/ unknown owners/);
  assert.match(md, /NEEDS AN OWNER \(role volunteerCoordinator\)/);
  assert.match(md, /A012 .* \[fundraising\]/, 'annual items with no owner show their role');
  assert.doesNotMatch(md, /\bnull\b/);
});

test('personnel gap fills: T045 check-in waits for strings, winds and percussion/keys; T044b has the same date and blockers as T044', () => {
  assert.deepEqual([...get(dec, 'T045').blockedBy].sort(), ['T043', 'T044', 'T044b']);
  assert.equal(get(dec, 'T044b').due, get(dec, 'T044').due);
  assert.deepEqual(get(dec, 'T044b').blockedBy, get(dec, 'T044').blockedBy);
});

test('program notes: the notes writer (Libby, leadership decision 2026-11-29) gates the conductor send: the send waits for the written-notes check, and the program-book owner is Libby with Vivi copy-editing', () => {
  // Intent: the conductor cannot send notes that the programNotes writer has not finished. T101 is the completion check.
  const writer = get(dec, 'T100');
  const check = get(dec, 'T101');
  const send = get(dec, 'T102');
  assert.equal(writer.owner.name, 'Libby');
  assert.equal(check.owner.name, 'Libby');
  assert.match(writer.title, /^Write the .* program notes/, 'the writer writes the notes');
  assert.match(check.title, /written/, 'the completion check is about the notes being written');
  assert.equal(send.owner.name, 'Alex Wen', 'the conductor sends');
  assert.ok(send.blockedBy.includes(check.key), 'the send is gated by the completion check');
  const gates = ancestors(dec, 'T102').map((t) => t.key);
  assert.ok(gates.includes('T100') && gates.includes('T101'), 'the writer work is an ancestor of the send');
  assert.ok(check.due <= send.due, 'the completion check is due before the send');
  assert.equal(get(dec, 'T109').owner.name, 'Libby');
  assert.equal(owners.roles.programBook.alsoAssists, 'Vivi');
});

test('skeleton infers Wenqi for July and Alex otherwise, and marks them unconfirmed', () => {
  assert.equal(createSkeleton('2026-07-05').conductor.name, 'Wenqi Li');
  assert.equal(createSkeleton('2026-12-09').conductor.name, 'Alex Wen');
  assert.ok(createSkeleton('2026-12-09')._unconfirmed.includes('conductor'));
  const p = plan({ ...createSkeleton('2026-12-09') });
  assert.equal(p.owners.conductor.default, true, 'unconfirmed conductor stays flagged as an assumption');
});

test('loaders return the shipped files', async () => {
  assert.equal((await loadTemplate()).tasks.length, template.tasks.length);
  assert.ok((await loadOwners()).roles.coordinator);
  assert.ok((await loadAnnual()).tasks.length);
});

test('rehearsal.sectionalsIndex marks the sectionals rehearsal when no kind is set (and only then)', () => {
  const c = cycle('2026-12-09'); c.rehearsals.forEach((r) => { if (r.kind === 'sectionals') r.kind = 'regular'; });
  c.rehearsal.sectionalsIndex = 3;
  const p = plan(c);
  assert.equal(p.calendar.find((r) => r.kind === 'sectionals').iso, '2026-10-27');
  assert.equal(p.anchors.Rs, '2026-10-27');
  assert.equal(get(p, 'T061').due, '2026-10-14');
  const c2 = cycle('2026-12-09'); c2.rehearsal.sectionalsIndex = 3; // explicit kind (#4, 11/3) wins
  assert.equal(plan(c2).anchors.Rs, '2026-11-03');
  const c3 = cycle('2026-12-09'); c3.rehearsal.sectionalsIndex = 8; c3.rehearsals.forEach((r) => { if (r.kind === 'sectionals') r.kind = 'regular'; });
  assert.throws(() => plan(c3), /dress rehearsal/);
  const c4 = cycle('2026-12-09'); c4.rehearsal.sectionalsIndex = 9; c4.rehearsals.forEach((r) => { if (r.kind === 'sectionals') r.kind = 'regular'; });
  assert.throws(() => plan(c4), /only 8 rehearsals/);
});

test('computed interest-form dates are written into cycle.json when empty and never overwrite user values', () => {
  const c = cycle('2026-12-09');
  const p = plan(c);
  const f = fillComputed(c, p);
  assert.equal(f.interestForm.sendIso, '2026-08-12');
  assert.equal(f.interestForm.deadlineIso, '2026-08-19', 'deadline = send + 7 days');
  assert.equal(f.variant, 'standard');
  const u = cycle('2026-12-09', { interestForm: { sendIso: '2026-08-05', deadlineIso: '' } });
  const fu = fillComputed(u, plan(u));
  assert.equal(fu.interestForm.sendIso, '2026-08-05');
  assert.equal(fu.interestForm.deadlineIso, '2026-08-12');
});

test('--confirm: refused while _unconfirmed or plan.unknown has entries; stores a sha256; stale cycle.json refused', () => {
  const c = cycle('2026-12-09');
  const text = JSON.stringify(c);
  const p = { ...plan(c), cycleSha256: sha256(text) };
  assert.ok(p.unknown.length > 0, 'fixture has unknowns (rehearsal time)');
  assert.throws(() => confirmPlan(p, c, text), /unconfirmed[\s\S]*plan unknown/);
  const ok = confirmPlan(p, c, text, { allowUnconfirmed: true });
  assert.equal(ok.confirmed.sha256, planHash(p));
  assert.ok(ok.confirmed.allowedUnconfirmed.length);
  const c2 = { ...c, _unconfirmed: ['conductor'], rehearsal: { ...c.rehearsal, time: '7 PM' } };
  const clean = { ...plan(c2), unknown: [], cycleSha256: sha256(JSON.stringify(c2)) };
  assert.throws(() => confirmPlan(clean, c2, JSON.stringify(c2)), /cycle.json _unconfirmed: conductor/);
  assert.throws(() => confirmPlan(p, c, text + ' '), /cycle.json changed/);
  const c3 = { ...c2, _unconfirmed: [] };
  assert.ok(confirmPlan({ ...clean, cycleSha256: sha256(JSON.stringify(c3)) }, c3, JSON.stringify(c3)).confirmed.sha256);
  assert.deepEqual(unconfirmedItems({ _unconfirmed: ['a'] }, { unknown: ['b'] }), ['cycle.json _unconfirmed: a', 'plan unknown: b']);
});

test('the hash changes when any task is edited after confirm, and ignores the confirmed field itself', () => {
  const p = plan(cycle('2026-12-09'));
  const h = planHash(p);
  assert.equal(planHash({ ...p, confirmed: { at: 'x', sha256: h } }), h);
  const q = structuredClone(p); q.tasks[3].due = '2030-01-01';
  assert.notEqual(planHash(q), h);
});

test('path confinement: only <root>/pr style roots, symlinks resolved, no stray mkdir, no symlink overwrite', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'cc-'));
  const pr = path.join(root, 'pr'); mkdirSync(pr);
  const roots = [pr];
  assert.ok((await confine(path.join(pr, '20261209_Concert', 'cycle.json'), { roots })).endsWith('cycle.json'));
  await assert.rejects(() => confine(path.join(root, 'elsewhere.json'), { roots }), /must be inside/);
  await assert.rejects(() => confine(path.join(pr, '..', 'x.json'), { roots }), /must be inside/);
  const evil = path.join(root, 'evil'); mkdirSync(evil);
  symlinkSync(evil, path.join(pr, '20270101_Concert'));
  await assert.rejects(() => confine(path.join(pr, '20270101_Concert', 'cycle.json'), { roots }), /must be inside/, 'symlinked folder escaping pr');
  const good = await ensureConcertDir(path.join(pr, '20261209_Concert'), { roots });
  assert.ok(good.endsWith('20261209_Concert'));
  await assert.rejects(() => ensureConcertDir(path.join(pr, '2026129_Concert'), { roots }), /typo/);
  await assert.rejects(() => ensureConcertDir(path.join(pr, 'oops', '20261209_Concert'), { roots }), /typo/);
  const f = path.join(good, 'cycle-plan.json');
  await safeWrite(f, '{}');
  const target = path.join(root, 'victim.txt'); writeFileSync(target, 'keep');
  const l = path.join(good, 'cycle-plan.md'); symlinkSync(target, l);
  await assert.rejects(() => safeWrite(l, 'overwrite'), /symlink/);
});
