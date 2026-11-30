#!/usr/bin/env node
/**
 * jho-gofundme-campaign — the yearly driver. Validates the campaign data file, then either prints the dry-run plan (--dry-run)
 * or renders the cover720 set and the Giving Tuesday graphics through jho-instagram, and prints the manual steps checklist.
 *
 *   node .claude/skills/jho-gofundme-campaign/make-campaign.mjs --data <campaign.<season>.json> --dry-run
 *   node .claude/skills/jho-gofundme-campaign/make-campaign.mjs --data <campaign.<season>.json> [--photos <dir>] [--out <dir>]
 *   --photos <dir>  a folder OUTSIDE the repo holding church.jpg, for the cover720 action-photo variant. Without it that
 *                   variant is skipped and the report says so.
 *   --allow-unconfirmed-photo  renders even though photo.confirmed is false. Use only after the user has confirmed the photo.
 *
 * Refuses before rendering: an invalid campaign file, a missing photo file, or an unconfirmed photo (unless allowed). Nothing
 * leaves this machine: no GoFundMe, Drive, Asana or Squarespace call is made here. Output goes to pr/ (gitignored).
 */
import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CampaignError, copyFor, loadCampaign } from './campaign.mjs';
import { COVER720_VARIANTS, graphicName, readPhotos, renderGofundmeCover } from '../jho-instagram/make-gofundme-cover.mjs';
import { defaultGivingOut, renderGiving, resolveGivingOutDir } from '../jho-instagram/make-giving.mjs';

const SKILL_DIR = path.dirname(fileURLToPath(import.meta.url));
const DS_ROOT = path.resolve(SKILL_DIR, '../../../design-system');

/** Parses the driver's flags. Unknown flags throw, so a typo never runs a different job. */
export function parseCampaignArgs(argv) {
  const o = { dryRun: false, allowUnconfirmedPhoto: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') { o.dryRun = true; continue; }
    if (a === '--allow-unconfirmed-photo') { o.allowUnconfirmedPhoto = true; continue; }
    if (!['--data', '--photos', '--out'].includes(a)) {
      throw new Error(`make-campaign: unknown argument ${a} (only --data, --dry-run, --photos, --out, --allow-unconfirmed-photo)`);
    }
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) throw new Error(`make-campaign: ${a} needs a value`);
    o[a.slice(2)] = v;
    i++;
  }
  if (!o.data) throw new Error('make-campaign: --data <campaign file> is required');
  return o;
}

/**
 * Problems with the photo file, before anything renders. The entry itself is checked with lstat, so a symlink is refused
 * rather than followed. The real path (through any folder symlink) must still sit inside design-system/assets/photos.
 * @returns {Promise<string[]>} problems (empty when the photo is a regular file inside that folder)
 */
export async function photoProblems(relPath, { dsRoot = DS_ROOT, lstatFn = lstat, realpathFn = realpath } = {}) {
  const p = path.join(dsRoot, relPath);
  let st;
  try {
    st = await lstatFn(p);
  } catch (e) {
    return [`photo ${relPath} is missing in design-system (${e.code ?? 'error'})`];
  }
  if (st.isSymbolicLink()) return [`photo ${relPath} is a symbolic link: refused (the photo must be a regular file)`];
  if (!st.isFile()) return [`photo ${relPath} in design-system is not a regular file`];
  const root = path.join(await realpathFn(dsRoot), 'assets', 'photos');
  const real = await realpathFn(p);
  const rel = path.relative(root, real);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return [`photo ${relPath} resolves outside design-system/assets/photos: refused`];
  return [];
}

/**
 * The graphics this run produces, by name. The cover720 action-photo variant is listed as skipped when no --photos folder is given.
 * @returns {{cover: Array<{id: string, name: string, skipped?: string}>, giving: string[]}}
 */
export function plannedGraphics(copy, { hasPhotos }) {
  const cover = COVER720_VARIANTS.map((v) => {
    const name = graphicName(v.id, 'cover720');
    return v.photo === 'church' && !hasPhotos
      ? { id: v.id, name, skipped: 'needs --photos <dir> with church.jpg' }
      : { id: v.id, name };
  });
  const giving = ['A', 'B'].flatMap((v) => ['1x1', '9x16'].map((r) => `JHO_${copy.givingIso}_GivingTuesday-${v}_${r}`));
  return { cover, giving };
}

/**
 * The manual steps that remain after rendering. Printed, never executed: GoFundMe has no API, and Drive, Squarespace and the
 * social and email tools are operated by people with the accounts.
 * @returns {string[]}
 */
export function manualChecklist(campaign, copy, outDir, dataPath) {
  return [
    `1. Create the campaign by hand in GoFundMe (A021, JHBG liaison) if not done: title "${campaign.title}", goal ${copy.goal}, organizer ${campaign.organizer}. Confirm the public link is ${copy.url} (the /f/ page, not /manage/). If it differs, fix the campaign file first and re-run.`,
    `2. Decode the QR on each Giving Tuesday PNG in ${outDir} (macOS Vision, see SKILL.md) and confirm it reads ${copy.url}.`,
    `3. Simulate the 720x405 slot: sips -z 405 720 on the cover720 PNG, then view it. The headline and goal must still read.`,
    `4. Upload the cover (${graphicName('photo-wordmark', 'cover720')}.png) to the GoFundMe cover slot, and up to 5 extras at 16:9 (the other cover720 variants, and the colour-scheme or action sets). The Giving Tuesday squares and stories are not 16:9 and are not GoFundMe extras (A023).`,
    `5. Upload the finalized set to Drive (A024): node .claude/skills/jho-gofundme-campaign/upload-drive.mjs --data ${dataPath} (dry run), then add --execute.`,
    '6. Archive last year\'s campaign (close or leave open) before launch (A025).',
    `7. Update the donate page at launch (A026): Hugo content/en/donate.md (widget https://www.gofundme.com/f/${campaign.slug}/widget/large plus the fallback link) and the live Squarespace donate page (Not Linked, Code block; skill jho-squarespace).`,
    '8. Launch posts on Instagram, Facebook and X (A027), the Mailchimp launch email (A028), and the amplify email the day after (A029). Use the public link only.',
    '9. Giving Tuesday push (A012): posts and email, using the Giving Tuesday graphics.',
  ];
}

/**
 * The whole driver. Every dependency is injectable so tests run with no files written and no renderer started.
 * @returns {Promise<{mode: 'dry-run'|'rendered', copy: object, outDir: string, graphics: object, skipped: string[], results?: object, checklist: string[]}>}
 */
export async function runCampaign(o, deps = {}) {
  const { loadCampaignFn = loadCampaign, lstatFn = lstat, realpathFn = realpath, renderGivingFn = renderGiving,
    renderCoverFn = renderGofundmeCover, readPhotosFn = readPhotos, resolveOut = resolveGivingOutDir, dsRoot = DS_ROOT } = deps;
  const campaign = await loadCampaignFn(o.data);
  const copy = copyFor(campaign);
  const problems = await photoProblems(campaign.photo.path, { dsRoot, lstatFn, realpathFn });
  if (!campaign.photo.confirmed && !o.allowUnconfirmedPhoto) {
    problems.push('photo.confirmed is false: confirm the photo shows the current ensemble and who holds the rights, then set it to true (or pass --allow-unconfirmed-photo)');
  }
  const outDir = await resolveOut(o.out, defaultGivingOut(copy));
  const graphics = plannedGraphics(copy, { hasPhotos: o.photos !== undefined });
  const skipped = graphics.cover.filter((g) => g.skipped).map((g) => `${g.name}: ${g.skipped}`);
  if (problems.length && !o.dryRun) throw new CampaignError(`make-campaign refused to render:\n${problems.map((x) => `  - ${x}`).join('\n')}`);
  const checklist = manualChecklist(campaign, copy, outDir, o.data);
  if (o.dryRun) return { mode: 'dry-run', copy, outDir, graphics, skipped, problems, checklist };
  const photos = o.photos === undefined ? undefined : await readPhotosFn(path.resolve(o.photos), ['church']);
  const cover = await renderCoverFn({
    outDir, set: 'cover720', copy, photos,
    schemes: COVER720_VARIANTS.filter((v) => v.photo !== 'church' || photos),
  });
  const giving = await renderGivingFn({ outDir, copy, url: copy.url });
  return { mode: 'rendered', copy, outDir, graphics, skipped, problems, results: { cover, giving }, checklist };
}

async function cli(argv) {
  const o = parseCampaignArgs(argv);
  const r = await runCampaign(o);
  if (r.mode === 'dry-run') {
    console.log(`DRY RUN (nothing rendered)\noutput: ${r.outDir}\ncover720: ${r.graphics.cover.map((g) => g.name + (g.skipped ? ' (SKIPPED: ' + g.skipped + ')' : '')).join(', ')}`);
    console.log(`giving: ${r.graphics.giving.join(', ')}`);
    if (r.problems.length) console.log(`BLOCKED for a real run:\n${r.problems.map((x) => `  - ${x}`).join('\n')}`);
  } else {
    console.log(JSON.stringify({ outDir: r.outDir, cover720: r.results.cover, giving: r.results.giving }, null, 2));
    if (r.skipped.length) console.log(`SKIPPED:\n${r.skipped.map((x) => `  - ${x}`).join('\n')}`);
  }
  console.log(`\nManual steps:\n${r.checklist.join('\n')}`);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  cli(process.argv.slice(2)).catch((err) => {
    console.error(err instanceof CampaignError || err.message.startsWith('make-campaign') ? err.message : `make-campaign: ${err.message}`);
    process.exit(1);
  });
}
