/**
 * Tests for gate.mjs, the gates every published graphic passes. Real files in a throwaway folder under the OS temp dir; the QR
 * decode and the photo folder are injected. Nothing is sent.
 * Run: node --test .claude/skills/jho-gofundme-campaign/gate.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { campaignFileGateProblems } from '../jho-instagram/make-gofundme-cover.mjs';
import { CampaignError, loadCampaign, publicUrlProblems, validateCampaign, DEFAULT_CAMPAIGN } from './campaign.mjs';
import {
  campaignPhotoProblems, photoConfirmProblems, printable, qrVerifyBytes, readRegularFileNoFollow,
} from './gate.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLE = path.join(HERE, 'campaign.2026-2027.json');
const PUBLIC = 'https://www.gofundme.com/f/jhorchestra-20262027-season';

test('publicUrlProblems: the public link must already be canonical; :443, an uppercase host and a bare ? or # are refused', async () => {
  assert.deepEqual(publicUrlProblems(PUBLIC), []);
  assert.match(publicUrlProblems('https://www.gofundme.com:443/f/jhorchestra-20262027-season').join(), /must be canonical \(https:\/\/www\.gofundme\.com\/f\/jhorchestra-20262027-season\)/);
  assert.match(publicUrlProblems('https://WWW.gofundme.com/f/jhorchestra-20262027-season').join(), /must be canonical/);
  assert.match(publicUrlProblems(`${PUBLIC}?`).join(), /must not end in a bare \? or #/);
  assert.match(publicUrlProblems(`${PUBLIC}#`).join(), /must not end in a bare \? or #/);
  // A non-canonical link cannot reach a campaign file either: validation names the problem.
  const bad = { ...DEFAULT_CAMPAIGN, publicUrl: 'https://www.gofundme.com:443/f/jhorchestra-20262027-season' };
  assert.throws(() => validateCampaign(bad), /publicUrl must be canonical/);
  await loadCampaign(EXAMPLE); // the example file loads through the same validation (it would throw otherwise)
});

test('photoConfirmProblems: an unconfirmed photo is refused unless allowed explicitly; a confirmed one passes', () => {
  const unconfirmed = validateCampaign(DEFAULT_CAMPAIGN);
  assert.match(photoConfirmProblems(unconfirmed).join(), /photo\.confirmed is false.*--allow-unconfirmed-photo/);
  assert.deepEqual(photoConfirmProblems(unconfirmed, { allow: true }), []);
  const confirmed = { ...unconfirmed, photo: { ...unconfirmed.photo, confirmed: true } };
  assert.deepEqual(photoConfirmProblems(confirmed), []);
});

test('the cover CLI file gate: the photo must be confirmed (every set but action); the action set does not use the campaign photo', async () => {
  const unconfirmed = validateCampaign(DEFAULT_CAMPAIGN);
  assert.match((await campaignFileGateProblems(unconfirmed, 'square')).join(), /photo\.confirmed is false/);
  assert.match((await campaignFileGateProblems(unconfirmed, 'scheme')).join(), /photo\.confirmed is false/);
  assert.deepEqual(await campaignFileGateProblems(unconfirmed, 'square', { allowUnconfirmedPhoto: true }), []);
  assert.deepEqual(await campaignFileGateProblems(unconfirmed, 'action'), []);
});

test('campaignPhotoProblems: a symlink in assets/photos is refused by lstat, and a real path that leaves the folder is refused', async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'gate-photo-'));
  try {
    const ds = path.join(base, 'ds');
    await mkdir(path.join(ds, 'assets', 'photos'), { recursive: true });
    const outside = path.join(base, 'outside.jpg');
    await writeFile(outside, Buffer.from([0xff, 0xd8, 0xff]));
    await symlink(outside, path.join(ds, 'assets', 'photos', 'link.jpg'));
    assert.match((await campaignPhotoProblems('assets/photos/link.jpg', { dsRoot: ds })).join(), /is a symbolic link: refused/);
    await writeFile(path.join(ds, 'assets', 'photos', 'real.jpg'), Buffer.from([0xff, 0xd8, 0xff]));
    assert.deepEqual(await campaignPhotoProblems('assets/photos/real.jpg', { dsRoot: ds }), []);
    assert.match((await campaignPhotoProblems('assets/photos/missing.jpg', { dsRoot: ds })).join(), /is missing/);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('readRegularFileNoFollow: reads a regular file; a symlink is refused at open time with its target not read; an oversize file is refused', async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'gate-nofollow-'));
  try {
    const real = path.join(base, 'a.png');
    await writeFile(real, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]));
    assert.deepEqual([...(await readRegularFileNoFollow(real, 1000))], [0x89, 0x50, 0x4e, 0x47, 1]);
    const link = path.join(base, 'link.png');
    await symlink(real, link);
    await assert.rejects(readRegularFileNoFollow(link, 1000), /link\.png is a symbolic link: refused/);
    await assert.rejects(readRegularFileNoFollow(real, 2), /a\.png is 5 bytes, over the 2-byte limit/);
    await assert.rejects(readRegularFileNoFollow(base, 1000), /is not a regular file|cannot be opened/);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('qrVerifyBytes: the bytes are decoded from a private copy and the check names the file; a link other than the public one fails', async () => {
  const seen = [];
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  const ok = await qrVerifyBytes('JHO_GoFundMe_Square_type-only_2160x2160.png', bytes, PUBLIC, async (p) => { seen.push(p); return [PUBLIC]; });
  assert.deepEqual(ok, []);
  assert.ok(path.isAbsolute(seen[0]), 'the reader gets an absolute path');
  assert.equal(path.basename(seen[0]), 'JHO_GoFundMe_Square_type-only_2160x2160.png');
  const bad = await qrVerifyBytes('x.png', bytes, PUBLIC, async () => ['https://www.gofundme.com/f/other']);
  assert.match(bad.join(), /x\.png decodes to https:\/\/www\.gofundme\.com\/f\/other, not/);
  await assert.rejects(readdir(path.dirname(seen[0])), /ENOENT/, 'the private copy is removed');
});

test('printable: control characters (C0, C1, DEL) are removed; ordinary text, accents and line breaks are kept', () => {
  assert.equal(printable('Support\u001b[2J the\u0007 season'), 'Support[2J the season');
  assert.equal(printable('Chad\u0000 Tindel\u009b'), 'Chad Tindel');
  assert.equal(printable('Café — 2026–2027'), 'Café — 2026–2027');
  assert.equal(printable(42), '42');
});

test('CampaignError is the error class the gate throws for operator-facing failures', () => {
  assert.ok(new CampaignError('x') instanceof Error);
});

test('qrVerifyBytes: the private copy still exists while a slow decoder reads it (no cleanup mid-decode)', async () => {
  const { access } = await import('node:fs/promises');
  const slow = async (p) => { await new Promise((r) => setTimeout(r, 30)); await access(p); return [PUBLIC]; };
  assert.deepEqual(await qrVerifyBytes('x.png', Buffer.from([1, 2, 3]), PUBLIC, slow), []);
});
