#!/usr/bin/env node
/**
 * create-asana — turns a confirmed cycle-plan.json into an Asana project. DRY RUN BY DEFAULT.
 *
 *   node create-asana.mjs --plan <cycle-plan.json> --pat-file <path> [--create] [--into-existing <gid>]
 *        [--allow-violations] [--allow-unassigned <N>] [--allow-name-match] [--confirm-sha <8 hex>]
 *
 * Dry run: GET requests only (the client itself refuses anything else). Prints exactly what --create would do.
 * Emails come from the gitignored owners.local.json at run time (never from the plan). A person with no local email is
 *   matched by exact name; name-only matches are listed in the dry run and refused by --create unless --allow-name-match.
 * --create needs: plan.confirmed.sha256 matching the plan as it is now (an edit after `plan.mjs --confirm` is refused),
 *   `--allow-unassigned N` where N is EXACTLY the number of tasks with no assignee (a mismatch is refused), and
 *   (if given) --confirm-sha matching.
 * Project name is derived from the validated concert date. An existing project of that name is refused unless
 * --into-existing <gid> names that same project; then tasks are matched by `Template id: <key>` in their notes (never by
 * title), existing ones are skipped, and only missing dependencies are added. The gid map (asana-created.json, next to the
 * plan) is rewritten after every phase so a failed run can be resumed.
 * PAT: single-line token from a file outside the repo (realpath checked) with mode 600; never printed or stored.
 * Asana free plan: no custom fields. Not run live from this skill's build.
 */
import { readFile, stat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { REPO_ROOT, planHash, confine, safeWrite } from './safe.mjs';
import { isIso } from './dates.mjs';
import { loadLocalEmails } from './plan.mjs';

export { REPO_ROOT };
export const WORKSPACE_GID = '1206293605468062';
export const BASE = 'https://app.asana.com/api/1.0';
export const SECTION = 'To do';
export const LIMITS = { tasks: 400, title: 256, notes: 10000, pages: 200, retryAfterMaxSec: 60 };
const KEY_RE = /^[A-Za-z0-9_.[\]-]+$/;
/** Any C0 control character or DEL: refused in names, emails, titles, notes and group names. */
export const CONTROL_RE = /[\x00-\x1f\x7f]/;
const PAT_RE = /^[\w/.:-]{20,}$/;
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const fail = (m) => { throw new Error(m); };

// ---------- PAT ----------
export async function loadPat(file, { repoRoot = REPO_ROOT } = {}) {
  if (!file) fail('--pat-file is required');
  let real, realRepo;
  try { real = await realpath(path.resolve(file)); realRepo = await realpath(repoRoot); } catch { fail('cannot read the PAT file (path not found)'); }
  const rel = path.relative(realRepo, real);
  if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) fail('refusing a PAT file inside the repository (it could be committed): move it outside');
  const st = await stat(real);
  if (st.mode & 0o077) fail('refusing a PAT file readable or writable by group/others: chmod 600 it');
  const pat = (await readFile(real, 'utf8')).trim();
  if (!PAT_RE.test(pat)) fail('PAT file must contain one single-line token (letters, digits, / . : _ -, at least 20 characters); the value is not shown');
  return { pat, warnings: [] };
}

// ---------- client ----------
/** Asana client. readOnly=true makes any non-GET throw before a request. Errors never contain the token. */
export function makeClient({ pat, fetchImpl = globalThis.fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), readOnly = false, base = BASE, maxRetries = 5 }) {
  const calls = [];
  const ctx = { project: null };
  const redact = (s) => String(s).split(pat).join('[redacted]');
  const err = (m) => new Error(redact(`${m}${ctx.project ? ` [project ${ctx.project}]` : ''}`));
  const retryable = (method, route) => method === 'GET' || method === 'PUT' || route.endsWith('/addDependencies');
  async function request(method, route, { query, body } = {}) {
    if (readOnly && method !== 'GET') throw err(`dry-run client refused ${method} ${route}`);
    const url = new URL(base + route);
    for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, v);
    for (let attempt = 0; ; attempt++) {
      calls.push({ method, route });
      let res;
      try {
        res = await fetchImpl(url.toString(), {
          method, redirect: 'error',
          headers: { Authorization: `Bearer ${pat}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
          body: body ? JSON.stringify(body) : undefined,
        });
      } catch { throw err(`network error on ${method} ${route} (details withheld)`); }
      const canRetry = res.status === 429 || (res.status >= 500 && retryable(method, route));
      if (res.status === 429 || res.status >= 500) {
        if (!canRetry) throw err(`Asana ${method} ${route}: HTTP ${res.status}; not retried because a repeated ${method} could duplicate data`);
        if (attempt >= maxRetries) throw err(`Asana ${method} ${route}: HTTP ${res.status} after ${attempt + 1} attempts`);
        const ra = Number(res.headers?.get?.('retry-after'));
        const sec = Math.min(LIMITS.retryAfterMaxSec, Number.isFinite(ra) && ra > 0 ? ra : 2 ** attempt);
        await sleep(sec * 1000);
        continue;
      }
      let json = null;
      try { json = await res.json(); } catch { /* non-JSON body */ }
      if (!res.ok) throw err(`Asana ${method} ${route}: HTTP ${res.status} ${json?.errors?.map((e) => e.message).join('; ') ?? ''}`.trim());
      return json ?? {};
    }
  }
  async function getAll(route, query = {}) {
    const out = []; const seen = new Set();
    let offset;
    for (let page = 0; ; page++) {
      if (page >= LIMITS.pages) throw err(`pagination for ${route} exceeded ${LIMITS.pages} pages`);
      const j = await request('GET', route, { query: { limit: '100', ...query, ...(offset ? { offset } : {}) } });
      out.push(...(j.data ?? []));
      offset = j.next_page?.offset;
      if (!offset) return out;
      if (seen.has(offset)) throw err(`pagination for ${route} repeated offset (loop)`);
      seen.add(offset);
    }
  }
  return { request, getAll, calls, ctx };
}

export const projectName = (iso) => `JHO ${iso.replaceAll('-', '.')} Concert`;

/**
 * Match one owner to a workspace user. Email first (from owners.local.json), then exact name (via: 'name', which the
 * caller must approve with --allow-name-match). Returns the Asana display name and email so the run can show them.
 */
export function matchUser(owner, users) {
  if (!owner?.name) return { gid: null, why: 'no owner named yet' };
  if (!owner.asana) return { gid: null, why: 'not an Asana user' };
  const hit = (u, via) => ({ gid: u.gid, via, asanaName: u.name ?? null, asanaEmail: u.email ?? null });
  const email = owner.email?.toLowerCase();
  if (email) { const u = users.filter((x) => x.email?.toLowerCase() === email); if (u.length === 1) return hit(u[0], 'email'); }
  const name = owner.name?.trim().toLowerCase();
  const u = users.filter((x) => x.name?.trim().toLowerCase() === name);
  if (u.length === 1) return hit(u[0], 'name');
  return { gid: null, why: u.length > 1 ? 'ambiguous name' : 'owner name has no workspace match yet' };
}

export function taskNotes(t) {
  const flags = (t.flags ?? []).filter((f) => !f.startsWith('owner is a default'));
  return [t.notes, t.skill ? `Skill: ${t.skill}` : '', t.blockedBy.length ? `Blocked by (template ids): ${t.blockedBy.join(', ')}` : '', `Template id: ${t.key}`, flags.length ? `Flags: ${flags.join('; ')}` : ''].filter(Boolean).join('\n\n');
}
const templateIdOf = (notes) => /^Template id: (\S+)$/m.exec(notes ?? '')?.[1] ?? null;

// ---------- plan validation (before any request) ----------
export function validatePlan(plan) {
  if (!plan || typeof plan !== 'object') fail('plan is not an object');
  if (!isIso(plan.generatedFor)) fail(`plan.generatedFor is not a real ISO date: ${JSON.stringify(plan.generatedFor)}`);
  if (!Array.isArray(plan.groups) || !Array.isArray(plan.tasks)) fail('plan.groups and plan.tasks must be arrays');
  if (plan.tasks.length === 0 || plan.tasks.length > LIMITS.tasks) fail(`plan has ${plan.tasks.length} tasks (allowed 1..${LIMITS.tasks})`);
  const groupNames = new Set();
  for (const g of plan.groups) {
    if (typeof g?.name !== 'string' || !g.name || g.name.length > LIMITS.title || CONTROL_RE.test(g.name)) fail('bad group name in plan.groups (no control characters)');
    if (groupNames.has(g.name)) fail(`duplicate group ${g.name}`);
    groupNames.add(g.name);
  }
  for (const o of Object.values(plan.owners ?? {})) {
    if (o?.email !== undefined && o.email !== null) fail('plan.owners carries an email: emails belong in owners.local.json; re-run plan.mjs');
    if (typeof o?.name === 'string' && CONTROL_RE.test(o.name)) fail('plan.owners name has control characters');
  }
  const byKey = new Map();
  const titles = new Map();
  for (const t of plan.tasks) {
    if (typeof t?.key !== 'string' || !KEY_RE.test(t.key) || BAD_KEYS.has(t.key)) fail(`bad task key ${JSON.stringify(t?.key)}`);
    if (byKey.has(t.key)) fail(`duplicate task key ${t.key}`);
    if (!isIso(t.due)) fail(`task ${t.key}: due is not a real ISO date: ${JSON.stringify(t.due)}`);
    if (typeof t.title !== 'string' || !t.title || t.title.length > LIMITS.title || CONTROL_RE.test(t.title)) fail(`task ${t.key}: bad title (1..${LIMITS.title} chars, no control characters)`);
    if (!groupNames.has(t.group)) fail(`task ${t.key}: group ${JSON.stringify(t.group)} is not in plan.groups`);
    if (!Array.isArray(t.blockedBy) || t.blockedBy.some((b) => typeof b !== 'string')) fail(`task ${t.key}: blockedBy must be an array of keys`);
    if (t.notes != null && (typeof t.notes !== 'string' || CONTROL_RE.test(t.notes))) fail(`task ${t.key}: notes must be a string with no control characters`);
    if (!t.owner || !(t.owner.name === null || typeof t.owner.name === 'string')) fail(`task ${t.key}: missing owner`);
    if (typeof t.owner.name === 'string' && CONTROL_RE.test(t.owner.name)) fail(`task ${t.key}: owner name has control characters`);
    if (t.owner.email !== undefined && t.owner.email !== null) fail(`task ${t.key}: the plan carries an email (${typeof t.owner.email === 'string' ? 'string' : typeof t.owner.email}): emails belong in owners.local.json; re-run plan.mjs`);
    if (taskNotes({ ...t, flags: t.flags ?? [] }).length > LIMITS.notes) fail(`task ${t.key}: notes longer than ${LIMITS.notes}`);
    const tk = `${t.group}\u0000${t.title}`;
    if (titles.has(tk)) fail(`duplicate rendered title in group ${t.group}: ${JSON.stringify(t.title)} (${titles.get(tk)} and ${t.key})`);
    titles.set(tk, t.key);
    byKey.set(t.key, t);
  }
  const indeg = new Map(); const users = new Map();
  for (const t of plan.tasks) { indeg.set(t.key, t.blockedBy.length); users.set(t.key, []); }
  for (const t of plan.tasks) for (const b of t.blockedBy) {
    if (!byKey.has(b)) fail(`task ${t.key}: blockedBy references unknown key ${JSON.stringify(b)}`);
    users.get(b).push(t.key);
  }
  const queue = [...indeg].filter(([, d]) => d === 0).map(([k]) => k);
  let seen = 0;
  while (queue.length) { const k = queue.pop(); seen++; for (const u of users.get(k)) { indeg.set(u, indeg.get(u) - 1); if (!indeg.get(u)) queue.push(u); } }
  if (seen !== plan.tasks.length) fail('plan dependencies contain a cycle');
  const violations = [];
  for (const t of plan.tasks) for (const b of t.blockedBy) if (byKey.get(b).due > t.due) violations.push({ task: t.key, blocker: b, taskDue: t.due, blockerDue: byKey.get(b).due });
  const edges = plan.tasks.reduce((n, t) => n + t.blockedBy.length, 0);
  const groups = plan.groups.map((g) => {
    const kids = plan.tasks.filter((t) => t.group === g.name);
    return { name: g.name, due: kids.map((k) => k.due).sort().at(-1), notes: `Template group "${g.name}" for ${projectName(plan.generatedFor)}.`, kids };
  }).filter((g) => g.kids.length);
  return { iso: plan.generatedFor, name: projectName(plan.generatedFor), byKey, groups, violations, edges };
}
export const buildStructure = (plan) => validatePlan(plan).groups;

// ---------- existing state ----------
async function loadExisting(client, projectGid) {
  const parents = new Map(); const keys = new Map(); // group name -> gid ; template key -> gid
  for (const t of await client.getAll(`/projects/${projectGid}/tasks`, { opt_fields: 'name' })) parents.set(t.name, t.gid);
  for (const [, gid] of parents) for (const s of await client.getAll(`/tasks/${gid}/subtasks`, { opt_fields: 'name,notes' })) {
    const k = templateIdOf(s.notes);
    if (k) keys.set(k, s.gid);
  }
  return { parents, keys };
}

export async function run({ planPath, plan: planIn, patFile, create = false, intoExisting = null, allowViolations = false, allowUnassigned = null, allowNameMatch = false, localEmails = null, confirmSha = null, fetchImpl, sleep, readPlan = (p) => readFile(p, 'utf8'), write = safeWrite, log = console.log, pat: patIn, repoRoot }) {
  const plan = planIn ?? JSON.parse(await readPlan(planPath));
  const v = validatePlan(plan);
  if (allowUnassigned != null && !Number.isInteger(allowUnassigned)) fail('--allow-unassigned takes the exact number of unassigned tasks (for example --allow-unassigned 3)');
  if (plan.confirmed) {
    if (plan.confirmed.sha256 !== planHash(plan)) fail('plan was edited after it was confirmed (hash mismatch): re-run plan.mjs, review, and confirm again');
    if (confirmSha && !plan.confirmed.sha256.startsWith(confirmSha.toLowerCase())) fail('--confirm-sha does not match the confirmed plan');
  }
  if (create) {
    if (!plan.confirmed?.sha256) fail('plan is not confirmed: the user must review cycle-plan.md, then plan.mjs --confirm');
    if (v.violations.length && !allowViolations) fail(`plan has ${v.violations.length} dependency-order violations (recomputed); fix the dates or pass --allow-violations`);
  }
  const { pat, warnings } = patIn ? { pat: patIn, warnings: [] } : await loadPat(patFile, { repoRoot });
  warnings.forEach((w) => log(w));
  // Emails are looked up here, from the gitignored owners.local.json, and only ever used for matching. Never written.
  const emails = localEmails ?? await loadLocalEmails();
  const client = makeClient({ pat, fetchImpl, sleep, readOnly: !create });
  const name = v.name;
  const ws = (await client.request('GET', `/workspaces/${WORKSPACE_GID}`, { query: { opt_fields: 'name' } })).data;
  const me = (await client.request('GET', '/users/me', { query: { opt_fields: 'name' } })).data;
  const users = await client.getAll(`/workspaces/${WORKSPACE_GID}/users`, { opt_fields: 'name,email' });
  const projects = await client.getAll('/projects', { workspace: WORKSPACE_GID, archived: 'false', opt_fields: 'name' });
  const existing = projects.find((p) => p.name === name);
  let existingState = null;
  if (intoExisting) {
    const gid = String(intoExisting);
    if (!/^\d+$|^[A-Za-z0-9_-]+$/.test(gid)) fail('--into-existing must be a project gid');
    client.ctx.project = gid;
    const target = (await client.request('GET', `/projects/${gid}`, { query: { opt_fields: 'name' } })).data;
    if (target?.name !== name) fail(`--into-existing project is named "${target?.name}" but this plan's project is "${name}": refusing`);
    if (existing && existing.gid !== gid) fail(`another project named "${name}" exists (gid ${existing.gid}); refusing`);
    existingState = await loadExisting(client, gid);
  } else if (existing) fail(`a project named "${name}" already exists (gid ${existing.gid}); refusing. Use --into-existing ${existing.gid} to add missing tasks to it`);

  const assignee = new Map(); // key: owner name ('' = no owner named yet)
  const ownerKey = (t) => t.owner.name ?? '';
  const withEmail = (o) => ({ ...o, email: o.name && Object.hasOwn(emails, o.name) ? emails[o.name] : null });
  for (const t of plan.tasks) if (!assignee.has(ownerKey(t))) assignee.set(ownerKey(t), matchUser(withEmail(t.owner), users));
  const gidFor = (t) => assignee.get(ownerKey(t))?.gid ?? null;
  const unassigned = plan.tasks.filter((t) => !gidFor(t));
  const nameOnly = [...assignee].filter(([, a]) => a.via === 'name').map(([k]) => k || 'NEEDS AN OWNER');
  const have = (k) => existingState?.keys.get(k);
  const label = (n) => n ?? 'NEEDS AN OWNER';

  log(`Workspace: ${ws.name} (${ws.gid}); authenticated as ${me.name}`);
  log(`Project: ${name} ${intoExisting ? `(INTO EXISTING ${intoExisting})` : '(new)'}; section "${SECTION}"`);
  log(`Plan: ${plan.confirmed ? `confirmed, sha256 ${plan.confirmed.sha256.slice(0, 8)}` : 'NOT confirmed'}`);
  log(`Structure: ${v.groups.length} top-level group tasks, ${plan.tasks.length} subtasks, ${v.edges} dependencies${existingState ? `; ${plan.tasks.filter((t) => have(t.key)).length} subtasks already exist and will be skipped` : ''}`);
  // Resolved Asana identity for every assignee: what --create will actually write to.
  log(`Assignees (owner -> Asana user):\n${[...assignee].map(([k, a]) => `  ${label(k || null)} -> ${a.gid ? `${a.gid}: Asana "${a.asanaName}" <${a.asanaEmail ?? 'no email in Asana'}>, matched by ${a.via}` : `UNASSIGNED: ${a.why}`}`).join('\n')}`);
  if (nameOnly.length) log(`NAME-ONLY MATCH (no email in owners.local.json; matched by exact name): ${nameOnly.join(', ')}. --create refuses this unless --allow-name-match.`);
  if (unassigned.length) log(`${unassigned.length} tasks have no resolvable assignee and would be created UNASSIGNED (--create needs --allow-unassigned ${unassigned.length}):\n${unassigned.map((t) => `  - ${t.key} ${t.title} (${label(t.owner.name)})`).join('\n')}`);
  if (!create) {
    for (const g of v.groups) {
      log(`\n[${g.name}] due ${g.due}`);
      for (const t of g.kids) log(`  ${t.due} ${t.key.padEnd(8)} ${(label(t.owner.name) + (gidFor(t) ? '' : ' (unassigned)')).padEnd(32)} ${have(t.key) ? '[exists] ' : ''}${t.title}${t.blockedBy.length ? `  <- ${t.blockedBy.join(',')}` : ''}`);
    }
    log(`\nDRY RUN: ${client.calls.length} GET requests made, nothing created. Re-run with --create after the plan is confirmed.`);
    return { dryRun: true, calls: client.calls, unassigned: unassigned.map((t) => t.key), nameOnly };
  }
  const expected = allowUnassigned ?? 0;
  if (unassigned.length !== expected) fail(unassigned.length
    ? `${unassigned.length} tasks have no resolvable assignee (listed above): pass --allow-unassigned ${unassigned.length} to create them unassigned`
    : `--allow-unassigned ${expected} given, but every task has an assignee: remove it`);
  if (nameOnly.length && !allowNameMatch) fail(`assignees matched by name only (${nameOnly.join(', ')}): add their emails to owners.local.json, or pass --allow-name-match to accept exact-name matches`);

  // ---- create ----
  const mapPath = planPath ? path.join(path.dirname(path.resolve(planPath)), 'asana-created.json') : null;
  const created = { project: null, section: null, groups: {}, tasks: {}, dependencies: 0, complete: false };
  const persist = async () => { if (mapPath) await write(mapPath, JSON.stringify(created, null, 2) + '\n'); };
  try {
    let projectGid = intoExisting ? String(intoExisting) : null;
    if (!projectGid) projectGid = (await client.request('POST', '/projects', { body: { data: { name, workspace: WORKSPACE_GID } } })).data.gid;
    client.ctx.project = projectGid; created.project = projectGid; await persist();
    const sections = (await client.request('GET', `/projects/${projectGid}/sections`)).data ?? [];
    let section = sections.find((s) => s.name.toLowerCase() === SECTION.toLowerCase());
    if (!section && sections.length === 1 && /^untitled section$/i.test(sections[0].name)) {
      section = (await client.request('PUT', `/sections/${sections[0].gid}`, { body: { data: { name: SECTION } } })).data ?? { ...sections[0], name: SECTION };
    }
    if (!section) section = (await client.request('POST', `/projects/${projectGid}/sections`, { body: { data: { name: SECTION } } })).data;
    created.section = section.gid; await persist();

    const gids = new Map(); // key -> gid, ALL tasks (existing and new)
    const fresh = new Set();
    for (const g of v.groups) {
      let parent = existingState?.parents.get(g.name);
      if (!parent) parent = (await client.request('POST', '/tasks', { body: { data: { name: g.name, notes: g.notes, due_on: g.due, projects: [projectGid], memberships: [{ project: projectGid, section: section.gid }] } } })).data.gid;
      created.groups[g.name] = parent;
      for (const t of g.kids) {
        if (have(t.key)) { gids.set(t.key, have(t.key)); created.tasks[t.key] = have(t.key); continue; }
        const data = { name: t.title, notes: taskNotes(t), due_on: t.due, ...(gidFor(t) ? { assignee: gidFor(t) } : {}) };
        const gid = (await client.request('POST', `/tasks/${parent}/subtasks`, { body: { data } })).data.gid;
        gids.set(t.key, gid); created.tasks[t.key] = gid; fresh.add(t.key);
      }
      await persist();
    }
    let added = 0;
    for (const t of plan.tasks) {
      if (!t.blockedBy.length) continue;
      const gid = gids.get(t.key);
      const have_ = fresh.has(t.key) ? new Set() : new Set((await client.getAll(`/tasks/${gid}/dependencies`, { opt_fields: 'gid' })).map((d) => d.gid));
      const missing = t.blockedBy.map((b) => gids.get(b)).filter((b) => b && !have_.has(b));
      if (!missing.length) continue;
      await client.request('POST', `/tasks/${gid}/addDependencies`, { body: { data: { dependencies: missing } } });
      added += missing.length;
    }
    created.dependencies = added; created.complete = true; await persist();
    log(`Created project ${name} (https://app.asana.com/0/${projectGid}/list): ${fresh.size} new subtasks, ${added} new dependencies, ${client.calls.length} requests.`);
    if (mapPath) log(`Wrote gid map ${mapPath}`);
    return { dryRun: false, calls: client.calls, created, unassigned: unassigned.map((t) => t.key) };
  } catch (e) {
    if (created.project) { e.message = `${e.message} [partial state saved; project gid ${created.project}; resume with --into-existing ${created.project}]`; try { await persist(); } catch { /* keep original error */ } }
    throw e;
  }
}

export function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]; const val = () => argv[++i] ?? fail(`${a} needs a value`);
    if (a === '--plan') o.planPath = val(); else if (a === '--pat-file') o.patFile = val(); else if (a === '--create') o.create = true;
    else if (a === '--into-existing') o.intoExisting = val(); else if (a === '--allow-violations') o.allowViolations = true;
    else if (a === '--allow-unassigned') { const n = val(); if (!/^\d+$/.test(n)) fail('--allow-unassigned needs the exact count of unassigned tasks (for example --allow-unassigned 3)'); o.allowUnassigned = Number(n); }
    else if (a === '--allow-name-match') o.allowNameMatch = true; else if (a === '--confirm-sha') o.confirmSha = val();
    else fail(`unknown argument ${a}`);
  }
  if (!o.planPath) fail('usage: create-asana.mjs --plan <cycle-plan.json> --pat-file <path> [--create] [--into-existing <gid>]');
  if (o.confirmSha && !/^[0-9a-f]{8,64}$/i.test(o.confirmSha)) fail('--confirm-sha must be hex (at least 8 characters)');
  return o;
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  (async () => { const o = parseArgs(process.argv.slice(2)); o.planPath = await confine(o.planPath, { what: '--plan' }); await run(o); })().catch((e) => { console.error(`error: ${e.message}`); process.exit(1); });
}
