/**
 * jho-drive — minimal Google Drive client for the JHO folders in folders.json. No npm dependencies.
 *
 * Auth: the gws-jho-chad-tindel service account, with domain-wide delegation, impersonates
 * chad.tindel@jhorchestra.org (not chad.tindel@jho.com, which is rejected with invalid_grant). The access token
 * is minted here: an RS256 JWT signed with node:crypto, exchanged at the OAuth token endpoint.
 * The token and the signed assertion are never logged, printed or written. Error messages carry the HTTP status
 * and Google's error text, never a request header or the key.
 *
 * Every network call goes through the `fetch` and `token` options (token: async () => access token string), so
 * tests run with no network and no credentials.
 *
 * Folder rules (README.md): season parent 'YYYY-YYYY JHO Concerts', concert folder 'Month D YYYY Concert[ suffix]'.
 * Season starts in August: month >= 8 -> start year = YYYY, else YYYY - 1.
 */
import { readFile, stat } from 'node:fs/promises';
import { createSign, randomBytes } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const FOLDERS_FILE = path.join(HERE, 'folders.json');
export const KEY_FILE = path.join(os.homedir(), '.config', 'gws-jho-chad-tindel', 'service-account.json');
export const SUBJECT = 'chad.tindel@jhorchestra.org';
export const SCOPE = 'https://www.googleapis.com/auth/drive';
/** Forms API read+write. forms.body.readonly is NOT delegated, so it is deliberately not allowed below. */
export const FORMS_SCOPE = 'https://www.googleapis.com/auth/forms.body';
/** The only scopes a token may be minted for. A caller cannot ask for an arbitrary scope. */
const ALLOWED_SCOPES = new Set([SCOPE, FORMS_SCOPE]);
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DRIVE = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
/** Upper bound on listChildren pages (1000 files each): a broken or hostile pager cannot loop forever. */
const MAX_PAGES = 200;
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const MIME = { '.png': 'image/png', '.pdf': 'application/pdf', '.docx': DOCX_MIME };
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** Every Google call gets this long to answer. A timeout on a write means it may still have happened: never retried. */
export const REQUEST_TIMEOUT_MS = 30_000;
/** Shape of a Drive or Forms id: letters, digits, '-' and '_', at least 10 characters. */
const ID_RE = /^[A-Za-z0-9_-]{10,}$/;

/** A concert folder lookup that did not find exactly one folder. code is 'missing' or 'ambiguous'. */
export class ConcertFolderError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'ConcertFolderError';
    this.code = code;
    Object.assign(this, details);
  }
}

/** Parse YYYY-MM-DD into numbers. Throws on a malformed or impossible date (2026-02-30). */
export function parseIsoDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso));
  if (!m) throw new Error(`date must be YYYY-MM-DD: ${iso}`);
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) {
    throw new Error(`not a real calendar date: ${iso}`);
  }
  return { y, m: mo, d };
}

/** Season key for a concert date: '2025-2026' for July 5 2026, '2026-2027' for December 9 2026. */
export function seasonKey(iso) {
  const { y, m } = parseIsoDate(iso);
  const start = m >= 8 ? y : y - 1;
  return `${start}-${start + 1}`;
}

/** The season concert parent folder name, e.g. '2026-2027 JHO Concerts'. */
export function seasonFolderName(iso) {
  return `${seasonKey(iso)} JHO Concerts`;
}

/** The concert folder name without any suffix, e.g. 'December 9 2026 Concert' (unpadded day). */
export function concertFolderName(iso) {
  const { y, m, d } = parseIsoDate(iso);
  return `${MONTHS[m - 1]} ${d} ${y} Concert`;
}

/** Matches the concert folder name, with an optional ' - Suffix' (for example 'July 5 2026 Concert - Outdoor'). */
function concertNamePattern(iso) {
  return new RegExp(`^${concertFolderName(iso)}( .*)?$`);
}

/**
 * Text that came from Drive (a file name, an id, an API message), made safe for an error message: control characters
 * (ANSI escapes, newlines) removed and the length capped. A file name is user-controlled text, so it must not
 * write to a terminal or forge a line in a log.
 */
export function plain(value, max = 200) {
  // C0 and C1 controls, zero-width characters, bidi overrides and isolates, the BOM.
  const clean = String(value).replace(/[\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '');
  return clean.length > max ? `${clean.slice(0, max)}...` : clean;
}

/** Throws unless value is a Drive or Forms id. The check runs before any id goes into a URL or a body. */
export function assertId(value, what = 'id') {
  if (typeof value !== 'string' || !ID_RE.test(value)) {
    throw new Error(`${what} is not a valid Google id (10+ letters, digits, '-' or '_')`);
  }
  return value;
}

/**
 * True when a fetch failed without an answer: a timeout, an abort, or a network error (undici reports those as a
 * TypeError). Anything else (a refusal from the dry-run guard, a bug) is not "no answer" and must pass through as itself.
 */
export function isNoAnswer(e) {
  return e?.name === 'TimeoutError' || e?.name === 'AbortError' || e instanceof TypeError;
}

/** `secret` replaced by [redacted] wherever it appears (an API error text must not carry a bearer token out). */
export function redact(text, secret) {
  return secret ? String(text).split(secret).join('[redacted]') : String(text);
}

/** The path of a URL, for an error message (no query string, which can carry ids and tokens). */
function pathOf(url) {
  return new URL(url).pathname;
}

/** plain() and quoted, for a name in an error message. */
function safeName(value) {
  return JSON.stringify(plain(value));
}

/** Single-quoted Drive query literal. Backslashes and quotes are escaped as the query syntax requires. */
function q(value) {
  return `'${String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

/** Base64url of a string or buffer. */
function b64url(value) {
  return Buffer.from(value).toString('base64url');
}

/**
 * Build an RS256 JWT assertion. Pure: the same claims and key always give the same assertion.
 * @returns {string} header.claims.signature
 */
export function signAssertion(claims, privateKeyPem) {
  const input = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(JSON.stringify(claims))}`;
  const signature = createSign('RSA-SHA256').update(input).sign(privateKeyPem);
  return `${input}.${signature.toString('base64url')}`;
}

/**
 * Read the service-account key. The parse error is replaced by a fixed message: a JSON parser's error text can
 * quote the file, and the file holds the private key. A key readable by group or others gets a warning on stderr
 * (the file is still used); the key content is never printed.
 */
export async function readKey(keyFile, { stderr = process.stderr } = {}) {
  let raw;
  let mode;
  try {
    mode = (await stat(keyFile)).mode;
    raw = await readFile(keyFile, 'utf8');
  } catch (err) {
    throw new Error(`cannot read service-account key ${keyFile}: ${err.code ?? 'read error'}`);
  }
  if (mode & 0o077) {
    stderr.write(`warning: service-account key ${keyFile} is readable by other users (mode ${(mode & 0o777).toString(8)}). Run: chmod 600 ${keyFile}\n`);
  }
  let key;
  try {
    key = JSON.parse(raw);
  } catch {
    throw new Error(`service-account key ${keyFile} is not valid JSON`);
  }
  if (!key?.client_email || !key?.private_key) {
    throw new Error(`service-account key ${keyFile} has no client_email or private_key`);
  }
  return key;
}

/**
 * Mint a Drive access token: JWT (iss = service account, sub = the impersonated user, 1 hour) posted to the token
 * endpoint. Only the access token is returned; nothing is logged.
 * @returns {Promise<string>} the access token
 */
export async function mintAccessToken({ keyFile = KEY_FILE, fetch = globalThis.fetch, nowMs = Date.now(), stderr, scope = SCOPE } = {}) {
  if (!ALLOWED_SCOPES.has(scope)) throw new Error(`scope not allowed: ${plain(scope, 120)}`);
  const key = await readKey(keyFile, { stderr });
  const iat = Math.floor(nowMs / 1000);
  const assertion = signAssertion(
    { iss: key.client_email, sub: SUBJECT, scope, aud: TOKEN_URL, iat, exp: iat + 3600 },
    key.private_key,
  );
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  }).catch(() => {
    throw new Error(`token request failed before an answer (network error or a ${REQUEST_TIMEOUT_MS / 1000} s timeout)`);
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || typeof body.access_token !== 'string') {
    const reason = [body.error, body.error_description].filter(Boolean).join(': ');
    throw new Error(`token request failed: HTTP ${res.status}${reason ? ` (${plain(reason, 200)})` : ''}`);
  }
  return body.access_token;
}

/**
 * A token getter that mints once per process and reuses the token. A failed mint is not cached, so a retry mints again.
 * @returns {() => Promise<string>}
 */
export function tokenProvider(opts = {}) {
  let pending;
  return () => {
    pending ??= mintAccessToken(opts).catch((err) => {
      pending = undefined;
      throw err;
    });
    return pending;
  };
}

const DEFAULT_TOKEN = tokenProvider();

/** One Drive REST call. Throws with the HTTP status and the API's message on a non-2xx response. */
async function drive(method, url, { fetch = globalThis.fetch, token = DEFAULT_TOKEN, headers = {}, body } = {}) {
  const bearer = await token();
  const where = `Drive ${method} ${pathOf(url)}`;
  let res;
  let text;
  try {
    res = await fetch(url, {
      method, redirect: 'error', headers: { authorization: `Bearer ${bearer}`, ...headers }, body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    text = await res.text();
  } catch (e) {
    // No answer: for a write the change may still have happened, so the caller must look before re-running.
    if (!isNoAnswer(e)) throw e;
    throw new Error(`${where} got no answer (${plain(redact(e?.name ?? 'error', bearer), 60)}): the write may have succeeded, check Drive before re-running`);
  }
  if (!res.ok) {
    let detail = '';
    try {
      const message = JSON.parse(text)?.error?.message;
      if (message) detail = `: ${plain(redact(message, bearer), 200)}`;
    } catch {
      // Not JSON: report the status alone.
    }
    throw new Error(`${where} failed: HTTP ${res.status}${detail}`);
  }
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${where} returned HTTP ${res.status} with a body that is not JSON: the write may have succeeded, check Drive before re-running`);
  }
}

/**
 * Every child of a folder (files and folders, not trashed), following pages.
 * @returns {Promise<Array<{id: string, name: string, mimeType: string}>>}
 */
export async function listChildren(parentId, opts = {}) {
  const files = [];
  let pageToken;
  const seen = new Set();
  for (let pages = 0; ; pages++) {
    if (pages >= MAX_PAGES) throw new Error(`listChildren: more than ${MAX_PAGES} pages for one folder, giving up`);
    const params = new URLSearchParams({
      q: `${q(parentId)} in parents and trashed = false`,
      fields: 'nextPageToken,files(id,name,mimeType)',
      pageSize: '1000',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
    });
    if (pageToken) params.set('pageToken', pageToken);
    const page = await drive('GET', `${DRIVE}/files?${params}`, opts);
    files.push(...(page.files ?? []));
    pageToken = page.nextPageToken;
    if (!pageToken) break;
    if (seen.has(pageToken)) throw new Error('listChildren: Drive repeated a page token, giving up');
    seen.add(pageToken);
  }
  return files;
}

/** Read folders.json (the season parent ids and the root name). */
export async function loadFolders(file = FOLDERS_FILE) {
  return JSON.parse(await readFile(file, 'utf8'));
}

/**
 * The one concert folder for a date. The season parent id comes from folders.json; a season without an id is an
 * error, not a lookup. Matches folders (not shortcuts or files) whose name is 'Month D YYYY Concert' with an
 * optional ' - suffix'. Zero or several matches are an error: nothing is picked, and there is no fallback to
 * another date or season.
 * @returns {Promise<{id: string, name: string, parentId: string, season: string, path: string}>}
 * @throws {ConcertFolderError} code 'missing' (zero matches; also carries parentId, season, wanted, path) or
 *   'ambiguous' (more than one match)
 */
export async function findConcertFolder(iso, opts = {}) {
  const folders = opts.folders ?? (await loadFolders());
  const season = seasonFolderName(iso);
  const parentId = folders.patterns?.seasonConcertParent?.ids?.[seasonKey(iso)];
  if (!parentId) {
    throw new Error(`no folder id for "${season}" in folders.json: ask the user for that folder's id`);
  }
  const wanted = concertFolderName(iso);
  const root = folders.entries?.leadership_committee_shared?.name ?? 'Leadership_Committee_Shared';
  const pattern = concertNamePattern(iso);
  const children = await listChildren(parentId, opts);
  const matches = children.filter((c) => c.mimeType === FOLDER_MIME && pattern.test(c.name));
  const where = `under "${season}" (${parentId})`;
  const list = (items) => items.map((c) => safeName(c.name)).join(', ') || '(none)';
  if (matches.length === 1) {
    const [m] = matches;
    // The name comes from Drive: sanitized once here, so every caller that prints the folder gets a clean name and path.
    const name = plain(m.name, 200);
    return { id: assertId(m.id, 'concert folder id'), name, parentId, season, path: [root, season, name].join(' / ') };
  }
  const details = { parentId, season, wanted, path: [root, season, wanted].join(' / ') };
  if (matches.length === 0) {
    throw new ConcertFolderError(
      'missing',
      `no folder named "${wanted}" (or with a " - suffix") ${where}. Folders found there: ${list(children)}. ` +
        'The folder does not exist: ask the user before creating it.',
      details,
    );
  }
  throw new ConcertFolderError(
    'ambiguous',
    `${matches.length} folders match "${wanted}" ${where}: ${list(matches)}. Ask the user which one.`,
    details,
  );
}

/** Create a folder under parentId. Only the CLI calls this, and only with an explicit --create-folder. */
export async function createFolder(parentId, name, opts = {}) {
  const folder = await drive('POST', `${DRIVE}/files?supportsAllDrives=true&fields=id,name`, {
    ...opts,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parentId] }),
  });
  return { id: folder.id, name: folder.name };
}

/**
 * Move a Drive file into exactly one folder: its current parents are removed (files.update removeParents) and folderId
 * is added (addParents). The current parents are read first (files.get). One PATCH; never retried by this helper.
 * @returns {Promise<{id: string, parents: string[]}>} the parents Drive reports after the move
 */
export async function moveFile(fileId, folderId, opts = {}) {
  if (!fileId || !folderId) throw new Error('moveFile needs a file id and a destination folder id');
  assertId(fileId, 'file id');
  assertId(folderId, 'destination folder id');
  const id = encodeURIComponent(fileId);
  const current = await drive('GET', `${DRIVE}/files/${id}?supportsAllDrives=true&fields=parents`, opts);
  // Every other parent is removed too (a file can have several). The caller checks the parents that come back.
  const oldParents = (current.parents ?? []).filter((p) => p !== folderId);
  const params = new URLSearchParams({ addParents: folderId, supportsAllDrives: 'true', fields: 'id,parents' });
  if (oldParents.length) params.set('removeParents', oldParents.join(','));
  const file = await drive('PATCH', `${DRIVE}/files/${id}?${params}`, opts);
  return { id: assertId(file.id, 'file id in the move response'), parents: file.parents ?? [] };
}

/** The MIME type Drive uses for a native Google Sheet. */
export const SHEET_MIME = 'application/vnd.google-apps.spreadsheet';

/**
 * Create an empty Google Sheet (files.create, no content) under parentId. The Sheets API is not used.
 * Never retried by this helper: a retry could make a second sheet.
 * @returns {Promise<{id: string, name: string, mimeType: string, parents: string[]}>}
 */
export async function createSpreadsheet(name, parentId, opts = {}) {
  if (!name || !parentId) throw new Error('createSpreadsheet needs a name and a parent folder id');
  assertId(parentId, 'parent folder id');
  const file = await drive('POST', `${DRIVE}/files?supportsAllDrives=true&fields=id,name,mimeType,parents`, {
    ...opts,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, mimeType: SHEET_MIME, parents: [parentId] }),
  });
  // The sheet may exist even when this answer is unusable: the caller must check the folder before any re-run.
  const id = assertId(file.id, 'sheet id in the create response');
  if (file.mimeType !== SHEET_MIME) throw new Error(`the created file is ${plain(file.mimeType ?? 'of no type', 80)}, not a Google Sheet`);
  return { id, name: plain(file.name ?? name, 200), mimeType: file.mimeType, parents: file.parents ?? [] };
}

/** The MIME type Drive uses for a Google Form. */
export const FORM_MIME = 'application/vnd.google-apps.form';

/**
 * Copy a Drive file (a Google Form) into one folder under a new name, in a single files.copy call: the copy is born in
 * the folder, never in My Drive. parents must be exactly one valid folder id. Never retried by this helper.
 * A copy keeps the source's settings and content, including any script or add-on bound to the form.
 * @returns {Promise<{id: string, name: string, mimeType: string, parents: string[]}>}
 */
export async function copyFile(fileId, { name, parents }, opts = {}) {
  if (!fileId || !name) throw new Error('copyFile needs a file id and a name');
  if (!Array.isArray(parents) || parents.length !== 1 || !parents[0]) throw new Error('copyFile needs exactly one parent folder id');
  assertId(fileId, 'source file id');
  assertId(parents[0], 'destination folder id');
  const file = await drive('POST', `${DRIVE}/files/${encodeURIComponent(fileId)}/copy?supportsAllDrives=true&fields=id,name,mimeType,parents`, {
    ...opts,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, parents }),
  });
  // The copy may exist even when this answer is unusable: the caller checks the folder before any re-run.
  const id = assertId(file.id, 'copy id in the files.copy response');
  return { id, name: plain(file.name ?? name, 200), mimeType: file.mimeType, parents: file.parents ?? [] };
}

/**
 * The children of parentId with exactly this name, not trashed. parentId 'root' is the signed-in user's My Drive
 * (where a form lands before it is moved). Read-only.
 * @returns {Promise<Array<{id: string, name: string, mimeType: string, parents: string[]}>>}
 */
export async function listNamed(parentId, name, opts = {}) {
  const parent = parentId === 'root' ? 'root' : assertId(parentId, 'folder id');
  const params = new URLSearchParams({
    q: `${q(parent)} in parents and name = ${q(name)} and trashed = false`,
    fields: 'files(id,name,mimeType,parents)',
    pageSize: '100',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
  });
  const page = await drive('GET', `${DRIVE}/files?${params}`, opts);
  return page.files ?? [];
}

/** The MIME type for an uploaded file, from its extension. Only .png, .pdf and .docx (email drafts) are uploaded. */
function mimeFor(name) {
  const type = MIME[path.extname(name).toLowerCase()];
  if (!type) throw new Error(`only .png and .pdf files (and .docx email drafts) are uploaded: ${plain(name)}`);
  return type;
}

/**
 * The child of folderId with this exact name, or null. A folder with the name is not a match.
 * - A same-named item of another type (a Google shortcut, a Doc, a file of another type) is refused, never treated
 *   as the poster: replace would otherwise update the wrong item.
 * - Two same-named files of the right type are an error: there is no telling which one a replace should update.
 */
export async function findExistingFile(folderId, name, opts = {}) {
  const type = mimeFor(name);
  // opts.children: a listing the caller already fetched (one list per folder instead of one per file).
  const same = (opts.children ?? (await listChildren(folderId, opts))).filter((c) => c.name === name && c.mimeType !== FOLDER_MIME);
  const foreign = same.find((c) => c.mimeType !== type);
  if (foreign) {
    throw new Error(
      `name taken by a non-matching item: ${safeName(name)} in the folder is a ${plain(foreign.mimeType)} ` +
        `(id ${plain(foreign.id)}), not a ${type}. Rename or remove it in Drive, then rerun.`,
    );
  }
  if (same.length > 1) {
    throw new Error(`${same.length} files named ${safeName(name)} are in the folder (${same.map((c) => plain(c.id)).join(', ')}): resolve them in Drive first`);
  }
  return same[0] ?? null;
}

/** multipart/related body: a JSON metadata part, then the file bytes. */
function multipartBody(boundary, metadata, type, data) {
  return Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\nContent-Type: ${type}\r\n\r\n`),
    data,
    Buffer.from(`\r\n--${boundary}--`),
  ]);
}

/**
 * Upload one local .png, .pdf or .docx into folderId (a .docx stays a Word file: no Google Docs conversion).
 * - No same-named file: create it. Status 'uploaded'.
 * - A same-named file exists and replace is not set: write nothing. Status 'exists-skipped' (the caller reports it).
 * - A same-named file exists and replace is set: update that file's content in place (Drive keeps the old version
 *   as a revision). Status 'replaced', same id.
 * @returns {Promise<{name: string, status: 'uploaded'|'replaced'|'exists-skipped', id: string}>}
 */
export async function uploadFile(folderId, localPath, { replace = false, data: given, ...opts } = {}) {
  const name = path.basename(localPath);
  const type = mimeFor(name);
  // A caller that has already read and checked the bytes passes them as data, so the upload sends exactly those bytes.
  const data = given ?? await readFile(localPath);
  const existing = await findExistingFile(folderId, name, opts);
  if (existing && !replace) return { name, status: 'exists-skipped', id: existing.id };
  const boundary = `jho-${randomBytes(12).toString('hex')}`;
  const headers = { 'content-type': `multipart/related; boundary=${boundary}` };
  const metadata = existing ? {} : { name, parents: [folderId] };
  const body = multipartBody(boundary, metadata, type, data);
  const file = existing
    ? await drive('PATCH', `${UPLOAD}/files/${encodeURIComponent(existing.id)}?uploadType=multipart&supportsAllDrives=true&fields=id,name`, { ...opts, headers, body })
    : await drive('POST', `${UPLOAD}/files?uploadType=multipart&supportsAllDrives=true&fields=id,name`, { ...opts, headers, body });
  return { name, status: existing ? 'replaced' : 'uploaded', id: file.id };
}
