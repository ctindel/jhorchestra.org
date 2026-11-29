/**
 * Tests for jho-interest-form. Run: node --test .claude/skills/jho-interest-form/*.test.mjs
 * No network and no credentials: every Google call goes through a fake fetch, and tokens are fake strings.
 *
 * Why: the interest form is set up once per concert and respondents see it. The default is to CLONE the most recent
 * form (its settings, its bound script, its wording), then patch the copy's text. The copy must land in the concert
 * folder in one call, must not stay linked to the old response sheet, and gets a NEW empty sheet. --from-scratch
 * builds a form from the spec instead. The fake Google validates every request shape and mask, and never echoes the
 * plan back, so a wrong request fails the test the way the real API would refuse it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile, rm, readdir, symlink, realpath, mkdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as drv from '../jho-drive/drive.mjs';
import {
  planClone, planFromScratch, buildValues, main, parseArgs, formsClient, FORM_CONFIG, SPEC, SPEC_FILE, extractTokens, fill,
  verifyForm, isPublished, responderUrl, dryRunGuard, STATE_FILE, postCreateChecklist, PERSONNEL,
} from './make-form.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BASE = JSON.parse(await readFile(path.join(HERE, 'fixtures/base-form.2026-12-09.json'), 'utf8'));
const DEC9 = JSON.parse(await readFile(path.join(HERE, 'fixtures/cycle.2026-12-09.json'), 'utf8'));
const FOLDERS = await drv.loadFolders();
const PARENT = FOLDERS.patterns.seasonConcertParent.ids['2026-2027'];
const TOKEN = 'ya29.SECRET-TOKEN-DO-NOT-PRINT';
const SRC_ID = 'SRCFORM000001';
const COPY_ID = 'COPYFORM00001';
const FORM_ID = 'NEWFORM000001';
const FOLDER_ID = 'FOLDERX00001';
const ROOT_PARENT = 'MYDRIVE-ROOT';
const EXTRA_PARENT = 'OTHERPARENT1';
const SHEET_ID = 'NEWSHEET00001';
const OLD_SHEET = 'OLDSHEET00001';
const RESPONDER = 'https://docs.google.com/forms/d/e/PUBLIC/viewform';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const FORM_MIME = 'application/vnd.google-apps.form';
const ID_RE = /^[A-Za-z0-9_-]{10,}$/;
const DEC9_FOLDER = 'December 9 2026 Concert';
const DEC9_TITLE = 'Wed. 12/9/2026 Jackson Heights Orchestra (JHO) Concert Interest Form';
const DEC9_DRIVE = '12.09.2026 JHO Concert Interest Form';
const DEC9_SHEET = `${DEC9_TITLE} (Responses)`;
const clone = (x) => structuredClone(x);

const getPath = (o, p) => p.split('.').reduce((x, k) => x?.[k], o);
function setPath(o, p, v) {
  const keys = p.split('.');
  const last = keys.pop();
  const parent = keys.reduce((x, k) => (x[k] ??= {}), o);
  if (v === undefined) delete parent[last]; else parent[last] = structuredClone(v);
}
const ITEM_MASKS = ['title', 'questionItem.question.required', 'questionItem.question.choiceQuestion.options'];

/**
 * The batchUpdate shapes this skill sends, checked as the Forms API would check them: one kind per request, the mask
 * names the field written, no field outside the mask, an updateItem addresses the item really at that index. Applies
 * each request in order. Throws on anything the API would refuse (the fake turns that into a 400).
 */
function applyRequests(form, requests) {
  assert.ok(Array.isArray(requests), 'requests must be an array');
  requests.forEach((r, n) => {
    const keys = Object.keys(r);
    if (keys.length !== 1) throw new Error(`request ${n} must have exactly one kind, has ${keys.join(',')}`);
    const [kind] = keys;
    const body = r[kind];
    if (kind === 'updateFormInfo') {
      const masks = body.updateMask.split(',');
      if (masks.some((m) => !['title', 'description'].includes(m))) throw new Error(`updateFormInfo mask "${body.updateMask}" is not allowed`);
      if (Object.keys(body.info ?? {}).some((k) => !masks.includes(k))) throw new Error('updateFormInfo.info carries a field its mask does not name');
      for (const f of masks) form.info[f] = body.info[f];
    } else if (kind === 'updateSettings') {
      if (body.updateMask !== 'emailCollectionType') throw new Error(`updateSettings mask must be "emailCollectionType", got "${body.updateMask}"`);
      if (Object.keys(body.settings ?? {}).join(',') !== 'emailCollectionType') throw new Error('updateSettings.settings may carry only emailCollectionType');
      if (!['RESPONDER_INPUT', 'DO_NOT_COLLECT'].includes(body.settings.emailCollectionType)) throw new Error('bad emailCollectionType');
      form.settings.emailCollectionType = body.settings.emailCollectionType;
    } else if (kind === 'updateItem') {
      const idx = body.location?.index;
      const target = form.items[idx];
      if (!target) throw new Error(`updateItem index ${idx} is out of range`);
      if (target.itemId !== body.item?.itemId) throw new Error(`updateItem index ${idx} addresses ${target.itemId}, not ${body.item?.itemId}`);
      const masks = String(body.updateMask).split(',');
      if (masks.some((m) => !ITEM_MASKS.includes(m))) throw new Error(`updateItem mask "${body.updateMask}" is not allowed`);
      for (const p of masks) setPath(target, p, getPath(body.item, p));
    } else if (kind === 'createItem') {
      const idx = body.location?.index;
      if (!Number.isInteger(idx) || idx < 0 || idx > form.items.length) throw new Error(`createItem index ${idx} is out of range`);
      if (typeof body.item?.title !== 'string' || !body.item.title) throw new Error('createItem needs a title');
      const q = body.item.questionItem?.question;
      if (!q) throw new Error('createItem needs questionItem.question');
      if (q.required !== undefined && typeof q.required !== 'boolean') throw new Error('question.required must be a boolean');
      const types = ['textQuestion', 'choiceQuestion'].filter((k) => k in q);
      if (types.length !== 1) throw new Error('a question is exactly one of textQuestion or choiceQuestion');
      if (q.choiceQuestion && (!['CHECKBOX', 'RADIO'].includes(q.choiceQuestion.type) || !Array.isArray(q.choiceQuestion.options) || !q.choiceQuestion.options.length)) {
        throw new Error('a choice question needs type CHECKBOX or RADIO and options');
      }
      form.items.splice(idx, 0, { itemId: `ITEM${form.items.length}`, ...structuredClone(body.item) });
    } else throw new Error(`unsupported request ${kind}`);
  });
}

const questionsOf = (plan) => plan.items.map((it) => ({
  title: it.title,
  required: !!it.questionItem.question.required,
  options: (it.questionItem.question.choiceQuestion?.options ?? []).map((o) => o.value ?? '(Other)'),
}));
const optionsOf = (form, re = /^Rehearsals are on/) =>
  form.items.find((i) => re.test(i.title)).questionItem.question.choiceQuestion.options.map((o) => o.value ?? '(Other)');


// ---------- the clone planner (restored from be9491c) ----------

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

// ---------- plan: requests ----------

test('same concert re-planned: only the stale save-the-dates paragraph changes (2025-26 -> 2026-27)', () => {
  // Why: the Dec 9 form says "rest of this 2025-26 season". The text must be computed, not inherited.
  const p = planClone(BASE, DEC9);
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
  const p = planClone(BASE, jul2027());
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
  const p = planClone(BASE, jul2027());
  assert.deepEqual(p.blockers, []);
  assert.doesNotMatch(p.description, /Dress Rehearsal/);
  assert.ok(!optionsOf(p).some((o) => /dress/.test(o)));
  assert.match(p.description, /\n 7\/11 Concert Day Venue: Travers Park/);
});

test('a standard cycle with no dress rehearsal still blocks', () => {
  const c = clone(DEC9);
  c.variant = 'standard';
  c.rehearsals = c.rehearsals.filter((r) => r.kind !== 'dress');
  assert.match(planClone(BASE, c).blockers.join('|'), /exactly one non-skipped dress/);
  const noVariant = clone(c);
  delete noVariant.variant; // Wednesday concert: inferred standard, as the cycle skill does
  assert.match(planClone(BASE, noVariant).blockers.join('|'), /exactly one non-skipped dress/);
});

test('index bug: updateItem indices are BASE indices even when Comments sits before the edited items and an extra question is added', () => {
  const base = clone(BASE);
  const [comments] = base.items.splice(7, 1);
  base.items.unshift(comments); // Comments=0, name=1 ... instrument=5, rehearsals=6, availability=7
  const p = planClone(base, jul2027(), { ...FORM_CONFIG, extraCyclesQuestion: true, instrumentRequired: true });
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
  const p = planClone(base, jul2027());
  assert.ok(p.blockers.some((b) => /could not patch the rehearsal question/.test(b) && /Tuesday evenings at 7:15/.test(b)));
});

test('stale check also catches an old rehearsal time and an old weekday surviving in question text', () => {
  const base = clone(BASE);
  base.items.find((i) => i.title === 'Comments/other?').title = 'Comments? (we meet Mondays 6pm)';
  const p = planClone(base, jul2027());
  assert.ok(p.stale.includes('Mondays') || p.stale.includes('Monday'), p.stale.join());
  const ex = extractTokens('rehearsals Tuesdays from 7:15-9:45pm, call time 7pm; downbeat 7:30pm on Wednesday');
  for (const x of ['7:15-9:45pm', '7pm', '7:30pm', 'Wednesday']) assert.ok(ex.has(x), x);
});

test('the base form object is never mutated by planning', () => {
  const before = JSON.stringify(BASE);
  planClone(BASE, jul2027());
  assert.equal(JSON.stringify(BASE), before);
});

test('rehearsal options exclude skipped rehearsals; dress is labelled; sectionals are plain by default', () => {
  // Why: a skipped (holiday) Tuesday offered as an option would collect "I'll miss" for a rehearsal that does not exist.
  const c = clone(DEC9);
  c.rehearsals.find((r) => r.iso === '2026-11-17').skipped = true;
  const opts = optionsOf({ items: planClone(BASE, c).items });
  assert.deepEqual(opts.slice(0, 8), [
    'I will not miss any rehearsals :)', '10/13 rehearsal', '10/20 rehearsal', '10/27 rehearsal',
    '11/3 rehearsal', '11/10 rehearsal', '12/1 rehearsal', '12/8 dress rehearsal (required to play the concert)',
  ]);
  assert.ok(!opts.includes('11/17 rehearsal'));
  assert.ok(!opts.includes('11/24 rehearsal'));
  assert.equal(opts.length, 10); // plus the two fixed tail options from the base
  assert.match(opts.at(-1), /cannot perform at all/);
  // configurable label for sectionals
  const labelled = optionsOf({ items: planClone(BASE, DEC9, { ...FORM_CONFIG, sectionalsSuffix: ' (sectionals)' }).items });
  assert.ok(labelled.includes('11/3 rehearsal (sectionals)'));
});

test('a skipped dress rehearsal or a missing one is a blocker, not a silent gap', () => {
  const c = clone(DEC9);
  c.rehearsals.find((r) => r.kind === 'dress').skipped = true;
  assert.match(planClone(BASE, c).blockers.join('|'), /exactly one non-skipped dress/);
});

test('settings: collect-email and instrument-required are config and only emitted when they differ from the base', () => {
  const off = planClone(BASE, DEC9, { ...FORM_CONFIG, collectEmail: false });
  assert.deepEqual(off.requests.find((r) => r.updateSettings).updateSettings, { settings: { emailCollectionType: 'DO_NOT_COLLECT' }, updateMask: 'emailCollectionType' });
  const req = planClone(BASE, DEC9, { ...FORM_CONFIG, instrumentRequired: true });
  const u = req.requests.find((r) => r.updateItem).updateItem;
  assert.equal(u.updateMask, 'questionItem.question.required');
  assert.equal(u.item.questionItem.question.required, true);
});

test('extra cycles question is added only on request, before Comments, options from saveTheDates', () => {
  assert.ok(!planClone(BASE, DEC9).requests.some((r) => r.createItem));
  const p = planClone(BASE, DEC9, { ...FORM_CONFIG, extraCyclesQuestion: true });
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
  const p = planClone(BASE, jul2027());
  assert.match(p.description, /in our upcoming 2027-28 season/);
});

// ---------- stale-string refusal ----------

test('stale check: a date only inside inherited Note text is a WARNING, not a blocker', () => {
  // Why: the Note is stable boilerplate; a stray date there deserves a human look but must not stop the run.
  const base = clone(BASE);
  base.info.description = base.info.description.replace('We appreciate your understanding.', 'We appreciate your understanding. See the 12/8 dress rehearsal.');
  const p = planClone(base, jul2027());
  assert.deepEqual(p.blockers, []);
  assert.ok(p.warnings.some((w) => /inherited text/.test(w) && /12\/8/.test(w)));
});

test('stale check: untouched question text from the previous concert is refused (venue in the Comments title)', () => {
  const base = clone(BASE);
  base.items.find((i) => i.title === 'Comments/other?').title = 'Comments about Blessed Sacrament Church, 12/9?';
  const p = planClone(base, jul2027());
  assert.ok(p.stale.includes('Blessed Sacrament Church') || p.stale.includes('12/9'));
  assert.ok(p.blockers.some((b) => /stale/.test(b)));
});

test('stale check: a missing required value leaves a MISSING marker and blocks, it is never guessed', () => {
  const c = jul2027();
  delete c.interestForm.rosterEta;
  const p = planClone(BASE, c);
  assert.match(p.description, /\[\[MISSING: interestForm\.rosterEta/);
  assert.ok(p.blockers.some((b) => /rosterEta/.test(b)));
  assert.ok(p.blockers.some((b) => /MISSING/.test(b)));
});

test('stale check does not fire when the new concert legitimately shares a string with the base (same venue, same composer)', () => {
  const c = jul2027();
  c.interestForm.venueText = 'Blessed Sacrament Church in Jackson Heights at 34-43 93rd St, Jackson Heights, NY 11372';
  assert.deepEqual(planClone(BASE, c).blockers, []);
});

test('extractTokens finds dates, season labels, venue, composers and soloists', () => {
  const t = extractTokens('Wednesday, 12/9\n 12/8 Dress Rehearsal & 12/9 Concert Day Venue: Blessed Sacrament Church in X at 34-43 93rd St\n   -MOZART, Overture (2.2) - featuring guest soloist, Nicholas Pappone, violin\n2025-26 late September December 9, 2026');
  for (const x of ['12/9', '12/8', 'Blessed Sacrament Church', '34-43 93rd St', 'MOZART', 'Nicholas Pappone', '2025-26', 'late September', 'December 9, 2026']) assert.ok(t.has(x), x);
});




// ---------- the spec and the plan (no I/O) ----------

test('the rebuilt form reproduces the Dec 9 2026 form: title, Drive name, paragraphs and questions, except this concert\'s save-the-dates', () => {
  const plan = planFromScratch(DEC9);
  assert.deepEqual(plan.blockers, []);
  assert.equal(plan.title, BASE.info.title);
  assert.equal(plan.driveName, BASE.info.documentTitle);
  const got = plan.description.split('\n\n');
  const was = BASE.info.description.split('\n\n');
  assert.equal(got.length, was.length);
  // Intro, schedule, program, locations, reply and the LC note are the same text as the Dec 9 form.
  for (let i = 0; i < 6; i++) assert.equal(got[i], was[i], `paragraph ${i} differs from the Dec 9 form`);
  // The save-the-dates paragraph is this concert's (cycle.json) with the season label fixed: the Dec 9 form said
  // "2025-26" (stale, from the form it was copied from); the season is now computed from the concert date.
  assert.equal(got[6], "Can't play in this concert cycle? Save the dates for Tuesday evening rehearsals leading up to these concert dates for the rest of this 2026-27 season:\n"
    + '-Wednesday, March 10, 2027 @7:30pm (rehearsals start 1/19)\n'
    + '-Wednesday, May 19, 2027 @7:30pm (rehearsals start 3/30)\n'
    + '-Sunday, July 11, 2027 @6pm (outdoor pops concert)');
  // Questions: same titles, required flags and option lists as the Dec 9 form (the instrument question is optional there).
  const wantQuestions = BASE.items.map((it) => ({
    title: it.title,
    required: !!it.questionItem.question.required,
    options: (it.questionItem.question.choiceQuestion?.options ?? []).map((o) => o.value ?? '(Other)'),
  }));
  assert.deepEqual(questionsOf(plan), wantQuestions);
});

test('the Dec 9 form\'s stale season label does not come back anywhere in the new text', () => {
  const plan = planFromScratch(DEC9);
  assert.ok(!plan.description.includes('2025-26'));
  assert.ok(plan.description.includes('2026-27'));
});

test('batchUpdate for a new form: description, then the email setting, then one createItem per question at index 0..n-1', () => {
  const plan = planFromScratch(DEC9);
  assert.deepEqual(Object.keys(plan.requests[0]), ['updateFormInfo']);
  assert.deepEqual(plan.requests[0].updateFormInfo, { info: { description: plan.description }, updateMask: 'description' });
  assert.deepEqual(plan.requests[1].updateSettings, { settings: { emailCollectionType: 'RESPONDER_INPUT' }, updateMask: 'emailCollectionType' });
  const creates = plan.requests.slice(2);
  assert.equal(creates.length, plan.items.length);
  assert.ok(creates.every((r, i) => Object.keys(r)[0] === 'createItem' && r.createItem.location.index === i));
  assert.ok(!plan.requests.some((r) => 'updateItem' in r || 'deleteItem' in r), 'nothing is patched: every question is created');
  assert.deepEqual(plan.createBody, { info: { title: DEC9_TITLE, documentTitle: DEC9_DRIVE } });
});

test('applying the requests to an empty form gives the planned form (description, setting, every question in order)', () => {
  const plan = planFromScratch(DEC9);
  const form = { info: { title: plan.title, documentTitle: plan.driveName }, settings: { emailCollectionType: 'DO_NOT_COLLECT' }, items: [] };
  applyRequests(form, plan.requests);
  assert.equal(form.info.description, plan.description);
  assert.equal(form.settings.emailCollectionType, 'RESPONDER_INPUT');
  assert.deepEqual(verifyForm({ ...form, info: { ...form.info } }, plan), []);
});

test('verifyForm names each thing that differs, and reports nothing for a matching form', () => {
  const plan = planFromScratch(DEC9);
  const form = { info: { title: plan.title, documentTitle: plan.driveName, description: plan.description }, settings: { emailCollectionType: 'RESPONDER_INPUT' }, items: [] };
  applyRequests(form, plan.requests);
  assert.deepEqual(verifyForm(form, plan), []);
  const wrong = clone(form);
  wrong.info.description += ' extra';
  wrong.settings.emailCollectionType = 'DO_NOT_COLLECT';
  wrong.items[0].questionItem.question.required = false;
  assert.deepEqual(verifyForm(wrong, plan), ['description', 'emailCollectionType', 'questions']);
  const renamed = clone(form);
  renamed.info.documentTitle = 'Something else';
  assert.deepEqual(verifyForm(renamed, plan), ['documentTitle'], 'the Drive name is checked too');
});

test('rehearsal options: skipped rehearsals are left out, the dress rehearsal is labelled, sectionals stay plain', () => {
  const opts = optionsOf(planFromScratch(DEC9));
  assert.deepEqual(opts, [
    'I will not miss any rehearsals :)', '10/13 rehearsal', '10/20 rehearsal', '10/27 rehearsal', '11/3 rehearsal', '11/10 rehearsal',
    '11/17 rehearsal', '12/1 rehearsal', '12/8 dress rehearsal (required to play the concert)',
    "Though I cannot perform this cycle, I'm open to being called to volunteer sub at rehearsal(s) where there is low attendance",
    'Unfortunately, I cannot perform at all during this cycle.',
  ]);
  assert.ok(!opts.some((o) => o.startsWith('11/24')), 'the Thanksgiving week (skipped) is not an option');
});

test('a standard cycle with no dress rehearsal, or with two, is a blocker (never a silent gap)', () => {
  const none = clone(DEC9);
  none.rehearsals = none.rehearsals.filter((r) => r.kind !== 'dress');
  assert.ok(planFromScratch(none).blockers.some((b) => /exactly one non-skipped dress rehearsal/.test(b)));
  const two = clone(DEC9);
  two.rehearsals.push({ iso: '2026-12-07', kind: 'dress', skipped: false, note: '' });
  assert.ok(planFromScratch(two).blockers.some((b) => /found 2/.test(b)));
});

test('summer cycle (variant summer, no dress) is valid: no dress option, no "Dress Rehearsal &" wording, the rehearsal location line reads from-to', () => {
  const plan = planFromScratch(jul2027());
  assert.deepEqual(plan.blockers, []);
  assert.deepEqual(optionsOf(plan), [
    'I will not miss any rehearsals :)', '6/29 rehearsal', '7/6 rehearsal',
    "Though I cannot perform this cycle, I'm open to being called to volunteer sub at rehearsal(s) where there is low attendance",
    'Unfortunately, I cannot perform at all during this cycle.',
  ]);
  const text = plan.description;
  assert.ok(!text.includes('Dress Rehearsal &'));
  assert.ok(text.includes('Rehearsal Space from 6/29-7/6: '));
  assert.ok(text.includes('7/11 Concert Day Venue: Travers Park under a covered tent'));
  assert.ok(text.includes('Save the dates for Tuesday evening rehearsals'), 'the save-the-dates paragraph is kept');
  assert.ok(text.includes('in our upcoming 2027-28 season:'), 'an end-of-season (July) concert points at the NEXT season');
});

test('collect-email and instrument-required come from config and reach the settings and the question', () => {
  const off = planFromScratch(DEC9, { ...FORM_CONFIG, collectEmail: false, instrumentRequired: true });
  assert.equal(off.settings.emailCollectionType, 'DO_NOT_COLLECT');
  assert.deepEqual(off.requests[1].updateSettings.settings, { emailCollectionType: 'DO_NOT_COLLECT' });
  const instr = off.items.find((it) => /^What instrument/.test(it.title));
  assert.equal(instr.questionItem.question.required, true);
  const dflt = planFromScratch(DEC9);
  assert.equal(dflt.items.find((it) => /^What instrument/.test(it.title)).questionItem.question.required, false);
});

test('the "which cycles next season" question is added only when config asks: before Comments, options from save-the-dates plus Other, season in the title', () => {
  assert.equal(planFromScratch(DEC9).items.length, 8);
  const plan = planFromScratch(DEC9, { ...FORM_CONFIG, extraCyclesQuestion: true });
  assert.equal(plan.items.length, 9);
  const titles = plan.items.map((it) => it.title);
  const at = titles.findIndex((t) => /^Do you anticipate/.test(t));
  assert.equal(titles[at + 1], 'Comments/other?', 'it sits right before Comments');
  const q = plan.items[at].questionItem.question.choiceQuestion;
  assert.equal(q.type, 'CHECKBOX');
  assert.deepEqual(q.options, [
    { value: 'Wednesday, March 10, 2027 @7:30pm (rehearsals start 1/19)' },
    { value: 'Wednesday, May 19, 2027 @7:30pm (rehearsals start 3/30)' },
    { value: 'Sunday, July 11, 2027 @6pm (outdoor pops concert)' },
    { isOther: true },
  ]);
  assert.ok(plan.items[at].title.includes('during the 2026-2027 Season'));
});

test('dates default from the concert: send = concert - 119 days, deadline = send + 7, reminder = send + 6, all flagged as warnings', () => {
  const c = clone(DEC9);
  delete c.interestForm.sendIso;
  delete c.interestForm.deadlineIso;
  const { values, warnings } = buildValues(c);
  assert.equal(values.sendIso, '2026-08-12');
  assert.equal(values.deadlineIso, '2026-08-19');
  assert.equal(values.reminderIso, '2026-08-18');
  assert.ok(warnings.some((w) => /sendIso empty/.test(w)));
  assert.ok(warnings.some((w) => /deadlineIso empty/.test(w)));
});

test('missing required values are blockers with a MISSING marker in the text; nothing is guessed', () => {
  const c = clone(DEC9);
  delete c.interestForm.rosterEta;
  delete c.interestForm.venueText; // otherwise the full venue line is taken and the address is not needed
  delete c.venue.address;
  const plan = planFromScratch(c);
  assert.ok(plan.blockers.some((b) => /rosterEta/.test(b)));
  assert.ok(plan.blockers.some((b) => /venue\.address/.test(b)));
  assert.ok(plan.blockers.some((b) => /\[\[MISSING: \.\.\.\]\] marker/.test(b)), plan.blockers.join(' | '));
});

test('a stale season label in the spec text is a blocker: the form must carry this concert\'s season only', () => {
  const stale = clone(SPEC);
  stale.text.lcNote += ' (Season 2025-26.)';
  const plan = planFromScratch(DEC9, FORM_CONFIG, stale);
  assert.ok(plan.blockers.some((b) => /"2025-26".*spec text is stale/.test(b)), plan.blockers.join(' | '));
});

test('the spec\'s fixed text carries no concert string: its only extracted token is the TRCS street address', () => {
  const fixed = [...Object.values(SPEC.text), ...SPEC.items.map((it) => it.title), ...SPEC.items.flatMap((it) => (it.question.choiceQuestion?.options ?? []).map((o) => o.value ?? ''))];
  assert.deepEqual([...extractTokens(fixed.join('\n'))], ['35-59 81st St']);
});

test('fill() refuses an unknown placeholder rather than leaving half-filled text', () => {
  assert.equal(fill('Hi {a} and {b}', { a: '1', b: 'x' }), 'Hi 1 and x');
  assert.throws(() => fill('Hi {missing}', { a: '1' }), /placeholder \{missing\} has no value/);
});

test('a rehearsal-space override in cycle.json replaces the spec text in the Locations paragraph', () => {
  const c = clone(DEC9);
  c.interestForm.rehearsalSpaceText = 'Room 204 at a different school.';
  const locations = planFromScratch(c).description.split('\n\n')[3];
  assert.ok(locations.includes('Rehearsal Space from 10/13-12/1: Room 204 at a different school.'));
});





// ---------- the CLI, with a fake Google ----------

/**
 * Fake Google: Drive (folder and My Drive root listing, files.copy, move, sheet create), Forms (get, create,
 * batchUpdate, setPublishSettings). Validates every request shape and mask; refuses what the real APIs would refuse
 * (400). It never echoes the plan: the forms it serves are whatever the requests built.
 * Options:
 *   sourceLinked    the source form is linked to this response sheet (the old sheet)
 *   sourceUnpublished  the source form starts unpublished
 *   copyLinked      the copy is linked to this sheet (default: none; a Drive copy would keep a link only if one exists)
 *   copyNoAnswer    files.copy gets no answer (a timeout)     failCopy: files.copy answers 500
 *   startPublished  a form created from scratch starts published (default: unpublished, as a new form may)
 *   publishRefused  setPublishSettings answers 403            apply: false batchUpdate does nothing
 *   extraParent     the move leaves a second parent           sheetNoId: the sheet create answers without an id
 *   failCreate / failMove / failBatch / failSheet              that call answers with an error
 *   children / rootFiles   files in the concert folder / in My Drive root
 */
function fakeGoogle({
  folderName = DEC9_FOLDER, children = [], rootFiles = [], sourceLinked = null, sourceUnpublished = false, copyLinked = null,
  copyNoAnswer = false, failCopy = false, startPublished = false, publishRefused = false, apply = true, extraParent = false,
  sheetNoId = false, failCreate = false, failMove = false, failBatch = false, failSheet = false,
} = {}) {
  const calls = [];
  const state = { forms: new Map(), parents: new Map(), sheet: null, publishCalls: 0 };
  const source = clone(BASE);
  if (sourceLinked) source.linkedSheetId = sourceLinked;
  if (sourceUnpublished) source.publishSettings = { publishState: { isPublished: false, isAcceptingResponses: false } };
  state.forms.set(SRC_ID, source);
  const fetch = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    const u = new URL(url);
    calls.push({ method, url: String(url), body: init.body ? JSON.parse(init.body) : undefined });
    const json = (obj, status = 200) => ({ ok: status < 300, status, text: async () => JSON.stringify(obj) });
    let m;
    if (u.hostname === 'forms.googleapis.com') {
      if (method === 'GET' && (m = /^\/v1\/forms\/([^/:]+)$/.exec(u.pathname))) {
        const f = state.forms.get(m[1]);
        return f ? json(clone(f)) : json({ error: { message: 'not found' } }, 404);
      }
      if (method === 'POST' && u.pathname === '/v1/forms') {
        if (failCreate) return json({ error: { message: `quota exceeded for ${TOKEN}` } }, 429);
        const body = JSON.parse(init.body);
        if (Object.keys(body).join() !== 'info' || Object.keys(body.info).some((k) => !['title', 'documentTitle'].includes(k))) {
          return json({ error: { message: 'forms.create takes info.title and info.documentTitle only' } }, 400);
        }
        state.forms.set(FORM_ID, {
          formId: FORM_ID, info: { title: body.info.title, documentTitle: body.info.documentTitle }, settings: { emailCollectionType: 'DO_NOT_COLLECT' },
          items: [], responderUri: RESPONDER, publishSettings: { publishState: { isPublished: startPublished, isAcceptingResponses: startPublished } },
        });
        state.parents.set(FORM_ID, [ROOT_PARENT]);
        return json({ formId: FORM_ID, info: state.forms.get(FORM_ID).info, responderUri: RESPONDER });
      }
      if (method === 'POST' && (m = /^\/v1\/forms\/([^/:]+):batchUpdate$/.exec(u.pathname))) {
        if (failBatch) return json({ error: { message: 'Invalid requests[2].createItem' } }, 400);
        if (apply) {
          try { applyRequests(state.forms.get(m[1]), JSON.parse(init.body).requests); } catch (e) { return json({ error: { message: e.message } }, 400); }
        }
        return json({});
      }
      if (method === 'POST' && (m = /^\/v1\/forms\/([^/:]+):setPublishSettings$/.exec(u.pathname))) {
        const body = JSON.parse(init.body);
        const ps = body.publishSettings?.publishState;
        if (body.updateMask !== 'publishState' || ps?.isPublished !== true || ps?.isAcceptingResponses !== true) {
          return json({ error: { message: 'setPublishSettings needs publishState {isPublished, isAcceptingResponses} with updateMask publishState' } }, 400);
        }
        state.publishCalls++;
        if (publishRefused) return json({ error: { message: 'forbidden' } }, 403);
        state.forms.get(m[1]).publishSettings = { publishState: { isPublished: true, isAcceptingResponses: true } };
        return json({ publishSettings: state.forms.get(m[1]).publishSettings });
      }
      return json({ error: { message: 'unexpected Forms call' } }, 404);
    }
    if (u.hostname === 'www.googleapis.com' && u.pathname.startsWith('/drive/v3/files')) {
      if (method === 'POST' && (m = /^\/drive\/v3\/files\/([^/]+)\/copy$/.exec(u.pathname))) {
        const body = JSON.parse(init.body);
        if (Object.keys(body).join() !== 'name,parents' || typeof body.name !== 'string' || body.parents.length !== 1 || !ID_RE.test(body.parents[0])) {
          return json({ error: { message: 'files.copy takes name and exactly one parent' } }, 400);
        }
        if (copyNoAnswer) { const e = new Error('aborted'); e.name = 'TimeoutError'; throw e; }
        if (failCopy) return json({ error: { message: `copy refused for ${TOKEN}` } }, 500);
        const src = state.forms.get(m[1]);
        if (!src) return json({ error: { message: 'source not found' } }, 404);
        const copied = clone(src);
        copied.formId = COPY_ID;
        copied.info.documentTitle = body.name;
        copied.responderUri = RESPONDER;
        if (copyLinked) copied.linkedSheetId = copyLinked; else delete copied.linkedSheetId;
        state.forms.set(COPY_ID, copied);
        state.parents.set(COPY_ID, body.parents);
        return json({ id: COPY_ID, name: body.name, mimeType: FORM_MIME, parents: body.parents });
      }
      if (method === 'GET' && u.pathname === '/drive/v3/files') {
        const q = u.searchParams.get('q');
        if (q.includes("'root' in parents")) return json({ files: rootFiles });
        if (q.includes(PARENT)) return json({ files: [{ id: FOLDER_ID, name: folderName, mimeType: FOLDER_MIME }] });
        if (q.includes(FOLDER_ID)) return json({ files: children });
        return json({ error: { message: 'unexpected Drive query' } }, 400);
      }
      const id = decodeURIComponent(u.pathname.split('/')[4] ?? '');
      if (method === 'GET' && /^\/drive\/v3\/files\/[^/]+$/.test(u.pathname)) {
        if (!ID_RE.test(id)) return json({ error: { message: 'bad id' } }, 400);
        return json({ parents: state.parents.get(id) ?? [] });
      }
      if (method === 'PATCH' && /^\/drive\/v3\/files\/[^/]+$/.test(u.pathname)) {
        const add = u.searchParams.get('addParents');
        const remove = (u.searchParams.get('removeParents') ?? '').split(',').filter(Boolean);
        if (!ID_RE.test(add) || remove.some((r) => !ID_RE.test(r))) return json({ error: { message: 'bad parent ids' } }, 400);
        if (u.searchParams.get('fields') !== 'id,parents') return json({ error: { message: 'fields must be id,parents' } }, 400);
        if (failMove) return json({ error: { message: 'Insufficient permissions to move' } }, 403);
        const next = (state.parents.get(id) ?? []).filter((p) => !remove.includes(p));
        if (!next.includes(add)) next.push(add);
        if (extraParent) next.push(EXTRA_PARENT);
        state.parents.set(id, next);
        return json({ id, parents: next });
      }
      if (method === 'POST' && u.pathname === '/drive/v3/files') {
        const body = JSON.parse(init.body);
        if (body.mimeType !== drv.SHEET_MIME || typeof body.name !== 'string' || body.parents?.length !== 1 || !ID_RE.test(body.parents[0])) {
          return json({ error: { message: 'bad sheet create body' } }, 400);
        }
        if (failSheet) return json({ error: { message: 'Drive unavailable' } }, 503);
        state.sheet = { id: SHEET_ID, name: body.name, mimeType: body.mimeType, parents: body.parents };
        if (sheetNoId) return json({ name: body.name, mimeType: body.mimeType, parents: body.parents });
        return json(state.sheet);
      }
    }
    return json({ error: { message: `unexpected ${method} ${u.pathname}` } }, 500);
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
/** Runs the CLI with the fake. */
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
const writes = (calls) => calls.filter((c) => c.method !== 'GET');
const sheetPosts = (calls) => calls.filter((c) => c.method === 'POST' && c.url.endsWith('/drive/v3/files'));
const copyCalls = (calls) => calls.filter((c) => /\/copy$/.test(new URL(c.url).pathname));
const inScratch = (dir) => ({ roots: { out: [dir], data: [dir] } });
const withSource = (c, id = SRC_ID) => ({ ...clone(c), interestForm: { ...c.interestForm, sourceFormId: id } });

// ---------- default: clone the most recent form ----------

test('clone dry run: reads the source and the folder, zero writes, the changes are printed, the checklist is shown, plan 0600, exit 0', async () => {
  const g = fakeGoogle();
  const { dir, data } = await scratch(withSource(DEC9));
  try {
    const r = await run(['--data', data, '--out', dir], g, inScratch(dir));
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(writes(g.calls), [], 'a dry run must not POST, PATCH or PUT anything');
    assert.ok(g.calls.some((c) => c.url.endsWith(`/v1/forms/${SRC_ID}`)), 'the source is read');
    assert.match(r.out, /DRY RUN: interest form for 2026-12-09 \(clone of SRCFORM000001\)/);
    assert.match(r.out, /linked to response sheet: none/);
    assert.match(r.out, /CHANGES \(1\):/);
    assert.match(r.out, /description: save-the-dates/);
    assert.match(r.out, new RegExp(`response sheet: "${DEC9_SHEET.replace(/[()]/g, '\\$&')}" \\(a NEW, empty sheet`));
    assert.match(r.out, new RegExp(PERSONNEL.replace(/\./g, '\\.')));
    const planFile = path.join(dir, 'interest-form-plan.json');
    const plan = JSON.parse(await readFile(planFile, 'utf8'));
    assert.equal(plan.build, 'clone');
    assert.equal(plan.sourceFormId, SRC_ID);
    assert.equal((await stat(planFile)).mode & 0o777, 0o600);
  } finally { await rm(dir, { recursive: true }); }
});

test('clone with no source: stops (exit 1) and asks for the id; nothing is read from Google beyond the folder', async () => {
  const g = fakeGoogle();
  const { dir, data } = await scratch(DEC9);
  try {
    const r = await run(['--data', data, '--out', dir], g, inScratch(dir));
    assert.equal(r.code, 1);
    assert.match(r.err, /no source form/);
    assert.match(r.err, /ask the user/);
    assert.ok(!g.calls.some((c) => c.url.includes('/v1/forms')), 'no Forms call without a source');
  } finally { await rm(dir, { recursive: true }); }
});

test('--source overrides cycle.json; an id that is not a Google id is refused before any request', async () => {
  const g = fakeGoogle();
  const { dir, data } = await scratch(DEC9);
  try {
    const r = await run(['--data', data, '--out', dir, '--source', SRC_ID], g, inScratch(dir));
    assert.equal(r.code, 0, r.err);
    const bad = await run(['--data', data, '--out', dir, '--source', '../../etc'], fakeGoogle(), inScratch(dir));
    assert.equal(bad.code, 1);
    assert.match(bad.err, /source form id is not a valid Google id/);
  } finally { await rm(dir, { recursive: true }); }
});

test('clone --create happy path: ONE files.copy into the concert folder, then the copy is read, patched and verified, then a NEW sheet in the folder; nothing is created from scratch', async () => {
  const g = fakeGoogle();
  const { dir, data } = await scratch(withSource(DEC9));
  try {
    const r = await run(['--data', data, '--out', dir, '--create'], g, inScratch(dir));
    assert.equal(r.code, 0, `${r.out}\n${r.err}`);
    const copies = copyCalls(g.calls);
    assert.equal(copies.length, 1, 'files.copy is called exactly once');
    assert.equal(copies[0].method, 'POST');
    assert.deepEqual(copies[0].body, { name: DEC9_DRIVE, parents: [FOLDER_ID] }, 'the copy is born in the concert folder');
    assert.ok(!g.calls.some((c) => c.method === 'POST' && c.url.endsWith('/v1/forms')), 'no forms.create in clone mode');
    assert.ok(!g.calls.some((c) => c.method === 'PATCH'), 'no move in clone mode: the copy is born in the folder');
    const order = g.calls.map((c) => `${c.method} ${new URL(c.url).pathname}`);
    const at = (needle) => order.findIndex((x) => x.includes(needle));
    const cp = at(`/drive/v3/files/${SRC_ID}/copy`);
    const batch = at(`POST /v1/forms/${COPY_ID}:batchUpdate`);
    const sheet = order.findIndex((x) => x === 'POST /drive/v3/files');
    assert.ok(cp >= 0 && cp < batch && batch < sheet, `order was: ${order.join(' | ')}`);
    assert.ok(!g.calls.some((c) => c.url.includes(`/v1/forms/${SRC_ID}:batchUpdate`)), 'the SOURCE form is never patched');
    assert.deepEqual(g.calls[sheet].body, { name: DEC9_SHEET, mimeType: drv.SHEET_MIME, parents: [FOLDER_ID] });
    const copied = g.state.forms.get(COPY_ID);
    assert.equal(copied.info.documentTitle, DEC9_DRIVE);
    assert.match(copied.info.description, /Save the dates for Tuesday evening rehearsals leading up to these concert dates for the rest of this 2026-27 season/);
    assert.match(r.out, /CREATED: Wed\. 12\/9\/2026.*\(cloned from SRCFORM000001\)/);
    assert.match(r.out, /MANUAL STEPS/);
    const values = JSON.parse(await readFile(path.join(dir, 'interest-form-announcement-values.json'), 'utf8'));
    assert.equal(values.build, 'clone');
    assert.equal(values.formId, COPY_ID);
    assert.equal(values.sourceFormId, SRC_ID);
    assert.equal(values.responseSheetId, SHEET_ID);
    assert.equal(values.checklist.length, 4);
    assert.equal((await stat(path.join(dir, 'interest-form-announcement-values.json'))).mode & 0o777, 0o600);
    const st = JSON.parse(await readFile(path.join(dir, STATE_FILE), 'utf8'));
    assert.equal(st.status, 'complete');
    assert.equal(st.source, SRC_ID);
    assert.deepEqual(st.steps, ['copy', 'linked', 'plan', 'batchUpdate', 'verify', 'publish', 'sheet', 'values']);
  } finally { await rm(dir, { recursive: true }); }
});

test('the checklist is printed after a clone create: link the sheet, the personnel@ script, one test response, Settings', async () => {
  const { dir, data } = await scratch(withSource(DEC9));
  try {
    const r = await run(['--data', data, '--out', dir, '--create'], fakeGoogle(), inScratch(dir));
    assert.equal(r.code, 0, r.err);
    const i = r.out.indexOf('MANUAL STEPS');
    const tail = r.out.slice(i);
    assert.match(tail, /1\. Link the response sheet: open the new form > Responses > Link to Sheets > Select existing spreadsheet > "Wed\. 12\/9\/2026/);
    assert.match(tail, /2\. Add-on \/ script: .*personnel@jhorchestra\.org.*authorize it once/);
    assert.match(tail, /3\. Submit ONE test response, confirm the notification arrives at personnel@jhorchestra\.org, then delete that test response/);
    assert.match(tail, /4\. Settings: check the confirmation message and the one-response limit/);
    assert.equal(postCreateChecklist(DEC9_SHEET, 'clone').length, 4);
  } finally { await rm(dir, { recursive: true }); }
});

test('the copy still linked to the OLD sheet: exit 3 with a loud warning, the copy is not patched, no new sheet is created', async () => {
  const g = fakeGoogle({ sourceLinked: OLD_SHEET, copyLinked: OLD_SHEET });
  const { dir, data } = await scratch(withSource(DEC9));
  try {
    const r = await run(['--data', data, '--out', dir, '--create'], g, inScratch(dir));
    assert.equal(r.code, 3);
    assert.match(r.err, /WARNING: the copy is still linked to the OLD response sheet OLDSHEET00001, the same sheet as the source/);
    assert.match(r.err, /Do NOT share or use the copy/);
    assert.match(r.err, /ERROR at step "linked"/);
    assert.ok(!g.calls.some((c) => c.url.includes(`/v1/forms/${COPY_ID}:batchUpdate`)), 'the linked copy is not patched');
    assert.equal(sheetPosts(g.calls).length, 0, 'no sheet');
  } finally { await rm(dir, { recursive: true }); }
});

test('the copy linked to some other sheet: exit 3 and "do NOT use the copy"', async () => {
  const g = fakeGoogle({ copyLinked: 'SOMEOTHERSHEET1' });
  const { dir, data } = await scratch(withSource(DEC9));
  try {
    const r = await run(['--data', data, '--out', dir, '--create'], g, inScratch(dir));
    assert.equal(r.code, 3);
    assert.match(r.err, /linked to response sheet SOMEOTHERSHEET1, which this run did not create\. Do NOT use the copy/);
  } finally { await rm(dir, { recursive: true }); }
});

test('files.copy gets no answer: exit 3, the request is not retried, and the output says a copy may be in the concert folder', async () => {
  const g = fakeGoogle({ copyNoAnswer: true });
  const { dir, data } = await scratch(withSource(DEC9));
  try {
    const r = await run(['--data', data, '--out', dir, '--create'], g, inScratch(dir));
    assert.equal(r.code, 3);
    assert.equal(copyCalls(g.calls).length, 1, 'a copy is never retried');
    assert.match(r.err, /ERROR at step "copy"/);
    assert.match(r.err, /got no answer.*may have succeeded/);
    assert.match(r.err, /A copy may have been made in the concert folder as "12\.09\.2026 JHO Concert Interest Form"/);
  } finally { await rm(dir, { recursive: true }); }
});

test('files.copy refused (HTTP 500 that echoes the token): exit 3, and the token is not printed anywhere', async () => {
  const g = fakeGoogle({ failCopy: true });
  const { dir, data } = await scratch(withSource(DEC9));
  try {
    const r = await run(['--data', data, '--out', dir, '--create'], g, inScratch(dir));
    assert.equal(r.code, 3);
    assert.ok(!r.out.includes(TOKEN) && !r.err.includes(TOKEN));
    assert.ok(!(await readFile(path.join(dir, STATE_FILE), 'utf8')).includes(TOKEN));
  } finally { await rm(dir, { recursive: true }); }
});

test('the patch on the copy has no effect: exit 3 with the mismatch named, no publish, no sheet', async () => {
  const g = fakeGoogle({ apply: false });
  const { dir, data } = await scratch(withSource(DEC9));
  try {
    const r = await run(['--data', data, '--out', dir, '--create'], g, inScratch(dir));
    assert.equal(r.code, 3);
    assert.match(r.err, /does not match the plan in: description/);
    assert.equal(g.state.publishCalls, 0);
    assert.equal(sheetPosts(g.calls).length, 0);
  } finally { await rm(dir, { recursive: true }); }
});

test('an unpublished copy that setPublishSettings cannot publish: exit 3, no values file, no sheet', async () => {
  const g = fakeGoogle({ sourceUnpublished: true, publishRefused: true });
  const { dir, data } = await scratch(withSource(DEC9));
  try {
    const r = await run(['--data', data, '--out', dir, '--create'], g, inScratch(dir));
    assert.equal(r.code, 3);
    assert.match(r.err, /ERROR at step "publish"/);
    assert.match(r.err, /HTTP 403/);
    assert.equal(sheetPosts(g.calls).length, 0);
    await assert.rejects(readFile(path.join(dir, 'interest-form-announcement-values.json'), 'utf8'), /ENOENT/);
  } finally { await rm(dir, { recursive: true }); }
});

test('the sheet response has no id: exit 3, "the sheet may exist, check the folder first", and no values file', async () => {
  const g = fakeGoogle({ sheetNoId: true });
  const { dir, data } = await scratch(withSource(DEC9));
  try {
    const r = await run(['--data', data, '--out', dir, '--create'], g, inScratch(dir));
    assert.equal(r.code, 3);
    assert.match(r.err, /ERROR at step "sheet"/);
    assert.match(r.err, /the sheet may exist, so check the folder first/);
    assert.doesNotMatch(r.err, /NOT created/);
    await assert.rejects(readFile(path.join(dir, 'interest-form-announcement-values.json'), 'utf8'), /ENOENT/);
  } finally { await rm(dir, { recursive: true }); }
});

test('a state file from an earlier clone run blocks --create (exit 1); a failed run leaves one that names the copy', async () => {
  const { dir, data } = await scratch(withSource(DEC9));
  try {
    const g1 = fakeGoogle({ failBatch: true });
    const r1 = await run(['--data', data, '--out', dir, '--create'], g1, inScratch(dir));
    assert.equal(r1.code, 3);
    const st = JSON.parse(await readFile(path.join(dir, STATE_FILE), 'utf8'));
    assert.equal(st.status, 'in-progress');
    assert.equal(st.formId, COPY_ID);
    assert.deepEqual(st.steps, ['copy', 'linked', 'plan']);
    const r2 = await run(['--data', data, '--out', dir, '--create'], fakeGoogle(), inScratch(dir));
    assert.equal(r2.code, 1);
    assert.match(r2.out, /form COPYFORM00001/);
  } finally { await rm(dir, { recursive: true }); }
});

test('clone of the Dec 9 form for the July 11 2027 cycle: the copy ends with the hand-written July text (title, description, rehearsal options, availability)', async () => {
  const g = fakeGoogle({ folderName: 'July 11 2027 Concert' });
  const c = withSource(jul2027());
  const { dir, data } = await scratch(c);
  try {
    const r = await run(['--data', data, '--out', dir, '--create', '--accept-warnings'], g, inScratch(dir));
    assert.equal(r.code, 0, `${r.out}\n${r.err}`);
    const f = g.state.forms.get(COPY_ID);
    assert.equal(f.info.title, JUL.title);
    assert.equal(f.info.description, JUL.description);
    assert.deepEqual(optionsOf(f), JUL.options);
    assert.equal(f.items.find((i) => /^Rehearsals are on/.test(i.title)).title, JUL.stem);
    assert.equal(f.items.find((i) => /^Are you available/.test(i.title)).title, JUL.avail);
    assert.equal(f.info.documentTitle, '07.11.2027 JHO Concert Interest Form');
  } finally { await rm(dir, { recursive: true }); }
});

test('clone: a duplicate of the Drive name already in the concert folder refuses before the copy (exit 1)', async () => {
  const g = fakeGoogle({ children: [{ id: 'OLDFORM00001', name: DEC9_DRIVE, mimeType: FORM_MIME }] });
  const { dir, data } = await scratch(withSource(DEC9));
  try {
    const r = await run(['--data', data, '--out', dir, '--create'], g, inScratch(dir));
    assert.equal(r.code, 1);
    assert.match(r.out, /already has "12\.09\.2026 JHO Concert Interest Form" \(id OLDFORM00001/);
    assert.deepEqual(writes(g.calls), []);
  } finally { await rm(dir, { recursive: true }); }
});

test('clone: a form left in My Drive root with the Drive name refuses before the copy (exit 1)', async () => {
  const g = fakeGoogle({ rootFiles: [{ id: 'STRANDED0001', name: DEC9_DRIVE, mimeType: FORM_MIME }] });
  const { dir, data } = await scratch(withSource(DEC9));
  try {
    const r = await run(['--data', data, '--out', dir, '--create'], g, inScratch(dir));
    assert.equal(r.code, 1);
    assert.match(r.out, /My Drive \(outside the concert folder\) already has/);
    assert.deepEqual(writes(g.calls), []);
  } finally { await rm(dir, { recursive: true }); }
});

test('clone: a missing concert folder stops with exit 2 before the source is even read', async () => {
  const g = fakeGoogle({ folderName: 'December 2 2026 Concert' });
  const { dir, data } = await scratch(withSource(DEC9));
  try {
    const r = await run(['--data', data, '--create'], g);
    assert.equal(r.code, 2);
    assert.equal(g.calls.filter((c) => c.url.includes('/v1/forms')).length, 0);
    assert.deepEqual(writes(g.calls), []);
  } finally { await rm(dir, { recursive: true }); }
});

// ---------- --from-scratch: the built-in spec, no copy ----------

test('from-scratch dry run: no source is read, no copy, the spec is the source of the text, zero writes', async () => {
  const g = fakeGoogle();
  const { dir, data } = await scratch(DEC9);
  try {
    const r = await run(['--data', data, '--out', dir, '--from-scratch'], g, inScratch(dir));
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(writes(g.calls), []);
    assert.ok(!g.calls.some((c) => c.url.includes(`/v1/forms/${SRC_ID}`)));
    assert.match(r.out, /from scratch, built from the spec/);
    assert.match(r.out, /Full Name \[required, short text\]/);
  } finally { await rm(dir, { recursive: true }); }
});

test('--from-scratch --create: forms.create, move into the folder, batchUpdate, verify, publish, sheet; no copy anywhere', async () => {
  const g = fakeGoogle();
  const { dir, data } = await scratch(DEC9);
  try {
    const r = await run(['--data', data, '--out', dir, '--create', '--from-scratch'], g, inScratch(dir));
    assert.equal(r.code, 0, `${r.out}\n${r.err}`);
    assert.equal(copyCalls(g.calls).length, 0, 'no copy');
    const order = g.calls.map((c) => `${c.method} ${new URL(c.url).pathname}`);
    const at = (needle) => order.findIndex((x) => x.includes(needle));
    const create = at('POST /v1/forms');
    const move = at(`PATCH /drive/v3/files/${FORM_ID}`);
    const batch = at(`POST /v1/forms/${FORM_ID}:batchUpdate`);
    const publish = at(`POST /v1/forms/${FORM_ID}:setPublishSettings`);
    const sheet = order.findIndex((x) => x === 'POST /drive/v3/files');
    assert.ok(create >= 0 && create < move && move < batch && batch < publish && publish < sheet, `order was: ${order.join(' | ')}`);
    assert.deepEqual(g.calls[create].body, { info: { title: DEC9_TITLE, documentTitle: DEC9_DRIVE } });
    assert.deepEqual(g.calls[sheet].body, { name: DEC9_SHEET, mimeType: drv.SHEET_MIME, parents: [FOLDER_ID] });
    assert.equal(g.calls[batch].body.requests.length, 2 + 8);
    assert.deepEqual(g.state.parents.get(FORM_ID), [FOLDER_ID]);
    const values = JSON.parse(await readFile(path.join(dir, 'interest-form-announcement-values.json'), 'utf8'));
    assert.equal(values.build, 'from-scratch');
    assert.match(r.out, /\(from scratch\)/);
    assert.match(r.out, /MANUAL STEPS/);
  } finally { await rm(dir, { recursive: true }); }
});

test('--source and --from-scratch together are refused', () => {
  assert.throws(() => parseArgs(['--data', 'x', '--source', 'SRCFORM000001', '--from-scratch']), /mutually exclusive/);
});

test('from-scratch: forms.create fails: exit 3, not retried, and the output says a form may exist in My Drive', async () => {
  const g = fakeGoogle({ failCreate: true });
  const { dir, data } = await scratch(DEC9);
  try {
    const r = await run(['--data', data, '--out', dir, '--create', '--from-scratch'], g, inScratch(dir));
    assert.equal(r.code, 3);
    assert.equal(g.calls.filter((c) => c.method === 'POST' && c.url.endsWith('/v1/forms')).length, 1);
    assert.match(r.err, /A form may have been created/);
    assert.ok(!r.err.includes(TOKEN));
  } finally { await rm(dir, { recursive: true }); }
});

test('from-scratch: the move fails: exit 3, the output says the form may still be in My Drive', async () => {
  const g = fakeGoogle({ failMove: true });
  const { dir, data } = await scratch(DEC9);
  try {
    const r = await run(['--data', data, '--out', dir, '--create', '--from-scratch'], g, inScratch(dir));
    assert.equal(r.code, 3);
    assert.match(r.err, /may still be in My Drive, not in "December 9 2026 Concert"/);
    assert.ok(!g.calls.some((c) => c.url.includes(':batchUpdate')));
  } finally { await rm(dir, { recursive: true }); }
});

test('from-scratch: the move leaves an extra parent: exit 3 with "moved, but parents are [..]"', async () => {
  const g = fakeGoogle({ extraParent: true });
  const { dir, data } = await scratch(DEC9);
  try {
    const r = await run(['--data', data, '--out', dir, '--create', '--from-scratch'], g, inScratch(dir));
    assert.equal(r.code, 3);
    assert.match(r.err, new RegExp(`moved, but parents are \\[${FOLDER_ID}, ${EXTRA_PARENT}\\]`));
    assert.doesNotMatch(r.err, /NOT in|NOT moved/);
  } finally { await rm(dir, { recursive: true }); }
});

test('from-scratch: batchUpdate refused: exit 3 with the form id, and "content missing" advice; no sheet', async () => {
  const g = fakeGoogle({ failBatch: true });
  const { dir, data } = await scratch(DEC9);
  try {
    const r = await run(['--data', data, '--out', dir, '--create', '--from-scratch'], g, inScratch(dir));
    assert.equal(r.code, 3);
    assert.match(r.err, new RegExp(`form id ${FORM_ID} \\(https://docs\\.google\\.com/forms/d/${FORM_ID}/edit\\) is in "December 9 2026 Concert"`));
    assert.equal(sheetPosts(g.calls).length, 0);
  } finally { await rm(dir, { recursive: true }); }
});

test('from-scratch: publish refused: exit 3, no sheet, no values file', async () => {
  const g = fakeGoogle({ publishRefused: true });
  const { dir, data } = await scratch(DEC9);
  try {
    const r = await run(['--data', data, '--out', dir, '--create', '--from-scratch'], g, inScratch(dir));
    assert.equal(r.code, 3);
    assert.match(r.err, /ERROR at step "publish"/);
    assert.equal(sheetPosts(g.calls).length, 0);
    await assert.rejects(readFile(path.join(dir, 'interest-form-announcement-values.json'), 'utf8'), /ENOENT/);
  } finally { await rm(dir, { recursive: true }); }
});

test('from-scratch: a same-named form left in My Drive root blocks the create (exit 1); a published form is not republished', async () => {
  const g1 = fakeGoogle({ rootFiles: [{ id: 'STRANDED0001', name: DEC9_DRIVE, mimeType: FORM_MIME }] });
  const { dir, data } = await scratch(DEC9);
  try {
    const r1 = await run(['--data', data, '--out', dir, '--create', '--from-scratch'], g1, inScratch(dir));
    assert.equal(r1.code, 1);
    assert.deepEqual(writes(g1.calls), []);
    const g2 = fakeGoogle({ startPublished: true });
    const r2 = await run(['--data', data, '--out', dir, '--create', '--from-scratch'], g2, inScratch(dir));
    assert.equal(r2.code, 0, r2.err);
    assert.equal(g2.state.publishCalls, 0);
  } finally { await rm(dir, { recursive: true }); }
});

// ---------- the shared CLI rules: dry run, folder, token, dry-run guard ----------

test('the dry-run guard refuses every write before it leaves the process, through the Drive helpers too', async () => {
  const seen = [];
  const inner = async (url, init = {}) => { seen.push(init.method ?? 'GET'); return { ok: true, status: 200, text: async () => JSON.stringify({ parents: [ROOT_PARENT] }) }; };
  const guard = dryRunGuard(inner);
  await assert.rejects(async () => guard('https://www.googleapis.com/drive/v3/files', { method: 'POST' }), /dry run refused POST/);
  await assert.rejects(drv.moveFile(FORM_ID, FOLDER_ID, { fetch: guard, token: async () => TOKEN }), /dry run refused PATCH/);
  await assert.rejects(drv.createSpreadsheet('N', FOLDER_ID, { fetch: guard, token: async () => TOKEN }), /dry run refused POST/);
  await assert.rejects(drv.copyFile(SRC_ID, { name: 'N', parents: [FOLDER_ID] }, { fetch: guard, token: async () => TOKEN }), /dry run refused POST/);
  assert.deepEqual(seen, ['GET'], 'only the read (moveFile reads the parents) reached the network');
});

test('the read-only Forms client refuses any write before a request is made', async () => {
  let called = false;
  const client = formsClient({ fetch: async () => { called = true; return { ok: true, text: async () => '{}' }; }, token: async () => 'x', readOnly: true });
  await assert.rejects(client.create({ info: { title: 'T' } }), /read-only Forms client refused POST/);
  await assert.rejects(client.batchUpdate(FORM_ID, []), /refused POST/);
  await assert.rejects(client.setPublishSettings(FORM_ID), /refused POST/);
  assert.equal(called, false);
});

test('the token never appears in stdout, stderr or any file, including on an API error path', async () => {
  const g = fakeGoogle({ failCopy: true });
  const { dir, data } = await scratch(withSource(DEC9));
  try {
    const r = await run(['--data', data, '--out', dir, '--create'], g, inScratch(dir));
    assert.equal(r.code, 3);
    assert.ok(!r.out.includes(TOKEN) && !r.err.includes(TOKEN));
    for (const f of ['interest-form-plan.json', STATE_FILE]) assert.ok(!(await readFile(path.join(dir, f), 'utf8')).includes(TOKEN));
  } finally { await rm(dir, { recursive: true }); }
});

test('--create refuses before any write when the plan has blockers (missing values)', async () => {
  const c = withSource(DEC9);
  delete c.interestForm.rosterEta;
  const g = fakeGoogle();
  const { dir, data } = await scratch(c);
  try {
    const r = await run(['--data', data, '--out', dir, '--create'], g, inScratch(dir));
    assert.equal(r.code, 1);
    assert.match(r.err, /REFUSED: \d+ blocker/);
    assert.deepEqual(writes(g.calls), []);
  } finally { await rm(dir, { recursive: true }); }
});

test('--create refuses on warnings until --accept-warnings (defaulted dates are the user\'s call)', async () => {
  const c = withSource(DEC9);
  delete c.interestForm.sendIso;
  delete c.interestForm.deadlineIso;
  const { dir, data } = await scratch(c);
  try {
    const g1 = fakeGoogle();
    const r1 = await run(['--data', data, '--out', dir, '--create'], g1, inScratch(dir));
    assert.equal(r1.code, 1);
    assert.match(r1.err, /warning\(s\) above/);
    assert.deepEqual(writes(g1.calls), []);
    const r2 = await run(['--data', data, '--out', dir, '--create', '--accept-warnings'], fakeGoogle(), inScratch(dir));
    assert.equal(r2.code, 0, r2.err);
  } finally { await rm(dir, { recursive: true }); }
});

test('missing concert folder (from scratch too): stop with exit 2 and no write', async () => {
  const g = fakeGoogle({ folderName: 'December 2 2026 Concert' });
  const { dir, data } = await scratch(jul2027());
  try {
    const r = await run(['--data', data, '--create', '--from-scratch'], g);
    assert.equal(r.code, 2);
    assert.match(r.err, /STOP: no folder named "July 11 2027 Concert"/);
    assert.deepEqual(writes(g.calls), []);
    assert.deepEqual(await readdir(dir), ['cycle.json']);
  } finally { await rm(dir, { recursive: true }); }
});

test('cycle.drive.concertFolderId that disagrees with the resolved folder stops the run with no write', async () => {
  const c = withSource(DEC9);
  c.drive = { concertFolderId: 'SOMETHING-ELSE' };
  const g = fakeGoogle();
  const { dir, data } = await scratch(c);
  try {
    const r = await run(['--data', data, '--out', dir, '--create'], g, inScratch(dir));
    assert.equal(r.code, 1);
    assert.match(r.err, /differs from the resolved folder/);
    assert.deepEqual(writes(g.calls), []);
  } finally { await rm(dir, { recursive: true }); }
});

test('--base is refused and points at --source', () => {
  assert.throws(() => parseArgs(['--data', 'x', '--base', 'FORMID']), /--base is now --source/);
});




// ---------- Forms client and the publish and responder checks ----------

test('a 2xx Forms answer that is not JSON says the write may have succeeded (never a silent success)', async () => {
  const client = formsClient({ fetch: async () => ({ ok: true, status: 200, text: async () => '<html>oops</html>' }), token: async () => TOKEN });
  await assert.rejects(client.batchUpdate(FORM_ID, []), (e) => /body that is not JSON: the write may have succeeded/.test(e.message) && !e.message.includes(TOKEN));
});

test('a Forms call with no answer (timeout) says the write may have succeeded, and every call carries an abort signal', async () => {
  const signals = [];
  const fetch = async (url, init) => {
    signals.push(init.signal);
    const e = new Error('The operation was aborted due to timeout');
    e.name = 'TimeoutError';
    throw e;
  };
  const client = formsClient({ fetch, token: async () => TOKEN });
  await assert.rejects(client.create({ info: { title: 'T' } }), (e) => /got no answer \(TimeoutError\): the write may have succeeded/.test(e.message));
  assert.ok(signals[0] instanceof AbortSignal);
});

test('a Forms error text that echoes the bearer token is redacted before it is thrown', async () => {
  const client = formsClient({
    fetch: async () => ({ ok: false, status: 403, text: async () => JSON.stringify({ error: { message: `denied for ${TOKEN}` } }) }),
    token: async () => TOKEN,
  });
  await assert.rejects(client.get(FORM_ID), (e) => e.message.includes('[redacted]') && !e.message.includes(TOKEN));
});

test('isPublished needs both flags; responderUrl accepts only an https docs.google.com/forms/ link', () => {
  assert.equal(isPublished({ publishSettings: { publishState: { isPublished: true, isAcceptingResponses: true } } }), true);
  assert.equal(isPublished({ publishSettings: { publishState: { isPublished: true, isAcceptingResponses: false } } }), false);
  assert.equal(isPublished({}), false);
  assert.equal(responderUrl(RESPONDER), RESPONDER);
  for (const bad of [undefined, 'not a url', 'http://docs.google.com/forms/x', 'https://evil.example/forms/x', 'https://docs.google.com/spreadsheets/d/x']) {
    assert.throws(() => responderUrl(bad), /responder URL|no valid responder URL/, String(bad));
  }
});




// ---------- file confinement ----------

test('--out outside pr/ is refused before any network call (the output holds form URLs and must stay gitignored)', async () => {
  const g = fakeGoogle();
  const { dir, data } = await scratch(DEC9);
  try {
    const r = await run(['--data', data, '--out', '/etc'], g, { roots: { out: [path.join(dir, 'pr')], data: [dir] } });
    assert.equal(r.code, 1);
    assert.match(r.err, /--out .* is outside the allowed folder/);
    assert.equal(g.calls.length, 0);
  } finally { await rm(dir, { recursive: true }); }
});

test('--out through a symlink that leaves pr/ is refused (realpath check)', async () => {
  const g = fakeGoogle();
  const { dir, data } = await scratch(DEC9);
  try {
    const outside = await realpath(await mkdtemp(path.join(os.tmpdir(), 'jho-outside-')));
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
  const { dir, data } = await scratch(withSource(DEC9));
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

test('parseArgs: --create and --dry-run together, unknown flags and a missing --data are errors; defaults are a dry run', () => {
  assert.throws(() => parseArgs(['--data', 'x', '--create', '--dry-run']), /mutually exclusive/);
  assert.throws(() => parseArgs(['--data', 'x', '--send']), /unknown argument/);
  assert.throws(() => parseArgs([]), /--data/);
  assert.deepEqual(parseArgs(['--data', 'x']).create, false);
  assert.equal(parseArgs(['--data', 'x', '--collect-email', 'no']).collectEmail, false);
});

test('the spec file that the form is built from is the one under reference/', () => {
  assert.equal(SPEC_FILE, path.join(HERE, 'reference', 'interest-form.spec.json'));
  assert.equal(SPEC.items.length, 9, 'eight questions plus the optional "next cycles" question');
});
