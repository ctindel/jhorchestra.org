/**
 * Tests for make-campaign.mjs (the driver). Injected renderers and file checks: no PNG is rendered, nothing is written, no
 * network. The rule these protect: a bad campaign file, a missing photo, or an unconfirmed photo never reaches a renderer.
 * Run: node --test .claude/skills/jho-gofundme-campaign/make-campaign.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CampaignError, copyFor, validateCampaign } from './campaign.mjs';
import {
  DECODE_SCRIPT, decodeQrPng, manualChecklist, parseCampaignArgs, plannedGraphics, publishStage, qrVerifyProblems, retarget, runCampaign,
} from './make-campaign.mjs';
import { campaignPhotoProblems } from './gate.mjs';

const PR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../pr');

const EXAMPLE = new URL('./campaign.2026-2027.json', import.meta.url).pathname;
const example = JSON.parse(readFileSync(EXAMPLE, 'utf8'));
const confirmed = { ...example, photo: { ...example.photo, confirmed: true } };
const noRender = async () => { throw new Error('a renderer must not run here'); };
const present = async () => ({ isFile: () => true, isSymbolicLink: () => false });
const loadFrom = (c) => async () => validateCampaign(c);

/** Records the calls the driver makes to the renderers. */
function recorder() {
  const calls = { cover: [], square: [], giving: [], resolve: [] };
  return {
    calls,
    deps: {
      loadCampaignFn: loadFrom(confirmed),
      lstatFn: present,
      realpathFn: async (p) => p,
      readPhotosFn: async (dir, names) => ({ church: `data:image/jpeg;base64,${dir.length}${names.join()}` }),
      resolveOut: async (arg, fallback) => { calls.resolve.push([arg, fallback]); return arg ?? fallback; },
      renderCoverFn: async (o) => { (o.set === 'square' ? calls.square : calls.cover).push(o); return o.schemes.map((s) => ({ id: s.id })); },
      renderGivingFn: async (o) => { calls.giving.push(o); return [{ graphic: 'GivingTuesday-A' }]; },
    },
  };
}

test('parseCampaignArgs: --data is required, flags are known, and a typo is refused rather than ignored', () => {
  assert.deepEqual(parseCampaignArgs(['--data', 'c.json', '--dry-run']), { data: 'c.json', dryRun: true, allowUnconfirmedPhoto: false, noGtLogo: false });
  assert.throws(() => parseCampaignArgs(['--dry-run']), /--data <campaign file> is required/);
  assert.throws(() => parseCampaignArgs(['--data', 'c.json', '--dryrun']), /unknown argument --dryrun/);
  assert.throws(() => parseCampaignArgs(['--data', 'c.json', '--photos']), /--photos needs a value/);
});

test('the GivingTuesday logo is on by default and reaches make-giving; --no-gt-logo turns it off', async () => {
  // Why: the logo is part of the Giving Tuesday set. The driver must pass the flag through, not drop it or invert it.
  assert.equal(parseCampaignArgs(['--data', 'c.json']).noGtLogo, false);
  assert.equal(parseCampaignArgs(['--data', 'c.json', '--no-gt-logo']).noGtLogo, true);
  const base = await mkdtemp(path.join(os.tmpdir(), 'gfm-logo-flag-'));
  const outDir = path.join(base, 'pr-out');
  try {
    await mkdir(outDir);
    for (const [argv, expected] of [[[], true], [['--no-gt-logo'], false]]) {
      const rec = recorder();
      const deps = { ...rec.deps, loadCampaignFn: loadFrom(confirmed), resolveOut: async () => outDir,
        renderCoverFn: async () => [], renderGivingFn: async (o) => { rec.calls.giving.push(o); return []; } };
      await runCampaign({ ...parseCampaignArgs(['--data', EXAMPLE, ...argv]) }, deps);
      assert.equal(rec.calls.giving.length, 1, 'the giving renderer ran once');
      assert.equal(rec.calls.giving[0].logo, expected, `logo is ${expected} with ${argv.join(' ') || 'no flag'}`);
    }
  } finally {
    await rm(base, { recursive: true, force: true });
  }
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

test('campaignPhotoProblems refuses a symlink (lstat), and a real path that resolves outside assets/photos', async () => {
  const link = await campaignPhotoProblems('assets/photos/orchestra.jpg', {
    dsRoot: '/ds', lstatFn: async () => ({ isSymbolicLink: () => true, isFile: () => false }), realpathFn: async (p) => p,
  });
  assert.match(link.join(), /is a symbolic link: refused/);
  const escape = await campaignPhotoProblems('assets/photos/orchestra.jpg', {
    dsRoot: '/ds', lstatFn: present, realpathFn: async (p) => (p.endsWith('orchestra.jpg') ? '/etc/orchestra.jpg' : p),
  });
  assert.match(escape.join(), /resolves outside design-system\/assets\/photos/);
  assert.deepEqual(await campaignPhotoProblems('assets/photos/orchestra.jpg', { dsRoot: '/ds', lstatFn: present, realpathFn: async (p) => p }), []);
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

test('plannedGraphics: the three square graphics are named at 2160x2160; the church-photo square is skipped without --photos', () => {
  const copy = copyFor(confirmed);
  const without = plannedGraphics(copy, { hasPhotos: false });
  assert.deepEqual(without.square.map((g) => g.name), [
    'JHO_GoFundMe_Square_photo-wordmark_2160x2160',
    'JHO_GoFundMe_Square_type-only_2160x2160',
    'JHO_GoFundMe_Square_action-photo_2160x2160',
  ]);
  assert.match(without.square.find((g) => g.id === 'action-photo').skipped, /needs --photos/);
  assert.equal(plannedGraphics(copy, { hasPhotos: true }).square.find((g) => g.id === 'action-photo').skipped, undefined);
});

test('a real run renders the square set with the campaign copy and a verify hook; the church square waits for --photos', async () => {
  const rec = recorder();
  const decoded = [];
  const deps = { ...rec.deps, loadCampaignFn: loadFrom(confirmed), decodeQrFn: async (png) => { decoded.push(png); return ['https://www.gofundme.com/f/jhorchestra-20262027-season']; } };
  const r = await runCampaign({ data: EXAMPLE }, deps);
  assert.equal(rec.calls.square.length, 1);
  assert.equal(rec.calls.square[0].set, 'square');
  assert.deepEqual(rec.calls.square[0].schemes.map((s) => s.id), ['photo-wordmark', 'type-only']);
  assert.equal(rec.calls.square[0].copy.url, 'https://www.gofundme.com/f/jhorchestra-20262027-season');
  assert.equal(typeof rec.calls.square[0].verify, 'function');
  assert.deepEqual(r.results.square.map((x) => x.id), ['photo-wordmark', 'type-only']);
  // The verify hook is what renderGofundmeCover calls on each temp PNG; it runs the QR decode on that file.
  assert.deepEqual(await rec.calls.square[0].verify('/tmp/any.png', {}), []);
  assert.deepEqual(decoded, ['/tmp/any.png']);
});

test('a square PNG that does not decode to the public link fails the run (the verify hook reports it)', async () => {
  const rec = recorder();
  // A renderer that runs the verify hook the way renderGofundmeCover does, so the refusal reaches the driver.
  const deps = { ...rec.deps, loadCampaignFn: loadFrom(confirmed),
    renderCoverFn: async (o) => {
      if (o.set !== 'square') return [];
      for (const s of o.schemes) {
        const problems = await o.verify(`${s.id}.png`, s);
        if (problems.length) throw new Error(problems.join('; '));
      }
      return [];
    },
    decodeQrFn: async () => ['https://www.gofundme.com/f/some-other-page'] };
  await assert.rejects(runCampaign({ data: EXAMPLE }, deps), /decodes to https:\/\/www\.gofundme\.com\/f\/some-other-page, not https:\/\/www\.gofundme\.com\/f\/jhorchestra-20262027-season/);
});

test('qrVerifyProblems: exactly the public link passes; no code, a different link, or an extra code fails', async () => {
  const url = 'https://www.gofundme.com/f/jhorchestra-20262027-season';
  assert.deepEqual(await qrVerifyProblems('/x/a.png', url, async () => [url]), []);
  assert.deepEqual(await qrVerifyProblems('/x/a.png', url, async () => [url, url]), [], 'two reads of the same link');
  assert.match((await qrVerifyProblems('/x/a.png', url, async () => []))[0], /no QR code could be read from a\.png/);
  assert.match((await qrVerifyProblems('/x/a.png', url, async () => [url, 'https://example.com']))[0], /decodes to https:\/\/example\.com, not/);
  assert.match((await qrVerifyProblems('/x/a.png', url, async () => ['https://www.gofundme.com/manage/x']))[0], /decodes to .*manage/);
});

test('decodeQrPng: exit 0 gives the payloads; exit 3 (no code) gives none; exit 1 (Vision error), exit 2 (unreadable) and a missing reader each throw a distinct message', async () => {
  const dark = { platform: 'darwin' };
  const ok = async (cmd, args) => { assert.equal(cmd, '/usr/bin/swift'); assert.deepEqual(args, [DECODE_SCRIPT, '/x/a.png']); return { stdout: 'https://www.gofundme.com/f/jhorchestra-20262027-season\n' }; };
  assert.deepEqual(await decodeQrPng('/x/a.png', { ...dark, run: ok }), ['https://www.gofundme.com/f/jhorchestra-20262027-season']);
  const none = async () => { const e = new Error('exit 3'); e.code = 3; throw e; };
  assert.deepEqual(await decodeQrPng('/x/a.png', { ...dark, run: none }), [], 'no QR found is an empty list, not an error');
  const vision = async () => { const e = new Error('exit 1'); e.code = 1; throw e; };
  await assert.rejects(decodeQrPng('/x/a.png', { ...dark, run: vision }), /Vision failed on a\.png \(a reader error, not a missing code\)/);
  const unreadable = async () => { const e = new Error('exit 2'); e.code = 2; throw e; };
  await assert.rejects(decodeQrPng('/x/a.png', { ...dark, run: unreadable }), /the reader could not open a\.png/);
  const missing = async () => { const e = new Error('spawn'); e.code = 'ENOENT'; throw e; };
  await assert.rejects(decodeQrPng('/x/a.png', { ...dark, run: missing }), /could not run \/usr\/bin\/swift for a\.png/);
  assert.ok(existsSync(DECODE_SCRIPT), 'the Vision reader script is in the skill folder');
});

test('decodeQrPng: needs an absolute path, and refuses on a platform without macOS Vision before it runs anything', async () => {
  let ran = 0;
  const run = async () => { ran++; return { stdout: '' }; };
  await assert.rejects(decodeQrPng('relative/a.png', { platform: 'darwin', run }), /needs an absolute path/);
  await assert.rejects(decodeQrPng('/x/a.png', { platform: 'linux', run }), /needs macOS \(Vision via \/usr\/bin\/swift\)/);
  assert.equal(ran, 0, 'no reader was started');
});

test('publishStage: only the staged PNG and HTML files move into the output folder, and a symlink target is refused before any move', async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'gfm-publish-'));
  try {
    const stage = path.join(base, 'stage');
    const out = path.join(base, 'out');
    await mkdir(stage); await mkdir(out);
    await writeFile(path.join(stage, 'a.png'), 'png');
    await writeFile(path.join(stage, 'a.html'), 'html');
    await writeFile(path.join(stage, 'notes.txt'), 'not published');
    assert.deepEqual(await publishStage(stage, out), ['a.html', 'a.png']);
    assert.deepEqual((await readdir(out)).sort(), ['a.html', 'a.png']);
    assert.deepEqual(await readdir(stage), ['notes.txt'], 'only the publishable files were moved');
    // A symlink where a file should go is refused before anything moves.
    await writeFile(path.join(stage, 'b.png'), 'png');
    await symlink(path.join(base, 'elsewhere'), path.join(out, 'b.png'));
    await assert.rejects(publishStage(stage, out), /refusing to write .*b\.png: it is a symbolic link/);
    assert.ok((await readdir(stage)).includes('b.png'), 'b.png was not moved');
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('a failed QR decode in ANY set publishes nothing: every set renders into one staging folder, and the output folder is untouched', async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'gfm-stage-'));
  const outDir = path.join(base, 'pr-out');
  try {
    await mkdir(outDir);
    const rec = recorder();
    const staged = [];
    // Fake renderers that write their real files into the staging folder they are given, then run the verify hook.
    const writeInto = async (dir, name) => { await writeFile(path.join(dir, name + '.png'), 'png'); await writeFile(path.join(dir, name + '.html'), 'html'); staged.push(name); };
    const deps = { ...rec.deps, loadCampaignFn: loadFrom(confirmed), resolveOut: async () => outDir,
      renderCoverFn: async (o) => {
        await writeInto(o.stageDir, `cover-${o.set}`);
        if (o.verify) for (const s of o.schemes) { const p = await o.verify(path.join(o.stageDir, `${s.id}.png`), s); if (p.length) throw new Error(p.join('; ')); }
        return [];
      },
      renderGivingFn: async (o) => { await writeInto(o.stageDir, 'giving'); return []; },
      decodeQrFn: async () => ['https://www.gofundme.com/f/some-other-page'] };
    // The square set decodes to the wrong link: the run must fail, with nothing in outDir and no staging folder left behind.
    await assert.rejects(runCampaign({ data: EXAMPLE }, deps), /decodes to https:\/\/www\.gofundme\.com\/f\/some-other-page/);
    assert.deepEqual(await readdir(outDir), [], 'nothing was published');
    assert.deepEqual(await readdir(base), ['pr-out'], 'the staging folder was removed');
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('a clean run publishes every set at once: all staged files reach the output folder, and the staging folder is gone', async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'gfm-publish-all-'));
  const outDir = path.join(base, 'pr-out');
  try {
    await mkdir(outDir);
    const rec = recorder();
    const deps = { ...rec.deps, loadCampaignFn: loadFrom(confirmed), resolveOut: async () => outDir,
      renderCoverFn: async (o) => {
        await writeFile(path.join(o.stageDir, `${o.set}.png`), 'png');
        if (o.set === 'cover720') {
          await writeFile(path.join(o.stageDir, 'cover720.html'), 'html');
          return [{ id: 'cover720', png: path.join(o.stageDir, 'cover720.png'), html: path.join(o.stageDir, 'cover720.html') }];
        }
        await writeFile(path.join(o.stageDir, `${o.set}.html`), 'html');
        if (o.verify) for (const s of o.schemes) await o.verify(path.join(o.stageDir, `${s.id}.png`), s);
        return [];
      },
      renderGivingFn: async (o) => { await writeFile(path.join(o.stageDir, 'giving.png'), 'png'); return []; },
      decodeQrFn: async () => ['https://www.gofundme.com/f/jhorchestra-20262027-season'] };
    const r = await runCampaign({ data: EXAMPLE }, deps);
    assert.deepEqual(r.published, ['cover720.html', 'cover720.png', 'giving.png', 'square.html', 'square.png']);
    assert.deepEqual((await readdir(outDir)).sort(), r.published);
    assert.deepEqual(await readdir(base), ['pr-out'], 'the staging folder is removed after the publish');
    assert.equal(r.results.cover[0].png, path.join(outDir, 'cover720.png'), 'the reported path is where the file now is, not the removed staging folder');
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('the SKIPPED report names the skipped square graphic (action-photo without --photos), as well as the cover720 one', async () => {
  const rec = recorder();
  const r = await runCampaign({ data: EXAMPLE }, { ...rec.deps, loadCampaignFn: loadFrom(confirmed) });
  assert.match(r.skipped.join('\n'), /JHO_GoFundMe_Cover720_action-photo_2560x1440: needs --photos/);
  assert.match(r.skipped.join('\n'), /JHO_GoFundMe_Square_action-photo_2160x2160: needs --photos/);
});

test('the checklist prints the campaign title and organizer without control characters', () => {
  const hostile = { ...validateCampaign(confirmed), title: 'Support\u001b[2J the season\u0007', organizer: 'Chad\u0000 Tindel' };
  const text = manualChecklist(hostile, copyFor(confirmed), '/repo/pr', 'c.json').join('\n');
  assert.doesNotMatch(text, /[\u0000-\u0009\u000b-\u001f\u007f]/, 'no control character (the line breaks between items are kept)');
  assert.match(text, /title "Support\[2J the season"/);
  assert.match(text, /organizer Chad Tindel/);
});

test('the checklist names the square graphics and says what the decode check covers', () => {
  const list = manualChecklist(validateCampaign(confirmed), copyFor(confirmed), '/repo/pr/20261201_GivingTuesday', 'campaign.2026-2027.json');
  const text = list.join('\n');
  assert.match(text, /JHO_GoFundMe_Square_photo-wordmark_2160x2160\.png/);
  assert.match(text, /decoded to https:\/\/www\.gofundme\.com\/f\/jhorchestra-20262027-season at render time/);
});

test('retarget: a staged path is rewritten to the output folder; an unstaged entry and a non-object entry are unchanged', () => {
  const out = retarget([{ id: 'a', png: '/o/.stage/a.png', html: '/o/.stage/a.html' }, { id: 'b', png: '/elsewhere/b.png' }, 'x'], '/o/.stage', '/o');
  assert.deepEqual(out, [{ id: 'a', png: '/o/a.png', html: '/o/a.html' }, { id: 'b', png: '/elsewhere/b.png', html: undefined }, 'x']);
  assert.deepEqual(retarget(undefined, '/s', '/o'), []);
});
