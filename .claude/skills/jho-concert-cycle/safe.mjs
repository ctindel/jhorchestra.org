/** Path confinement, symlink-safe writes and the plan hash shared by plan.mjs and create-asana.mjs. */
import { lstat, realpath, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SKILL_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(SKILL_DIR, '..', '..', '..');
export const PR_ROOT = path.join(REPO_ROOT, 'pr');
const fail = (m) => { throw new Error(m); };
const inside = (root, p) => { const rel = path.relative(root, p); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); };

/** sha256 of the plan JSON with the `confirmed` field removed. */
export function planHash(plan) {
  const { confirmed, ...rest } = plan; // eslint-disable-line no-unused-vars
  return createHash('sha256').update(JSON.stringify(rest)).digest('hex');
}
export const sha256 = (s) => createHash('sha256').update(s).digest('hex');

/** realpath of the deepest existing ancestor plus the not-yet-existing remainder. */
export async function realDeepest(p) {
  let cur = path.resolve(p); const rest = [];
  for (;;) {
    try { return path.join(await realpath(cur), ...rest.reverse()); } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      rest.push(path.basename(cur));
      const up = path.dirname(cur);
      if (up === cur) throw e;
      cur = up;
    }
  }
}

/** Resolve p (following symlinks) and require it to be inside one of the roots. Default roots: <repo>/pr and the skill's fixtures. */
export async function confine(p, { roots = [PR_ROOT, path.join(SKILL_DIR, 'fixtures')], what = 'path' } = {}) {
  const real = await realDeepest(p);
  for (const r of roots) if (inside(await realDeepest(r), real)) return real;
  return fail(`${what} must be inside <repo>/pr/ (got ${p})`);
}

/** Create only the expected pr/<YYYYMMDD>_Concert directory; any other missing directory is an error (typo guard). */
export async function ensureConcertDir(dir, { roots } = {}) {
  const real = await confine(dir, { roots, what: 'output directory' });
  try { const st = await lstat(real); if (!st.isDirectory()) fail(`${real} is not a directory`); return real; } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (!/^\d{8}_Concert$/.test(path.basename(real))) fail(`output directory ${real} does not exist and is not a pr/<YYYYMMDD>_Concert folder: check for a typo`);
  const parent = path.dirname(real);
  const parentOk = await lstat(parent).then(() => true, () => false);
  if (!parentOk && path.basename(parent) !== 'pr') fail(`parent of ${real} does not exist: check for a typo`);
  await mkdir(real, { recursive: true });
  return real;
}

/** Write a file, refusing to follow or overwrite a symlink. */
export async function safeWrite(file, content) {
  try { if ((await lstat(file)).isSymbolicLink()) fail(`refusing to write through symlink ${file}`); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  await writeFile(file, content, { flag: 'w' });
}
