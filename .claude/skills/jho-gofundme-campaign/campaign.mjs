/**
 * jho-gofundme-campaign: the campaign data file (campaign.<season>.json) — schema, validation and the copy the graphics use.
 *
 * One file per season holds every value that changes from year to year: the season, goal, public GoFundMe link, Giving
 * Tuesday date, launch date, the photo, and the Drive folder ids. The generators in jho-instagram (make-giving.mjs and
 * make-gofundme-cover.mjs) read it through --data <file>. Without --data they use DEFAULT_CAMPAIGN, which is the 2026-2027
 * campaign (the same values as campaign.2026-2027.json, pinned by a test), so the existing outputs do not change.
 *
 * Pure except loadCampaign (one file read). No network. No GoFundMe, Drive or Asana call happens in this module.
 */
import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { givingTuesdayIso, isIso, weekdayIndex } from '../jho-concert-cycle/dates.mjs';
import { realDeepest } from '../jho-concert-cycle/safe.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

export class CampaignError extends Error {
  constructor(message) { super(message); this.name = 'CampaignError'; }
}

/** The 2026-2027 campaign, as the checked-in campaign.2026-2027.json. Generator defaults come from here. */
export const DEFAULT_CAMPAIGN = {
  version: 1,
  season: '2026-2027',
  title: 'Support the Jackson Heights Orchestra 2026-2027 Season',
  goal: 10000,
  slug: 'jhorchestra-20262027-season',
  publicUrl: 'https://www.gofundme.com/f/jhorchestra-20262027-season',
  organizer: 'Chad Tindel (account owner) for the Jackson Heights Beautification Group',
  givingTuesdayIso: '2026-12-01',
  launchIso: '2026-07-01',
  photo: {
    path: 'assets/photos/orchestra.jpg',
    credit: null,
    confirmed: false,
    note: 'Repo photo EXIF date is 2025-03-19. Confirm it shows the current ensemble and who holds the rights before rendering.',
  },
  driveFolderIds: {
    seasonParent: '1b7_vgJrHh0YXGO-YteeWQpSUpygIYeS7',
    gofundme: '1p1Jql3wU83uGIWH4vSRvdiIcZDCVgrik',
  },
};

const KEYS = ['version', 'season', 'title', 'goal', 'slug', 'publicUrl', 'organizer', 'givingTuesdayIso', 'launchIso', 'photo', 'driveFolderIds'];
const PHOTO_KEYS = ['path', 'credit', 'confirmed', 'note'];
const DRIVE_KEYS = ['seasonParent', 'gofundme'];
const GOFUNDME_HOSTS = new Set(['gofundme.com', 'www.gofundme.com']);
const EN_DASH = '–';
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/**
 * Checks the public donation link. It must be https on gofundme.com, a /f/<slug> page, and never the organizer's /manage/
 * dashboard (which is not the public page).
 * @param {string} url
 * @returns {string[]} problems (empty when the link is acceptable)
 */
export function publicUrlProblems(url) {
  let u;
  try { u = new URL(url); } catch { return [`publicUrl is not a URL: ${JSON.stringify(url)}`]; }
  const p = [];
  // The QR encodes this exact string, so it must already be the canonical form (no :443, no uppercase host, no bare ? or #).
  if (u.href !== url) p.push(`publicUrl must be canonical (${u.href}), got ${JSON.stringify(url)}`);
  if (/[?#]$/.test(url)) p.push('publicUrl must not end in a bare ? or #');
  if (u.protocol !== 'https:') p.push(`publicUrl must be https, got ${u.protocol}`);
  if (!GOFUNDME_HOSTS.has(u.hostname)) p.push(`publicUrl must be on gofundme.com, got ${u.hostname}`);
  if (u.username || u.password) p.push('publicUrl must not carry a username or password');
  if (u.port) p.push(`publicUrl must not carry a port, got ${u.port}`);
  if (u.search) p.push('publicUrl must not carry a query string (no utm or other parameters)');
  if (u.hash) p.push('publicUrl must not carry a fragment');
  if (/\/manage\//.test(u.pathname)) p.push('publicUrl is the organizer dashboard (/manage/), not the public /f/ page');
  else if (!/^\/f\/[a-z0-9-]+\/?$/.test(u.pathname)) p.push(`publicUrl path must be /f/<slug>, got ${u.pathname}`);
  return p;
}

/** The slug a public link names, taken from its pathname (/f/<slug>). Null when the path is not that shape. */
export function slugOfPublicUrl(url) {
  return /^\/f\/([a-z0-9-]+)\/?$/.exec(new URL(url).pathname)?.[1] ?? null;
}

/**
 * Every problem with a raw campaign object, in one list, so a bad file is fixed in one pass. Unknown keys are reported
 * (a typo in a key name would otherwise be silently ignored).
 * @param {unknown} raw
 * @returns {string[]}
 */
export function campaignProblems(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return ['the campaign file must be a JSON object'];
  const p = [];
  for (const k of Object.keys(raw)) if (!KEYS.includes(k)) p.push(`unknown key "${k}" (allowed: ${KEYS.join(', ')})`);
  if (raw.version !== 1) p.push('version must be 1');
  const m = /^(\d{4})-(\d{4})$/.exec(String(raw.season ?? ''));
  if (!m) p.push(`season must be YYYY-YYYY, got ${JSON.stringify(raw.season)}`);
  else if (+m[2] !== +m[1] + 1) p.push(`season must span one year (YYYY-YYYY+1), got ${raw.season}`);
  const startYear = m && +m[2] === +m[1] + 1 ? +m[1] : null;
  if (typeof raw.title !== 'string' || !raw.title.trim()) p.push('title must be a non-empty string');
  else if (raw.season && !raw.title.includes(raw.season)) p.push(`title must name the season ${raw.season}`);
  if (!Number.isInteger(raw.goal) || raw.goal <= 0) p.push(`goal must be a positive whole number of dollars, got ${JSON.stringify(raw.goal)}`);
  if (typeof raw.slug !== 'string' || !/^[a-z0-9-]+$/.test(raw.slug)) p.push(`slug must be lowercase letters, digits and hyphens, got ${JSON.stringify(raw.slug)}`);
  if (typeof raw.publicUrl !== 'string') p.push('publicUrl must be a string');
  else {
    const urlProblems = publicUrlProblems(raw.publicUrl);
    p.push(...urlProblems);
    const slugInUrl = urlProblems.length ? null : slugOfPublicUrl(raw.publicUrl);
    if (slugInUrl && raw.slug !== slugInUrl) p.push(`slug ${raw.slug} does not match the slug in publicUrl's path (${slugInUrl})`);
  }
  if (typeof raw.organizer !== 'string' || !raw.organizer.trim()) p.push('organizer must be a non-empty string');
  if (!isIso(raw.givingTuesdayIso)) p.push(`givingTuesdayIso must be a real yyyy-mm-dd date, got ${JSON.stringify(raw.givingTuesdayIso)}`);
  else if (weekdayIndex(raw.givingTuesdayIso) !== 2) p.push(`givingTuesdayIso ${raw.givingTuesdayIso} is not a Tuesday`);
  else if (startYear !== null && raw.givingTuesdayIso !== givingTuesdayIso(startYear)) {
    p.push(`givingTuesdayIso ${raw.givingTuesdayIso} is not Giving Tuesday for ${startYear} (computed: ${givingTuesdayIso(startYear)})`);
  }
  if (!isIso(raw.launchIso)) p.push(`launchIso must be a real yyyy-mm-dd date, got ${JSON.stringify(raw.launchIso)}`);
  else if (startYear !== null && raw.launchIso >= `${startYear}-08-01`) p.push(`launchIso ${raw.launchIso} must be before the season starts (Aug 1 ${startYear})`);
  else if (startYear !== null && raw.launchIso < `${startYear - 1}-08-01`) {
    p.push(`launchIso ${raw.launchIso} is more than a year before the season (not earlier than Aug 1 ${startYear - 1})`);
  }
  const ph = raw.photo;
  if (!ph || typeof ph !== 'object' || Array.isArray(ph)) p.push('photo must be an object { path, credit, confirmed, note }');
  else {
    for (const k of Object.keys(ph)) if (!PHOTO_KEYS.includes(k)) p.push(`unknown photo key "${k}"`);
    if (typeof ph.path !== 'string' || !/^assets\/photos\/[A-Za-z0-9._/-]+\.(jpe?g|png)$/i.test(ph.path) || ph.path.includes('..')) {
      p.push(`photo.path must be a file under assets/photos/ in design-system (jpg or png), got ${JSON.stringify(ph.path)}`);
    }
    if (typeof ph.confirmed !== 'boolean') p.push('photo.confirmed must be true or false');
    if (ph.credit !== null && typeof ph.credit !== 'string') p.push('photo.credit must be a string or null');
  }
  const d = raw.driveFolderIds;
  if (!d || typeof d !== 'object' || Array.isArray(d)) p.push('driveFolderIds must be an object { seasonParent, gofundme }');
  else {
    for (const k of Object.keys(d)) if (!DRIVE_KEYS.includes(k)) p.push(`unknown driveFolderIds key "${k}"`);
    for (const k of DRIVE_KEYS) if (typeof d[k] !== 'string' || !/^[A-Za-z0-9_-]{10,}$/.test(d[k])) p.push(`driveFolderIds.${k} must be a Drive folder id`);
  }
  return p;
}

/** The money text the graphics show: '$10,000'. */
export function moneyText(n) {
  return '$' + String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/**
 * Validated campaign plus derived values. Throws CampaignError listing every problem.
 * @param {unknown} raw
 * @returns {object} the campaign, with startYear, the Giving Tuesday day text, and the copy fields
 */
export function validateCampaign(raw) {
  const problems = campaignProblems(raw);
  if (problems.length) throw new CampaignError(`campaign file is not valid:\n${problems.map((x) => `  - ${x}`).join('\n')}`);
  return { ...raw, startYear: +raw.season.slice(0, 4) };
}

/** Reads and validates a campaign file. The path is used as given (the driver and CLIs resolve and confine it). */
export async function loadCampaign(file) {
  // Confined to the repo, through symlinks. Errors name the file by basename only: the path and the file's content are never echoed.
  const real = await realDeepest(path.resolve(file));
  const rel = path.relative(await realpath(REPO), real);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new CampaignError(`--data ${path.basename(file)} must be inside the repo`);
  let text;
  try { text = await readFile(real, 'utf8'); } catch (e) { throw new CampaignError(`cannot read ${path.basename(file)} (${e.code ?? 'read error'})`); }
  let raw;
  try { raw = JSON.parse(text); } catch { throw new CampaignError(`${path.basename(file)} is not valid JSON`); }
  return validateCampaign(raw);
}

/**
 * The text the graphics show, from a validated campaign. The en dash (U+2013) is used in the season on the graphics, as in
 * the brand copy ('2026–2027'). The Giving Tuesday day text is written out ('Tuesday, December 1, 2026').
 * @param {object} c a validated campaign (validateCampaign or loadCampaign)
 */
export function copyFor(c) {
  const season = c.season.replace('-', EN_DASH);
  const [y, mo, d] = c.givingTuesdayIso.split('-').map(Number);
  const date = `${MONTHS[mo - 1]} ${d}, ${y}`;
  return {
    url: c.publicUrl,
    season,
    goal: moneyText(c.goal),
    givingIso: c.givingTuesdayIso,
    compact: c.givingTuesdayIso.replaceAll('-', ''),
    givingDate: date,
    givingDay: `Tuesday, ${date}`,
    headline: `Support the ${season} season`,
    headlineLines: ['Support the', `${season} season`],
    photo: c.photo.path,
  };
}

/** The copy for the 2026-2027 campaign: what the generators use when no --data file is given. */
export const DEFAULT_COPY = copyFor(validateCampaign(DEFAULT_CAMPAIGN));
