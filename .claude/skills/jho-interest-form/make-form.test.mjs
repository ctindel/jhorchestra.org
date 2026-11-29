/**
 * Tests for jho-interest-form (build from scratch). Run: node --test .claude/skills/jho-interest-form/*.test.mjs
 * No network and no credentials: every Google call goes through a fake fetch, and tokens are fake strings.
 *
 * Why: the interest form is set up once per concert and the respondents see it. The skill must (a) build a form
 * whose text matches what the Dec 9 2026 form said, except for this concert's own strings, (b) never copy a file,
 * (c) make the writes in the documented order and no others, (d) make zero writes in a dry run, (e) refuse to create
 * a second form or sheet for the same concert, and (f) publish the form before it hands out the link.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile, rm, readdir, symlink, realpath, mkdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as drv from '../jho-drive/drive.mjs';
import {
  planForm, buildValues, main, parseArgs, formsClient, FORM_CONFIG, SPEC, SPEC_FILE, extractTokens, fill, verifyForm,
  isPublished, responderUrl, dryRunGuard, STATE_FILE,
} from './make-form.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BASE = JSON.parse(await readFile(path.join(HERE, 'fixtures/base-form.2026-12-09.json'), 'utf8'));
const DEC9 = JSON.parse(await readFile(path.join(HERE, 'fixtures/cycle.2026-12-09.json'), 'utf8'));
const FOLDERS = await drv.loadFolders();
const PARENT = FOLDERS.patterns.seasonConcertParent.ids['2026-2027'];
const TOKEN = 'ya29.SECRET-TOKEN-DO-NOT-PRINT';
const FOLDER_ID = 'FOLDERX00001';
const ROOT_PARENT = 'MYDRIVE-ROOT';
const EXTRA_PARENT = 'OTHERPARENT1';
const FORM_ID = 'NEWFORM000001';
const SHEET_ID = 'NEWSHEET00001';
const RESPONDER = 'https://docs.google.com/forms/d/e/PUBLIC/viewform';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const FORM_MIME = 'application/vnd.google-apps.form';
const ID_RE = /^[A-Za-z0-9_-]{10,}$/;
const DEC9_FOLDER = 'December 9 2026 Concert';
const DEC9_TITLE = 'Wed. 12/9/2026 Jackson Heights Orchestra (JHO) Concert Interest Form';
const DEC9_DRIVE = '12.09.2026 JHO Concert Interest Form';
const DEC9_SHEET = `${DEC9_TITLE} (Responses)`;
const clone = (x) => structuredClone(x);

/** A hypothetical Sunday July 11 2027 outdoor concert: summer variant (no dress), every date and the venue differ. */
function jul2027() {
  const c = clone(DEC9);
  Object.assign(c, { iso: '2027-07-11', dayname: 'Sunday', time: '6:00 PM', doors: 'Doors 5:00 PM' });
  c.venue = { name: 'Travers Park', address: '34-65 78th St, Jackson Heights' };
  c.conductor = { name: 'Wenqi Li', title: 'Assistant Conductor' };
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

const questionsOf = (plan) => plan.items.map((it) => ({
  title: it.title,
  required: !!it.questionItem.question.required,
  options: (it.questionItem.question.choiceQuestion?.options ?? []).map((o) => o.value ?? '(Other)'),
}));
const optionsOf = (plan, re = /^Rehearsals are on/) =>
  plan.items.find((it) => re.test(it.title)).questionItem.question.choiceQuestion.options.map((o) => o.value ?? '(Other)');


/**
 * The batchUpdate shapes this skill sends, checked as the Forms API would check them: one kind per request, the mask
 * names the field that is written, and no field outside the mask. Applies each request to the form in order. Throws on
 * anything the API would refuse (the fake turns that into a 400).
 */
function applyRequests(form, requests) {
  assert.ok(Array.isArray(requests), 'requests must be an array');
  requests.forEach((r, n) => {
    const keys = Object.keys(r);
    if (keys.length !== 1) throw new Error(`request ${n} must have exactly one kind, has ${keys.join(',')}`);
    const [kind] = keys;
    const body = r[kind];
    if (kind === 'updateFormInfo') {
      if (body.updateMask !== 'description') throw new Error(`updateFormInfo mask must be "description", got "${body.updateMask}"`);
      if (Object.keys(body.info ?? {}).join(',') !== 'description') throw new Error('updateFormInfo.info may carry only description');
      form.info.description = body.info.description;
    } else if (kind === 'updateSettings') {
      if (body.updateMask !== 'emailCollectionType') throw new Error(`updateSettings mask must be "emailCollectionType", got "${body.updateMask}"`);
      if (Object.keys(body.settings ?? {}).join(',') !== 'emailCollectionType') throw new Error('updateSettings.settings may carry only emailCollectionType');
      if (!['RESPONDER_INPUT', 'DO_NOT_COLLECT'].includes(body.settings.emailCollectionType)) throw new Error('bad emailCollectionType');
      form.settings.emailCollectionType = body.settings.emailCollectionType;
    } else if (kind === 'createItem') {
      const idx = body.location?.index;
      if (!Number.isInteger(idx) || idx < 0 || idx > form.items.length) throw new Error(`createItem index ${idx} is out of range`);
      if (typeof body.item?.title !== 'string' || !body.item.title) throw new Error('createItem needs a title');
      const q = body.item.questionItem?.question;
      if (!q || typeof q.required !== 'boolean') throw new Error('createItem needs question.required as a boolean');
      const types = ['textQuestion', 'choiceQuestion'].filter((k) => k in q);
      if (types.length !== 1) throw new Error('a question is exactly one of textQuestion or choiceQuestion');
      if (q.choiceQuestion) {
        if (!['CHECKBOX', 'RADIO'].includes(q.choiceQuestion.type)) throw new Error(`bad choice type ${q.choiceQuestion.type}`);
        if (!Array.isArray(q.choiceQuestion.options) || q.choiceQuestion.options.length === 0) throw new Error('a choice question needs options');
      }
      form.items.splice(idx, 0, { itemId: `ITEM${form.items.length}`, ...structuredClone(body.item) });
    } else throw new Error(`unsupported request ${kind}`);
  });
}

// ---------- the spec and the plan (no I/O) ----------

test('the rebuilt form reproduces the Dec 9 2026 form: title, Drive name, paragraphs and questions, except this concert\'s save-the-dates', () => {
  const plan = planForm(DEC9);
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
  const plan = planForm(DEC9);
  assert.ok(!plan.description.includes('2025-26'));
  assert.ok(plan.description.includes('2026-27'));
});

test('batchUpdate for a new form: description, then the email setting, then one createItem per question at index 0..n-1', () => {
  const plan = planForm(DEC9);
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
  const plan = planForm(DEC9);
  const form = { info: { title: plan.title, documentTitle: plan.driveName }, settings: { emailCollectionType: 'DO_NOT_COLLECT' }, items: [] };
  applyRequests(form, plan.requests);
  assert.equal(form.info.description, plan.description);
  assert.equal(form.settings.emailCollectionType, 'RESPONDER_INPUT');
  assert.deepEqual(verifyForm({ ...form, info: { ...form.info } }, plan), []);
});

test('verifyForm names each thing that differs, and reports nothing for a matching form', () => {
  const plan = planForm(DEC9);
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
  const opts = optionsOf(planForm(DEC9));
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
  assert.ok(planForm(none).blockers.some((b) => /exactly one non-skipped dress rehearsal/.test(b)));
  const two = clone(DEC9);
  two.rehearsals.push({ iso: '2026-12-07', kind: 'dress', skipped: false, note: '' });
  assert.ok(planForm(two).blockers.some((b) => /found 2/.test(b)));
});

test('summer cycle (variant summer, no dress) is valid: no dress option, no "Dress Rehearsal &" wording, the rehearsal location line reads from-to', () => {
  const plan = planForm(jul2027());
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
  const off = planForm(DEC9, { ...FORM_CONFIG, collectEmail: false, instrumentRequired: true });
  assert.equal(off.settings.emailCollectionType, 'DO_NOT_COLLECT');
  assert.deepEqual(off.requests[1].updateSettings.settings, { emailCollectionType: 'DO_NOT_COLLECT' });
  const instr = off.items.find((it) => /^What instrument/.test(it.title));
  assert.equal(instr.questionItem.question.required, true);
  const dflt = planForm(DEC9);
  assert.equal(dflt.items.find((it) => /^What instrument/.test(it.title)).questionItem.question.required, false);
});

test('the "which cycles next season" question is added only when config asks: before Comments, options from save-the-dates plus Other, season in the title', () => {
  assert.equal(planForm(DEC9).items.length, 8);
  const plan = planForm(DEC9, { ...FORM_CONFIG, extraCyclesQuestion: true });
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
  const plan = planForm(c);
  assert.ok(plan.blockers.some((b) => /rosterEta/.test(b)));
  assert.ok(plan.blockers.some((b) => /venue\.address/.test(b)));
  assert.ok(plan.blockers.some((b) => /\[\[MISSING: \.\.\.\]\] marker/.test(b)), plan.blockers.join(' | '));
});

test('a stale season label in the spec text is a blocker: the form must carry this concert\'s season only', () => {
  const stale = clone(SPEC);
  stale.text.lcNote += ' (Season 2025-26.)';
  const plan = planForm(DEC9, FORM_CONFIG, stale);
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
  const locations = planForm(c).description.split('\n\n')[3];
  assert.ok(locations.includes('Rehearsal Space from 10/13-12/1: Room 204 at a different school.'));
});


// ---------- the CLI, with a fake Google ----------

/**
 * Fake Google: Drive (folder lookup, concert-folder and My Drive root listing, move, sheet create) and Forms (create,
 * batchUpdate, get, setPublishSettings). It validates every request shape and mask and refuses what the real APIs
 * would refuse (400). It never echoes the plan back: the form it serves is whatever the requests built.
 * Options (each makes one call fail or answer oddly):
 *   startPublished  the form starts published (default: unpublished, as a new form may)
 *   publishRefused  setPublishSettings answers 403
 *   apply           false: batchUpdate is accepted but does nothing
 *   extraParent     the move leaves a second parent on the file
 *   sheetNoId       the sheet create answers without an id
 *   failCreate / failMove / failBatch / failSheet   that call answers with an error
 *   children        files in the concert folder;  rootFiles  files in My Drive root
 */
function fakeGoogle({
  folderName = DEC9_FOLDER, children = [], rootFiles = [], startPublished = false, publishRefused = false, apply = true,
  extraParent = false, sheetNoId = false, failCreate = false, failMove = false, failBatch = false, failSheet = false,
} = {}) {
  const calls = [];
  const state = { form: null, parents: new Map(), sheet: null, publishCalls: 0 };
  const fetch = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    const u = new URL(url);
    calls.push({ method, url: String(url), body: init.body ? JSON.parse(init.body) : undefined });
    const json = (obj, status = 200) => ({ ok: status < 300, status, text: async () => JSON.stringify(obj) });
    if (u.hostname === 'forms.googleapis.com') {
      if (method === 'POST' && u.pathname === '/v1/forms') {
        if (failCreate) return json({ error: { message: `quota exceeded for ${TOKEN}` } }, 429);
        const body = JSON.parse(init.body);
        const keys = Object.keys(body);
        if (keys.join(',') !== 'info' || Object.keys(body.info).some((k) => !['title', 'documentTitle'].includes(k))) {
          return json({ error: { message: 'forms.create takes info.title and info.documentTitle only' } }, 400);
        }
        state.form = {
          formId: FORM_ID, info: { title: body.info.title, documentTitle: body.info.documentTitle }, settings: { emailCollectionType: 'DO_NOT_COLLECT' },
          items: [], responderUri: RESPONDER,
          publishSettings: { publishState: { isPublished: startPublished, isAcceptingResponses: startPublished } },
        };
        state.parents.set(FORM_ID, [ROOT_PARENT]);
        return json({ formId: FORM_ID, info: state.form.info, responderUri: RESPONDER });
      }
      if (method === 'POST' && u.pathname === `/v1/forms/${FORM_ID}:batchUpdate`) {
        if (failBatch) return json({ error: { message: 'Invalid requests[2].createItem' } }, 400);
        if (apply) {
          try { applyRequests(state.form, JSON.parse(init.body).requests); } catch (e) { return json({ error: { message: e.message } }, 400); }
        }
        return json({});
      }
      if (method === 'POST' && u.pathname === `/v1/forms/${FORM_ID}:setPublishSettings`) {
        const body = JSON.parse(init.body);
        const ps = body.publishSettings?.publishState;
        if (body.updateMask !== 'publishState' || ps?.isPublished !== true || ps?.isAcceptingResponses !== true) {
          return json({ error: { message: 'setPublishSettings needs publishState {isPublished, isAcceptingResponses} with updateMask publishState' } }, 400);
        }
        state.publishCalls++;
        if (publishRefused) return json({ error: { message: 'forbidden' } }, 403);
        state.form.publishSettings = { publishState: { isPublished: true, isAcceptingResponses: true } };
        return json({ publishSettings: state.form.publishSettings });
      }
      if (method === 'GET' && u.pathname === `/v1/forms/${FORM_ID}`) return json(clone(state.form));
      return json({ error: { message: 'unexpected Forms call' } }, 404);
    }
    if (u.hostname === 'www.googleapis.com' && u.pathname.startsWith('/drive/v3/files')) {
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
/** Runs the CLI with the fake. outDir-based tests pass roots that cover the scratch folder. */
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
const inScratch = (dir) => ({ roots: { out: [dir], data: [dir] } });

test('dry run: zero writes (every call is a GET), the form content is printed, the plan is written (mode 0600), exit 0', async () => {
  const g = fakeGoogle();
  const { dir, data } = await scratch(DEC9);
  try {
    const r = await run(['--data', data, '--out', dir], g, inScratch(dir));
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(writes(g.calls), [], 'a dry run must not POST, PATCH or PUT anything');
    assert.match(r.out, /DRY RUN: interest form for 2026-12-09/);
    assert.match(r.out, /Full Name \[required, short text\]/);
    assert.match(r.out, new RegExp(`response sheet: "${DEC9_SHEET.replace(/[()]/g, '\\$&')}"`));
    assert.match(r.out, /Dry run only/);
    const planFile = path.join(dir, 'interest-form-plan.json');
    const plan = JSON.parse(await readFile(planFile, 'utf8'));
    assert.equal(plan.mode, 'dry-run');
    assert.equal(plan.sheetName, DEC9_SHEET);
    assert.equal(plan.destination.id, FOLDER_ID);
    assert.equal((await stat(planFile)).mode & 0o777, 0o600, 'the plan holds URLs: private to the user');
  } finally { await rm(dir, { recursive: true }); }
});

test('the dry-run guard refuses every write before it leaves the process, through the Drive helpers too', async () => {
  const seen = [];
  const inner = async (url, init = {}) => { seen.push(init.method ?? 'GET'); return { ok: true, status: 200, text: async () => JSON.stringify({ parents: [ROOT_PARENT] }) }; };
  const guard = dryRunGuard(inner);
  await assert.rejects(async () => guard('https://www.googleapis.com/drive/v3/files', { method: 'POST' }), /dry run refused POST/);
  await assert.rejects(drv.moveFile(FORM_ID, FOLDER_ID, { fetch: guard, token: async () => TOKEN }), /dry run refused PATCH/);
  await assert.rejects(drv.createSpreadsheet('N', FOLDER_ID, { fetch: guard, token: async () => TOKEN }), /dry run refused POST/);
  assert.deepEqual(seen, ['GET'], 'only the read (moveFile reads the parents) reached the network');
});

test('the read-only Forms client refuses any write before a request is made (the dry-run guard, Forms side)', async () => {
  let called = false;
  const client = formsClient({ fetch: async () => { called = true; return { ok: true, text: async () => '{}' }; }, token: async () => 'x', readOnly: true });
  await assert.rejects(client.create({ info: { title: 'T' } }), /read-only Forms client refused POST/);
  await assert.rejects(client.batchUpdate(FORM_ID, []), /refused POST/);
  await assert.rejects(client.setPublishSettings(FORM_ID), /refused POST/);
  assert.equal(called, false);
});

test('the token never appears in stdout, stderr or the plan file, including on an API error path', async () => {
  const g = fakeGoogle({ failCreate: true });
  const { dir, data } = await scratch(DEC9);
  try {
    const r = await run(['--data', data, '--out', dir, '--create'], g, inScratch(dir));
    assert.equal(r.code, 3);
    assert.ok(!r.out.includes(TOKEN) && !r.err.includes(TOKEN));
    assert.ok(!(await readFile(path.join(dir, 'interest-form-plan.json'), 'utf8')).includes(TOKEN));
    assert.ok(!(await readFile(path.join(dir, STATE_FILE), 'utf8')).includes(TOKEN));
  } finally { await rm(dir, { recursive: true }); }
});

test('--create happy path: create, move into the concert folder, batchUpdate, GET check, publish, sheet in the same folder; no copy', async () => {
  const g = fakeGoogle();
  const { dir, data } = await scratch(DEC9);
  try {
    const r = await run(['--data', data, '--out', dir, '--create'], g, inScratch(dir));
    assert.equal(r.code, 0, `${r.out}\n${r.err}`);
    const order = g.calls.map((c) => `${c.method} ${new URL(c.url).pathname}`);
    const at = (needle) => order.findIndex((x) => x.includes(needle));
    const create = at('POST /v1/forms');
    const move = at(`PATCH /drive/v3/files/${FORM_ID}`);
    const batch = at(`POST /v1/forms/${FORM_ID}:batchUpdate`);
    const verify = order.findIndex((x, i) => i > batch && x === `GET /v1/forms/${FORM_ID}`);
    const publish = at(`POST /v1/forms/${FORM_ID}:setPublishSettings`);
    const sheet = order.findIndex((x) => x === 'POST /drive/v3/files');
    assert.ok(create >= 0 && create < move && move < batch && batch < verify && verify < publish && publish < sheet, `order was: ${order.join(' | ')}`);
    assert.ok(!g.calls.some((c) => /\/copy\b/.test(c.url)), 'no file is copied');
    assert.deepEqual(g.calls[create].body, { info: { title: DEC9_TITLE, documentTitle: DEC9_DRIVE } });
    const moveUrl = new URL(g.calls[move].url);
    assert.equal(moveUrl.searchParams.get('addParents'), FOLDER_ID);
    assert.equal(moveUrl.searchParams.get('removeParents'), ROOT_PARENT);
    assert.deepEqual(g.state.parents.get(FORM_ID), [FOLDER_ID]);
    assert.deepEqual(g.calls[publish].body, { publishSettings: { publishState: { isPublished: true, isAcceptingResponses: true } }, updateMask: 'publishState' });
    assert.deepEqual(g.calls[sheet].body, { name: DEC9_SHEET, mimeType: drv.SHEET_MIME, parents: [FOLDER_ID] });
    assert.equal(g.calls[batch].body.requests.length, 2 + 8);
    assert.match(r.out, /CREATED: Wed\. 12\/9\/2026/);
    assert.match(r.out, /set by forms\.setPublishSettings/);
    assert.match(r.out, /MANUAL STEP \(the Forms API cannot link a response destination\)/);
    assert.match(r.out, /Responses > Link to Sheets > Select existing spreadsheet > "Wed\. 12\/9\/2026.*\(Responses\)"/);
    const values = JSON.parse(await readFile(path.join(dir, 'interest-form-announcement-values.json'), 'utf8'));
    assert.equal(values.formId, FORM_ID);
    assert.equal(values.responseSheetId, SHEET_ID);
    assert.equal(values.formUrl, RESPONDER);
    assert.equal(values.responseSheetUrl, `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit`);
    assert.equal((await stat(path.join(dir, 'interest-form-announcement-values.json'))).mode & 0o777, 0o600);
    const state = JSON.parse(await readFile(path.join(dir, STATE_FILE), 'utf8'));
    assert.equal(state.status, 'complete');
    assert.equal(state.formId, FORM_ID);
    assert.equal(state.sheetId, SHEET_ID);
    assert.deepEqual(state.steps, ['create', 'move', 'batchUpdate', 'verify', 'publish', 'sheet', 'values']);
  } finally { await rm(dir, { recursive: true }); }
});

test('a form that is already published is not republished (no setPublishSettings call)', async () => {
  const g = fakeGoogle({ startPublished: true });
  const { dir, data } = await scratch(DEC9);
  try {
    const r = await run(['--data', data, '--out', dir, '--create'], g, inScratch(dir));
    assert.equal(r.code, 0, r.err);
    assert.equal(g.state.publishCalls, 0);
  } finally { await rm(dir, { recursive: true }); }
});

test('an unpublished form that setPublishSettings cannot publish: exit 3, no values file, no sheet', async () => {
  const g = fakeGoogle({ publishRefused: true });
  const { dir, data } = await scratch(DEC9);
  try {
    const r = await run(['--data', data, '--out', dir, '--create'], g, inScratch(dir));
    assert.equal(r.code, 3);
    assert.match(r.err, /ERROR at step "publish"/);
    assert.match(r.err, /Publish it by hand/);
    assert.match(r.err, /HTTP 403/);
    assert.equal(sheetPosts(g.calls).length, 0, 'no sheet after an unpublished form');
    await assert.rejects(readFile(path.join(dir, 'interest-form-announcement-values.json'), 'utf8'), /ENOENT/, 'no values file for an unpublished form');
  } finally { await rm(dir, { recursive: true }); }
});

test('duplicate guard: a form with the same Drive name already in the concert folder refuses before any write (exit 1)', async () => {
  const g = fakeGoogle({ children: [{ id: 'OLDFORM00001', name: DEC9_DRIVE, mimeType: FORM_MIME }] });
  const { dir, data } = await scratch(DEC9);
  try {
    const r = await run(['--data', data, '--out', dir, '--create'], g, inScratch(dir));
    assert.equal(r.code, 1);
    assert.match(r.out, /already has "12\.09\.2026 JHO Concert Interest Form" \(id OLDFORM00001/);
    assert.deepEqual(writes(g.calls), [], 'nothing is created when a same-named form exists');
  } finally { await rm(dir, { recursive: true }); }
});

test('duplicate guard: a leftover response sheet with the sheet name also refuses (exit 1, no writes)', async () => {
  const g = fakeGoogle({ children: [{ id: 'OLDSHEET00001', name: DEC9_SHEET, mimeType: drv.SHEET_MIME }] });
  const { dir, data } = await scratch(DEC9);
  try {
    const r = await run(['--data', data, '--out', dir, '--create'], g, inScratch(dir));
    assert.equal(r.code, 1);
    assert.match(r.out, /OLDSHEET00001/);
    assert.deepEqual(writes(g.calls), []);
  } finally { await rm(dir, { recursive: true }); }
});

test('duplicate guard also looks in My Drive root: a form left there by a failed move blocks a new create (exit 1)', async () => {
  const g = fakeGoogle({ rootFiles: [{ id: 'STRANDED0001', name: DEC9_DRIVE, mimeType: FORM_MIME }] });
  const { dir, data } = await scratch(DEC9);
  try {
    const r = await run(['--data', data, '--out', dir, '--create'], g, inScratch(dir));
    assert.equal(r.code, 1);
    assert.match(r.out, /My Drive \(outside the concert folder\) already has "12\.09\.2026 JHO Concert Interest Form" \(id STRANDED0001\)/);
    assert.deepEqual(writes(g.calls), []);
  } finally { await rm(dir, { recursive: true }); }
});

test('--create refuses before any write when the plan has blockers (missing values)', async () => {
  const c = clone(DEC9);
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
  const c = clone(DEC9);
  delete c.interestForm.sendIso;
  delete c.interestForm.deadlineIso;
  const { dir, data } = await scratch(c);
  try {
    const g1 = fakeGoogle();
    const r1 = await run(['--data', data, '--out', dir, '--create'], g1, inScratch(dir));
    assert.equal(r1.code, 1);
    assert.match(r1.err, /warning\(s\) above/);
    assert.deepEqual(writes(g1.calls), []);
    const g2 = fakeGoogle();
    const r2 = await run(['--data', data, '--out', dir, '--create', '--accept-warnings'], g2, inScratch(dir));
    assert.equal(r2.code, 0, r2.err);
  } finally { await rm(dir, { recursive: true }); }
});

test('forms.create fails: exit 3, the request is not retried, and the output says a write may have happened in My Drive', async () => {
  const g = fakeGoogle({ failCreate: true });
  const { dir, data } = await scratch(DEC9);
  try {
    const r = await run(['--data', data, '--out', dir, '--create'], g, inScratch(dir));
    assert.equal(r.code, 3);
    assert.equal(g.calls.filter((c) => c.method === 'POST' && c.url.includes('/v1/forms')).length, 1, 'a POST is never retried');
    assert.equal(writes(g.calls).length, 1);
    assert.match(r.err, /ERROR at step "create"/);
    assert.match(r.err, /A write may have happened/);
  } finally { await rm(dir, { recursive: true }); }
});

test('the move fails: exit 3; the output says the form may still be in My Drive, and nothing is patched or sheeted', async () => {
  const g = fakeGoogle({ failMove: true });
  const { dir, data } = await scratch(DEC9);
  try {
    const r = await run(['--data', data, '--out', dir, '--create'], g, inScratch(dir));
    assert.equal(r.code, 3);
    assert.match(r.err, /ERROR at step "move"/);
    assert.match(r.err, /may still be in My Drive, not in "December 9 2026 Concert"/);
    assert.ok(!g.calls.some((c) => c.url.includes(':batchUpdate')), 'no content is written to a form that is not in the folder');
    assert.equal(sheetPosts(g.calls).length, 0);
  } finally { await rm(dir, { recursive: true }); }
});

test('the move leaves an extra parent: exit 3 with "moved, but parents are [..]" (not a claim it was never moved)', async () => {
  const g = fakeGoogle({ extraParent: true });
  const { dir, data } = await scratch(DEC9);
  try {
    const r = await run(['--data', data, '--out', dir, '--create'], g, inScratch(dir));
    assert.equal(r.code, 3);
    assert.match(r.err, /ERROR at step "moved-parents"/);
    assert.match(r.err, new RegExp(`moved, but parents are \\[${FOLDER_ID}, ${EXTRA_PARENT}\\]`));
    assert.doesNotMatch(r.err, /NOT in|NOT moved/);
    assert.ok(!g.calls.some((c) => c.url.includes(':batchUpdate')), 'no content is written to a form with the wrong parents');
  } finally { await rm(dir, { recursive: true }); }
});

test('batchUpdate fails: exit 3, the form id and edit URL are printed, the form is named as in the folder with missing content', async () => {
  const g = fakeGoogle({ failBatch: true });
  const { dir, data } = await scratch(DEC9);
  try {
    const r = await run(['--data', data, '--out', dir, '--create'], g, inScratch(dir));
    assert.equal(r.code, 3);
    assert.match(r.err, /ERROR at step "batchUpdate"/);
    assert.match(r.err, new RegExp(`form id ${FORM_ID} \\(https://docs\\.google\\.com/forms/d/${FORM_ID}/edit\\) is in "December 9 2026 Concert"`));
    assert.match(r.err, /Fix or delete it by hand/);
    assert.equal(sheetPosts(g.calls).length, 0, 'no sheet');
  } finally { await rm(dir, { recursive: true }); }
});

test('verification mismatch (the batch had no effect): exit 3, no publish, no sheet', async () => {
  const g = fakeGoogle({ apply: false });
  const { dir, data } = await scratch(DEC9);
  try {
    const r = await run(['--data', data, '--out', dir, '--create'], g, inScratch(dir));
    assert.equal(r.code, 3);
    assert.match(r.err, /does not match the plan in: description, emailCollectionType, questions/);
    assert.equal(g.state.publishCalls, 0);
    assert.equal(sheetPosts(g.calls).length, 0, 'no sheet');
  } finally { await rm(dir, { recursive: true }); }
});

test('the sheet response has no id: exit 3, the output says the sheet MAY exist and to check the folder first, and no values file', async () => {
  const g = fakeGoogle({ sheetNoId: true });
  const { dir, data } = await scratch(DEC9);
  try {
    const r = await run(['--data', data, '--out', dir, '--create'], g, inScratch(dir));
    assert.equal(r.code, 3);
    assert.match(r.err, /ERROR at step "sheet"/);
    assert.match(r.err, /the sheet may exist, so check the folder first for "Wed\. 12\/9\/2026.*\(Responses\)"/);
    assert.doesNotMatch(r.err, /NOT created/);
    await assert.rejects(readFile(path.join(dir, 'interest-form-announcement-values.json'), 'utf8'), /ENOENT/);
  } finally { await rm(dir, { recursive: true }); }
});

test('the sheet request fails: exit 3 with the same "may exist" advice; the form stays published', async () => {
  const g = fakeGoogle({ failSheet: true });
  const { dir, data } = await scratch(DEC9);
  try {
    const r = await run(['--data', data, '--out', dir, '--create'], g, inScratch(dir));
    assert.equal(r.code, 3);
    assert.match(r.err, /is complete, published and in "December 9 2026 Concert"/);
    assert.match(r.err, /the sheet may exist, so check the folder first/);
    assert.doesNotMatch(r.err, /NOT created/);
  } finally { await rm(dir, { recursive: true }); }
});

test('a values-file write that fails (symlink in the way): exit 3, the ids are printed to record by hand, the link target is untouched', async () => {
  const g = fakeGoogle();
  const { dir, data } = await scratch(DEC9);
  try {
    const victim = path.join(dir, 'victim.txt');
    await writeFile(victim, 'keep');
    await symlink(victim, path.join(dir, 'interest-form-announcement-values.json'));
    const r = await run(['--data', data, '--out', dir, '--create'], g, inScratch(dir));
    assert.equal(r.code, 3);
    assert.match(r.err, /ERROR at step "values"/);
    assert.match(r.err, new RegExp(`form id ${FORM_ID}.*and sheet id ${SHEET_ID} exist`));
    assert.match(r.err, /record these ids by hand/);
    assert.equal(await readFile(victim, 'utf8'), 'keep');
  } finally { await rm(dir, { recursive: true }); }
});

test('a state file from an earlier --create: --create refuses (exit 1) and says how to clear it; dry run only notes it', async () => {
  const { dir, data } = await scratch(DEC9);
  try {
    await writeFile(path.join(dir, STATE_FILE), JSON.stringify({ status: 'in-progress', formId: FORM_ID, steps: ['create'] }));
    const g1 = fakeGoogle();
    const r1 = await run(['--data', data, '--out', dir, '--create'], g1, inScratch(dir));
    assert.equal(r1.code, 1);
    assert.match(r1.out, /records an earlier --create for this concert \(status in-progress; form NEWFORM000001/);
    assert.match(r1.out, /delete or move that state file/);
    assert.deepEqual(writes(g1.calls), []);
    const g2 = fakeGoogle();
    const r2 = await run(['--data', data, '--out', dir], g2, inScratch(dir));
    assert.equal(r2.code, 0, r2.err);
    assert.match(r2.out, /NOTE: [\s\S]*--create will refuse until that state file is removed/);
  } finally { await rm(dir, { recursive: true }); }
});

test('a failed run leaves a state file that blocks the next --create (state records the form id)', async () => {
  const g = fakeGoogle({ failBatch: true });
  const { dir, data } = await scratch(DEC9);
  try {
    const r1 = await run(['--data', data, '--out', dir, '--create'], g, inScratch(dir));
    assert.equal(r1.code, 3);
    const st = JSON.parse(await readFile(path.join(dir, STATE_FILE), 'utf8'));
    assert.equal(st.status, 'in-progress');
    assert.equal(st.formId, FORM_ID);
    assert.deepEqual(st.steps, ['create', 'move']);
    const r2 = await run(['--data', data, '--out', dir, '--create'], fakeGoogle(), inScratch(dir));
    assert.equal(r2.code, 1, 'the re-run is refused until the state file is dealt with');
  } finally { await rm(dir, { recursive: true }); }
});

test('a symlink where the state file goes is refused: exit 1, nothing created', async () => {
  const g = fakeGoogle();
  const { dir, data } = await scratch(DEC9);
  try {
    await symlink(path.join(dir, 'elsewhere.json'), path.join(dir, STATE_FILE));
    // The prior-state check sees the link and refuses first; a dangling link is refused by the refusal path too.
    const r = await run(['--data', data, '--out', dir, '--create'], g, inScratch(dir));
    assert.equal(r.code, 1);
    assert.deepEqual(writes(g.calls), []);
  } finally { await rm(dir, { recursive: true }); }
});

test('missing concert folder: stop with exit 2 and no write; never another concert\'s folder', async () => {
  const g = fakeGoogle({ folderName: 'December 2 2026 Concert' });
  const { dir, data } = await scratch(jul2027());
  try {
    const r = await run(['--data', data, '--create'], g);
    assert.equal(r.code, 2);
    assert.match(r.err, /STOP: no folder named "July 11 2027 Concert"/);
    assert.deepEqual(writes(g.calls), []);
    assert.deepEqual(await readdir(dir), ['cycle.json']);
  } finally { await rm(dir, { recursive: true }); }
});

test('cycle.drive.concertFolderId that disagrees with the resolved folder stops the run with no write', async () => {
  const c = clone(DEC9);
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

test('--base is refused: nothing is copied, so there is no clone source to choose', () => {
  assert.throws(() => parseArgs(['--data', 'x', '--base', 'FORMID']), /--base was removed/);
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
  const { dir, data } = await scratch(DEC9);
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
