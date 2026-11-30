/**
 * Tests for make-campaign.mjs (the driver). Injected renderers and file checks: no PNG is rendered, nothing is written, no
 * network. The rule these protect: a bad campaign file, a missing photo, or an unconfirmed photo never reaches a renderer.
 * Run: node --test .claude/skills/jho-gofundme-campaign/make-campaign.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CampaignError, copyFor, validateCampaign } from './campaign.mjs';
import { manualChecklist, parseCampaignArgs, photoProblems, plannedGraphics, runCampaign } from './make-campaign.mjs';

const PR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../pr');

const EXAMPLE = new URL('./campaign.2026-2027.json', import.meta.url).pathname;
const example = JSON.parse(readFileSync(EXAMPLE, 'utf8'));
const confirmed = { ...example, photo: { ...example.photo, confirmed: true } };
const noRender = async () => { throw new Error('a renderer must not run here'); };
const present = async () => ({ isFile: () => true, isSymbolicLink: () => false });
const loadFrom = (c) => async () => validateCampaign(c);

/** Records the calls the driver makes to the renderers. */
function recorder() {
  const calls = { cover: [], giving: [], resolve: [] };
  return {
    calls,
    deps: {
      loadCampaignFn: loadFrom(confirmed),
      lstatFn: present,
      realpathFn: async (p) => p,
      readPhotosFn: async (dir, names) => ({ church: `data:image/jpeg;base64,${dir.length}${names.join()}` }),
      resolveOut: async (arg, fallback) => { calls.resolve.push([arg, fallback]); return arg ?? fallback; },
      renderCoverFn: async (o) => { calls.cover.push(o); return o.schemes.map((s) => ({ id: s.id })); },
      renderGivingFn: async (o) => { calls.giving.push(o); return [{ graphic: 'GivingTuesday-A' }]; },
    },
  };
}

test('parseCampaignArgs: --data is required, flags are known, and a typo is refused rather than ignored', () => {
  assert.deepEqual(parseCampaignArgs(['--data', 'c.json', '--dry-run']), { data: 'c.json', dryRun: true, allowUnconfirmedPhoto: false });
  assert.throws(() => parseCampaignArgs(['--dry-run']), /--data <campaign file> is required/);
  assert.throws(() => parseCampaignArgs(['--data', 'c.json', '--dryrun']), /unknown argument --dryrun/);
  assert.throws(() => parseCampaignArgs(['--data', 'c.json', '--photos']), /--photos needs a value/);
});

test('dry run: plans the outputs, reports the unconfirmed photo as a block, and renders nothing', async () => {
  const deps = { ...recorder().deps, loadCampaignFn: loadFrom(example), renderCoverFn: noRender, renderGivingFn: noRender };
  const r = await runCampaign({ data: EXAMPLE, dryRun: true }, deps);
  assert.equal(r.mode, 'dry-run');
  assert.match(r.problems.join('\n'), /photo.confirmed is false/);
  assert.equal(r.graphics.giving.length, 4);
  assert.equal(r.graphics.cover.length, 3);
  assert.match(r.skipped.join('\n'), /action-photo.*needs --photos/);
});

test('a real run refuses an unconfirmed photo BEFORE any renderer is called', async () => {
  const rec = recorder();
  rec.deps.loadCampaignFn = loadFrom(example);
  await assert.rejects(runCampaign({ data: EXAMPLE }, rec.deps), (e) => e instanceof CampaignError && /photo.confirmed is false/.test(e.message));
  assert.equal(rec.calls.cover.length + rec.calls.giving.length, 0);
});

test('--allow-unconfirmed-photo lets a real run through (the user has confirmed out of band)', async () => {
  const rec = recorder();
  rec.deps.loadCampaignFn = loadFrom(example);
  const r = await runCampaign({ data: EXAMPLE, allowUnconfirmedPhoto: true }, rec.deps);
  assert.equal(r.mode, 'rendered');
  assert.equal(rec.calls.giving.length, 1);
});

test('a missing photo file refuses the run, dry run included in its report', async () => {
  const rec = recorder();
  rec.deps.loadCampaignFn = loadFrom(confirmed);
  rec.deps.lstatFn = async () => { const e = new Error('nope'); e.code = 'ENOENT'; throw e; };
  await assert.rejects(runCampaign({ data: EXAMPLE }, rec.deps), /photo assets\/photos\/orchestra.jpg is missing in design-system/);
  const dry = await runCampaign({ data: EXAMPLE, dryRun: true }, rec.deps);
  assert.match(dry.problems.join('\n'), /is missing in design-system/);
});

test('photoProblems refuses a symlink (lstat), and a real path that resolves outside assets/photos', async () => {
  const link = await photoProblems('assets/photos/orchestra.jpg', {
    dsRoot: '/ds', lstatFn: async () => ({ isSymbolicLink: () => true, isFile: () => false }), realpathFn: async (p) => p,
  });
  assert.match(link.join(), /is a symbolic link: refused/);
  const escape = await photoProblems('assets/photos/orchestra.jpg', {
    dsRoot: '/ds', lstatFn: present, realpathFn: async (p) => (p.endsWith('orchestra.jpg') ? '/etc/orchestra.jpg' : p),
  });
  assert.match(escape.join(), /resolves outside design-system\/assets\/photos/);
  assert.deepEqual(await photoProblems('assets/photos/orchestra.jpg', { dsRoot: '/ds', lstatFn: present, realpathFn: async (p) => p }), []);
});

test('a real symlink planted at the photo path, in a throwaway design-system copy, is refused and the run does not render', async () => {
  await mkdir(PR, { recursive: true });
  const base = await mkdtemp(path.join(PR, 'photo-symlink-test-'));
  const outside = await mkdtemp(path.join(os.tmpdir(), 'photo-target-'));
  try {
    const ds = path.join(base, 'ds');
    await mkdir(path.join(ds, 'assets', 'photos'), { recursive: true });
    const real = path.join(outside, 'orchestra.jpg');
    await writeFile(real, Buffer.from([0xff, 0xd8, 0xff]));
    await symlink(real, path.join(ds, 'assets', 'photos', 'orchestra.jpg'));
    const rec = recorder();
    rec.deps.loadCampaignFn = loadFrom(confirmed);
    rec.deps.dsRoot = ds;
    rec.deps.lstatFn = lstat;
    rec.deps.realpathFn = realpath;
    await assert.rejects(runCampaign({ data: EXAMPLE }, rec.deps), /is a symbolic link: refused/);
    assert.equal(rec.calls.cover.length + rec.calls.giving.length, 0, 'no renderer ran');
  } finally {
    await rm(base, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test('a real run with a confirmed photo renders the cover720 set (no church photo: action-photo skipped) and the Giving Tuesday set', async () => {
  const rec = recorder();
  const r = await runCampaign({ data: EXAMPLE }, { ...rec.deps, loadCampaignFn: loadFrom(confirmed) });
  assert.equal(r.mode, 'rendered');
  assert.equal(rec.calls.cover.length, 1);
  assert.equal(rec.calls.cover[0].set, 'cover720');
  assert.deepEqual(rec.calls.cover[0].schemes.map((s) => s.id), ['photo-wordmark', 'type-only']);
  assert.equal(rec.calls.cover[0].photos, undefined);
  assert.equal(rec.calls.giving[0].copy.givingIso, '2026-12-01');
  assert.equal(rec.calls.giving[0].url, 'https://www.gofundme.com/f/jhorchestra-20262027-season');
  assert.match(r.skipped.join('\n'), /action-photo/);
});

test('with --photos the church photo is read and the action-photo variant is rendered too', async () => {
  const rec = recorder();
  await runCampaign({ data: EXAMPLE, photos: '/outside/photos' }, { ...rec.deps, loadCampaignFn: loadFrom(confirmed) });
  assert.deepEqual(rec.calls.cover[0].schemes.map((s) => s.id), ['photo-wordmark', 'type-only', 'action-photo']);
  assert.match(rec.calls.cover[0].photos.church, /data:image\/jpeg;base64,/);
});

test('the output folder is season-dated and comes from the campaign (2027 -> 20271130_GivingTuesday), not a hard-coded year', async () => {
  const next = { ...confirmed, season: '2027-2028', title: 'Support the Jackson Heights Orchestra 2027-2028 Season', goal: 25000,
    slug: 'jhorchestra-20272028-season', publicUrl: 'https://www.gofundme.com/f/jhorchestra-20272028-season',
    givingTuesdayIso: '2027-11-30', launchIso: '2027-07-01', driveFolderIds: { seasonParent: 'NEXTSEASONPARENT01', gofundme: 'NEXTGOFUNDMEFOLDER01' } };
  const rec = recorder();
  rec.deps.loadCampaignFn = loadFrom(next);
  const r = await runCampaign({ data: EXAMPLE, dryRun: true }, rec.deps);
  assert.match(rec.calls.resolve[0][1], /pr\/20271130_GivingTuesday$/, 'the fallback folder is derived from the Giving Tuesday date');
  assert.match(r.checklist.join('\n'), /https:\/\/www.gofundme.com\/f\/jhorchestra-20272028-season/);
});

test('the manual checklist names the public link, the GoFundMe steps, the Drive upload with the data path, and the donate page', () => {
  const copy = copyFor(validateCampaign(confirmed));
  const list = manualChecklist(validateCampaign(confirmed), copy, '/repo/pr/20261201_GivingTuesday', 'campaign.2026-2027.json');
  const text = list.join('\n');
  assert.match(text, /Create the campaign by hand in GoFundMe \(A021/);
  assert.match(text, /https:\/\/www.gofundme.com\/f\/jhorchestra-20262027-season \(the \/f\/ page, not \/manage\/\)/);
  assert.match(text, /upload-drive\.mjs --data campaign\.2026-2027\.json/);
  assert.match(text, /widget\/large/);
  assert.match(text, /Not Linked, Code block/);
  assert.doesNotMatch(text, /Free Admission/i);
});

test('plannedGraphics: the church-photo variant is skipped without --photos, and the Giving Tuesday names carry the date', () => {
  const copy = copyFor(validateCampaign(confirmed));
  const without = plannedGraphics(copy, { hasPhotos: false });
  assert.equal(without.cover.find((g) => g.id === 'action-photo').skipped, 'needs --photos <dir> with church.jpg');
  assert.equal(plannedGraphics(copy, { hasPhotos: true }).cover.find((g) => g.id === 'action-photo').skipped, undefined);
  assert.deepEqual(without.giving, [
    'JHO_2026-12-01_GivingTuesday-A_1x1', 'JHO_2026-12-01_GivingTuesday-A_9x16', 'JHO_2026-12-01_GivingTuesday-B_1x1', 'JHO_2026-12-01_GivingTuesday-B_9x16',
  ]);
});
