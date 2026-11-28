#!/usr/bin/env node
/**
 * jho-concert-poster — upload the approved posters to the concert's own Google Drive folder.
 *
 * Run only after the user has approved the posters. make-poster.mjs never calls this.
 *   node upload-posters.mjs --iso 2026-12-09 [--dry-run] [--replace] [--create-folder]
 *
 * Reads <repo>/pr/<YYYYMMDD>_Concert/ and uploads the approved set for one variant (Solo, Duo or Trio):
 *   JHO_<iso>_Poster-<V>_Online.{png,pdf}, _Online_ES.{png,pdf}, _Print-BW.{png,pdf}
 * Not uploaded: _Web.png (for the event page only), Instagram and story files, the social-post notes.
 *
 * Target: the concert's folder under its season parent (jho-drive/drive.mjs). A missing folder stops the run
 * (exit 1) unless --create-folder is passed. Another concert's folder is never used.
 * A same-named file already in the folder is refused (exists-skipped, exit 1) unless --replace, which updates it.
 * --dry-run uploads, updates and creates nothing. It still reads Drive to resolve the folder and check for files.
 * Output: one JSON report on stdout. Errors go to stderr. The Drive token is never printed.
 */
import { readdir, lstat, realpath } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  KEY_FILE,
  ConcertFolderError,
  createFolder,
  findConcertFolder,
  findExistingFile,
  parseIsoDate,
  tokenProvider,
  uploadFile,
} from '../jho-drive/drive.mjs';

const SKILL_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(SKILL_DIR, '../../..');
export const VARIANTS = ['Solo', 'Duo', 'Trio'];
/** The approved set for one variant, in upload order. */
const SUFFIXES = ['Online.png', 'Online.pdf', 'Online_ES.png', 'Online_ES.pdf', 'Print-BW.png', 'Print-BW.pdf'];

/** The six file names of one variant's approved set. */
export function posterFileNames(iso, variant) {
  return SUFFIXES.map((s) => `JHO_${iso}_Poster-${variant}_${s}`);
}

/**
 * Pick the approved set from the folder's file names. Exact names only, so the Web PNG, the Instagram and story files
 * and anything else are never selected. Refuses when no set is present, when two variants are present, or when one
 * set is incomplete.
 * @param {string} iso
 * @param {string[]} names file names in the poster folder
 * @returns {{variant: string, files: string[]}}
 */
export function selectPosterFiles(iso, names) {
  const present = VARIANTS.filter((v) => posterFileNames(iso, v).some((n) => names.includes(n)));
  if (present.length === 0) {
    throw new Error(`no poster files for ${iso} in the folder. Expected JHO_${iso}_Poster-<Solo|Duo|Trio>_Online.png and the rest of the set: build the posters first`);
  }
  if (present.length > 1) {
    throw new Error(`poster files for more than one variant are in the folder (${present.join(', ')}): keep one set there`);
  }
  const [variant] = present;
  const files = posterFileNames(iso, variant);
  const missing = files.filter((n) => !names.includes(n));
  if (missing.length) {
    throw new Error(`the ${variant} poster set is incomplete, missing: ${missing.join(', ')}. Build the full set before uploading`);
  }
  return { variant, files };
}

/**
 * The local folder <repo>/pr/<YYYYMMDD>_Concert/. It must resolve (after symlinks) to a folder directly inside the
 * real pr/, so a symlink that points elsewhere is refused.
 * @returns {Promise<string>} the resolved folder path
 */
export async function resolvePosterFolder(iso, { repo = REPO } = {}) {
  parseIsoDate(iso);
  const prDir = path.join(repo, 'pr');
  const folder = path.join(prDir, `${iso.replaceAll('-', '')}_Concert`);
  const realPr = await realpath(prDir).catch(() => {
    throw new Error(`no pr/ folder in the repo: ${prDir}`);
  });
  const real = await realpath(folder).catch(() => {
    throw new Error(`no poster folder ${folder}: build the posters first`);
  });
  if (path.dirname(real) !== realPr) {
    throw new Error(`the poster folder must be a folder directly inside pr/: ${folder} resolves to ${real}`);
  }
  return real;
}

/** Each file must be a regular file. A symlink is refused, so a link cannot upload content from elsewhere. */
async function assertRegularFiles(folder, names) {
  for (const name of names) {
    if (!(await lstat(path.join(folder, name))).isFile()) {
      throw new Error(`${name} is not a regular file (symlinks are refused)`);
    }
  }
}

/** Parse argv. Unknown flags are errors. --iso is required and must be a real date. */
export function parseArgs(argv) {
  const a = { dryRun: false, replace: false, createFolder: false };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === '--dry-run') a.dryRun = true;
    else if (flag === '--replace') a.replace = true;
    else if (flag === '--create-folder') a.createFolder = true;
    else if (flag === '--iso') {
      const value = argv[++i];
      if (value === undefined || value.startsWith('--')) throw new Error('--iso needs a value (YYYY-MM-DD)');
      a.iso = value;
    } else throw new Error(`unknown argument: ${flag}`);
  }
  if (!a.iso) throw new Error('--iso <YYYY-MM-DD> is required');
  parseIsoDate(a.iso);
  return a;
}

/**
 * The Drive folder the posters go in. Found by findConcertFolder. With --create-folder and no match, the folder is
 * created (or, with --dry-run, only described as wouldCreate).
 */
async function resolveTarget(a, deps) {
  try {
    return { ...(await findConcertFolder(a.iso, deps)), wouldCreate: false, created: false };
  } catch (err) {
    if (!(err instanceof ConcertFolderError) || err.code !== 'missing' || !a.createFolder) throw err;
    if (a.dryRun) {
      return { id: null, name: err.wanted, path: err.path, wouldCreate: true, created: false };
    }
    const folder = await createFolder(err.parentId, err.wanted, deps);
    return { id: folder.id, name: folder.name, path: err.path, wouldCreate: false, created: true };
  }
}

/**
 * Run the CLI. Returns the exit code; writes the JSON report to stdout and notes to stderr.
 * Errors that stop the run are thrown (main reports them).
 */
export async function main(argv, {
  repo = REPO,
  fetch = globalThis.fetch,
  token,
  keyFile = KEY_FILE,
  stdout = process.stdout,
  stderr = process.stderr,
} = {}) {
  const a = parseArgs(argv);
  const deps = { fetch, token: token ?? tokenProvider({ keyFile, fetch, stderr }) };
  const folder = await resolvePosterFolder(a.iso, { repo });
  const { variant, files } = selectPosterFiles(a.iso, await readdir(folder));
  await assertRegularFiles(folder, files);
  const target = await resolveTarget(a, deps);

  const results = [];
  for (const name of files) {
    try {
      if (!a.dryRun) {
        results.push(await uploadFile(target.id, path.join(folder, name), { replace: a.replace, ...deps }));
        continue;
      }
      const existing = target.wouldCreate ? null : await findExistingFile(target.id, name, deps);
      if (!existing) results.push({ name, status: 'would-upload' });
      else results.push({ name, status: a.replace ? 'would-replace' : 'would-skip-exists', id: existing.id });
    } catch (err) {
      // Stop at the first failure: later files are not sent. The report shows what was done before it.
      results.push({ name, status: 'error', message: err.message });
      break;
    }
  }

  const skipped = results.filter((r) => r.status === 'exists-skipped' || r.status === 'would-skip-exists');
  const failed = results.some((r) => r.status === 'error');
  const report = {
    variant,
    dryRun: a.dryRun,
    folder: { name: target.name, id: target.id, path: target.path, wouldCreate: target.wouldCreate, created: target.created },
    files: results,
  };
  stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (skipped.length) {
    stderr.write(`${skipped.length} file(s) already in the folder and not uploaded. Ask the user whether to replace them, then rerun with --replace.\n`);
  }
  return failed || (!a.dryRun && skipped.length) ? 1 : 0;
}

/**
 * True when this file is the script Node was asked to run. Both sides go through realpath, so a symlinked path to
 * the file still matches.
 */
function isMainModule(argv1 = process.argv[1], moduleUrl = import.meta.url) {
  if (!argv1) return false;
  try {
    return realpathSync(argv1) === realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      console.error(`upload-posters: ${err.message}`);
      process.exitCode = 1;
    },
  );
}
