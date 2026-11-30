/**
 * jho-gofundme-campaign: the gates every published graphic passes. Shared by the generators (make-gofundme-cover.mjs,
 * make-giving.mjs), the driver (make-campaign.mjs) and the Drive upload (upload-drive.mjs). It imports nothing from those,
 * so no generator imports the driver and there is no cycle.
 *
 *   decodeQrPng              read the QR payloads of a PNG with macOS Vision (/usr/bin/swift + decode-qr.swift)
 *   qrVerifyProblems         the QR rule: at least one code, and every code is exactly the campaign's public link
 *   campaignPhotoProblems    the campaign photo as a file: a regular file under design-system/assets/photos, no symlink
 *   photoConfirmProblems     the campaign photo must be confirmed (photo.confirmed === true) unless explicitly allowed
 *   readRegularFileNoFollow  read a file's bytes through an fd opened with O_NOFOLLOW (no symlink, no path race on the read)
 *   printable                strip control characters from campaign text before it is printed
 *
 * Nothing here calls GoFundMe, Drive or Asana.
 */
import { execFile } from 'node:child_process';
import { constants as fsConst } from 'node:fs';
import { lstat, mkdtemp, open, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { CampaignError } from './campaign.mjs';

const execFileP = promisify(execFile);
const SKILL_DIR = path.dirname(fileURLToPath(import.meta.url));
/** The design-system root (the photo folder lives under it). */
export const DS_ROOT = path.resolve(SKILL_DIR, '../../../design-system');
/** The macOS Vision reader. Its exit codes: 0 read, 3 no QR found, 1 Vision error, 2 usage or unreadable file. */
export const DECODE_SCRIPT = path.join(SKILL_DIR, 'decode-qr.swift');
/** Absolute path to the system Swift driver. Never looked up through PATH. */
export const SWIFT = '/usr/bin/swift';
/** Exit codes of decode-qr.swift, the contract between the script and decodeQrPng. */
export const DECODE_EXIT = { read: 0, vision: 1, usage: 2, none: 3 };

/**
 * Reads the QR payloads of a PNG with macOS Vision. Needs darwin and an absolute path. No code found is an empty list, not
 * an error. Vision errors, unreadable files and a missing reader each throw a distinct message.
 * @param {string} png absolute path to the PNG
 * @param {{run?: Function, platform?: string}} [deps] run defaults to execFile on /usr/bin/swift
 * @returns {Promise<string[]>} the payloads, in the order Vision found them
 */
export async function decodeQrPng(png, { run = execFileP, platform = process.platform } = {}) {
  if (typeof png !== 'string' || !path.isAbsolute(png)) {
    throw new CampaignError(`QR decode needs an absolute path to the PNG, got ${JSON.stringify(png)}`);
  }
  const name = path.basename(png);
  if (platform !== 'darwin') {
    throw new CampaignError(`QR decode needs macOS (Vision via ${SWIFT}); this platform cannot verify ${name}, so nothing is published`);
  }
  try {
    const { stdout } = await run(SWIFT, [DECODE_SCRIPT, png], { timeout: 300000 });
    return stdout.split('\n').map((s) => s.trim()).filter(Boolean);
  } catch (e) {
    if (e.code === DECODE_EXIT.none) return [];
    if (e.code === DECODE_EXIT.usage) throw new CampaignError(`QR decode: the reader could not open ${name}`);
    if (e.code === DECODE_EXIT.vision) throw new CampaignError(`QR decode: Vision failed on ${name} (a reader error, not a missing code)`);
    throw new CampaignError(`QR decode: could not run ${SWIFT} for ${name} (${e.code ?? e.message})`);
  }
}

/**
 * The QR rule for one PNG: the reader must find at least one code, and every code it finds must be exactly the public link.
 * @param {string} png
 * @param {string} url the public link the QR must encode
 * @param {(png: string) => Promise<string[]>} decode
 * @returns {Promise<string[]>} problems (empty when the PNG decodes to exactly the link)
 */
export async function qrVerifyProblems(png, url, decode) {
  const name = path.basename(png);
  const payloads = await decode(png);
  if (payloads.length === 0) return [`no QR code could be read from ${name}`];
  return payloads.filter((p) => p !== url).map((p) => `${name} decodes to ${p}, not ${url}`);
}

/**
 * The same QR rule for bytes already read (the upload path). The bytes go to a private temp folder and are decoded from
 * there, so the decode sees exactly the bytes that will be uploaded.
 * @param {string} name the file name, for messages
 * @param {Buffer} bytes
 * @param {string} url
 * @param {(png: string) => Promise<string[]>} decode
 * @returns {Promise<string[]>}
 */
export async function qrVerifyBytes(name, bytes, url, decode) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'jho-qr-'));
  try {
    const p = path.join(dir, path.basename(name));
    await writeFile(p, bytes, { flag: 'wx', mode: 0o600 });
    return await qrVerifyProblems(p, url, decode); // await: the finally must not delete the file mid-decode
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * The campaign photo as a file: an entry under design-system/assets/photos that is a regular file (lstat, so a symlink is
 * refused), whose real path (through any folder symlink) stays inside that folder.
 * @param {string} relPath photo.path from the campaign file
 * @returns {Promise<string[]>} problems (empty when the photo is a regular file inside that folder)
 */
export async function campaignPhotoProblems(relPath, { dsRoot = DS_ROOT, lstatFn = lstat, realpathFn = realpath } = {}) {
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
 * The confirmation gate. The campaign photo must be confirmed (the user has said it shows the current ensemble and who holds
 * the rights). allow is the explicit --allow-unconfirmed-photo override.
 * @param {{photo: {confirmed: boolean}}} campaign
 * @param {{allow?: boolean}} [opts]
 * @returns {string[]}
 */
export function photoConfirmProblems(campaign, { allow = false } = {}) {
  if (campaign.photo.confirmed === true || allow) return [];
  return ['photo.confirmed is false: confirm the photo shows the current ensemble and who holds the rights, then set it to true '
    + '(or pass --allow-unconfirmed-photo)'];
}

/**
 * Reads a regular file's bytes through a descriptor opened with O_NOFOLLOW, so a symlink at the path is refused at open time,
 * and the size and type are checked on that same descriptor before the read. Nothing else is read from the path.
 * @param {string} p
 * @param {number} maxBytes
 * @returns {Promise<Buffer>}
 */
export async function readRegularFileNoFollow(p, maxBytes) {
  const name = path.basename(p);
  let fh;
  try {
    fh = await open(p, fsConst.O_RDONLY | fsConst.O_NOFOLLOW);
  } catch (e) {
    if (e.code === 'ELOOP') throw new CampaignError(`${name} is a symbolic link: refused`);
    throw new CampaignError(`${name} cannot be opened (${e.code ?? 'error'})`);
  }
  try {
    const st = await fh.stat();
    if (!st.isFile()) throw new CampaignError(`${name} is not a regular file`);
    if (st.size > maxBytes) throw new CampaignError(`${name} is ${st.size} bytes, over the ${maxBytes}-byte limit`);
    return await fh.readFile();
  } finally {
    await fh.close();
  }
}

/**
 * Campaign text for the terminal: control characters (C0, C1 and DEL) are removed, so a title or organizer with an escape
 * sequence cannot change what the operator's terminal shows.
 * @param {unknown} s
 * @returns {string}
 */
export function printable(s) {
  return String(s).replace(/\p{Cc}/gu, '');
}
