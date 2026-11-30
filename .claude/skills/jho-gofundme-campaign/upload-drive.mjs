#!/usr/bin/env node
/**
 * jho-gofundme-campaign — uploads the FINALIZED campaign set to the season's Drive GoFundMe folder
 * ('<season> JHO Concerts / GoFundMe'). DRY RUN BY DEFAULT: without --execute nothing is written to Drive.
 *
 *   node .claude/skills/jho-gofundme-campaign/upload-drive.mjs --data <campaign.<season>.json> [--dir <rendered folder>] [--photos <dir>]
 *   node .claude/skills/jho-gofundme-campaign/upload-drive.mjs --data <campaign.<season>.json> --execute [--allow-existing]
 *
 * Both modes read Drive once, to confirm the target: driveFolderIds.gofundme must be a folder that is a child of
 * driveFolderIds.seasonParent, and that parent must match jho-drive/folders.json. Only --execute writes.
 *
 * The set (uploadSet): the cover720 graphics, the square graphics and the four Giving Tuesday graphics. The action-photo
 * variants (cover720 and square) need church.jpg at render time, so they are in the set only with --photos <dir>, the same
 * flag make-campaign takes. Without it they are excluded, and the plan says so. Every QR-bearing file (square and Giving
 * Tuesday) must decode, with macOS Vision, to exactly the campaign's public link. The decode runs on the bytes that are
 * uploaded (a private copy), and the upload sends those same bytes.
 *
 * Refused unless campaign.photo.confirmed is true, or --allow-unconfirmed-photo is given.
 * Each file is checked before it is sent: a regular file, read through O_NOFOLLOW (a symlink is refused), a PNG (magic bytes
 * 89 50 4E 47), and at most 20 MB. An existing same-named file is skipped (replace off), never overwritten. A skip is
 * reported loudly by name, and the run exits 1 unless --allow-existing is given.
 * Exit code: 0 on success or a dry run; 1 on any problem, any failed upload, or an unallowed skip.
 */
import { lstat, open } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadCampaign, copyFor, CampaignError } from './campaign.mjs';
import {
  decodeQrPng, photoConfirmProblems, printable, qrVerifyBytes, qrVerifyProblems, readRegularFileNoFollow,
} from './gate.mjs';
import { COVER720_VARIANTS, graphicName, SQUARE_VARIANTS } from '../jho-instagram/make-gofundme-cover.mjs';
import { defaultGivingOut, resolveGivingOutDir } from '../jho-instagram/make-giving.mjs';
import { listChildren, loadFolders, uploadFile } from '../jho-drive/drive.mjs';

const FOLDER_MIME = 'application/vnd.google-apps.folder';
/** GoFundMe's photo limit is 20 MB. The same cap is applied to every file sent. */
export const MAX_BYTES = 20 * 1024 * 1024;
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47];

/** Files whose render needs church.jpg (the action-photo variants). */
export function isChurchName(name) {
  return /^JHO_GoFundMe_(Cover720|Square)_action-photo_/.test(name);
}

/** Files that carry a QR code and so must decode to the public link: the square and Giving Tuesday graphics. */
export function isQrName(name) {
  return /^JHO_GoFundMe_Square_|_GivingTuesday-/.test(name);
}

/**
 * The file names for the set, from the copy, and the names excluded because they need --photos and it was not given.
 * finalNames(copy) is every name the set can contain (with the church variants).
 * @returns {{names: string[], excluded: Array<{name: string, reason: string}>}}
 */
export function uploadSet(copy, { withPhotos = false } = {}) {
  const cover = COVER720_VARIANTS.map((v) => `${graphicName(v.id, 'cover720')}.png`);
  const square = SQUARE_VARIANTS.map((v) => `${graphicName(v.id, 'square')}.png`);
  const giving = ['A', 'B'].flatMap((v) => ['1x1', '9x16'].map((r) => `JHO_${copy.givingIso}_GivingTuesday-${v}_${r}.png`));
  const all = [...cover, ...square, ...giving];
  const names = withPhotos ? all : all.filter((n) => !isChurchName(n));
  const excluded = withPhotos ? []
    : all.filter(isChurchName).map((name) => ({ name, reason: 'the action-photo variant was not rendered with --photos (no church.jpg)' }));
  return { names, excluded };
}

/** Every name the set can contain, with the church variants. */
export function finalNames(copy) {
  return uploadSet(copy, { withPhotos: true }).names;
}

/** Reads the first 4 bytes of a file. Injectable for tests. */
async function readMagic(p) {
  const fh = await open(p, 'r');
  try {
    const { buffer, bytesRead } = await fh.read(Buffer.alloc(4), 0, 4, 0);
    return [...buffer.subarray(0, bytesRead)];
  } finally {
    await fh.close();
  }
}

/**
 * One file, checked before it is sent. lstat, not stat: a symlink at the path is refused rather than followed.
 * @returns {Promise<{problems: string[], bytes?: number}>}
 */
export async function checkFile(p, name, { lstatFn = lstat, readMagicFn = readMagic } = {}) {
  let st;
  try {
    st = await lstatFn(p);
  } catch (e) {
    return { problems: [`${name} is missing (${e.code ?? 'error'}): run make-campaign.mjs first`] };
  }
  if (st.isSymbolicLink()) return { problems: [`${name} is a symbolic link: refused`] };
  if (!st.isFile()) return { problems: [`${name} is not a regular file`] };
  if (st.size > MAX_BYTES) return { problems: [`${name} is ${st.size} bytes, over the 20 MB limit`] };
  const magic = await readMagicFn(p);
  if (magic.length !== 4 || PNG_MAGIC.some((b, i) => magic[i] !== b)) return { problems: [`${name} is not a PNG (magic bytes are not 89 50 4E 47)`] };
  return { problems: [], bytes: st.size };
}

/**
 * Confirms the target on Drive (one read): the campaign's GoFundMe folder must be listed under the season parent, as a folder.
 * The season parent must also match folders.json. A Drive error is reported as a problem; nothing is written here.
 * @returns {Promise<{folderName: string | null, problems: string[]}>}
 */
export async function resolveTarget(campaign, { folders, listChildrenFn = listChildren } = {}) {
  const problems = [];
  const { seasonParent, gofundme } = campaign.driveFolderIds;
  const fromFolders = folders?.patterns?.seasonConcertParent?.ids?.[campaign.season];
  if (!fromFolders) problems.push(`folders.json has no season parent for ${campaign.season}: add it there first, or ask the user for the id`);
  else if (fromFolders !== seasonParent) problems.push(`driveFolderIds.seasonParent ${seasonParent} differs from folders.json (${fromFolders})`);
  const fromGfm = folders?.patterns?.gofundmeFolder?.ids?.[campaign.season];
  if (fromGfm !== undefined && fromGfm !== gofundme) problems.push(`driveFolderIds.gofundme ${gofundme} differs from folders.json (${fromGfm})`);
  if (fromGfm === undefined) problems.push(`folders.json has no GoFundMe folder id for ${campaign.season}: record it under patterns.gofundmeFolder.ids`);
  let children;
  try {
    children = await listChildrenFn(seasonParent);
  } catch (e) {
    return { folderName: null, problems: [...problems, `could not list the season parent on Drive (${e.message})`] };
  }
  const match = children.find((c) => c.id === gofundme);
  if (!match) return { folderName: null, problems: [...problems, `driveFolderIds.gofundme is not a child of the season parent on Drive: refusing to upload`] };
  if (match.mimeType !== FOLDER_MIME) return { folderName: null, problems: [...problems, `driveFolderIds.gofundme is not a folder on Drive: refusing to upload`] };
  return { folderName: match.name, problems };
}

/**
 * The upload plan. Reads Drive once (resolveTarget), checks every local file (checkFile), requires the photo to be confirmed,
 * and decodes every QR-bearing file to the public link. Writes nothing. A missing church-dependent file gets a message that
 * says why (the photos were not rendered), not a bare missing-file message.
 * @returns {Promise<{folderId: string, folderName: string|null, season: string, url: string, files: Array<{name: string, path: string, bytes: number}>, excluded: Array<{name: string, reason: string}>, problems: string[]}>}
 */
export async function planUpload(campaign, { dir, folders, listChildrenFn, lstatFn, readMagicFn, withPhotos = false,
  allowUnconfirmedPhoto = false, decodeFn = decodeQrPng } = {}) {
  const copy = copyFor(campaign);
  const target = await resolveTarget(campaign, { folders, listChildrenFn });
  const problems = [...target.problems, ...photoConfirmProblems(campaign, { allow: allowUnconfirmedPhoto })];
  const { names, excluded } = uploadSet(copy, { withPhotos });
  const files = [];
  for (const name of names) {
    const p = path.join(dir, name);
    const c = await checkFile(p, name, { lstatFn, readMagicFn });
    if (c.problems.length) {
      problems.push(...c.problems.map((m) => (isChurchName(name) && /is missing/.test(m)
        ? `${name} is missing: the action-photo variant needs --photos <dir> (church.jpg) when it was rendered; re-run make-campaign with --photos`
        : m)));
      continue;
    }
    files.push({ name, path: p, bytes: c.bytes });
    if (isQrName(name)) {
      try {
        problems.push(...(await qrVerifyProblems(p, copy.url, decodeFn)));
      } catch (e) {
        problems.push(`${name}: QR decode failed (${e.message})`);
      }
    }
  }
  return { folderId: campaign.driveFolderIds.gofundme, folderName: target.folderName, season: campaign.season, url: copy.url, files, excluded, problems };
}

/**
 * Uploads the planned files in order. Each file is read once through O_NOFOLLOW and checked (size, PNG magic). A QR-bearing
 * file is decoded from a private copy of exactly those bytes, and the upload sends those bytes. The first failure stops the
 * run: that file is 'failed' and every later file is 'not-attempted'.
 * @returns {Promise<Array<{name: string, status: string, id?: string, error?: string}>>}
 */
export async function executeUpload(plan, { upload = uploadFile, lstatFn, readMagicFn, decodeFn = decodeQrPng, readFn = readRegularFileNoFollow } = {}) {
  if (plan.problems.length) throw new CampaignError(`upload refused:\n${plan.problems.map((x) => `  - ${x}`).join('\n')}`);
  const results = [];
  for (let i = 0; i < plan.files.length; i++) {
    const f = plan.files[i];
    try {
      const c = await checkFile(f.path, f.name, { lstatFn, readMagicFn });
      if (c.problems.length) throw new Error(c.problems.join('; '));
      const bytes = await readFn(f.path, MAX_BYTES);
      if (bytes.length < 4 || PNG_MAGIC.some((b, k) => bytes[k] !== b)) throw new Error(`${f.name} changed after the check: not a PNG`);
      if (isQrName(f.name)) {
        const qp = await qrVerifyBytes(f.name, bytes, plan.url, decodeFn);
        if (qp.length) throw new Error(qp.join('; '));
      }
      const r = await upload(plan.folderId, f.path, { replace: false, data: bytes });
      results.push({ name: f.name, status: r.status, id: r.id });
    } catch (e) {
      results.push({ name: f.name, status: 'failed', error: e.message });
      for (const rest of plan.files.slice(i + 1)) results.push({ name: rest.name, status: 'not-attempted' });
      break;
    }
  }
  return results;
}

/** Parses the flags. Unknown flags throw. The boolean flags are present only when given. */
export function parseUploadArgs(argv) {
  const o = { execute: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--execute') { o.execute = true; continue; }
    if (a === '--allow-existing') { o.allowExisting = true; continue; }
    if (a === '--allow-unconfirmed-photo') { o.allowUnconfirmedPhoto = true; continue; }
    if (!['--data', '--dir', '--photos'].includes(a)) {
      throw new Error(`upload-drive: unknown argument ${a} (only --data, --dir, --photos, --execute, --allow-existing, --allow-unconfirmed-photo)`);
    }
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) throw new Error(`upload-drive: ${a} needs a value`);
    o[a.slice(2)] = v;
    i++;
  }
  if (!o.data) throw new Error('upload-drive: --data <campaign file> is required');
  return o;
}

/**
 * The CLI as a function, so tests can run it with injected Drive calls and get the exit code back.
 * @returns {Promise<number>} 0 or 1
 */
export async function runUploadCli(argv, deps = {}) {
  const { loadCampaignFn = loadCampaign, loadFoldersFn = loadFolders, log = console.log, err = console.error, ...rest } = deps;
  const o = parseUploadArgs(argv);
  const campaign = await loadCampaignFn(o.data);
  const dir = await resolveGivingOutDir(o.dir, defaultGivingOut(copyFor(campaign)));
  const plan = await planUpload(campaign, {
    dir, folders: await loadFoldersFn(), withPhotos: o.photos !== undefined,
    allowUnconfirmedPhoto: o.allowUnconfirmedPhoto === true, ...rest,
  });
  const mode = o.execute ? 'EXECUTE' : 'DRY RUN (nothing uploaded; the Drive target was read only)';
  log(`${mode}\nfolder: ${plan.folderName ? printable(plan.folderName) : '(name not resolved)'} (${plan.folderId}), under ${campaign.season} JHO Concerts\nfrom: ${dir}`);
  for (const f of plan.files) log(`  ${o.execute ? 'upload' : 'would upload'} ${f.name} (${f.bytes} bytes)`);
  for (const x of plan.excluded) log(`  EXCLUDED ${x.name}: ${x.reason}`);
  if (plan.problems.length) {
    err(`PROBLEMS:\n${plan.problems.map((x) => `  - ${x}`).join('\n')}`);
    return 1;
  }
  if (!o.execute) return 0;
  const results = await executeUpload(plan, rest);
  log(JSON.stringify(results, null, 2));
  const skipped = results.filter((r) => r.status === 'exists-skipped').map((r) => r.name);
  if (skipped.length) {
    const msg = `EXISTING FILES SKIPPED (not replaced, already on Drive):\n${skipped.map((n) => `  - ${n}`).join('\n')}`;
    if (!o.allowExisting) {
      err(`${msg}\nRefusing to report success: re-run with --allow-existing to accept these skips.`);
      return 1;
    }
    err(msg);
  }
  return results.every((r) => r.status === 'uploaded' || r.status === 'replaced' || (r.status === 'exists-skipped' && o.allowExisting)) ? 0 : 1;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  runUploadCli(process.argv.slice(2), { upload: uploadFile })
    .then((code) => { process.exitCode = code; })
    .catch((e) => {
      console.error(e instanceof CampaignError || e.message.startsWith('upload-drive') ? e.message : `upload-drive: ${e.message}`);
      process.exitCode = 1;
    });
}
