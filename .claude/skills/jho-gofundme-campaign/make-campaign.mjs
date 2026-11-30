#!/usr/bin/env node
/**
 * jho-gofundme-campaign — the yearly driver. Validates the campaign data file, then either prints the dry-run plan (--dry-run)
 * or renders the cover720 set, the square social set and the Giving Tuesday graphics through jho-instagram, and prints the
 * manual steps checklist.
 *
 *   node .claude/skills/jho-gofundme-campaign/make-campaign.mjs --data <campaign.<season>.json> --dry-run
 *   node .claude/skills/jho-gofundme-campaign/make-campaign.mjs --data <campaign.<season>.json> [--photos <dir>] [--out <dir>]
 *   --photos <dir>  a folder OUTSIDE the repo holding church.jpg, for the action-photo variants (cover720 and square). Without
 *                   it those variants are skipped and the report says so.
 *   --allow-unconfirmed-photo  renders even though photo.confirmed is false. Use only after the user has confirmed the photo.
 *   --no-gt-logo    leaves the GivingTuesday logo off the Giving Tuesday graphics. The logo is on by default (passed to make-giving).
 *
 * Every set renders into one staging folder inside the output folder. Nothing is published until every set has rendered,
 * every square and Giving Tuesday PNG has decoded (macOS Vision, decode-qr.swift) to exactly the public link, and the
 * photo gates pass. Then every file moves into the output folder at once. A failure at any step removes the staging folder
 * and publishes nothing.
 *
 * Refuses before rendering: an invalid campaign file, a missing photo file, or an unconfirmed photo (unless allowed). Nothing
 * leaves this machine: no GoFundMe, Drive, Asana or Squarespace call is made here. Output goes to pr/ (gitignored).
 */
import { lstat, mkdir, mkdtemp, readdir, realpath, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CampaignError, copyFor, loadCampaign } from './campaign.mjs';
import {
  campaignPhotoProblems, decodeQrPng, DS_ROOT, photoConfirmProblems, printable, qrVerifyProblems,
} from './gate.mjs';
import {
  COVER720_VARIANTS, graphicName, readPhotos, refuseUnsafeTargets, renderGofundmeCover, SQUARE_VARIANTS,
} from '../jho-instagram/make-gofundme-cover.mjs';
import { defaultGivingOut, renderGiving, resolveGivingOutDir } from '../jho-instagram/make-giving.mjs';

export { decodeQrPng, DECODE_SCRIPT, qrVerifyProblems } from './gate.mjs';

/** Parses the driver's flags. Unknown flags throw, so a typo never runs a different job. */
export function parseCampaignArgs(argv) {
  const o = { dryRun: false, allowUnconfirmedPhoto: false, noGtLogo: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') { o.dryRun = true; continue; }
    if (a === '--allow-unconfirmed-photo') { o.allowUnconfirmedPhoto = true; continue; }
    if (a === '--no-gt-logo') { o.noGtLogo = true; continue; }
    if (!['--data', '--photos', '--out'].includes(a)) {
      throw new Error(`make-campaign: unknown argument ${a} (only --data, --dry-run, --photos, --out, --allow-unconfirmed-photo, --no-gt-logo)`);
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
 * The graphics this run produces, by name. The action-photo variants of cover720 and square are listed as skipped when no
 * --photos folder is given.
 * @returns {{cover: Array<{id: string, name: string, skipped?: string}>, square: Array<{id: string, name: string, skipped?: string}>, giving: string[]}}
 */
export function plannedGraphics(copy, { hasPhotos }) {
  const withPhoto = (variants, set) => variants.map((v) => {
    const name = graphicName(v.id, set);
    return v.photo === 'church' && !hasPhotos
      ? { id: v.id, name, skipped: 'needs --photos <dir> with church.jpg' }
      : { id: v.id, name };
  });
  const cover = withPhoto(COVER720_VARIANTS, 'cover720');
  const square = withPhoto(SQUARE_VARIANTS, 'square');
  const giving = ['A', 'B'].flatMap((v) => ['1x1', '9x16'].map((r) => `JHO_${copy.givingIso}_GivingTuesday-${v}_${r}`));
  return { cover, square, giving };
}

/**
 * The manual steps that remain after rendering. Printed, never executed: GoFundMe has no API, and Drive, Squarespace and the
 * social and email tools are operated by people with the accounts. Campaign text is printed without control characters.
 * @returns {string[]}
 */
export function manualChecklist(campaign, copy, outDir, dataPath) {
  return [
    `1. Create the campaign by hand in GoFundMe (A021, JHBG liaison) if not done: title "${printable(campaign.title)}", goal ${copy.goal}, organizer ${printable(campaign.organizer)}. Confirm the public link is ${copy.url} (the /f/ page, not /manage/). If it differs, fix the campaign file first and re-run.`,
    `2. Every square and Giving Tuesday PNG in ${outDir} was decoded at render time (macOS Vision) and reads exactly ${copy.url}. Re-check by hand with decode-qr.swift if the files are moved.`,
    `3. Simulate the 720x405 slot: sips -z 405 720 on the cover720 PNG, then view it. The headline and goal must still read.`,
    `4. Upload the cover (${graphicName('photo-wordmark', 'cover720')}.png) to the GoFundMe cover slot, and up to 5 extras at 16:9 (the other cover720 variants, and the colour-scheme or action sets). The Giving Tuesday squares and stories are not 16:9 and are not GoFundMe extras (A023).`,
    `5. Upload the finalized set to Drive (A024): node .claude/skills/jho-gofundme-campaign/upload-drive.mjs --data ${dataPath} (dry run), then add --execute.`,
    '6. Archive last year\'s campaign (close or leave open) before launch (A025).',
    `7. Update the donate page at launch (A026): Hugo content/en/donate.md (widget https://www.gofundme.com/f/${campaign.slug}/widget/large plus the fallback link) and the live Squarespace donate page (Not Linked, Code block; skill jho-squarespace).`,
    `8. Launch posts on Instagram, Facebook and X (A027), the Mailchimp launch email (A028), and the amplify email the day after (A029). Use the public link only. Share the square graphics (${graphicName('photo-wordmark', 'square')}.png and the other two square names) on Instagram and Facebook feeds and WhatsApp: they are 1:1, each QR was decoded to ${copy.url} at render time, and they are not GoFundMe extras.`,
    '9. Giving Tuesday push (A012): posts and email, using the Giving Tuesday graphics.',
  ];
}

/**
 * Moves every rendered PNG and HTML from the staging folder into outDir. Called only after every set and every QR decode has
 * passed. Each final path is checked first (a symlink or folder is refused).
 * @param {string} stage
 * @param {string} outDir
 * @returns {Promise<string[]>} the file names published
 */
export async function publishStage(stage, outDir) {
  const names = (await readdir(stage)).filter((n) => n.endsWith('.png') || n.endsWith('.html')).sort();
  await refuseUnsafeTargets(names.map((n) => path.join(outDir, n)));
  for (const n of names) await rename(path.join(stage, n), path.join(outDir, n));
  return names;
}

/**
 * The renderers report the paths they wrote (in the staging folder). After publish those files are in outDir, so the paths are
 * rewritten to where the files now are. Entries without a staged path are returned unchanged.
 */
export function retarget(results, stage, outDir) {
  return (results ?? []).map((r) => {
    if (!r || typeof r !== 'object') return r;
    const move = (p) => (typeof p === 'string' && p.startsWith(stage + path.sep) ? path.join(outDir, path.basename(p)) : p);
    return { ...r, png: move(r.png), html: move(r.html) };
  });
}

/**
 * The whole driver. Every dependency is injectable so tests run with no files written and no renderer started.
 * @returns {Promise<{mode: 'dry-run'|'rendered', copy: object, outDir: string, graphics: object, skipped: string[], results?: object, published?: string[], checklist: string[]}>}
 */
export async function runCampaign(o, deps = {}) {
  const { loadCampaignFn = loadCampaign, lstatFn = lstat, realpathFn = realpath, renderGivingFn = renderGiving,
    renderCoverFn = renderGofundmeCover, readPhotosFn = readPhotos, resolveOut = resolveGivingOutDir, dsRoot = DS_ROOT,
    decodeQrFn = decodeQrPng } = deps;
  const campaign = await loadCampaignFn(o.data);
  const copy = copyFor(campaign);
  const problems = [
    ...(await campaignPhotoProblems(campaign.photo.path, { dsRoot, lstatFn, realpathFn })),
    ...photoConfirmProblems(campaign, { allow: o.allowUnconfirmedPhoto }),
  ];
  const outDir = await resolveOut(o.out, defaultGivingOut(copy));
  const graphics = plannedGraphics(copy, { hasPhotos: o.photos !== undefined });
  const skipped = [...graphics.cover, ...graphics.square].filter((g) => g.skipped).map((g) => `${g.name}: ${g.skipped}`);
  if (problems.length && !o.dryRun) throw new CampaignError(`make-campaign refused to render:\n${problems.map((x) => `  - ${x}`).join('\n')}`);
  const checklist = manualChecklist(campaign, copy, outDir, o.data);
  if (o.dryRun) return { mode: 'dry-run', copy, outDir, graphics, skipped, problems, checklist };
  const photos = o.photos === undefined ? undefined : await readPhotosFn(path.resolve(o.photos), ['church']);
  // Every QR-bearing graphic must decode to exactly the public link before it can be published.
  const qrGate = (png) => qrVerifyProblems(png, copy.url, decodeQrFn);
  await mkdir(outDir, { recursive: true });
  const stage = await mkdtemp(path.join(outDir, '.campaign-stage-'));
  try {
    const cover = await renderCoverFn({
      outDir, stageDir: stage, set: 'cover720', copy, photos,
      schemes: COVER720_VARIANTS.filter((v) => v.photo !== 'church' || photos),
    });
    const square = await renderCoverFn({
      outDir, stageDir: stage, set: 'square', copy, photos,
      schemes: SQUARE_VARIANTS.filter((v) => v.photo !== 'church' || photos),
      verify: (png) => qrGate(png),
    });
    const giving = await renderGivingFn({ outDir, stageDir: stage, copy, url: copy.url, logo: !o.noGtLogo, verify: (png) => qrGate(png) });
    // Every set and every decode has passed. Only now does anything reach outDir.
    const published = await publishStage(stage, outDir);
    return {
      mode: 'rendered', copy, outDir, graphics, skipped, problems,
      results: { cover: retarget(cover, stage, outDir), square: retarget(square, stage, outDir), giving: retarget(giving, stage, outDir) },
      published, checklist,
    };
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

async function cli(argv) {
  const o = parseCampaignArgs(argv);
  const r = await runCampaign(o);
  if (r.mode === 'dry-run') {
    console.log(`DRY RUN (nothing rendered)\noutput: ${r.outDir}\ncover720: ${r.graphics.cover.map((g) => g.name + (g.skipped ? ' (SKIPPED: ' + g.skipped + ')' : '')).join(', ')}`);
    console.log(`square: ${r.graphics.square.map((g) => g.name + (g.skipped ? ' (SKIPPED: ' + g.skipped + ')' : '')).join(', ')}`);
    console.log(`giving: ${r.graphics.giving.join(', ')}`);
    if (r.problems.length) console.log(`BLOCKED for a real run:\n${r.problems.map((x) => `  - ${x}`).join('\n')}`);
  } else {
    console.log(JSON.stringify({ outDir: r.outDir, cover720: r.results.cover, square: r.results.square, giving: r.results.giving, published: r.published }, null, 2));
  }
  if (r.skipped.length) console.log(`SKIPPED:\n${r.skipped.map((x) => `  - ${x}`).join('\n')}`);
  console.log(`\nManual steps:\n${r.checklist.join('\n')}`);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  cli(process.argv.slice(2)).catch((err) => {
    console.error(err instanceof CampaignError || err.message.startsWith('make-campaign') ? err.message : `make-campaign: ${err.message}`);
    process.exit(1);
  });
}
