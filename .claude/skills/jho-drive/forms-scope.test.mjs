/**
 * Tests for drive.mjs as used by jho-interest-form: the scope allow-list, copyFile, moveFile, createSpreadsheet, listNamed, the id
 * check, the full plain() sanitizer, token redaction, timeouts and no-answer handling, redirect refusal, listChildren paging
 * and folder-name sanitizing. Run: node --test .claude/skills/jho-drive/*.test.mjs
 * No network: a fake fetch and a throwaway RSA key. (Kept apart from drive.test.mjs, which covers uploadFile.)
 *
 * Why: the Forms API needs a token with a different scope, and a copy of the interest form must never be made
 * without a destination folder. Both are pinned so a later edit cannot widen the scopes or drop the parent.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as drv from './drive.mjs';

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

async function keyFile() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'jho-drive-scope-'));
  const file = path.join(dir, 'key.json');
  await writeFile(file, JSON.stringify({ client_email: 'sa@example.iam', private_key: privateKey }), { mode: 0o600 });
  return { dir, file };
}

function claimsOf(body) {
  const jwt = new URLSearchParams(String(body)).get('assertion');
  return JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString());
}

test('mintAccessToken defaults to the drive scope (existing behaviour unchanged)', async () => {
  const { dir, file } = await keyFile();
  let claims;
  const fetch = async (_url, init) => {
    claims = claimsOf(init.body);
    return { ok: true, status: 200, json: async () => ({ access_token: 'T' }) };
  };
  assert.equal(await drv.mintAccessToken({ keyFile: file, fetch }), 'T');
  assert.equal(claims.scope, drv.SCOPE);
  assert.equal(claims.sub, drv.SUBJECT);
  await rm(dir, { recursive: true });
});

test('mintAccessToken can mint a forms.body token', async () => {
  const { dir, file } = await keyFile();
  let claims;
  const fetch = async (_url, init) => {
    claims = claimsOf(init.body);
    return { ok: true, status: 200, json: async () => ({ access_token: 'T' }) };
  };
  await drv.mintAccessToken({ keyFile: file, fetch, scope: drv.FORMS_SCOPE });
  assert.equal(claims.scope, 'https://www.googleapis.com/auth/forms.body');
  await rm(dir, { recursive: true });
});

test('mintAccessToken refuses any other scope (forms.body.readonly is not delegated; gmail; empty) with no request', async () => {
  let called = false;
  const fetch = async () => { called = true; return { ok: true, json: async () => ({}) }; };
  for (const scope of ['https://www.googleapis.com/auth/forms.body.readonly', 'https://mail.google.com/', '']) {
    await assert.rejects(drv.mintAccessToken({ keyFile: '/nonexistent', fetch, scope }), /scope not allowed/);
  }
  assert.equal(called, false);
});

test('Drive and token requests refuse redirects (a redirect must not carry the bearer token elsewhere)', async () => {
  const { dir, file } = await keyFile();
  const inits = [];
  const fetch = async (url, init) => {
    inits.push(init);
    if (String(url).includes('oauth2')) return { ok: true, status: 200, json: async () => ({ access_token: 'T' }) };
    return { ok: true, status: 200, text: async () => JSON.stringify({ files: [] }) };
  };
  await drv.mintAccessToken({ keyFile: file, fetch });
  await drv.listChildren('P', { fetch, token: async () => 't' });
  assert.equal(inits.length, 2);
  assert.ok(inits.every((i) => i.redirect === 'error'));
  await rm(dir, { recursive: true });
});

test('listChildren follows pages, stops on a repeated page token and caps the page count', async () => {
  let n = 0;
  const pages = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ files: [{ id: `f${n++}`, name: 'x', mimeType: 'm' }], nextPageToken: n < 3 ? `t${n}` : undefined }) });
  const ok = await drv.listChildren('P', { fetch: pages, token: async () => 't' });
  assert.equal(ok.length, 3);
  const repeat = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ files: [], nextPageToken: 'same' }) });
  await assert.rejects(drv.listChildren('P', { fetch: repeat, token: async () => 't' }), /repeated a page token/);
  let count = 0;
  const endless = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ files: [], nextPageToken: `t${count++}` }) });
  await assert.rejects(drv.listChildren('P', { fetch: endless, token: async () => 't' }), /more than 200 pages/);
  assert.equal(count, 200);
});

test('moveFile reads the current parents, then PATCHes addParents and removeParents with fields=id,parents', async () => {
  const calls = [];
  const replies = [
    { parents: ['MY-ROOT-XXXX'] },
    { id: 'FORMIDXXXXX01', parents: ['CONCERTFOLDER1'] },
  ];
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? 'GET' });
    return { ok: true, status: 200, text: async () => JSON.stringify(replies[calls.length - 1]) };
  };
  const out = await drv.moveFile('FORMIDXXXXX01', 'CONCERTFOLDER1', { fetch, token: async () => 'tok' });
  assert.deepEqual(out, { id: 'FORMIDXXXXX01', parents: ['CONCERTFOLDER1'] });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].method, 'GET');
  assert.match(calls[0].url, /\/drive\/v3\/files\/FORMIDXXXXX01\?.*fields=parents/);
  assert.equal(calls[1].method, 'PATCH');
  const patch = new URL(calls[1].url);
  assert.equal(patch.searchParams.get('addParents'), 'CONCERTFOLDER1');
  assert.equal(patch.searchParams.get('removeParents'), 'MY-ROOT-XXXX');
  assert.equal(patch.searchParams.get('fields'), 'id,parents');
  assert.equal(patch.searchParams.get('supportsAllDrives'), 'true');
});

test('moveFile refuses a missing file or folder id before any request; never sends a body', async () => {
  let called = false;
  const fetch = async () => { called = true; return { ok: true, text: async () => '{}' }; };
  const opts = { fetch, token: async () => 'tok' };
  await assert.rejects(drv.moveFile('', 'CONCERTFOLDER1', opts), /file id and a destination folder/);
  await assert.rejects(drv.moveFile('FORMIDXXXXX01', '', opts), /file id and a destination folder/);
  assert.equal(called, false);
});

test('createSpreadsheet POSTs an empty Google Sheet with the name and the one parent, and returns its id', async () => {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return { ok: true, status: 200, text: async () => JSON.stringify({ id: 'SHEETIDXXXXX1', name: 'N (Responses)', mimeType: drv.SHEET_MIME, parents: ['CONCERTFOLDER1'] }) };
  };
  const out = await drv.createSpreadsheet('N (Responses)', 'CONCERTFOLDER1', { fetch, token: async () => 'tok' });
  assert.deepEqual(out, { id: 'SHEETIDXXXXX1', name: 'N (Responses)', mimeType: 'application/vnd.google-apps.spreadsheet', parents: ['CONCERTFOLDER1'] });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.method, 'POST');
  assert.match(calls[0].url, /\/drive\/v3\/files\?.*supportsAllDrives=true/);
  assert.deepEqual(JSON.parse(calls[0].init.body), { name: 'N (Responses)', mimeType: 'application/vnd.google-apps.spreadsheet', parents: ['CONCERTFOLDER1'] });
});

test('createSpreadsheet refuses a missing name or parent before any request', async () => {
  let called = false;
  const fetch = async () => { called = true; return { ok: true, text: async () => '{}' }; };
  const opts = { fetch, token: async () => 'tok' };
  await assert.rejects(drv.createSpreadsheet('', 'CONCERTFOLDER1', opts), /name and a parent folder id/);
  await assert.rejects(drv.createSpreadsheet('N', '', opts), /name and a parent folder id/);
  assert.equal(called, false);
});

const ROOT_ID = 'MYDRIVE-ROOT';
const EXTRA = 'OTHERPARENT1';
const FILE_ID = 'FORMIDXXXXX01';
const FOLDER = 'CONCERTFOLDER01';
const reply = (body, status = 200) => ({ ok: status < 300, status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });

test('moveFile removes every other parent (extra parents too) and returns what Drive reports', async () => {
  const calls = [];
  const answers = [{ parents: [ROOT_ID, EXTRA] }, { id: FILE_ID, parents: [FOLDER] }];
  const fetch = async (url, init = {}) => { calls.push({ url: String(url), method: init.method ?? 'GET', signal: init.signal }); return reply(answers[calls.length - 1]); };
  const out = await drv.moveFile(FILE_ID, FOLDER, { fetch, token: async () => 'tok' });
  assert.deepEqual(out, { id: FILE_ID, parents: [FOLDER] });
  const params = new URL(calls[1].url).searchParams;
  assert.equal(params.get('addParents'), FOLDER);
  assert.equal(params.get('removeParents'), `${ROOT_ID},${EXTRA}`);
  assert.ok(calls.every((c) => c.signal instanceof AbortSignal), 'every request has a timeout signal');
});

test('moveFile and createSpreadsheet refuse an id that is not a Google id, before any request', async () => {
  let called = false;
  const fetch = async () => { called = true; return reply({}); };
  const opts = { fetch, token: async () => 'tok' };
  await assert.rejects(drv.moveFile('BAD ID/../x', FOLDER, opts), /file id is not a valid Google id/);
  await assert.rejects(drv.moveFile(FILE_ID, 'x', opts), /destination folder id is not a valid Google id/);
  await assert.rejects(drv.createSpreadsheet('N', '../../etc', opts), /parent folder id is not a valid Google id/);
  assert.equal(called, false);
  assert.throws(() => drv.assertId('short'), /not a valid Google id/);
  assert.equal(drv.assertId('abcdefghij-_09'), 'abcdefghij-_09');
});

test('createSpreadsheet: a response without a sheet id is an error (the sheet may exist), a non-sheet type is an error', async () => {
  const noId = { fetch: async () => reply({ name: 'N', mimeType: drv.SHEET_MIME, parents: [FOLDER] }), token: async () => 'tok' };
  await assert.rejects(drv.createSpreadsheet('N', FOLDER, noId), /sheet id in the create response is not a valid Google id/);
  const wrongType = { fetch: async () => reply({ id: 'SHEETIDXXXXX1', name: 'N', mimeType: 'application/pdf', parents: [FOLDER] }), token: async () => 'tok' };
  await assert.rejects(drv.createSpreadsheet('N', FOLDER, wrongType), /not a Google Sheet/);
  const ok = { fetch: async () => reply({ id: 'SHEETIDXXXXX1', name: 'N', mimeType: drv.SHEET_MIME, parents: [FOLDER] }), token: async () => 'tok' };
  assert.equal((await drv.createSpreadsheet('N', FOLDER, ok)).id, 'SHEETIDXXXXX1');
});

test('Drive error text that echoes the bearer token is redacted (the same rule as the Forms client)', async () => {
  const fetch = async () => reply({ error: { message: 'denied for SECRET-TOKEN-XYZ' } }, 403);
  await assert.rejects(
    drv.createSpreadsheet('N', FOLDER, { fetch, token: async () => 'SECRET-TOKEN-XYZ' }),
    (e) => /HTTP 403/.test(e.message) && e.message.includes('[redacted]') && !e.message.includes('SECRET-TOKEN-XYZ'),
  );
});

test('a 2xx Drive answer that is not JSON says the write may have succeeded', async () => {
  const fetch = async () => reply('<html>gateway</html>');
  await assert.rejects(drv.createSpreadsheet('N', FOLDER, { fetch, token: async () => 'tok' }), /not JSON: the write may have succeeded/);
});

test('a Drive request with no answer (timeout) says the write may have succeeded; a non-network error passes through unchanged', async () => {
  const timeout = async () => { const e = new Error('aborted'); e.name = 'TimeoutError'; throw e; };
  await assert.rejects(drv.createSpreadsheet('N', FOLDER, { fetch: timeout, token: async () => 'tok' }), /got no answer.*may have succeeded/);
  const refusal = async () => { throw new Error('dry run refused POST /drive/v3/files'); };
  await assert.rejects(drv.createSpreadsheet('N', FOLDER, { fetch: refusal, token: async () => 'tok' }), (e) => e.message === 'dry run refused POST /drive/v3/files');
});

test('plain() strips C0 and C1 controls, zero-width characters, bidi overrides and isolates, and the BOM; it caps the length', () => {
  assert.equal(drv.plain('a\u0007b\u009bc\u200bd\u202ee\u2066f\ufeffg\u200eh'), 'abcdefgh');
  assert.equal(drv.plain('x'.repeat(300), 10), 'xxxxxxxxxx...');
});

test('findConcertFolder returns a sanitized name and path (a Drive name can carry bidi and control characters)', async () => {
  const folders = { patterns: { seasonConcertParent: { ids: { '2026-2027': 'PARENTIDXXXXX1' } } }, entries: {} };
  const fetch = async () => reply({ files: [{ id: 'CONCERTIDXXXXX1', name: 'December 9 2026 Concert - \u202eEvil\u0007', mimeType: 'application/vnd.google-apps.folder' }] });
  const f = await drv.findConcertFolder('2026-12-09', { folders, fetch, token: async () => 'tok' });
  assert.equal(f.name, 'December 9 2026 Concert - Evil');
  assert.equal(f.path, 'Leadership_Committee_Shared / 2026-2027 JHO Concerts / December 9 2026 Concert - Evil');
});

test('listNamed looks in a folder by exact name; the root alias means My Drive; a bad folder id is refused', async () => {
  const calls = [];
  const fetch = async (url) => { calls.push(String(url)); return reply({ files: [{ id: 'STRANDEDIDXXX1', name: 'N', mimeType: 'application/vnd.google-apps.form', parents: ['root'] }] }); };
  const got = await drv.listNamed('root', 'N', { fetch, token: async () => 'tok' });
  assert.equal(got.length, 1);
  assert.equal(new URL(calls[0]).searchParams.get('q'), "'root' in parents and name = 'N' and trashed = false");
  await assert.rejects(drv.listNamed('x', 'N', { fetch, token: async () => 'tok' }), /folder id is not a valid Google id/);
});

test('copyFile: one files.copy POST into exactly one folder, with the name, returning the copy id and its parents', async () => {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method, body: init.body ? JSON.parse(init.body) : undefined, signal: init.signal });
    return reply({ id: 'COPYIDXXXXXX01', name: 'N', mimeType: 'application/vnd.google-apps.form', parents: [FOLDER] });
  };
  const out = await drv.copyFile(FILE_ID, { name: 'N', parents: [FOLDER] }, { fetch, token: async () => 'tok' });
  assert.deepEqual(out, { id: 'COPYIDXXXXXX01', name: 'N', mimeType: 'application/vnd.google-apps.form', parents: [FOLDER] });
  assert.equal(calls.length, 1, 'exactly one request');
  assert.equal(calls[0].method, 'POST');
  assert.match(calls[0].url, new RegExp(`/drive/v3/files/${FILE_ID}/copy\\?.*supportsAllDrives=true`));
  assert.match(calls[0].url, /fields=id%2Cname%2CmimeType%2Cparents|fields=id,name,mimeType,parents/);
  assert.deepEqual(calls[0].body, { name: 'N', parents: [FOLDER] });
  assert.ok(calls[0].signal instanceof AbortSignal);
});

test('copyFile refuses a missing name, zero or several parents, and bad ids, before any request', async () => {
  let called = false;
  const fetch = async () => { called = true; return reply({}); };
  const opts = { fetch, token: async () => 'tok' };
  await assert.rejects(drv.copyFile(FILE_ID, { parents: [FOLDER] }, opts), /needs a file id and a name/);
  await assert.rejects(drv.copyFile(FILE_ID, { name: 'N' }, opts), /exactly one parent folder id/);
  await assert.rejects(drv.copyFile(FILE_ID, { name: 'N', parents: [] }, opts), /exactly one parent folder id/);
  await assert.rejects(drv.copyFile(FILE_ID, { name: 'N', parents: [FOLDER, EXTRA] }, opts), /exactly one parent folder id/);
  await assert.rejects(drv.copyFile('../etc', { name: 'N', parents: [FOLDER] }, opts), /source file id is not a valid Google id/);
  await assert.rejects(drv.copyFile(FILE_ID, { name: 'N', parents: ['x'] }, opts), /destination folder id is not a valid Google id/);
  assert.equal(called, false);
});

test('copyFile: a 2xx answer without a valid copy id is an error (the copy may exist); HTTP errors redact the token', async () => {
  const noId = { fetch: async () => reply({ name: 'N', parents: [FOLDER] }), token: async () => 'tok' };
  await assert.rejects(drv.copyFile(FILE_ID, { name: 'N', parents: [FOLDER] }, noId), /copy id in the files.copy response is not a valid Google id/);
  const denied = { fetch: async () => reply({ error: { message: 'no access for SECRET-COPY-TOKEN' } }, 403), token: async () => 'SECRET-COPY-TOKEN' };
  await assert.rejects(drv.copyFile(FILE_ID, { name: 'N', parents: [FOLDER] }, denied), (e) => /HTTP 403/.test(e.message) && !e.message.includes('SECRET-COPY-TOKEN'));
  const nonJson = { fetch: async () => reply('<html>x</html>'), token: async () => 'tok' };
  await assert.rejects(drv.copyFile(FILE_ID, { name: 'N', parents: [FOLDER] }, nonJson), /not JSON: the write may have succeeded/);
});
