/**
 * jho-email-drafts: turn a cycle.json into email draft documents (pure; no network, no file writes except loading
 * templates/owners). The CLI (make-drafts.mjs) writes the .docx files and optionally uploads them.
 *
 * Template language (templates/<ID>.json, "body" is a list of blocks):
 *   "text"                          a paragraph (inline markup: see docx.mjs)
 *   {"bullet": "text", "level": 0}  a bullet     {"p": "text", "spaceAfter": 20}  a tight paragraph
 *   {"include": "name"}             blocks from templates/_snippets.json
 *   {"when": "var"|"unless": "var", "blocks": [...]}   conditional (var truthy / non-empty list)
 *   {"each": "listvar", "blocks": [...]}               repeat; an item is an object (its fields) or a string ({{item}})
 *   {{var}}                         merged value. A blank value becomes a visible [[WHO FILLS IN: ...]] marker,
 *                                   except variables listed in `optional` (blank = nothing). A var the context does
 *                                   not define at all is an error (typo guard).
 *   [text]({{var}})                 a link; with no URL it is the plain text, plus a marker if the link is required.
 */
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseInline, stripMarkup, mdEsc, blanksOf, isSafeUrl } from './docx.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SKILL_DIR = HERE;
export const REPO = path.resolve(HERE, '../../..');
export const TEMPLATES_DIR = path.join(HERE, 'templates');
export const OWNERS_FILE = path.join(REPO, '.claude', 'skills', 'jho-concert-cycle', 'owners.json');

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const KINDS = ['regular', 'sectionals', 'dress'];

/* ---------- dates (all UTC, ISO strings in and out) ---------- */

/** Parse YYYY-MM-DD to a UTC Date. Throws on a malformed or impossible date. */
export function parseIso(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso));
  if (!m) throw new Error(`date must be YYYY-MM-DD: ${JSON.stringify(iso)}`);
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) {
    throw new Error(`not a real calendar date: ${iso}`);
  }
  return d;
}
const toIso = (d) => d.toISOString().slice(0, 10);
export const addDays = (iso, n) => toIso(new Date(parseIso(iso).getTime() + n * 864e5));
export const weekdayOf = (iso) => WEEKDAYS[parseIso(iso).getUTCDay()];
/** The Saturday strictly before a date (Tuesday 10/6 -> Saturday 10/3). */
export function saturdayBefore(iso) {
  const back = (parseIso(iso).getUTCDay() - 6 + 7) % 7 || 7;
  return addDays(iso, -back);
}
export const md = (iso) => `${+iso.slice(5, 7)}/${+iso.slice(8, 10)}`;
export const mdDots = (iso) => `${iso.slice(5, 7)}.${iso.slice(8, 10)}`;
export const ymdDots = (iso) => `${iso.slice(0, 4)}.${iso.slice(5, 7)}.${iso.slice(8, 10)}`;
export const mdy = (iso) => `${md(iso)}/${iso.slice(0, 4)}`;
export const longDate = (iso) => `${MONTHS[+iso.slice(5, 7) - 1]} ${+iso.slice(8, 10)}, ${iso.slice(0, 4)}`;
export const longWeekdayDate = (iso) => `${weekdayOf(iso)}, ${longDate(iso)}`;
const abbr = (iso) => weekdayOf(iso).slice(0, 3);

/** "7:30 PM" -> "7:30pm", "7:00 PM" -> "7pm". '' when it is not a time. */
export function fmtTime(text) {
  const m = parseMinutes(text);
  return m === null ? '' : fmtMinutes(m, true);
}

/* ---------- loading ---------- */

/** Load every template, the shared snippets, the config and the owners map. */
export async function loadKit({ templatesDir = TEMPLATES_DIR, ownersFile = OWNERS_FILE } = {}) {
  const config = JSON.parse(await readFile(path.join(templatesDir, '_config.json'), 'utf8'));
  const snippets = JSON.parse(await readFile(path.join(templatesDir, '_snippets.json'), 'utf8'));
  const templates = new Map();
  for (const f of (await readdir(templatesDir)).sort()) {
    if (!f.endsWith('.json') || f.startsWith('_')) continue;
    const t = JSON.parse(await readFile(path.join(templatesDir, f), 'utf8'));
    templates.set(t.id, t);
  }
  let owners = null;
  let ownersSource = 'fallback constants (templates/_config.json): owners.json not found';
  try {
    owners = JSON.parse(await readFile(ownersFile, 'utf8'));
    ownersSource = ownersFile;
  } catch (err) {
    if (err.code !== 'ENOENT') throw new Error(`cannot read ${ownersFile}: ${err.code ?? err.message}`);
  }
  return { config, snippets, templates, owners, ownersSource };
}

/** Person for a role: cycle.ownersOverride, then owners.json (role -> name | {name}), then the fallback constants. */
export function ownerOf(kit, cycle, role) {
  const pick = (v) => (typeof v === 'string' ? v : v?.name ?? v?.person ?? v?.owner);
  return pick(cycle.ownersOverride?.[role]) ?? pick(kit.owners?.roles?.[role]) ?? pick(kit.owners?.[role]) ?? kit.config.ownerFallback[role] ?? '';
}

const firstName = (name) => String(name ?? '').trim().split(/\s+/)[0] ?? '';
/** Empty, not text, or an unfilled "<placeholder>" (the whole value in angle brackets). */
const unresolved = (v) => typeof v !== 'string' || !v.trim() || /^\s*<[^<>]*>\s*$/.test(v);
/** A trimmed string from cycle.json, or '' when it is empty or an unfilled "<placeholder>". Raw: use txt() for output. */
const clean = (v) => (unresolved(v) ? '' : v.replace(/[\x00-\x1f\x7f-\x9f-]/g, '').trim());
/** clean() then escaped, so cycle.json data is never read as markup or as a [[blank]] marker. */
const txt = (v) => mdEsc(clean(v));
/** An http(s)/mailto URL from cycle.json, with the characters that could break markup percent-encoded; '' otherwise. */
export function cleanUrl(v) {
  const u = clean(v);
  if (!u || /[{}\s]/.test(u) || !isSafeUrl(u)) return '';
  return u.replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/</g, '%3C').replace(/>/g, '%3E').replace(/\[/g, '%5B').replace(/\]/g, '%5D');
}
const joinNames = (names) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} & ${names.at(-1)}`);

/** "7:30 PM" -> minutes since midnight, or null. */
export function parseMinutes(text) {
  const m = /(\d{1,2})(?::(\d{2}))?\s*([AaPp])\.?[Mm]/.exec(String(text ?? ''));
  if (!m || +m[1] < 1 || +m[1] > 12) return null;
  return ((+m[1] % 12) + (m[3].toLowerCase() === 'p' ? 12 : 0)) * 60 + (m[2] ? +m[2] : 0);
}
/** Minutes since midnight -> "7:20pm" (full) or "7pm"/"7:30pm" (short: no ":00"). */
export function fmtMinutes(min, short = false) {
  const t = ((min % 1440) + 1440) % 1440;
  const h = Math.floor(t / 60);
  const mm = t % 60;
  return `${h % 12 || 12}${short && mm === 0 ? '' : `:${String(mm).padStart(2, '0')}`}${h >= 12 ? 'pm' : 'am'}`;
}

/* ---------- cycle validation ---------- */

const URL_FIELDS = [['venue', 'mapsUrl'], ['rehearsal', 'mapsUrl']];

/**
 * Normalise and validate cycle.json. Throws one Error listing every problem.
 * Summer/pops cycles (variant 'summer', a Sunday concert, or no dress rehearsal entry) have NO dress rehearsal: nothing
 * is invented for one.
 * @returns {{cycle: object, warnings: string[]}}
 */
export function validateCycle(raw) {
  const problems = [];
  const warnings = [];
  const c = raw && typeof raw === 'object' ? raw : {};
  let concertOk = false;
  try { parseIso(c.iso); concertOk = true; } catch (e) { problems.push(`iso: ${e.message}`); }
  if (!clean(c.sender?.name ?? c.conductor?.name)) problems.push('sender.name (or conductor.name) is required: ask who sends the emails');
  if (!clean(c.venue?.name)) problems.push('venue.name is required');
  if (c.variant !== undefined && !['standard', 'summer'].includes(c.variant)) problems.push(`variant must be standard or summer, got ${JSON.stringify(c.variant)}`);
  if (c.rehearsal?.weekday !== undefined && c.rehearsal.weekday !== null && !WEEKDAYS.includes(c.rehearsal.weekday)) {
    problems.push(`rehearsal.weekday must be a weekday name, got ${JSON.stringify(c.rehearsal.weekday)}`);
  }
  if (!Array.isArray(c.rehearsals) || c.rehearsals.length === 0) problems.push('rehearsals must be a non-empty list (run the jho-concert-cycle skill or add them)');
  const rehearsals = [];
  for (const [i, r] of (Array.isArray(c.rehearsals) ? c.rehearsals : []).entries()) {
    try {
      parseIso(r?.iso);
      const kind = r.kind ?? 'regular';
      if (!KINDS.includes(kind)) problems.push(`rehearsals[${i}].kind must be one of ${KINDS.join(', ')}: got ${JSON.stringify(kind)}`);
      rehearsals.push({ iso: r.iso, kind, skipped: r.skipped === true, note: clean(r.note) });
    } catch (e) {
      problems.push(`rehearsals[${i}].iso: ${e.message}`);
    }
  }
  if (problems.length) throw new Error(`cycle.json is not usable:\n- ${problems.join('\n- ')}`);
  rehearsals.sort((a, b) => a.iso.localeCompare(b.iso));
  const dup = rehearsals.find((r, i) => i && r.iso === rehearsals[i - 1].iso);
  if (dup) throw new Error(`cycle.json is not usable:\n- rehearsal ${dup.iso} is listed twice`);
  if (rehearsals.some((r) => r.iso >= c.iso)) throw new Error('cycle.json is not usable:\n- every rehearsal must be before the concert date');
  if (!rehearsals.some((r) => !r.skipped && r.kind !== 'dress')) throw new Error('cycle.json is not usable:\n- no non-skipped rehearsal other than the dress rehearsal');
  const summer = c.variant === 'summer' || (concertOk && weekdayOf(c.iso) === 'Sunday');
  const hasDress = rehearsals.some((r) => !r.skipped && r.kind === 'dress');
  if (summer && hasDress) throw new Error('cycle.json is not usable:\n- a summer/Sunday cycle has no dress rehearsal, but rehearsals lists one');
  // rehearsal.sectionalsIndex (1-based over the non-skipped rehearsals) marks sectionals only when none is marked (same rule as the cycle plan).
  const sIdx = c.rehearsal?.sectionalsIndex;
  if (!summer && Number.isInteger(sIdx) && sIdx > 0 && !rehearsals.some((r) => !r.skipped && r.kind === 'sectionals')) {
    const pick = rehearsals.filter((r) => !r.skipped)[sIdx - 1];
    if (!pick) throw new Error(`cycle.json is not usable:\n- rehearsal.sectionalsIndex ${sIdx} but only ${rehearsals.filter((r) => !r.skipped).length} rehearsals`);
    if (pick.kind === 'dress') throw new Error(`cycle.json is not usable:\n- rehearsal.sectionalsIndex ${sIdx} points at the dress rehearsal`);
    pick.kind = 'sectionals';
  }
  const links = { ...(c.links ?? {}) };
  for (const k of Object.keys(links)) {
    if (clean(links[k]) && !cleanUrl(links[k])) { warnings.push(`links.${String(k).replace(/[^\w]/g, '')} is not a usable http(s) URL and was ignored.`); links[k] = ''; }
  }
  for (const [o, k] of URL_FIELDS) {
    if (clean(c[o]?.[k]) && !cleanUrl(c[o][k])) warnings.push(`${o}.${k} is not a usable http(s) URL and was ignored.`);
  }
  if (typeof c.venue.parking !== 'boolean') warnings.push('venue.parking is not set in cycle.json: no parking line was added. Confirm parking and rerun.');
  if (!Array.isArray(c.repertoire) || c.repertoire.length === 0) warnings.push('repertoire is empty: program lists are blank.');
  const wd = c.rehearsal?.weekday ?? weekdayOf(rehearsals.find((r) => !r.skipped && r.kind !== 'dress').iso);
  if (rehearsals.some((r) => !r.skipped && r.kind !== 'dress' && weekdayOf(r.iso) !== wd)) {
    warnings.push(`some rehearsal dates are not a ${wd}: check rehearsal.weekday and the dates.`);
  }
  return { cycle: { ...c, links, rehearsals, summer, hasDress }, warnings };
}

/* ---------- context ---------- */

const REQUIRED_LINKS = {
  sheet_music: { label: 'link to the sheet music folder' },
  general_info: { label: 'link to the JHO General Info document' },
  interest_form: { label: 'link to the interest form' },
  facebook: { label: 'Facebook post link', who: 'DESIGN' },
  instagram: { label: 'Instagram post link', who: 'DESIGN' },
  x: { label: 'Tweet/X post link', who: 'DESIGN' },
  poster: { label: 'link to the poster in Drive' },
  survey_short: { label: 'link to the post-concert survey' },
  attendance_form: { label: 'link to the attendance (RSVP) form' },
};

const LABELS = {
  recruitment_needs: 'recruitment needs, e.g. “1 Viola, 2 Trombones” (see the timings and personnel sheet), or delete this paragraph if none',
  roster_target: 'when the roster will be announced, e.g. “late September”',
  sheet_music_target: 'when the sheet music folder will be shared',
  rehearsal_location: 'rehearsal location (name)',
  rehearsal_hours: 'rehearsal hours (set rehearsal.time in cycle.json)',
  rehearsal_doors: 'time doors open for the rehearsal space',
  doors_line: 'doors note for the rehearsal space (rehearsal location and doors time)',
  musician_doors: 'time doors open for musicians',
  audience_doors: 'time doors open for the audience',
  call_time: 'musicians’ call time',
  downbeat_time: 'downbeat time',
  intro_end: 'end of intro remarks',
  lc_arrival: 'LC arrival time',
  run_time: 'run time, e.g. “70 min”',
  program_minutes: 'program minutes',
  end_time: 'end time, e.g. 8:40pm',
  percussion_contact: 'percussion/timpani contact',
  unload_time: 'timpani unload time',
  timpani_owner: 'who meets the timpani contact',
  flowers_owner: 'who brings flowers',
  flowers_recipients: 'who receives flowers/gift',
  door_contact: 'door/donation collection contact',
  thank_list: 'who to thank in the intro remarks',
  ask_before_piece: 'which piece the fundraising ask goes before',
  next_concert_pitch: 'next concert date, time and place',
  post_concert_location: 'post-concert hangout (name + link)',
  donation_subject: 'subject line',
  donation_url: 'donation link',
  facebook_bare: 'Facebook post link',
  instagram_bare: 'Instagram post link',
  x_bare: 'Tweet/X post link',
  deadline_weekday: 'deadline weekday',
  deadline_md: 'deadline date',
  venue_address: 'venue address',
  rehearsal_dates: 'rehearsal dates',
  conductor_line: 'conductor line',
  hard_stop: 'hard stop / pack-up time',
};

const label = (name) => LABELS[name] ?? REQUIRED_LINKS[name]?.label ?? name.replace(/_/g, ' ');
const marker = (who, text) => `[[${who} FILLS IN: ${text}]]`;

function pieceLine(p) {
  const work = txt(p.work);
  if (!work) return '';
  const composer = txt(p.composer);
  const tag = txt(p.tag);
  return `${composer ? `${composer.toUpperCase()}, ` : ''}_${work}_${tag ? ` (${tag})` : ''}`;
}

/** The "doors" note. The TRCS security line is only for TRCS: any other venue gets a generic line. Blank when a part is unknown. */
export function doorsLine(location, doorsTime, override) {
  if (clean(override)) return mdEsc(clean(override));
  const loc = clean(location);
  if (!loc || !doorsTime) return '';
  if (/\bTRCS\b/i.test(loc)) return `TRCS security will start allowing players in starting at ${doorsTime} and no earlier 🙃`;
  return `Doors open at ${mdEsc(loc)} at ${doorsTime}`;
}

const titleOf = (kit, name) => kit.config.people[name]?.title ?? '';

/**
 * Everything a template can merge, for one email. Text values that come from cycle.json are escaped (txt), so data is
 * never parsed as markup or as a blank marker.
 * @returns {{vars: object, optional: Set<string>, who: string}}
 */
export function buildContext(cycle, kit, { type, rehearsal } = {}) {
  const cfg = kit.config;
  const d = cfg.defaults;
  const iso = cycle.iso;
  const L = cycle.links ?? {};
  const senderRaw = clean(cycle.sender?.name ?? cycle.conductor?.name);
  const senderName = mdEsc(senderRaw);
  const senderFirst = mdEsc(firstName(senderRaw));
  const person = cfg.people[senderRaw] ?? {};
  const isWenqi = firstName(senderRaw) === 'Wenqi';
  const designName = ownerOf(kit, cycle, 'design');
  const designWho = mdEsc((firstName(designName) || 'Chad').toUpperCase());
  const author = kit.templates.get(type)?.author ?? 'sender';
  const who = author === 'LC' ? 'LC' : author === 'design' ? designWho : senderFirst.toUpperCase();
  const lcNames = (Array.isArray(cycle.lcNames) && cycle.lcNames.length ? cycle.lcNames : cfg.lcNames).map(txt).filter(Boolean);
  const lc = joinNames(lcNames);
  const signature = isWenqi
    ? `${senderFirst} & the rest of the Leadership Committee (“LC”: ${lc})`
    : `${senderFirst} & The Leadership Committee (“LC”: ${lc})`;

  const rs = cycle.rehearsals;
  const active = rs.filter((r) => !r.skipped);
  const regulars = active.filter((r) => r.kind !== 'dress');
  const hasDress = cycle.hasDress === true;
  const dress = hasDress ? active.find((r) => r.kind === 'dress').iso : '';
  const first = regulars[0].iso;
  const last = regulars.at(-1).iso;
  const rWeekday = cycle.rehearsal?.weekday ?? weekdayOf(first);

  const venue = cycle.venue;
  const parking = venue.parking === true;
  const rehearsalLocRaw = clean(cycle.rehearsal?.location);
  const rehearsalLoc = mdEsc(rehearsalLocRaw);
  const venueDiffers = !rehearsalLocRaw || rehearsalLocRaw.toLowerCase() !== clean(venue.name).toLowerCase();
  const venueMaps = cleanUrl(venue.mapsUrl);
  const rehearsalMaps = cleanUrl(cycle.rehearsal?.mapsUrl);
  const rehearsalAddr = txt(cycle.rehearsal?.address);

  // Rehearsal clock: everything derives from rehearsal.time; unknown means a visible blank, never a silent default.
  const startMin = parseMinutes(cycle.rehearsal?.time);
  const known = startMin !== null;
  const tune = known ? fmtMinutes(startMin) : '';
  const endMin = known ? startMin + d.rehearsalMinutes : null;
  const rehearsalHours = (() => {
    if (!known) return '';
    const s = fmtMinutes(startMin);
    const e = fmtMinutes(endMin);
    return s.slice(-2) === e.slice(-2) ? `${s.slice(0, -2)}-${e}` : `${s}-${e}`;
  })();
  const doorsMin = parseMinutes(cycle.rehearsal?.doorsTime);
  const rehearsalDoors = doorsMin !== null ? fmtMinutes(doorsMin) : known ? fmtMinutes(startMin - d.doorsBeforeMinutes) : '';
  const hardStopMin = parseMinutes(cycle.hardStop);
  const hardStop = hardStopMin !== null ? fmtMinutes(hardStopMin, true) : known ? fmtMinutes(endMin + d.hardStopAfterEndMinutes, true) : '';

  const downbeatMin = parseMinutes(cycle.time);
  const downbeat = downbeatMin === null ? '' : fmtMinutes(downbeatMin, true);
  const audienceDoors = fmtTime(cycle.doors);
  const callTime = fmtTime(cycle.callTime);
  const musDoors = fmtTime(cycle.musicianDoors);
  const introEnd = downbeatMin === null ? '' : fmtMinutes(downbeatMin + d.introMinutes, true);

  const sendIso = clean(cycle.interestForm?.sendIso) || addDays(iso, -d.interestLeadDays);
  const deadlineIso = clean(cycle.interestForm?.deadlineIso) || addDays(sendIso, d.interestDeadlineDays);
  const dls = (cycle.interestForm?.saveTheDates ?? []).map(txt).filter(Boolean);

  const season = txt(cycle.season) || (() => { const y = +iso.slice(0, 4); const s0 = +iso.slice(5, 7) >= 8 ? y : y - 1; return `${s0}-${s0 + 1}`; })();
  const fm = +first.slice(5, 7);
  const seasonWord = fm >= 9 && fm <= 11 ? 'fall' : fm === 12 || fm <= 2 ? 'winter' : fm <= 5 ? 'spring' : 'summer';

  const pieces = (cycle.repertoire ?? []).map((p) => ({ line: pieceLine(p) })).filter((p) => p.line);
  const soloists = (cycle.soloists ?? []).map((s) => ({ line: `${txt(s.name)}${txt(s.instrument) ? `, ${txt(s.instrument)}` : ''}` })).filter((s) => s.line !== '');

  const coordinators = (cycle.coordinators ?? []).map((c) => ({
    line: `${txt(c.role) ? `${txt(c.role)}: ` : ''}**${txt(c.name)}**${txt(c.instrument) ? ` (${txt(c.instrument)})` : ''}${clean(c.email) && /^[^\s<>@]+@[^\s<>@]+$/.test(clean(c.email)) ? ` <${clean(c.email)}>` : ''}${txt(c.phone) ? `; cell: ${txt(c.phone)}` : ''}`,
  }));

  // Rehearsal agenda rows
  const agenda = (slotText) => {
    const rows = [`${known ? tune : marker(who, 'rehearsal start time (set rehearsal.time in cycle.json)')}\tTune/Announcements`];
    for (const s of d.rehearsalOrderSlots) {
      const at = known ? fmtMinutes(startMin + s.at) : marker(who, 'time');
      rows.push(s.break ? `${at}\tBREAK` : `${at}\t${marker(who, slotText)}`);
    }
    return rows;
  };
  let orderRows = [];
  let subjectSuffix = '';
  let orderHeaderSuffix = '';
  let introHint = '';
  let firstRehearsal = false;
  if (rehearsal) {
    const sect = rehearsal.kind === 'sectionals';
    const hints = [];
    firstRehearsal = rehearsal.iso === first;
    if (firstRehearsal) hints.push('first rehearsal of the cycle');
    if (sect) hints.push('sectionals: who is asked to come, and where');
    const idx = active.findIndex((r) => r.iso === rehearsal.iso);
    const prevActive = idx > 0 ? active[idx - 1].iso : '';
    const gap = idx > 0 ? rs.filter((r) => r.skipped && r.iso < rehearsal.iso && r.iso > prevActive) : [];
    if (sect) { subjectSuffix += ' (sectionals)'; orderHeaderSuffix = ' - Sectionals'; }
    for (const g of gap) {
      subjectSuffix += ` (NO rehearsal on ${md(g.iso)}!)`;
      hints.push(`remind everyone there was no rehearsal on ${md(g.iso)}${g.note ? ` (${mdEsc(g.note)})` : ''}`);
    }
    if (rehearsal.note) hints.push(`plan note: ${mdEsc(rehearsal.note)}`);
    introHint = hints.length ? ` (${hints.join('; ')})` : '';
    orderRows = agenda(sect ? 'sectional group and piece' : 'piece or segment');
  } else {
    // Dress rehearsal order (concert order run through): one row per piece, break after half. Only when there is a dress rehearsal.
    orderRows = [`${known ? tune : marker(who, 'rehearsal start time (set rehearsal.time in cycle.json)')}\tTune/Announcements`];
    const names = (cycle.repertoire ?? []).map((p) => (txt(p.composer) || txt(p.work)).toUpperCase()).filter(Boolean);
    const breakAfter = Math.ceil(names.length / 2);
    names.forEach((n, i) => {
      orderRows.push(`${marker(who, 'time')}\t${n}`);
      if (i + 1 === breakAfter && names.length > 1) orderRows.push(`${marker(who, 'break time (or delete)')}\tBREAK`);
    });
    if (!names.length) orderRows.push(`${marker(who, 'time and piece')}\t${marker(who, 'pieces in concert order')}`);
    orderRows.push(`${known ? fmtMinutes(endMin) : marker(who, 'rehearsal end time')}\tEND (pack up/leave by ${hardStop || marker(who, 'hard stop / pack-up time')})`);
  }

  const owner = (role) => mdEsc(ownerOf(kit, cycle, role));
  const conductorRaw = clean(cycle.conductor?.name) || senderRaw;
  const conductorName = mdEsc(conductorRaw);
  const conductorTitle = titleOf(kit, conductorRaw);
  const assistantRaw = ownerOf(kit, cycle, 'assistantConductor');
  const title = person.title ?? '';
  const email = person.email ?? `${senderRaw.toLowerCase().replace(/[^a-z0-9\s-]/g, '').trim().split(/\s+/).join('.')}@jhorchestra.org`;
  const conductorLine = `${/conductor/i.test(conductorTitle) || !conductorTitle ? 'Conductor' : `${conductorTitle} & Conductor`}: ${conductorName}`;

  const rehearsalDates = rs.filter((r) => !r.skipped).map((r) => `${md(r.iso)}${r.kind === 'dress' ? ' dress' : r.kind === 'sectionals' ? ' sectionals' : ''}`).join(', ');
  const concertWk = weekdayOf(iso);

  const vars = {
    who,
    sender_name: senderName,
    sender_first: senderFirst,
    sender_title: mdEsc(title),
    sender_email: email,
    is_wenqi: isWenqi,
    conduct_phrase: senderRaw === conductorRaw ? ' I’m excited to conduct this one.' : '',
    signature,
    lc_names: lc,
    amplify_signoff: mdEsc(firstName(designName) || 'Chad'),
    addr_members: cfg.addresses.members,
    addr_lc: cfg.addresses.lc,
    addr_personnel: cfg.addresses.personnel,
    addr_social: cfg.addresses.social,
    roster_list: cfg.rosterListPattern.replace('{yyyy}', iso.slice(0, 4)).replace('{mm}', iso.slice(5, 7)).replace('{dd}', iso.slice(8, 10)),
    season,
    season_word: seasonWord,
    has_dress: hasDress,
    concert_md: md(iso),
    concert_md_yyyy: mdy(iso),
    concert_mdy_slashes: mdy(iso),
    concert_date_long: longDate(iso),
    concert_weekday: concertWk,
    concert_weekday_abbr: abbr(iso),
    concert_weekday_long_date: longWeekdayDate(iso),
    first_rehearsal_md: md(first),
    first_rehearsal_weekday: weekdayOf(first),
    last_rehearsal_md: md(last),
    dress_md: dress ? md(dress) : '',
    dress_weekday: dress ? weekdayOf(dress) : '',
    dress_weekday_abbr: dress ? abbr(dress) : '',
    venue_label: hasDress ? `${md(dress)} Dress Rehearsal & ${md(iso)} Concert Day Venue` : `${md(iso)} Concert Day Venue`,
    location_label: hasDress ? `${md(dress)} Dress Rehearsal & ${md(iso)} Concert Day Location` : `${md(iso)} Concert Day Location`,
    venue_heading: hasDress ? 'Dress rehearsal & concert venue' : 'Concert venue',
    program_books_when: hasDress ? ' to the dress rehearsal' : ' to the concert',
    rehearsal_md: rehearsal ? md(rehearsal.iso) : '',
    rehearsal_weekday: rWeekday,
    rehearsal_weekdays: `${rWeekday}s`,
    rehearsal_hours: rehearsalHours,
    rehearsal_doors: rehearsalDoors,
    rehearsal_dates: rehearsalDates,
    rehearsal_location: rehearsalLoc,
    rehearsal_at: rehearsalLoc ? ` at ${rehearsalLoc}` : '',
    rehearsal_address_link: rehearsalAddr ? ` at ${rehearsalMaps ? `[${rehearsalAddr}](${rehearsalMaps})` : rehearsalAddr}` : '',
    doors_line: doorsLine(rehearsalLocRaw, rehearsalDoors, cycle.rehearsal?.doorsNote),
    venue_name: txt(venue.name),
    venue_address: txt(venue.address),
    venue_maps: venueMaps,
    venue_link_text: venueMaps ? `[${txt(venue.name)}](${venueMaps})` : txt(venue.name),
    venue_differs: venueDiffers,
    venue_not: rehearsalLoc && venueDiffers ? ` (not ${rehearsalLoc})` : '',
    parking,
    parking_word: parking ? ', parking' : '',
    parking_sentence: parking ? ' Parking is available (details in the General Info document).' : '',
    downbeat_time: downbeat,
    audience_doors: audienceDoors,
    intro_end: introEnd,
    lc_arrival: fmtTime(cycle.lcArrival),
    call_time: callTime,
    musician_doors: musDoors,
    hard_stop: hardStop,
    run_time: txt(cycle.runTime),
    program_minutes: txt(cycle.programMinutes),
    end_time: txt(cycle.endTime),
    pieces,
    soloists,
    coordinators,
    sheet_music: cleanUrl(L.sheetMusic),
    general_info: cleanUrl(L.generalInfo),
    interest_form: cleanUrl(L.interestForm),
    facebook: cleanUrl(L.facebook),
    instagram: cleanUrl(L.instagram),
    x: cleanUrl(L.x),
    poster: cleanUrl(L.poster),
    survey_short: cleanUrl(L.surveyShort),
    survey_long_sentence: cleanUrl(L.surveyLong) ? ` (or the [longer version](${cleanUrl(L.surveyLong)}) if you have more time)` : '',
    attendance_form: cleanUrl(L.attendanceForm),
    facebook_bare: cleanUrl(L.facebook) ? `<${cleanUrl(L.facebook)}>` : '',
    instagram_bare: cleanUrl(L.instagram) ? `<${cleanUrl(L.instagram)}>` : '',
    x_bare: cleanUrl(L.x) ? `<${cleanUrl(L.x)}>` : '',
    donation_subject: txt(cycle.donation?.subject),
    donation_url: cleanUrl(L.donation ?? cycle.donation?.url),
    deadline_weekday: weekdayOf(deadlineIso),
    deadline_weekday_abbr: `${abbr(deadlineIso)}.`,
    deadline_md: md(deadlineIso),
    roster_target: txt(cycle.interestForm?.rosterTarget),
    sheet_music_target: txt(cycle.interestForm?.sheetMusicTarget),
    save_the_dates: dls.length ? dls : [marker(who, 'save-the-date list for the rest of the season, one line per concert: weekday, date, time and when rehearsals start')],
    recruitment_needs: txt(cycle.recruitmentNeeds),
    subject_suffix: subjectSuffix,
    order_header_suffix: orderHeaderSuffix,
    intro_hint: introHint,
    first_rehearsal: firstRehearsal,
    order_rows: orderRows,
    program_books_owner: firstName(owner('programBook')),
    coordinator_owner: firstName(owner('coordinator')),
    venue_owner: firstName(owner('venue')),
    intro_speaker: firstName(conductorName),
    percussion_contact: txt(cycle.percussionContact),
    unload_time: txt(cycle.unloadTime),
    timpani_owner: firstName(conductorName),
    flowers_owner: txt(cycle.flowersOwner),
    flowers_recipients: txt(cycle.flowersRecipients),
    door_contact: txt(cycle.doorContact),
    thank_list: txt(cycle.thankList),
    ask_before_piece: txt(cycle.askBeforePiece),
    next_concert_pitch: txt(cycle.nextConcert),
    post_concert_location: txt(cycle.postConcertLocation),
    conductor_line: conductorLine,
    assistant_line: assistantRaw && assistantRaw !== conductorRaw ? `Assistant Conductor: ${mdEsc(assistantRaw)}` : '',
  };
  const optional = new Set([
    'rehearsal_at', 'rehearsal_address_link', 'venue_maps', 'venue_not', 'parking_word', 'parking_sentence', 'subject_suffix',
    'order_header_suffix', 'intro_hint', 'survey_long_sentence', 'sender_title', 'assistant_line', 'venue_link_text', 'conduct_phrase',
  ]);
  return { vars, optional, who, designWho };
}

/* ---------- rendering ---------- */

function lookup(name, scope, ctx) {
  if (scope && Object.hasOwn(scope, name)) return scope[name];
  if (Object.hasOwn(ctx.vars, name)) return ctx.vars[name];
  throw new Error(`template uses unknown variable {{${name}}}`);
}

function expand(text, scope, ctx) {
  let out = text.replace(/\[([^\]]+)\]\(\{\{(\w+)\}\}\)/g, (_, linkText, name) => {
    const url = lookup(name, scope, ctx);
    if (url) return `[${linkText}](${url})`;
    const req = REQUIRED_LINKS[name];
    return req ? `${linkText} ${marker(req.who === 'DESIGN' ? ctx.designWho : req.who ?? ctx.who, req.label)}` : linkText;
  });
  out = out.replace(/\{\{(\w+)\}\}/g, (_, name) => {
    const v = lookup(name, scope, ctx);
    if (typeof v === 'boolean' || Array.isArray(v) || (v && typeof v === 'object')) throw new Error(`{{${name}}} is not text`);
    const s = v == null ? '' : String(v);
    if (s) return s;
    if (ctx.optional.has(name)) return '';
    return marker(ctx.who, label(name));
  });
  return out;
}

function truthy(v) {
  return Array.isArray(v) ? v.length > 0 : Boolean(v);
}

function renderBlocks(blocks, scope, ctx, kit, out) {
  for (const b of blocks) {
    if (typeof b === 'string') {
      out.push({ type: 'p', text: expand(b, scope, ctx) });
    } else if (b.include) {
      const snip = kit.snippets[b.include];
      if (!snip) throw new Error(`unknown snippet "${b.include}"`);
      renderBlocks(snip, scope, ctx, kit, out);
    } else if (b.when !== undefined || b.unless !== undefined) {
      const on = truthy(lookup(b.when ?? b.unless, scope, ctx));
      if (b.when !== undefined ? on : !on) renderBlocks(b.blocks, scope, ctx, kit, out);
    } else if (b.each) {
      for (const item of lookup(b.each, scope, ctx)) {
        renderBlocks(b.blocks, typeof item === 'string' ? { item } : item, ctx, kit, out);
      }
    } else if (b.bullet !== undefined) {
      out.push({ type: 'bullet', level: b.level ?? 0, text: expand(b.bullet, scope, ctx) });
    } else if (b.p !== undefined) {
      out.push({ type: 'p', text: expand(b.p, scope, ctx), spaceAfter: b.spaceAfter });
    } else {
      throw new Error(`unknown template block: ${JSON.stringify(b).slice(0, 80)}`);
    }
  }
  return out;
}

const toAddress = (s) => (/^[^\s<>{}[\]\\]+@[^\s<>{}[\]\\]+$/.test(s) ? `<${s}>` : s);
const uniq = (list) => [...new Set(list)];

/** Safe file-name part: no path separators or control characters. */
const safeName = (s) => s.replace(/[\\/:*?"<>|\x00-\x1f\x7f-\x9f‎‏‪-‮⁦-⁩]/g, '-');

const initialsOf = (kit, name) => kit.config.people[name]?.initials ?? name.split(/\s+/).filter(Boolean).map((w) => Array.from(w)[0]).join('').toUpperCase();

/** Send/ready date and file name for one email instance. */
function planFor(type, cycle, kit, rehearsal) {
  const d = kit.config.defaults;
  const iso = cycle.iso;
  const active = cycle.rehearsals.filter((r) => !r.skipped);
  const regulars = active.filter((r) => r.kind !== 'dress');
  const dress = cycle.hasDress ? active.find((r) => r.kind === 'dress').iso : null;
  const first = regulars[0].iso;
  const lastReal = regulars.at(-1).iso; // the real last rehearsal: no invented dress
  const sender = clean(cycle.sender?.name ?? cycle.conductor?.name);
  const sendIso = clean(cycle.interestForm?.sendIso) || addDays(iso, -d.interestLeadDays);
  const ini = initialsOf(kit, sender);
  switch (type) {
    case 'E-INTEREST': return { sendIso, rule: `about ${d.interestLeadDays} days before the concert`, file: `${ymdDots(sendIso)} send-${mdDots(iso)} JHO concert interest form email.docx` };
    case 'E-INTEREST-REMINDER': {
      const s = addDays(sendIso, d.interestReminderDays);
      return { sendIso: s, rule: `${d.interestReminderDays} days after the announcement, 1-2 days before the deadline`, file: `${ymdDots(s)} send-${mdDots(iso)} JHO interest form reminder email.docx` };
    }
    case 'E-ROSTER-SHEETMUSIC': {
      const s = addDays(first, -d.rosterLeadDays);
      return { sendIso: s, rule: `about ${d.rosterLeadDays} days before the first rehearsal`, file: `${ymdDots(s)} ${ini} send-${mdDots(iso)} Roster and Sheet Music.docx` };
    }
    case 'E-REHEARSAL-ORDER': {
      const s = saturdayBefore(rehearsal.iso);
      const kind = rehearsal.kind === 'sectionals' ? 'JHO sectionals rehearsal order email' : 'JHO rehearsal order email';
      return { sendIso: s, rule: 'the Saturday morning before the rehearsal', file: `${ymdDots(s)} send-${mdDots(rehearsal.iso)} ${kind}.docx` };
    }
    case 'E-DRESS-CONCERT-ORDER': {
      if (dress) {
        const s = saturdayBefore(dress);
        return { sendIso: s, rule: 'the Saturday before concert week', file: `${ymdDots(s)} send-${mdDots(dress)} and ${mdDots(iso)} JHO dress and concert order email.docx` };
      }
      const s = saturdayBefore(lastReal);
      return { sendIso: s, rule: 'the Saturday before the last rehearsal', file: `${ymdDots(s)} send-${mdDots(iso)} JHO concert details email.docx` };
    }
    case 'E-RUN-OF-SHOW': {
      const s = saturdayBefore(dress ?? lastReal);
      return { sendIso: s, rule: `to the Leadership Committee before the ${dress ? 'dress rehearsal' : 'last rehearsal'}`, file: `${ymdDots(iso)}-JHO Concert Run of Show-LC use only.docx` };
    }
    case 'E-THANKYOU': {
      const s = addDays(iso, d.thankYouLagDays);
      return { sendIso: s, rule: '1-2 days after the concert', file: `${ymdDots(s)} send-${mdDots(iso)} JHO post-concert thank-you email.docx` };
    }
    case 'E-AMPLIFY': {
      const s = addDays(iso, -d.amplifyLeadDays);
      const chad = ownerOf(kit, cycle, 'design') || 'Chad Tindel';
      return { sendIso: s, rule: 'as soon as the posts are live (past sends: 4 to 22 days before the concert)', file: `${ymdDots(s)} ${initialsOf(kit, chad)} send-${mdDots(iso)} JHO social amplify email.docx` };
    }
    case 'E-DONATION-DRIVE': return { sendIso: null, rule: 'one-off: when the news is ready', file: 'Donation Drive Announcement Email.docx' };
    case 'E-GENERAL-INFO-REMINDERS': {
      const s = addDays(first, -d.rosterLeadDays);
      return { sendIso: s, rule: 'before the roster email goes out; it links to this doc', file: `JHO General Info Reminders-${mdDots(iso)}.${iso.slice(0, 4)} cycle.docx` };
    }
    default: throw new Error(`no plan for ${type}`);
  }
}

/** Default email types (everything except the optional one-off). Order = a sensible reading order. */
export const DEFAULT_TYPES = [
  'E-INTEREST', 'E-INTEREST-REMINDER', 'E-GENERAL-INFO-REMINDERS', 'E-ROSTER-SHEETMUSIC', 'E-REHEARSAL-ORDER',
  'E-DRESS-CONCERT-ORDER', 'E-RUN-OF-SHOW', 'E-AMPLIFY', 'E-THANKYOU',
];
export const OPTIONAL_TYPES = ['E-DONATION-DRIVE'];

/**
 * Render one email instance into docx blocks.
 * @returns {{id, type, file, sendIso, sendBy, isNew, header, blanks, blocks, body, text}}
 */
export function renderEmail(type, cycle, kit, { rehearsal, warnings = [] } = {}) {
  const tpl = kit.templates.get(type);
  if (!tpl) throw new Error(`unknown email type ${type}`);
  const ctx = buildContext(cycle, kit, { type, rehearsal });
  const plan = planFor(type, cycle, kit, rehearsal);
  const body = renderBlocks(tpl.body, null, ctx, kit, []);
  const isNew = tpl.newWhen === 'always' || (type === 'E-REHEARSAL-ORDER' && (cycle.summer || +cycle.iso.slice(5, 7) === 7));
  const header = [];
  const hx = (s) => expand(s, null, ctx);
  if (tpl.kind === 'email') {
    const subject = cycle.hasDress ? tpl.subject : tpl.subjectNoDress ?? tpl.subject;
    header.push(['TO', toAddress(hx(tpl.to))], ['CC', toAddress(hx(tpl.cc))]);
    if (tpl.bcc) header.push(['BCC', toAddress(hx(tpl.bcc))]);
    header.push(['Subject', hx(subject)]);
  }
  const sendBy = plan.sendIso ? `${longWeekdayDate(plan.sendIso)} (${plan.rule})` : plan.rule;
  const authorName = tpl.author === 'design' ? firstName(ownerOf(kit, cycle, 'design')) || 'Chad' : tpl.author === 'LC' ? 'Leadership Committee' : clean(cycle.sender?.name ?? cycle.conductor?.name);
  header.push([tpl.kind === 'email' ? 'Send by' : 'Ready by', sendBy]);
  header.push([tpl.kind === 'email' ? 'From' : 'Author', mdEsc(authorName)]);

  // Blanks are read from the header AND the body, in reading order.
  const blankTexts = uniq([...header.map(([, v]) => v), ...body.map((b) => b.text)].flatMap(blanksOf));
  const noteOn = (n) => (typeof n === 'string' ? true : n.when ? truthy(lookup(n.when, null, ctx)) : n.unless ? !truthy(lookup(n.unless, null, ctx)) : true);
  const checks = [...tpl.notes.filter(noteOn).map((n) => (typeof n === 'string' ? n : n.text)), ...warnings];
  const title = !cycle.hasDress && tpl.titleNoDress ? tpl.titleNoDress : tpl.title;
  const label2 = rehearsal ? `${type} ${md(rehearsal.iso)}${rehearsal.kind === 'sectionals' ? ' (sectionals)' : ''}` : type;
  const who = ctx.who === 'LC' ? 'The Leadership Committee' : `${authorName}`;

  const blocks = [
    { type: 'p', text: `ROUGH DRAFT — written by the jho-email-drafts skill, not sent. ${mdEsc(who)} fills in the highlighted blanks${tpl.kind === 'email' ? ' and sends it' : ''}. Delete everything above the line before using the text.`, shade: 'D9D9D9' },
    { type: 'p', text: `**${label2} — ${title}**`, spaceAfter: 60 },
  ];
  if (isNew) blocks.push({ type: 'p', text: '[[NEW – no prior example]] This email type has no earlier draft in the Drive history; the wording is a proposal built from the nearest sent emails. Review it with extra care.' });
  blocks.push({ type: 'p', text: '**AUTHOR CHECKLIST**', spaceAfter: 40 });
  for (const t of blankTexts) blocks.push({ type: 'bullet', text: mdEsc(t) });
  for (const t of checks) blocks.push({ type: 'bullet', text: `Check: ${t}` });
  if (!blankTexts.length && !checks.length) blocks.push({ type: 'bullet', text: 'Read it through.' });
  for (const [k, v] of header) blocks.push({ type: 'p', text: `**${k}:** ${v}`, spaceAfter: 20 });
  blocks.push({ type: 'rule' });
  blocks.push(...body);
  const text = blocks.map((b) => stripMarkup(b.text ?? '')).join('\n');
  return {
    id: rehearsal ? `${type}-${rehearsal.iso}` : type,
    type,
    title,
    file: safeName(plan.file),
    sendIso: plan.sendIso,
    sendBy,
    isNew,
    header,
    body,
    blanks: blankTexts,
    blocks: blocks.map((b) => (b.type === 'rule' ? b : { ...b, runs: parseInline(b.text) })),
    text,
  };
}

/**
 * Every email for a cycle.
 * @param {object} rawCycle cycle.json contents
 * @param {object} kit from loadKit
 * @param {{only?: string[]}} [opts] only: exact ids (E-REHEARSAL-ORDER-2026-10-06) or base types (E-REHEARSAL-ORDER)
 * @returns {{emails: object[], warnings: string[], cycle: object}}
 */
export function generate(rawCycle, kit, { only } = {}) {
  const { cycle, warnings } = validateCycle(rawCycle);
  const want = only?.length ? only : null;
  const valid = new Set([...DEFAULT_TYPES, ...OPTIONAL_TYPES]);
  for (const o of want ?? []) {
    const base = [...valid].find((t) => o === t || o.startsWith(`${t}-20`));
    if (!base) throw new Error(`unknown email id "${String(o).replace(/[^\w-]/g, '?')}". Valid types: ${[...valid].join(', ')} (rehearsal orders also as E-REHEARSAL-ORDER-YYYY-MM-DD)`);
  }
  const keep = (id, type) => (want ? want.some((o) => o === id || o === type) : DEFAULT_TYPES.includes(type));
  const emails = [];
  for (const type of [...DEFAULT_TYPES, ...OPTIONAL_TYPES]) {
    if (type === 'E-REHEARSAL-ORDER') {
      for (const r of cycle.rehearsals.filter((x) => !x.skipped && x.kind !== 'dress')) {
        if (keep(`${type}-${r.iso}`, type)) emails.push(renderEmail(type, cycle, kit, { rehearsal: r, warnings }));
      }
    } else if (keep(type, type)) {
      emails.push(renderEmail(type, cycle, kit, { warnings }));
    }
  }
  if (want) {
    const unmatched = want.filter((o) => !emails.some((e) => e.id === o || e.type === o));
    if (unmatched.length) throw new Error(`--only matched nothing for: ${unmatched.map((o) => String(o).replace(/[^\w-]/g, '?')).join(', ')} (is that rehearsal skipped or the dress rehearsal?)`);
  }
  const names = emails.map((e) => e.file);
  const dup = names.find((n, i) => names.indexOf(n) !== i);
  if (dup) throw new Error(`two emails would be written to the same file name: ${dup}`);
  return { emails, warnings, cycle };
}
