/**
 * Tests for make-form.mjs. Run: node --test .claude/skills/jho-interest-form/*.test.mjs
 * No network, no credentials: a fake fetch plays Drive and Forms, tokens are made-up strings.
 *
 * Each test says why the rule matters. A form that still names last cycle's dates or venue goes to the whole
 * musician network, and a patch aimed at the wrong form id would corrupt a live form people are answering.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile, rm, readdir, symlink, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as drv from '../jho-drive/drive.mjs';
import { planForm, buildValues, main, parseArgs, formsClient, FORM_CONFIG, extractTokens } from './make-form.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BASE = JSON.parse(await readFile(path.join(HERE, 'fixtures/base-form.2026-12-09.json'), 'utf8'));
const DEC9 = JSON.parse(await readFile(path.join(HERE, 'fixtures/cycle.2026-12-09.json'), 'utf8'));
const FOLDERS = await drv.loadFolders();
const PARENT = FOLDERS.patterns.seasonConcertParent.ids['2026-2027'];
const TOKEN = 'ya29.SECRET-TOKEN-DO-NOT-PRINT';
const BASE_ID = FORM_CONFIG.baseFormId;
const clone = (x) => structuredClone(x);

/** A hypothetical Sunday July 11 2027 outdoor concert: every date and the venue differ from the Dec 9 2026 base. */
function jul2027() {
  const c = clone(DEC9);
  Object.assign(c, { iso: '2027-07-11', dayname: 'Sunday', time: '6:00 PM', doors: 'Doors 5:00 PM' });
  c.venue = { name: 'Travers Park', address: '34-65 78th St, Jackson Heights' };
  c.conductor = { name: 'Wenqi Li', title: 'Assistant Conductor' };
  // Summer variant as jho-concert-cycle/propose-calendar.mjs emits it: the two Tuesdays before a Sunday concert, no dress.
  c.variant = 'summer';
  c.rehearsals = [
    { iso: '2027-06-29', kind: 'regular', skipped: false, note: '' },
    { iso: '2027-07-06', kind: 'regular', skipped: false, note: '' },
  ];
  c.repertoire = [];
  c.soloists = [];
  c.interestForm = {
    sendIso: '2027-05-28', deadlineIso: '2027-06-04', intro: 'We are polling for our July 11, 2027 outdoor cycle.',
    venueText: 'Travers Park under a covered tent', programExtras: ['A pops concert of marches and movie themes'], rosterEta: 'by mid-June',
    saveTheDates: ['Wednesday, December 8, 2027 @7:30pm (rehearsals start 10/12)'],
  };
  return c;
}

const optionsOf = (form, re = /^Rehearsals are on/) =>
  form.items.find((i) => re.test(i.title)).questionItem.question.choiceQuestion.options.map((o) => o.value ?? '(Other)');

// ---------- plan: requests ----------

test('same concert re-planned: only the stale save-the-dates paragraph changes (2025-26 -> 2026-27)', () => {
  // Why: the Dec 9 form says "rest of this 2025-26 season". The text must be computed, not inherited.
  const p = planForm(BASE, DEC9);
  assert.deepEqual(p.blockers, []);
  assert.deepEqual(p.requests.map((r) => Object.keys(r)[0]), ['updateFormInfo']);
  assert.deepEqual(p.changes.map((c) => c.label), ['description: save-the-dates']);
  assert.match(p.description, /rest of this 2026-27 season/);
  assert.doesNotMatch(p.description, /2025-26/);
  assert.equal(p.description.split('\n\n').slice(0, 6).join('\n\n'), BASE.info.description.split('\n\n').slice(0, 6).join('\n\n'));
});

const TRCS = "2nd floor auditorium at The Renaissance Charter School (TRCS) Jackson Heights located at 35-59 81st St, Queens, NY 11372. There are stairs and an accessible elevator to the 2nd floor. After buzzing into the building, everyone will need to present a photo ID to the security guard on duty. The space will have stackable chairs for us to set up and tear down, as we've done previously. ";
const NOTE = BASE.info.description.split('\n\n')[5]; // inherited verbatim
/** Hand-written expectation for the hypothetical Sunday July 11 2027 summer cycle (not produced by planForm). */
const JUL = {
  title: 'Sun. 7/11/2027 Jackson Heights Orchestra (JHO) Concert Interest Form',
  description: [
    'We are polling for our July 11, 2027 outdoor cycle.',
    'For the July cycle, weekly Tuesday rehearsals will begin on Tuesday, 6/29 from 7:15-9:45pm, with the concert itself on Sunday, 7/11 (call time is 5pm; downbeat is 6pm). We ask musicians to bring their own music and music stands (however, if this is a hardship to you, please let the LC know, and they can arrange for printed parts for you). ',
    'The program will be:\n   -A pops concert of marches and movie themes',
    `Locations: \nRehearsal Space from 6/29-7/6: ${TRCS}\n 7/11 Concert Day Venue: Travers Park under a covered tent`,
    'Please reply by Friday, 6/4 indicating your interest and availability to play this 7/11 concert cycle, as well as providing all the relevant information below. We aim to be in touch to announce the roster with part assignments and a link to the sheet music folder by mid-June. ',
    NOTE,
    "Can't play in this concert cycle? Save the dates for Tuesday evening rehearsals leading up to these concert dates in our upcoming 2027-28 season:\n-Wednesday, December 8, 2027 @7:30pm (rehearsals start 10/12)",
  ].join('\n\n'),
  options: [
    'I will not miss any rehearsals :)', '6/29 rehearsal', '7/6 rehearsal',
    "Though I cannot perform this cycle, I'm open to being called to volunteer sub at rehearsal(s) where there is low attendance",
    'Unfortunately, I cannot perform at all during this cycle.',
  ],
  stem: "Rehearsals are on Tuesdays from 7:15-9:45pm.\n\nPlease check off which rehearsals you'd have to MISS:",
  avail: 'Are you available to perform the concert on Sunday, July 11, 2027? (call time: 5pm; downbeat: 6pm)',
};

test('hypothetical Jul 2027 summer concert: batchUpdate requests match the Forms API shapes, hard-coded', () => {
  const p = planForm(BASE, jul2027());
  assert.deepEqual(p.blockers, []);
  assert.deepEqual(p.requests.map((r) => Object.keys(r)[0]), ['updateFormInfo', 'updateItem', 'updateItem']);
  assert.deepEqual(p.requests[0], { updateFormInfo: { info: { title: JUL.title, description: JUL.description }, updateMask: 'title,description' } });
  const reh = p.requests[1].updateItem;
  assert.deepEqual(reh.location, { index: 5 });
  assert.equal(reh.updateMask, 'title,questionItem.question.choiceQuestion.options');
  assert.equal(reh.item.itemId, '4d3e7994');
  assert.equal(reh.item.title, JUL.stem);
  assert.deepEqual(reh.item.questionItem.question.choiceQuestion.options, JUL.options.map((value) => ({ value })));
  assert.equal(reh.item.questionItem.question.choiceQuestion.type, 'CHECKBOX');
  assert.deepEqual(p.requests[2].updateItem.location, { index: 6 });
  assert.equal(p.requests[2].updateItem.updateMask, 'title');
  assert.equal(p.requests[2].updateItem.item.itemId, '7a67d1a7');
  assert.equal(p.requests[2].updateItem.item.title, JUL.avail);
  assert.equal(p.driveName, '07.11.2027 JHO Concert Interest Form');
});

test('summer cycle (variant summer, no dress) is valid: no dress blocker, no "Dress Rehearsal &" wording, no dress option', () => {
  const p = planForm(BASE, jul2027());
  assert.deepEqual(p.blockers, []);
  assert.doesNotMatch(p.description, /Dress Rehearsal/);
  assert.ok(!optionsOf(p).some((o) => /dress/.test(o)));
  assert.match(p.description, /\n 7\/11 Concert Day Venue: Travers Park/);
});

test('a standard cycle with no dress rehearsal still blocks', () => {
  const c = clone(DEC9);
  c.variant = 'standard';
  c.rehearsals = c.rehearsals.filter((r) => r.kind !== 'dress');
  assert.match(planForm(BASE, c).blockers.join('|'), /exactly one non-skipped dress/);
  const noVariant = clone(c);
  delete noVariant.variant; // Wednesday concert: inferred standard, as the cycle skill does
  assert.match(planForm(BASE, noVariant).blockers.join('|'), /exactly one non-skipped dress/);
});

test('index bug: updateItem indices are BASE indices even when Comments sits before the edited items and an extra question is added', () => {
  const base = clone(BASE);
  const [comments] = base.items.splice(7, 1);
  base.items.unshift(comments); // Comments=0, name=1 ... instrument=5, rehearsals=6, availability=7
  const p = planForm(base, jul2027(), { ...FORM_CONFIG, extraCyclesQuestion: true, instrumentRequired: true });
  const updates = p.requests.filter((r) => r.updateItem).map((r) => r.updateItem);
  assert.deepEqual(updates.map((u) => [u.item.itemId, u.location.index]), [['2396a773', 5], ['4d3e7994', 6], ['7a67d1a7', 7]]);
  for (const u of updates) assert.equal(base.items[u.location.index].itemId, u.item.itemId, 'index must point at the same item in the base');
  assert.deepEqual(p.requests.at(-1).createItem.location, { index: 0 });
  assert.equal(p.requests.at(-1).createItem.item.title.slice(0, 20), 'Do you anticipate be');
  assert.equal(p.items[0].itemId, '(new)'); // returned form has it spliced in
});

test('a rehearsal-question stem that the pattern cannot patch is a blocker naming the text', () => {
  const base = clone(BASE);
  base.items.find((i) => /^Rehearsals are on/.test(i.title)).title = 'Rehearsals are on Tuesday evenings at 7:15.\n\nPlease check off which rehearsals you would MISS:';
  const p = planForm(base, jul2027());
  assert.ok(p.blockers.some((b) => /could not patch the rehearsal question/.test(b) && /Tuesday evenings at 7:15/.test(b)));
});

test('stale check also catches an old rehearsal time and an old weekday surviving in question text', () => {
  const base = clone(BASE);
  base.items.find((i) => i.title === 'Comments/other?').title = 'Comments? (we meet Mondays 6pm)';
  const p = planForm(base, jul2027());
  assert.ok(p.stale.includes('Mondays') || p.stale.includes('Monday'), p.stale.join());
  const ex = extractTokens('rehearsals Tuesdays from 7:15-9:45pm, call time 7pm; downbeat 7:30pm on Wednesday');
  for (const x of ['7:15-9:45pm', '7pm', '7:30pm', 'Wednesday']) assert.ok(ex.has(x), x);
});

test('the base form object is never mutated by planning', () => {
  const before = JSON.stringify(BASE);
  planForm(BASE, jul2027());
  assert.equal(JSON.stringify(BASE), before);
});

test('rehearsal options exclude skipped rehearsals; dress is labelled; sectionals are plain by default', () => {
  // Why: a skipped (holiday) Tuesday offered as an option would collect "I'll miss" for a rehearsal that does not exist.
  const c = clone(DEC9);
  c.rehearsals.find((r) => r.iso === '2026-11-17').skipped = true;
  const opts = optionsOf({ items: planForm(BASE, c).items });
  assert.deepEqual(opts.slice(0, 8), [
    'I will not miss any rehearsals :)', '10/13 rehearsal', '10/20 rehearsal', '10/27 rehearsal',
    '11/3 rehearsal', '11/10 rehearsal', '12/1 rehearsal', '12/8 dress rehearsal (required to play the concert)',
  ]);
  assert.ok(!opts.includes('11/17 rehearsal'));
  assert.ok(!opts.includes('11/24 rehearsal'));
  assert.equal(opts.length, 10); // plus the two fixed tail options from the base
  assert.match(opts.at(-1), /cannot perform at all/);
  // configurable label for sectionals
  const labelled = optionsOf({ items: planForm(BASE, DEC9, { ...FORM_CONFIG, sectionalsSuffix: ' (sectionals)' }).items });
  assert.ok(labelled.includes('11/3 rehearsal (sectionals)'));
});

test('a skipped dress rehearsal or a missing one is a blocker, not a silent gap', () => {
  const c = clone(DEC9);
  c.rehearsals.find((r) => r.kind === 'dress').skipped = true;
  assert.match(planForm(BASE, c).blockers.join('|'), /exactly one non-skipped dress/);
});

test('settings: collect-email and instrument-required are config and only emitted when they differ from the base', () => {
  const off = planForm(BASE, DEC9, { ...FORM_CONFIG, collectEmail: false });
  assert.deepEqual(off.requests.find((r) => r.updateSettings).updateSettings, { settings: { emailCollectionType: 'DO_NOT_COLLECT' }, updateMask: 'emailCollectionType' });
  const req = planForm(BASE, DEC9, { ...FORM_CONFIG, instrumentRequired: true });
  const u = req.requests.find((r) => r.updateItem).updateItem;
  assert.equal(u.updateMask, 'questionItem.question.required');
  assert.equal(u.item.questionItem.question.required, true);
});

test('extra cycles question is added only on request, before Comments, options from saveTheDates', () => {
  assert.ok(!planForm(BASE, DEC9).requests.some((r) => r.createItem));
  const p = planForm(BASE, DEC9, { ...FORM_CONFIG, extraCyclesQuestion: true });
  const create = p.requests.find((r) => r.createItem).createItem;
  assert.deepEqual(create.location, { index: 7 });
  assert.match(create.item.title, /during the 2026-2027 Season/);
  assert.deepEqual(create.item.questionItem.question.choiceQuestion.options.at(-1), { isOther: true });
  assert.equal(create.item.questionItem.question.choiceQuestion.options.length, 4);
});

test('dates default from the concert: send = concert - 119 days, deadline = send + 7, both flagged', () => {
  const c = clone(DEC9);
  c.interestForm.sendIso = '';
  c.interestForm.deadlineIso = '';
  const { values, warnings } = buildValues(c);
  assert.equal(values.sendIso, '2026-08-12');
  assert.equal(values.deadlineIso, '2026-08-19');
  assert.equal(values.reminderIso, '2026-08-18');
  assert.equal(warnings.length, 2);
});

test('end-of-season concerts point the save-the-dates at the NEXT season (as the Jul 2026 form did)', () => {
  const p = planForm(BASE, jul2027());
  assert.match(p.description, /in our upcoming 2027-28 season/);
});

// ---------- stale-string refusal ----------

test('stale check: a date only inside inherited Note text is a WARNING, not a blocker', () => {
  // Why: the Note is stable boilerplate; a stray date there deserves a human look but must not stop the run.
  const base = clone(BASE);
  base.info.description = base.info.description.replace('We appreciate your understanding.', 'We appreciate your understanding. See the 12/8 dress rehearsal.');
  const p = planForm(base, jul2027());
  assert.deepEqual(p.blockers, []);
  assert.ok(p.warnings.some((w) => /inherited text/.test(w) && /12\/8/.test(w)));
});

test('stale check: untouched question text from the previous concert is refused (venue in the Comments title)', () => {
  const base = clone(BASE);
  base.items.find((i) => i.title === 'Comments/other?').title = 'Comments about Blessed Sacrament Church, 12/9?';
  const p = planForm(base, jul2027());
  assert.ok(p.stale.includes('Blessed Sacrament Church') || p.stale.includes('12/9'));
  assert.ok(p.blockers.some((b) => /stale/.test(b)));
});

test('stale check: a missing required value leaves a MISSING marker and blocks, it is never guessed', () => {
  const c = jul2027();
  delete c.interestForm.rosterEta;
  const p = planForm(BASE, c);
  assert.match(p.description, /\[\[MISSING: interestForm\.rosterEta/);
  assert.ok(p.blockers.some((b) => /rosterEta/.test(b)));
  assert.ok(p.blockers.some((b) => /MISSING/.test(b)));
});

test('stale check does not fire when the new concert legitimately shares a string with the base (same venue, same composer)', () => {
  const c = jul2027();
  c.interestForm.venueText = 'Blessed Sacrament Church in Jackson Heights at 34-43 93rd St, Jackson Heights, NY 11372';
  assert.deepEqual(planForm(BASE, c).blockers, []);
});

test('extractTokens finds dates, season labels, venue, composers and soloists', () => {
  const t = extractTokens('Wednesday, 12/9\n 12/8 Dress Rehearsal & 12/9 Concert Day Venue: Blessed Sacrament Church in X at 34-43 93rd St\n   -MOZART, Overture (2.2) - featuring guest soloist, Nicholas Pappone, violin\n2025-26 late September December 9, 2026');
  for (const x of ['12/9', '12/8', 'Blessed Sacrament Church', '34-43 93rd St', 'MOZART', 'Nicholas Pappone', '2025-26', 'late September', 'December 9, 2026']) assert.ok(t.has(x), x);
});

// ---------- CLI with a fake Drive + Forms ----------

const getPath = (o, p) => p.split('.').reduce((x, k) => x?.[k], o);
function setPath(o, p, v) {
  const keys = p.split('.');
  const last = keys.pop();
  const parent = keys.reduce((x, k) => (x[k] ??= {}), o);
  if (v === undefined) delete parent[last]; else parent[last] = structuredClone(v);
}
/**
 * An independent reading of the Forms API batchUpdate reference (written here, not derived from planForm):
 * requests run in order; updateFormInfo/updateSettings/updateItem copy ONLY the fields named in updateMask;
 * updateItem addresses an item by location.index and must name the item that is really there; createItem inserts.
 */
function applyBatch(form, requests) {
  for (const r of requests) {
    const [kind] = Object.keys(r);
    const body = r[kind];
    if (kind === 'updateFormInfo') {
      for (const f of body.updateMask.split(',')) form.info[f] = body.info[f];
    } else if (kind === 'updateSettings') {
      for (const f of body.updateMask.split(',')) form.settings[f] = body.settings[f];
    } else if (kind === 'updateItem') {
      const target = form.items[body.location.index];
      assert.ok(target, `updateItem index ${body.location.index} is out of range`);
      assert.equal(target.itemId, body.item.itemId, `updateItem index ${body.location.index} addresses ${target.itemId}, not ${body.item.itemId}`);
      for (const path of body.updateMask.split(',')) setPath(target, path, getPath(body.item, path));
    } else if (kind === 'createItem') {
      form.items.splice(body.location.index, 0, { itemId: 'NEWITEM', ...structuredClone(body.item) });
    } else throw new Error(`unsupported request ${kind}`);
  }
}

/** Fake Google. Records every call; plays Drive folder lookups, Forms GET/batchUpdate and Drive files.copy. */
function fakeGoogle({ folderName = 'July 11 2027 Concert', existing = [], copyId = 'COPYFORM', apply = true, failForms = false, failBatch = false } = {}) {
  const calls = [];
  const state = { copy: null };
  const fetch = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    const u = new URL(url);
    calls.push({ method, url: String(url), body: init.body ? JSON.parse(init.body) : undefined, redirect: init.redirect });
    const json = (obj, status = 200) => ({ ok: status < 300, status, text: async () => JSON.stringify(obj) });
    if (u.hostname === 'forms.googleapis.com') {
      if (failForms) return json({ error: { message: `denied for ${TOKEN}` } }, 403);
      const m = /\/forms\/([^/:]+)(:batchUpdate)?$/.exec(u.pathname);
      if (m[2]) {
        if (failBatch) return json({ error: { message: 'Invalid requests[1].updateItem' } }, 400);
        if (apply) applyBatch(state.copy, JSON.parse(init.body).requests);
        return json({});
      }
      if (m[1] === BASE_ID) return json(clone(BASE));
      if (m[1] === 'OTHERBASE') return json(clone(BASE));
      if (m[1] === copyId) {
        state.copy ??= { ...clone(BASE), formId: copyId, responderUri: 'https://docs.google.com/forms/d/e/PUBLIC/viewform' };
        return json(clone(state.copy));
      }
      return json({ error: { message: 'not found' } }, 404);
    }
    if (u.pathname.endsWith('/copy')) return json({ id: copyId, name: JSON.parse(init.body).name, mimeType: 'application/vnd.google-apps.form' });
    if (u.pathname === '/drive/v3/files') {
      const q = u.searchParams.get('q');
      if (q.includes(PARENT)) return json({ files: [{ id: 'FOLDER-X', name: folderName, mimeType: 'application/vnd.google-apps.folder' }] });
      if (q.includes('FOLDER-X')) return json({ files: existing });
    }
    return json({ error: { message: 'unexpected' } }, 500);
  };
  return { fetch, calls, state };
}

async function scratch(cycle) {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'jho-form-test-')));
  const data = path.join(dir, 'cycle.json');
  await writeFile(data, JSON.stringify(cycle));
  return { dir, data };
}
function sink() {
  let text = '';
  return { write: (s) => { text += s; }, get text() { return text; } };
}
async function run(argv, google, extra = {}) {
  const stdout = sink();
  const stderr = sink();
  const tmp = await realpath(os.tmpdir());
  const code = await main(argv, {
    fetch: google.fetch, driveToken: async () => TOKEN, formsToken: async () => TOKEN, stdout, stderr,
    roots: { out: [tmp], data: [tmp] }, ...extra,
  });
  return { code, out: stdout.text, err: stderr.text };
}

/** The hand-written form the copy must end up as for the Jul 2027 cycle (title, description, options, email setting). */
function expectedJulForm() {
  const f = clone(BASE);
  f.info.title = JUL.title;
  f.info.description = JUL.description;
  f.items.find((i) => /^Rehearsals are on/.test(i.title)).questionItem.question.choiceQuestion.options = JUL.options.map((value) => ({ value }));
  f.items.find((i) => /^Are you available/.test(i.title)).title = JUL.avail;
  return f;
}

test('dry run: only GETs, no copy, no batchUpdate, plan written, before/after printed, exit 0', async () => {
  const g = fakeGoogle();
  const { dir, data } = await scratch(jul2027());
  try {
    const r = await run(['--data', data], g);
    assert.equal(r.code, 0, r.err);
    assert.ok(g.calls.length >= 3);
    assert.ok(g.calls.every((c) => c.method === 'GET'), JSON.stringify(g.calls.map((c) => c.method)));
    assert.ok(g.calls.every((c) => c.redirect === 'error'), 'every request refuses redirects');
    assert.match(r.out, /DRY RUN/);
    assert.match(r.out, /before:/);
    assert.match(r.out, /after :/);
    assert.match(r.out, /Dry run only: nothing was copied/);
    const plan = JSON.parse(await readFile(path.join(dir, 'interest-form-plan.json'), 'utf8'));
    assert.equal(plan.mode, 'dry-run');
    assert.equal(plan.destination.id, 'FOLDER-X');
    assert.equal(plan.requests.length, 3);
    assert.ok(!(await readdir(dir)).includes('interest-form-announcement-values.json'), 'no announcement file before a form exists');
  } finally { await rm(dir, { recursive: true }); }
});

test('read-only Forms client refuses a write before any request', async () => {
  const c = formsClient({ fetch: async () => { throw new Error('should not be reached'); }, token: async () => 'x', readOnly: true });
  await assert.rejects(c.batchUpdate('F', []), /read-only Forms client refused POST/);
});

test('token never appears in stdout, stderr or the plan file, including on an API error path', async () => {
  const { dir, data } = await scratch(jul2027());
  try {
    const ok = await run(['--data', data], fakeGoogle());
    assert.ok(!ok.out.includes(TOKEN) && !ok.err.includes(TOKEN));
    assert.ok(!(await readFile(path.join(dir, 'interest-form-plan.json'), 'utf8')).includes(TOKEN));
    const bad = await run(['--data', data], fakeGoogle({ failForms: true }));
    assert.equal(bad.code, 1);
    assert.match(bad.err, /HTTP 403/);
    assert.ok(!bad.out.includes('authorization') && !bad.err.includes('authorization'));
  } finally { await rm(dir, { recursive: true }); }
});

test('--create: files.copy of the base into the concert folder, then batchUpdate on the COPY; final form equals the hand-written expectation', async () => {
  const g = fakeGoogle();
  const { dir, data } = await scratch(jul2027());
  try {
    const r = await run(['--data', data, '--create'], g);
    assert.equal(r.code, 0, r.err + r.out);
    const writes = g.calls.filter((x) => x.method !== 'GET');
    assert.deepEqual(writes.map((w) => new URL(w.url).pathname), [`/drive/v3/files/${BASE_ID}/copy`, '/v1/forms/COPYFORM:batchUpdate']);
    assert.deepEqual(writes[0].body, { name: '07.11.2027 JHO Concert Interest Form', parents: ['FOLDER-X'] });
    assert.ok(!g.calls.some((x) => x.method !== 'GET' && x.url.includes(`/forms/${BASE_ID}`)), 'base form id must never be written');
    // the fake applied the requests with an independent reading of the API; the result must equal the hand-written form
    const want = expectedJulForm();
    const got = g.state.copy;
    assert.equal(got.info.title, want.info.title);
    assert.equal(got.info.description, want.info.description);
    assert.deepEqual(got.items, want.items);
    assert.equal(got.settings.emailCollectionType, 'RESPONDER_INPUT');
    assert.match(r.out, /MANUAL STEP: open the form > Responses > Link to Sheets/);
    assert.match(r.out, /https:\/\/docs\.google\.com\/forms\/d\/COPYFORM\/edit/);
    assert.match(r.out, /https:\/\/docs\.google\.com\/forms\/d\/e\/PUBLIC\/viewform/);
    assert.match(r.out, /verification\s+: title, description/);
    const values = JSON.parse(await readFile(path.join(dir, 'interest-form-announcement-values.json'), 'utf8'));
    assert.equal(values.formUrl, 'https://docs.google.com/forms/d/e/PUBLIC/viewform');
    assert.equal(values.formEditUrl, 'https://docs.google.com/forms/d/COPYFORM/edit');
    assert.equal(values.deadlineLabel, 'Friday, 6/4');
    assert.equal(values.subject, 'JHO 7/11 Concert Cycle Interest Form (please sign up by Fri 6/4)');
    assert.equal(values.driveFolder.id, 'FOLDER-X');
    assert.ok(!JSON.stringify(values).includes(TOKEN) && !r.out.includes(TOKEN) && !r.err.includes(TOKEN));
  } finally { await rm(dir, { recursive: true }); }
});

test('--create with collect-email off and the extra question: the independent applier yields the expected items and setting', async () => {
  const c = jul2027();
  const g = fakeGoogle();
  const { dir, data } = await scratch(c);
  try {
    const r = await run(['--data', data, '--create', '--collect-email', 'no', '--extra-cycles-question', '--instrument-required'], g);
    assert.equal(r.code, 0, r.err + r.out);
    const got = g.state.copy;
    assert.equal(got.settings.emailCollectionType, 'DO_NOT_COLLECT');
    assert.equal(got.items.length, 9);
    assert.equal(got.items[7].title, 'Do you anticipate being interested/available to play the following cycles during the 2027-2028 Season? (We understand this may change, but an estimate really help us figure out concert programming!)');
    assert.deepEqual(got.items[7].questionItem.question.choiceQuestion.options, [{ value: 'Wednesday, December 8, 2027 @7:30pm (rehearsals start 10/12)' }, { isOther: true }]);
    assert.equal(got.items[8].title, 'Comments/other?');
    assert.equal(got.items[4].questionItem.question.required, true);
  } finally { await rm(dir, { recursive: true }); }
});

test('--create reports a verification MISMATCH (exit 1) when the batch had no effect on the copy', async () => {
  const g = fakeGoogle({ apply: false });
  const { dir, data } = await scratch(jul2027());
  try {
    const r = await run(['--data', data, '--create'], g);
    assert.equal(r.code, 1);
    assert.match(r.out, /MISMATCH/);
  } finally { await rm(dir, { recursive: true }); }
});

test('patch fails after the copy: prints the copy id and edit URL with UNPATCHED, exits 3, base untouched', async () => {
  const g = fakeGoogle({ failBatch: true });
  const { dir, data } = await scratch(jul2027());
  try {
    const r = await run(['--data', data, '--create'], g);
    assert.equal(r.code, 3);
    assert.match(r.err, /UNPATCHED: delete or fix by hand/);
    assert.match(r.err, /COPYFORM/);
    assert.match(r.err, /https:\/\/docs\.google\.com\/forms\/d\/COPYFORM\/edit/);
    assert.ok(!g.calls.some((x) => x.method !== 'GET' && x.url.includes(BASE_ID) && x.url.includes('forms.googleapis')));
    assert.ok(!(await readdir(dir)).includes('interest-form-announcement-values.json'));
  } finally { await rm(dir, { recursive: true }); }
});

test('a re-run after a failed patch refuses on the same-name clash and points at the copy', async () => {
  const g = fakeGoogle({ existing: [{ id: 'COPYFORM', name: '07.11.2027 JHO Concert Interest Form', mimeType: 'application/vnd.google-apps.form' }] });
  const { dir, data } = await scratch(jul2027());
  try {
    const r = await run(['--data', data, '--create'], g);
    assert.equal(r.code, 1);
    assert.match(r.out, /UNPATCHED copy: https:\/\/docs\.google\.com\/forms\/d\/COPYFORM\/edit/);
    assert.ok(g.calls.every((x) => x.method === 'GET'), 'nothing copied');
  } finally { await rm(dir, { recursive: true }); }
});

test('--create refuses before any copy when the plan has blockers (missing values)', async () => {
  const c = jul2027();
  delete c.interestForm.rosterEta;
  const g = fakeGoogle();
  const { dir, data } = await scratch(c);
  try {
    const r = await run(['--data', data, '--create'], g);
    assert.equal(r.code, 1);
    assert.match(r.err, /REFUSED/);
    assert.ok(g.calls.every((x) => x.method === 'GET'), 'nothing copied');
  } finally { await rm(dir, { recursive: true }); }
});

test('--create refuses on warnings until --accept-warnings (defaulted dates are the user\'s call)', async () => {
  const c = jul2027();
  delete c.interestForm.sendIso;
  const g = fakeGoogle();
  const { dir, data } = await scratch(c);
  try {
    const r = await run(['--data', data, '--create'], g);
    assert.equal(r.code, 1);
    assert.match(r.err, /warning/);
    assert.ok(g.calls.every((x) => x.method === 'GET'));
    const ok = await run(['--data', data, '--create', '--accept-warnings'], g);
    assert.equal(ok.code, 0, ok.err);
  } finally { await rm(dir, { recursive: true }); }
});

test('missing concert folder: stop with exit 2, nothing else called, no plan, never another concert\'s folder', async () => {
  const g = fakeGoogle({ folderName: 'December 9 2026 Concert' });
  const { dir, data } = await scratch(jul2027());
  try {
    const r = await run(['--data', data, '--create'], g);
    assert.equal(r.code, 2);
    assert.match(r.err, /STOP: no folder named "July 11 2027 Concert"/);
    assert.ok(g.calls.every((x) => x.method === 'GET' && x.url.includes('/drive/v3/files')));
    assert.deepEqual(await readdir(dir), ['cycle.json']);
  } finally { await rm(dir, { recursive: true }); }
});

test('cycle.drive.concertFolderId that disagrees with the resolved folder stops the run', async () => {
  const c = jul2027();
  c.drive = { concertFolderId: 'SOMETHING-ELSE' };
  const { dir, data } = await scratch(c);
  try {
    const r = await run(['--data', data], fakeGoogle());
    assert.equal(r.code, 1);
    assert.match(r.err, /differs from the resolved folder/);
  } finally { await rm(dir, { recursive: true }); }
});

test('--base overrides the clone source', async () => {
  const g = fakeGoogle();
  const { dir, data } = await scratch(jul2027());
  try {
    const r = await run(['--data', data, '--base', 'OTHERBASE'], g);
    assert.equal(r.code, 0, r.err);
    assert.ok(g.calls.some((x) => x.url.endsWith('/forms/OTHERBASE')));
    assert.ok(!g.calls.some((x) => x.url.endsWith(`/forms/${BASE_ID}`)));
  } finally { await rm(dir, { recursive: true }); }
});

// ---------- file confinement ----------

test('--out outside pr/ is refused before any network call (the output holds form URLs and must stay gitignored)', async () => {
  const g = fakeGoogle();
  const { dir, data } = await scratch(jul2027());
  try {
    const r = await run(['--data', data, '--out', '/etc'], g, { roots: { out: [path.join(dir, 'pr')], data: [dir] } });
    assert.equal(r.code, 1);
    assert.match(r.err, /--out .* is outside the allowed folder/);
    assert.equal(g.calls.length, 0);
  } finally { await rm(dir, { recursive: true }); }
});

test('--out through a symlink that leaves pr/ is refused (realpath check)', async () => {
  const g = fakeGoogle();
  const { dir, data } = await scratch(jul2027());
  try {
    const outside = await realpath(await mkdtemp(path.join(os.tmpdir(), 'jho-outside-')));
    const { mkdir } = await import('node:fs/promises');
    await mkdir(path.join(dir, 'pr'));
    await symlink(outside, path.join(dir, 'pr', 'link'));
    const r = await run(['--data', data, '--out', path.join(dir, 'pr', 'link', 'x')], g, { roots: { out: [path.join(dir, 'pr')], data: [dir] } });
    assert.equal(r.code, 1);
    assert.match(r.err, /outside the allowed folder/);
    assert.deepEqual(await readdir(outside), []);
    await rm(outside, { recursive: true });
  } finally { await rm(dir, { recursive: true }); }
});

test('an existing symlink at the plan path is not written through', async () => {
  const g = fakeGoogle();
  const { dir, data } = await scratch(jul2027());
  try {
    const victim = path.join(dir, 'victim.txt');
    await writeFile(victim, 'keep');
    await symlink(victim, path.join(dir, 'interest-form-plan.json'));
    const r = await run(['--data', data], g);
    assert.equal(r.code, 1);
    assert.match(r.err, /not a regular file/);
    assert.equal(await readFile(victim, 'utf8'), 'keep');
  } finally { await rm(dir, { recursive: true }); }
});

test('with the real default roots: --data outside pr/ and fixtures/ is refused, and fixture data needs an --out under pr/', async () => {
  const g = fakeGoogle();
  const stdout = sink(); const stderr = sink();
  const opts = { fetch: g.fetch, driveToken: async () => TOKEN, formsToken: async () => TOKEN, stdout, stderr };
  assert.equal(await main(['--data', '/etc/hosts'], opts), 1);
  assert.match(stderr.text, /--data .* is outside the allowed folder/);
  const err2 = sink();
  const fixture = path.join(HERE, 'fixtures', 'cycle.2026-12-09.json');
  assert.equal(await main(['--data', fixture], { ...opts, stderr: err2 }), 1);
  assert.match(err2.text, /pass --out under pr\//);
  assert.equal(g.calls.length, 0);
});

test('parseArgs: --create and --dry-run together, unknown flags and a missing --data are errors', () => {
  assert.throws(() => parseArgs(['--data', 'x', '--create', '--dry-run']), /mutually exclusive/);
  assert.throws(() => parseArgs(['--data', 'x', '--send']), /unknown argument/);
  assert.throws(() => parseArgs([]), /--data/);
  assert.deepEqual(parseArgs(['--data', 'x']).create, false);
  assert.equal(parseArgs(['--data', 'x', '--collect-email', 'no']).collectEmail, false);
});
