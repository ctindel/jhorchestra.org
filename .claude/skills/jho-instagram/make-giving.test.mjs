/**
 * Tests for make-giving.mjs and qr.mjs. Unit level: no browser. The rendered PNGs are checked by the CLI run
 * (overflow and safe-zone checks, size check) and by decoding the QR with a real reader (macOS Vision, see SKILL.md).
 * Run: node --test .claude/skills/jho-instagram/make-giving.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertGivingDay, boundsProblems, buildGiving, checkGiveUrl, GIVE_LABEL, GIVE_URL, GT_HEART_NATIVE_W, GT_LOGO_FILES, GT_LOGO_NATIVE, inkPlan,
  logoProblems, renderGiving, resolveGivingOutDir,
  STORY_BOTTOM_OUT, STORY_QR, STORY_SAFE_BOTTOM_OUT, STORY_SAFE_TOP_OUT,
} from './make-giving.mjs';
import { overflowProblems, STORY } from './make-instagram.mjs';
import { encodeQr, formatBits, qrSvg, rsGenerator, rsRemainder } from './qr.mjs';
import { renderPage } from '../jho-render/render.mjs';
import { measureInk } from './ink.mjs';
import { DEFAULT_COPY } from '../jho-gofundme-campaign/campaign.mjs';

const DSP = '../design-system';
/** The public campaign page. Expected to be the link to publish once the user confirms it. */
/** The organizer dashboard link. Used only to exercise the guard. It is never the default. */
const MANAGE_URL = 'https://www.gofundme.com/manage/jhorchestra-20262027-season';
const REPO = fileURLToPath(new URL('../../..', import.meta.url));

/** Reads the 15 format bits back from the matrix, first copy (ISO 18004 Figure 25 positions). */
function readFormatFirst(m) {
  const bit = (i) => {
    if (i <= 5) return m[i][8];
    if (i === 6) return m[7][8];
    if (i === 7) return m[8][8];
    if (i === 8) return m[8][7];
    return m[8][14 - i];
  };
  let w = 0;
  for (let i = 0; i < 15; i++) w |= (bit(i) ? 1 : 0) << i;
  return w;
}

/** Alpha^n in GF(256) with the QR polynomial 0x11D, computed independently of qr.mjs. */
function alphaPow(n) {
  let v = 1;
  for (let i = 0; i < n; i++) {
    v <<= 1;
    if (v & 0x100) v ^= 0x11d;
  }
  return v;
}

/** SHA-256 over the module matrix, one line per row, 1 = dark. */
function matrixHash(url) {
  const { modules } = encodeQr(url);
  return createHash('sha256').update(modules.map((r) => r.map((b) => (b ? '1' : '0')).join('')).join('\n')).digest('hex');
}

/* ───────────────────────── QR encoder ───────────────────────── */

test('Reed-Solomon: data followed by its ECC leaves a zero remainder', () => {
  // Why: every error-correction codeword must be consistent with the generator, or scanners reject the code.
  const gen = rsGenerator(16);
  let seed = 7;
  for (let trial = 0; trial < 20; trial++) {
    const data = Array.from({ length: 27 }, () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed & 0xff;
    });
    const ecc = rsRemainder(data, gen);
    assert.deepEqual(rsRemainder([...data, ...ecc], gen), new Array(16).fill(0));
  }
});

test('RS generator for 10 ECC codewords matches the ISO 18004 Annex A coefficients (known answer)', () => {
  // Why: the generator is what makes the ECC decodable by a standard reader. This checks it against the published
  // table, in exponent form: x^10 + a^251 x^9 + a^67 x^8 + a^46 x^7 + a^61 x^6 + a^118 x^5 + a^70 x^4 + a^64 x^3
  // + a^94 x^2 + a^32 x + a^45.
  const exponents = [251, 67, 46, 61, 118, 70, 64, 94, 32, 45];
  assert.deepEqual(rsGenerator(10), exponents.map(alphaPow));
});

test('format bits: the known constants for level M, masks 0, 1 and 7', () => {
  // Why: these are the words every reader expects for level M. A change to the BCH or XOR step breaks scanning.
  assert.equal(formatBits(0), 0x5412);
  assert.equal(formatBits(1), 0x5125);
  assert.equal(formatBits(7), 0x4aa0);
});

test('the mask the encoder reports is the one read back from the format bits in the matrix', () => {
  // Why: a reader undoes the mask from these bits. If they disagree with the data, every module flips and the code fails.
  for (const url of [MANAGE_URL, GIVE_URL]) {
    const { modules, mask } = encodeQr(url);
    assert.ok(mask >= 0 && mask <= 7);
    assert.equal(readFormatFirst(modules), formatBits(mask));
  }
});

test('format information is a valid BCH codeword and both copies agree', () => {
  const { modules: m, size: N } = encodeQr(MANAGE_URL);
  const second = (() => {
    let w = 0;
    for (let i = 0; i < 8; i++) w |= (m[8][N - 1 - i] ? 1 : 0) << i;
    for (let i = 8; i < 15; i++) w |= (m[N - 15 + i][8] ? 1 : 0) << i;
    return w;
  })();
  const valid = new Set(Array.from({ length: 8 }, (_, k) => formatBits(k)));
  assert.ok(valid.has(readFormatFirst(m)));
  assert.equal(readFormatFirst(m), second);
});

test('the GoFundMe link encodes as version 4 (33 modules), the smallest that fits 54 bytes at level M', () => {
  // Why: version 3 holds 42 bytes at level M, so an off-by-one there would silently change the symbol size.
  const { version, size } = encodeQr(GIVE_URL);
  assert.equal(new TextEncoder().encode(GIVE_URL).length, 54);
  assert.equal(version, 4);
  assert.equal(size, 33);
});

test('finder patterns, separators and timing patterns are where ISO 18004 puts them', () => {
  // Why: a reader locates the code by these. A misplaced finder means no scan at all.
  const { modules: m, size: N } = encodeQr(GIVE_URL);
  for (let i = 0; i < 7; i++) {
    assert.equal(m[0][i], true, `top row of top-left finder, col ${i}`);
    assert.equal(m[6][i], true, `bottom row of top-left finder, col ${i}`);
    assert.equal(m[i][0], true, `left column of top-left finder, row ${i}`);
  }
  assert.equal(m[1][1], false, 'inner ring of the finder is light');
  assert.equal(m[3][3], true, 'finder centre is dark');
  assert.equal(m[0][7], false, 'separator to the right of the top-left finder is light');
  assert.equal(m[N - 1][0], true, 'bottom-left finder: outer ring is dark');
  assert.equal(m[N - 8][3], false, 'separator above the bottom-left finder is light');
  for (let i = 8; i < N - 8; i++) {
    assert.equal(m[6][i], i % 2 === 0, `horizontal timing at col ${i}`);
    assert.equal(m[i][6], i % 2 === 0, `vertical timing at row ${i}`);
  }
});

test('golden hash of the module matrix, for the given link and the public link', () => {
  // Why: any change to the encoder shows up here. The rendered PNGs of the GIVE_URL matrix were decoded by macOS Vision
  // to the exact URL when this was recorded. A change must be re-verified with a decoder, not just re-hashed.
  assert.equal(matrixHash(MANAGE_URL), 'a965455915ba407b633c2591a5de86b242623e1231a0e25991dc7e2323711d57');
  assert.equal(matrixHash(GIVE_URL), '2e4ee41f483b5c7cece0eadf03f4d9f96ff4c437f6c8f888af7d877bfc604afa');
});

test('text longer than version 6 at level M is refused, not encoded wrong', () => {
  assert.throws(() => encodeQr('x'.repeat(107)), /does not fit version 6.*max 106 bytes/);
  assert.doesNotThrow(() => encodeQr('x'.repeat(106)));
});

test('qrSvg puts a 4-module quiet zone around the symbol, and escapes caller colours', () => {
  // Why: no quiet zone and readers miss the code. Dark-on-light is what the paper plate guarantees. Colours and style
  // are attribute values, so a quote in them must not break out of the attribute.
  // 33 modules (version 4) plus the 4-module quiet zone on each side is 41.
  const svg = qrSvg(GIVE_URL, { ink: 'var(--jho-ink)', paper: 'var(--jho-paper)' });
  assert.match(svg, /viewBox="0 0 41 41"/);
  assert.match(svg, /<rect width="41" height="41" style="fill:var\(--jho-paper\)"\/>/);
  assert.match(svg, /<path style="fill:var\(--jho-ink\)"/);
  assert.match(svg, /shape-rendering="crispEdges"/);
  const hostile = qrSvg(GIVE_URL, { ink: 'red" onload="x', paper: '#fff' });
  assert.doesNotMatch(hostile, /onload="x/);
  assert.match(hostile, /fill:red&quot; onload=&quot;x/);
});

/* ───────────────────────── link guard ───────────────────────── */

test('the /manage/ organizer link is refused unless explicitly allowed', () => {
  // Why: the brief's link is the organizer dashboard. A graphic that sends donors there is wrong, so this is loud.
  assert.throws(() => checkGiveUrl(MANAGE_URL), /organizer dashboard link \(\/manage\/\).*--allow-manage-url/);
  assert.equal(checkGiveUrl(MANAGE_URL, { allowManage: true }), MANAGE_URL);
});

test('the public /f/ link passes without any flag', () => {
  assert.equal(checkGiveUrl(GIVE_URL), GIVE_URL);
});

test('the link must be https on gofundme.com', () => {
  assert.throws(() => checkGiveUrl('http://www.gofundme.com/f/x'), /must be https/);
  assert.throws(() => checkGiveUrl('https://example.com/f/x'), /must be on gofundme\.com/);
  assert.throws(() => checkGiveUrl('https://gofundme.com.evil.test/f/x'), /must be on gofundme\.com/);
  assert.throws(() => checkGiveUrl('not a url'), /not a URL/);
  assert.equal(checkGiveUrl('https://gofundme.com/f/x'), 'https://gofundme.com/f/x');
});

test('the output folder must resolve inside <repo>/pr/', async () => {
  // Why: generated files must never land in the design system or elsewhere in the repo.
  await assert.rejects(resolveGivingOutDir(path.join(REPO, '.claude')), /must be inside/);
  await assert.rejects(resolveGivingOutDir(path.join(REPO, 'design-system')), /must be inside|design-system/);
  const ok = await resolveGivingOutDir(path.join(REPO, 'pr', 'scratch-check'));
  assert.equal(ok, path.join(REPO, 'pr', 'scratch-check'));
});

/* ───────────────────────── content rules ───────────────────────── */

test('the default link is the confirmed public /f/ URL, and the visible label is gofundme.com', () => {
  // Pins the link the brief gave. Changing it is a deliberate edit, and the guard above applies to it.
  assert.equal(GIVE_URL, 'https://www.gofundme.com/f/jhorchestra-20262027-season');
  assert.equal(GIVE_LABEL, 'gofundme.com');
});

test('Giving Tuesday is a Tuesday (2026-12-01), and a wrong date fails loudly', () => {
  assert.doesNotThrow(() => assertGivingDay('2026-12-01'));
  assert.throws(() => assertGivingDay('2026-12-02'), /is not a Tuesday/);
});

test('four graphics at the exact output sizes, with the variant copy and no invented figures', () => {
  const graphics = buildGiving(DSP);
  const byKey = Object.fromEntries(graphics.map((g) => [g.key, g]));
  assert.deepEqual(Object.keys(byKey).sort(), ['A-1x1', 'A-9x16', 'B-1x1', 'B-9x16']);
  assert.equal(`${byKey['A-1x1'].outW}x${byKey['A-1x1'].outH}`, '1080x1080');
  assert.equal(`${byKey['B-1x1'].outW}x${byKey['B-1x1'].outH}`, '1080x1080');
  assert.equal(`${byKey['A-9x16'].outW}x${byKey['A-9x16'].outH}`, '1080x1920');
  assert.equal(`${byKey['B-9x16'].outW}x${byKey['B-9x16'].outH}`, '1080x1920');

  assert.match(byKey['A-1x1'].html, /Giving Tuesday/);
  assert.match(byKey['B-1x1'].html, /Help us reach <span[^>]*>\$10,000<\/span> for the 2026–2027 season/);
  for (const g of graphics) {
    assert.match(g.html, /The Jackson Heights Beautification Group Presents/i, `${g.key} carries the presenter line`);
    assert.match(g.html, /gofundme\.com/, `${g.key} shows the link text`);
    assert.match(g.html, /<svg[^>]*shape-rendering="crispEdges"/, `${g.key} carries the QR`);
    assert.doesNotMatch(g.html, /undefined|NaN/, `${g.key} has no leaked placeholder`);
    assert.doesNotMatch(g.html, /raised so far|progress bar|progress/i, `${g.key} shows no progress or raised-so-far figure`);
  }
});

test('the only dollar figure on any graphic is $10,000', () => {
  // Why: no raised-so-far amount, no invented statistic. Any other dollar amount would be a claim nobody supplied.
  for (const g of buildGiving(DSP)) {
    const figures = g.html.match(/\$[0-9][0-9,.]*/g) ?? [];
    assert.ok(figures.length >= 1, `${g.key} shows the goal`);
    for (const f of figures) assert.equal(f, '$10,000', `${g.key} dollar figure`);
  }
});

test('the QR in each graphic is built from the link passed in', () => {
  // Why: the link that ends up in the page must be the one the caller validated.
  const qrFor = (url) => qrSvg(url, { ink: 'var(--jho-ink)', paper: 'var(--jho-paper)', style: 'width:100%;height:100%' });
  for (const g of buildGiving(DSP, GIVE_URL)) {
    assert.ok(g.html.includes(qrFor(GIVE_URL)), `${g.key} encodes the public link`);
    assert.ok(!g.html.includes(qrFor(MANAGE_URL)), `${g.key} does not encode the dashboard link`);
  }
});

test('squares say "Link in bio"; stories do not, and stories leave an empty sticker area with "Tap to give"', () => {
  for (const g of buildGiving(DSP)) {
    if (g.ratio === '1x1') {
      assert.match(g.html, /Link in bio/, `${g.key} says Link in bio`);
    } else {
      assert.doesNotMatch(g.html, /Link in bio/i, `${g.key} does not say Link in bio`);
      assert.match(g.html, /Tap to give/, `${g.key} says Tap to give`);
      // The zone must be an empty element (no text, no children) so the sticker has a clear area.
      assert.match(g.html, /<div data-sticker-zone="420x160" style="[^"]*"><\/div>/, `${g.key} has an empty 420x160 sticker zone`);
    }
  }
});

test('the story QR is 340 output px or larger, and at least 4 px per module (with the quiet zone)', () => {
  // Why: a phone reads the story QR at the display size. Below 4 px per module the scan fails. The user asked for
  // about 340 px, the largest code on the graphic. The module count comes from the encoder, plus the 4-module quiet zone.
  const modules = encodeQr(GIVE_URL).size + 8;
  const outPx = (STORY_QR * STORY.outW) / STORY.cssW;
  assert.ok(outPx >= 340, `story QR is ${outPx.toFixed(1)} output px`);
  assert.ok(outPx / modules >= 4, `story QR is ${(outPx / modules).toFixed(2)} px per module`);
});

test('story content spans 215 to 1665 output px: top safe zone 215, bottom safe zone 255, sticker ends at 1665', () => {
  // Why: Instagram draws its header over the top of a story and its reply bar over the bottom. The 215 top and 255
  // bottom come from the user's layout decision; they are the only story zones, so changing them is a deliberate edit.
  // The sticker zone is the last block, and it must end inside the bottom zone, not on it.
  assert.equal(STORY_SAFE_TOP_OUT, 215);
  assert.equal(STORY_SAFE_BOTTOM_OUT, 255);
  assert.equal(STORY_BOTTOM_OUT, STORY.outH - 255);
  assert.equal(STORY_BOTTOM_OUT, 1665);
});

/* ───────────────────────── page checks ───────────────────────── */

test('boundsProblems flags a box outside the inset and passes one inside (fake page)', async () => {
  // The check runs in the page. A fake document stands in for it, so the geometry can be pinned without a browser.
  const artRect = { left: 0, top: 0, right: 1080, bottom: 1080, width: 1080, height: 1080 };
  const run = async (rects) => {
    const children = rects.map((r) => ({
      tagName: 'DIV',
      textContent: 'probe',
      getBoundingClientRect: () => ({ ...r, width: r.right - r.left, height: r.bottom - r.top }),
    }));
    globalThis.document = {
      querySelector: () => ({ getBoundingClientRect: () => artRect, querySelectorAll: () => children }),
    };
    try {
      const fakePage = { evaluate: (fn, arg) => fn(arg) };
      return await boundsProblems(fakePage, { cssW: 700, inset: { l: 40, r: 40, t: 34, b: 28 } });
    } finally {
      delete globalThis.document;
    }
  };
  // Inset in output px at k = 1080/700: left 61.7, top 52.5, right limit 1018.3, bottom limit 1036.8.
  assert.deepEqual(await run([{ left: 100, top: 100, right: 980, bottom: 1000 }]), []);
  const out = await run([{ left: 10, top: 100, right: 200, bottom: 200 }]);
  assert.equal(out.length, 1);
  assert.match(out[0], /outside the frame or the safe zone/);
  assert.equal((await run([{ left: 100, top: 1040, right: 980, bottom: 1070 }])).length, 1, 'into the bottom inset');
});

test('boundsProblems reports a missing artboard', async () => {
  globalThis.document = { querySelector: () => null };
  try {
    const problems = await boundsProblems({ evaluate: (fn, arg) => fn(arg) }, { cssW: 700, inset: { l: 0, r: 0, t: 0, b: 0 } });
    assert.deepEqual(problems, ['no .ig-artboard element on the page']);
  } finally {
    delete globalThis.document;
  }
});

/* ───────────────────────── renderer injection ───────────────────────── */

const fakeOk = async (opts) => {
  await writeFile(opts.png, 'png');
  return { png: { width: opts.width, height: opts.height }, hosts: [], warnings: [] };
};

test('renderGiving writes four PNG and HTML pairs with the injected renderer', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'giving-test-'));
  try {
    const calls = [];
    const results = await renderGiving({
      outDir: dir, url: GIVE_URL, render: async (opts) => { calls.push(opts); return fakeOk(opts); },
    });
    assert.equal(results.length, 4);
    assert.equal(calls.length, 4);
    assert.deepEqual((await readdir(dir)).sort(), [
      'JHO_2026-12-01_GivingTuesday-A_1x1.html', 'JHO_2026-12-01_GivingTuesday-A_1x1.png',
      'JHO_2026-12-01_GivingTuesday-A_9x16.html', 'JHO_2026-12-01_GivingTuesday-A_9x16.png',
      'JHO_2026-12-01_GivingTuesday-B_1x1.html', 'JHO_2026-12-01_GivingTuesday-B_1x1.png',
      'JHO_2026-12-01_GivingTuesday-B_9x16.html', 'JHO_2026-12-01_GivingTuesday-B_9x16.png',
    ]);
    // The file on disk points at the design system by a path relative to its own folder.
    const { readFile } = await import('node:fs/promises');
    const html = await readFile(path.join(dir, 'JHO_2026-12-01_GivingTuesday-A_1x1.html'), 'utf8');
    const href = html.match(/<link rel="stylesheet" href="([^"]+)"/)[1];
    assert.equal(path.resolve(dir, href), path.join(REPO, 'design-system', 'styles.css'));
    // The in-memory page the renderer receives uses the design-system root as '.'.
    assert.match(calls[0].html, /href="\.\/styles\.css"/);
    assert.equal(calls[0].selector, '.ig-artboard');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('renderGiving refuses the /manage/ link before any render, unless allowManageUrl is set', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'giving-test-'));
  try {
    let calls = 0;
    const render = async (opts) => { calls++; return fakeOk(opts); };
    await assert.rejects(renderGiving({ outDir: dir, url: MANAGE_URL, render }), /organizer dashboard link/);
    assert.equal(calls, 0);
    assert.deepEqual(await readdir(dir), []);
    await renderGiving({ outDir: dir, url: MANAGE_URL, render, allowManageUrl: true });
    assert.equal(calls, 4);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('renderGiving writes no HTML, and removes the PNGs it wrote, when a render fails', async () => {
  // Why: a failed run must not leave a partial set that looks like a finished one.
  const dir = await mkdtemp(path.join(os.tmpdir(), 'giving-test-'));
  try {
    let n = 0;
    const flaky = async (opts) => {
      n++;
      if (n === 3) throw new Error('simulated overflow failure');
      return fakeOk(opts);
    };
    await assert.rejects(renderGiving({ outDir: dir, url: GIVE_URL, render: flaky }), /simulated overflow failure/);
    assert.deepEqual(await readdir(dir), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('renderGiving fails when a PNG is not the expected size', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'giving-test-'));
  try {
    const wrong = async (opts) => ({ png: { width: opts.width, height: opts.height - 2 }, hosts: [], warnings: [] });
    await assert.rejects(renderGiving({ outDir: dir, url: GIVE_URL, render: wrong }), /expected 1080x1080|expected 1080x1920/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('checkGiveUrl: the link must already be canonical: a :443 port, an uppercase host, or a bare ? or # is refused, the public link passes', () => {
  assert.equal(checkGiveUrl(GIVE_URL), GIVE_URL);
  assert.throws(() => checkGiveUrl('https://www.gofundme.com:443/f/jhorchestra-20262027-season'), /must not carry a port|must be canonical/);
  assert.throws(() => checkGiveUrl('https://WWW.gofundme.com/f/jhorchestra-20262027-season'), /must be canonical \(https:\/\/www\.gofundme\.com\/f\/jhorchestra-20262027-season\)/);
  assert.throws(() => checkGiveUrl('https://www.gofundme.com/f/jhorchestra-20262027-season?'), /must not end in a bare \? or #/);
  assert.throws(() => checkGiveUrl('https://www.gofundme.com/f/jhorchestra-20262027-season#'), /must not end in a bare \? or #/);
});

test('renderGiving verify hook: runs on each rendered PNG before anything moves; a failure leaves outDir with no PNG or HTML', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'giving-verify-'));
  try {
    const seen = [];
    await assert.rejects(renderGiving({
      outDir: dir, url: GIVE_URL, render: async (opts) => fakeOk(opts),
      verify: async (png) => { seen.push(path.basename(png)); return seen.length === 3 ? ['no QR code could be read from x.png'] : []; },
    }), /failed its check: no QR code could be read/);
    assert.equal(seen.length, 3, 'verify ran in order until the failing graphic');
    assert.deepEqual(await readdir(dir), [], 'nothing was moved into outDir');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('renderGiving stageDir: the files go to the staging folder, outDir gets nothing, and the HTML links stay relative to outDir', async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'giving-stage-'));
  const outDir = path.join(base, 'out');
  const stageDir = path.join(base, 'stage');
  try {
    await mkdir(outDir); await mkdir(stageDir);
    const results = await renderGiving({ outDir, stageDir, url: GIVE_URL, render: async (opts) => fakeOk(opts), verify: async () => [] });
    assert.deepEqual(await readdir(outDir), []);
    assert.equal((await readdir(stageDir)).filter((n) => n.endsWith('.png')).length, 4);
    assert.ok(results.every((r) => r.png.startsWith(stageDir)));
    const { readFile, realpath } = await import('node:fs/promises');
    const html = await readFile(path.join(stageDir, 'JHO_2026-12-01_GivingTuesday-A_1x1.html'), 'utf8');
    const dsRel = path.relative(outDir, await realpath(path.resolve(REPO, 'design-system'))).split(path.sep).join('/');
    assert.ok(html.includes(`${dsRel}/`), 'the HTML link is relative to the final folder');
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

/* ───────────────────────── GivingTuesday logo ───────────────────────── */

const LOGO_DIR = path.join(REPO, 'design-system', 'assets', 'logos');
/** The logo tag as the generator writes it (a void element, so no closing tag). */
const LOGO_TAG = /<img data-gt-logo [^>]*>/;
/**
 * SHA-256 of each graphic's HTML with the logo off. These equal the HTML written before the logo work existed, so --no-gt-logo
 * restores that output exactly. Any change to a no-logo layout fails here.
 */
const NO_LOGO_SHA256 = {
  'A-1x1': '7848bff569d00b0fe38f630f3c7e53e886f9a3a4e305fc43b7715ed30d19592e',
  'B-1x1': 'b80ceb253381c26f67b6dbb56d1bf595d730fa32b7de7a6b438ef19333260c87',
  'A-9x16': '1673f2f11636a95fe17ac47256020e68fe7185486200581a8f6fb4873977818f',
  'B-9x16': 'a95f5838d619a14e4d204fa6e44a5932ab820ab9b5dc2588024968f978b628a4',
};

/**
 * Decodes an 8-bit RGBA, non-interlaced PNG (the GivingTuesday files) to raw pixels. Written here, not borrowed from the
 * generator, so the artwork measurements are independent of the code under test.
 * @param {Buffer} buf the file contents
 * @returns {{w: number, h: number, data: Buffer}}
 */
function decodePngRgba(buf) {
  let p = 8;
  let w = 0;
  let h = 0;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p);
    const type = buf.toString('latin1', p + 4, p + 8);
    const data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      assert.deepEqual([data[8], data[9], data[10], data[11], data[12]], [8, 6, 0, 0, 0], '8-bit RGBA, no interlace');
    }
    if (type === 'IDAT') idat.push(data);
    p += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = w * 4;
  const out = Buffer.alloc(stride * h);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = out.subarray(y * stride, (y + 1) * stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= 4 ? cur[i - 4] : 0;
      const b = prev[i];
      const c = i >= 4 ? prev[i - 4] : 0;
      const x = line[i];
      let v;
      if (f === 0) v = x;
      else if (f === 1) v = x + a;
      else if (f === 2) v = x + b;
      else if (f === 3) v = x + ((a + b) >> 1);
      else if (f === 4) {
        const pp = a + b - c;
        const pa = Math.abs(pp - a);
        const pb = Math.abs(pp - b);
        const pc = Math.abs(pp - c);
        v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      } else throw new Error(`unknown PNG filter ${f}`);
      cur[i] = v & 0xff;
    }
    prev = cur;
  }
  return { w, h, data: out };
}

/** The visible artwork: the inclusive pixel box of alpha >= 128. */
function opaqueBox(img) {
  let x0 = Infinity; let x1 = -1; let y0 = Infinity; let y1 = -1;
  for (let y = 0; y < img.h; y++) {
    for (let x = 0; x < img.w; x++) {
      if (img.data[(y * img.w + x) * 4 + 3] < 128) continue;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
  }
  return { x0, y0, x1, y1 };
}

/** Most common opaque non-red colour (the lettering), and the bounding box and width of the red heart. */
function logoStats(img) {
  const counts = new Map();
  let x0 = Infinity; let x1 = -1; let y0 = Infinity; let y1 = -1;
  for (let y = 0; y < img.h; y++) {
    for (let x = 0; x < img.w; x++) {
      const i = (y * img.w + x) * 4;
      if (img.data[i + 3] < 128) continue;
      const [R, G, B] = [img.data[i], img.data[i + 1], img.data[i + 2]];
      if (R > 150 && G < 110 && B < 110) {
        x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      } else {
        const k = `${R},${G},${B}`;
        counts.set(k, (counts.get(k) || 0) + 1);
      }
    }
  }
  let text = null; let best = 0;
  for (const [k, v] of counts) if (v > best) { best = v; text = k.split(',').map(Number); }
  return { text, heartW: x1 - x0 + 1, heartH: y1 - y0 + 1 };
}

/** WCAG contrast ratio between two sRGB triples. */
function contrast(a, b) {
  const lum = (c) => { const f = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const x = lum(a); const y = lum(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** A design-system colour token (hex) from tokens/colors.css, as RGB. */
async function token(name) {
  const css_ = await readFile(path.join(REPO, 'design-system', 'tokens', 'colors.css'), 'utf8');
  const hex = css_.match(new RegExp(`--jho-${name}:\\s*(#[0-9a-fA-F]{6})`))[1];
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}

/** The visible artwork's box on the page, from the image box (viewport px = output px) and the file's artwork box. */
function visibleBox(rect, art) {
  const s = (rect.r - rect.l) / GT_LOGO_NATIVE.w;
  return { l: rect.l + art.x0 * s, r: rect.l + (art.x1 + 1) * s, t: rect.t + art.y0 * s, b: rect.t + (art.y1 + 1) * s };
}

/** Real render of one served graphic with the same checks as renderGiving, plus the QR and sticker-zone overlap. */
async function renderChecked(key, { mutate = (h) => h } = {}) {
  const g = buildGiving('.', GIVE_URL, DEFAULT_COPY).find((s) => s.key === key);
  const sized = buildGiving(DSP, GIVE_URL, DEFAULT_COPY).find((s) => s.key === key);
  const art = GT_LOGO_FILES[sized.variant === 'A' ? 'color' : 'reverse'].art;
  // renderPage needs a PNG or PDF target. The PNG goes to a throwaway folder under pr/ (gitignored), removed afterwards.
  await mkdir(path.join(REPO, 'pr'), { recursive: true });
  const work = await mkdtemp(path.join(REPO, 'pr', 'giving-logo-check-'));
  const assertions = async (pg) => {
    const box = await pg.evaluate(() => {
      const rect = (el) => {
        if (!el) return null;
        const b = el.getBoundingClientRect();
        return { l: b.left, r: b.right, t: b.top, b: b.bottom };
      };
      const img = document.querySelector('img[data-gt-logo]');
      // The QR tile is the box holding the QR svg, which is the svg's parent (the tile has no marker attribute).
      const qr = document.querySelector('svg[shape-rendering="crispEdges"]');
      return {
        logo: rect(img),
        naturalWidth: img ? img.naturalWidth : null,
        qr: rect(qr && qr.parentElement),
        sticker: rect(document.querySelector('[data-sticker-zone]')),
      };
    });
    const apart = (a, b) => a.r <= b.l || a.l >= b.r || a.b <= b.t || a.t >= b.b;
    const out = [...(await overflowProblems(pg)), ...(await boundsProblems(pg, sized)), ...(await logoProblems(pg, sized))];
    // The guards: each element must exist, so a renamed attribute cannot make the overlap checks silently pass.
    if (!box.logo) out.push('test: the logo element was not found');
    if (box.naturalWidth !== GT_LOGO_NATIVE.w) out.push(`test: the logo naturalWidth is ${box.naturalWidth}, expected ${GT_LOGO_NATIVE.w}`);
    if (!box.qr) out.push('test: the QR tile was not found');
    if (key.endsWith('9x16') && !box.sticker) out.push('test: the sticker zone was not found on a story');
    // The ink rhythm (inkProblems, inside logoProblems) is measured from the screenshot. Guard: every block in the plan has ink.
    const ink = await measureInk(pg, inkPlan(key));
    for (const [name, rows] of Object.entries(ink)) if (!rows) out.push(`test: ${name} has no ink`);
    if (box.logo) {
      const vis = visibleBox(box.logo, art);
      if (box.qr && !apart(vis, box.qr)) out.push('the logo overlaps the QR');
      if (box.sticker && !apart(vis, box.sticker)) out.push('the logo overlaps the Instagram sticker zone');
    }
    return out;
  };
  try {
    return await renderPage({
      root: path.join(REPO, 'design-system'), pagePath: `/${key}.html`, html: mutate(g.html), png: path.join(work, `${key}.png`),
      width: sized.outW, height: sized.outH, viewport: { width: sized.outW, height: sized.outH }, scale: 1, selector: '.ig-artboard',
      assertions,
    });
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

test('the two one-line logo files are the ones GivingTuesday supplied, unaltered (SHA-256 pinned, 2292 x 504 RGBA)', async () => {
  // Why: the logo is GivingTuesday's trademark, used unaltered under their brand guidance. The bytes must be theirs.
  for (const { file, sha256 } of Object.values(GT_LOGO_FILES)) {
    const buf = await readFile(path.join(LOGO_DIR, file));
    assert.equal(createHash('sha256').update(buf).digest('hex'), sha256, `${file} is unchanged`);
    const img = decodePngRgba(buf);
    assert.deepEqual([img.w, img.h], [GT_LOGO_NATIVE.w, GT_LOGO_NATIVE.h], `${file} is 2292 x 504`);
  }
});

test('the heart is 221 px wide and the visible artwork is where GT_LOGO_FILES says, both measured from the pixels', async () => {
  // Why: clear space is the heart width scaled to the display size, and the clearance is measured from the visible artwork.
  // The constants must match the artwork, and the heart must be a plausible share of it.
  for (const { file, art } of Object.values(GT_LOGO_FILES)) {
    const img = decodePngRgba(await readFile(path.join(LOGO_DIR, file)));
    const stats = logoStats(img);
    assert.equal(stats.heartW, GT_HEART_NATIVE_W, `${file}: heart width`);
    assert.ok(stats.heartW / GT_LOGO_NATIVE.w >= 0.05, `${file}: the heart is a plausible share of the logo`);
    assert.deepEqual(opaqueBox(img), art, `${file}: visible artwork box`);
  }
});

test('the lettering and heart keep contrast on their own ground: navy on paper, white on ink (text 4.5:1, heart 3:1)', async () => {
  // Why: the colour file is for the paper graphics and the reverse file for the ink graphics. Each must read on the ground it is used on.
  const paper = await token('paper');
  const ink = await token('ink');
  const colour = logoStats(decodePngRgba(await readFile(path.join(LOGO_DIR, GT_LOGO_FILES.color.file))));
  const reverse = logoStats(decodePngRgba(await readFile(path.join(LOGO_DIR, GT_LOGO_FILES.reverse.file))));
  assert.ok(contrast(colour.text, paper) >= 4.5, `navy on paper ${contrast(colour.text, paper).toFixed(2)}:1`);
  assert.ok(contrast(reverse.text, ink) >= 4.5, `white on ink ${contrast(reverse.text, ink).toFixed(2)}:1`);
  assert.ok(contrast([235, 28, 48], paper) >= 3, 'red heart on paper');
  assert.ok(contrast([235, 28, 48], ink) >= 3, 'red heart on ink');
});

test('the colour logo is on the paper graphics (A), the reverse logo on the ink graphics (B), drawn unaltered, with no plate', () => {
  // Why: the ground decides the version. The wrong version on a ground fails contrast (see the mutation test below).
  for (const g of buildGiving(DSP)) {
    const want = g.variant === 'A' ? GT_LOGO_FILES.color.file : GT_LOGO_FILES.reverse.file;
    const tag = g.html.match(LOGO_TAG);
    assert.ok(tag, `${g.key} has the logo`);
    assert.ok(tag[0].includes(`src="${DSP}/assets/logos/${want}"`), `${g.key} uses ${want}`);
    assert.doesNotMatch(tag[0], /filter|opacity|transform|rotate|object-fit|mix-blend|position:absolute/, `${g.key} leaves the logo unaltered and in the flow`);
    assert.equal(g.html.match(/data-gt-logo/g).length, 1, `${g.key} carries exactly one logo`);
    assert.doesNotMatch(g.html, /data-gt-plate/, `${g.key} has no plate`);
  }
});

test('the logo is drawn at its 2292:504 aspect and never above native width, in every graphic', () => {
  // Why: no distortion, and no upscaling. The display size is set in CSS px per artboard (zoomed to the output).
  for (const g of buildGiving(DSP)) {
    const tag = g.html.match(LOGO_TAG)[0];
    const w = Number(tag.match(/width:([\d.]+)px/)[1]);
    const h = Number(tag.match(/height:([\d.]+)px/)[1]);
    assert.ok(Math.abs(h / w - GT_LOGO_NATIVE.h / GT_LOGO_NATIVE.w) < 0.002, `${g.key} aspect ${(h / w).toFixed(4)}`);
    assert.ok(w * (g.outW / g.cssW) <= GT_LOGO_NATIVE.w + 0.01, `${g.key} is no wider than native`);
  }
});

test('the logo is a hero: it replaces the redundant "Giving Tuesday" headline or kicker, and nothing else is removed', () => {
  // Why: the logo says Giving Tuesday, so the text it replaces must go, or the graphic says it twice. Exactly one "Giving Tuesday"
  // is removed per graphic (the title keeps its own copy in both cases).
  const on = buildGiving(DSP, GIVE_URL, DEFAULT_COPY);
  const off = buildGiving(DSP, GIVE_URL, DEFAULT_COPY, { logo: false });
  for (let i = 0; i < 4; i++) {
    const count = (html) => (html.match(/Giving Tuesday/g) || []).length;
    assert.equal(count(on[i].html), count(off[i].html) - 1, `${on[i].key}: one "Giving Tuesday" text replaced by the logo`);
  }
});

test('--no-gt-logo (logo: false): each graphic is byte-identical to the output before the logo work (pinned SHA-256)', () => {
  // Why: the flag must bring back the original design exactly, so a reviewer can see the logo is the only change.
  for (const g of buildGiving(DSP, GIVE_URL, DEFAULT_COPY, { logo: false })) {
    assert.doesNotMatch(g.html, /data-gt-logo|GT_logo/, `${g.key} has no logo`);
    assert.equal(createHash('sha256').update(g.html).digest('hex'), NO_LOGO_SHA256[g.key], `${g.key} matches the pre-logo HTML`);
  }
});

test('renderGiving hands the logo flag to the renderer: on by default, off with logo: false', async () => {
  // Why: the flag has to reach the page that is rendered, not only the in-memory builder.
  const dir = await mkdtemp(path.join(os.tmpdir(), 'giving-logo-'));
  try {
    const seen = { on: [], off: [] };
    await renderGiving({ outDir: dir, url: GIVE_URL, render: async (o) => { seen.on.push(o.html); return fakeOk(o); } });
    await renderGiving({ outDir: dir, url: GIVE_URL, logo: false, render: async (o) => { seen.off.push(o.html); return fakeOk(o); } });
    assert.equal(seen.on.length, 4);
    assert.ok(seen.on.every((h) => LOGO_TAG.test(h)), 'default renders carry the logo');
    assert.ok(seen.off.every((h) => !/data-gt-logo/.test(h)), 'logo: false renders carry no logo');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the logo sits inside the safe zone, clear of the QR, the sticker zone and all text (real render, all four graphics)', async () => {
  // Why: the QR must still scan and the sticker zone must stay empty. The render measures the real boxes, and the guards make
  // sure each element was found, so a renamed attribute fails here instead of passing silently.
  for (const key of ['A-1x1', 'B-1x1', 'A-9x16', 'B-9x16']) {
    await renderChecked(key);
  }
});

test('the render check is live: a logo moved onto text, or drawn in the wrong version for its ground, fails the render', async () => {
  // Why: a check that cannot fail proves nothing. Both mutations must be refused by the real page check.
  // Story B: the logo taken out of the flow and moved up onto the headline, so it overlaps text.
  await assert.rejects(
    renderChecked('B-9x16', { mutate: (h) => h.replace(LOGO_TAG, (tag) => tag.replace(/position:relative;top:-[\d.]+px/, 'position:absolute;left:0;top:300px')) }),
    /px from the logo|overlaps|safe zone/,
  );
  // Square B (ink ground): the colour version (navy lettering) drawn on the ink, so the lettering is nearly invisible.
  await assert.rejects(
    renderChecked('B-1x1', { mutate: (h) => h.replace(GT_LOGO_FILES.reverse.file, GT_LOGO_FILES.color.file) }),
    /contrast/,
  );
});
