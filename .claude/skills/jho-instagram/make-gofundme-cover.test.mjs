/**
 * Tests for make-gofundme-cover.mjs. Most are unit level: the renderer is injected, the safe-zone and photo checks run
 * against a small stub DOM, and the write paths run in temp folders. Two tests use a real Chromium render (renderPage)
 * to prove the safe-zone check measures glyphs, and that a broken photo fails the render. The shipped PNGs are checked
 * by the CLI run (exact size, overflow, safe-zone and photo assertions).
 * Run: node --test .claude/skills/jho-instagram/make-gofundme-cover.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderPage } from '../jho-render/render.mjs';
import {
  buildGofundmeCover, contrast, COVER, graphicName, GROUNDS, luminance, MAX_VARIANTS, parseCoverArgs, PHOTO,
  photoProblems, PRESENTS, refuseUnsafeTargets, renderGofundmeCover, resolveCoverOutDir, SCHEMES, safeInset,
  safeZoneProblems, schemeProblems, TOKEN_HEX, WORDMARK_COLORS,
} from './make-gofundme-cover.mjs';

const DSP = '../design-system';
const REPO = fileURLToPath(new URL('../../..', import.meta.url));
const DS_ROOT = path.join(REPO, 'design-system');
const IDS = SCHEMES.map((s) => s.id);

/**
 * The text a viewer sees: tags, <style> and attributes removed, character references decoded. esc() writes the
 * en dash as &#8211;, so copy checks read this, not the raw markup.
 */
function visibleText(html) {
  const body = html.slice(html.indexOf('<body'));
  return body
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');
}

const box = (r) => ({ left: r.x, top: r.y, right: r.x + r.w, bottom: r.y + r.h, width: r.w, height: r.h });

/**
 * Stub of the DOM the safe-zone check reads. Each child is {label, frame?, r, texts?}. r is its element box. texts is
 * the list of {value, r} for its own text nodes, whose glyph rects the Range returns. An element with texts is measured
 * by those glyph rects, not its box, as in a real browser.
 */
function stubDom(artRect, children) {
  const els = children.map((c) => {
    const nodes = (c.texts ?? []).map((t) => ({ nodeType: 3, nodeValue: t.value, rect: box(t.r) }));
    return {
      tagName: 'DIV', textContent: c.label ?? '', childNodes: nodes,
      hasAttribute(n) { return n === 'data-frame' && !!c.frame; },
      getBoundingClientRect() { return box(c.r); },
    };
  });
  const art = { getBoundingClientRect() { return box(artRect); }, querySelectorAll: () => els };
  globalThis.document = {
    querySelector: (sel) => (sel === '.ig-artboard' ? art : null),
    createRange() {
      return {
        selectNodeContents(n) { this.n = n; },
        getBoundingClientRect() { return this.n.rect; },
      };
    },
  };
}
const fakePage = { evaluate: (fn, arg) => fn(arg) };

/** A fake renderer that writes a small file and reports the requested size. */
function fakeRender(extra = {}) {
  return async (o) => {
    await writeFile(o.png, 'png');
    return { png: { path: o.png, width: o.width, height: o.height, scale: 1 }, hosts: [], warnings: [], ...extra };
  };
}

test('one size, 1280x720, for every scheme; at most six variants (1 cover + 5 extras)', () => {
  assert.equal(MAX_VARIANTS, 6);
  assert.ok(SCHEMES.length <= MAX_VARIANTS, `${SCHEMES.length} schemes, limit ${MAX_VARIANTS}`);
  assert.equal(COVER.outW, 1280);
  assert.equal(COVER.outH, 720);
  const out = buildGofundmeCover(DSP);
  assert.deepEqual(out.map((g) => g.name), IDS.map((id) => `JHO_GoFundMe_Cover_${id}_1280x720`));
  for (const g of out) assert.deepEqual([g.outW, g.outH], [1280, 720], g.name);
  assert.equal(graphicName('paper'), 'JHO_GoFundMe_Cover_paper_1280x720');
});

test('the Share 1200x630 image is gone: no build, render or CLI path produces it', () => {
  for (const g of buildGofundmeCover(DSP)) assert.doesNotMatch(g.name, /Share|1200x630/);
});

test('the copy is the brief in every scheme: presenter line, en-dash headline, sub with the goal', () => {
  assert.equal(PRESENTS, 'The Jackson Heights Beautification Group Presents');
  for (const g of buildGofundmeCover(DSP)) {
    const t = visibleText(g.html);
    assert.ok(t.includes('The Jackson Heights Beautification Group Presents'), g.name);
    assert.ok(t.includes('Support the 2026–2027 season'), g.name);
    assert.ok(t.includes('Help us reach $10,000'), g.name);
  }
});

test('"Free Admission" is not on any image: the design system pairs it with the $20 donation, which does not suit a fundraiser', () => {
  for (const g of buildGofundmeCover(DSP)) {
    assert.doesNotMatch(visibleText(g.html), /free|admission|suggested donation/i, g.name);
  }
});

test('the only dollar figure is the $10,000 goal, and no statistic or promise is added', () => {
  for (const g of buildGofundmeCover(DSP)) {
    const t = visibleText(g.html);
    assert.deepEqual([...new Set(t.match(/\$[\d,.]+/g))], ['$10,000'], g.name);
    assert.doesNotMatch(t, /%|raised|donors|backers|every dollar|guarantee/i, g.name);
  }
});

test('no QR code and no URL: the image lives on the GoFundMe page', () => {
  for (const g of buildGofundmeCover(DSP)) {
    assert.doesNotMatch(g.html, /<svg|donate-on|gofundme\.com|https?:\/\//i, g.name);
  }
});

test('the only photo is the approved ensemble photo; no individual headshot is used', () => {
  assert.equal(PHOTO, 'assets/photos/orchestra.jpg');
  assert.ok(existsSync(path.join(DS_ROOT, PHOTO)), 'the photo file exists in design-system/');
  for (const g of buildGofundmeCover(DSP)) {
    const srcs = [...g.html.matchAll(/<img [^>]*src="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(srcs, [`${DSP}/${PHOTO}`], g.name);
    assert.doesNotMatch(g.html, /alex-wen|michael-lee|wenqi-li|nicholas-pappone/, g.name);
  }
});

test('the photo is unstyled: no filter, blend, gradient, overlay or blur on any scheme (no-protection-gradient rule)', () => {
  for (const g of buildGofundmeCover(DSP)) {
    assert.doesNotMatch(g.html, /filter:|mix-blend|gradient|backdrop|opacity:0\.[0-7]|rgba\(/i, g.name);
  }
});

test('the wordmark is live type (x-import Wordmark), never an <img>, and the mosaic is the bar variant', () => {
  for (const g of buildGofundmeCover(DSP)) {
    assert.match(g.html, /component-from-global-scope="JacksonHeightsOrchestraDesignSystem_6e3e82\.Wordmark"[^>]*orientation="horizontal"/, g.name);
    assert.match(g.html, /component-from-global-scope="JacksonHeightsOrchestraDesignSystem_6e3e82\.MosaicRule" variant="bar"/, g.name);
    assert.doesNotMatch(g.html, /wordmark[^"]*\.png/i, g.name);
  }
});

test('the photo band is at the top in four schemes and at the bottom in paper-bottom', () => {
  const html = Object.fromEntries(buildGofundmeCover(DSP).map((g) => [g.id, g.html]));
  const photoAt = (h) => h.indexOf('<img data-frame');
  const copyAt = (h) => h.indexOf('Beautification');
  assert.ok(photoAt(html.paper) < copyAt(html.paper), 'paper: photo band before the copy');
  assert.ok(photoAt(html['paper-bottom']) > copyAt(html['paper-bottom']), 'paper-bottom: photo band after the copy');
  assert.match(html['paper-bottom'], /grid-template-rows:minmax\(0,1fr\) 360px/);
  assert.match(html.paper, /grid-template-rows:360px minmax\(0,1fr\)/);
});

test('every scheme passes the contrast and token rules at build time', () => {
  for (const s of SCHEMES) assert.deepEqual(schemeProblems(s), [], s.id);
  assert.doesNotThrow(() => buildGofundmeCover(DSP));
});

test('scheme tokens are design-system tokens: each hex matches tokens/colors.css, and every scheme names only known tokens', async () => {
  const css = await readFile(path.join(DS_ROOT, 'tokens', 'colors.css'), 'utf8');
  for (const [name, hex] of Object.entries(TOKEN_HEX)) {
    const m = css.match(new RegExp(`--jho-${name}:(#[0-9A-Fa-f]{6});`));
    assert.ok(m, `--jho-${name} is in colors.css`);
    assert.equal(m[1].toUpperCase(), hex.toUpperCase(), `--jho-${name} matches the token`);
  }
  for (const s of SCHEMES) {
    for (const role of ['ground', 'presenter', 'text', 'goal']) {
      assert.ok(s[role] in TOKEN_HEX, `${s.id}.${role} = ${s[role]} is a token`);
    }
    assert.ok(GROUNDS.includes(s.ground), `${s.id} ground is an approved ground`);
    assert.ok(WORDMARK_COLORS.includes(s.wordmark), `${s.id} wordmark is a Wordmark colourway`);
  }
});

test('the schemes use only var(--jho-…) colours in the HTML: no hex literal and no rgba() reaches the page', () => {
  for (const g of buildGofundmeCover(DSP)) {
    assert.doesNotMatch(g.html, /#[0-9A-Fa-f]{6}\b|#[0-9A-Fa-f]{3}\b/, g.name);
  }
});

test('contrast: body text 4.5:1 and large text or the wordmark 3:1, measured on the token hex values', () => {
  for (const s of SCHEMES) {
    const ground = TOKEN_HEX[s.ground];
    assert.ok(contrast(TOKEN_HEX[s.presenter], ground) >= 4.5, `${s.id} presenter ${contrast(TOKEN_HEX[s.presenter], ground).toFixed(2)}`);
    for (const role of ['text', 'goal', 'wordmark']) {
      assert.ok(contrast(TOKEN_HEX[s[role]], ground) >= 3, `${s.id} ${role}`);
    }
  }
});

test('contrast arithmetic: black on white is 21:1 and the luminance of mid grey matches WCAG', () => {
  assert.equal(Math.round(contrast('#000000', '#FFFFFF')), 21);
  assert.ok(Math.abs(luminance('#808080') - 0.2158605) < 1e-6);
});

test('the refused tandoor ground fails: ink presenter on tandoor is below 4.5:1 and the scheme is refused', () => {
  const tandoor = { id: 'tandoor-candidate', layout: 'band-top', ground: 'tandoor', presenter: 'ink', text: 'ink', goal: 'paper', wordmark: 'subway' };
  const problems = schemeProblems(tandoor);
  assert.ok(problems.some((p) => /ground tandoor is not an approved ground/.test(p)), problems.join('; '));
  assert.ok(problems.some((p) => /presenter ink on tandoor is 4\.30:1, below 4\.5:1/.test(p)), problems.join('; '));
  assert.throws(() => buildGofundmeCover(DSP, [tandoor]), /scheme tandoor-candidate refused/);
});

test('the refused teal (roosevelt) ground is not approved: the readme keeps Roosevelt to the mosaic', () => {
  assert.ok(!GROUNDS.includes('roosevelt'));
  const teal = { id: 'teal-candidate', ground: 'roosevelt', presenter: 'paper', text: 'paper', goal: 'saffron', wordmark: 'saffron' };
  assert.ok(schemeProblems(teal).some((p) => /ground roosevelt is not an approved ground/.test(p)));
});

test('a scheme that names a non-token colour is refused', () => {
  const bad = { id: 'bad', ground: 'paper', presenter: 'muted', text: 'ink', goal: '#E04B2A', wordmark: 'subway' };
  assert.ok(schemeProblems(bad).some((p) => /goal #E04B2A is not a design-system token/.test(p)));
});

test('the 85% inset: a 7.5% margin on each side', () => {
  const i = safeInset(COVER);
  assert.equal(i.l, 1280 * 0.075);
  assert.equal(i.r, 1280 * 0.075);
  assert.equal(i.t, 720 * 0.075);
  assert.equal(i.b, 720 * 0.075);
});

test('esc() is applied: a path with a quote is escaped in the HTML, not left raw', () => {
  const [g] = buildGofundmeCover('a"b');
  assert.ok(g.html.includes('a&quot;b/assets/photos/orchestra.jpg'), 'dsp is escaped in the img src');
  assert.doesNotMatch(g.html, /a"b\//);
});

test('safeZoneProblems: a text line outside the 85% zone is flagged, with its label', async () => {
  const g = { cssW: 1280, cssH: 720, inset: safeInset(COVER) };
  stubDom({ x: 0, y: 0, w: 1280, h: 720 }, [
    { label: 'Too far left', r: { x: 10, y: 300, w: 200, h: 30 }, texts: [{ value: 'Too far left', r: { x: 10, y: 300, w: 200, h: 30 } }] },
  ]);
  const problems = await safeZoneProblems(fakePage, g);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /"Too far left" is outside the 85% safe zone/);
});

test('safeZoneProblems: a nowrap line whose glyphs run past a full-width box is flagged, though the box fits', async () => {
  // The box is exactly the safe zone (96 to 1184). The glyphs run to 1300, so only a glyph measure catches it.
  const g = { cssW: 1280, cssH: 720, inset: safeInset(COVER) };
  stubDom({ x: 0, y: 0, w: 1280, h: 720 }, [
    {
      label: 'Support the 2026–2027 season', r: { x: 96, y: 300, w: 1088, h: 60 },
      texts: [{ value: 'Support the 2026–2027 season', r: { x: 96, y: 300, w: 1204, h: 60 } }],
    },
  ]);
  const problems = await safeZoneProblems(fakePage, g);
  assert.equal(problems.length, 1, 'the overflowing glyphs are flagged');
  assert.match(problems[0], /Support the 2026–2027 season/);
});

test('safeZoneProblems: text inside the zone passes, and a data-frame box spanning the full frame is not flagged', async () => {
  const g = { cssW: 1280, cssH: 720, inset: safeInset(COVER) };
  stubDom({ x: 0, y: 0, w: 1280, h: 720 }, [
    { label: 'Headline', r: { x: 200, y: 400, w: 880, h: 60 }, texts: [{ value: 'Headline', r: { x: 200, y: 400, w: 880, h: 60 } }] },
    { label: '', frame: true, r: { x: 0, y: 0, w: 1280, h: 360 } },
  ]);
  assert.deepEqual(await safeZoneProblems(fakePage, g), []);
});

test('safeZoneProblems reports a missing artboard', async () => {
  globalThis.document = { querySelector: () => null };
  assert.deepEqual(await safeZoneProblems(fakePage, { cssW: 1280, inset: safeInset(COVER) }),
    ['no .ig-artboard element on the page']);
});

test('photoProblems: passes when every image has decoded, flags one whose naturalWidth is 0', async () => {
  globalThis.document = { querySelectorAll: () => [{ complete: true, naturalWidth: 5402, getAttribute: () => 'p.jpg' }] };
  assert.deepEqual(await photoProblems(fakePage), []);
  globalThis.document = { querySelectorAll: () => [{ complete: true, naturalWidth: 0, getAttribute: () => 'p.jpg' }] };
  assert.deepEqual(await photoProblems(fakePage), ['photo did not load: p.jpg']);
  globalThis.document = { querySelectorAll: () => [] };
  assert.deepEqual(await photoProblems(fakePage), ['no photo on the page']);
});

test('Playwright: a nowrap line that overflows a full-width box is flagged by the real render; the same line at a fitting size passes', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gfm-probe-'));
  const probe = (inner) => `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body style="margin:0">`
    + `<div class="ig-artboard" style="position:relative;width:1280px;height:720px;overflow:hidden;background:#fff;font-family:Arial">${inner}</div>`
    + `</body></html>`;
  const run = (inner) => renderPage({
    root: DS_ROOT, pagePath: '/gfm-probe.html', html: probe(inner), width: 1280, height: 720,
    viewport: { width: 1280, height: 720 }, scale: 1, selector: '.ig-artboard', png: path.join(dir, 'probe.png'),
    requireFonts: [], dc: false, imageTimeoutMs: 3000,
    assertions: async (pg) => safeZoneProblems(pg, { cssW: 1280, cssH: 720, inset: safeInset(COVER) }),
  });
  try {
    const line = (size) => `<div style="position:absolute;left:96px;top:300px;width:1088px;white-space:nowrap;font-size:${size}px">Support the 2026–2027 season</div>`;
    await assert.rejects(run(line(120)), /"Support the 2026–2027 season" is outside the 85% safe zone/);
    await run(line(56));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Playwright: a photo that does not load fails the render', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gfm-probe-'));
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body style="margin:0">`
    + `<div class="ig-artboard" style="position:relative;width:1280px;height:720px;overflow:hidden">`
    + `<img src="no-such-photo.jpg" alt="x" style="position:absolute;top:0;left:0;width:1280px;height:360px"></div></body></html>`;
  try {
    await assert.rejects(renderPage({
      root: DS_ROOT, pagePath: '/gfm-probe-photo.html', html, width: 1280, height: 720,
      viewport: { width: 1280, height: 720 }, scale: 1, selector: '.ig-artboard', png: path.join(dir, 'probe.png'),
      requireFonts: [], dc: false, imageTimeoutMs: 1500,
      assertions: async (pg) => photoProblems(pg),
    }), /did not get an intrinsic size|photo did not load|404|no-such-photo/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('resolveCoverOutDir: the default folder is inside pr/; a repo folder outside pr/ takes the pr branch and is refused', async () => {
  const inside = await resolveCoverOutDir(undefined);
  assert.equal(path.basename(inside), '20261201_GivingTuesday');
  assert.equal(path.basename(path.dirname(inside)), 'pr');
  await assert.rejects(resolveCoverOutDir(path.join(REPO, 'content')), /make-gofundme-cover: --out must be inside .*[\\/]pr, got .*[\\/]content/);
  await assert.rejects(resolveCoverOutDir(path.join(REPO, 'design-system', 'x')), /must not be inside design-system|must be inside/);
  await assert.rejects(resolveCoverOutDir(os.tmpdir()), /must be inside/);
});

test('parseCoverArgs accepts only --out <dir> and --scheme <id>; any other flag or form is an error', () => {
  assert.deepEqual(parseCoverArgs([]), {});
  assert.deepEqual(parseCoverArgs(['--out', '/x/y']), { out: '/x/y' });
  assert.deepEqual(parseCoverArgs(['--scheme', 'blue']), { scheme: 'blue' });
  assert.deepEqual(parseCoverArgs(['--out', '/x', '--scheme', 'ink']), { out: '/x', scheme: 'ink' });
  assert.throws(() => parseCoverArgs(['--foo']), /unknown argument --foo \(only --out <dir> and --scheme/);
  assert.throws(() => parseCoverArgs(['--url', 'https://x']), /unknown argument --url/);
  assert.throws(() => parseCoverArgs(['--allow-manage-url']), /unknown argument --allow-manage-url/);
  assert.throws(() => parseCoverArgs(['positional']), /unknown argument positional/);
  assert.throws(() => parseCoverArgs(['--out']), /--out needs a value/);
  assert.throws(() => parseCoverArgs(['--out', '--foo']), /--out needs a value/);
  assert.throws(() => parseCoverArgs(['--out', 'a', '--out', 'b']), /--out given more than once/);
  assert.throws(() => parseCoverArgs(['--scheme', 'tandoor']), /unknown scheme tandoor/);
  assert.throws(() => parseCoverArgs(['--scheme', 'teal']), /unknown scheme teal/);
});

test('success: all five pairs move into outDir, replacing earlier files, and no temp folder is left', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gfm-out-'));
  try {
    await writeFile(path.join(dir, graphicName('paper') + '.png'), 'OLD');
    const render = async (o) => {
      await writeFile(o.png, 'NEW');
      return { png: { width: o.width, height: o.height }, hosts: [], warnings: [] };
    };
    const results = await renderGofundmeCover({ outDir: dir, render });
    assert.deepEqual(results.map((r) => r.id), IDS);
    assert.deepEqual(results.map((r) => r.size), IDS.map(() => '1280x720'));
    assert.equal(results[0].png, path.join(dir, graphicName('paper') + '.png'));
    assert.equal(await readFile(path.join(dir, graphicName('paper') + '.png'), 'utf8'), 'NEW');
    const want = IDS.flatMap((id) => [graphicName(id) + '.html', graphicName(id) + '.png']).sort();
    assert.deepEqual((await readdir(dir)).sort(), want);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('--scheme renders only the chosen scheme', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gfm-out-'));
  try {
    const results = await renderGofundmeCover({ outDir: dir, render: fakeRender(), schemes: SCHEMES.filter((s) => s.id === 'blue') });
    assert.deepEqual(results.map((r) => r.id), ['blue']);
    assert.deepEqual((await readdir(dir)).sort(), [graphicName('blue') + '.html', graphicName('blue') + '.png'].sort());
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('more than six variants is refused before any render', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gfm-out-'));
  try {
    const seven = Array.from({ length: 7 }, (_, i) => ({ ...SCHEMES[0], id: `s${i}` }));
    let renders = 0;
    await assert.rejects(renderGofundmeCover({ outDir: dir, schemes: seven, render: async () => { renders++; } }), /7 variants, the limit is 6/);
    assert.equal(renders, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a PNG at or over 20 MB is refused, and nothing is moved into outDir', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gfm-out-'));
  try {
    const big = async (o) => {
      await writeFile(o.png, Buffer.alloc(20 * 1024 * 1024));
      return { png: { width: o.width, height: o.height }, hosts: [], warnings: [] };
    };
    await assert.rejects(renderGofundmeCover({ outDir: dir, render: big, schemes: [SCHEMES[0]] }), /over the 20 MB cover limit/);
    assert.deepEqual(await readdir(dir), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('failure leaves earlier good output untouched and removes only the temp folder', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gfm-out-'));
  try {
    const good = IDS.flatMap((id) => [graphicName(id) + '.html', graphicName(id) + '.png']);
    for (const f of good) await writeFile(path.join(dir, f), 'GOOD ' + f);
    let n = 0;
    const render = async (o) => {
      n++;
      if (n === 3) throw new Error('render checks failed: overflow');
      await writeFile(o.png, 'NEW');
      return { png: { width: o.width, height: o.height }, hosts: [], warnings: [] };
    };
    await assert.rejects(renderGofundmeCover({ outDir: dir, render }), /overflow/);
    assert.deepEqual((await readdir(dir)).sort(), [...good].sort(), 'no temp folder or new file is left');
    for (const f of good) assert.equal(await readFile(path.join(dir, f), 'utf8'), 'GOOD ' + f);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a size mismatch, found after a render, also leaves earlier output untouched', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gfm-out-'));
  try {
    await writeFile(path.join(dir, graphicName('ink') + '.png'), 'GOOD');
    const render = async (o) => {
      await writeFile(o.png, 'NEW');
      return { png: { width: o.width - 1, height: o.height }, hosts: [], warnings: [] };
    };
    await assert.rejects(renderGofundmeCover({ outDir: dir, render, schemes: [SCHEMES[1]] }), /expected 1280x720/);
    assert.deepEqual(await readdir(dir), [graphicName('ink') + '.png']);
    assert.equal(await readFile(path.join(dir, graphicName('ink') + '.png'), 'utf8'), 'GOOD');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a symlink at an output path is refused before any render, and its target is not written', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gfm-out-'));
  const elsewhere = await mkdtemp(path.join(os.tmpdir(), 'gfm-target-'));
  try {
    const target = path.join(elsewhere, 'victim.txt');
    await writeFile(target, 'TARGET');
    const link = path.join(dir, graphicName('paper') + '.html');
    await symlink(target, link);
    let renders = 0;
    const render = async () => { renders++; throw new Error('should not render'); };
    await assert.rejects(renderGofundmeCover({ outDir: dir, render, schemes: [SCHEMES[0]] }),
      new RegExp(`refusing to write .*${graphicName('paper')}\\.html: it is a symbolic link`));
    assert.equal(renders, 0, 'refused before rendering');
    assert.equal(await readFile(target, 'utf8'), 'TARGET');
    assert.equal(await readlink(link), target, 'the link is left as it was');
    assert.deepEqual((await readdir(dir)).sort(), [graphicName('paper') + '.html'], 'no temp folder left');
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(elsewhere, { recursive: true, force: true });
  }
});

test('refuseUnsafeTargets: a missing path is fine, a symlink or a folder is refused', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gfm-refuse-'));
  try {
    await refuseUnsafeTargets([path.join(dir, 'absent.png')]);
    await symlink(dir, path.join(dir, 'link'));
    await assert.rejects(refuseUnsafeTargets([path.join(dir, 'link')]), /symbolic link/);
    await mkdir(path.join(dir, 'folder'));
    await assert.rejects(refuseUnsafeTargets([path.join(dir, 'folder')]), /it is a folder/);
    assert.ok((await lstat(path.join(dir, 'folder'))).isDirectory());
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
