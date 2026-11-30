/**
 * Safety tests for make-giving.mjs: the QR link rules (userinfo, port, query, fragment), parity with the campaign file's
 * publicUrl rules, and the write path (temp folder then move; a pre-planted symlink is refused; a failed run keeps the
 * earlier output). Injected renderer, real files only inside a throwaway folder under pr/ (gitignored).
 * Run: node --test .claude/skills/jho-instagram/make-giving-safety.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkGiveUrl, renderGiving, GIVE_URL } from './make-giving.mjs';
import { publicUrlProblems } from '../jho-gofundme-campaign/campaign.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PR = path.join(REPO, 'pr');

/** A fake renderer: writes the PNG it is asked for and reports the right size. Counts its calls. */
function fakeRender(counter, { failOn = -1 } = {}) {
  return async (opts) => {
    if (counter.n === failOn) { counter.n++; throw new Error('simulated render failure'); }
    counter.n++;
    await writeFile(opts.png, `png-${counter.n}`);
    return { png: { width: opts.width, height: opts.height }, hosts: [], warnings: [] };
  };
}

async function workDir() {
  await mkdir(PR, { recursive: true });
  return mkdtemp(path.join(PR, 'giving-safety-'));
}

test('checkGiveUrl refuses userinfo, a port, a utm query and a fragment; the bare public link passes', () => {
  assert.equal(checkGiveUrl(GIVE_URL), GIVE_URL);
  assert.throws(() => checkGiveUrl(`${GIVE_URL}?utm_source=instagram`), /must not carry a query string/);
  assert.throws(() => checkGiveUrl(`${GIVE_URL}#qr`), /must not carry a fragment/);
  assert.throws(() => checkGiveUrl('https://user:pw@www.gofundme.com/f/jhorchestra-20262027-season'), /username or password/);
  assert.throws(() => checkGiveUrl('https://www.gofundme.com:444/f/jhorchestra-20262027-season'), /must not carry a port, got 444/);
});

test('checkGiveUrl and the campaign file agree on every case (one rule, two entry points)', () => {
  // The campaign file also requires the /f/<slug> path shape. checkGiveUrl has never required it (it refuses /manage/ only),
  // so that one case is left out of the parity list on purpose; it is covered by campaign.test.mjs.
  const cases = [
    GIVE_URL,
    `${GIVE_URL}?utm_medium=qr`,
    `${GIVE_URL}#x`,
    'https://a:b@www.gofundme.com/f/jhorchestra-20262027-season',
    'https://www.gofundme.com:443/f/jhorchestra-20262027-season',
    'http://www.gofundme.com/f/jhorchestra-20262027-season',
    'https://example.org/f/jhorchestra-20262027-season',
    'https://www.gofundme.com/manage/jhorchestra-20262027-season',
  ];
  for (const u of cases) {
    let graphicsOk = true;
    try { checkGiveUrl(u); } catch { graphicsOk = false; }
    assert.equal(graphicsOk, publicUrlProblems(u).length === 0, `agree on ${u}`);
  }
});

test('renderGiving refuses a symlink pre-planted at a final output path, before any render, and never writes through it', async () => {
  const dir = await workDir();
  const outside = await mkdtemp(path.join(os.tmpdir(), 'giving-target-'));
  try {
    const target = path.join(outside, 'victim.txt');
    await writeFile(target, 'ORIGINAL');
    await symlink(target, path.join(dir, 'JHO_2026-12-01_GivingTuesday-A_1x1.png'));
    const counter = { n: 0 };
    await assert.rejects(renderGiving({ outDir: dir, render: fakeRender(counter) }), /refusing to write .*symbolic link/);
    assert.equal(counter.n, 0, 'no render ran');
    assert.equal(await readFile(target, 'utf8'), 'ORIGINAL', 'the symlink target was not written');
    assert.deepEqual((await readdir(dir)).filter((x) => x.startsWith('.gfm-giving-')), [], 'no temp folder left behind');
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test('a failed run leaves the earlier output intact, and removes its own temp folder', async () => {
  const dir = await workDir();
  try {
    await renderGiving({ outDir: dir, render: fakeRender({ n: 0 }) });
    const before = Object.fromEntries(await Promise.all((await readdir(dir)).sort().map(async (f) => [f, await readFile(path.join(dir, f), 'utf8')])));
    assert.equal(Object.keys(before).length, 8);
    // The third graphic fails on the second run. The first run's eight files must still be there, unchanged.
    await assert.rejects(renderGiving({ outDir: dir, render: fakeRender({ n: 0 }, { failOn: 2 }) }), /simulated render failure/);
    const after = Object.fromEntries(await Promise.all((await readdir(dir)).sort().map(async (f) => [f, await readFile(path.join(dir, f), 'utf8')])));
    assert.deepEqual(after, before, 'earlier output is unchanged, and nothing from the failed run was moved in');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a successful run moves all eight files into place and leaves no temp folder', async () => {
  const dir = await workDir();
  try {
    await renderGiving({ outDir: dir, render: fakeRender({ n: 0 }) });
    const names = (await readdir(dir)).sort();
    assert.equal(names.length, 8);
    assert.ok(names.every((n) => !n.startsWith('.gfm-giving-')));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
