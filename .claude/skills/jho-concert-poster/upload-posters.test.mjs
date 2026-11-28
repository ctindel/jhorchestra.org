/**
 * Tests for upload-posters.mjs and jho-drive/drive.mjs. Run: node --test .claude/skills/jho-concert-poster/*.test.mjs
 *
 * No network and no credentials: every Drive and token call goes to a fake fetch, and the RSA key is generated here.
 * Scratch repos are temp directories with their own pr/, never the real pr/.
 *
 * Each test encodes why the rule matters. A poster in another concert's folder, or an approved file silently
 * overwritten, is a public or board-facing mistake, so the refusals are pinned, not only the happy path.
 */
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createVerify } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, writeFile, rm, symlink, realpath, chmod } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as drv from '../jho-drive/drive.mjs';
import { main, selectPosterFiles, posterFileNames, resolvePosterFolder } from './upload-posters.mjs';

const execFileAsync = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, 'upload-posters.mjs');
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
/** A made-up token. The tests assert it never reaches stdout or stderr. */
const TOKEN = 'ya29.TEST-ACCESS-TOKEN-NOT-REAL';
const DEC9 = '2026-12-09';
const DEC9_DIR = '20261209_Concert';
const FOLDERS = await drv.loadFolders();
const PARENT_2627 = FOLDERS.patterns.seasonConcertParent.ids['2026-2027'];
const PARENT_2526 = FOLDERS.patterns.seasonConcertParent.ids['2025-2026'];
const CONCERT_FOLDER = 'FOLDER-DEC9';
const DUO_SET = posterFileNames(DEC9, 'Duo');
const EXTRA = [`JHO_${DEC9}_Poster-Duo_Web.png`, `JHO_${DEC9}_IG-Concert_1x1.png`, `JHO_${DEC9}_Social-Posts.md`];
const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const scratch = [];
after(async () => {
  for (const d of scratch) await rm(d, { recursive: true, force: true });
});

async function scratchDir(prefix) {
  const d = await mkdtemp(path.join(os.tmpdir(), prefix));
  scratch.push(d);
  return d;
}

/** A scratch repo with pr/20261209_Concert holding the given files. Each file's bytes are its own name. */
async function fakeRepo(files = [...DUO_SET, ...EXTRA]) {
  const repo = await scratchDir('jho-upload-repo-');
  const dir = path.join(repo, 'pr', DEC9_DIR);
  await mkdir(dir, { recursive: true });
  for (const f of files) await writeFile(path.join(dir, f), Buffer.from(`bytes:${f}`));
  return { repo, dir };
}

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function boundaryOf(headers) {
  return /boundary=(.+)$/.exec(headers['content-type'])[1];
}

/** Split a multipart/related body into parts. Binary-safe: 'binary' maps each byte to one character. */
function parseMultipart(body, boundary) {
  const segments = Buffer.from(body).toString('binary').split(`--${boundary}`).slice(1, -1);
  return segments.map((seg) => {
    const cut = seg.indexOf('\r\n\r\n');
    return { headerText: seg.slice(0, cut), content: Buffer.from(seg.slice(cut + 4, -2), 'binary') };
  });
}

/**
 * Fake Google endpoints. children maps a folder id to its child list and is updated by creates and uploads.
 * writes records every mutation. Unknown routes throw, so a request the code should not make fails the test.
 */
function fakeDrive(children = {}, { tokenStatus = 200 } = {}) {
  const calls = [];
  const writes = [];
  let seq = 0;
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method ?? 'GET';
    const headers = init.headers ?? {};
    calls.push({ method, url, headers, body: init.body });
    if (u.href.startsWith(TOKEN_URL)) {
      return tokenStatus === 200 ? json({ access_token: TOKEN, expires_in: 3600 }) : json({ error: 'invalid_grant', error_description: 'test refusal' }, tokenStatus);
    }
    if (method === 'GET' && u.pathname === '/drive/v3/files') {
      const parent = /^'([^']+)' in parents/.exec(u.searchParams.get('q'))[1];
      return json({ files: children[parent] ?? [] });
    }
    if (method === 'POST' && u.pathname === '/drive/v3/files') {
      const meta = JSON.parse(init.body);
      const id = `NEW-FOLDER-${++seq}`;
      children[meta.parents[0]] = [...(children[meta.parents[0]] ?? []), { id, name: meta.name, mimeType: FOLDER_MIME }];
      children[id] = [];
      writes.push({ kind: 'folder', id, name: meta.name, parent: meta.parents[0], mimeType: meta.mimeType });
      return json({ id, name: meta.name });
    }
    if (method === 'POST' && u.pathname === '/upload/drive/v3/files') {
      const parts = parseMultipart(init.body, boundaryOf(headers));
      const meta = JSON.parse(parts[0].content.toString());
      const mimeType = /Content-Type: ([^\r\n;]+)/.exec(parts[1].headerText)[1];
      const id = `NEW-FILE-${++seq}`;
      children[meta.parents[0]] = [...(children[meta.parents[0]] ?? []), { id, name: meta.name, mimeType }];
      writes.push({ kind: 'create', id, name: meta.name, parent: meta.parents[0], data: parts[1].content });
      return json({ id, name: meta.name });
    }
    if (method === 'PATCH' && u.pathname.startsWith('/upload/drive/v3/files/')) {
      const id = decodeURIComponent(u.pathname.split('/').pop());
      const parts = parseMultipart(init.body, boundaryOf(headers));
      writes.push({ kind: 'update', id, data: parts[1].content });
      return json({ id, name: 'updated' });
    }
    throw new Error(`unexpected request in test: ${method} ${url}`);
  };
  return { fetch, calls, writes, children };
}

/** Any request that changes Drive (anything but a GET, and not the token exchange). */
const mutations = (f) => f.calls.filter((c) => c.method !== 'GET' && !c.url.startsWith(TOKEN_URL));

function sinks() {
  const out = [];
  const err = [];
  return {
    stdout: { write: (s) => out.push(s) },
    stderr: { write: (s) => err.push(s) },
    allText: () => [...out, ...err].join(''),
    report: () => JSON.parse(out.join('')),
    errText: () => err.join(''),
  };
}

const folderChild = (id, name) => ({ id, name, mimeType: FOLDER_MIME });
const fileChild = (id, name) => ({ id, name, mimeType: 'image/png' });

describe('season and concert folder names', () => {
  test('July 2026 is in the 2025-2026 season, because the season starts in August', () => {
    // Why: a July concert filed under the new season would land in the wrong parent folder.
    assert.equal(drv.seasonFolderName('2026-07-05'), '2025-2026 JHO Concerts');
    assert.equal(drv.seasonFolderName('2026-07-31'), '2025-2026 JHO Concerts');
    assert.equal(drv.concertFolderName('2026-07-05'), 'July 5 2026 Concert');
  });

  test('August starts the new season', () => {
    assert.equal(drv.seasonFolderName('2026-08-01'), '2026-2027 JHO Concerts');
  });

  test('December 9 2026 is in 2026-2027 and the day is unpadded', () => {
    assert.equal(drv.seasonFolderName(DEC9), '2026-2027 JHO Concerts');
    assert.equal(drv.concertFolderName(DEC9), 'December 9 2026 Concert');
  });

  test('the season does not change at the new year: Dec 31 2026 and Jan 15 2027 are both in 2026-2027', () => {
    // Why: the season key is not the calendar year. A January concert filed under 2027-2028 would be a wrong parent.
    assert.equal(drv.seasonFolderName('2026-12-31'), '2026-2027 JHO Concerts');
    assert.equal(drv.concertFolderName('2026-12-31'), 'December 31 2026 Concert');
    assert.equal(drv.seasonFolderName('2027-01-15'), '2026-2027 JHO Concerts');
    assert.equal(drv.concertFolderName('2027-01-15'), 'January 15 2027 Concert');
  });

  test('a malformed or impossible date is refused, so no folder name is guessed', () => {
    for (const bad of ['2026-02-30', '2026-13-01', '12/09/2026', '2026-12-9']) {
      assert.throws(() => drv.seasonFolderName(bad), /YYYY-MM-DD|real calendar date/, bad);
    }
  });
});

describe('findConcertFolder', () => {
  test('finds the one concert folder under the season parent, and reports its path', async () => {
    const f = fakeDrive({ [PARENT_2627]: [folderChild(CONCERT_FOLDER, 'December 9 2026 Concert')] });
    const found = await drv.findConcertFolder(DEC9, { fetch: f.fetch, token: async () => TOKEN });
    assert.equal(found.id, CONCERT_FOLDER);
    assert.equal(found.path, 'Leadership_Committee_Shared / 2026-2027 JHO Concerts / December 9 2026 Concert');
    // The listing must be of the season parent for that concert, not of any other folder, and must ask for
    // non-trashed items from all drives (a shared-drive folder is invisible without these flags).
    const list = new URL(f.calls[0].url);
    assert.equal(list.searchParams.get('q'), `'${PARENT_2627}' in parents and trashed = false`);
    assert.equal(list.searchParams.get('supportsAllDrives'), 'true');
    assert.equal(list.searchParams.get('includeItemsFromAllDrives'), 'true');
  });

  test('the season parent for a Jan 2027 concert is looked up from the 2026-2027 id, and the listing is filtered', async () => {
    const f = fakeDrive({ [PARENT_2627]: [folderChild('FOLDER-JAN15', 'January 15 2027 Concert')] });
    const found = await drv.findConcertFolder('2027-01-15', { fetch: f.fetch, token: async () => TOKEN, folders: FOLDERS });
    assert.equal(found.id, 'FOLDER-JAN15');
    assert.equal(new URL(f.calls[0].url).searchParams.get('q'), `'${PARENT_2627}' in parents and trashed = false`);
  });

  test('accepts a suffix: "July 5 2026 Concert - Outdoor" is the July 5 folder, under 2025-2026', async () => {
    const f = fakeDrive({ [PARENT_2526]: [folderChild('FOLDER-JUL5', 'July 5 2026 Concert - Outdoor')] });
    const found = await drv.findConcertFolder('2026-07-05', { fetch: f.fetch, token: async () => TOKEN });
    assert.equal(found.id, 'FOLDER-JUL5');
    assert.equal(found.season, '2025-2026 JHO Concerts');
  });

  test('zero matches is a "missing" error that names what was found, and never falls back to an adjacent date', async () => {
    // Why: the Dec 10 folder is another concert. Using it would put Dec 9 posters in Dec 10's folder.
    const f = fakeDrive({
      [PARENT_2627]: [
        folderChild('FOLDER-DEC10', 'December 10 2026 Concert'),
        folderChild('FOLDER-DEC19', 'December 19 2026 Concert'),
        folderChild('FOLDER-ARCH', 'December 9 2026 Concerts Archive'),
        folderChild('FOLDER-PAD', 'December 09 2026 Concert'),
      ],
    });
    await assert.rejects(drv.findConcertFolder(DEC9, { fetch: f.fetch, token: async () => TOKEN }), (err) => {
      assert.ok(err instanceof drv.ConcertFolderError);
      assert.equal(err.code, 'missing');
      assert.equal(err.wanted, 'December 9 2026 Concert');
      assert.equal(err.parentId, PARENT_2627);
      assert.match(err.message, /"December 10 2026 Concert"/);
      assert.match(err.message, /ask the user before creating it/);
      return true;
    });
  });

  test('a shortcut or a file with the concert name is not the concert folder', async () => {
    const f = fakeDrive({
      [PARENT_2627]: [
        { id: 'SC', name: 'December 9 2026 Concert', mimeType: 'application/vnd.google-apps.shortcut' },
        { id: 'PDF', name: 'December 9 2026 Concert', mimeType: 'application/pdf' },
      ],
    });
    await assert.rejects(drv.findConcertFolder(DEC9, { fetch: f.fetch, token: async () => TOKEN }), { code: 'missing' });
  });

  test('two matches are "ambiguous" and both are named, so nothing is picked', async () => {
    const f = fakeDrive({
      [PARENT_2627]: [
        folderChild('A', 'December 9 2026 Concert'),
        folderChild('B', 'December 9 2026 Concert - Outdoor'),
      ],
    });
    await assert.rejects(drv.findConcertFolder(DEC9, { fetch: f.fetch, token: async () => TOKEN }), (err) => {
      assert.equal(err.code, 'ambiguous');
      assert.match(err.message, /"December 9 2026 Concert"/);
      assert.match(err.message, /"December 9 2026 Concert - Outdoor"/);
      return true;
    });
  });

  test('Drive-provided text is cleaned before it reaches an error message: ANSI escapes, newlines, and length', async () => {
    // Why: a folder name is user-controlled text. An escape sequence or a newline in it must not reach a terminal
    // or forge a line in a log. The visible words are kept; only the control characters go.
    const ansi = 'December 9 2026 Concert - \x1b[31mRED\x1b[0m\nFORGED LOG LINE';
    const long = `Long ${'x'.repeat(300)}`;
    const f = fakeDrive({ [PARENT_2627]: [folderChild('A', ansi), folderChild('B', long)] });
    await assert.rejects(drv.findConcertFolder(DEC9, { fetch: f.fetch, token: async () => TOKEN, folders: FOLDERS }), (err) => {
      assert.equal(err.code, 'missing');
      assert.ok(!/[\x00-\x1f\x7f]/.test(err.message), 'control characters must not reach the message');
      assert.match(err.message, /FORGED LOG LINE/);
      assert.match(err.message, /x\.\.\."/, 'a long name is cut and marked');
      assert.ok(err.message.length < 600, 'the list stays bounded');
      return true;
    });
    // An HTTP error carries Google's message, which is also cleaned.
    const failing = async () => new Response(JSON.stringify({ error: { message: 'bad\x1b[2J\nnews' } }), { status: 403 });
    await assert.rejects(drv.listChildren(PARENT_2627, { fetch: failing, token: async () => TOKEN }), (err) => {
      // The escape byte is removed; the printable text after it stays, so nothing is silently rewritten.
      assert.match(err.message, /HTTP 403: bad\[2Jnews$/);
      return true;
    });
  });

  test('a season with no id in folders.json is an error, and no request is made', async () => {
    const f = fakeDrive({});
    await assert.rejects(
      drv.findConcertFolder('2027-12-09', { fetch: f.fetch, token: async () => TOKEN, folders: FOLDERS }),
      /no folder id for "2027-2028 JHO Concerts"/,
    );
    assert.equal(f.calls.length, 0);
  });

  test('listChildren follows every page, so a match on page two is not missed', async () => {
    const pages = [
      { files: [folderChild('P1', 'Something else')], nextPageToken: 'next' },
      { files: [folderChild(CONCERT_FOLDER, 'December 9 2026 Concert')] },
    ];
    const seen = [];
    const fetch = async (url) => {
      seen.push(new URL(url).searchParams.get('pageToken'));
      return json(pages[seen.length - 1]);
    };
    const found = await drv.findConcertFolder(DEC9, { fetch, token: async () => TOKEN, folders: FOLDERS });
    assert.equal(found.id, CONCERT_FOLDER);
    assert.deepEqual(seen, [null, 'next']);
  });
});

describe('uploadFile', () => {
  const localDuo = async (name = DUO_SET[0]) => (await fakeRepo()).dir + path.sep + name;

  test('uploads a new file into the folder as multipart, with shared-drive support', async () => {
    // Why: supportsAllDrives must be on, or a file in a shared-drive folder is not found or created.
    const f = fakeDrive({ [CONCERT_FOLDER]: [] });
    const result = await drv.uploadFile(CONCERT_FOLDER, await localDuo(), { fetch: f.fetch, token: async () => TOKEN });
    assert.equal(result.name, DUO_SET[0]);
    assert.equal(result.status, 'uploaded');
    assert.match(result.id, /^NEW-FILE-/);
    assert.equal(f.writes.length, 1);
    assert.equal(f.writes[0].parent, CONCERT_FOLDER);
    assert.equal(f.writes[0].name, DUO_SET[0]);
    assert.equal(f.writes[0].data.toString(), `bytes:${DUO_SET[0]}`);
    const post = f.calls.at(-1);
    assert.equal(post.method, 'POST');
    assert.equal(new URL(post.url).searchParams.get('supportsAllDrives'), 'true');
    assert.equal(new URL(post.url).searchParams.get('uploadType'), 'multipart');
  });

  test('a same-named file is refused by default, and nothing is written', async () => {
    // Why: an approved poster must not be overwritten without the user asking for it.
    const f = fakeDrive({ [CONCERT_FOLDER]: [fileChild('EXISTING', DUO_SET[0])] });
    const result = await drv.uploadFile(CONCERT_FOLDER, await localDuo(), { fetch: f.fetch, token: async () => TOKEN });
    assert.deepEqual(result, { name: DUO_SET[0], status: 'exists-skipped', id: 'EXISTING' });
    assert.equal(mutations(f).length, 0);
  });

  test('replace updates the existing file in place, under the same id', async () => {
    const f = fakeDrive({ [CONCERT_FOLDER]: [fileChild('EXISTING', DUO_SET[0])] });
    const result = await drv.uploadFile(CONCERT_FOLDER, await localDuo(), { replace: true, fetch: f.fetch, token: async () => TOKEN });
    assert.deepEqual(result, { name: DUO_SET[0], status: 'replaced', id: 'EXISTING' });
    assert.equal(f.writes.length, 1);
    assert.equal(f.writes[0].kind, 'update');
    assert.equal(f.writes[0].id, 'EXISTING');
    assert.equal(f.writes[0].data.toString(), `bytes:${DUO_SET[0]}`);
  });

  test('two same-named files stop the upload, since there is no telling which one a replace means', async () => {
    const f = fakeDrive({ [CONCERT_FOLDER]: [fileChild('X1', DUO_SET[0]), fileChild('X2', DUO_SET[0])] });
    await assert.rejects(
      drv.uploadFile(CONCERT_FOLDER, await localDuo(), { replace: true, fetch: f.fetch, token: async () => TOKEN }),
      /2 files named/,
    );
    assert.equal(mutations(f).length, 0);
  });

  test('a same-named Google shortcut is "name taken by a non-matching item" and is refused, with or without replace', async () => {
    // Why: replace would update the shortcut, or a Doc, as if it were the approved poster.
    const f = fakeDrive({ [CONCERT_FOLDER]: [{ id: 'SC', name: DUO_SET[0], mimeType: 'application/vnd.google-apps.shortcut' }] });
    for (const replace of [false, true]) {
      await assert.rejects(
        drv.uploadFile(CONCERT_FOLDER, await localDuo(), { replace, fetch: f.fetch, token: async () => TOKEN }),
        /name taken by a non-matching item.*application\/vnd\.google-apps\.shortcut.*not a image\/png/,
      );
    }
    assert.equal(mutations(f).length, 0);
  });

  test('a same-named Google Doc is refused too, and a PDF stored under a .png name is not the poster', async () => {
    const doc = fakeDrive({ [CONCERT_FOLDER]: [{ id: 'DOC', name: DUO_SET[0], mimeType: 'application/vnd.google-apps.document' }] });
    await assert.rejects(drv.uploadFile(CONCERT_FOLDER, await localDuo(), { replace: true, fetch: doc.fetch, token: async () => TOKEN }), /name taken by a non-matching item/);
    const pdfAsPng = fakeDrive({ [CONCERT_FOLDER]: [{ id: 'PDF', name: DUO_SET[0], mimeType: 'application/pdf' }] });
    await assert.rejects(drv.uploadFile(CONCERT_FOLDER, await localDuo(), { replace: true, fetch: pdfAsPng.fetch, token: async () => TOKEN }), /name taken by a non-matching item/);
    assert.equal(mutations(doc).length + mutations(pdfAsPng).length, 0);
  });

  test('a PDF is matched by application/pdf, so a same-named PDF is the file a replace updates', async () => {
    const pdf = DUO_SET.find((n) => n.endsWith('Online.pdf'));
    const f = fakeDrive({ [CONCERT_FOLDER]: [{ id: 'PDF-1', name: pdf, mimeType: 'application/pdf' }] });
    const result = await drv.uploadFile(CONCERT_FOLDER, await localDuo(pdf), { replace: true, fetch: f.fetch, token: async () => TOKEN });
    assert.deepEqual({ status: result.status, id: result.id }, { status: 'replaced', id: 'PDF-1' });
  });

  test('file bytes that look like multipart framing (CRLF, "--", 0xFF, a fake boundary) are uploaded exactly', async () => {
    // Why: the multipart body is built by hand. A byte-level slip would corrupt a poster with no error from Drive.
    const bytes = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe, 0x00]),
      Buffer.from('\r\n--jho-fake-boundary\r\n--\r\n'),
      Buffer.from([0xff, 0x0d, 0x0a, 0x0d, 0x0a, 0x80, 0x0d, 0x0a]),
    ]);
    const { dir } = await fakeRepo([DUO_SET[0]]);
    await writeFile(path.join(dir, DUO_SET[0]), bytes);
    const f = fakeDrive({ [CONCERT_FOLDER]: [] });
    await drv.uploadFile(CONCERT_FOLDER, path.join(dir, DUO_SET[0]), { fetch: f.fetch, token: async () => TOKEN });
    assert.equal(f.writes.length, 1);
    assert.ok(f.writes[0].data.equals(bytes), 'the uploaded bytes must equal the file, byte for byte');
  });

  test('a folder with the same name is not a file match', async () => {
    const f = fakeDrive({ [CONCERT_FOLDER]: [folderChild('DIR', DUO_SET[0])] });
    const result = await drv.uploadFile(CONCERT_FOLDER, await localDuo(), { fetch: f.fetch, token: async () => TOKEN });
    assert.equal(result.status, 'uploaded');
  });

  test('only .png and .pdf are uploaded', async () => {
    const repo = await fakeRepo(['notes.html']);
    const f = fakeDrive({ [CONCERT_FOLDER]: [] });
    await assert.rejects(
      drv.uploadFile(CONCERT_FOLDER, path.join(repo.dir, 'notes.html'), { fetch: f.fetch, token: async () => TOKEN }),
      /only .png and .pdf/,
    );
  });
});

describe('selectPosterFiles and resolvePosterFolder', () => {
  test('selects exactly the six Duo files: the Web PNG, IG, story and social notes are left out', () => {
    // Why: the Web PNG is 1000 px for the event page. Uploading it as the poster would ship the wrong file.
    const sel = selectPosterFiles(DEC9, [...DUO_SET, ...EXTRA, `${DUO_SET[0]}.bak`]);
    assert.equal(sel.variant, 'Duo');
    assert.deepEqual(sel.files, DUO_SET);
    assert.equal(sel.files.length, 6);
    assert.ok(!sel.files.some((n) => n.endsWith('_Web.png')));
  });

  test('a Solo set is selected as Solo', () => {
    assert.equal(selectPosterFiles(DEC9, posterFileNames(DEC9, 'Solo')).variant, 'Solo');
  });

  test('a folder with no poster set is refused', () => {
    assert.throws(() => selectPosterFiles(DEC9, EXTRA), /no poster files for 2026-12-09/);
  });

  test('a partial set is refused and names the missing file', () => {
    const names = DUO_SET.filter((n) => !n.endsWith('Print-BW.pdf'));
    assert.throws(() => selectPosterFiles(DEC9, names), /incomplete, missing: JHO_2026-12-09_Poster-Duo_Print-BW.pdf/);
  });

  test('two variants in one folder are refused, since the upload would mix two concerts\' posters', () => {
    assert.throws(
      () => selectPosterFiles(DEC9, [...DUO_SET, ...posterFileNames(DEC9, 'Trio')]),
      /more than one variant/,
    );
  });

  test('the poster folder resolves inside pr/', async () => {
    const { repo, dir } = await fakeRepo();
    assert.equal(await resolvePosterFolder(DEC9, { repo }), await realpath(dir));
  });

  test('a pr/ folder that is a symlink to somewhere outside pr/ is refused', async () => {
    // Why: a link out of pr/ would upload a folder the repo does not own.
    const outside = await scratchDir('jho-upload-outside-');
    for (const n of DUO_SET) await writeFile(path.join(outside, n), 'x');
    const repo = await scratchDir('jho-upload-linked-');
    await mkdir(path.join(repo, 'pr'), { recursive: true });
    await symlink(outside, path.join(repo, 'pr', DEC9_DIR));
    await assert.rejects(resolvePosterFolder(DEC9, { repo }), /directly inside pr\//);
  });

  test('a missing poster folder says to build the posters first', async () => {
    const repo = await scratchDir('jho-upload-empty-');
    await mkdir(path.join(repo, 'pr'), { recursive: true });
    await assert.rejects(resolvePosterFolder(DEC9, { repo }), /build the posters first/);
  });
});

describe('CLI main', () => {
  const folderFor = (children = []) => ({ [PARENT_2627]: [folderChild(CONCERT_FOLDER, 'December 9 2026 Concert')], [CONCERT_FOLDER]: children });

  test('dry-run lists the folder (name, id, path) and the six files, and makes no upload, update or folder creation', async () => {
    // Why: the dry run is what Claude shows the user before anything is written to Drive.
    const { repo } = await fakeRepo();
    const f = fakeDrive(folderFor());
    const io = sinks();
    const code = await main(['--iso', DEC9, '--dry-run'], { repo, fetch: f.fetch, token: async () => TOKEN, ...io });
    assert.equal(code, 0);
    const rep = io.report();
    assert.equal(rep.dryRun, true);
    assert.equal(rep.variant, 'Duo');
    assert.deepEqual(rep.folder, {
      name: 'December 9 2026 Concert',
      id: CONCERT_FOLDER,
      path: 'Leadership_Committee_Shared / 2026-2027 JHO Concerts / December 9 2026 Concert',
      wouldCreate: false,
      created: false,
    });
    assert.deepEqual(rep.files.map((x) => x.name), DUO_SET);
    assert.ok(rep.files.every((x) => x.status === 'would-upload'));
    assert.equal(mutations(f).length, 0);
  });

  test('dry-run reports a same-named file as refused, and as replaced with --replace', async () => {
    const { repo } = await fakeRepo();
    const f = fakeDrive(folderFor([fileChild('EXISTING', DUO_SET[0])]));
    const io = sinks();
    await main(['--iso', DEC9, '--dry-run'], { repo, fetch: f.fetch, token: async () => TOKEN, ...io });
    assert.equal(io.report().files[0].status, 'would-skip-exists');
    const io2 = sinks();
    await main(['--iso', DEC9, '--dry-run', '--replace'], { repo, fetch: f.fetch, token: async () => TOKEN, ...io2 });
    assert.equal(io2.report().files[0].status, 'would-replace');
    assert.equal(mutations(f).length, 0);
  });

  test('a real run uploads the six approved files to the concert folder, in order, and never the Web PNG', async () => {
    const { repo } = await fakeRepo();
    const f = fakeDrive(folderFor());
    const io = sinks();
    const code = await main(['--iso', DEC9], { repo, fetch: f.fetch, token: async () => TOKEN, ...io });
    assert.equal(code, 0);
    assert.deepEqual(f.writes.map((w) => w.name), DUO_SET);
    assert.ok(f.writes.every((w) => w.parent === CONCERT_FOLDER));
    assert.ok(io.report().files.every((x) => x.status === 'uploaded'));
    assert.equal(io.errText(), '');
  });

  test('a same-named file is skipped, the rest upload, and the run exits 1 with a note to use --replace', async () => {
    const { repo } = await fakeRepo();
    const f = fakeDrive(folderFor([fileChild('EXISTING', DUO_SET[0])]));
    const io = sinks();
    const code = await main(['--iso', DEC9], { repo, fetch: f.fetch, token: async () => TOKEN, ...io });
    assert.equal(code, 1);
    const statuses = io.report().files.map((x) => x.status);
    assert.equal(statuses[0], 'exists-skipped');
    assert.ok(statuses.slice(1).every((s) => s === 'uploaded'));
    assert.equal(f.writes.length, 5);
    assert.match(io.errText(), /--replace/);
  });

  test('--replace updates the existing file and uploads the rest', async () => {
    const { repo } = await fakeRepo();
    const f = fakeDrive(folderFor([fileChild('EXISTING', DUO_SET[0])]));
    const io = sinks();
    const code = await main(['--iso', DEC9, '--replace'], { repo, fetch: f.fetch, token: async () => TOKEN, ...io });
    assert.equal(code, 0);
    assert.equal(io.report().files[0].status, 'replaced');
    assert.equal(f.writes[0].kind, 'update');
    assert.equal(f.writes[0].id, 'EXISTING');
    assert.equal(f.writes[0].data.toString(), `bytes:${DUO_SET[0]}`);
    const patch = f.calls.find((c) => c.method === 'PATCH');
    assert.equal(new URL(patch.url).searchParams.get('supportsAllDrives'), 'true');
    assert.equal(f.writes.length, 6);
  });

  test('a same-named shortcut stops the run at that file with status error, and nothing is written', async () => {
    const { repo } = await fakeRepo();
    const f = fakeDrive(folderFor([{ id: 'SC', name: DUO_SET[0], mimeType: 'application/vnd.google-apps.shortcut' }]));
    const io = sinks();
    const code = await main(['--iso', DEC9, '--replace'], { repo, fetch: f.fetch, token: async () => TOKEN, ...io });
    assert.equal(code, 1);
    const [first] = io.report().files;
    assert.equal(first.status, 'error');
    assert.match(first.message, /name taken by a non-matching item/);
    assert.equal(f.writes.length, 0);
  });

  test('a missing concert folder stops the run before any write, and asks the user', async () => {
    // Why: the posters must not go into a folder the user did not confirm, and no folder is created silently.
    const { repo } = await fakeRepo();
    const f = fakeDrive({ [PARENT_2627]: [] });
    const io = sinks();
    await assert.rejects(main(['--iso', DEC9], { repo, fetch: f.fetch, token: async () => TOKEN, ...io }), (err) => {
      assert.equal(err.code, 'missing');
      assert.match(err.message, /ask the user/);
      return true;
    });
    assert.equal(mutations(f).length, 0);
    assert.equal(io.allText(), '');
  });

  test('--create-folder creates "December 9 2026 Concert" under the season parent and uploads into it', async () => {
    const { repo } = await fakeRepo();
    const f = fakeDrive({ [PARENT_2627]: [] });
    const io = sinks();
    const code = await main(['--iso', DEC9, '--create-folder'], { repo, fetch: f.fetch, token: async () => TOKEN, ...io });
    assert.equal(code, 0);
    assert.equal(f.writes[0].kind, 'folder');
    assert.equal(f.writes[0].name, 'December 9 2026 Concert');
    assert.equal(f.writes[0].parent, PARENT_2627);
    assert.equal(f.writes[0].mimeType, FOLDER_MIME);
    const newId = f.writes[0].id;
    assert.ok(f.writes.slice(1).every((w) => w.parent === newId));
    assert.equal(io.report().folder.created, true);
  });

  test('--dry-run with --create-folder describes the folder it would create, and creates nothing', async () => {
    const { repo } = await fakeRepo();
    const f = fakeDrive({ [PARENT_2627]: [] });
    const io = sinks();
    const code = await main(['--iso', DEC9, '--dry-run', '--create-folder'], { repo, fetch: f.fetch, token: async () => TOKEN, ...io });
    assert.equal(code, 0);
    assert.equal(io.report().folder.wouldCreate, true);
    assert.equal(io.report().folder.name, 'December 9 2026 Concert');
    assert.equal(mutations(f).length, 0);
  });

  test('a missing --iso, an unknown flag and an impossible date are refused before any request', async () => {
    const f = fakeDrive({});
    const deps = { repo: await fakeRepo().then((r) => r.repo), fetch: f.fetch, token: async () => TOKEN, ...sinks() };
    await assert.rejects(main([], deps), /--iso/);
    await assert.rejects(main(['--iso', DEC9, '--force'], deps), /unknown argument: --force/);
    await assert.rejects(main(['--iso', '2026-02-30'], deps), /real calendar date/);
    assert.equal(f.calls.length, 0);
  });

  test('the Drive token is never printed: not in stdout, stderr, the assertion, or the key', async () => {
    // Why: the token and the signed assertion grant Drive access to the account. A log line would leak them.
    const dir = await scratchDir('jho-upload-key-');
    const keyFile = path.join(dir, 'service-account.json');
    await writeFile(keyFile, JSON.stringify({ client_email: 'poster-test@example.invalid', private_key: privateKey }), { mode: 0o600 });
    const { repo } = await fakeRepo();
    const f = fakeDrive(folderFor());
    const io = sinks();
    const code = await main(['--iso', DEC9], { repo, keyFile, fetch: f.fetch, ...io });
    assert.equal(code, 0);
    const tokenCall = f.calls.find((c) => c.url.startsWith(TOKEN_URL));
    const assertion = new URLSearchParams(String(tokenCall.body)).get('assertion');
    const keyLine = privateKey.split('\n')[1];
    const everything = io.allText();
    assert.ok(!everything.includes(TOKEN), 'access token printed');
    assert.ok(!everything.includes(assertion), 'assertion printed');
    assert.ok(!everything.includes(keyLine), 'key material printed');
    // The minted token is what authorises the Drive calls.
    assert.ok(f.calls.filter((c) => !c.url.startsWith(TOKEN_URL)).every((c) => c.headers.authorization === `Bearer ${TOKEN}`));
  });

  test('a Drive error is reported with its status and without the token', async () => {
    const dir = await scratchDir('jho-upload-err-');
    const keyFile = path.join(dir, 'service-account.json');
    await writeFile(keyFile, JSON.stringify({ client_email: 'poster-test@example.invalid', private_key: privateKey }), { mode: 0o600 });
    const { repo } = await fakeRepo();
    const fetch = async (url, init = {}) => {
      if (url.startsWith(TOKEN_URL)) return json({ access_token: TOKEN, expires_in: 3600 });
      return new Response(JSON.stringify({ error: { message: 'The user does not have sufficient permissions.' } }), { status: 403 });
    };
    await assert.rejects(main(['--iso', DEC9], { repo, keyFile, fetch, ...sinks() }), (err) => {
      assert.match(err.message, /HTTP 403: The user does not have sufficient permissions/);
      assert.ok(!err.message.includes(TOKEN));
      return true;
    });
  });
});

describe('token minting (jho-drive)', () => {
  async function keyFileWith(content) {
    const dir = await scratchDir('jho-drive-key-');
    const file = path.join(dir, 'service-account.json');
    await writeFile(file, content, { mode: 0o600 });
    return file;
  }
  const goodKey = () => JSON.stringify({ client_email: 'poster-test@example.invalid', private_key: privateKey });

  test('the assertion is an RS256 JWT that impersonates chad.tindel@jhorchestra.org with the Drive scope', async () => {
    // Why: the wrong subject is rejected by Google (jho.com returns invalid_grant), and a wrong scope is refused.
    const keyFile = await keyFileWith(goodKey());
    const f = fakeDrive({});
    const nowMs = 1_800_000_000_000;
    const token = await drv.mintAccessToken({ keyFile, fetch: f.fetch, nowMs });
    assert.equal(token, TOKEN);
    const call = f.calls[0];
    assert.equal(call.method, 'POST');
    assert.equal(call.url, TOKEN_URL);
    assert.equal(new URLSearchParams(String(call.body)).get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer');
    const assertion = new URLSearchParams(String(call.body)).get('assertion');
    const [h, p, s] = assertion.split('.');
    assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url').toString()), { alg: 'RS256', typ: 'JWT' });
    const claims = JSON.parse(Buffer.from(p, 'base64url').toString());
    assert.equal(claims.iss, 'poster-test@example.invalid');
    assert.equal(claims.sub, 'chad.tindel@jhorchestra.org');
    assert.equal(claims.scope, 'https://www.googleapis.com/auth/drive');
    assert.equal(claims.aud, TOKEN_URL);
    assert.equal(claims.iat, 1_800_000_000);
    assert.equal(claims.exp - claims.iat, 3600);
    const verifier = createVerify('RSA-SHA256').update(`${h}.${p}`);
    assert.ok(verifier.verify(publicKey, Buffer.from(s, 'base64url')), 'signature must verify with the public key');
  });

  test('a refused token request throws with the reason, and not the assertion', async () => {
    const keyFile = await keyFileWith(goodKey());
    const f = fakeDrive({}, { tokenStatus: 400 });
    await assert.rejects(drv.mintAccessToken({ keyFile, fetch: f.fetch }), (err) => {
      assert.match(err.message, /HTTP 400 \(invalid_grant: test refusal\)/);
      const assertion = new URLSearchParams(String(f.calls[0].body)).get('assertion');
      assert.ok(!err.message.includes(assertion));
      return true;
    });
  });

  test('an unparseable key file does not echo its contents, which hold the private key', async () => {
    const keyFile = await keyFileWith('{"private_key": "PRIVATE-KEY-FRAGMENT-XYZ"');
    await assert.rejects(drv.mintAccessToken({ keyFile, fetch: fakeDrive({}).fetch }), (err) => {
      assert.match(err.message, /not valid JSON/);
      assert.ok(!err.message.includes('PRIVATE-KEY-FRAGMENT'));
      return true;
    });
  });

  test('a key readable by group or others draws a stderr warning, the key is still used, and the key is not printed', async () => {
    // Why: a world-readable service-account key is a credential exposure. Warn, but do not refuse the run.
    const keyFile = await keyFileWith(goodKey());
    await chmod(keyFile, 0o644);
    const lines = [];
    const f = fakeDrive({});
    const token = await drv.mintAccessToken({ keyFile, fetch: f.fetch, stderr: { write: (s) => lines.push(s) } });
    assert.equal(token, TOKEN);
    const warned = lines.join('');
    assert.match(warned, /readable by other users \(mode 644\)/);
    assert.match(warned, /chmod 600/);
    assert.ok(!warned.includes('BEGIN PRIVATE KEY'));
  });

  test('a key that only its owner can read draws no warning', async () => {
    const keyFile = await keyFileWith(goodKey());
    await chmod(keyFile, 0o600);
    const lines = [];
    await drv.mintAccessToken({ keyFile, fetch: fakeDrive({}).fetch, stderr: { write: (s) => lines.push(s) } });
    assert.equal(lines.join(''), '');
  });

  test('tokenProvider mints once and reuses the token, and does not cache a failed mint', async () => {
    const keyFile = await keyFileWith(goodKey());
    let fail = true;
    let posts = 0;
    const fetch = async (url, init) => {
      posts++;
      if (fail) {
        fail = false;
        return json({ error: 'temporarily_unavailable' }, 500);
      }
      return fakeDrive({}).fetch(url, init);
    };
    const token = drv.tokenProvider({ keyFile, fetch });
    await assert.rejects(token(), /HTTP 500/);
    assert.equal(await token(), TOKEN);
    assert.equal(await token(), TOKEN);
    assert.equal(posts, 2, 'one failed mint, one successful mint, then the cached token');
  });
});

describe('entry point', () => {
  test('running the file with no arguments exits 1 with the --iso message, and makes no request', async () => {
    try {
      await execFileAsync(process.execPath, [CLI]);
      assert.fail('expected a non-zero exit');
    } catch (err) {
      assert.equal(err.code, 1);
      assert.match(err.stderr, /upload-posters: --iso/);
    }
  });
});
