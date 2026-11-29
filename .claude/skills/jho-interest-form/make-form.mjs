/**
 * jho-interest-form: set up the concert-cycle interest Google Form for a new concert.
 *
 *   node .claude/skills/jho-interest-form/make-form.mjs --data <cycle.json> [--source <formId>] [--create]
 *   node .claude/skills/jho-interest-form/make-form.mjs --data <cycle.json> --from-scratch [--create]
 *
 * DEFAULT: CLONE the most recent interest form (its settings and any script bound to it come along), then patch the
 * copy's text. The source id is cycle.json interestForm.sourceFormId or --source; a missing id stops the run (ask).
 * --from-scratch builds a new form from reference/interest-form.spec.json instead: nothing is copied.
 *
 * DEFAULT IS A DRY RUN. It reads the source form (GET), resolves the concert folder (GET), lists the folder and My Drive
 * root for the same names (GET), prints the changes, and writes interest-form-plan.json. No write request.
 *
 * --create runs these steps once each. Nothing is retried. A failed step stops the run (exit 3: a write may have
 * happened). A state file (interest-form-state.json) is written before the first write and after each step; while it
 * exists, --create refuses.
 *   clone:        1. files.copy of the source, parents = [concert folder]: one call, the copy is born in the folder
 *                 2. GET the copy; refuse (exit 3) if it is linked to any response sheet, the old one included
 *                 3. batchUpdate on the COPY (text patch), GET and compare with the plan
 *   from-scratch: 1. forms.create   2. move into the folder   3. batchUpdate   4. GET and compare
 *   both:         4/5. setPublishSettings only when the form is not yet published and accepting responses
 *                 6. a NEW empty response sheet in the folder (files.create, no Sheets API)
 *                 7. the announcement values file (only now) and the post-create checklist, printed for the user
 * The Forms API cannot link a response sheet: "Link to Sheets" is a manual step, and the add-on / triggers of a copy must
 * be checked by hand (the checklist says how).
 *
 * Never: submits responses, sends email, reads or edits an existing form or sheet beyond reading the source, prints or
 * stores a token. Every network call goes through the injectable `fetch` / `driveToken` / `formsToken` options.
 */
import { readFile, mkdir, lstat, realpath, open } from 'node:fs/promises';
import { readFileSync, constants as FS } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SCOPE, FORMS_SCOPE, REQUEST_TIMEOUT_MS, tokenProvider, findConcertFolder, listChildren, listNamed, moveFile, copyFile, createSpreadsheet,
  parseIsoDate, seasonKey, ConcertFolderError, plain, assertId, redact, isNoAnswer,
} from '../jho-drive/drive.mjs';

/** The state file next to the plan: its presence means an earlier --create ran for this concert. */
export const STATE_FILE = 'interest-form-state.json';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../..');
/** The question set and the fixed paragraphs. Wording is edited here, not in code. */
export const SPEC_FILE = path.join(HERE, 'reference', 'interest-form.spec.json');
export const SPEC = JSON.parse(readFileSync(SPEC_FILE, 'utf8'));

/**
 * Knobs. Every default is pending the leadership-committee group call; the plan output flags them.
 * Override per run with --collect-email yes|no, --instrument-required, --extra-cycles-question.
 */
export const FORM_CONFIG = {
  /** Collect the responder's email (Forms setting). The Dec 9 2026 form did (RESPONDER_INPUT). */
  collectEmail: true,
  /** Instrument question required? Optional on the Dec 9 2026 form. */
  instrumentRequired: false,
  /** Include the "which cycles next season" question (Jul 2026 form). Only when the user asks. */
  extraCyclesQuestion: false,
  /** Announcement is sent this many days before the concert (Dec/Mar 119-126, May 89). */
  sendLeadDays: 119,
  /** Reply deadline is this many days after the send (7-8 observed). cycle.json values win when present. */
  deadlineDays: 7,
  /** Reminder email this many days after the send. */
  reminderDays: 6,
  /** Used when cycle.rehearsal.time is not a clock range such as '7:15-9:45pm'. */
  rehearsalTime: '7:15-9:45pm',
  /** Sectionals were never labelled on past forms: they read '<M/D> rehearsal'. Set e.g. ' (sectionals)' to label. */
  sectionalsSuffix: '',
  /** Concerts in these months are the last of the season: save-the-dates are for the NEXT season (Jul 2026 form). */
  seasonEndMonths: [6, 7],
};

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MISSING = (what) => `[[MISSING: ${what}]]`;
const FORMS = 'https://forms.googleapis.com/v1/forms';
const MONTH_RE = MONTHS.join('|');

// ---------- small pure helpers ----------

const dow = (iso) => { const { y, m, d } = parseIsoDate(iso); return DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]; };
const md = (iso) => { const { m, d } = parseIsoDate(iso); return `${m}/${d}`; };
const longDate = (iso) => { const { y, m, d } = parseIsoDate(iso); return `${MONTHS[m - 1]} ${d}, ${y}`; };
const mmddyyyy = (iso) => { const { y, m, d } = parseIsoDate(iso); return `${String(m).padStart(2, '0')}.${String(d).padStart(2, '0')}.${y}`; };
const shortSeason = (key) => `${key.slice(0, 4)}-${key.slice(7)}`;
export function addDays(iso, n) {
  const { y, m, d } = parseIsoDate(iso);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
/** '7:30 PM' -> '7:30pm', '7:00 PM' -> '7pm'. Null when it is not a clock time. */
function clock(text) {
  const m = /(\d{1,2}):(\d{2})\s*([AaPp][Mm])/.exec(String(text ?? ''));
  if (!m) return null;
  return `${Number(m[1])}${m[2] === '00' ? '' : `:${m[2]}`}${m[3].toLowerCase()}`;
}
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const hasToken = (text, tok) => new RegExp(`(?<![\\w/])${esc(tok)}(?![\\w/])`).test(text);
const words = (list) => (list.length <= 2 ? list.join(' and ') : `${list.slice(0, -1).join(', ')}, and ${list.at(-1)}`);

/** Fill {name} placeholders from vars. An unknown placeholder throws: spec text is never half-filled. */
export function fill(template, vars) {
  return template.replace(/\{(\w+)\}/g, (whole, key) => {
    if (!(key in vars)) throw new Error(`spec placeholder ${whole} has no value`);
    return String(vars[key]);
  });
}

/**
 * Strings that vary per concert (dates, venue, program, season, roster ETA). Used to check that the fixed spec text
 * carries no concert-specific string.
 */
export function extractTokens(text) {
  const out = new Set();
  const add = (re, group = 0) => { for (const m of text.matchAll(re)) out.add(m[group].trim()); };
  add(/\b\d{1,2}\/\d{1,2}\b/g);
  add(new RegExp(`(?:${MONTH_RE})\\s+\\d{1,2},\\s+\\d{4}`, 'g'));
  add(new RegExp(`(?:${MONTH_RE})\\s+\\d{1,2}\\b`, 'g'));
  add(/\b20\d\d-\d\d(?:\d\d)?\b/g);
  add(new RegExp(`\\b(?:early|mid|late)[ -](?:${MONTH_RE})\\b`, 'gi'));
  add(/\b\d{1,3}-\d{2,3} [A-Za-z0-9]+ (?:St|Street|Ave|Avenue|Blvd)\b/g);
  add(/Venue: (.+?)(?: in | at |$)/gm, 1);
  add(new RegExp(`the (${MONTH_RE}) cycle`, 'g'), 0);
  add(/^\s*-([A-Z][A-Z .'’-]*[A-Z]),/gm, 1);
  add(/^\s*-[A-Z][A-Z .'’-]*[A-Z], (.+?)(?: \(|$)/gm, 1);
  add(/featuring guest soloist, ([^,\n]+)/g, 1);
  add(/\b\d{1,2}(?::\d{2})?(?:-\d{1,2}(?::\d{2})?)?\s?[ap]m\b/gi);
  add(/\b(?:Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)s?\b/g);
  return out;
}

// ---------- cycle.json -> values ----------

/**
 * Everything the form text needs, from cycle.json. Missing required text becomes a [[MISSING: x]] marker AND a
 * blocker, so a dry run still shows the plan but --create refuses.
 * Optional cycle.interestForm keys (beyond the contract's sendIso/deadlineIso/saveTheDates): intro, venueText,
 * rosterEta, programExtras[], rehearsalSpaceText, title. Optional repertoire[i] keys: formComposer, formTitle, instrumentation, soloist.
 * @returns {{values: object, blockers: string[], warnings: string[]}}
 */
export function buildValues(cycle, config = FORM_CONFIG) {
  const blockers = [];
  const warnings = [];
  const need = (v, what) => { if (v === undefined || v === null || v === '') { blockers.push(`missing ${what}`); return MISSING(what); } return v; };
  const iso = cycle.iso;
  parseIsoDate(iso);
  const f = cycle.interestForm ?? {};
  const concertDow = dow(iso);

  // rehearsals
  const all = [...(cycle.rehearsals ?? [])].sort((a, b) => a.iso.localeCompare(b.iso));
  const live = all.filter((r) => !r.skipped);
  const dress = live.filter((r) => r.kind === 'dress');
  const regular = live.filter((r) => r.kind !== 'dress');
  if (regular.length === 0) blockers.push('cycle.rehearsals has no non-skipped regular rehearsal');
  // Summer/pops cycles (variant 'summer', or no variant and a Sunday concert, as the cycle skill infers) have no dress.
  const variant = cycle.variant ?? (dow(iso) === 'Sunday' ? 'summer' : 'standard');
  const summer = variant === 'summer';
  if (dress.length > 1 || (dress.length === 0 && !summer)) {
    blockers.push(`cycle.rehearsals needs exactly one non-skipped dress rehearsal for a standard cycle (found ${dress.length}); set variant "summer" if this cycle has none`);
  }
  if (dress[0] && live.at(-1) !== dress[0]) warnings.push('the dress rehearsal is not the last rehearsal');
  const firstReh = regular[0]?.iso ?? iso;
  const lastReh = regular.at(-1)?.iso ?? iso;
  const dressIso = dress[0]?.iso ?? null;

  // times
  const downbeat = clock(cycle.time);
  const call = clock(cycle.doors);
  if (!downbeat) blockers.push('cycle.time is not a clock time such as "7:30 PM"');
  if (!call) blockers.push('cycle.doors is not a clock time such as "Doors 7:00 PM" (call time)');
  const rtime = /^\d{1,2}:\d{2}-\d{1,2}:\d{2}\s*[ap]m$/i.test(cycle.rehearsal?.time ?? '') ? cycle.rehearsal.time.replace(/\s+/g, '') : config.rehearsalTime;
  const rehWeekday = cycle.rehearsal?.weekday || dow(firstReh);

  // send / deadline defaults
  let sendIso = f.sendIso;
  if (!sendIso) { sendIso = addDays(iso, -config.sendLeadDays); warnings.push(`interestForm.sendIso empty: defaulted to ${sendIso} (${config.sendLeadDays} days before the concert)`); }
  let deadlineIso = f.deadlineIso;
  if (!deadlineIso) { deadlineIso = addDays(sendIso, config.deadlineDays); warnings.push(`interestForm.deadlineIso empty: defaulted to ${deadlineIso} (${config.deadlineDays} days after send)`); }
  const deadlineLabel = `${dow(deadlineIso)}, ${md(deadlineIso)}`;

  // soloists and program
  const soloists = cycle.soloists ?? [];
  const attached = new Set();
  const programLines = (cycle.repertoire ?? []).map((r) => {
    const composer = r.formComposer ?? String(r.composer).trim().split(/\s+/).at(-1).toUpperCase();
    const title = r.formTitle ?? String(r.work).replace(/\s+—\s+/g, ' - ');
    let line = `   -${composer}, ${title}`;
    if (r.instrumentation) line += ` (${r.instrumentation})`;
    else warnings.push(`no instrumentation for "${plain(r.work, 60)}" (set repertoire[].instrumentation): its line has no instrument shorthand`);
    if (r.soloist) {
      const s = soloists.find((x) => x.name === r.soloist);
      if (!s) blockers.push(`repertoire soloist "${plain(r.soloist, 60)}" is not in cycle.soloists`);
      attached.add(r.soloist);
      line += ` - featuring guest soloist, ${r.soloist}${s?.instrument ? `, ${s.instrument.toLowerCase()}` : ''}`;
    }
    return line;
  });
  for (const x of f.programExtras ?? []) programLines.push(`   -${x}`);
  if (programLines.length === 0) warnings.push('no repertoire: the program paragraph is omitted');
  for (const s of soloists) if (!attached.has(s.name)) warnings.push(`soloist ${plain(s.name, 60)} is not attached to a work (set repertoire[].soloist): the program line will not say "featuring"`);

  // intro
  const cond = cycle.conductor ?? {};
  const condText = cond.name ? `${cond.title ? `our ${cond.title}, ` : ''}${cond.name}` : need('', 'conductor.name');
  const soloText = soloists.length ? `, with guest soloist${soloists.length > 1 ? 's' : ''} ${words(soloists.map((s) => `${s.name}${s.instrument ? ` (${s.instrument.toLowerCase()})` : ''}`))}` : '';
  const venueName = cycle.venue?.name ?? need('', 'venue.name');
  const intro = f.intro ?? `We are polling for our ${longDate(iso)} Jackson Heights Orchestra cycle at ${venueName}, conducted by ${condText}${soloText}.`;

  // venue
  let venueText = f.venueText;
  if (!venueText) {
    venueText = `${venueName} at ${cycle.venue?.address ?? need('', 'venue.address')}`;
    warnings.push('interestForm.venueText not set: venue line is "<name> at <address>" without city/state/zip (set venueText for the full line)');
  }

  // save the dates
  const sd = f.saveTheDates ?? [];
  const concertSeason = seasonKey(iso);
  const endOfSeason = config.seasonEndMonths.includes(parseIsoDate(iso).m);
  const saveSeasonKey = endOfSeason ? `${Number(concertSeason.slice(0, 4)) + 1}-${Number(concertSeason.slice(5)) + 1}` : concertSeason;
  const saveSeason = shortSeason(saveSeasonKey);
  if (sd.length === 0) warnings.push('interestForm.saveTheDates is empty: the save-the-dates paragraph is omitted');

  const values = {
    iso, concertDow, concertMd: md(iso), concertLong: longDate(iso), month: MONTHS[parseIsoDate(iso).m - 1],
    title: f.title ?? `${concertDow.slice(0, 3)}. ${parseIsoDate(iso).m}/${parseIsoDate(iso).d}/${parseIsoDate(iso).y} Jackson Heights Orchestra (JHO) Concert Interest Form`,
    driveName: `${mmddyyyy(iso)} JHO Concert Interest Form`,
    intro, firstReh, firstRehMd: md(firstReh), lastRehMd: md(lastReh), dressMd: dressIso ? md(dressIso) : null, summer, rehWeekday, rtime,
    call, downbeat, programLines, venueText, sendIso, deadlineIso, deadlineLabel,
    reminderIso: addDays(sendIso, config.reminderDays),
    rosterEta: need(f.rosterEta, 'interestForm.rosterEta (for example "in late September")'),
    saveTheDates: sd.map((s) => `-${String(s).replace(/^-+/, '')}`),
    saveSeason, saveSeasonKey, endOfSeason,
    rehearsals: live.map((r) => ({ iso: r.iso, kind: r.kind })),
    skipped: all.filter((r) => r.skipped).map((r) => ({ iso: r.iso, note: r.note ?? '' })),
    conductor: cond, soloists,
  };
  return { values, blockers, warnings };
}

/** The extra "next cycles" question's title, from the spec (the clone path needs it too). */
const extraCyclesTitle = (spec) => spec.items.find((i) => i.key === 'extraCycles').title;

// ---------- base form parsing ----------

/** Split the base description into its recognised paragraphs. Unrecognised structure is a blocker, never a guess. */
export function parseBaseDescription(desc) {
  const paras = String(desc).split('\n\n');
  const find = (re) => paras.find((p) => re.test(p));
  const p = {
    note: find(/^Note:/), locations: find(/^Locations:/), schedule: find(/^For (?:the|this) \w+ cycle/),
    reply: find(/^Please reply/), program: find(/^The program will be:/), save: find(/^Can't play in this concert cycle/),
  };
  const errors = [];
  for (const k of ['note', 'locations', 'schedule', 'reply']) if (!p[k]) errors.push(`base form description has no recognisable "${k}" paragraph`);
  const m = /^\s*-?\s*Rehearsal Space from \d{1,2}\/\d{1,2}-\d{1,2}\/\d{1,2}: (.*)$/m.exec(p.locations ?? '');
  if (p.locations && !m) errors.push('base form Locations paragraph has no "Rehearsal Space from M/D-M/D: ..." line');
  return { ...p, rehearsalTail: m?.[1], errors };
}

const REHEARSAL_OPT = /^\d{1,2}\/\d{1,2} (?:dress )?rehearsal/;
const findItem = (items, re) => items.findIndex((it) => re.test(it.title ?? ''));

// ---------- the plan ----------

/**
 * Build the patched form (info, settings, items), the batchUpdate requests, the human-readable change list and the
 * stale-string check. Pure: the base form object in, a plan out. Item ids come from the form passed in, so for
 * --create this is called again on the COPY (ids are re-issued by the copy).
 * @returns {object} plan
 */
export function planClone(baseForm, cycle, config = FORM_CONFIG, spec = SPEC) {
  const hardshipClause = spec.text.hardshipClause;
  const { values: v, blockers, warnings } = buildValues(cycle, config);
  const baseInfo = baseForm.info ?? {};
  const baseItems = baseForm.items ?? [];
  const bd = parseBaseDescription(baseInfo.description ?? '');
  blockers.push(...bd.errors);

  // description
  const paras = [];
  paras.push(v.intro);
  const schedulePara =
    `For the ${v.month} cycle, weekly ${v.rehWeekday} rehearsals will begin on ${v.rehWeekday}, ${v.firstRehMd} from ${v.rtime}, with the concert itself on ${v.concertDow}, ${v.concertMd} ` +
      `(call time is ${v.call}; downbeat is ${v.downbeat}). ${hardshipClause}`;
  paras.push(schedulePara);
  if (v.programLines.length) paras.push(`The program will be:\n${v.programLines.join('\n')}`);
  const variableLocations =
    `Rehearsal Space ${v.firstRehMd === v.lastRehMd ? `on ${v.firstRehMd}` : `from ${v.firstRehMd}-${v.lastRehMd}`}: ${cycle.interestForm?.rehearsalSpaceText ?? MISSING_IF(bd.rehearsalTail)}\n ${v.dressMd ? `${v.dressMd} Dress Rehearsal & ` : ''}${v.concertMd} Concert Day Venue: ${v.venueText}`;
  paras.push(`Locations: \n${variableLocations}`);
  const replyPara =
    `Please reply by ${v.deadlineLabel} indicating your interest and availability to play this ${v.concertMd} concert cycle, as well as providing all the relevant information below. ` +
      `We aim to be in touch to announce the roster with part assignments and a link to the sheet music folder ${v.rosterEta}. `;
  paras.push(replyPara);
  paras.push(bd.note ?? MISSING('base Note paragraph'));
  let savePara = '';
  if (v.saveTheDates.length) {
    const lead = v.endOfSeason ? `in our upcoming ${v.saveSeason} season` : `for the rest of this ${v.saveSeason} season`;
    savePara = `Can't play in this concert cycle? Save the dates for ${v.rehWeekday} evening rehearsals leading up to these concert dates ${lead}:\n${v.saveTheDates.join('\n')}`;
    paras.push(savePara);
  }
  const description = paras.join('\n\n');

  // items
  const items = structuredClone(baseItems);
  const changes = [];
  const requests = [];
  const touched = new Set();
  const edit = (idx, label, before, after) => { if (before !== after) changes.push({ label, before, after }); };

  const iInstr = findItem(items, /^What instrument/);
  const iReh = findItem(items, /^Rehearsals are on/);
  const iAvail = findItem(items, /^Are you available to perform/);
  const iComments = findItem(items, /^Comments/);
  for (const [i, what] of [[iInstr, 'instrument'], [iReh, 'rehearsals-missed'], [iAvail, 'availability'], [iComments, 'Comments']]) {
    if (i < 0) blockers.push(`base form has no "${what}" question: cannot patch it`);
  }

  if (iInstr >= 0) {
    const q = items[iInstr].questionItem.question;
    const before = !!q.required;
    if (before !== config.instrumentRequired) {
      if (config.instrumentRequired) q.required = true; else delete q.required;
      edit(iInstr, 'instrument question: required', String(before), String(config.instrumentRequired));
      touched.add(`${iInstr}:questionItem.question.required`);
    }
  }

  let optionsAfter = [];
  if (iReh >= 0) {
    const item = items[iReh];
    const q = item.questionItem.question.choiceQuestion;
    const oldOpts = q.options ?? [];
    const dressOld = oldOpts.map((o) => /dress rehearsal \((.+)\)\s*$/.exec(o.value ?? '')?.[1]).find(Boolean);
    const dressNote = dressOld ?? spec.text.dressNote;
    const rehLabels = v.rehearsals.map((r) => {
      const day = md(r.iso);
      if (r.kind === 'dress') return `${day} dress rehearsal (${dressNote})`;
      return `${day} rehearsal${r.kind === 'sectionals' ? config.sectionalsSuffix : ''}`;
    });
    const wnmIdx = oldOpts.findIndex((o) => /will not miss any rehearsals/i.test(o.value ?? ''));
    const wnm = wnmIdx >= 0 ? oldOpts[wnmIdx] : null;
    const tails = oldOpts.filter((o, i) => i !== wnmIdx && !REHEARSAL_OPT.test(o.value ?? ''));
    const rehOpts = rehLabels.map((value) => ({ value }));
    q.options = wnm && wnmIdx === 0 ? [wnm, ...rehOpts, ...tails] : wnm ? [...rehOpts, wnm, ...tails] : [...rehOpts, ...tails];
    optionsAfter = q.options.map((o) => o.value ?? '(Other)');
    edit(iReh, 'rehearsal options', oldOpts.map((o) => o.value ?? '(Other)').join(' | '), optionsAfter.join(' | '));
    const STEM_RE = /on \w+s from [^\s.]+/;
    if (!STEM_RE.test(item.title)) blockers.push(`could not patch the rehearsal question: ${STEM_RE} did not match ${JSON.stringify(plain(item.title, 120))}`);
    const stem = item.title.replace(STEM_RE, `on ${v.rehWeekday}s from ${v.rtime}`);
    edit(iReh, 'rehearsal question', item.title, stem);
    item.title = stem;
    touched.add(`${iReh}:title,questionItem.question.choiceQuestion.options`);
  }
  if (iAvail >= 0) {
    const item = items[iAvail];
    const title = `Are you available to perform the concert on ${v.concertDow}, ${v.concertLong}? (call time: ${v.call}; downbeat: ${v.downbeat})`;
    edit(iAvail, 'availability question', item.title, title);
    item.title = title;
    touched.add(`${iAvail}:title`);
  }

  // extra question (before Comments)
  let extra = null;
  let extraAt = -1;
  if (config.extraCyclesQuestion && iComments >= 0) {
    if (v.saveTheDates.length === 0) blockers.push('--extra-cycles-question needs interestForm.saveTheDates (they become the options)');
    extra = {
      title: extraCyclesTitle(spec).replace('{SEASON}', v.saveSeasonKey),
      questionItem: { question: { choiceQuestion: { type: 'CHECKBOX', options: [...v.saveTheDates.map((s) => ({ value: s.replace(/^-/, '') })), { isOther: true }] } } },
    };
    extraAt = iComments;
    changes.push({ label: 'NEW question before Comments', before: '(none)', after: `${extra.title}  [options: ${v.saveTheDates.map((s) => s.replace(/^-/, '')).join(' | ')} | Other]` });
  }

  // Requests use BASE indices (the extra question is created last, so nothing shifts before it). The returned
  // form, used for text checks, has the extra question spliced in.
  const finalItems = structuredClone(items);
  if (extra) finalItems.splice(extraAt, 0, { ...structuredClone(extra), itemId: '(new)' });

  // info + settings changes
  const emailType = config.collectEmail ? 'RESPONDER_INPUT' : 'DO_NOT_COLLECT';
  const baseEmail = baseForm.settings?.emailCollectionType ?? 'DO_NOT_COLLECT';
  if (baseEmail !== emailType) changes.push({ label: 'setting: emailCollectionType', before: baseEmail, after: emailType });
  edit(-1, 'form title (respondent-visible)', baseInfo.title, v.title);
  edit(-1, 'Drive file name', baseInfo.documentTitle ?? '', v.driveName);
  const KEYS = [['schedule', /^For (?:the|this) \w+ cycle/], ['program', /^The program will be:/], ['locations', /^Locations:/],
    ['reply', /^Please reply/], ['note', /^Note:/], ['save-the-dates', /^Can't play in this concert cycle/]];
  const keyOf = (text, i) => (i === 0 ? 'intro' : KEYS.find(([, re]) => re.test(text))?.[0] ?? `other-${i}`);
  const beforeBy = new Map(String(baseInfo.description ?? '').split('\n\n').map((t, i) => [keyOf(t, i), t]));
  const afterBy = new Map(paras.map((t, i) => [keyOf(t, i), t]));
  for (const key of new Set([...beforeBy.keys(), ...afterBy.keys()])) {
    if (beforeBy.get(key) !== afterBy.get(key)) changes.push({ label: `description: ${key}`, before: beforeBy.get(key) ?? '(none)', after: afterBy.get(key) ?? '(removed)' });
  }

  // requests
  if (baseInfo.title !== v.title || baseInfo.description !== description) {
    requests.push({ updateFormInfo: { info: { title: v.title, description }, updateMask: 'title,description' } });
  }
  if (baseEmail !== emailType) requests.push({ updateSettings: { settings: { emailCollectionType: emailType }, updateMask: 'emailCollectionType' } });
  for (const key of touched) {
    const [i, mask] = [Number(key.split(':')[0]), key.split(':')[1]];
    const same = JSON.stringify(items[i]) === JSON.stringify(baseItems[i]);
    if (same) continue;
    requests.push({ updateItem: { item: items[i], location: { index: i }, updateMask: mask } });
  }
  if (extra) requests.push({ createItem: { item: extra, location: { index: iComments } } });

  // stale-string check: strings of the BASE's concert that are not also strings of the NEW concert's own text
  const finalText = [v.title, description, ...finalItems.map((it) => it.title ?? ''),
    ...finalItems.flatMap((it) => it.questionItem?.question?.choiceQuestion?.options?.map((o) => o.value ?? '') ?? [])].join('\n');
  const baseText = [baseInfo.title, baseInfo.description, ...baseItems.map((it) => it.title ?? ''),
    ...baseItems.flatMap((it) => it.questionItem?.question?.choiceQuestion?.options?.map((o) => o.value ?? '') ?? [])].join('\n');
  const newOwn = [v.title, v.intro, schedulePara, v.programLines.join('\n'), variableLocations, replyPara, savePara,
    optionsAfter.join('\n'), iReh >= 0 ? items[iReh].title : '', `Venue: ${v.venueText}`, iAvail >= 0 ? items[iAvail].title : '', extra ? extra.title : ''].join('\n');
  const newTokens = extractTokens(newOwn);
  const staleAll = [...extractTokens(baseText)].filter((t) => !newTokens.has(t) && hasToken(finalText, t));
  // Dates that survive only inside inherited text (Note, hardship clause, rehearsal-space tail) are a warning; anywhere
  // the skill rewrites, or in question text/options, they are a blocker.
  let rewrittenText = finalText;
  for (const piece of [bd.note, hardshipClause, bd.rehearsalTail]) if (piece) rewrittenText = rewrittenText.split(piece).join('');
  const stale = staleAll.filter((t) => hasToken(rewrittenText, t));
  const staleInherited = staleAll.filter((t) => !stale.includes(t));
  if (stale.length) blockers.push(`stale strings from the base form remain in the patched form: ${stale.map((s) => JSON.stringify(plain(s, 60))).join(', ')}`);
  if (staleInherited.length) warnings.push(`previous-concert strings remain in inherited text (Note / hardship / rehearsal-space paragraph): ${staleInherited.map((s) => JSON.stringify(plain(s, 60))).join(', ')}. Edit the base form or check the wording`);
  for (const t of [v.title, v.driveName, description, finalText]) {
    if (t.includes('[[MISSING')) { blockers.push('the patched text still contains a [[MISSING: ...]] marker'); break; }
  }

  return {
    values: v, driveName: v.driveName, title: v.title, sheetName: `${v.title} (Responses)`, description, settings: { emailCollectionType: emailType },
    items: finalItems, requests, changes, blockers: [...new Set(blockers)], warnings: [...new Set(warnings)], stale,
    defaults: {
      collectEmail: config.collectEmail, instrumentRequired: config.instrumentRequired,
      extraCyclesQuestion: config.extraCyclesQuestion,
      flag: 'collect-email=yes, instrument optional and the base form choice are DEFAULTS pending the leadership group call',
    },
  };
}
/** The rehearsal-space tail, or a visible marker when the base had none (a blocker is already recorded). */
function MISSING_IF(tail) { return tail ?? MISSING('rehearsal space text from base'); }

// ---------- the plan: the form content, built from the spec ----------

/** One question as the Forms API sees it (no ids: the API assigns them). */
function renderItem(tpl, { v, config, vars, text }) {
  const question = structuredClone(tpl.question);
  const choice = question.choiceQuestion;
  if (choice) {
    choice.options = choice.options.flatMap((o) => {
      if (o.$rehearsals) {
        return v.rehearsals.map((r) => ({
          value: r.kind === 'dress' ? `${md(r.iso)} dress rehearsal (${text.dressNote})` : `${md(r.iso)} rehearsal${r.kind === 'sectionals' ? config.sectionalsSuffix : ''}`,
        }));
      }
      if (o.$saveTheDates) return v.saveTheDates.map((s) => ({ value: s.replace(/^-/, '') }));
      return [o];
    });
  }
  const required = tpl.requiredBy ? !!config[tpl.requiredBy] : !!tpl.required;
  return { title: fill(tpl.title, vars), questionItem: { question: { required, ...question } } };
}

/**
 * The form to create, from the cycle and the spec. Pure: no network. Returns the create body, the batchUpdate requests
 * (description, email setting, then one createItem per question, in order) and the human-readable content.
 * @returns {object} plan
 */
export function planFromScratch(cycle, config = FORM_CONFIG, spec = SPEC) {
  const { values: v, blockers, warnings } = buildValues(cycle, config);
  const text = spec.text;
  const rehearsalSpace = cycle.interestForm?.rehearsalSpaceText ?? text.rehearsalSpace;

  // description: the paragraphs in the order respondents read them
  const schedulePara =
    `For the ${v.month} cycle, weekly ${v.rehWeekday} rehearsals will begin on ${v.rehWeekday}, ${v.firstRehMd} from ${v.rtime}, with the concert itself on ${v.concertDow}, ${v.concertMd} ` +
      `(call time is ${v.call}; downbeat is ${v.downbeat}). ${text.hardshipClause}`;
  const programPara = v.programLines.length ? `The program will be:\n${v.programLines.join('\n')}` : '';
  const locationsPara =
    `Locations: \nRehearsal Space ${v.firstRehMd === v.lastRehMd ? `on ${v.firstRehMd}` : `from ${v.firstRehMd}-${v.lastRehMd}`}: ${rehearsalSpace}\n ` +
      `${v.dressMd ? `${v.dressMd} Dress Rehearsal & ` : ''}${v.concertMd} Concert Day Venue: ${v.venueText}`;
  const replyPara =
    `Please reply by ${v.deadlineLabel} indicating your interest and availability to play this ${v.concertMd} concert cycle, as well as providing all the relevant information below. ` +
      `We aim to be in touch to announce the roster with part assignments and a link to the sheet music folder ${v.rosterEta}. `;
  let savePara = '';
  if (v.saveTheDates.length) {
    const lead = v.endOfSeason ? `in our upcoming ${v.saveSeason} season` : `for the rest of this ${v.saveSeason} season`;
    savePara = `Can't play in this concert cycle? Save the dates for ${v.rehWeekday} evening rehearsals leading up to these concert dates ${lead}:\n${v.saveTheDates.join('\n')}`;
  }
  const description = [v.intro, schedulePara, programPara, locationsPara, replyPara, text.lcNote, savePara].filter(Boolean).join('\n\n');

  // questions
  if (config.extraCyclesQuestion && v.saveTheDates.length === 0) blockers.push('--extra-cycles-question needs interestForm.saveTheDates (they become the options)');
  const vars = {
    concertDow: v.concertDow, concertLong: v.concertLong, call: v.call, downbeat: v.downbeat,
    rehWeekday: v.rehWeekday, rtime: v.rtime, SEASON: v.saveSeasonKey,
  };
  const items = spec.items
    .filter((tpl) => !tpl.enabledBy || config[tpl.enabledBy])
    .map((tpl) => renderItem(tpl, { v, config, vars, text }));
  const optionValues = items.flatMap((it) => it.questionItem.question.choiceQuestion?.options?.map((o) => o.value ?? '(Other)') ?? []);

  // checks on the text: no leftover placeholder, and no season label other than this concert's
  const finalText = [description, ...items.map((it) => it.title), ...optionValues].join('\n');
  if ([v.title, v.driveName, finalText].some((t) => t.includes('[[MISSING'))) blockers.push('the form text still contains a [[MISSING: ...]] marker');
  const allowedSeasons = new Set([v.saveSeason, v.saveSeasonKey]);
  const badSeasons = [...new Set([...finalText.matchAll(/\b20\d\d-\d{2,4}\b/g)].map((m) => m[0]))].filter((s) => !allowedSeasons.has(s));
  if (badSeasons.length) {
    blockers.push(`season label(s) ${badSeasons.map((s) => JSON.stringify(s)).join(', ')} in the form text are not this concert's season (${v.saveSeason}): the spec text is stale`);
  }

  // the requests
  const emailType = config.collectEmail ? 'RESPONDER_INPUT' : 'DO_NOT_COLLECT';
  const requests = [
    { updateFormInfo: { info: { description }, updateMask: 'description' } },
    { updateSettings: { settings: { emailCollectionType: emailType }, updateMask: 'emailCollectionType' } },
    ...items.map((item, index) => ({ createItem: { item, location: { index } } })),
  ];

  return {
    values: v, title: v.title, driveName: v.driveName, sheetName: `${v.title} (Responses)`, description,
    settings: { emailCollectionType: emailType },
    createBody: { info: { title: v.title, documentTitle: v.driveName } },
    items, requests,
    blockers: [...new Set(blockers)], warnings: [...new Set(warnings)],
    defaults: {
      collectEmail: config.collectEmail, instrumentRequired: config.instrumentRequired,
      extraCyclesQuestion: config.extraCyclesQuestion,
      flag: 'collect-email and instrument-optional are DEFAULTS pending the leadership group call',
    },
  };
}

/** The part of a question that must match after the build: title, required, kind and option values. */
function sig(item) {
  const q = item.questionItem?.question ?? {};
  const kind = q.choiceQuestion ? `choice:${q.choiceQuestion.type}` : q.textQuestion ? (q.textQuestion.paragraph ? 'paragraph' : 'short') : '?';
  return { title: item.title ?? '', required: !!q.required, kind, options: (q.choiceQuestion?.options ?? []).map((o) => o.value ?? '(Other)') };
}

/**
 * Compare the form Google returns with the plan. Returns the names of what differs (empty when it matches).
 * @returns {string[]}
 */
export function verifyForm(got, plan) {
  const mismatches = [];
  if (got.info?.title !== plan.title) mismatches.push('title');
  if (got.info?.documentTitle !== plan.driveName) mismatches.push('documentTitle');
  if (got.info?.description !== plan.description) mismatches.push('description');
  if ((got.settings?.emailCollectionType ?? 'DO_NOT_COLLECT') !== plan.settings.emailCollectionType) mismatches.push('emailCollectionType');
  if (JSON.stringify((got.items ?? []).map(sig)) !== JSON.stringify(plan.items.map(sig))) mismatches.push('questions');
  return mismatches;
}

/** True when Google reports the form published and accepting responses. */
export function isPublished(form) {
  const s = form.publishSettings?.publishState;
  return s?.isPublished === true && s?.isAcceptingResponses === true;
}

/**
 * The responder URL, only when it is an https link under docs.google.com/forms/. Anything else is refused before it
 * is written to a file the email skill will read.
 * @returns {string} the URL
 */
export function responderUrl(value) {
  let url;
  try { url = new URL(String(value)); } catch {
    throw new Error('the form has no valid responder URL (none returned, or not a URL)');
  }
  if (url.protocol !== 'https:' || url.hostname !== 'docs.google.com' || !url.pathname.startsWith('/forms/')) {
    throw new Error(`the responder URL is not a docs.google.com form link: ${plain(value, 80)}`);
  }
  return url.href;
}

/**
 * The dry-run guard: any non-GET is refused before it leaves the process. Used for every Drive and Forms call in a dry run.
 * @returns {(url: string, init?: object) => Promise<any>}
 */
export function dryRunGuard(fetch) {
  return (url, init = {}) => {
    if ((init.method ?? 'GET') !== 'GET') throw new Error(`dry run refused ${init.method} ${new URL(url).pathname}`);
    return fetch(url, init);
  };
}

// ---------- Forms API client ----------

/**
 * Minimal Forms API client. `readOnly` makes any non-GET throw before a request is made (dry run). Every call has a
 * timeout; a call that gets no answer, or a 2xx answer that is not JSON, may still have written, and says so.
 */
export function formsClient({ fetch = globalThis.fetch, token, readOnly = false }) {
  async function call(method, url, body) {
    if (readOnly && method !== 'GET') throw new Error(`read-only Forms client refused ${method}`);
    const bearer = await token();
    const where = `Forms ${method} ${new URL(url).pathname}`;
    let res;
    let text;
    try {
      res = await fetch(url, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: { authorization: `Bearer ${bearer}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      text = await res.text();
    } catch (e) {
      if (!isNoAnswer(e)) throw e;
      throw new Error(`${where} got no answer (${plain(redact(e?.name ?? 'error', bearer), 60)}): the write may have succeeded, check Drive before re-running`);
    }
    if (!res.ok) {
      let detail = '';
      try { const m = JSON.parse(text)?.error?.message; if (m) detail = `: ${plain(redact(m, bearer))}`; } catch { /* status only */ }
      throw new Error(`${where} failed: HTTP ${res.status}${detail}`);
    }
    if (!text) return {};
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`${where} returned HTTP ${res.status} with a body that is not JSON: the write may have succeeded, check Drive before re-running`);
    }
  }
  const idPath = (formId) => encodeURIComponent(assertId(formId, 'form id'));
  return {
    create: (body) => call('POST', FORMS, body),
    get: (formId) => call('GET', `${FORMS}/${idPath(formId)}`),
    batchUpdate: (formId, requests) => call('POST', `${FORMS}/${idPath(formId)}:batchUpdate`, { includeFormInResponse: false, requests }),
    setPublishSettings: (formId) => call('POST', `${FORMS}/${idPath(formId)}:setPublishSettings`, {
      publishSettings: { publishState: { isPublished: true, isAcceptingResponses: true } },
      updateMask: 'publishState',
    }),
  };
}

// ---------- file confinement ----------

/** Output (plan, announcement values: they hold the form's edit/responder URLs) may only go under <repo>/pr/. */
export const DEFAULT_ROOTS = { out: [path.join(REPO, 'pr')], data: [path.join(REPO, 'pr'), path.join(HERE, 'fixtures')] };

/** realpath of p, or of its deepest existing ancestor plus the rest (the path may not exist yet). */
async function realish(p) {
  const abs = path.resolve(p);
  const rest = [];
  let cur = abs;
  for (;;) {
    try { return path.join(await realpath(cur), ...rest.reverse()); } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      const up = path.dirname(cur);
      if (up === cur) throw e;
      rest.push(path.basename(cur));
      cur = up;
    }
  }
}
async function confined(p, roots, what) {
  const real = await realish(p);
  for (const r of roots) {
    const root = await realish(r);
    if (real === root || real.startsWith(root + path.sep)) return real;
  }
  throw new Error(`${what} ${plain(p, 120)} is outside the allowed folder(s): ${roots.map((r) => path.relative(REPO, r) || r).join(', ')}`);
}
/**
 * Write a file without following or replacing a symlink. Mode 0600: the plan, the state and the values hold form and
 * sheet URLs, so they are private to the user.
 */
async function safeWrite(file, text) {
  try {
    const st = await lstat(file);
    if (!st.isFile()) throw new Error(`refusing to overwrite ${plain(file, 120)}: not a regular file (symlink?)`);
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const fh = await open(file, FS.O_WRONLY | FS.O_CREAT | FS.O_TRUNC | FS.O_NOFOLLOW, 0o600);
  try {
    await fh.chmod(0o600);
    await fh.writeFile(text);
  } finally { await fh.close(); }
}

/** The state of an earlier --create for this concert, or null when there is none. */
export async function priorState(outDir) {
  const file = path.join(outDir, STATE_FILE);
  try {
    await lstat(file);
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
  let s = {};
  try { s = JSON.parse(await readFile(file, 'utf8')); } catch { /* unreadable: reported as such */ }
  return {
    file,
    status: plain(s.status ?? 'unreadable', 40),
    formId: s.formId ? plain(s.formId, 60) : null,
    sheetId: s.sheetId ? plain(s.sheetId, 60) : null,
    steps: Array.isArray(s.steps) ? s.steps.map((x) => plain(x, 30)).join(', ') : '',
  };
}

// ---------- CLI ----------

export const PERSONNEL = 'personnel@jhorchestra.org';

/**
 * What a person must do by hand after the form exists. The add-on and its triggers do not reliably carry over to a copy,
 * so none of this is assumed to work until it has been checked once.
 * @returns {string[]}
 */
export function postCreateChecklist(sheetName, mode) {
  return [
    `1. Link the response sheet: open the new form > Responses > Link to Sheets > Select existing spreadsheet > "${plain(sheetName, 200)}". This replaces any old link.`,
    `2. Add-on / script: open the form's script editor (or Extensions > Apps Script) and confirm the ${PERSONNEL} response-notification script is present. Installable triggers and add-on authorization often do NOT carry over to a copy: authorize it once, check its trigger is installed, and check it points at the NEW sheet.`,
    `3. Submit ONE test response, confirm the notification arrives at ${PERSONNEL}, then delete that test response from Responses.`,
    mode === 'clone'
      ? '4. Settings: check the confirmation message and the one-response limit. A copy keeps the source form\'s values; compare them with the source form.'
      : "4. Settings: check the confirmation message and the one-response limit. The API cannot set them, so a new form has Google's defaults.",
  ];
}

export function parseArgs(argv) {
  const o = { create: false, dryRun: true, extraCycles: false, acceptWarnings: false, fromScratch: false };
  const take = (i, name) => { if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) throw new Error(`${name} needs a value`); return argv[i + 1]; };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--data') o.data = take(i++, a);
    else if (a === '--out') o.out = take(i++, a);
    else if (a === '--source') o.source = take(i++, a);
    else if (a === '--base') throw new Error('--base is now --source <formId>: the form to clone');
    else if (a === '--from-scratch') o.fromScratch = true;
    else if (a === '--collect-email') { const x = take(i++, a); if (!['yes', 'no'].includes(x)) throw new Error('--collect-email must be yes or no'); o.collectEmail = x === 'yes'; }
    else if (a === '--instrument-required') o.instrumentRequired = true;
    else if (a === '--extra-cycles-question') o.extraCycles = true;
    else if (a === '--accept-warnings') o.acceptWarnings = true;
    else if (a === '--create') o.create = true;
    else if (a === '--dry-run') o.dryRun = true;
    else throw new Error(`unknown argument: ${plain(a, 60)}`);
  }
  if (o.create && argv.includes('--dry-run')) throw new Error('--create and --dry-run are mutually exclusive');
  if (o.source && o.fromScratch) throw new Error('--source and --from-scratch are mutually exclusive');
  if (!o.data) throw new Error('--data <cycle.json> is required');
  return o;
}

function render(plan, ctx) {
  const L = [];
  const how = plan.mode === 'clone' ? `clone of ${plan.sourceFormId}` : 'from scratch, built from the spec';
  L.push(`${ctx.create ? 'CREATE' : 'DRY RUN'}: interest form for ${plan.values.iso} (${how})`);
  L.push(`  destination   : ${plain(ctx.folder.path, 300)} (${plain(ctx.folder.id, 60)})`);
  if (plan.mode === 'clone') L.push(`  source        : ${plain(plan.sourceFormId, 60)}, linked to response sheet: ${plan.sourceLinkedSheetId ? plain(plan.sourceLinkedSheetId, 60) : 'none'}`);
  L.push(`  form title   : ${plan.title}`);
  L.push(`  Drive name    : ${plan.driveName}`);
  L.push(`  response sheet: "${plan.sheetName}" (a NEW, empty sheet in the same folder)`);
  L.push(`  defaults      : collect email=${plan.defaults.collectEmail ? 'yes' : 'no'}, instrument ${plan.defaults.instrumentRequired ? 'required' : 'optional'} (pending group decision)`);
  if (plan.mode === 'clone') {
    L.push('', `CHANGES (${plan.changes.length}):`);
    for (const c of plan.changes) { L.push(`- ${c.label}`, `    before: ${JSON.stringify(c.before)}`, `    after : ${JSON.stringify(c.after)}`); }
    L.push('', `batchUpdate on the copy: ${plan.requests.map((r) => Object.keys(r)[0]).join(', ') || '(none: the text is already right)'}`);
  } else {
    L.push('', 'DESCRIPTION:', plan.description, '');
    L.push(`QUESTIONS (${plan.items.length}):`);
    plan.items.forEach((it, i) => {
      const q = it.questionItem.question;
      const choice = q.choiceQuestion;
      const kind = choice ? choice.type.toLowerCase() : q.textQuestion?.paragraph ? 'paragraph' : 'short text';
      const opts = choice ? `; options: ${choice.options.map((o) => o.value ?? '(Other)').join(' | ')}` : '';
      L.push(`  ${i + 1}. ${it.title} [${q.required ? 'required' : 'optional'}, ${kind}${opts}]`);
    });
    const creates = plan.requests.filter((r) => r.createItem).length;
    L.push('', `requests: forms.create, then batchUpdate (updateFormInfo, updateSettings, createItem x${creates}); Drive move; Drive sheet create`);
  }
  if (plan.warnings.length) L.push('', 'WARNINGS:', ...plan.warnings.map((w) => `  ! ${w}`));
  if (plan.blockers.length) L.push('', 'BLOCKERS (--create refuses):', ...plan.blockers.map((b) => `  X ${b}`));
  return L.join('\n');
}

/**
 * Run the CLI. Returns the exit code: 0 ok; 1 blockers, refusal or error before any write; 2 concert folder missing or
 * ambiguous; 3 a write may have happened and a later step failed or did not verify (the output names what may exist).
 */
export async function main(argv, {
  fetch = globalThis.fetch, driveToken, formsToken, stdout = process.stdout, stderr = process.stderr, folders,
  config = FORM_CONFIG, spec = SPEC, roots = DEFAULT_ROOTS,
} = {}) {
  const out = (s) => stdout.write(`${s}\n`);
  const err = (s) => stderr.write(`${s}\n`);
  try {
    const args = parseArgs(argv);
    const cfg = {
      ...config,
      ...(args.collectEmail !== undefined ? { collectEmail: args.collectEmail } : {}),
      ...(args.instrumentRequired ? { instrumentRequired: true } : {}),
      ...(args.extraCycles ? { extraCyclesQuestion: true } : {}),
    };
    const dataReal = await confined(args.data, roots.data, '--data');
    const cycle = JSON.parse(await readFile(dataReal, 'utf8'));
    // Output stays under pr/ (gitignored): never beside a fixture, never outside the repo's pr/.
    const outDir = await confined(args.out ?? path.dirname(dataReal), roots.out, args.out ? '--out' : 'output folder (pass --out under pr/)');

    // Dry run: any non-GET through the Drive helpers is refused before it leaves the process.
    const guarded = args.create ? fetch : dryRunGuard(fetch);
    const dTok = driveToken ?? tokenProvider({ scope: SCOPE });
    const fTok = formsToken ?? tokenProvider({ scope: FORMS_SCOPE });
    const dopts = { fetch: guarded, token: dTok };
    const forms = formsClient({ fetch: guarded, token: fTok, readOnly: !args.create });

    // Folder first: a missing folder stops everything (ask the user).
    let folder;
    try {
      folder = await findConcertFolder(cycle.iso, { ...dopts, ...(folders ? { folders } : {}) });
    } catch (e) {
      if (e instanceof ConcertFolderError) { err(`STOP: ${plain(e.message, 600)}`); return 2; }
      throw e;
    }
    if (cycle.drive?.concertFolderId && cycle.drive.concertFolderId !== folder.id) {
      err(`STOP: cycle.drive.concertFolderId ${plain(cycle.drive.concertFolderId, 60)} differs from the resolved folder ${folder.id}. Ask the user which is right.`);
      return 1;
    }

    // The source: the most recent interest form, cloned by default. Never guessed: no source means ask the user.
    const sourceId = args.fromScratch ? null : (args.source ?? cycle.interestForm?.sourceFormId ?? null);
    if (!args.fromScratch && !sourceId) {
      err('STOP: no source form. Put the id of the most recent interest form in cycle.json interestForm.sourceFormId, or pass --source <formId>. '
        + 'If you do not know it, ask the user. (--from-scratch builds a new form from the spec instead; nothing is cloned.)');
      return 1;
    }
    if (sourceId) assertId(sourceId, 'source form id');
    const source = sourceId ? await forms.get(sourceId) : null;
    const plan = sourceId ? planClone(source, cycle, cfg, spec) : planFromScratch(cycle, cfg, spec);
    plan.mode = sourceId ? 'clone' : 'from-scratch';
    plan.sourceFormId = sourceId;
    plan.sourceLinkedSheetId = source?.linkedSheetId ?? null;

    // One listing of the concert folder, and of My Drive root for the form's name: a same-named file means an earlier run.
    const taken = new Set([plan.driveName, plan.sheetName, plan.title]);
    const clash = (await listChildren(folder.id, dopts)).filter((c) => taken.has(c.name));
    if (clash.length) {
      plan.blockers.push(
        `the concert folder already has ${clash.map((c) => `"${plain(c.name, 80)}" (id ${plain(c.id, 60)}, ${plain(c.mimeType, 60)})`).join(', ')}: ` +
        'not creating a second interest form or sheet. If an earlier --create stopped part way, check those files and delete or fix them by hand, then re-run.',
      );
    }
    const rootClash = await listNamed('root', plan.driveName, dopts);
    if (rootClash.length) {
      plan.blockers.push(
        `My Drive (outside the concert folder) already has ${rootClash.map((c) => `"${plain(c.name, 80)}" (id ${plain(c.id, 60)})`).join(', ')}: ` +
        'a form left there by an earlier failed --create. Move it into the concert folder or delete it by hand, then re-run.',
      );
    }
    // An earlier --create for this concert left a state file: --create refuses while it exists (dry run only notes it).
    const prior = await priorState(outDir);
    const priorMsg = prior && `${path.relative(REPO, prior.file)} records an earlier --create for this concert (status ${prior.status}; ` +
      `form ${prior.formId ?? 'none'}; sheet ${prior.sheetId ?? 'none'}; steps: ${prior.steps || 'none'}). Check the form and sheet in Drive first. ` +
      'To run --create again for this concert, delete or move that state file after checking.';
    if (prior && args.create) plan.blockers.push(priorMsg);

    out(render(plan, { create: args.create, folder }));
    if (prior && !args.create) out(`\nNOTE: ${priorMsg}\n  --create will refuse until that state file is removed.`);
    await mkdir(outDir, { recursive: true });
    const planFile = path.join(outDir, 'interest-form-plan.json');
    const planDoc = {
      mode: args.create ? 'create' : 'dry-run', build: plan.mode, sourceFormId: sourceId, sourceLinkedSheetId: plan.sourceLinkedSheetId,
      destination: folder, title: plan.title, driveName: plan.driveName, sheetName: plan.sheetName, defaults: plan.defaults,
      requests: plan.requests, changes: plan.changes ?? [], warnings: plan.warnings, blockers: plan.blockers,
      note: plan.mode === 'clone' ? 'requests are shown against the source; the real ones are rebuilt against the copy item ids' : undefined,
    };
    await safeWrite(planFile, `${JSON.stringify(planDoc, null, 2)}\n`);
    out(`\nplan written: ${planFile}`);

    if (plan.blockers.length) { err(`\nREFUSED: ${plan.blockers.length} blocker(s) above. Nothing was created or changed.`); return 1; }
    if (!args.create) {
      out('\nDry run only: nothing was created or changed. Re-run with --create after the user approves this plan.');
      out('\nAFTER --create, by hand:');
      for (const line of postCreateChecklist(plan.sheetName, plan.mode)) out(`  ${line}`);
      return 0;
    }
    if (plan.warnings.length && !args.acceptWarnings) {
      err(`\nREFUSED: ${plan.warnings.length} warning(s) above. Fix cycle.json, or re-run with --accept-warnings once the user has seen them.`);
      return 1;
    }
    return await createInDrive({ plan, folder, forms, dopts, outDir, out, err, sourceId, cycle, cfg, spec });
  } catch (e) {
    err(`error: ${plain(e.message, 600)}`);
    return 1;
  }
}

/**
 * The --create writes, in order. Each runs once. A failure stops the run and names what may exist now: exit 3 when a
 * write may have happened, exit 1 when it failed before the first write.
 *   clone:        copy (files.copy into the concert folder) -> GET the copy and refuse if it is linked to any sheet
 *                 (a copy of the old sheet link would feed the old sheet) -> batchUpdate the copy -> verify -> publish
 *   from-scratch: forms.create -> move into the folder -> batchUpdate -> verify -> publish
 * then, in both: a NEW empty response sheet in the folder -> the values file -> the checklist.
 * @returns {Promise<number>} exit code
 */
async function createInDrive({ plan, folder, forms, dopts, outDir, out, err, sourceId, cycle, cfg, spec }) {
  const clone = plan.mode === 'clone';
  const stateFile = path.join(outDir, STATE_FILE);
  const editUrl = (id) => `https://docs.google.com/forms/d/${id}/edit`;
  const folderName = plain(folder.name, 200);
  const steps = [];
  const writeState = (status, formId = null, sheetId = null, failedStep = null) => safeWrite(stateFile, `${JSON.stringify({
    status, formId, sheetId, folderId: folder.id, driveName: plan.driveName, sheetName: plan.sheetName, source: sourceId, steps: [...steps],
    failedStep, updated: new Date().toISOString(),
  }, null, 2)}\n`);
  let formId = null;
  let sheet = null;
  let publishCalled = false;
  let real = plan;
  let responderHint = null;
  let step = 'state';
  try {
    // A marker before the first write: a run that dies during the copy or create still blocks the next run.
    await writeState('creating');
    if (clone) {
      step = 'copy';
      const copy = await copyFile(sourceId, { name: plan.driveName, parents: [folder.id] }, dopts);
      formId = copy.id;
      steps.push('copy');
      await writeState('in-progress', formId);

      step = 'copy-parents';
      if (copy.parents.length !== 1 || copy.parents[0] !== folder.id) {
        throw new Error(`the copy is in parents [${copy.parents.map((p) => plain(p, 60)).join(', ')}], not only the concert folder`);
      }
      step = 'linked';
      const copyForm = await forms.get(formId);
      if (copyForm.linkedSheetId) {
        const same = plan.sourceLinkedSheetId && copyForm.linkedSheetId === plan.sourceLinkedSheetId;
        const e = new Error(same
          ? `WARNING: the copy is still linked to the OLD response sheet ${plain(copyForm.linkedSheetId, 60)}, the same sheet as the source. `
            + 'Responses would still reach that sheet, and the personnel notification script would still run against it. Do NOT share or use the copy.'
          : `the copy is linked to response sheet ${plain(copyForm.linkedSheetId, 60)}, which this run did not create. Do NOT use the copy.`);
        e.loud = true;
        throw e;
      }
      steps.push('linked');

      step = 'plan';
      real = planClone(copyForm, cycle, cfg, spec);
      real.mode = 'clone';
      if (real.blockers.length) throw new Error(`the copy failed the checks (${real.blockers.join('; ')}); it was left unpatched in the concert folder`);
      steps.push('plan');
    } else {
      step = 'create';
      const made = await forms.create(plan.createBody);
      formId = assertId(made.formId, 'form id in the forms.create response');
      responderHint = made.responderUri ?? null;
      steps.push('create');
      await writeState('in-progress', formId);

      step = 'move';
      const moved = await moveFile(formId, folder.id, dopts);
      step = 'moved-parents';
      if (moved.parents.length !== 1 || moved.parents[0] !== folder.id) {
        throw new Error(`moved, but parents are [${moved.parents.map((p) => plain(p, 60)).join(', ')}]: expected only the concert folder`);
      }
      steps.push('move');
      await writeState('in-progress', formId);
    }

    step = 'batchUpdate';
    if (real.requests.length) await forms.batchUpdate(formId, real.requests);
    steps.push('batchUpdate');

    step = 'verify';
    let done = await forms.get(formId);
    const mismatches = verifyForm(done, real);
    if (mismatches.length) throw new Error(`the form does not match the plan in: ${mismatches.join(', ')}`);
    steps.push('verify');

    step = 'publish';
    if (!isPublished(done)) {
      publishCalled = true;
      await forms.setPublishSettings(formId);
      done = await forms.get(formId);
      if (!isPublished(done)) throw new Error('the form is not published and accepting responses, even after setPublishSettings');
    }
    steps.push('publish');

    step = 'sheet';
    sheet = await createSpreadsheet(real.sheetName, folder.id, dopts);
    if (sheet.parents.length !== 1 || sheet.parents[0] !== folder.id) {
      throw new Error(`the sheet is in parents [${sheet.parents.map((p) => plain(p, 60)).join(', ')}], not only the concert folder`);
    }
    steps.push('sheet');
    await writeState('in-progress', formId, sheet.id);

    step = 'values';
    const publicUrl = responderUrl(done.responderUri ?? responderHint);
    const v = real.values;
    const checklist = postCreateChecklist(sheet.name, real.mode);
    const valuesFile = path.join(outDir, 'interest-form-announcement-values.json');
    const announce = {
      status: 'created', build: real.mode, sourceFormId: sourceId, formId, formEditUrl: editUrl(formId), formUrl: publicUrl,
      driveName: real.driveName, title: real.title, responseSheetId: sheet.id, responseSheetName: sheet.name,
      responseSheetUrl: `https://docs.google.com/spreadsheets/d/${sheet.id}/edit`,
      driveFolder: { id: folder.id, name: folderName }, concertIso: v.iso, concertDate: v.concertLong, concertWeekday: v.concertDow,
      sendIso: v.sendIso, reminderIso: v.reminderIso, deadlineIso: v.deadlineIso, deadlineLabel: v.deadlineLabel,
      subject: `JHO ${v.concertMd} Concert Cycle Interest Form (please sign up by ${dow(v.deadlineIso).slice(0, 3)} ${md(v.deadlineIso)})`,
      rosterEta: v.rosterEta, firstRehearsal: v.firstRehMd, dressRehearsal: v.dressMd, intro: v.intro,
      conductor: v.conductor, soloists: v.soloists, programLines: v.programLines.map((l) => l.trim().replace(/^-/, '')),
      venueText: v.venueText, saveTheDates: v.saveTheDates.map((s) => s.replace(/^-/, '')),
      checklist,
      note: 'Link the response sheet by hand: form > Responses > Link to Sheets. This file is for jho-email-drafts; it sends nothing.',
    };
    await safeWrite(valuesFile, `${JSON.stringify(announce, null, 2)}\n`);
    steps.push('values');
    await writeState('complete', formId, sheet.id);

    out(`\nCREATED: ${real.title}${clone ? ` (cloned from ${plain(sourceId, 60)})` : ' (from scratch)'}`);
    out(`  form          : ${real.driveName} (id ${formId}) in "${folderName}"`);
    out(`  edit URL      : ${editUrl(formId)}`);
    out(`  responder URL : ${publicUrl}`);
    out(`  response sheet: "${plain(sheet.name, 200)}" (id ${sheet.id}) in "${folderName}"`);
    out(`  sheet URL     : ${announce.responseSheetUrl}`);
    out(`  published     : yes, accepting responses: yes${publishCalled ? ' (set by forms.setPublishSettings)' : ''}`);
    out('  verification  : title, document name, description, email setting and every question and option match the plan');
    out('\nMANUAL STEPS (the Forms API cannot link a response destination, and the add-on does not carry over reliably):');
    for (const line of checklist) out(`  ${line}`);
    out(`values for the email-drafts skill: ${valuesFile}`);
    return 0;
  } catch (e) {
    err(`\nERROR at step "${step}": ${plain(e.message, 400)}`);
    if (step === 'state') {
      err('  Nothing was created: the state file could not be written before the first write.');
      return 1;
    }
    // Best effort: record how far the run got, so the state file matches what happened.
    await writeState('in-progress', formId, sheet?.id ?? null, step).catch(() => {});
    const at = formId ? `form id ${formId} (${editUrl(formId)})` : 'the form';
    if (e.loud) {
      err(`  copy ${formId} (${editUrl(formId)}) is in "${folderName}" and was NOT patched. No response sheet was created by this run.`);
      err(`  Unlink it or delete the copy by hand (Forms > Responses), then delete the state file in ${path.relative(REPO, outDir)} before any re-run.`);
    } else if (!formId) {
      err(clone
        ? `  A copy may have been made in the concert folder as "${plan.driveName}". The request was not retried: check the concert folder first.`
        : `  A form may have been created. The request was not retried: check the concert folder and My Drive for "${plan.driveName}" before anything else.`);
    } else if (step === 'copy-parents' || step === 'moved-parents') {
      err(`  ${at} was made, but it is not only in "${folderName}". Fix its parents by hand (keep only the concert folder).`);
    } else if (step === 'move') {
      err(`  The move got no usable answer: ${at} may still be in My Drive, not in "${folderName}". Check both places for "${plan.driveName}".`);
    } else if (step === 'plan' || step === 'batchUpdate' || step === 'verify') {
      err(`  ${at} is in "${folderName}" with its content missing, partial or wrong. Fix or delete it by hand. No response sheet was created by this run.`);
    } else if (step === 'publish') {
      err(`  ${at} is in "${folderName}" and its content verified, but it is not published and accepting responses. Publish it by hand (Send) before any use. No response sheet was created by this run.`);
    } else if (step === 'sheet') {
      err(`  ${at} is complete, published and in "${folderName}". The response sheet step failed: the sheet may exist, so check the folder first for "${plan.sheetName}" (a spreadsheet) before creating one by hand.`);
    } else if (step === 'values') {
      err(`  ${at}${sheet ? ` and sheet id ${sheet.id} exist in "${folderName}"` : ' exist in the concert folder'}. The announcement values file was not written: record these ids by hand.`);
    }
    err(`  The state file in ${path.relative(REPO, outDir)} records what this run did. It blocks a new --create until you remove it, after checking Drive.`);
    return 3;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
