/**
 * Tests for the .docx extension of jho-drive/drive.mjs uploadFile (email drafts). Run: node --test .claude/skills/jho-drive/*.test.mjs
 * No network: a fake fetch and a fake token. The existing poster upload rules are covered in
 * jho-concert-poster/upload-posters.test.mjs; these tests pin that adding .docx did not loosen them.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { uploadFile, findExistingFile } from './drive.mjs';

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const token = async () => 'fake-token';

function fakeDrive(children = []) {
  const writes = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    const reply = (o) => ({ ok: true, status: 200, text: async () => JSON.stringify(o) });
    if ((init.method ?? 'GET') === 'GET') return reply({ files: children });
    const text = Buffer.from(init.body).toString('latin1');
    writes.push({ method: init.method, path: u.pathname, text });
    return reply({ id: 'ID1', name: 'x' });
  };
  return { fetch, writes };
}

async function localFile(name, bytes = 'PKdata') {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'jho-drive-test-'));
  const file = path.join(dir, name);
  await writeFile(file, bytes);
  return { file, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

test('a .docx is uploaded as a Word file (its own MIME type, no Google Docs conversion)', async () => {
  const { file, cleanup } = await localFile('2026.12.05 send-12.09 draft.docx');
  try {
    const d = fakeDrive();
    const r = await uploadFile('FOLDER', file, { fetch: d.fetch, token });
    assert.equal(r.status, 'uploaded');
    assert.equal(d.writes.length, 1);
    assert.match(d.writes[0].text, new RegExp(`Content-Type: ${DOCX.replaceAll('.', '\\.')}\\r\\n\\r\\nPKdata`));
    assert.ok(!/google-apps/.test(d.writes[0].text), 'no conversion target in the metadata');
    assert.match(d.writes[0].text, /"parents":\["FOLDER"\]/);
  } finally { await cleanup(); }
});

test('png and pdf are still accepted with their own types', async () => {
  for (const [name, type] of [['a.png', 'image/png'], ['a.PDF', 'application/pdf']]) {
    const { file, cleanup } = await localFile(name);
    try {
      const d = fakeDrive();
      await uploadFile('F', file, { fetch: d.fetch, token });
      assert.match(d.writes[0].text, new RegExp(`Content-Type: ${type.replace('/', '\\/')}\\r\\n`));
    } finally { await cleanup(); }
  }
});

test('other extensions are still refused, and nothing is sent', async () => {
  for (const name of ['notes.txt', 'macro.docm', 'old.doc', 'a.docx.exe', 'noext']) {
    const { file, cleanup } = await localFile(name);
    try {
      const d = fakeDrive();
      await assert.rejects(uploadFile('F', file, { fetch: d.fetch, token }), /only \.png and \.pdf files \(and \.docx email drafts\) are uploaded/, name);
      assert.equal(d.writes.length, 0);
    } finally { await cleanup(); }
  }
});

test('a same-named .docx is skipped without replace, and updated in place with replace', async () => {
  const { file, cleanup } = await localFile('d.docx');
  try {
    const children = [{ id: 'OLD', name: 'd.docx', mimeType: DOCX }];
    const a = fakeDrive(children);
    assert.deepEqual(await uploadFile('F', file, { fetch: a.fetch, token }), { name: 'd.docx', status: 'exists-skipped', id: 'OLD' });
    assert.equal(a.writes.length, 0);
    const b = fakeDrive(children);
    const r = await uploadFile('F', file, { replace: true, fetch: b.fetch, token });
    assert.equal(r.status, 'replaced');
    assert.equal(b.writes[0].method, 'PATCH');
    assert.match(b.writes[0].path, /\/OLD$/);
  } finally { await cleanup(); }
});

test('the same-name type check still protects: a Google Doc or a png named x.docx is not treated as the draft', async () => {
  for (const mimeType of ['application/vnd.google-apps.document', 'image/png', 'application/vnd.google-apps.shortcut']) {
    await assert.rejects(findExistingFile('F', 'd.docx', { fetch: fakeDrive([{ id: 'X', name: 'd.docx', mimeType }]).fetch, token }), /name taken by a non-matching item/);
  }
  // and a docx-typed item named .png is refused too
  await assert.rejects(findExistingFile('F', 'a.png', { fetch: fakeDrive([{ id: 'X', name: 'a.png', mimeType: DOCX }]).fetch, token }), /name taken by a non-matching item/);
});

test('error messages strip C0 and C1 control characters and bidi overrides from file names (log forging, terminal tricks)', async () => {
  const evil = 'a\u001b[31m\u0085\u009b‮⁦‏‎b‬.txt';
  await assert.rejects(uploadFile('F', `/tmp/${evil}`, { fetch: fakeDrive().fetch, token }), (e) => {
    assert.match(e.message, /only \.png and \.pdf files/);
    assert.ok(!/[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/.test(e.message), JSON.stringify(e.message));
    return true;
  });
});

test('findExistingFile uses a listing the caller already fetched (children) and makes no request of its own', async () => {
  let calls = 0;
  const fetch = async () => { calls += 1; throw new Error('should not be called'); };
  const r = await findExistingFile('F', 'd.docx', { fetch, token, children: [{ id: 'X', name: 'd.docx', mimeType: DOCX }] });
  assert.equal(r.id, 'X');
  assert.equal(calls, 0);
  assert.equal(await findExistingFile('F', 'other.docx', { fetch, token, children: [] }), null);
});
