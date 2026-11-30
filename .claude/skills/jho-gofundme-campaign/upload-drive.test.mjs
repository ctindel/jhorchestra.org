/**
 * Tests for upload-drive.mjs. Drive reads (listChildren) and writes (upload) are injected, and the local files are real files
 * in a throwaway folder under pr/ (gitignored). No token is minted and nothing is sent. The QR decode is injected too: the
 * fake PNGs carry no code, so the decoder returns the campaign's public link (or a link the test chooses).
 * Run: node --test .claude/skills/jho-gofundme-campaign/upload-drive.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyFor, validateCampaign } from './campaign.mjs';
import {
  checkFile, executeUpload, finalNames, isChurchName, isQrName, MAX_BYTES, parseUploadArgs, planUpload, resolveTarget,
  runUploadCli, uploadSet,
} from './upload-drive.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../..');
const PR = path.join(REPO, 'pr');
const EXAMPLE = path.join(HERE, 'campaign.2026-2027.json');
const campaign = validateCampaign(JSON.parse(readFileSync(EXAMPLE, 'utf8')));
/** The same campaign with the photo confirmed: the upload gate needs that (or --allow-unconfirmed-photo). */
const confirmed = { ...campaign, photo: { ...campaign.photo, confirmed: true } };
const loadConfirmed = async () => confirmed;
const copy = copyFor(campaign);
const PUBLIC = copy.url;
const folders = JSON.parse(readFileSync(path.join(HERE, '../jho-drive/folders.json'), 'utf8'));
const PNG = [0x89, 0x50, 0x4e, 0x47];
/** The QR decoder the tests inject: every file reads the public link. */
const decodesToPublic = async () => [PUBLIC];

/** Drive: the season parent lists the GoFundMe folder (a folder) and one unrelated file. */
const driveOk = async () => [
  { id: campaign.driveFolderIds.gofundme, name: 'GoFundMe', mimeType: 'application/vnd.google-apps.folder' },
  { id: 'OTHER', name: 'notes', mimeType: 'application/pdf' },
];
/** A local file check that passes: a regular file, PNG magic, small. */
const lstatOk = async () => ({ isSymbolicLink: () => false, isFile: () => true, size: 1000 });
const magicPng = async () => PNG;

/** A throwaway folder with the finalized files (all of them, church variants included), each a real PNG-magic file. */
async function setupDir() {
  await mkdir(PR, { recursive: true });
  const dir = await mkdtemp(path.join(PR, 'gfm-upload-test-'));
  for (const name of finalNames(copy)) await writeFile(path.join(dir, name), Buffer.from([...PNG, 0, 0, 0, 0]));
  return dir;
}

test('folders.json records the 2026-2027 GoFundMe folder id, and it equals the campaign file (one source, pinned)', () => {
  assert.equal(folders.patterns.gofundmeFolder.ids['2026-2027'], campaign.driveFolderIds.gofundme);
  assert.equal(folders.patterns.seasonConcertParent.ids['2026-2027'], campaign.driveFolderIds.seasonParent);
});

test('resolveTarget: the GoFundMe folder must be listed under the season parent, as a folder; its name is returned', async () => {
  const ok = await resolveTarget(campaign, { folders, listChildrenFn: driveOk });
  assert.equal(ok.folderName, 'GoFundMe');
  assert.deepEqual(ok.problems, []);
  assert.equal(campaign.driveFolderIds.seasonParent, folders.patterns.seasonConcertParent.ids['2026-2027']);
  const notChild = await resolveTarget(campaign, { folders, listChildrenFn: async () => [{ id: 'OTHER', name: 'x', mimeType: 'application/vnd.google-apps.folder' }] });
  assert.match(notChild.problems.join(), /not a child of the season parent on Drive: refusing to upload/);
  assert.equal(notChild.folderName, null);
  const notFolder = await resolveTarget(campaign, { folders, listChildrenFn: async () => [{ id: campaign.driveFolderIds.gofundme, name: 'GoFundMe', mimeType: 'application/pdf' }] });
  assert.match(notFolder.problems.join(), /is not a folder on Drive/);
});

test('resolveTarget: a Drive error is a problem reported by name, not a crash; a folders.json disagreement is a problem', async () => {
  const err = await resolveTarget(campaign, { folders, listChildrenFn: async () => { throw new Error('Drive said 503'); } });
  assert.match(err.problems.join(), /could not list the season parent on Drive \(Drive said 503\)/);
  const wrong = { ...campaign, driveFolderIds: { ...campaign.driveFolderIds, seasonParent: 'SOMEOTHERPARENT0001' } };
  const r = await resolveTarget(wrong, { folders, listChildrenFn: driveOk });
  assert.match(r.problems.join(), /seasonParent SOMEOTHERPARENT0001 differs from folders.json/);
  const noGfm = { ...folders, patterns: { ...folders.patterns, gofundmeFolder: { ids: {} } } };
  assert.match((await resolveTarget(campaign, { folders: noGfm, listChildrenFn: driveOk })).problems.join(), /no GoFundMe folder id for 2026-2027/);
});

test('checkFile: a regular PNG under 20 MB passes; a symlink, a non-PNG, an oversize file and a missing file are each refused', async () => {
  assert.deepEqual((await checkFile('/x/a.png', 'a.png', { lstatFn: lstatOk, readMagicFn: magicPng })).problems, []);
  assert.match((await checkFile('/x/a.png', 'a.png', {
    lstatFn: async () => ({ isSymbolicLink: () => true, isFile: () => false }), readMagicFn: magicPng,
  })).problems.join(), /is a symbolic link: refused/);
  assert.match((await checkFile('/x/a.png', 'a.png', { lstatFn: lstatOk, readMagicFn: async () => [0xff, 0xd8, 0xff, 0xe0] })).problems.join(), /is not a PNG/);
  assert.match((await checkFile('/x/a.png', 'a.png', {
    lstatFn: async () => ({ isSymbolicLink: () => false, isFile: () => true, size: MAX_BYTES + 1 }), readMagicFn: magicPng,
  })).problems.join(), /over the 20 MB limit/);
  assert.equal(MAX_BYTES, 20 * 1024 * 1024);
  assert.match((await checkFile('/x/a.png', 'a.png', {
    lstatFn: async () => { const e = new Error('no'); e.code = 'ENOENT'; throw e; }, readMagicFn: magicPng,
  })).problems.join(), /is missing \(ENOENT\)/);
});

test('checkFile at the real filesystem: a symlink planted in pr/ is refused, and it is not followed to its target', async () => {
  const dir = await setupDir();
  const outside = await mkdtemp(path.join(REPO, 'pr', 'gfm-upload-outside-'));
  try {
    const target = path.join(outside, 'secret.png');
    await writeFile(target, Buffer.from([...PNG, 1]));
    const name = finalNames(copy)[0];
    await rm(path.join(dir, name));
    await symlink(target, path.join(dir, name));
    const c = await checkFile(path.join(dir, name), name);
    assert.match(c.problems.join(), /is a symbolic link: refused/);
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test('the set: without --photos the two action-photo variants are excluded, with the reason; with --photos all ten files are in it', () => {
  const without = uploadSet(copy, { withPhotos: false });
  assert.equal(without.names.length, 8);
  assert.deepEqual(without.excluded.map((x) => x.name), [
    'JHO_GoFundMe_Cover720_action-photo_2560x1440.png',
    'JHO_GoFundMe_Square_action-photo_2160x2160.png',
  ]);
  assert.match(without.excluded[0].reason, /not rendered with --photos/);
  assert.equal(uploadSet(copy, { withPhotos: true }).names.length, 10);
  assert.deepEqual(uploadSet(copy, { withPhotos: true }).excluded, []);
  assert.equal(finalNames(copy).length, 10, 'finalNames is every name the set can contain');
  assert.equal(isChurchName('JHO_GoFundMe_Square_action-photo_2160x2160.png'), true);
  assert.equal(isChurchName('JHO_GoFundMe_Square_type-only_2160x2160.png'), false);
  assert.equal(isQrName('JHO_GoFundMe_Square_type-only_2160x2160.png'), true);
  assert.equal(isQrName('JHO_2026-12-01_GivingTuesday-A_1x1.png'), true);
  assert.equal(isQrName('JHO_GoFundMe_Cover720_type-only_2560x1440.png'), false, 'the cover720 set carries no QR');
});

test('the finalized set is the 3 cover720 graphics, the 3 square social graphics and the 4 Giving Tuesday graphics, and nothing else', () => {
  assert.deepEqual(finalNames(copy), [
    'JHO_GoFundMe_Cover720_photo-wordmark_2560x1440.png',
    'JHO_GoFundMe_Cover720_type-only_2560x1440.png',
    'JHO_GoFundMe_Cover720_action-photo_2560x1440.png',
    'JHO_GoFundMe_Square_photo-wordmark_2160x2160.png',
    'JHO_GoFundMe_Square_type-only_2160x2160.png',
    'JHO_GoFundMe_Square_action-photo_2160x2160.png',
    'JHO_2026-12-01_GivingTuesday-A_1x1.png',
    'JHO_2026-12-01_GivingTuesday-A_9x16.png',
    'JHO_2026-12-01_GivingTuesday-B_1x1.png',
    'JHO_2026-12-01_GivingTuesday-B_9x16.png',
  ]);
});

test('planUpload: every file checked, the target resolved, the QR files decoded, and nothing written', async () => {
  const dir = await setupDir();
  try {
    const plan = await planUpload(confirmed, { dir, folders, listChildrenFn: driveOk, withPhotos: true, decodeFn: decodesToPublic });
    assert.deepEqual(plan.problems, []);
    assert.equal(plan.files.length, 10);
    assert.equal(plan.folderId, '1p1Jql3wU83uGIWH4vSRvdiIcZDCVgrik');
    assert.equal(plan.folderName, 'GoFundMe');
    assert.equal(plan.url, PUBLIC);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('planUpload refuses an unconfirmed campaign photo, and --allow-unconfirmed-photo is the explicit override', async () => {
  const dir = await setupDir();
  try {
    const blocked = await planUpload(campaign, { dir, folders, listChildrenFn: driveOk, decodeFn: decodesToPublic });
    assert.match(blocked.problems.join(), /photo\.confirmed is false/);
    const allowed = await planUpload(campaign, { dir, folders, listChildrenFn: driveOk, decodeFn: decodesToPublic, allowUnconfirmedPhoto: true });
    assert.deepEqual(allowed.problems, []);
    await assert.rejects(executeUpload(blocked, { upload: async () => { throw new Error('must not run'); }, decodeFn: decodesToPublic }), /upload refused/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('planUpload re-runs the QR decode on the square and Giving Tuesday PNGs: a link other than the public one is refused before any upload', async () => {
  const dir = await setupDir();
  try {
    const wrong = async (png) => (png.endsWith('type-only_2160x2160.png') ? ['https://www.gofundme.com/f/someone-else'] : [PUBLIC]);
    const plan = await planUpload(confirmed, { dir, folders, listChildrenFn: driveOk, withPhotos: true, decodeFn: wrong });
    assert.match(plan.problems.join(), /decodes to https:\/\/www\.gofundme\.com\/f\/someone-else, not https:\/\/www\.gofundme\.com\/f\/jhorchestra-20262027-season/);
    const noCode = await planUpload(confirmed, { dir, folders, listChildrenFn: driveOk, withPhotos: true, decodeFn: async () => [] });
    assert.match(noCode.problems.join(), /no QR code could be read from JHO_GoFundMe_Square_photo-wordmark_2160x2160\.png/);
    // A cover720 file carries no QR, so the decoder is not asked about it.
    let asked = 0;
    await planUpload(confirmed, { dir, folders, listChildrenFn: driveOk, withPhotos: true, decodeFn: async (p) => { asked++; return [PUBLIC]; } });
    assert.equal(asked, 7, 'the three square and four Giving Tuesday files are decoded; the three cover720 files are not');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('planUpload: a missing church-dependent file says why (--photos), instead of a bare missing-file message', async () => {
  const dir = await setupDir();
  try {
    await rm(path.join(dir, 'JHO_GoFundMe_Square_action-photo_2160x2160.png'));
    const plan = await planUpload(confirmed, { dir, folders, listChildrenFn: driveOk, withPhotos: true, decodeFn: decodesToPublic });
    assert.match(plan.problems.join(), /JHO_GoFundMe_Square_action-photo_2160x2160\.png is missing: the action-photo variant needs --photos <dir> \(church\.jpg\)/);
    // Without --photos the same folder is fine: the variant is not part of the set.
    const without = await planUpload(confirmed, { dir, folders, listChildrenFn: driveOk, decodeFn: decodesToPublic });
    assert.deepEqual(without.problems, []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('executeUpload refuses a plan with problems and uploads nothing', async () => {
  const calls = [];
  await assert.rejects(executeUpload({ folderId: 'F', files: [], problems: ['missing thing'] }, { upload: async (...a) => { calls.push(a); } }), /upload refused/);
  assert.equal(calls.length, 0);
});

test('executeUpload uploads in order with replace off, sending the bytes it checked; on the first failure the rest are not-attempted', async () => {
  const dir = await setupDir();
  try {
    const files = finalNames(copy).slice(0, 4).map((name) => ({ name, path: path.join(dir, name), bytes: 8 }));
    const plan = { folderId: 'FOLDER', url: PUBLIC, files, problems: [] };
    const calls = [];
    const upload = async (folderId, localPath, opts) => {
      calls.push([folderId, path.basename(localPath), opts.replace, Buffer.isBuffer(opts.data)]);
      if (calls.length === 2) throw new Error('Drive said 500');
      return { name: path.basename(localPath), status: 'uploaded', id: `ID${calls.length}` };
    };
    const results = await executeUpload(plan, { upload, decodeFn: decodesToPublic });
    assert.deepEqual(calls, [['FOLDER', files[0].name, false, true], ['FOLDER', files[1].name, false, true]], 'only two uploads were attempted, with bytes');
    assert.deepEqual(results.map((r) => r.status), ['uploaded', 'failed', 'not-attempted', 'not-attempted']);
    assert.equal(results[1].error, 'Drive said 500');
    assert.equal(results[2].name, files[2].name);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('executeUpload re-checks each file before sending: a file swapped for a symlink after the plan is not uploaded', async () => {
  const plan = { folderId: 'F', url: PUBLIC, files: [{ name: 'a.png', path: '/d/a.png', bytes: 8 }, { name: 'b.png', path: '/d/b.png', bytes: 8 }], problems: [] };
  const calls = [];
  const lstatFn = async (p) => (p.endsWith('b.png')
    ? { isSymbolicLink: () => true, isFile: () => false }
    : { isSymbolicLink: () => false, isFile: () => true, size: 8 });
  const readFn = async () => Buffer.from([...PNG, 0]);
  const results = await executeUpload(plan, { upload: async (f, p) => { calls.push(p); return { status: 'uploaded' }; }, lstatFn, readMagicFn: magicPng, readFn, decodeFn: decodesToPublic });
  assert.deepEqual(calls, ['/d/a.png']);
  assert.equal(results[1].status, 'failed');
  assert.match(results[1].error, /symbolic link: refused/);
});

test('executeUpload reads through O_NOFOLLOW: a symlink that appears between the check and the read is refused, and its target is not sent', async () => {
  const dir = await setupDir();
  const outside = await mkdtemp(path.join(REPO, 'pr', 'gfm-upload-race-'));
  try {
    const name = 'JHO_GoFundMe_Cover720_type-only_2560x1440.png';
    const target = path.join(outside, 'secret.png');
    await writeFile(target, Buffer.from([...PNG, 9]));
    const plan = { folderId: 'F', url: PUBLIC, files: [{ name, path: path.join(dir, name), bytes: 8 }], problems: [] };
    // The check sees a regular file; the swap happens before the read, so the no-follow read is what refuses it.
    await rm(path.join(dir, name));
    await symlink(target, path.join(dir, name));
    const calls = [];
    const results = await executeUpload(plan, { upload: async (f, p, o) => { calls.push(o); return { status: 'uploaded' }; },
      lstatFn: lstatOk, readMagicFn: magicPng, decodeFn: decodesToPublic });
    assert.equal(results[0].status, 'failed');
    assert.match(results[0].error, /is a symbolic link: refused/);
    assert.deepEqual(calls, [], 'the target was not sent');
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test('executeUpload decodes the exact bytes it sends: a QR file whose bytes decode to another link is not uploaded', async () => {
  const dir = await setupDir();
  try {
    const name = 'JHO_GoFundMe_Square_type-only_2160x2160.png';
    const plan = { folderId: 'F', url: PUBLIC, files: [{ name, path: path.join(dir, name), bytes: 8 }], problems: [] };
    const calls = [];
    const results = await executeUpload(plan, { upload: async () => { calls.push(1); return { status: 'uploaded' }; },
      decodeFn: async () => ['https://www.gofundme.com/f/other'] });
    assert.equal(results[0].status, 'failed');
    assert.match(results[0].error, /decodes to https:\/\/www\.gofundme\.com\/f\/other/);
    assert.equal(calls.length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('parseUploadArgs: --data is required; --photos, --allow-existing and --allow-unconfirmed-photo parse; an unknown flag is refused', () => {
  assert.deepEqual(parseUploadArgs(['--data', 'c.json']), { execute: false, data: 'c.json' });
  assert.deepEqual(parseUploadArgs(['--data', 'c.json', '--photos', '/p', '--allow-existing', '--allow-unconfirmed-photo']),
    { execute: false, data: 'c.json', photos: '/p', allowExisting: true, allowUnconfirmedPhoto: true });
  assert.throws(() => parseUploadArgs([]), /--data <campaign file> is required/);
  assert.throws(() => parseUploadArgs(['--data', 'c.json', '--replace']), /unknown argument --replace/);
});

test('the CLI exit code: a dry run is 0 and uploads nothing, even with a failing upload injected', async () => {
  const dir = await setupDir();
  const logs = [];
  try {
    const upload = async () => { throw new Error('upload must not run in a dry run'); };
    const code = await runUploadCli(['--data', EXAMPLE, '--dir', dir, '--photos', '/p', '--allow-unconfirmed-photo'],
      { upload, listChildrenFn: driveOk, decodeFn: decodesToPublic, log: (s) => logs.push(s), err: (s) => logs.push(s) });
    assert.equal(code, 0);
    assert.match(logs.join('\n'), /^DRY RUN \(nothing uploaded/);
    assert.match(logs.join('\n'), /folder: GoFundMe \(1p1Jql3wU83uGIWH4vSRvdiIcZDCVgrik\)/, 'the resolved folder name is printed');
    assert.equal((logs.join('\n').match(/would upload /g) ?? []).length, 10);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the CLI dry run without --photos lists the two action-photo variants as EXCLUDED, with the reason', async () => {
  const dir = await setupDir();
  const logs = [];
  try {
    const code = await runUploadCli(['--data', EXAMPLE, '--dir', dir, '--allow-unconfirmed-photo'],
      { upload: async () => {}, listChildrenFn: driveOk, decodeFn: decodesToPublic, log: (s) => logs.push(s), err: (s) => logs.push(s) });
    assert.equal(code, 0);
    assert.equal((logs.join('\n').match(/EXCLUDED JHO_GoFundMe_(Cover720|Square)_action-photo/g) ?? []).length, 2);
    assert.equal((logs.join('\n').match(/would upload /g) ?? []).length, 8);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the CLI exit code: --execute with a failing upload exits 1 and reports the rest as not-attempted', async () => {
  const dir = await setupDir();
  const logs = [];
  try {
    let n = 0;
    const upload = async (f, p) => { n++; if (n === 3) throw new Error('quota'); return { name: path.basename(p), status: 'uploaded', id: 'x' }; };
    const code = await runUploadCli(['--data', EXAMPLE, '--dir', dir, '--execute', '--photos', '/p', '--allow-unconfirmed-photo'],
      { upload, listChildrenFn: driveOk, decodeFn: decodesToPublic, log: (s) => logs.push(s), err: (s) => logs.push(s) });
    assert.equal(code, 1, 'a failed upload is a non-zero exit');
    const printed = JSON.parse(logs.find((s) => s.startsWith('[')));
    assert.deepEqual(printed.map((r) => r.status), ['uploaded', 'uploaded', 'failed', ...Array(7).fill('not-attempted')]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the CLI exit code: an existing same-named file is skipped LOUDLY and exits 1; --allow-existing accepts it (exit 0) and still names it', async () => {
  const dir = await setupDir();
  try {
    const existingNames = [];
    const upload = async (f, p) => {
      const name = path.basename(p);
      if (name.includes('Cover720_type-only')) { existingNames.push(name); return { name, status: 'exists-skipped', id: 'E1' }; }
      return { name, status: 'uploaded', id: 'x' };
    };
    const errs = [];
    const args = ['--data', EXAMPLE, '--dir', dir, '--execute', '--photos', '/p', '--allow-unconfirmed-photo'];
    const strict = await runUploadCli(args, { upload, loadCampaignFn: loadConfirmed, listChildrenFn: driveOk, decodeFn: decodesToPublic,
      log: () => {}, err: (s) => errs.push(s) });
    assert.equal(strict, 1, 'a skipped existing file is not a success unless allowed');
    assert.match(errs.join('\n'), /EXISTING FILES SKIPPED[\s\S]*JHO_GoFundMe_Cover720_type-only_2560x1440\.png/);
    const logs = [];
    const allowed = await runUploadCli([...args, '--allow-existing'], { upload, loadCampaignFn: loadConfirmed, listChildrenFn: driveOk,
      decodeFn: decodesToPublic, log: (s) => logs.push(s), err: (s) => logs.push(s) });
    assert.equal(allowed, 0);
    assert.match(logs.join('\n'), /EXISTING FILES SKIPPED[\s\S]*JHO_GoFundMe_Cover720_type-only_2560x1440\.png/, 'still named when allowed');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the CLI exit code: --execute with every upload successful exits 0; a refused plan exits 1 and uploads nothing', async () => {
  const dir = await setupDir();
  try {
    let n = 0;
    const ok = await runUploadCli(['--data', EXAMPLE, '--dir', dir, '--execute', '--photos', '/p'], {
      upload: async (f, p) => { n++; return { name: path.basename(p), status: 'uploaded', id: 'x' }; },
      loadCampaignFn: loadConfirmed, listChildrenFn: driveOk, decodeFn: decodesToPublic, log: () => {}, err: () => {},
    });
    assert.equal(ok, 0);
    assert.equal(n, 10);
    let m = 0;
    const refused = await runUploadCli(['--data', EXAMPLE, '--dir', dir, '--execute', '--photos', '/p'], {
      upload: async () => { m++; }, loadCampaignFn: loadConfirmed, listChildrenFn: async () => [], decodeFn: decodesToPublic,
      log: () => {}, err: () => {},
    });
    assert.equal(refused, 1, 'target not on Drive: exit 1');
    assert.equal(m, 0, 'nothing uploaded');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
