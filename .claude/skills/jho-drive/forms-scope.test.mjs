/**
 * Tests for the scope parameter, copyFile, redirect refusal and listChildren paging in drive.mjs (used by
 * jho-interest-form). Run: node --test .claude/skills/jho-drive/*.test.mjs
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

test('copyFile POSTs to files/<id>/copy with name and parents, and returns the new id', async () => {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, text: async () => JSON.stringify({ id: 'NEW', name: 'N', mimeType: 'application/vnd.google-apps.form' }) };
  };
  const out = await drv.copyFile('BASE', { name: 'N', parents: ['FOLDER'] }, { fetch, token: async () => 'tok' });
  assert.deepEqual(out, { id: 'NEW', name: 'N', mimeType: 'application/vnd.google-apps.form' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.method, 'POST');
  assert.match(calls[0].url, /\/drive\/v3\/files\/BASE\/copy\?.*supportsAllDrives=true/);
  assert.deepEqual(JSON.parse(calls[0].init.body), { name: 'N', parents: ['FOLDER'] });
});

test('copyFile refuses a missing destination folder or name, before any request', async () => {
  let called = false;
  const fetch = async () => { called = true; return { ok: true, text: async () => '{}' }; };
  const opts = { fetch, token: async () => 'tok' };
  await assert.rejects(drv.copyFile('BASE', { name: 'N' }, opts), /parent folder/);
  await assert.rejects(drv.copyFile('BASE', { name: 'N', parents: [] }, opts), /parent folder/);
  await assert.rejects(drv.copyFile('BASE', { name: 'N', parents: [''] }, opts), /parent folder/);
  await assert.rejects(drv.copyFile('BASE', { parents: ['F'] }, opts), /name/);
  assert.equal(called, false);
});

test('copyFile surfaces the HTTP status without echoing the token', async () => {
  const fetch = async () => ({ ok: false, status: 404, text: async () => JSON.stringify({ error: { message: 'File not found' } }) });
  await assert.rejects(
    drv.copyFile('BASE', { name: 'N', parents: ['F'] }, { fetch, token: async () => 'SECRET-TOKEN' }),
    (err) => /HTTP 404/.test(err.message) && !err.message.includes('SECRET-TOKEN'),
  );
});

test('copyFile refuses an empty file id before any request', async () => {
  let called = false;
  const fetch = async () => { called = true; return { ok: true, text: async () => '{}' }; };
  await assert.rejects(drv.copyFile('', { name: 'N', parents: ['F'] }, { fetch, token: async () => 't' }), /file id/);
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
