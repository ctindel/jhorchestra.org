#!/usr/bin/env node
/**
 * jho-email-drafts: write one rough-draft .docx per conductor email for a concert cycle. NEVER sends email.
 *
 *   node make-drafts.mjs --data <cycle.json> [--out <dir>] [--only <id,..>] [--upload] [--replace] [--dry-run]
 *
 * --out      folder for the .docx files (default <repo>/pr/<YYYYMMDD>_Concert/emails). Must resolve under <repo>/pr/ (the
 *            gitignored output tree), have no ".." segment and not be inside design-system/. Anything else is refused.
 * --only     comma list of ids or types: E-REHEARSAL-ORDER, E-REHEARSAL-ORDER-2026-10-06, E-DONATION-DRIVE, ...
 *            E-DONATION-DRIVE is generated only when named here.
 * --upload   also upload each .docx (kept as .docx) to the concert's own Drive folder, found with jho-drive's
 *            findConcertFolder. A missing or ambiguous folder stops the upload (exit 1) and nothing is created.
 *            A same-named file is skipped unless --replace.
 * --dry-run  write nothing, locally or in Drive. With --upload the Drive folder is still looked up (read-only) and the
 *            report says would-upload / would-skip / would-replace.
 */
import { mkdir, open, readFile, lstat, realpath } from 'node:fs/promises';
import { constants as FS } from 'node:fs';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDocx } from './docx.mjs';
import { generate, loadKit, REPO as DEFAULT_REPO } from './emails.mjs';
import {
  ConcertFolderError, findConcertFolder, findExistingFile, listChildren, uploadFile, tokenProvider, KEY_FILE,
} from '../jho-drive/drive.mjs';

/** Parse argv. Unknown flags and flags missing a value are errors. */
export function parseArgs(argv) {
  const a = { upload: false, replace: false, dryRun: false };
  const value = (flag, i) => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) throw new Error(`${flag} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const f = argv[i];
    if (f === '--upload') a.upload = true;
    else if (f === '--replace') a.replace = true;
    else if (f === '--dry-run') a.dryRun = true;
    else if (f === '--data') a.data = value(f, i++);
    else if (f === '--out') a.out = value(f, i++);
    else if (f === '--only') a.only = value(f, i++).split(',').map((s) => s.trim()).filter(Boolean);
    else throw new Error(`unknown argument: ${f}`);
  }
  if (!a.data) throw new Error('--data <cycle.json> is required');
  if (a.replace && !a.upload) throw new Error('--replace only makes sense with --upload');
  return a;
}

/** The default folder for a concert's drafts: <repo>/pr/<YYYYMMDD>_Concert/emails. */
export function defaultOutDir(iso, repo = DEFAULT_REPO) {
  return path.join(repo, 'pr', `${iso.replaceAll('-', '')}_Concert`, 'emails');
}

/**
 * Resolve --out to a real directory path: strictly under <repo>/pr/ (refused otherwise), no ".." segment, not inside
 * design-system/, all after symlinks are resolved. The folder need not exist yet.
 */
export async function resolveOutDir(dir, { repo = DEFAULT_REPO, dsRoot = path.join(repo, 'design-system') } = {}) {
  if (typeof dir !== 'string' || !dir.trim()) throw new Error('--out must be a folder path');
  if (dir.split(/[\\/]/).includes('..')) throw new Error(`--out must not contain ".." segments: ${plain(dir)}`);
  const tail = [];
  let base = path.resolve(dir);
  for (;;) {
    try { await lstat(base); break; } catch {
      const parent = path.dirname(base);
      if (parent === base) throw new Error(`--out has no existing ancestor: ${plain(dir)}`);
      tail.unshift(path.basename(base));
      base = parent;
    }
  }
  const real = path.join(await realpath(base), ...tail);
  const realRepo = await realpath(repo);
  const within = (p, root) => p.startsWith(root + path.sep);
  if (real === realRepo || !within(real, realRepo)) {
    throw new Error(`--out must be a folder inside the repo: ${plain(dir)} resolves to ${plain(real)}`);
  }
  const realDs = await realpath(dsRoot).catch(() => dsRoot);
  if (real === realDs || within(real, realDs)) throw new Error(`--out must not be inside design-system/: ${plain(dir)} resolves to ${plain(real)}`);
  const realPr = path.join(realRepo, 'pr');
  if (!within(real, realPr)) throw new Error(`--out must be under <repo>/pr/ (the gitignored output tree): ${plain(dir)} resolves to ${plain(real)}`);
  return real;
}

/** Text made safe to echo to a terminal: control characters (ANSI escapes, newlines) and bidi overrides removed. */
export function plain(value, max = 200) {
  const c = String(value).replace(/[\x00-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');
  return c.length > max ? `${c.slice(0, max)}...` : c;
}

/**
 * Write a file, refusing to follow or overwrite a symlink: lstat first, then open with O_NOFOLLOW (a link swapped in
 * between the check and the open is refused by the OS, where the platform has O_NOFOLLOW).
 */
export async function safeWrite(file, data) {
  try {
    if ((await lstat(file)).isSymbolicLink()) throw new Error(`refusing to write through a symlink: ${plain(file)}`);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const fh = await open(file, FS.O_WRONLY | FS.O_CREAT | FS.O_TRUNC | (FS.O_NOFOLLOW ?? 0), 0o644).catch((e) => {
    if (e.code === 'ELOOP') throw new Error(`refusing to write through a symlink: ${plain(file)}`);
    throw e;
  });
  try { await fh.writeFile(data); } finally { await fh.close(); }
}

/**
 * Run the CLI. Returns {code, report}; text goes to stdout, notes to stderr. Thrown errors are for main() to print.
 * Injectable: repo, fetch, token, keyFile, folders (for findConcertFolder), kit, stdout, stderr.
 */
export async function run(argv, {
  repo = DEFAULT_REPO, fetch = globalThis.fetch, token, keyFile = KEY_FILE, folders, kit,
  stdout = process.stdout, stderr = process.stderr,
} = {}) {
  const a = parseArgs(argv);
  const text = await readFile(a.data, 'utf8').catch((e) => { throw new Error(`cannot read ${plain(a.data)}: ${e.code ?? 'read error'}`); });
  let cycleRaw;
  try { cycleRaw = JSON.parse(text); } catch { throw new Error(`${plain(a.data)} is not valid JSON`); }
  const theKit = kit ?? (await loadKit());
  const { emails, warnings, cycle } = generate(cycleRaw, theKit, { only: a.only });
  const outDir = await resolveOutDir(a.out ?? defaultOutDir(cycle.iso, repo), { repo });
  for (const w of warnings) stderr.write(`warning: ${plain(w)}\n`);
  stderr.write(`sender: ${plain(cycle.sender?.name ?? cycle.conductor?.name)} (confirm with the user who conducts and who sends)\n`);
  stderr.write(`owners: ${plain(theKit.ownersSource)}\n`);

  const files = emails.map((e) => ({ email: e, path: path.join(outDir, e.file), docx: buildDocx(e.blocks, { title: e.file }) }));
  if (!a.dryRun) {
    await mkdir(outDir, { recursive: true });
    for (const f of files) await safeWrite(f.path, f.docx);
  }

  // Drive (only with --upload). The folder is resolved before any write, never guessed.
  const deps = { fetch, token: token ?? tokenProvider({ keyFile, fetch, stderr }), ...(folders ? { folders } : {}) };
  let target = null;
  let blocked = null;
  if (a.upload) {
    try {
      target = await findConcertFolder(cycle.iso, deps);
    } catch (err) {
      if (!(err instanceof ConcertFolderError)) throw err;
      blocked = err.message;
    }
  }
  const results = [];
  if (a.upload && target) {
    let children;
    try { children = await listChildren(target.id, deps); } catch (err) { results.push({ name: '(folder listing)', status: 'error', message: plain(err.message) }); }
    for (const f of children ? files : []) {
      const name = path.basename(f.path);
      try {
        if (a.dryRun) {
          const existing = await findExistingFile(target.id, name, { ...deps, children });
          results.push(!existing ? { name, status: 'would-upload' } : { name, status: a.replace ? 'would-replace' : 'would-skip-exists', id: existing.id });
        } else {
          results.push(await uploadFile(target.id, f.path, { replace: a.replace, ...deps, children }));
        }
      } catch (err) {
        results.push({ name, status: 'error', message: plain(err.message) });
        break; // later files are not sent; the report shows what was done
      }
    }
  }

  const report = {
    dryRun: a.dryRun,
    outDir,
    emails: emails.map((e) => ({ id: plain(e.id), file: e.file, sendBy: e.sendBy, isNew: e.isNew, blanks: e.blanks.length, written: !a.dryRun })),
    folder: target ? { id: target.id, name: target.name, path: target.path } : null,
    upload: a.upload ? results : undefined,
    blocked,
  };
  stdout.write(`${a.dryRun ? 'DRY RUN (nothing written)' : 'Wrote'} ${emails.length} draft(s) in ${plain(outDir)}\n`);
  for (const e of emails) stdout.write(`  ${plain(e.id).padEnd(34)} ${e.sendIso ?? 'one-off'}  ${String(e.blanks.length).padStart(2)} blanks${e.isNew ? '  NEW' : ''}  ${plain(e.file)}\n`);
  if (a.upload) {
    if (blocked) stdout.write(`UPLOAD STOPPED: ${plain(blocked, 600)}\n`);
    else {
      stdout.write(`Drive folder: ${plain(target.path)}\n`);
      for (const r of results) stdout.write(`  ${r.status.padEnd(16)} ${plain(r.name)}${r.message ? `: ${plain(r.message)}` : ''}\n`);
    }
  }
  const skipped = results.filter((r) => r.status === 'exists-skipped' || r.status === 'would-skip-exists');
  if (skipped.length) stderr.write(`${skipped.length} file(s) already in the folder and not uploaded. Ask the user whether to replace them, then rerun with --replace.\n`);
  const failed = Boolean(blocked) || results.some((r) => r.status === 'error');
  return { code: failed || skipped.length ? 1 : 0, report };
}

function isMainModule(argv1 = process.argv[1], moduleUrl = import.meta.url) {
  if (!argv1) return false;
  try { return realpathSync(argv1) === realpathSync(fileURLToPath(moduleUrl)); } catch { return false; }
}

if (isMainModule()) {
  run(process.argv.slice(2)).then(
    ({ code }) => { process.exitCode = code; },
    (err) => { process.stderr.write(`error: ${plain(err.message, 800)}\n`); process.exitCode = 1; },
  );
}
