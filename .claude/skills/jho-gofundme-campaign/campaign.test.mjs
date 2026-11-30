/**
 * Tests for campaign.mjs: the campaign data file schema, the copy the graphics show, and the pin between the checked-in
 * 2026-2027 example, DEFAULT_CAMPAIGN and the generators' default constants. No network, no rendering.
 * Run: node --test .claude/skills/jho-gofundme-campaign/campaign.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  campaignProblems, copyFor, DEFAULT_CAMPAIGN, DEFAULT_COPY, loadCampaign, moneyText, publicUrlProblems, validateCampaign, CampaignError,
} from './campaign.mjs';
import { checkGiveUrl, GIVE_URL, GIVING_DAY, GOAL, ISO } from '../jho-instagram/make-giving.mjs';
import { HEADLINE, HEADLINE_LINES, PHOTO } from '../jho-instagram/make-gofundme-cover.mjs';

const EXAMPLE = new URL('./campaign.2026-2027.json', import.meta.url).pathname;
const PR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../pr');
const example = JSON.parse(readFileSync(EXAMPLE, 'utf8'));

/** A valid 2027-2028 campaign, for the "next year" tests. Only the values differ from 2026-2027. */
const NEXT = {
  ...structuredClone(example),
  season: '2027-2028',
  title: 'Support the Jackson Heights Orchestra 2027-2028 Season',
  goal: 25000,
  slug: 'jhorchestra-20272028-season',
  publicUrl: 'https://www.gofundme.com/f/jhorchestra-20272028-season',
  givingTuesdayIso: '2027-11-30',
  launchIso: '2027-07-01',
  driveFolderIds: { seasonParent: 'NEXTSEASONPARENT01', gofundme: 'NEXTGOFUNDMEFOLDER01' },
};

test('the checked-in 2026-2027 example is exactly DEFAULT_CAMPAIGN (the generators default to it)', () => {
  assert.deepEqual(example, DEFAULT_CAMPAIGN);
  assert.equal(campaignProblems(example).length, 0, campaignProblems(example).join('; '));
});

test('the generator constants equal the default copy, so a run with no --data reproduces the 2026-2027 graphics', () => {
  assert.equal(ISO, DEFAULT_COPY.givingIso);
  assert.equal(GIVING_DAY, DEFAULT_COPY.givingDay);
  assert.equal(GOAL, DEFAULT_COPY.goal);
  assert.equal(GIVE_URL, DEFAULT_COPY.url);
  assert.equal(HEADLINE, DEFAULT_COPY.headline);
  assert.deepEqual(HEADLINE_LINES, DEFAULT_COPY.headlineLines);
  assert.equal(PHOTO, DEFAULT_COPY.photo);
  assert.equal(DEFAULT_COPY.season, '2026–2027');
});

test('Giving Tuesday is computed: the 2026-2027 example is 2026-12-01, and a date for another Tuesday is refused', () => {
  assert.equal(validateCampaign(example).givingTuesdayIso, '2026-12-01');
  const wrong = { ...example, givingTuesdayIso: '2026-11-24' };
  assert.match(campaignProblems(wrong).join('\n'), /givingTuesdayIso 2026-11-24 is not Giving Tuesday for 2026 \(computed: 2026-12-01\)/);
  const notTuesday = { ...example, givingTuesdayIso: '2026-12-02' };
  assert.match(campaignProblems(notTuesday).join('\n'), /2026-12-02 is not a Tuesday/);
});

test('the public link must be https on gofundme.com, an /f/ page, and never the /manage/ dashboard', () => {
  assert.deepEqual(publicUrlProblems('https://www.gofundme.com/f/jhorchestra-20262027-season'), []);
  assert.deepEqual(publicUrlProblems('https://gofundme.com/f/jhorchestra-20262027-season/'), []);
  assert.match(publicUrlProblems('https://www.gofundme.com/manage/jhorchestra-20262027-season').join(), /organizer dashboard/);
  assert.match(publicUrlProblems('http://www.gofundme.com/f/x').join(), /must be https/);
  assert.match(publicUrlProblems('https://example.org/f/x').join(), /must be on gofundme.com/);
  assert.match(publicUrlProblems('https://www.gofundme.com/jhorchestra').join(), /path must be \/f\/<slug>/);
  assert.match(publicUrlProblems('not a url').join(), /not a URL/);
  // The graphics check (make-giving.mjs) and the file check must agree on the same inputs. Otherwise one would pass what the other refuses.
  for (const u of ['https://www.gofundme.com/f/jhorchestra-20262027-season', 'https://www.gofundme.com/manage/x']) {
    const dataOk = publicUrlProblems(u).length === 0;
    let graphicsOk = true;
    try { checkGiveUrl(u); } catch { graphicsOk = false; }
    assert.equal(dataOk, graphicsOk, `agree on ${u}`);
  }
});

test('the slug in the file must be the slug in the public link', () => {
  const bad = { ...example, slug: 'jhorchestra-2027' };
  assert.match(campaignProblems(bad).join('\n'), /slug jhorchestra-2027 does not match the slug in publicUrl/);
});

test('the season is YYYY-YYYY spanning one year, and the title names it', () => {
  assert.match(campaignProblems({ ...example, season: '2026-27' }).join('\n'), /season must be YYYY-YYYY/);
  assert.match(campaignProblems({ ...example, season: '2026-2028' }).join('\n'), /must span one year/);
  assert.match(campaignProblems({ ...example, title: 'Support the orchestra' }).join('\n'), /title must name the season 2026-2027/);
});

test('the goal is a positive whole number of dollars (not a string, not a fraction)', () => {
  for (const goal of [0, -5, 10000.5, '10000', null]) {
    assert.match(campaignProblems({ ...example, goal }).join('\n'), /goal must be a positive whole number/, String(goal));
  }
  assert.deepEqual(campaignProblems({ ...example, goal: 1 }), []);
});

test('the launch is before the season starts (Aug 1), so the campaign is live for the whole season', () => {
  assert.match(campaignProblems({ ...example, launchIso: '2026-08-01' }).join('\n'), /must be before the season starts/);
  assert.match(campaignProblems({ ...example, launchIso: '2026-02-30' }).join('\n'), /launchIso must be a real/);
});

test('an unknown key (a typo) is refused, not silently ignored', () => {
  assert.match(campaignProblems({ ...example, goalAmount: 5 }).join('\n'), /unknown key "goalAmount"/);
  assert.match(campaignProblems({ ...example, photo: { ...example.photo, creditt: 'x' } }).join('\n'), /unknown photo key "creditt"/);
});

test('the photo must be a file under design-system assets/photos, with a confirmed flag', () => {
  for (const p of ['/etc/passwd', 'assets/photos/../../secret.jpg', 'assets/other/orchestra.jpg', 'assets/photos/orchestra.gif']) {
    assert.match(campaignProblems({ ...example, photo: { ...example.photo, path: p } }).join('\n'), /photo.path must be a file under assets\/photos/, p);
  }
  assert.match(campaignProblems({ ...example, photo: { ...example.photo, confirmed: 'yes' } }).join('\n'), /photo.confirmed must be true or false/);
});

test('driveFolderIds must be Drive ids, with no other keys', () => {
  assert.match(campaignProblems({ ...example, driveFolderIds: { seasonParent: 'x', gofundme: 'y' } }).join('\n'), /driveFolderIds.seasonParent must be a Drive folder id/);
  assert.match(campaignProblems({ ...example, driveFolderIds: { ...example.driveFolderIds, extra: 'abcdefghijk' } }).join('\n'), /unknown driveFolderIds key "extra"/);
});

test('every problem is reported in one pass, and validateCampaign throws a CampaignError listing them', () => {
  const bad = { ...example, goal: 0, season: '2026-27', photo: { ...example.photo, confirmed: 'x' } };
  assert.throws(() => validateCampaign(bad), (e) => e instanceof CampaignError
    && /goal must be/.test(e.message) && /season must be YYYY-YYYY/.test(e.message) && /photo.confirmed/.test(e.message));
});

test('the next season is a valid campaign with its own copy: 2027-2028, $25,000, Nov 30 2027 Giving Tuesday', () => {
  const c = validateCampaign(NEXT);
  assert.equal(c.startYear, 2027);
  const copy = copyFor(c);
  assert.equal(copy.season, '2027–2028');
  assert.equal(copy.goal, '$25,000');
  assert.equal(copy.givingIso, '2027-11-30');
  assert.equal(copy.givingDay, 'Tuesday, November 30, 2027');
  assert.equal(copy.givingDate, 'November 30, 2027');
  assert.equal(copy.compact, '20271130');
  assert.equal(copy.headline, 'Support the 2027–2028 season');
  assert.deepEqual(copy.headlineLines, ['Support the', '2027–2028 season']);
});

test('moneyText groups thousands with commas', () => {
  assert.equal(moneyText(10000), '$10,000');
  assert.equal(moneyText(1234567), '$1,234,567');
  assert.equal(moneyText(999), '$999');
});

/** A throwaway folder inside pr/ (gitignored). loadCampaign only reads files inside the repo, so tests cannot use os.tmpdir(). */
async function inRepoDir() {
  await mkdir(PR, { recursive: true });
  return mkdtemp(path.join(PR, 'gfm-campaign-test-'));
}

test('loadCampaign reads and validates a file inside the repo, and reports a missing file by basename only', async () => {
  const c = await loadCampaign(EXAMPLE);
  assert.equal(c.season, '2026-2027');
  const dir = await inRepoDir();
  try {
    const ok = path.join(dir, 'next.json');
    await writeFile(ok, JSON.stringify(NEXT));
    assert.equal((await loadCampaign(ok)).goal, 25000);
    await assert.rejects(loadCampaign(path.join(dir, 'missing.json')), (e) => e.message === 'cannot read missing.json (ENOENT)');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('loadCampaign: a file outside the repo is refused, and a symlink inside the repo that points outside is refused too', async () => {
  const outside = await mkdtemp(path.join(os.tmpdir(), 'gfm-outside-'));
  const dir = await inRepoDir();
  try {
    const f = path.join(outside, 'camp.json');
    await writeFile(f, JSON.stringify(NEXT));
    await assert.rejects(loadCampaign(f), /--data camp.json must be inside the repo/);
    const link = path.join(dir, 'link.json');
    await symlink(f, link);
    await assert.rejects(loadCampaign(link), /--data link.json must be inside the repo/);
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test('loadCampaign: invalid JSON gets a fixed message that never echoes the file content or the path', async () => {
  const dir = await inRepoDir();
  try {
    const bad = path.join(dir, 'bad.json');
    await writeFile(bad, '{ "goal": "TOPSECRET-VALUE" ');
    const err = await loadCampaign(bad).then(() => null, (e) => e);
    assert.equal(err.message, 'bad.json is not valid JSON');
    assert.doesNotMatch(err.message, /TOPSECRET|pr\/|\/Users\//);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('publicUrl: a utm query, a fragment, a userinfo, or a port are each refused (the link must be the bare /f/ page)', () => {
  const base = 'https://www.gofundme.com/f/jhorchestra-20262027-season';
  assert.match(publicUrlProblems(`${base}?utm_source=mailchimp`).join(), /must not carry a query string/);
  assert.match(publicUrlProblems(`${base}#donate`).join(), /must not carry a fragment/);
  assert.match(publicUrlProblems('https://user@www.gofundme.com/f/jhorchestra-20262027-season').join(), /must not carry a username or password/);
  assert.match(publicUrlProblems('https://user:pw@www.gofundme.com/f/jhorchestra-20262027-season').join(), /username or password/);
  assert.match(publicUrlProblems('https://www.gofundme.com:8443/f/jhorchestra-20262027-season').join(), /must not carry a port, got 8443/);
  assert.deepEqual(publicUrlProblems(base), []);
});

test('the slug is derived from the URL pathname and compared with the file slug', () => {
  // A utm query is refused on its own; the slug check runs only on an otherwise valid link.
  const withUtm = { ...example, publicUrl: `${example.publicUrl}?utm_source=x` };
  assert.match(campaignProblems(withUtm).join('\n'), /must not carry a query string/);
  assert.doesNotMatch(campaignProblems(withUtm).join('\n'), /does not match the slug/);
  const other = { ...example, slug: 'jhorchestra-20262027-other', publicUrl: 'https://www.gofundme.com/f/jhorchestra-20262027-season' };
  assert.match(campaignProblems(other).join('\n'), /slug jhorchestra-20262027-other does not match the slug in publicUrl's path \(jhorchestra-20262027-season\)/);
});

test('launchIso has a lower bound: not earlier than Aug 1 of the year before the season', () => {
  assert.deepEqual(campaignProblems({ ...example, launchIso: '2025-08-01' }), []);
  assert.match(campaignProblems({ ...example, launchIso: '2025-07-31' }).join('\n'), /more than a year before the season \(not earlier than Aug 1 2025\)/);
});

test('the generators take the campaign copy: a 2027-2028 run shows its own season, goal and date, and no 2026 text', async () => {
  const { buildGiving, defaultGivingOut } = await import('../jho-instagram/make-giving.mjs');
  const { buildGofundmeCover, buildCover720, COVER720_VARIANTS, SCHEMES } = await import('../jho-instagram/make-gofundme-cover.mjs');
  const next = copyFor(validateCampaign(NEXT));
  const giving = buildGiving('../design-system', next.url, next);
  for (const g of giving) {
    assert.ok(g.html.includes('2027–2028'), `${g.key} has the 2027-2028 season`);
    assert.ok(g.html.includes('$25,000'), `${g.key} has the goal`);
    assert.doesNotMatch(g.html, /2026/, `${g.key} has no 2026 text`);
  }
  assert.ok(giving[0].html.includes('Tuesday, November 30, 2027'), 'the Giving Tuesday day is the 2027 date');
  // The logo replaces the square-B kicker, so the date stands alone under it. With the logo off, the kicker is back.
  assert.ok(giving[1].html.includes('November 30, 2027'), 'the square-B date line is the 2027 date');
  const givingOff = buildGiving('../design-system', next.url, next, { logo: false });
  assert.ok(givingOff[1].html.includes('Giving Tuesday · November 30, 2027'), 'with the logo off, the square-B kicker is the 2027 date');
  // The cover uses HTML-escaped text (the en dash is &#8211;), so check the escaped form.
  const covers = [
    ...buildGofundmeCover('../design-system', SCHEMES, next),
    ...buildCover720('../design-system', COVER720_VARIANTS, { church: 'data:image/jpeg;base64,AA' }, next),
  ];
  for (const c of covers) {
    assert.ok(c.html.includes('2027&#8211;2028'), `${c.id} has the 2027-2028 season`);
    // The two cover720 photo layouts carry the headline only (no goal line), by design. Every other graphic has the goal.
    if (!['photo-wordmark', 'action-photo'].includes(c.id)) assert.ok(c.html.includes('$25,000'), `${c.id} has the goal`);
    assert.doesNotMatch(c.html, /2026/, `${c.id} has no 2026 text`);
  }
  assert.equal(path.basename(defaultGivingOut(next)), '20271130_GivingTuesday');
  assert.equal(path.basename(defaultGivingOut(copyFor(validateCampaign(example)))), '20261201_GivingTuesday');
});
