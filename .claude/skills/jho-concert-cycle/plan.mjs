#!/usr/bin/env node
/**
 * plan — expands template.json for one concert (cycle.json) into a concrete plan: every task with a resolved due date,
 * owner, and dependencies. Writes cycle-plan.json + cycle-plan.md into --out (default: next to cycle.json).
 * Never touches Asana. Refuses impossible anchors and cyclic dependencies; FLAGS (never silently reorders) any
 * dependency whose blocker is due after the task it blocks. Past-due tasks are flagged OVERDUE.
 *
 *   node plan.mjs --data pr/20261209_Concert/cycle.json [--out dir] [--confirm] [--today yyyy-mm-dd]
 *   --confirm records that the user approved this exact plan (create-asana.mjs --create requires it). Only pass it
 *   after the user has reviewed cycle-plan.md.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { addDays, diffDays, isIso, mdy, compact, seasonOf, weekdayName, weekdayIndex, todayIso, givingTuesdayIso } from './dates.mjs';
import { confine, ensureConcertDir, safeWrite, planHash, sha256 } from './safe.mjs';
import { proposeCalendar, toCycleRehearsals, formatTable, HOLIDAY_RULES } from './propose-calendar.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export class PlanError extends Error { constructor(m) { super(m); this.name = 'PlanError'; } }
const fail = (m) => { throw new PlanError(m); };
const readJson = async (p) => JSON.parse(await readFile(p, 'utf8'));

export const loadTemplate = () => readJson(path.join(HERE, 'template.json'));
/** owners.json holds names only. Emails are never read here: the plan carries no contact data (see loadLocalEmails). */
export async function loadOwners() {
  return readJson(path.join(HERE, 'owners.json'));
}
/**
 * Gitignored owners.local.json { "Name": "email" }. Read by create-asana.mjs at --create/dry-run time ONLY, so emails
 * never enter cycle-plan.json and the plan hash does not depend on them. A missing file means no local emails.
 */
export async function loadLocalEmails(dir = HERE) {
  let o;
  try { o = await readJson(path.join(dir, 'owners.local.json')); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; }
  if (!o || typeof o !== 'object' || Array.isArray(o)) fail('owners.local.json must be an object { "Name": "email" }');
  for (const [name, email] of Object.entries(o)) if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+$/.test(email)) fail(`owners.local.json: the value for "${name}" is not an email address`);
  return o;
}
export const loadAnnual = () => readJson(path.join(HERE, 'annual.json'));

/**
 * Season-level dates for annual items, from annual.json `anchors`. A `md` anchor is a month-day in the season's start year
 * (`year: "start"`, e.g. the Aug 1 season start) or the year after it (`year: "end"`, e.g. the Feb mid-season update). A
 * `rule` anchor is computed (`tuesdayAfterThanksgiving`, the Giving Tuesday of the season's start year). Edit the md values
 * in annual.json to move a default date; per-item offsets are days from the anchor.
 * @returns {Record<string, string>} anchor name -> yyyy-mm-dd for this season
 */
export function annualAnchorDates(anchors = {}, startYear) {
  const out = {};
  for (const [name, a] of Object.entries(anchors)) {
    if (a.rule === 'tuesdayAfterThanksgiving') { out[name] = givingTuesdayIso(startYear); continue; }
    if (a.rule !== undefined) fail(`annual anchor ${name}: unknown rule "${a.rule}"`);
    const year = a.year === 'end' ? startYear + 1 : a.year === 'start' ? startYear : fail(`annual anchor ${name}: year must be "start" or "end"`);
    const iso = `${year}-${a.md}`;
    if (!/^\d{2}-\d{2}$/.test(String(a.md)) || !isIso(iso)) fail(`annual anchor ${name}: md must be a real MM-DD, got ${JSON.stringify(a.md)}`);
    out[name] = iso;
  }
  return out;
}

/**
 * Annual items with an `anchor` get a due date: anchorDate + offset days (offset defaults to 0). Items without an anchor keep
 * their free-text `when` and have due: null. Returns the list plus dependency-order violations among dated items. Nothing is
 * reordered; a violation is reported.
 */
export function resolveAnnual(annual, startYear, today) {
  const anchorDates = annualAnchorDates(annual?.anchors ?? {}, startYear);
  const tasks = annual?.tasks ?? [];
  const ids = new Set();
  for (const a of tasks) {
    if (ids.has(a.id)) fail(`annual ${a.id}: duplicate id in annual.json`);
    ids.add(a.id);
  }
  for (const a of tasks) {
    for (const b of a.blockedBy ?? []) if (!ids.has(b)) fail(`annual ${a.id}: blockedBy ${b} is not an annual id in annual.json`);
  }
  // Cycle check over every blockedBy edge, dated or not (A010/A011 have no anchor, and a cycle through them must fail too).
  const edges = new Map(tasks.map((a) => [a.id, a.blockedBy ?? []]));
  const state = new Map(); // undefined = new, 1 = on the stack, 2 = done
  const visit = (id, path) => {
    if (state.get(id) === 2) return;
    if (state.get(id) === 1) fail(`annual dependency cycle: ${[...path.slice(path.indexOf(id)), id].join(' -> ')}`);
    state.set(id, 1);
    for (const b of edges.get(id)) visit(b, [...path, id]);
    state.set(id, 2);
  };
  for (const a of tasks) visit(a.id, []);
  const list = tasks.map((a) => {
    let due = null;
    if (a.anchor !== undefined) {
      if (!(a.anchor in anchorDates)) fail(`annual ${a.id}: unknown anchor "${a.anchor}" (annual.json anchors: ${Object.keys(anchorDates).join(', ')})`);
      if (a.offset !== undefined && !Number.isInteger(a.offset)) fail(`annual ${a.id}: offset must be a whole number of days`);
      due = addDays(anchorDates[a.anchor], a.offset ?? 0);
    }
    return { a, due };
  });
  const byId = new Map(list.map((x) => [x.a.id, x.due]));
  const violations = [];
  for (const { a, due } of list) {
    for (const b of a.blockedBy ?? []) {
      const bd = byId.get(b);
      if (due && bd && bd > due) violations.push({ task: a.id, blocker: b, taskDue: due, blockerDue: bd });
    }
  }
  return { list: list.map(({ a, due }) => ({ ...a, due, past: due !== null && due < today })), violations };
}

// ---------- cycle.json ----------
export const INTAKE_QUESTIONS = [
  'Concert date, weekday, time, doors',
  'Who conducts, and who writes and sends the conductor emails (assume Alex Wen for Dec/Mar/May and Wenqi Li for July; CONFIRM)',
  'Venue name, address, and parking (explicit yes/no)',
  'Soloists / guest artists (name, instrument, paid or not)',
  'Repertoire status: final with LC sign-off, or still open',
  'Rehearsal dates: confirm or correct the proposed calendar, including sectionals and holiday skips',
  'Owner overrides (ownersOverride) if any role should not use the default',
];

export function createSkeleton(iso, { today } = {}) {
  if (!isIso(iso)) fail(`not a real ISO date: ${iso}`);
  const cal = proposeCalendar({ iso });
  const summer = cal.variant === 'summer';
  const month = +iso.slice(5, 7);
  return {
    iso, dayname: weekdayName(iso), time: null, doors: null, season: seasonOf(iso), variant: cal.variant,
    conductor: { name: summer || month === 7 ? 'Wenqi Li' : 'Alex Wen', title: summer || month === 7 ? 'Assistant Conductor' : 'Artistic Director' },
    sender: { name: summer || month === 7 ? 'Wenqi Li' : 'Alex Wen' },
    venue: { name: null, address: null, parking: null },
    rehearsal: { weekday: 'Tuesday', time: null, location: 'TRCS', sectionalsIndex: summer ? null : 4 },
    rehearsals: toCycleRehearsals(cal),
    repertoire: [], soloists: [],
    links: { generalInfo: '', sheetMusic: '', interestForm: '', responses: '', facebook: '', instagram: '', x: '', surveyShort: '', surveyLong: '' },
    interestForm: { sendIso: '', deadlineIso: '', saveTheDates: [] },
    drive: { concertFolderId: '', musicFolderId: '' },
    ownersOverride: {},
    _unconfirmed: ['conductor', 'sender', 'variant', 'rehearsals', 'time', 'venue', 'repertoire', 'soloists'],
  };
}

export function validateCycle(c) {
  if (!c || !isIso(c.iso)) fail(`cycle.json iso must be a real date, got ${JSON.stringify(c?.iso)}`);
  if (!Array.isArray(c.rehearsals) || !c.rehearsals.length) fail('cycle.json has no rehearsals: run propose-calendar.mjs and paste the corrected list');
  const warn = [];
  const act = [];
  for (const r of c.rehearsals) {
    if (!isIso(r.iso)) fail(`rehearsal date is not a real date: ${JSON.stringify(r.iso)}`);
    if (!['regular', 'sectionals', 'dress'].includes(r.kind)) fail(`rehearsal ${r.iso}: kind must be regular|sectionals|dress`);
    if (!r.skipped) { if (r.iso > c.iso) fail(`rehearsal ${r.iso} is after the concert ${c.iso}`); act.push(r); }
  }
  if (!act.length) fail('every rehearsal is skipped');
  if (new Set(act.map((r) => r.iso)).size !== act.length) fail('duplicate active rehearsal dates');
  const dress = act.filter((r) => r.kind === 'dress');
  if (dress.length > 1) fail('more than one dress rehearsal');
  if (dress[0] && dress[0].iso >= c.iso) fail(`dress rehearsal ${dress[0].iso} must be before the concert`);
  if (dress[0] && dress[0].iso !== addDays(c.iso, -1)) warn.push(`dress rehearsal ${dress[0].iso} is not the day before the concert`);
  if (act.filter((r) => r.kind === 'sectionals').length > 1) warn.push('more than one sectionals rehearsal');
  const f = c.interestForm ?? {};
  if (f.sendIso && !isIso(f.sendIso)) fail(`interestForm.sendIso is not a date: ${f.sendIso}`);
  if (f.deadlineIso && !isIso(f.deadlineIso)) fail(`interestForm.deadlineIso is not a date: ${f.deadlineIso}`);
  if (f.sendIso && f.sendIso >= c.iso) fail('interest form send date is on/after the concert');
  if (f.sendIso && f.deadlineIso && f.deadlineIso <= f.sendIso) fail('interest form deadline must be after the send date');
  return warn;
}

// ---------- owners ----------
export function resolveOwners(cycle, ownersCfg, summer) {
  const roles = ownersCfg.roles;
  const out = {};
  // Owner objects carry names, flags and the source only. No email: it is resolved from owners.local.json at --create time.
  const mk = (role, name, extra) => ({ role, name, asana: extra.asana ?? true,
    default: !!extra.default, pendingGroupDecision: !!extra.pendingGroupDecision, source: extra.source, note: extra.note ?? null });
  const resolve = (role, seen = []) => {
    if (out[role]) return out[role];
    const cfg = roles[role] ?? fail(`unknown role "${role}" (not in owners.json)`);
    const ov = cycle.ownersOverride?.[role];
    if (ov) {
      const o = typeof ov === 'string' ? { name: ov } : ov;
      if (o.email !== undefined) fail(`cycle.json ownersOverride for "${role}" has an email: emails belong in the gitignored owners.local.json, not in cycle.json`);
      return (out[role] = mk(role, o.name, { asana: o.asana, source: 'cycle.json ownersOverride', default: false, pendingGroupDecision: false }));
    }
    const unconf = (cycle._unconfirmed ?? []).some((x) => new RegExp(`\\b${role}\\b`, 'i').test(String(x)));
    const fromCycle = role === 'conductor' ? cycle.conductor?.name : role === 'sender' ? cycle.sender?.name : role === 'coordinator' ? cycle.coordinator : null;
    if (fromCycle) return (out[role] = mk(role, fromCycle, { source: unconf ? 'cycle.json (UNCONFIRMED assumption)' : 'cycle.json', default: unconf, pendingGroupDecision: unconf, asana: true }));
    if (cfg.followsRole && !(role === 'sender' && cycle.sender?.name)) {
      if (seen.includes(role)) fail(`role loop at ${role}`);
      const base = resolve(cfg.followsRole, [...seen, role]);
      return (out[role] = { ...base, role, source: `follows ${cfg.followsRole}` });
    }
    return (out[role] = mk(role, summer && cfg.summerName ? cfg.summerName : cfg.name, { ...cfg, source: 'owners.json default', note: cfg.note }));
  };
  for (const r of Object.keys(roles)) resolve(r);
  return out;
}

// ---------- expansion ----------
const clean = (s) => s.replace(/\s+/g, ' ').replace(/\s+([,.;:)])/g, '$1').trim();
function render(title, vars, id) {
  return clean(title.replace(/\{(\w+)\}/g, (_, k) => (k in vars && vars[k] != null ? String(vars[k]) : fail(`template ${id}: unknown placeholder {${k}}`))));
}

export function buildPlan(cycle, { template, owners, annual, today = todayIso() } = {}) {
  const warnings = validateCycle(cycle);
  const act = cycle.rehearsals.filter((r) => !r.skipped).map((r) => ({ ...r })).sort((a, b) => a.iso.localeCompare(b.iso));
  const T = cycle.iso;
  const inferred = [];
  let variant = cycle.variant;
  if (!variant) { variant = weekdayIndex(T) === 0 ? 'summer' : 'standard'; inferred.push(`variant inferred as ${variant} from the concert weekday: confirm`); }
  const summer = variant === 'summer';
  // rehearsal.sectionalsIndex (1-based) marks the sectionals rehearsal only when no rehearsal already has kind 'sectionals'.
  const sIdx = cycle.rehearsal?.sectionalsIndex;
  if (!summer && sIdx && !act.some((r) => r.kind === 'sectionals')) {
    const pick = act[sIdx - 1];
    if (!pick) fail(`rehearsal.sectionalsIndex ${sIdx} but only ${act.length} rehearsals`);
    if (pick.kind === 'dress') fail(`rehearsal.sectionalsIndex ${sIdx} points at the dress rehearsal`);
    pick.kind = 'sectionals';
    pick.note = [pick.note, `sectionals = rehearsal #${sIdx} (cycle.json rehearsal.sectionalsIndex)`].filter(Boolean).join('; ');
  }
  const dressR = act.find((r) => r.kind === 'dress');
  const secR = act.find((r) => r.kind === 'sectionals');
  const R1 = act[0].iso;
  const FS = cycle.interestForm?.sendIso || addDays(T, -119);
  const FD = cycle.interestForm?.deadlineIso || addDays(FS, 7);
  if (FD <= FS) fail('interest form deadline must be after the send date');
  if (FS >= R1) fail(`interest form send date ${FS} is on/after the first rehearsal ${R1}`);
  const anchors = { T, R1, FS, FD, ...(secR ? { Rs: secR.iso } : {}), ...(dressR ? { D: dressR.iso } : {}) };

  const flags = {
    soloists: (cycle.soloists ?? []).length > 0,
    paidSoloists: (cycle.soloists ?? []).some((s) => s.paid !== false),
    summer, notSummer: !summer, sectionals: !!secR, dress: !!dressR, venueNew: cycle.venue?.isNew === true,
  };
  const ownerMap = resolveOwners(cycle, owners, summer);
  const conductorName = ownerMap.conductor.name;
  const venueName = cycle.venue?.name || 'the venue (TBD)';
  const D = dressR?.iso;
  const baseVars = {
    cycle: mdy(T), T: mdy(T), season: cycle.season || seasonOf(T), conductor: conductorName, sender: ownerMap.sender.name,
    coordinator: ownerMap.coordinator.name, programNotes: ownerMap.programNotes.name, venue: venueName, R1: mdy(R1), F: mdy(FD), Rs: secR ? mdy(secR.iso) : '', D: D ? mdy(D) : '',
    soloists: (cycle.soloists ?? []).map((s) => s.name).join(', '),
    dressClause: D ? ` and ${mdy(D)} dress-rehearsal order` : '',
    dressVenueClause: D ? ` (dress ${mdy(D)} and concert ${mdy(T)})` : '',
    PN: mdy(addDays(T, -24)), YYYYMMDD: compact(T),
  };

  const tmpl = new Map(template.tasks.map((t) => [t.id, t]));
  if (tmpl.size !== template.tasks.length) fail('template has duplicate ids');
  for (const t of template.tasks) {
    if (!template.groups.includes(t.group)) fail(`template ${t.id}: group "${t.group}" not in groups`);
    for (const b of [...t.blockedBy, ...(t.blockedByFirst ?? [])]) if (!tmpl.has(b.replace(/\[.*\]$/, ''))) fail(`template ${t.id}: blockedBy unknown id ${b}`);
  }

  // instances
  const inst = [];
  for (const t of template.tasks) {
    if (!(t.when ?? []).every((f) => (f in flags ? flags[f] : fail(`template ${t.id}: unknown flag ${f}`)))) continue;
    if (t.recurrence === 'perRehearsal') {
      const list = act.filter((r) => !(t.skipKinds ?? []).includes(r.kind));
      list.forEach((r, i) => inst.push({ t, k: i + 1, n: list.length, base: r.iso, vars: { Rk: mdy(r.iso), k: i + 1, n: list.length, kindLabel: r.kind === 'sectionals' ? 'sectionals' : '' } }));
    } else {
      if (!(t.anchor in anchors)) fail(`task ${t.id}: anchor ${t.anchor} is not defined for this cycle (impossible anchor)`);
      inst.push({ t, k: null, base: anchors[t.anchor], vars: {} });
    }
  }
  const keyOf = (id, k) => (k == null ? id : `${id}[${k}]`);
  const byKey = new Map();
  for (const i of inst) {
    i.key = keyOf(i.t.id, i.k);
    const o = ownerMap[i.t.role] ?? fail(`task ${i.t.id}: unknown role ${i.t.role}`);
    i.owner = o;
    i.due = addDays(i.base, i.t.offset);
    byKey.set(i.key, i);
  }
  for (const i of inst) {
    const edges = [...i.t.blockedBy, ...(i.k === 1 ? i.t.blockedByFirst ?? [] : [])];
    i.blockedBy = [];
    for (const e of edges) {
      const m = /^(\w+)\[(k|k-1)\]$/.exec(e);
      let key;
      if (m) { const kk = m[2] === 'k' ? i.k : i.k - 1; if (kk < 1) continue; key = keyOf(m[1], kk); }
      else key = e;
      if (byKey.has(key)) i.blockedBy.push(key);
      else if (!m && inst.some((x) => x.t.id === e)) fail(`task ${i.key}: plain dependency on recurring family ${e}`);
    }
  }
  // acyclic
  const indeg = new Map(inst.map((i) => [i.key, i.blockedBy.length]));
  const users = new Map(inst.map((i) => [i.key, []]));
  for (const i of inst) for (const b of i.blockedBy) users.get(b).push(i.key);
  const queue = [...indeg].filter(([, d]) => d === 0).map(([k]) => k);
  let seen = 0;
  while (queue.length) { const k = queue.pop(); seen++; for (const u of users.get(k)) { indeg.set(u, indeg.get(u) - 1); if (!indeg.get(u)) queue.push(u); } }
  if (seen !== inst.length) fail(`dependency cycle among: ${[...indeg].filter(([, d]) => d > 0).map(([k]) => k).join(', ')}`);

  const violations = [];
  const tasks = inst.map((i) => {
    const vars = { ...baseVars, ...i.vars };
    const fl = [];
    const t = {
      key: i.key, id: i.t.id, group: i.t.group, title: render(i.t.title, vars, i.t.id), role: i.t.role,
      owner: { name: i.owner.name, asana: i.owner.asana, default: i.owner.default, pendingGroupDecision: i.owner.pendingGroupDecision, source: i.owner.source },
      anchor: i.t.recurrence ? `Rk#${i.k}` : i.t.anchor, anchorDate: i.base, offset: i.t.offset, due: i.due,
      blockedBy: i.blockedBy, notes: i.t.notes || '', optional: !!i.t.optional, venueDependent: !!i.t.venueDependent, skill: i.t.skill ?? null,
      overdue: i.due < today, flags: fl,
    };
    if (t.overdue) fl.push(`OVERDUE (${diffDays(today, i.due)}d)`);
    if (t.optional) fl.push('optional/if needed');
    if (t.venueDependent) fl.push('venue-dependent default: editable');
    if (i.owner.default) fl.push('owner is a default pending group decision');
    for (const b of i.blockedBy) {
      const bi = byKey.get(b);
      if (bi.due > i.due) { const v = { task: i.key, blocker: b, taskDue: i.due, blockerDue: bi.due }; violations.push(v); fl.push(`DEPENDENCY ORDER: blocker ${b} is due ${bi.due}, after this task`); }
    }
    return t;
  });
  const gi = new Map(template.groups.map((g, n) => [g, n]));
  tasks.sort((a, b) => gi.get(a.group) - gi.get(b.group) || a.due.localeCompare(b.due) || a.key.localeCompare(b.key));

  // A null owner (role with no name yet) is unassigned too: it is listed under "Needs an owner", not as an Asana-user problem.
  const unassigned = tasks.filter((t) => !t.owner.name || !t.owner.asana).map((t) => ({ key: t.key, title: t.title, owner: t.owner.name, reason: t.owner.name ? 'not an Asana user (external or group role)' : 'no owner named yet' }));
  const needsOwner = tasks.filter((t) => !t.owner.name).map((t) => ({ key: t.key, title: t.title, role: t.role }));
  const unknown = [];
  if (!cycle.venue?.name) unknown.push('venue name');
  if (cycle.venue && cycle.venue.parking == null) unknown.push('venue parking (explicit yes/no)');
  if (!(cycle.repertoire ?? []).length) unknown.push('repertoire');
  if (!cycle.time) unknown.push('concert time');
  if (cycle.rehearsal && !cycle.rehearsal.time) unknown.push('rehearsal time');
  if (!flags.soloists) unknown.push('soloists: none listed, soloist tasks omitted (confirm there are no guest artists)');
  const defaultsInUse = Object.values(ownerMap).filter((o) => o.default).map((o) => ({ role: o.role, name: o.name }));
  const groupsOut = template.groups.map((g) => ({ name: g, count: tasks.filter((t) => t.group === g).length })).filter((g) => g.count);
  const ann = resolveAnnual(annual, +baseVars.season.slice(0, 4), today);
  return {
    version: 1, generatedFor: T, today, confirmed: null, variant, season: baseVars.season,
    cycle: { iso: T, dayname: cycle.dayname ?? weekdayName(T), time: cycle.time ?? null, conductor: conductorName, sender: ownerMap.sender.name, coordinator: ownerMap.coordinator.name, venue: cycle.venue ?? null, soloists: cycle.soloists ?? [] },
    anchors, calendar: act.map((r) => ({ iso: r.iso, weekday: weekdayName(r.iso), kind: r.kind, note: r.note ?? '' })),
    skippedWeeks: cycle.rehearsals.filter((r) => r.skipped).map((r) => ({ iso: r.iso, note: r.note ?? '' })),
    flags, groups: groupsOut, tasks, violations,
    counts: { tasks: tasks.length, overdue: tasks.filter((t) => t.overdue).length, violations: violations.length, unassigned: unassigned.length, needsOwner: needsOwner.length, edges: tasks.reduce((n, t) => n + t.blockedBy.length, 0) },
    unassigned, needsOwner, unknown, inferred, warnings, defaultsInUse,
    owners: Object.fromEntries(Object.entries(ownerMap).map(([r, o]) => [r, { name: o.name, asana: o.asana, default: o.default, pendingGroupDecision: o.pendingGroupDecision, source: o.source }])),
    annual: ann.list.map((a) => ({ id: a.id, title: render(a.title, baseVars, a.id), role: a.role, owner: ownerMap[a.role]?.name ?? null, when: a.when, notes: a.notes ?? '', blockedBy: a.blockedBy ?? [], belongsIn: `${baseVars.season} Programming`, anchor: a.anchor ?? null, offset: a.offset ?? null, due: a.due, past: a.past })),
    annualViolations: ann.violations,
  };
}

/** Transitive blockers of a key, ordered by due date. */
export function ancestors(plan, key) {
  const m = new Map(plan.tasks.map((t) => [t.key, t]));
  const seen = new Set();
  const walk = (k) => { for (const b of m.get(k)?.blockedBy ?? []) if (!seen.has(b)) { seen.add(b); walk(b); } };
  walk(key);
  return [...seen].map((k) => m.get(k)).sort((a, b) => a.due.localeCompare(b.due) || a.key.localeCompare(b.key));
}

export function renderMarkdown(plan) {
  const L = [];
  const c = plan.cycle;
  const owner = (t) => (t.owner.name ? `${t.owner.name}${t.owner.default ? ' (default)' : ''}${t.owner.asana ? '' : ' [not in Asana]'}` : `NEEDS AN OWNER (role ${t.role})`);
  L.push(`# JHO ${plan.generatedFor.replaceAll('-', '.')} Concert: cycle plan (DRAFT, nothing created in Asana)`, '',
    `Generated against today = ${plan.today}. Status: ${plan.confirmed ? `CONFIRMED by user ${plan.confirmed.at}` : 'NOT CONFIRMED: review, correct, then re-run with --confirm'}`, '',
    '## Summary', '',
    `- Concert: ${c.dayname} ${plan.generatedFor}${c.time ? ` ${c.time}` : ''}, season ${plan.season}, variant ${plan.variant}`,
    `- Conductor ${c.conductor}; emails sent by ${c.sender}; coordinator ${c.coordinator}; venue ${c.venue?.name ?? 'UNKNOWN'}; soloists ${c.soloists.length ? c.soloists.map((s) => s.name).join(', ') : 'none'}`,
    `- ${plan.counts.tasks} tasks in ${plan.groups.length} groups, ${plan.counts.edges} dependency edges; ${plan.counts.overdue} OVERDUE, ${plan.counts.violations} dependency-order violations, ${plan.counts.unassigned} unassignable (${plan.counts.needsOwner} need an owner)`,
    `- Groups: ${plan.groups.map((g) => `${g.name} (${g.count})`).join('; ')}`, '');
  if (plan.inferred.length) L.push('### Inferred (confirm)', ...plan.inferred.map((x) => `- ${x}`), '');
  if (plan.unknown.length) L.push('### Unknown / still to ask', ...plan.unknown.map((x) => `- ${x}`), '');
  if (plan.warnings.length) L.push('### Warnings', ...plan.warnings.map((x) => `- ${x}`), '');
  L.push('## Proposed rehearsal calendar (confirm or correct)', '', '| # | Date | Day | Kind | Note |', '|---|---|---|---|---|');
  plan.calendar.forEach((r, i) => L.push(`| ${i + 1} | ${r.iso} | ${r.weekday} | ${r.kind} | ${r.note} |`));
  if (plan.skippedWeeks.length) L.push('', `Skipped weeks: ${plan.skippedWeeks.map((s) => `${s.iso} (${s.note})`).join('; ')}`);
  L.push('', 'Holiday rules: ' + HOLIDAY_RULES.slice(0, 3).join('; ') + '; other federal holidays are flagged only.', '');
  L.push('## Owner defaults (pending group decision)', '', '| Role | Person | Source |', '|---|---|---|');
  for (const [r, o] of Object.entries(plan.owners)) if (plan.tasks.some((t) => t.role === r)) L.push(`| ${r} | ${o.name ?? '(none: needs an owner)'} | ${o.source}${o.default ? ' (default: pendingGroupDecision)' : ''} |`);
  L.push('');
  L.push('Assignees are matched to Asana users at --create time: by the email in the gitignored owners.local.json when present, otherwise by exact name (create-asana refuses name-only matches unless --allow-name-match). This plan carries no emails.', '');
  L.push('## Needs an owner', '', 'Created UNASSIGNED in Asana until a name is set (owners.json role, or cycle.json ownersOverride).', '');
  L.push(...(plan.needsOwner.length ? plan.needsOwner.map((u) => `- ${u.key} ${u.title} (role ${u.role})`) : ['- none']), '');
  L.push('## Unassigned / unknown owners', '');
  const external = plan.unassigned.filter((u) => u.owner);
  L.push(...(external.length ? external.map((u) => `- ${u.key} ${u.title} (${u.owner}: ${u.reason})`) : ['- none']), '');
  L.push('## Poster gate and publicity chain', '');
  const poster = plan.tasks.find((t) => t.id === 'T121');
  if (poster) {
    L.push(`Poster ${poster.key} (due ${poster.due}) cannot start until all of these are done (in due order):`, '');
    for (const a of ancestors(plan, 'T121')) L.push(`- ${a.due} ${a.key} ${a.title} [${owner(a)}]`);
    L.push('', 'Blocked by the poster (directly): ' + plan.tasks.filter((t) => t.blockedBy.includes('T121')).map((t) => t.key).join(', '));
    const mc = plan.tasks.filter((t) => ['T160', 'T161', 'T162'].includes(t.id));
    L.push('', 'MailChimp (checkable to-dos, no drafting): ' + mc.map((t) => `${t.key} ${t.due} <- ${t.blockedBy.join(',')}`).join('; '), '');
  }
  L.push('## Overdue and dependency problems', '');
  const od = plan.tasks.filter((t) => t.overdue);
  L.push(`${od.length} tasks are due before ${plan.today}. They are flagged below as **OVERDUE**; decide per task whether to do it late, compress, or drop.`, '');
  L.push(...(plan.violations.length ? plan.violations.map((v) => `- ${v.task} (due ${v.taskDue}) is blocked by ${v.blocker} due ${v.blockerDue}: blocker is later than the task. Adjust a date or the edge.`) : ['- no dependency-order violations']), '');
  L.push('## Annual and next-cycle items (NOT created in this project)', '');
  for (const a of plan.annual) L.push(`- ${a.id} ${a.title} [${a.owner ?? a.role}] (${a.when})${a.due ? `, due ${a.due}${a.past ? ' (PAST)' : ''}` : ''}: belongs in ${a.belongsIn}${a.blockedBy.length ? `; after ${a.blockedBy.join(', ')}` : ''}${a.notes ? `. ${a.notes}` : ''}`);
  for (const v of plan.annualViolations ?? []) L.push(`- DEPENDENCY ORDER (annual): ${v.task} (due ${v.taskDue}) is after ${v.blocker} (due ${v.blockerDue}): adjust an offset in annual.json.`);
  L.push('');
  L.push('## Tasks by group', '');
  for (const g of plan.groups) {
    L.push(`### ${g.name}`, '', '| Due | ID | Task | Owner | Blocked by | Flags |', '|---|---|---|---|---|---|');
    for (const t of plan.tasks.filter((x) => x.group === g.name)) {
      L.push(`| ${t.due} | ${t.key} | ${t.title}${t.skill ? ` (skill: ${t.skill})` : ''} | ${owner(t)} | ${t.blockedBy.join(', ') || '-'} | ${t.flags.filter((f) => !f.startsWith('owner is a default')).join('; ')} |`);
    }
    L.push('');
  }
  return L.join('\n');
}

export function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]; const val = () => argv[++i] ?? fail(`${a} needs a value`);
    if (a === '--data') o.data = val(); else if (a === '--out') o.out = val(); else if (a === '--iso') o.iso = val();
    else if (a === '--today') o.today = val(); else if (a === '--confirm') o.confirm = true;
    else if (a === '--allow-unconfirmed') o.allowUnconfirmed = true; else fail(`unknown argument ${a}`);
  }
  return o;
}

/** cycle.json with the computed interest-form dates and variant filled in when empty (both skills read the same values). */
export function fillComputed(cycle, plan) {
  const filled = { ...cycle, interestForm: { ...(cycle.interestForm ?? {}) } };
  if (!filled.interestForm.sendIso) filled.interestForm.sendIso = plan.anchors.FS;
  if (!filled.interestForm.deadlineIso) filled.interestForm.deadlineIso = plan.anchors.FD;
  if (!filled.variant) filled.variant = plan.variant;
  return filled;
}

/** What is still unconfirmed in cycle.json / the plan (blocks --confirm unless --allow-unconfirmed). */
export const unconfirmedItems = (cycle, plan) => [...(cycle._unconfirmed ?? []).map((x) => `cycle.json _unconfirmed: ${x}`), ...(plan.unknown ?? []).map((x) => `plan unknown: ${x}`)];

/** Record the user's approval of an existing cycle-plan.json: sha256 of the plan (without `confirmed`). */
export function confirmPlan(plan, cycle, cycleText, { allowUnconfirmed = false, today = todayIso() } = {}) {
  if (plan.cycleSha256 !== sha256(cycleText)) fail('cycle.json changed since cycle-plan.json was generated: re-run plan.mjs, review, then --confirm');
  const open = unconfirmedItems(cycle, plan);
  if (open.length && !allowUnconfirmed) fail(`refusing to confirm while items are unconfirmed (pass --allow-unconfirmed to override):\n${open.map((x) => `  - ${x}`).join('\n')}`);
  return { ...plan, confirmed: { at: today, sha256: planHash(plan), allowedUnconfirmed: open } };
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (!o.data) fail('usage: plan.mjs --data <cycle.json> [--out dir] [--confirm [--allow-unconfirmed]] [--iso date (to create a skeleton)]');
  const dataPath = await confine(o.data, { what: '--data' });
  const outDir = await ensureConcertDir(o.out ?? path.dirname(dataPath));
  const today = o.today ?? todayIso();
  if (!isIso(today)) fail(`--today is not a date: ${today}`);
  let cycleText;
  try { cycleText = await readFile(dataPath, 'utf8'); } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    const iso = o.iso ?? /(\d{4})(\d{2})(\d{2})_Concert/.exec(dataPath)?.slice(1).join('-');
    if (!iso) fail(`${dataPath} does not exist; pass --iso <concert date> to create a skeleton`);
    await ensureConcertDir(path.dirname(dataPath));
    await safeWrite(dataPath, JSON.stringify(createSkeleton(iso), null, 2) + '\n');
    console.log(`Wrote skeleton ${dataPath}. Nothing planned yet. Intake values to confirm with the user:\n${INTAKE_QUESTIONS.map((q) => `  - ${q}`).join('\n')}\n\nProposed rehearsal calendar:\n${formatTable(proposeCalendar({ iso }))}`);
    process.exit(2);
  }
  const cycle = JSON.parse(cycleText);
  if (o.confirm) {
    let plan;
    try { plan = JSON.parse(await readFile(path.join(outDir, 'cycle-plan.json'), 'utf8')); } catch { fail('--confirm needs an existing cycle-plan.json: run plan.mjs first and let the user review it'); }
    const confirmed = confirmPlan(plan, cycle, cycleText, { allowUnconfirmed: o.allowUnconfirmed, today });
    await safeWrite(path.join(outDir, 'cycle-plan.json'), JSON.stringify(confirmed, null, 2) + '\n');
    await safeWrite(path.join(outDir, 'cycle-plan.md'), renderMarkdown(confirmed) + '\n');
    console.log(`Plan CONFIRMED. sha256 ${confirmed.confirmed.sha256.slice(0, 8)} (create-asana.mjs recomputes this; any later edit to cycle-plan.json is refused).`);
    if (confirmed.confirmed.allowedUnconfirmed.length) console.log(`Confirmed WITH unconfirmed items:\n${confirmed.confirmed.allowedUnconfirmed.map((x) => `  - ${x}`).join('\n')}`);
    return;
  }
  const plan = buildPlan(cycle, { template: await loadTemplate(), owners: await loadOwners(), annual: await loadAnnual(), today });
  // Both the form skill and this one must read the same interest-form dates: write the computed ones when empty.
  const filled = fillComputed(cycle, plan);
  const changed = JSON.stringify(filled) !== JSON.stringify(cycle);
  const finalText = changed ? JSON.stringify(filled, null, 2) + '\n' : cycleText;
  if (changed) { await safeWrite(dataPath, finalText); console.log(`Wrote computed interestForm.sendIso=${filled.interestForm.sendIso} deadlineIso=${filled.interestForm.deadlineIso} variant=${filled.variant} into ${dataPath}`); }
  plan.cycleSha256 = sha256(finalText);
  await safeWrite(path.join(outDir, 'cycle-plan.json'), JSON.stringify(plan, null, 2) + '\n');
  await safeWrite(path.join(outDir, 'cycle-plan.md'), renderMarkdown(plan) + '\n');
  console.log(`Wrote ${path.join(outDir, 'cycle-plan.md')} and cycle-plan.json: ${plan.counts.tasks} tasks, ${plan.counts.edges} edges, ${plan.counts.overdue} overdue, ${plan.counts.violations} violations, ${plan.counts.unassigned} unassignable.`);
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main().catch((e) => { console.error(`error: ${e.message}`); process.exit(e instanceof PlanError ? 1 : 3); });
