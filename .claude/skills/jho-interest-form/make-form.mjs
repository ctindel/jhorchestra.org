/**
 * jho-interest-form: set up the concert-cycle interest Google Form for a new concert.
 *
 *   node .claude/skills/jho-interest-form/make-form.mjs --data <cycle.json> [--base <formId>] [--create] [--dry-run]
 *
 * DEFAULT IS A DRY RUN: GET the base form (read-only), build the Forms API batchUpdate requests, resolve the
 * destination folder, print before/after of every changed string, write interest-form-plan.json. Nothing is written
 * to Drive or Forms. `--create` does Drive files.copy (base -> the concert's folder) and then batchUpdate on the COPY.
 *
 * Never: submits responses, sends email, touches a response sheet or any form other than the base (read) and the copy.
 * Tokens are minted by jho-drive/drive.mjs and are never printed or written.
 * Every network call goes through the injectable `fetch` / `driveToken` / `formsToken` options (tests use fakes).
 */
import { readFile, mkdir, lstat, realpath, open } from 'node:fs/promises';
import { constants as FS } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SCOPE, FORMS_SCOPE, tokenProvider, findConcertFolder, listChildren, copyFile, parseIsoDate, seasonKey,
  ConcertFolderError,
} from '../jho-drive/drive.mjs';

/**
 * ALL defaults live here (pending the leadership-committee group call: each is flagged in the plan output).
 * Override per run with --base, --collect-email yes|no, --instrument-required, --extra-cycles-question.
 */
export const FORM_CONFIG = {
  /** Dec 9 2026 interest form: the freshest 'clean' base (flagged: pending group decision). */
  baseFormId: '1SEInMOEGEaMIRqviFJPwkb-Ly3hwNlIG4Gq9cJqlksc',
  /** Collect the responder's email (Forms setting). Dec 9 2026 did (RESPONDER_INPUT); earlier forms did not. */
  collectEmail: true,
  /** Instrument question required? Optional on the Dec 9 2026 form; required on the earlier ones. */
  instrumentRequired: false,
  /** Include the July form's "which 2026-27 cycles" question. Only when the user asks. */
  extraCyclesQuestion: false,
  /** Announcement is sent this many days before the concert (Dec/Mar 119-126, May 89). */
  sendLeadDays: 119,
  /** Reply deadline is this many days after the send (7-8 observed; shared decision: 7). cycle.json values win when present. */
  deadlineDays: 7,
  /** Reminder email this many days after the send. */
  reminderDays: 6,
  /** Used when cycle.rehearsal.time is not a clock range such as '7:15-9:45pm'. */
  rehearsalTime: '7:15-9:45pm',
  /** Dress-rehearsal option suffix when the base form has none to copy. */
  dressNote: 'required to play the concert',
  /** Sectionals were never labelled on past forms: they read '<M/D> rehearsal'. Set e.g. ' (sectionals)' to label. */
  sectionalsSuffix: '',
  /** Hardship clause (present on every form except Dec 2025 and Jul 2026). */
  hardshipClause:
    'We ask musicians to bring their own music and music stands (however, if this is a hardship to you, please let the LC know, and they can arrange for printed parts for you). ',
  /** Concerts in these months are the last of the season: save-the-dates are for the NEXT season (Jul 2026 form). */
  seasonEndMonths: [6, 7],
  /** Title of the optional extra question (Jul 2026 wording). */
  extraCyclesTitle:
    'Do you anticipate being interested/available to play the following cycles during the {SEASON} Season? (We understand this may change, but an estimate really help us figure out concert programming!)',
};

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MISSING = (what) => `[[MISSING: ${what}]]`;
const FORMS = 'https://forms.googleapis.com/v1/forms';
const MONTH_RE = MONTHS.join('|');

// ---------- small pure helpers ----------

/** Text from an API or file, made safe for a log line (no control characters, capped). */
function plain(value, max = 200) {
  const clean = String(value).replace(/[\x00-\x1f\x7f]/g, '');
  return clean.length > max ? `${clean.slice(0, max)}...` : clean;
}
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
const words = (list) => (list.length <= 2 ? list.join(' and ') : `${list.slice(0, -1).join(', ')}, and ${list.at(-1)}`);

/**
 * Strings that vary per concert (dates, venue, program, season, roster ETA). Used to find text inherited from the
 * base that belongs to the previous concert.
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
const hasToken = (text, tok) => new RegExp(`(?<![\\w/])${esc(tok)}(?![\\w/])`).test(text);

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
export function planForm(baseForm, cycle, config = FORM_CONFIG) {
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
      `(call time is ${v.call}; downbeat is ${v.downbeat}). ${config.hardshipClause}`;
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
    const dressNote = dressOld ?? config.dressNote;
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
      title: config.extraCyclesTitle.replace('{SEASON}', v.saveSeasonKey),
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
  for (const piece of [bd.note, config.hardshipClause, bd.rehearsalTail]) if (piece) rewrittenText = rewrittenText.split(piece).join('');
  const stale = staleAll.filter((t) => hasToken(rewrittenText, t));
  const staleInherited = staleAll.filter((t) => !stale.includes(t));
  if (stale.length) blockers.push(`stale strings from the base form remain in the patched form: ${stale.map((s) => JSON.stringify(plain(s, 60))).join(', ')}`);
  if (staleInherited.length) warnings.push(`previous-concert strings remain in inherited text (Note / hardship / rehearsal-space paragraph): ${staleInherited.map((s) => JSON.stringify(plain(s, 60))).join(', ')}. Edit the base form or check the wording`);
  for (const t of [v.title, v.driveName, description, finalText]) {
    if (t.includes('[[MISSING')) { blockers.push('the patched text still contains a [[MISSING: ...]] marker'); break; }
  }

  return {
    values: v, driveName: v.driveName, title: v.title, description, settings: { emailCollectionType: emailType },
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

// ---------- Forms API client ----------

/**
 * Minimal Forms API client. `readOnly` makes any non-GET throw before a request is made (dry run).
 */
export function formsClient({ fetch = globalThis.fetch, token, readOnly = false }) {
  async function call(method, url, body) {
    if (readOnly && method !== 'GET') throw new Error(`read-only Forms client refused ${method}`);
    const res = await fetch(url, {
      method,
      redirect: 'error',
      headers: { authorization: `Bearer ${await token()}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) {
      let detail = '';
      try { const m = JSON.parse(text)?.error?.message; if (m) detail = `: ${plain(m)}`; } catch { /* status only */ }
      throw new Error(`Forms ${method} ${new URL(url).pathname} failed: HTTP ${res.status}${detail}`);
    }
    return text ? JSON.parse(text) : {};
  }
  return {
    get: (formId) => call('GET', `${FORMS}/${encodeURIComponent(formId)}`),
    batchUpdate: (formId, requests) => call('POST', `${FORMS}/${encodeURIComponent(formId)}:batchUpdate`, { includeFormInResponse: false, requests }),
  };
}

// ---------- file confinement ----------

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../..');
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
/** Write a file without following or replacing a symlink. */
async function safeWrite(file, text) {
  try {
    const st = await lstat(file);
    if (!st.isFile()) throw new Error(`refusing to overwrite ${plain(file, 120)}: not a regular file (symlink?)`);
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const fh = await open(file, FS.O_WRONLY | FS.O_CREAT | FS.O_TRUNC | FS.O_NOFOLLOW, 0o644);
  try { await fh.writeFile(text); } finally { await fh.close(); }
}

// ---------- CLI ----------

export function parseArgs(argv) {
  const o = { create: false, dryRun: true, extraCycles: false, acceptWarnings: false };
  const take = (i, name) => { if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) throw new Error(`${name} needs a value`); return argv[i + 1]; };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--data') o.data = take(i++, a);
    else if (a === '--base') o.base = take(i++, a);
    else if (a === '--out') o.out = take(i++, a);
    else if (a === '--collect-email') { const x = take(i++, a); if (!['yes', 'no'].includes(x)) throw new Error('--collect-email must be yes or no'); o.collectEmail = x === 'yes'; }
    else if (a === '--instrument-required') o.instrumentRequired = true;
    else if (a === '--extra-cycles-question') o.extraCycles = true;
    else if (a === '--accept-warnings') o.acceptWarnings = true;
    else if (a === '--create') o.create = true;
    else if (a === '--dry-run') o.dryRun = true;
    else throw new Error(`unknown argument: ${plain(a, 60)}`);
  }
  if (o.create && argv.includes('--dry-run')) throw new Error('--create and --dry-run are mutually exclusive');
  if (!o.data) throw new Error('--data <cycle.json> is required');
  return o;
}

function render(plan, ctx) {
  const L = [];
  L.push(`${ctx.create ? 'CREATE' : 'DRY RUN'}: interest form for ${plan.values.iso}`);
  L.push(`  base form      : ${ctx.baseId}`);
  L.push(`  destination    : ${ctx.folder.path} (${ctx.folder.id})`);
  L.push(`  new Drive name : ${plan.driveName}`);
  L.push(`  defaults       : collect email=${plan.defaults.collectEmail ? 'yes' : 'no'}, instrument ${plan.defaults.instrumentRequired ? 'required' : 'optional'} (pending group decision)`);
  L.push('');
  L.push(`CHANGES (${plan.changes.length}):`);
  for (const c of plan.changes) { L.push(`- ${c.label}`, `    before: ${JSON.stringify(c.before)}`, `    after : ${JSON.stringify(c.after)}`); }
  L.push('', `batchUpdate requests: ${plan.requests.map((r) => Object.keys(r)[0]).join(', ') || '(none)'}`);
  if (plan.warnings.length) L.push('', 'WARNINGS:', ...plan.warnings.map((w) => `  ! ${w}`));
  if (plan.blockers.length) L.push('', 'BLOCKERS (--create refuses):', ...plan.blockers.map((b) => `  X ${b}`));
  return L.join('\n');
}

/**
 * Run the CLI. Returns the exit code (0 ok; 1 blockers, refusal or error; 2 concert folder missing/ambiguous; 3 copy made but patch failed (UNPATCHED)).
 */
export async function main(argv, {
  fetch = globalThis.fetch, driveToken, formsToken, stdout = process.stdout, stderr = process.stderr, folders,
  config = FORM_CONFIG, roots = DEFAULT_ROOTS,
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
    const baseId = args.base ?? cfg.baseFormId;
    const dataReal = await confined(args.data, roots.data, '--data');
    const cycle = JSON.parse(await readFile(dataReal, 'utf8'));
    // Output stays under pr/ (gitignored): never beside a fixture, never outside the repo's pr/.
    const outDir = await confined(args.out ?? path.dirname(dataReal), roots.out, args.out ? '--out' : 'output folder (pass --out under pr/)');

    // Dry run: any non-GET through the Drive helpers is refused before it leaves the process.
    const guarded = args.create ? fetch : (url, init = {}) => {
      if ((init.method ?? 'GET') !== 'GET') throw new Error(`dry run refused ${init.method} ${new URL(url).pathname}`);
      return fetch(url, init);
    };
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

    const base = await forms.get(baseId);
    const plan = planForm(base, cycle, cfg);
    const clash = (await listChildren(folder.id, dopts)).filter((c) => c.name === plan.driveName);
    if (clash.length) {
      plan.blockers.push(`a file named "${plan.driveName}" already exists in the concert folder: not creating a duplicate. ` +
        `If a previous --create failed, it may be an UNPATCHED copy: ${clash.map((c) => `https://docs.google.com/forms/d/${plain(c.id, 60)}/edit`).join(', ')} (delete it or fix it by hand, then re-run)`);
    }

    const ctx = { create: args.create, baseId, folder };
    out(render(plan, ctx));
    await mkdir(outDir, { recursive: true });
    const planFile = path.join(outDir, 'interest-form-plan.json');
    const planDoc = {
      mode: args.create ? 'create' : 'dry-run', baseFormId: baseId, destination: folder, driveName: plan.driveName,
      defaults: plan.defaults, changes: plan.changes, requests: plan.requests, warnings: plan.warnings, blockers: plan.blockers,
    };
    await safeWrite(planFile, `${JSON.stringify(planDoc, null, 2)}\n`);
    out(`\nplan written: ${planFile}`);

    if (plan.blockers.length) { err(`\nREFUSED: ${plan.blockers.length} blocker(s) above. Nothing was copied or changed.`); return 1; }
    if (!args.create) { out('\nDry run only: nothing was copied or changed. Re-run with --create after the user approves this plan.'); return 0; }
    if (plan.warnings.length && !args.acceptWarnings) {
      err(`\nREFUSED: ${plan.warnings.length} warning(s) above. Fix cycle.json, or re-run with --accept-warnings once the user has seen them.`);
      return 1;
    }

    // Create: copy, then patch the COPY (never the base).
    const copy = await copyFile(baseId, { name: plan.driveName, parents: [folder.id] }, dopts);
    if (!copy.id || copy.id === baseId) throw new Error('copy returned the base form id: refusing to patch');
    const copyEdit = `https://docs.google.com/forms/d/${copy.id}/edit`;
    let real; let done; const mismatches = [];
    try {
      const copyForm = await forms.get(copy.id);
      real = planForm(copyForm, cycle, cfg);
      if (real.blockers.length) throw new Error(`the copy ${copy.id} failed the checks (${real.blockers.join('; ')}); it was left unpatched in the concert folder`);
      if (real.requests.length) await forms.batchUpdate(copy.id, real.requests);
      done = await forms.get(copy.id);
      if (done.info?.title !== real.title) mismatches.push('title');
      if (done.info?.description !== real.description) mismatches.push('description');
      if ((done.settings?.emailCollectionType ?? 'DO_NOT_COLLECT') !== real.settings.emailCollectionType) mismatches.push('emailCollectionType');
      const iReh = findItem(done.items ?? [], /^Rehearsals are on/);
      const gotOpts = (done.items?.[iReh]?.questionItem?.question?.choiceQuestion?.options ?? []).map((o) => o.value ?? '(Other)');
      const wantOpts = real.items[findItem(real.items, /^Rehearsals are on/)].questionItem.question.choiceQuestion.options.map((o) => o.value ?? '(Other)');
      if (JSON.stringify(gotOpts) !== JSON.stringify(wantOpts)) mismatches.push('rehearsal options');
    } catch (e) {
      err(`\nUNPATCHED: the copy was made but patching or re-reading it failed (${plain(e.message, 300)}).`);
      err(`  copy file id : ${copy.id}`);
      err(`  copy edit URL: ${copyEdit}`);
      err('  UNPATCHED: delete or fix by hand (open the copy and check it first). The base form was not touched. Re-running will refuse (same-name clash) until the copy is deleted.');
      return 3;
    }
    const editUrl = `https://docs.google.com/forms/d/${copy.id}/edit`;
    const publicUrl = done.responderUri ?? null;
    const v = plan.values;
    const announce = {
      status: 'created', formId: copy.id, formEditUrl: editUrl, formUrl: publicUrl, driveName: plan.driveName,
      driveFolder: { id: folder.id, name: folder.name }, concertIso: v.iso, concertDate: v.concertLong, concertWeekday: v.concertDow,
      sendIso: v.sendIso, reminderIso: v.reminderIso, deadlineIso: v.deadlineIso, deadlineLabel: v.deadlineLabel,
      subject: `JHO ${v.concertMd} Concert Cycle Interest Form (please sign up by ${dow(v.deadlineIso).slice(0, 3)} ${md(v.deadlineIso)})`,
      rosterEta: v.rosterEta, firstRehearsal: v.firstRehMd, dressRehearsal: v.dressMd, intro: v.intro,
      conductor: v.conductor, soloists: v.soloists, programLines: v.programLines.map((l) => l.trim().replace(/^-/, '')),
      venueText: v.venueText, saveTheDates: v.saveTheDates.map((s) => s.replace(/^-/, '')),
      note: 'Link the response sheet by hand: form > Responses > Link to Sheets. This file is for jho-email-drafts; it sends nothing.',
    };
    await safeWrite(path.join(outDir, 'interest-form-announcement-values.json'), `${JSON.stringify(announce, null, 2)}\n`);

    out(`\nCREATED: ${copy.name}`);
    out(`  edit URL      : ${editUrl}`);
    out(`  responder URL : ${publicUrl ?? '(not returned: open the form > Send)'}`);
    out(`  published     : ${done.publishSettings?.publishState?.isPublished === true ? 'yes' : 'NO: check'}, accepting responses: ${done.publishSettings?.publishState?.isAcceptingResponses === true ? 'yes' : 'NO: check'}`);
    out(`  verification  : ${mismatches.length ? `MISMATCH in ${mismatches.join(', ')}: open the form and check` : 'title, description, email setting and rehearsal options match the plan'}`);
    out('\nMANUAL STEP: open the form > Responses > Link to Sheets');
    out('  (the Forms API cannot create the linked response sheet; also check the confirmation message in Settings, it is inherited from the base)');
    out(`values for the email-drafts skill: ${path.join(outDir, 'interest-form-announcement-values.json')}`);
    return mismatches.length ? 1 : 0;
  } catch (e) {
    err(`error: ${plain(e.message, 600)}`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
