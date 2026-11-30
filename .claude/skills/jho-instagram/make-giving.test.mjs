/**
 * Tests for make-giving.mjs and qr.mjs. Unit level: no browser. The rendered PNGs are checked by the CLI run
 * (overflow and safe-zone checks, size check) and by decoding the QR with a real reader (macOS Vision, see SKILL.md).
 * Run: node --test .claude/skills/jho-instagram/make-giving.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertGivingDay, boundsProblems, buildGiving, checkGiveUrl, GIVE_LABEL, GIVE_URL, renderGiving, resolveGivingOutDir,
  STORY_BOTTOM_OUT, STORY_QR, STORY_SAFE_BOTTOM_OUT, STORY_SAFE_TOP_OUT,
} from './make-giving.mjs';
import { STORY } from './make-instagram.mjs';
import { encodeQr, formatBits, qrSvg, rsGenerator, rsRemainder } from './qr.mjs';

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
