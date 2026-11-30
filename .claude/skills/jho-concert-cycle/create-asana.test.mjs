import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, chmodSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildPlan, createSkeleton } from './plan.mjs';
import { planHash } from './safe.mjs';
import { run, loadPat, makeClient, matchUser, parseArgs, validatePlan, taskNotes, REPO_ROOT, WORKSPACE_GID, LIMITS } from './create-asana.mjs';

const read = (f) => JSON.parse(readFileSync(new URL(f, import.meta.url)));
const PAT = 'SECRET-PAT-0/abcdef123456';
const c = createSkeleton('2026-12-09');
delete c._unconfirmed;
Object.assign(c, { venue: { name: 'Blessed Sacrament Church', parking: true }, soloists: [{ name: 'Nicholas Pappone' }], time: '7:30 PM' });
const base = buildPlan(c, { template: read('./template.json'), owners: read('./owners.json'), annual: read('./annual.json'), today: '2026-11-28' });
const confirm = (p) => { const q = { ...p, confirmed: null }; q.confirmed = { at: '2026-11-28', sha256: planHash(q) }; return q; };
const mkPlan = (confirmed = true) => (confirmed ? confirm(structuredClone(base)) : structuredClone(base));
const NAME = 'JHO 2026.12.09 Concert';

const USERS = [
  { gid: 'u1', name: 'Alex Wen', email: 'alex@example.com' }, { gid: 'u2', name: 'Wenqi Li', email: 'wl@example.com' },
  { gid: 'u3', name: 'Chad Tindel', email: 'chad@example.com' }, { gid: 'u4', name: 'Alice Petre', email: 'ap@example.com' },
];

/** Fake Asana. state: projects, sections, parents [{gid,name}], subtasks {parentGid:[{gid,name,notes}]}, deps {gid:[gid]}, projectPages, postStatus, thrower */
function fakeAsana(state = {}) {
  const calls = []; let n = 0;
  const fetchImpl = async (url, init) => {
    if (state.thrower) throw state.thrower(init);
    const u = new URL(url); const method = init.method; const route = u.pathname.replace('/api/1.0', '');
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ method, route, body, auth: init.headers.Authorization, redirect: init.redirect, offset: u.searchParams.get('offset') });
    const res = (status, json, headers = {}) => ({ ok: status < 300, status, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, json: async () => json });
    if (state.postStatus && method === 'POST') return res(state.postStatus, {});
    if (method === 'GET' && route === `/workspaces/${WORKSPACE_GID}`) return res(200, { data: { gid: WORKSPACE_GID, name: 'Jackson Heights Orchestra' } });
    if (method === 'GET' && route === '/users/me') return res(200, { data: { gid: 'me', name: 'Chad Tindel' } });
    if (method === 'GET' && route.endsWith('/users')) return res(200, { data: USERS });
    if (method === 'GET' && route === '/projects') {
      if (state.projectPages) { const p = state.projectPages[u.searchParams.get('offset') ?? 'first']; return res(200, p); }
      return res(200, { data: state.projects ?? [] });
    }
    let m;
    if (method === 'GET' && (m = /^\/projects\/(\w+)$/.exec(route))) return res(200, { data: { gid: m[1], name: state.projectName ?? NAME } });
    if (method === 'GET' && route.endsWith('/sections')) return res(200, { data: state.sections ?? [] });
    if (method === 'GET' && route.endsWith('/tasks') && route.startsWith('/projects/')) return res(200, { data: state.parents ?? [] });
    if (method === 'GET' && (m = /^\/tasks\/(\w+)\/subtasks$/.exec(route))) return res(200, { data: state.subtasks?.[m[1]] ?? [] });
    if (method === 'GET' && (m = /^\/tasks\/(\w+)\/dependencies$/.exec(route))) return res(200, { data: (state.deps?.[m[1]] ?? []).map((gid) => ({ gid })) });
    if (method === 'POST' && route === '/projects') return res(201, { data: { gid: 'P1' } });
    if (method === 'POST' && route.endsWith('/sections')) return res(201, { data: { gid: 'S1', name: body.data.name } });
    if (method === 'POST') return res(201, { data: { gid: `G${++n}` } });
    return res(200, { data: [] });
  };
  return { fetchImpl, calls };
}
// Tasks with no assignee in the base plan, counted with the same rules run() uses (no local emails: exact-name matching).
const UNASSIGNED_BASE = base.tasks.filter((t) => !matchUser({ ...t.owner, email: null }, USERS).gid).length;
const OPTS = { pat: PAT, allowUnassigned: UNASSIGNED_BASE, allowNameMatch: true, localEmails: {}, log: () => {} };
// Synthetic null-owner plan. Leadership decision 2026-11-29 gave every real role a name, so no task in `base` has a null owner;
// the null-owner path (created unassigned, NEEDS AN OWNER) is still supported and is exercised through this override.
const owners = read('./owners.json');
const nullOwners = { ...owners, roles: { ...owners.roles, volunteerCoordinator: { ...owners.roles.volunteerCoordinator, name: null }, fundraising: { ...owners.roles.fundraising, name: null } } };
const nullBase = buildPlan(c, { template: read('./template.json'), owners: nullOwners, annual: read('./annual.json'), today: '2026-11-28' });
const mkNullPlan = () => confirm(structuredClone(nullBase));
const NULL_UNASSIGNED = nullBase.tasks.filter((t) => !matchUser({ ...t.owner, email: null }, USERS).gid).length;
const quiet = () => { const lines = []; return { lines, log: (s) => lines.push(String(s)) }; };

test('dry run makes only GET requests with redirect:error, creates nothing, never prints the PAT', async () => {
  const f = fakeAsana(); const q = quiet();
  const r = await run({ plan: mkPlan(false), pat: PAT, fetchImpl: f.fetchImpl, log: q.log });
  assert.equal(r.dryRun, true);
  assert.ok(f.calls.length >= 4);
  assert.ok(f.calls.every((x) => x.method === 'GET'));
  assert.ok(f.calls.every((x) => x.redirect === 'error'));
  const out = q.lines.join('\n');
  assert.match(out, /JHO 2026\.12\.09 Concert/);
  assert.match(out, /10 top-level group tasks, \d+ subtasks/);
  assert.match(out, /Chad Tindel -> u3: Asana "Chad Tindel" <chad@example\.com>, matched by name/);
  assert.match(out, /UNASSIGNED: not an Asana user/);
  assert.ok(!out.includes(PAT));
});

test('the read-only client itself refuses writes', async () => {
  const f = fakeAsana();
  const cl = makeClient({ pat: PAT, fetchImpl: f.fetchImpl, readOnly: true });
  await assert.rejects(() => cl.request('POST', '/tasks', { body: { data: {} } }), /dry-run client refused POST/);
  assert.equal(f.calls.length, 0);
});

test('--create needs a confirmed, unedited plan; an edited plan is refused by hash; --confirm-sha must match', async () => {
  const f = fakeAsana();
  await assert.rejects(() => run({ ...OPTS, plan: mkPlan(false), create: true, fetchImpl: f.fetchImpl }), /not confirmed/);
  const edited = mkPlan(); edited.tasks[0].title += ' (edited)';
  await assert.rejects(() => run({ ...OPTS, plan: edited, create: true, fetchImpl: f.fetchImpl }), /edited after it was confirmed/);
  await assert.rejects(() => run({ ...OPTS, plan: edited, fetchImpl: f.fetchImpl }), /edited after it was confirmed/, 'dry run refuses too');
  const ok = mkPlan();
  await assert.rejects(() => run({ ...OPTS, plan: ok, create: true, confirmSha: 'deadbeef', fetchImpl: f.fetchImpl }), /--confirm-sha does not match/);
  assert.equal(f.calls.length, 0, 'refused before any request');
  assert.throws(() => parseArgs(['--plan', 'p', '--confirm-sha', 'zz']), /hex/);
});

test('violations are recomputed from blockedBy/due, not trusted from plan.counts', async () => {
  const p = structuredClone(base);
  const t = p.tasks.find((x) => x.key === 'T088'); t.blockedBy = [...t.blockedBy, 'T133'];
  p.counts.violations = 0;
  const f = fakeAsana();
  assert.equal(validatePlan(p).violations.length, 1);
  await assert.rejects(() => run({ ...OPTS, plan: confirm(p), create: true, fetchImpl: f.fetchImpl }), /1 dependency-order violations/);
  assert.equal(f.calls.length, 0);
});

test('hostile plans are refused before any request: bad keys, __proto__, dates, sizes, unknown/cyclic deps, duplicate titles', () => {
  const mut = (fn) => { const p = structuredClone(base); fn(p); return p; };
  assert.throws(() => validatePlan(mut((p) => { p.tasks[0].key = '__proto__'; })), /bad task key/);
  assert.throws(() => validatePlan(mut((p) => { p.tasks[0].key = 'T1;rm -rf'; })), /bad task key/);
  assert.throws(() => validatePlan(mut((p) => { p.generatedFor = '2026-13-45'; })), /generatedFor/);
  assert.throws(() => validatePlan(mut((p) => { p.generatedFor = '2026-12-09/../../x'; })), /generatedFor/);
  assert.throws(() => validatePlan(mut((p) => { p.tasks[0].due = 'tomorrow'; })), /due is not a real ISO date/);
  assert.throws(() => validatePlan(mut((p) => { p.tasks[0].title = 'x'.repeat(LIMITS.title + 1); })), /bad title/);
  assert.throws(() => validatePlan(mut((p) => { p.tasks[0].notes = 'x'.repeat(LIMITS.notes + 1); })), /notes longer/);
  assert.throws(() => validatePlan(mut((p) => { p.tasks[0].blockedBy = ['NOPE']; })), /unknown key/);
  assert.throws(() => validatePlan(mut((p) => { const [a, b] = p.tasks; a.blockedBy = [b.key]; b.blockedBy = [a.key]; })), /cycle/);
  assert.throws(() => validatePlan(mut((p) => { p.tasks[1].title = p.tasks[0].title; p.tasks[1].group = p.tasks[0].group; })), /duplicate rendered title/);
  assert.throws(() => validatePlan(mut((p) => { p.tasks[1].key = p.tasks[0].key; })), /duplicate task key/);
  assert.throws(() => validatePlan(mut((p) => { p.tasks[0].group = 'Nope'; })), /not in plan.groups/);
  assert.throws(() => validatePlan(mut((p) => { while (p.tasks.length <= LIMITS.tasks) p.tasks.push({ ...p.tasks[0], key: `X${p.tasks.length}` }); })), /allowed 1\.\./);
  assert.equal(validatePlan(base).name, NAME, 'project name derives from the validated iso');
});

test('--create call order: project, section, group tasks, subtasks, then dependencies; counts match the plan', async () => {
  const plan = mkPlan(); const f = fakeAsana(); const q = quiet(); const maps = [];
  const r = await run({ plan, planPath: '/x/cycle-plan.json', pat: PAT, allowUnassigned: UNASSIGNED_BASE, allowNameMatch: true, localEmails: {}, create: true, fetchImpl: f.fetchImpl, log: q.log, write: (p, s) => maps.push([p, JSON.parse(s)]) });
  const writes = f.calls.filter((x) => x.method !== 'GET');
  const idx = (pred) => writes.findIndex(pred);
  assert.equal(writes[0].route, '/projects');
  assert.equal(writes[0].body.data.name, NAME);
  assert.equal(writes[0].body.data.workspace, WORKSPACE_GID);
  assert.equal(writes[1].route, '/projects/P1/sections');
  assert.equal(writes[1].body.data.name, 'To do');
  const topLevel = writes.filter((x) => x.route === '/tasks');
  const subs = writes.filter((x) => /^\/tasks\/G\d+\/subtasks$/.test(x.route));
  const deps = writes.filter((x) => x.route.endsWith('/addDependencies'));
  assert.equal(topLevel.length, 10);
  assert.equal(subs.length, plan.tasks.length);
  assert.deepEqual(topLevel[0].body.data.memberships, [{ project: 'P1', section: 'S1' }]);
  const lastSub = writes.map((x, i) => (/subtasks$/.test(x.route) ? i : -1)).filter((i) => i >= 0).at(-1);
  assert.ok(idx((x) => x.route.endsWith('/addDependencies')) > lastSub, 'dependencies only after every task exists');
  assert.ok(idx((x) => x.route === '/tasks') < idx((x) => /subtasks$/.test(x.route)));
  assert.equal(deps.reduce((n, d) => n + d.body.data.dependencies.length, 0), plan.counts.edges);
  const gid = r.created.tasks;
  const posterDep = deps.find((d) => d.route === `/tasks/${gid.T121}/addDependencies`);
  assert.deepEqual(posterDep.body.data.dependencies.sort(), ['T083', 'T014', 'T051', 'T120', 'T085'].map((k) => gid[k]).sort());
  const posterCall = subs.find((s) => s.body.data.name.startsWith('Design the concert poster'));
  assert.equal(posterCall.body.data.assignee, 'u3');
  assert.equal(posterCall.body.data.due_on, '2026-10-20');
  assert.match(posterCall.body.data.notes, /Template id: T121/);
  const susan = subs.find((s) => /^Susan completes/.test(s.body.data.name));
  assert.ok(!('assignee' in susan.body.data));
  // gid map persisted incrementally, to the plan's folder, and complete at the end
  assert.ok(maps.length >= 12, 'map written after every phase');
  assert.ok(maps.every(([p]) => p === '/x/asana-created.json'));
  assert.equal(maps[0][1].project, 'P1');
  assert.equal(maps.at(-1)[1].complete, true);
  assert.equal(Object.keys(maps.at(-1)[1].tasks).length, plan.tasks.length);
  assert.ok(!q.lines.join('\n').includes(PAT) && !JSON.stringify(maps).includes(PAT));
  assert.ok(f.calls.every((x) => x.auth === `Bearer ${PAT}`));
});

test('--create refuses unresolvable assignees unless --allow-unassigned, listing them first', async () => {
  const f = fakeAsana(); const q = quiet();
  await assert.rejects(() => run({ pat: PAT, plan: mkPlan(), create: true, fetchImpl: f.fetchImpl, log: q.log }), /--allow-unassigned/);
  assert.match(q.lines.join('\n'), /no resolvable assignee[\s\S]*T021/);
  assert.ok(f.calls.every((x) => x.method === 'GET'), 'nothing written');
});

test('refuses an existing project; --into-existing must name the same project', async () => {
  const f = fakeAsana({ projects: [{ gid: 'P9', name: NAME }] });
  await assert.rejects(() => run({ ...OPTS, plan: mkPlan(), create: true, fetchImpl: f.fetchImpl }), /already exists/);
  const f2 = fakeAsana({ projects: [{ gid: 'P9', name: NAME }], projectName: 'Some Other Project' });
  await assert.rejects(() => run({ ...OPTS, plan: mkPlan(), create: true, intoExisting: 'P9', fetchImpl: f2.fetchImpl }), (e) => /Some Other Project/.test(e.message) && e.message.includes(NAME));
  const f3 = fakeAsana({ projects: [{ gid: 'P9', name: NAME }] });
  await assert.rejects(() => run({ ...OPTS, plan: mkPlan(), create: true, intoExisting: 'P8', fetchImpl: f3.fetchImpl }), /another project named/);
  for (const x of [f, f2, f3]) assert.ok(x.calls.every((y) => y.method === 'GET'));
});

test('--into-existing: REAL existing tasks from GET are skipped by template id (not title); missing deps added on rerun', async () => {
  const plan = mkPlan();
  const keys = ['T080', 'T082', 'T083']; // pre-existing venue subtasks, one with a DIFFERENT title (renamed by a human)
  const subs = keys.map((k, i) => { const t = plan.tasks.find((x) => x.key === k); return { gid: `E${i}`, name: i === 1 ? 'Renamed by a human' : t.title, notes: taskNotes(t) }; });
  const f = fakeAsana({
    projects: [{ gid: 'P9', name: NAME }], sections: [{ gid: 'S9', name: 'To do' }],
    parents: plan.groups.map((g, i) => ({ gid: `PG${i}`, name: g.name })),
    subtasks: { PG3: subs }, // Venue group
    deps: { E2: [] },        // T083 exists but has none of its dependencies
  });
  const q = quiet();
  const r = await run({ ...OPTS, log: q.log, plan, create: true, intoExisting: 'P9', fetchImpl: f.fetchImpl });
  const writes = f.calls.filter((x) => x.method !== 'GET');
  const subCalls = writes.filter((x) => /subtasks$/.test(x.route));
  assert.equal(subCalls.length, plan.tasks.length - 3);
  assert.ok(!subCalls.some((s) => keys.some((k) => s.body.data.name === plan.tasks.find((x) => x.key === k).title)), 'existing skipped');
  assert.ok(!subCalls.some((s) => s.body.data.name === 'Renamed by a human'));
  assert.ok(!writes.some((x) => x.method === 'POST' && x.route === '/projects'));
  assert.equal(writes.filter((x) => x.route === '/tasks').length, 0, 'group tasks reused');
  assert.equal(r.created.tasks.T082, 'E1', 'gid map includes pre-existing tasks');
  // T083's edges were added although T083 was not created in this run
  const t083 = plan.tasks.find((x) => x.key === 'T083');
  const dep083 = writes.find((x) => x.route === '/tasks/E2/addDependencies');
  assert.deepEqual(dep083.body.data.dependencies.sort(), t083.blockedBy.map((b) => r.created.tasks[b]).sort());
  assert.ok(f.calls.some((x) => x.method === 'GET' && x.route === '/tasks/E2/dependencies'));
  // and an already-present edge is not re-added
  const f2 = fakeAsana({ projects: [{ gid: 'P9', name: NAME }], sections: [{ gid: 'S9', name: 'To do' }], parents: plan.groups.map((g, i) => ({ gid: `PG${i}`, name: g.name })), subtasks: { PG3: subs }, deps: { E2: ['E0', 'E1'] } });
  const r2 = await run({ ...OPTS, plan, create: true, intoExisting: 'P9', fetchImpl: f2.fetchImpl });
  const again = f2.calls.find((x) => x.route === '/tasks/E2/addDependencies');
  const need = t083.blockedBy.map((b) => r2.created.tasks[b]).filter((g) => !['E0', 'E1'].includes(g));
  assert.deepEqual(again?.body.data.dependencies.sort() ?? [], need.sort());
});

test('pagination follows next_page.offset', async () => {
  const f = fakeAsana({ projectPages: {
    first: { data: [{ gid: 'P1x', name: 'other' }], next_page: { offset: 'o2' } },
    o2: { data: [{ gid: 'P2x', name: 'another' }], next_page: { offset: 'o3' } },
    o3: { data: [{ gid: 'P3x', name: NAME }] },
  } });
  await assert.rejects(() => run({ ...OPTS, plan: mkPlan(false), fetchImpl: f.fetchImpl }), /already exists \(gid P3x\)/);
  assert.deepEqual(f.calls.filter((x) => x.route === '/projects').map((x) => x.offset), [null, 'o2', 'o3']);
});

test('pagination: repeated offset and the page cap fail loudly', async () => {
  const loop = fakeAsana({ projectPages: { first: { data: [], next_page: { offset: 'a' } }, a: { data: [], next_page: { offset: 'a' } } } });
  await assert.rejects(() => run({ ...OPTS, plan: mkPlan(false), fetchImpl: loop.fetchImpl }), /repeated offset/);
  let n = 0;
  const endless = async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ data: [], next_page: { offset: `o${n++}` } }) });
  const cl = makeClient({ pat: PAT, fetchImpl: endless });
  await assert.rejects(() => cl.getAll('/x'), /exceeded 200 pages/);
});

test('retries: 429 honors Retry-After (clamped to 60s); GET retries 5xx; POST is retried ONLY on 429', async () => {
  const mk = (statuses, headers = {}) => { let i = 0; const calls = []; const fetchImpl = async (u, init) => { calls.push(init.method); const st = statuses[Math.min(i++, statuses.length - 1)]; return { ok: st < 300, status: st, headers: { get: (k) => headers[k] ?? null }, json: async () => ({ data: {} }) }; }; return { fetchImpl, calls }; };
  const waits = [];
  const a = mk([429, 200], { 'retry-after': '3' });
  await makeClient({ pat: PAT, fetchImpl: a.fetchImpl, sleep: async (ms) => waits.push(ms) }).request('GET', '/users/me');
  assert.deepEqual(waits, [3000]);
  const w2 = [];
  const b = mk([429, 200], { 'retry-after': '99999' });
  await makeClient({ pat: PAT, fetchImpl: b.fetchImpl, sleep: async (ms) => w2.push(ms) }).request('POST', '/tasks', { body: {} });
  assert.deepEqual(w2, [60000], 'clamped; POST retried on 429');
  const g = mk([503, 200]);
  await makeClient({ pat: PAT, fetchImpl: g.fetchImpl, sleep: async () => {} }).request('GET', '/x');
  assert.equal(g.calls.length, 2);
  const p = mk([503, 200]);
  await assert.rejects(() => makeClient({ pat: PAT, fetchImpl: p.fetchImpl, sleep: async () => {} }).request('POST', '/tasks/1/subtasks', { body: {} }), /HTTP 503; not retried/);
  assert.equal(p.calls.length, 1, 'POST 5xx never retried');
  const d = mk([502, 200]);
  await makeClient({ pat: PAT, fetchImpl: d.fetchImpl, sleep: async () => {} }).request('POST', '/tasks/1/addDependencies', { body: {} });
  assert.equal(d.calls.length, 2, 'addDependencies is idempotent: retried');
  const always = mk([429]);
  await assert.rejects(() => makeClient({ pat: PAT, fetchImpl: always.fetchImpl, sleep: async () => {}, maxRetries: 2 }).request('GET', '/x'), (e) => /HTTP 429/.test(e.message) && !e.message.includes(PAT));
});

test('fetch exceptions that quote the token are sanitized', async () => {
  const f = fakeAsana({ thrower: (init) => new TypeError(`Invalid value "${init.headers.Authorization}" for header Authorization`) });
  await assert.rejects(() => run({ ...OPTS, plan: mkPlan(false), fetchImpl: f.fetchImpl }), (e) => !e.message.includes(PAT) && !String(e.stack).includes(PAT) && /network error/.test(e.message));
});

test('a failure mid-create names the project gid, saves the partial map, and says how to resume', async () => {
  const g = fakeAsana(); const maps = []; let posts = 0;
  const flaky = async (url, init) => (init.method === 'POST' && /subtasks$/.test(url) && ++posts === 3
    ? { ok: false, status: 500, headers: { get: () => null }, json: async () => ({}) } : g.fetchImpl(url, init));
  await assert.rejects(() => run({ ...OPTS, plan: mkPlan(), planPath: '/x/cycle-plan.json', create: true, fetchImpl: flaky, write: (p, s) => maps.push(JSON.parse(s)) }),
    (e) => /project P1/.test(e.message) && /--into-existing P1/.test(e.message));
  assert.equal(maps.at(-1).project, 'P1');
  assert.equal(maps.at(-1).complete, false);
  assert.equal(posts, 3, 'the failed POST was attempted once and not retried');
  assert.equal(g.calls.filter((x) => /subtasks$/.test(x.route)).length, 2);
});

test('PAT file: outside repo (realpath), mode 600, single line token; errors never echo the value', async () => {
  await assert.rejects(() => loadPat(path.join(REPO_ROOT, '.claude', 'skills', 'jho-concert-cycle', 'SKILL.md')), /inside the repository/);
  const dir = mkdtempSync(path.join(os.tmpdir(), 'pat-'));
  const f = path.join(dir, 'pat.txt');
  const put = (s, mode = 0o600) => { writeFileSync(f, s); chmodSync(f, mode); };
  put(`${PAT}\n`);
  assert.equal((await loadPat(f)).pat, PAT);
  const link = path.join(dir, 'link.txt');
  symlinkSync(path.join(REPO_ROOT, '.claude', 'skills', 'jho-concert-cycle', 'SKILL.md'), link);
  await assert.rejects(() => loadPat(link), /inside the repository/, 'symlink into the repo is resolved first');
  for (const mode of [0o666, 0o640, 0o604]) { put(`${PAT}\n`, mode); await assert.rejects(() => loadPat(f), /group\/others/); }
  for (const bad of [`${PAT}\nsecond line\n`, `${PAT} extra`, 'short', `${PAT}\r\n${PAT}`, 'pat with space but long enough abc']) {
    put(bad);
    await assert.rejects(() => loadPat(f), (e) => /single-line token/.test(e.message) && !e.message.includes('SECRET') && !e.message.includes('second line') && !e.message.includes('extra'));
  }
  put('\n');
  await assert.rejects(() => loadPat(f), /single-line token/);
  await assert.rejects(() => loadPat(undefined), /required/);
  await assert.rejects(() => loadPat(path.join(dir, 'missing')), /cannot read/);
});

test('assignee matching: email first, then name; external and unknown stay unassigned', () => {
  assert.deepEqual(matchUser({ name: 'X', email: 'CHAD@example.com', asana: true }, USERS), { gid: 'u3', via: 'email', asanaName: 'Chad Tindel', asanaEmail: 'chad@example.com' });
  assert.equal(matchUser({ name: 'Libby', email: null, asana: true }, USERS).why, 'owner name has no workspace match yet');
  assert.equal(matchUser({ name: 'alice petre', email: null, asana: true }, USERS).gid, 'u4');
  assert.equal(matchUser({ name: 'Nobody', asana: true }, USERS).gid, null);
  assert.equal(matchUser({ name: 'Susan', asana: false }, USERS).gid, null);
  assert.equal(matchUser({ name: 'Dup', asana: true }, [{ gid: 'a', name: 'Dup' }, { gid: 'b', name: 'Dup' }]).why, 'ambiguous name');
});

test('a null owner (role with no name yet) is valid, unassigned, and never matched to a workspace user', () => {
  const mut = (fn) => { const p = structuredClone(base); fn(p); return p; };
  const nullOwner = { name: null, email: null, asana: true };
  assert.deepEqual(matchUser(nullOwner, USERS), { gid: null, why: 'no owner named yet' });
  assert.doesNotThrow(() => validatePlan(mut((p) => { p.tasks[0].owner = { ...p.tasks[0].owner, name: null }; })));
  assert.throws(() => validatePlan(mut((p) => { delete p.tasks[0].owner.name; })), /missing owner/, 'an absent name is still refused');
  assert.deepEqual(base.tasks.filter((t) => t.owner.name === null).map((t) => t.key), [], 'no real role is unnamed');
  const nullKeys = nullBase.tasks.filter((t) => t.owner.name === null).map((t) => t.key);
  assert.deepEqual(nullKeys.sort(), ['T088c', 'T088v', 'T140a'], 'synthetic override: volunteer and fundraising roles unnamed');
});

test('null-owner task (T088v, synthetic override): dry run prints NEEDS AN OWNER, never the word null, and only makes GET requests', async () => {
  const f = fakeAsana(); const q = quiet();
  await run({ ...OPTS, plan: mkNullPlan(false), fetchImpl: f.fetchImpl, log: q.log });
  const out = q.lines.join('\n');
  assert.match(out, /T088v\s+NEEDS AN OWNER \(unassigned\)/);
  assert.doesNotMatch(out, /\bnull\b/);
  assert.ok(f.calls.every((x) => x.method === 'GET'));
});

test('null-owner task (T088v, synthetic override): --create without --allow-unassigned, or with a wrong count, writes nothing', async () => {
  const f = fakeAsana();
  await assert.rejects(() => run({ ...OPTS, allowUnassigned: null, plan: mkNullPlan(), create: true, fetchImpl: f.fetchImpl }), /--allow-unassigned \d+/);
  await assert.rejects(() => run({ ...OPTS, allowUnassigned: NULL_UNASSIGNED + 1, plan: mkNullPlan(), create: true, fetchImpl: f.fetchImpl }), new RegExp(`pass --allow-unassigned ${NULL_UNASSIGNED} `));
  await assert.rejects(() => run({ ...OPTS, allowUnassigned: 0, plan: mkNullPlan(), create: true, fetchImpl: f.fetchImpl }), new RegExp(`pass --allow-unassigned ${NULL_UNASSIGNED} `));
  assert.ok(f.calls.every((x) => x.method === 'GET'), 'nothing written');
});

test('null-owner task (T088v, synthetic override): with the exact count, the subtask POST has NO assignee key', async () => {
  const f = fakeAsana();
  await run({ ...OPTS, allowUnassigned: NULL_UNASSIGNED, plan: mkNullPlan(), create: true, planPath: '/x/cycle-plan.json', fetchImpl: f.fetchImpl, write: () => {} });
  const t88v = f.calls.find((x) => x.method === 'POST' && x.body?.data?.name?.startsWith('Recruit and confirm door volunteers'));
  assert.ok(t88v, 'T088v was created');
  assert.equal(Object.hasOwn(t88v.body.data, 'assignee'), false, 'no assignee key for an unowned task');
  assert.ok(f.calls.filter((x) => x.method === 'POST' && x.body?.data?.assignee).length > 0, 'assigned tasks still carry an assignee');
});

test('name-only matches are labelled in the dry run and refused by --create unless --allow-name-match', async () => {
  const f = fakeAsana(); const q = quiet();
  const r = await run({ ...OPTS, allowNameMatch: false, plan: mkPlan(false), fetchImpl: f.fetchImpl, log: q.log });
  assert.match(q.lines.join('\n'), /NAME-ONLY MATCH[^\n]*Chad Tindel/);
  assert.ok(r.nameOnly.includes('Chad Tindel'));
  const f2 = fakeAsana();
  await assert.rejects(() => run({ ...OPTS, allowNameMatch: false, plan: mkPlan(), create: true, fetchImpl: f2.fetchImpl }), /--allow-name-match/);
  assert.ok(f2.calls.every((x) => x.method === 'GET'), 'refused before any write');
});

test('an email in owners.local.json matches by email (not by name): no name-only match, and the Asana email is shown', async () => {
  const f = fakeAsana(); const q = quiet();
  const emails = { 'Chad Tindel': 'CHAD@example.com', 'Alice Petre': 'ap@example.com', 'Alex Wen': 'alex@example.com', 'Wenqi Li': 'wl@example.com' };
  const r = await run({ ...OPTS, allowNameMatch: false, localEmails: emails, plan: mkPlan(false), fetchImpl: f.fetchImpl, log: q.log });
  assert.match(q.lines.join('\n'), /Chad Tindel -> u3: Asana "Chad Tindel" <chad@example\.com>, matched by email/);
  assert.deepEqual(r.nameOnly, []);
});

test('validatePlan refuses control characters in titles, notes, group and owner names, and any email in the plan', () => {
  const mut = (fn) => { const p = structuredClone(base); fn(p); return p; };
  const bad = (fn, re) => assert.throws(() => validatePlan(mut(fn)), re);
  bad((p) => { p.tasks[0].title += '\x07'; }, /bad title/);
  bad((p) => { p.tasks[0].title = 'a\nb'; }, /bad title/);
  bad((p) => { p.tasks[0].notes = 'a\x00b'; }, /control characters/);
  bad((p) => { p.groups[0].name += '\x1f'; }, /bad group name/);
  bad((p) => { p.tasks[0].owner = { ...p.tasks[0].owner, name: 'Chad\x7f' }; }, /control characters/);
  bad((p) => { p.tasks[0].owner = { ...p.tasks[0].owner, email: 'a@b.c' }; }, /carries an email/);
  bad((p) => { p.tasks[0].owner = { ...p.tasks[0].owner, email: 5 }; }, /carries an email/);
  bad((p) => { p.owners.coordinator.email = 'x@y.z'; }, /plan.owners carries an email/);
  assert.doesNotThrow(() => validatePlan(mut((p) => { p.tasks[0].owner = { ...p.tasks[0].owner, email: null }; })), 'null email is allowed');
});

test('arg parsing', () => {
  assert.deepEqual(parseArgs(['--plan', 'p.json', '--pat-file', 'f', '--create', '--allow-unassigned', '3', '--allow-name-match']), { planPath: 'p.json', patFile: 'f', create: true, allowUnassigned: 3, allowNameMatch: true });
  assert.throws(() => parseArgs(['--plan', 'p.json', '--allow-unassigned']), /needs a value/, 'a bare flag is refused: the count is required');
  assert.throws(() => parseArgs(['--plan', 'p.json', '--allow-unassigned', 'yes']), /exact count/);
  assert.throws(() => parseArgs(['--create']), /usage/);
});
