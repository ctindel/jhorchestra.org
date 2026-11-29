import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildPlan, createSkeleton, ancestors, renderMarkdown, PlanError, loadTemplate, loadOwners, loadAnnual, fillComputed, confirmPlan, unconfirmedItems } from './plan.mjs';
import { confine, ensureConcertDir, safeWrite, planHash, sha256 } from './safe.mjs';
import { addDays, weekdayName } from './dates.mjs';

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
  assert.deepEqual(get(noSolo, 'T121').blockedBy.sort(), ['T014', 'T083', 'T085']);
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
  assert.deepEqual(get(dec, 'T065[1]').blockedBy.sort(), ['T048', 'T060']);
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

test('no VY / Victoria as owner, assignee, title or note anywhere;', () => {
  for (const p of [dec, noSolo, july]) assert.doesNotMatch(JSON.stringify(p), /\bVY\b|Victoria/i);
  assert.doesNotMatch(readFileSync(new URL('./template.json', import.meta.url), 'utf8') + readFileSync(new URL('./owners.json', import.meta.url), 'utf8'), /\bVY\b|Victoria/i);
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

test('owners.json holds names only; emails come from an optional local map; external roles are unassignable', () => {
  assert.doesNotMatch(readFileSync(new URL('./owners.json', import.meta.url), 'utf8'), /@/);
  assert.ok(dec.ownersNeedingEmail.includes('Alice Petre'));
  const withLocal = plan(cycle('2026-12-09'), { owners: { ...owners, localEmails: { 'Alice Petre': 'alice@example.com' } } });
  assert.equal(get(withLocal, 'T126').owner.email, 'alice@example.com');
  assert.equal(get(dec, 'T126').owner.email, null);
  assert.ok(dec.unassigned.some((u) => u.key === 'T021'));
  assert.ok(dec.unassigned.some((u) => u.key === 'T014'));
});

test('Wenqi July pops: Wenqi conducts and sends; no dress, sectionals or program book; outdoor tasks appear', () => {
  assert.equal(july.variant, 'summer');
  assert.equal(get(july, 'T034').owner.name, 'Wenqi Li');
  assert.equal(get(july, 'T071').owner.name, 'Wenqi Li');
  assert.equal(get(july, 'T016').owner.name, 'Alice Petre', 'summer librarian default');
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
  assert.equal(t.owner.name, 'Chad Tindel', 'venue role');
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

test('Squarespace annual items: card update (one-time) precedes the annual bill; both owned by website; not in the concert project', () => {
  const a = (id) => dec.annual.find((x) => x.id === id);
  assert.equal(a('A010').owner, 'Chad Tindel');
  assert.equal(a('A011').owner, 'Chad Tindel');
  assert.deepEqual(a('A011').blockedBy, ['A010']);
  assert.match(a('A010').notes, /one-time/i, 'one-time recorded in notes: the schema has no flag');
  assert.match(a('A011').when, /annual/i);
  assert.match(a('A011').when, /TBD/, 'renewal date left to the config until known');
  assert.match(renderMarkdown(dec), /A011 .* after A010/);
  assert.ok(!dec.tasks.some((t) => /Squarespace bill|replacement debit card/.test(t.title)));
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

test('task and annual counts after adding T089 (dress only) and A010/A011', () => {
  assert.equal(template.tasks.length, 99);
  assert.equal(annual.tasks.length, 15);
  assert.equal(dec.counts.tasks, 108);
  assert.equal(noSolo.counts.tasks, 104);
  assert.equal(july.counts.tasks, 73);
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
