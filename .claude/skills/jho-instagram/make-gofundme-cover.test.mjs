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
import { execFileSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readdir, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderPage } from '../jho-render/render.mjs';
import {
  ACTION_VARIANTS, actionProblems, buildActionCover, buildGofundmeCover, contrast, contrastCheck, contrastOfLum,
  contrastVerdict, COVER, COVER720_VARIANTS, cover720Problems, buildCover720, fontSizeProblems, graphicName, GROUNDS,
  HEADLINE, HEADLINE_LINES, luminance, MAX_PHOTO_BYTES, MAX_VARIANTS, MIN_TEXT_CSS, parseCoverArgs,
  PHOTO, PHOTO_FILES, renderedPhotoProblems, PRESENTS, PIXEL_PERCENTILE, readPhotos, refuseUnsafeTargets, relLum,
  renderGofundmeCover, resolveCoverOutDir, SCHEMES, safeInset, safeZoneProblems, schemeProblems, SETS, TOKEN_HEX,
  WORDMARK_COLORS, buildSquare, minTextFontPx, qrOverlapProblems, qrProblems, SQUARE, SQUARE_FONT_NOTE, SQUARE_LABEL_PX,
  SQUARE_MIN_TEXT_CSS, SQUARE_QR_CSS, SQUARE_VARIANTS, squareProblems, SQUARE_MARGIN, measureWordmarks, QR_QUIET_MODULES,
  wordmarkProblems,
} from './make-gofundme-cover.mjs';
import { encodeQr, qrSvg, QR_QUIET } from './qr.mjs';
import { realpath } from 'node:fs/promises';
import { copyFor, DEFAULT_CAMPAIGN, validateCampaign } from '../jho-gofundme-campaign/campaign.mjs';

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
    return { png: { path: o.png, width: o.width * o.scale, height: o.height * o.scale, scale: 1 }, hosts: [], warnings: [], ...extra };
  };
}

test('one size, 2560x1440 PNG (1280x720 layout at device scale 2), for every scheme; at most six variants (1 cover + 5 extras)', () => {
  assert.equal(MAX_VARIANTS, 6);
  assert.ok(SCHEMES.length <= MAX_VARIANTS, `${SCHEMES.length} schemes, limit ${MAX_VARIANTS}`);
  assert.equal(COVER.cssW, 1280);
  assert.equal(COVER.cssH, 720);
  assert.equal(COVER.scale, 2);
  assert.equal(COVER.outW, 2560);
  assert.equal(COVER.outH, 1440);
  const out = buildGofundmeCover(DSP);
  assert.deepEqual(out.map((g) => g.name), IDS.map((id) => `JHO_GoFundMe_Cover_${id}_2560x1440`));
  for (const g of out) assert.deepEqual([g.outW, g.outH], [2560, 1440], g.name);
  assert.equal(graphicName('paper'), 'JHO_GoFundMe_Cover_paper_2560x1440');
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

test('renderedPhotoProblems: passes when every image has decoded, flags one whose naturalWidth is 0', async () => {
  globalThis.document = { querySelectorAll: () => [{ complete: true, naturalWidth: 5402, getAttribute: () => 'p.jpg' }] };
  assert.deepEqual(await renderedPhotoProblems(fakePage), []);
  globalThis.document = { querySelectorAll: () => [{ complete: true, naturalWidth: 0, getAttribute: () => 'p.jpg' }] };
  assert.deepEqual(await renderedPhotoProblems(fakePage), ['photo did not load: p.jpg']);
  globalThis.document = { querySelectorAll: () => [] };
  assert.deepEqual(await renderedPhotoProblems(fakePage), ['no photo on the page']);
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
      assertions: async (pg) => renderedPhotoProblems(pg),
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
  assert.throws(() => parseCoverArgs(['--foo']), /unknown argument --foo \(only --out <dir>, --scheme <id>/);
  assert.throws(() => parseCoverArgs(['--url', 'https://x']), /unknown argument --url/);
  assert.throws(() => parseCoverArgs(['--allow-manage-url']), /unknown argument --allow-manage-url/);
  assert.throws(() => parseCoverArgs(['positional']), /unknown argument positional/);
  assert.throws(() => parseCoverArgs(['--out']), /--out needs a value/);
  assert.throws(() => parseCoverArgs(['--out', '--foo']), /--out needs a value/);
  assert.throws(() => parseCoverArgs(['--out', 'a', '--out', 'b']), /--out given more than once/);
  assert.throws(() => parseCoverArgs(['--scheme', 'tandoor']), /unknown scheme tandoor/);
  assert.throws(() => parseCoverArgs(['--scheme', 'teal']), /unknown scheme teal/);
});

test('--set action needs --photos, --photos is for the action set only, and an unknown set is refused', () => {
  assert.throws(() => parseCoverArgs(['--set', 'action']), /--set action needs --photos <dir>/);
  assert.throws(() => parseCoverArgs(['--photos', '/x']), /--photos is only for --set action/);
  assert.throws(() => parseCoverArgs(['--set', 'scheme', '--photos', '/x']), /--photos is only for --set action/);
  assert.throws(() => parseCoverArgs(['--set', 'nope']), /unknown set nope/);
  assert.throws(() => parseCoverArgs(['--set', 'action', '--photos', '/a', '--photos', '/b']), /--photos given more than once/);
  assert.deepEqual(parseCoverArgs(['--set', 'action', '--photos', '/x', '--scheme', 'E']), { set: 'action', photos: '/x', scheme: 'E' });
});

test('--scheme is checked against the chosen set: a scheme id is not an action id, and an action id is not a scheme', () => {
  assert.throws(() => parseCoverArgs(['--set', 'action', '--photos', '/x', '--scheme', 'blue']), /unknown scheme blue \(one of A, B, C, D, E\)/);
  assert.throws(() => parseCoverArgs(['--scheme', 'E']), /unknown scheme E \(one of paper, ink, blue, saffron, paper-bottom\)/);
});

test('success: all five pairs move into outDir, replacing earlier files, and no temp folder is left', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gfm-out-'));
  try {
    await writeFile(path.join(dir, graphicName('paper') + '.png'), 'OLD');
    const render = async (o) => {
      await writeFile(o.png, 'NEW');
      return { png: { width: o.width * o.scale, height: o.height * o.scale }, hosts: [], warnings: [] };
    };
    const results = await renderGofundmeCover({ outDir: dir, render });
    assert.deepEqual(results.map((r) => r.id), IDS);
    assert.deepEqual(results.map((r) => r.size), IDS.map(() => '2560x1440'));
    assert.equal(results[0].png, path.join(dir, graphicName('paper') + '.png'));
    assert.equal(await readFile(path.join(dir, graphicName('paper') + '.png'), 'utf8'), 'NEW');
    const want = IDS.flatMap((id) => [graphicName(id) + '.html', graphicName(id) + '.png']).sort();
    assert.deepEqual((await readdir(dir)).sort(), want);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the cover is rendered at device scale 2 from a 1280x720 CSS layout, and the PNG size is checked in device pixels', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gfm-out-'));
  try {
    const seen = [];
    const render = async (o) => {
      seen.push({ width: o.width, height: o.height, scale: o.scale, viewport: o.viewport });
      await writeFile(o.png, 'png');
      return { png: { width: o.width * o.scale, height: o.height * o.scale }, hosts: [], warnings: [] };
    };
    await renderGofundmeCover({ outDir: dir, render, schemes: [SCHEMES[0]] });
    assert.deepEqual(seen, [{ width: 1280, height: 720, scale: 2, viewport: { width: 1280, height: 720 } }]);
    // A render at scale 1 (a 1280x720 PNG) is refused, so the 2x output cannot silently fall back.
    const low = async (o) => ({ png: { width: o.width, height: o.height }, hosts: [], warnings: [] });
    await assert.rejects(renderGofundmeCover({ outDir: dir, render: low, schemes: [SCHEMES[0]] }), /expected 2560x1440/);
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
      return { png: { width: o.width * o.scale, height: o.height * o.scale }, hosts: [], warnings: [] };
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
      return { png: { width: o.width * o.scale, height: o.height * o.scale }, hosts: [], warnings: [] };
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
      return { png: { width: o.width * o.scale - 1, height: o.height * o.scale }, hosts: [], warnings: [] };
    };
    await assert.rejects(renderGofundmeCover({ outDir: dir, render, schemes: [SCHEMES[1]] }), /expected 2560x1440/);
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

/* ───────────────────────── action-photo set (--set action) ───────────────────────── */

const FAKE_JPEG = 'data:image/jpeg;base64,AAAA';
const FAKE_PHOTOS = { church: FAKE_JPEG, stage: FAKE_JPEG };
const ACTION_IDS = ['A', 'B', 'C', 'D', 'E'];

/**
 * Stub of the Playwright page contrastCheck reads. The first evaluate returns the glyph boxes, the second returns the
 * RGBA pixels for those boxes (pixelsFor). addStyleTag records whether the copy was hidden, and the handle's evaluate
 * records its removal, so a test can see the style is gone before the final PNG.
 */
function stubContrastPage(targets, pixelsFor) {
  const state = { styled: false, removed: false, screenshotWhileStyled: false };
  const pg = {
    state,
    evaluate: async (fn, arg) => (arg === undefined ? targets : pixelsFor(arg.rects)),
    addStyleTag: async ({ content }) => {
      assert.match(content, /\[data-copy\]\{visibility:hidden !important\}/);
      state.styled = true;
      return { evaluate: async () => { state.removed = true; } };
    },
    locator: () => ({ screenshot: async () => { state.screenshotWhileStyled = state.styled; return Buffer.from('png'); } }),
  };
  return pg;
}

/** RGBA pixels: n pixels of the given 0-255 grey. */
const grey = (n, v) => Array.from({ length: n }, () => [v, v, v, 255]).flat();

test('action set: five variants A to E, each named JHO_GoFundMe_Cover_action-<id>_2560x1440 and 2560x1440', () => {
  const out = buildActionCover(DSP, ACTION_VARIANTS, FAKE_PHOTOS);
  assert.deepEqual(out.map((g) => g.id), ACTION_IDS);
  assert.deepEqual(out.map((g) => g.name), ACTION_IDS.map((id) => `JHO_GoFundMe_Cover_action-${id}_2560x1440`));
  for (const g of out) assert.deepEqual([g.outW, g.outH], [2560, 1440], g.name);
  assert.equal(graphicName('A', 'action'), 'JHO_GoFundMe_Cover_action-A_2560x1440');
  assert.equal(graphicName('paper'), 'JHO_GoFundMe_Cover_paper_2560x1440', 'the scheme names are unchanged');
});

test('the default set is still the five colour schemes; each set has its own cap of six', () => {
  assert.equal(SETS.scheme.items.length, 5, 'default set is the five schemes');
  assert.equal(SETS.scheme.cap, 6);
  assert.equal(SETS.action.cap, 6);
  assert.equal(SETS.action.items.length, 5);
});

test('action set: more than six variants is refused before any render, with the action set named by its cap', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gfm-out-'));
  try {
    const seven = Array.from({ length: 7 }, (_, i) => ({ ...ACTION_VARIANTS[0], id: `X${i}` }));
    let renders = 0;
    await assert.rejects(renderGofundmeCover({ outDir: dir, set: 'action', schemes: seven, photos: FAKE_PHOTOS,
      render: async () => { renders++; } }), /7 variants, the limit is 6/);
    assert.equal(renders, 0);
    assert.deepEqual(await readdir(dir), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('every action variant passes its static rules; a variant that breaks one is refused at build time', () => {
  for (const v of ACTION_VARIANTS) assert.deepEqual(actionProblems(v), [], v.id);
  const base = ACTION_VARIANTS[0];
  assert.ok(actionProblems({ ...base, scrim: 80 }).some((p) => /scrim 80% is outside 0-60/.test(p)));
  assert.ok(actionProblems({ ...base, photo: 'headshot' }).some((p) => /photo headshot is not one of/.test(p)));
  assert.ok(actionProblems({ ...base, colors: { ...base.colors, text: '#FFFFFF' } }).some((p) => /text #FFFFFF is not a design-system token/.test(p)));
  assert.throws(() => buildActionCover(DSP, [{ ...base, scrim: 80 }], FAKE_PHOTOS), /action A refused: scrim 80%/);
  // Paper text on a paper plate is 1:1: refused on the static colour rule, before any pixel is sampled.
  const plateClash = { ...base, plate: { ground: 'paper', x: 0, y: 0, w: 600, h: 720 }, colors: { ...base.colors, text: 'paper' } };
  assert.ok(actionProblems(plateClash).some((p) => /text paper on the paper plate is 1\.00:1, below 3:1/.test(p)));
});

test('the percentile rule: a few light pixels behind the text do not fail it; a fifth of the box does', () => {
  // 95% dark ground, 5% light: the 10th percentile is from the dark pixels, so the text passes.
  const dark = [...grey(190, 30), ...grey(10, 230)];
  assert.equal(contrastVerdict('#FAF6EE', dark, true).ok, true);
  // 80% dark, 20% light: the 10th percentile is from the light pixels, so it fails (paper on light grey is about 1.5:1).
  const busy = [...grey(160, 30), ...grey(40, 230)];
  const v = contrastVerdict('#FAF6EE', busy, true);
  assert.equal(v.ok, false);
  assert.ok(v.p10 < 3, `p10 ${v.p10}`);
  assert.equal(PIXEL_PERCENTILE, 0.1);
  // Small text (the presenter) needs 4.5:1 where large text needs 3:1.
  assert.equal(contrastVerdict('#FAF6EE', grey(20, 30), false).min, 4.5);
  assert.equal(contrastVerdict('#FAF6EE', grey(20, 30), true).min, 3);
});

test('relative luminance is one function: the token contrast and the pixel contrast agree', () => {
  assert.ok(Math.abs(relLum(0x80, 0x80, 0x80) - luminance('#808080')) < 1e-12);
  assert.ok(Math.abs(contrastOfLum(luminance('#FFFFFF'), luminance('#000000')) - 21) < 1e-9);
  assert.ok(Math.abs(contrast('#2A5D8F', '#FAF6EE') - contrastOfLum(luminance('#2A5D8F'), luminance('#FAF6EE'))) < 1e-12);
});

test('contrastCheck (stub): text over light pixels is refused, the copy is hidden only while sampling, and the style is removed', async () => {
  const targets = [{ label: 'Support the 2026–2027 season', fg: 'paper', large: true, x: 96, y: 300, w: 400, h: 120 }];
  const pg = stubContrastPage(targets, (rects) => rects.map((r) => grey(r.w * r.h, 240)));
  const { problems, measured } = await contrastCheck(pg);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /"Support the 2026–2027 season" over the photo: 10th-percentile contrast 1\.\d\d:1 with paper, below 3:1/);
  assert.equal(measured[0].ok, false);
  assert.equal(pg.state.screenshotWhileStyled, true, 'the background was screenshotted with the copy hidden');
  assert.equal(pg.state.removed, true, 'the hiding style is removed before the final PNG');
});

test('contrastCheck (stub): text over dark pixels passes and reports the measured percentile', async () => {
  const targets = [{ label: 'Help us reach $10,000', fg: 'paper', large: true, x: 96, y: 500, w: 300, h: 40 }];
  const pg = stubContrastPage(targets, (rects) => rects.map((r) => grey(r.w * r.h, 25)));
  const { problems, measured } = await contrastCheck(pg);
  assert.deepEqual(problems, []);
  assert.equal(measured[0].ok, true);
  assert.ok(measured[0].p10 >= 3, String(measured[0].p10));
});

test('contrastCheck (real Chromium): paper text on a paper ground is refused; ink on paper passes; the sampled box is the glyph box', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gfm-probe-'));
  const probe = (color) => `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body style="margin:0">`
    + `<div class="ig-artboard" style="position:relative;width:1280px;height:720px;overflow:hidden;background:var(--jho-paper)">`
    + `<div data-frame data-copy style="position:absolute;left:96px;top:300px;width:1088px">`
    + `<div data-fg="${color}" data-contrast="large" style="font-family:var(--jho-font-display);font-weight:900;font-size:56px;color:var(--jho-${color})">Support the 2026–2027 season</div>`
    + `</div></div></body></html>`;
  const run = (color) => renderPage({
    root: DS_ROOT, pagePath: `/gfm-contrast-${color}.html`, html: probe(color), width: 1280, height: 720,
    viewport: { width: 1280, height: 720 }, scale: 2, selector: '.ig-artboard', png: path.join(dir, `${color}.png`),
    requireFonts: [], dc: false, imageTimeoutMs: 3000,
    assertions: async (pg) => (await contrastCheck(pg, 2)).problems,
  });
  try {
    await assert.rejects(run('paper'), /"Support the 2026–2027 season" over the photo: 10th-percentile contrast 1\.0\d:1 with paper/);
    const ok = await run('ink');
    assert.equal(ok.png.width, 2560, 'the PNG is 2x the 1280 CSS layout');
    // The sampled pixels are the glyph box at device scale: 2x2 device pixels for each CSS pixel of the box.
    let area = null;
    await renderPage({
      root: DS_ROOT, pagePath: '/gfm-contrast-area.html', html: probe('ink'), width: 1280, height: 720,
      viewport: { width: 1280, height: 720 }, scale: 2, selector: '.ig-artboard', png: path.join(dir, 'area.png'),
      requireFonts: [], dc: false, imageTimeoutMs: 3000,
      assertions: async (pg) => { const c = await contrastCheck(pg, 2); area = c.measured; return c.problems; },
    });
    assert.equal(area[0].pixels, area[0].w * area[0].h * 4);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('readPhotos: refuses a folder inside the repo, a non-JPEG, and a missing photo; reads two JPEGs as data URIs', async () => {
  await assert.rejects(readPhotos(path.join(REPO, '.claude')), /--photos must be outside the repo/);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gfm-photos-'));
  try {
    await assert.rejects(readPhotos(dir), /missing photo/);
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    await writeFile(path.join(dir, PHOTO_FILES.church), Buffer.from('not a jpeg'));
    await writeFile(path.join(dir, PHOTO_FILES.stage), jpeg);
    await assert.rejects(readPhotos(dir), /is not a JPEG/);
    await writeFile(path.join(dir, PHOTO_FILES.church), jpeg);
    const got = await readPhotos(dir);
    assert.equal(got.church, `data:image/jpeg;base64,${jpeg.toString('base64')}`);
    assert.ok(got.stage.startsWith('data:image/jpeg;base64,'));
    assert.ok(MAX_PHOTO_BYTES >= 1024 * 1024);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('data-URI embed: the action photo is a data URI, never a file path, and the page needs no photo asset', () => {
  for (const g of buildActionCover(DSP, ACTION_VARIANTS, FAKE_PHOTOS)) {
    const srcs = [...g.html.matchAll(/<img [^>]*src="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(srcs.length >= 1, g.name);
    for (const s of srcs) assert.ok(s.startsWith('data:image/jpeg;base64,'), `${g.name}: ${s.slice(0, 30)}`);
    assert.doesNotMatch(g.html, /assets\/photos\/(church|stage)|church\.jpg|stage\.jpg/, g.name);
    assert.doesNotMatch(g.html, /assets\/photos\/(alex-wen|michael-lee|orchestra)/, g.name);
  }
});

test('no action photo is committed or added to design-system: the repo holds none of the two photos', () => {
  const tracked = execFileSync('git', ['ls-files'], { cwd: REPO, encoding: 'utf8' }).split('\n');
  assert.deepEqual(tracked.filter((f) => /(^|\/)(church|stage)\.jpg$/i.test(f)), []);
  for (const name of Object.values(PHOTO_FILES)) {
    assert.equal(existsSync(path.join(DS_ROOT, 'assets', 'photos', name)), false, name);
  }
});

test('action HTML: colour only through tokens, one flat color-mix scrim at most, no gradient or blur, and the filter only on E', () => {
  for (const g of buildActionCover(DSP, ACTION_VARIANTS, FAKE_PHOTOS)) {
    assert.doesNotMatch(g.html.replace(/data:image\/jpeg;base64,[A-Za-z0-9+/=]+/g, ''), /#[0-9A-Fa-f]{6}\b|#[0-9A-Fa-f]{3}\b|rgba\(/, g.name);
    assert.doesNotMatch(g.html, /gradient|backdrop|blur|opacity:0|box-shadow:(?!none)/i, g.name);
    assert.ok((g.html.match(/color-mix\(/g) ?? []).length <= 1, `${g.name}: more than one scrim`);
    const filtered = /filter:grayscale/.test(g.html);
    assert.equal(filtered, g.id === 'E', `${g.name}: duotone filter only on E`);
  }
});

test('action copy is the brief in every variant: presenter, headline (on two lines), sub with the goal; no Free Admission, URL or QR', () => {
  assert.deepEqual(HEADLINE_LINES.join(' '), 'Support the 2026–2027 season');
  for (const g of buildActionCover(DSP, ACTION_VARIANTS, FAKE_PHOTOS)) {
    const t = visibleText(g.html);
    assert.ok(t.includes('The Jackson Heights Beautification Group Presents'), g.name);
    assert.ok(t.includes('Support the 2026–2027 season'), g.name);
    assert.ok(t.includes('Help us reach $10,000'), g.name);
    assert.doesNotMatch(t, /free|admission|suggested donation/i, g.name);
    assert.doesNotMatch(g.html, /<svg|donate-on|gofundme\.com|https?:\/\//i, g.name);
  }
});

test('the scheme set is unchanged by the action code: its HTML is the same markup with no data URI and no action copy hooks', () => {
  for (const g of buildGofundmeCover(DSP)) {
    assert.doesNotMatch(g.html, /data-copy|data:image/, g.name);
  }
});

/* ───────────── 720 cover set (--set cover720): for the slot GoFundMe shows at 720 px wide ───────────── */

const COVER720_IDS = ['photo-wordmark', 'type-only', 'action-photo'];

test('cover720 set: three variants named JHO_GoFundMe_Cover720_<id>_2560x1440, 2560x1440 at a 1280x720 layout, cap six', () => {
  assert.deepEqual(COVER720_VARIANTS.map((v) => v.id), COVER720_IDS);
  const out = buildCover720(DSP, COVER720_VARIANTS, FAKE_PHOTOS);
  assert.deepEqual(out.map((g) => g.name), COVER720_IDS.map((id) => `JHO_GoFundMe_Cover720_${id}_2560x1440`));
  for (const g of out) assert.deepEqual([g.outW, g.outH, g.cssW, g.cssH], [2560, 1440, 1280, 720], g.name);
  assert.equal(SETS.cover720.cap, 6);
  assert.equal(graphicName('photo-wordmark', 'cover720'), 'JHO_GoFundMe_Cover720_photo-wordmark_2560x1440');
  assert.equal(graphicName('paper'), 'JHO_GoFundMe_Cover_paper_2560x1440', 'the scheme names are unchanged');
});

test('cover720 set: more than six variants is refused before any render, with the set named by its cap', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gfm-720-cap-'));
  try {
    const seven = Array.from({ length: 7 }, (_, i) => ({ ...COVER720_VARIANTS[1], id: `X${i}` }));
    let renders = 0;
    await assert.rejects(renderGofundmeCover({ outDir: dir, set: 'cover720', schemes: seven, photos: FAKE_PHOTOS,
      render: async () => { renders++; } }), /7 variants, the limit is 6/);
    assert.equal(renders, 0);
    assert.deepEqual(await readdir(dir), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('cover720: every variant passes its static rules; contrast under 4.5:1, a bad photo, ground or layout, or a missing church photo is refused', () => {
  for (const v of COVER720_VARIANTS) assert.deepEqual(cover720Problems(v), [], v.id);
  const typeV = COVER720_VARIANTS[1];
  const plate = COVER720_VARIANTS[2];
  // Why 4.5 here: the 720 cover has no large-text exemption, since the text is only 13 px when shown.
  assert.match(cover720Problems({ ...typeV, colors: { ...typeV.colors, goal: 'tandoor' } }).join(';'),
    /goal tandoor on paper is 3\.74:1, below 4\.5:1/);
  assert.match(cover720Problems({ ...typeV, colors: { ...typeV.colors, goal: 'cilantro' } }).join(';'),
    /goal cilantro on paper is 3\.66:1, below 4\.5:1/);
  assert.match(cover720Problems({ ...plate, colors: { ...plate.colors, text: 'cilantro' } }).join(';'),
    /text cilantro on ink is 4\.39:1, below 4\.5:1/);
  assert.match(cover720Problems({ ...plate, photo: 'stage' }).join(';'), /photo stage is not orchestra, church or none/);
  assert.match(cover720Problems({ ...plate, layout: 'centre' }).join(';'), /layout centre is not photo-band, type or photo-plate/);
  assert.match(cover720Problems({ ...typeV, ground: 'tandoor' }).join(';'), /ground tandoor is not an approved ground/);
  assert.throws(() => buildCover720(DSP, [plate], undefined), /cover720 action-photo needs the church photo/);
  assert.throws(() => buildCover720(DSP, [{ ...typeV, colors: { ...typeV.colors, goal: 'tandoor' } }]),
    /cover720 type-only refused: goal tandoor on paper/);
});

test('cover720: no text is smaller than 23 CSS px; every declared font-size, and every wordmark (horizontal = height, stacked = height / 3.26), is 23 or more', () => {
  for (const g of buildCover720(DSP, COVER720_VARIANTS, FAKE_PHOTOS)) {
    const sizes = [...g.html.matchAll(/font-size:([\d.]+)px/g)].map((m) => Number(m[1]));
    assert.ok(sizes.length >= 1, `${g.id} declares its text sizes`);
    for (const px of sizes) assert.ok(px >= MIN_TEXT_CSS, `${g.id} font-size ${px}px`);
    const marks = [...g.html.matchAll(/orientation="(horizontal|stacked)"[^>]*height="([\d.]+)"/g)];
    assert.ok(marks.length >= 1, `${g.id} has a wordmark`);
    for (const [, orientation, h] of marks) {
      const px = orientation === 'stacked' ? Number(h) / 3.26 : Number(h);
      assert.ok(px >= MIN_TEXT_CSS, `${g.id} ${orientation} wordmark is ${px.toFixed(1)}px`);
    }
  }
});

test('cover720: no presenter line (15 px is too small at 720 wide), no URL, QR or Free Admission; the goal appears only in type-only', () => {
  const out = buildCover720(DSP, COVER720_VARIANTS, FAKE_PHOTOS);
  for (const g of out) {
    const text = visibleText(g.html);
    assert.ok(!text.includes(PRESENTS), `${g.id} has no presenter line`);
    assert.ok(text.includes(HEADLINE_LINES.join(' ')), `${g.id} has the headline`);
    assert.doesNotMatch(text, /Free Admission|https?:|QR/i, g.id);
    assert.equal(text.includes('$10,000'), g.id === 'type-only', `${g.id} goal`);
  }
});

test('cover720: the orchestra photo is served by path from the design system, the church photo is a data URI, and type-only has no image', () => {
  const html = Object.fromEntries(buildCover720(DSP, COVER720_VARIANTS, { church: 'data:image/jpeg;base64,AAAA' })
    .map((g) => [g.id, g.html]));
  assert.match(html['photo-wordmark'], /<img[^>]*src="\.\.\/design-system\/assets\/photos\/orchestra\.jpg"/);
  assert.match(html['action-photo'], /<img[^>]*src="data:image\/jpeg;base64,AAAA"/);
  assert.doesNotMatch(html['action-photo'], /orchestra\.jpg/);
  assert.doesNotMatch(html['type-only'], /<img/);
});

test('readPhotos with names reads only those photos, so cover720 needs church.jpg alone; an unknown or missing name is an error', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gfm-photos-names-'));
  try {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    await writeFile(path.join(dir, PHOTO_FILES.church), jpeg);
    assert.deepEqual(Object.keys(await readPhotos(dir, ['church'])), ['church']);
    assert.deepEqual(await readPhotos(dir, []), {});
    await assert.rejects(readPhotos(dir, ['stage']), /missing photo .*stage\.jpg/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('parseCoverArgs: --photos is accepted for cover720 and refused for the scheme set; --scheme is checked against the cover720 ids', () => {
  assert.deepEqual(parseCoverArgs(['--set', 'cover720', '--photos', '/x', '--scheme', 'action-photo']),
    { set: 'cover720', photos: '/x', scheme: 'action-photo' });
  assert.deepEqual(parseCoverArgs(['--set', 'cover720']), { set: 'cover720' });
  assert.throws(() => parseCoverArgs(['--set', 'cover720', '--scheme', 'A']),
    /unknown scheme A \(one of photo-wordmark, type-only, action-photo\)/);
  assert.throws(() => parseCoverArgs(['--set', 'scheme', '--photos', '/x']), /--photos is only for --set action, cover720 or square/);
});

test('Playwright: fontSizeProblems flags a 22 px line and passes 23 px, on the real computed style', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gfm-font-'));
  const probe = (size) => `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body style="margin:0">`
    + `<div class="ig-artboard" style="position:relative;width:1280px;height:720px;overflow:hidden;background:#fff;font-family:Arial">`
    + `<div style="position:absolute;left:96px;top:300px;font-size:${size}px">Help us reach $10,000</div></div></body></html>`;
  const run = (size) => renderPage({
    root: DS_ROOT, pagePath: '/gfm-font-probe.html', html: probe(size), width: 1280, height: 720,
    viewport: { width: 1280, height: 720 }, scale: 1, selector: '.ig-artboard', png: path.join(dir, 'probe.png'),
    requireFonts: [], dc: false, imageTimeoutMs: 3000,
    assertions: async (pg) => fontSizeProblems(pg, MIN_TEXT_CSS),
  });
  try {
    await assert.rejects(run(22), /"Help us reach \$10,000" is 22px, below the 23px minimum/);
    await run(23);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Playwright: a cover720 variant with text under 23 CSS px is refused by the real render, and nothing is written', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gfm-720-small-'));
  try {
    const small = { ...COVER720_VARIANTS[1], id: 'small-goal', goalSize: 22 };
    await assert.rejects(renderGofundmeCover({ outDir: dir, set: 'cover720', schemes: [small] }),
      /"Help us reach \$10,000" is 22px, below the 23px minimum/);
    assert.deepEqual(await readdir(dir), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/* ───────────────────────── square set (--set square) ───────────────────────── */

const SQUARE_IDS = ['photo-wordmark', 'type-only', 'action-photo'];
const SQUARE_CHURCH = { church: 'data:image/jpeg;base64,AAAA' };
const PUBLIC_URL = 'https://www.gofundme.com/f/jhorchestra-20262027-season';
const QR_OPTS = { ink: 'var(--jho-ink)', paper: 'var(--jho-paper)', style: 'width:100%;height:100%' };

test('square set: three variants named JHO_GoFundMe_Square_<id>_2160x2160, 1080x1080 CSS at device scale 2, cap six', () => {
  assert.deepEqual(SQUARE_VARIANTS.map((v) => v.id), SQUARE_IDS);
  const out = buildSquare(DSP, SQUARE_VARIANTS, SQUARE_CHURCH);
  assert.deepEqual(out.map((g) => g.name), SQUARE_IDS.map((id) => `JHO_GoFundMe_Square_${id}_2160x2160`));
  for (const g of out) assert.deepEqual([g.outW, g.outH, g.cssW, g.cssH], [2160, 2160, 1080, 1080], g.name);
  assert.deepEqual([SQUARE.cssW, SQUARE.scale, SQUARE.outW], [1080, 2, 2160]);
  assert.equal(SETS.square.cap, 6);
  assert.equal(graphicName('type-only', 'square'), 'JHO_GoFundMe_Square_type-only_2160x2160');
  assert.equal(graphicName('paper'), 'JHO_GoFundMe_Cover_paper_2560x1440', 'the scheme names are unchanged');
});

test('square set: the inset is the central 90% (a 5% margin, 54 CSS px a side), not the 85% of the cover sets', () => {
  assert.equal(SQUARE_MARGIN, 0.05);
  for (const g of buildSquare(DSP, SQUARE_VARIANTS, SQUARE_CHURCH)) {
    assert.deepEqual(g.inset, { l: 54, r: 54, t: 54, b: 54 }, g.name);
  }
});

test('square set: more than six variants is refused before any render, with the set named by its cap', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gfm-square-cap-'));
  try {
    const seven = Array.from({ length: 7 }, (_, i) => ({ ...SQUARE_VARIANTS[1], id: `X${i}` }));
    let renders = 0;
    await assert.rejects(renderGofundmeCover({ outDir: dir, set: 'square', schemes: seven, photos: SQUARE_CHURCH,
      render: async () => { renders++; } }), /7 variants, the limit is 6/);
    assert.equal(renders, 0);
    assert.deepEqual(await readdir(dir), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('square set: every variant passes its static rules; contrast under 4.5:1, a small text size, a bad ground or layout are refused', () => {
  for (const v of SQUARE_VARIANTS) assert.deepEqual(squareProblems(v), [], v.id);
  const typeV = SQUARE_VARIANTS[1];
  const plate = SQUARE_VARIANTS[2];
  // Why 4.5 here: the square is read on a phone at about 10 pt, so the large-text 3:1 exemption is not used.
  assert.match(squareProblems({ ...typeV, colors: { ...typeV.colors, goal: 'tandoor' } }).join(';'),
    /goal tandoor on paper is 3\.74:1, below 4\.5:1/);
  assert.match(squareProblems({ ...plate, colors: { ...plate.colors, text: 'cilantro' } }).join(';'),
    /text cilantro on ink is 4\.39:1, below 4\.5:1/);
  assert.match(squareProblems({ ...typeV, wordmarkH: 27 }).join(';'), /wordmarkH 27px is below the 28px minimum/);
  assert.match(squareProblems({ ...typeV, goalSize: 26 }).join(';'), /goalSize 26px is below the 28px minimum/);
  assert.match(squareProblems({ ...typeV, ground: 'tandoor' }).join(';'), /ground tandoor is not an approved ground/);
  assert.match(squareProblems({ ...typeV, layout: 'centre' }).join(';'), /layout centre is not photo-band, type or photo-plate/);
  assert.match(squareProblems({ ...typeV, qrPlace: 'left' }).join(';'), /qrPlace left is not beside or above/);
  assert.throws(() => buildSquare(DSP, [{ ...typeV, colors: { ...typeV.colors, goal: 'tandoor' } }], SQUARE_CHURCH),
    /square type-only refused: goal tandoor on paper/);
  assert.throws(() => buildSquare(DSP, [plate], undefined), /square action-photo needs the church photo/);
});

test('square set: the QR is at least 300 output px and 4 output px per module (quiet zone included), for the campaign link', () => {
  assert.deepEqual(qrProblems(PUBLIC_URL), []);
  const modules = encodeQr(PUBLIC_URL).size + 8; // 4-module quiet zone on each side, as qrSvg draws it
  const outPx = SQUARE_QR_CSS * SQUARE.scale;
  assert.ok(outPx >= 300, `${outPx} output px`);
  assert.ok(outPx / modules >= 4, `${(outPx / modules).toFixed(2)} output px per module`);
  // Refused: a link that is not the public page, and a tile too small for the rule.
  assert.match(qrProblems('https://www.gofundme.com/manage/jhorchestra').join(';'), /organizer dashboard/);
  assert.match(qrProblems('http://www.gofundme.com/f/jhorchestra-20262027-season').join(';'), /must be https/);
});

test('square set: the QR encodes the campaign link: the tile is qrSvg of copy.url, for a link from --data', () => {
  const next = validateCampaign({ ...DEFAULT_CAMPAIGN, season: '2027-2028', title: 'Support the Jackson Heights Orchestra 2027-2028 Season',
    goal: 25000, slug: 'jhorchestra-20272028-season', publicUrl: 'https://www.gofundme.com/f/jhorchestra-20272028-season',
    givingTuesdayIso: '2027-11-30', launchIso: '2027-07-01' });
  const copy = copyFor(next);
  const [g] = buildSquare(DSP, [SQUARE_VARIANTS[1]], undefined, copy);
  assert.ok(g.html.includes(qrSvg(copy.url, QR_OPTS)), 'the QR is the 2027-2028 link');
  assert.notEqual(qrSvg(copy.url, QR_OPTS), qrSvg(PUBLIC_URL, QR_OPTS));
  const text = visibleText(g.html);
  assert.ok(text.includes('Support the 2027–2028 season'), 'the headline comes from the campaign season');
  assert.ok(text.includes('Help us reach $25,000'), 'the goal comes from the campaign');
  assert.ok(text.includes('gofundme.com'), 'the visible URL under the QR');
  // The default copy is the 2026-2027 link.
  const [d] = buildSquare(DSP, [SQUARE_VARIANTS[1]], undefined, copyFor(validateCampaign(DEFAULT_CAMPAIGN)));
  assert.ok(d.html.includes(qrSvg(PUBLIC_URL, QR_OPTS)));
});

test('square copy: the brief lines are present, and no "Link in bio", presenter line, Free Admission or raised figure appears', () => {
  for (const g of buildSquare(DSP, SQUARE_VARIANTS, SQUARE_CHURCH)) {
    const t = visibleText(g.html);
    assert.ok(t.includes('Support the 2026–2027 season'), g.id);
    assert.ok(t.includes('Scan to give'), `${g.id} has "Scan to give" beside or above the QR`);
    assert.ok(t.includes('gofundme.com'), `${g.id} has gofundme.com under the QR`);
    assert.doesNotMatch(t, /link in bio/i, g.id);
    assert.ok(!t.includes(PRESENTS), `${g.id} has no presenter line (it would need two lines at 28 px)`);
    assert.doesNotMatch(t, /free|admission|raised|donors|%/i, g.id);
    assert.equal(t.includes('Help us reach $10,000'), g.id === 'type-only', `${g.id}: the goal line only where there is room`);
    assert.equal(new Set(t.match(/\$[\d,.]+/g) ?? []).size, g.id === 'type-only' ? 1 : 0, g.id);
  }
});

test('square set: every font-size is 28 CSS px or more, and every wordmark (horizontal, height = font-size) is too', () => {
  assert.equal(SQUARE_MIN_TEXT_CSS, 28);
  assert.equal(SQUARE_LABEL_PX, 28);
  for (const g of buildSquare(DSP, SQUARE_VARIANTS, SQUARE_CHURCH)) {
    const sizes = [...g.html.matchAll(/font-size:([\d.]+)px/g)].map((m) => Number(m[1]));
    assert.ok(sizes.length >= 3, `${g.id} declares its text sizes`);
    for (const px of sizes) assert.ok(px >= SQUARE_MIN_TEXT_CSS, `${g.id} font-size ${px}px`);
    const marks = [...g.html.matchAll(/orientation="horizontal"[^>]*height="([\d.]+)"/g)];
    assert.ok(marks.length >= 1, `${g.id} has a wordmark`);
    for (const [, h] of marks) assert.ok(Number(h) >= SQUARE_MIN_TEXT_CSS, `${g.id} wordmark ${h}px`);
  }
});

test('square set: the orchestra photo is served by path, the church photo is a data URI, type-only has no image; no hex literal reaches the page', () => {
  const html = Object.fromEntries(buildSquare(DSP, SQUARE_VARIANTS, SQUARE_CHURCH).map((g) => [g.id, g.html]));
  assert.match(html['photo-wordmark'], /<img[^>]*src="\.\.\/design-system\/assets\/photos\/orchestra\.jpg"/);
  assert.match(html['photo-wordmark'], /object-position:50% 50%/, 'centre crop');
  assert.match(html['action-photo'], /<img[^>]*src="data:image\/jpeg;base64,AAAA"/);
  assert.doesNotMatch(html['action-photo'], /orchestra\.jpg/);
  assert.doesNotMatch(html['type-only'], /<img/);
  for (const v of SQUARE_IDS) assert.doesNotMatch(html[v].replace(/<svg[\s\S]*?<\/svg>/g, ''), /#[0-9a-f]{6}\b|rgba\(/i, v);
});

test('square set: the image stays inside the 1080 artboard, and the QR sits in a tile with no overlay in the static markup', () => {
  for (const g of buildSquare(DSP, SQUARE_VARIANTS, SQUARE_CHURCH)) {
    assert.equal((g.html.match(/data-qr/g) ?? []).length, 1, `${g.id} has one QR tile`);
    assert.match(g.html, /class="ig-artboard" style="[^"]*width:1080px;height:1080px/, g.id);
  }
});

test('parseCoverArgs: --set square takes --photos (for the church variant) and --scheme checked against the square ids', () => {
  assert.deepEqual(parseCoverArgs(['--set', 'square', '--photos', '/x', '--scheme', 'action-photo']),
    { set: 'square', photos: '/x', scheme: 'action-photo' });
  assert.deepEqual(parseCoverArgs(['--set', 'square']), { set: 'square' });
  assert.throws(() => parseCoverArgs(['--set', 'square', '--scheme', 'A']),
    /unknown scheme A \(one of photo-wordmark, type-only, action-photo\)/);
});

test('square set: the injected renderer gets 2160x2160 at scale 2, the verify hook runs on each temp PNG, and every file moves into place', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gfm-square-ok-'));
  try {
    const seen = [];
    const out = await renderGofundmeCover({ outDir: dir, set: 'square', photos: SQUARE_CHURCH, render: fakeRender(),
      verify: async (png, g) => { seen.push([path.basename(png), g.id]); return []; } });
    assert.deepEqual(out.map((r) => r.size), ['2160x2160', '2160x2160', '2160x2160']);
    assert.deepEqual(seen.map(([, id]) => id), SQUARE_IDS, 'verify ran once per variant, in order');
    const files = (await readdir(dir)).sort();
    assert.deepEqual(files, SQUARE_IDS.flatMap((id) => [`JHO_GoFundMe_Square_${id}_2160x2160.html`, `JHO_GoFundMe_Square_${id}_2160x2160.png`]).sort());
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('square set: a PNG that fails verify aborts the run; nothing is moved into outDir and the temp folder is removed', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gfm-square-verify-'));
  try {
    await assert.rejects(renderGofundmeCover({ outDir: dir, set: 'square', photos: SQUARE_CHURCH, render: fakeRender(),
      verify: async (png) => (png.includes('type-only') ? ['no QR code could be read from type-only'] : []) }),
    /JHO_GoFundMe_Square_type-only_2160x2160\.png failed its check: no QR code could be read/);
    assert.deepEqual(await readdir(dir), [], 'no PNG or HTML was moved, and no temp folder is left');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('minTextFontPx and qrOverlapProblems on a probe (real Chromium): the smallest text size is reported, and a line over the QR is flagged', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gfm-square-probe-'));
  const page = (overlay) => `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body style="margin:0">`
    + `<div class="ig-artboard" style="position:relative;width:1080px;height:1080px;overflow:hidden;background:#fff;font-family:Arial">`
    + `<div style="position:absolute;left:100px;top:100px;font-size:28px">Scan to give</div>`
    + `<div data-qr style="position:absolute;left:100px;top:300px;width:220px;height:220px;background:#000"></div>`
    + (overlay ? `<div style="position:absolute;left:120px;top:320px;font-size:28px">over the code</div>` : '')
    + `</div></body></html>`;
  // renderPage takes the assertion problems as an array, so the measured values are kept in closure variables.
  const run = async (overlay) => {
    const seen = {};
    await renderPage({
      root: DS_ROOT, pagePath: '/gfm-square-probe.html', html: page(overlay), width: 1080, height: 1080,
      viewport: { width: 1080, height: 1080 }, scale: 1, selector: '.ig-artboard', png: path.join(dir, 'probe.png'),
      requireFonts: [], dc: false, imageTimeoutMs: 3000,
      assertions: async (pg) => {
        seen.min = await minTextFontPx(pg);
        seen.over = await qrOverlapProblems(pg);
        return [];
      },
    });
    return seen;
  };
  try {
    const clean = await run(false);
    assert.equal(clean.min, 28);
    assert.deepEqual(clean.over, []);
    const bad = await run(true);
    assert.match(bad.over.join(';'), /"over the code" overlaps the QR code/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Playwright: fontSizeProblems flags a 27 px line on the square and passes 28 px, with the phone-size note', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gfm-square-font-'));
  const probe = (size) => `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body style="margin:0">`
    + `<div class="ig-artboard" style="position:relative;width:1080px;height:1080px;overflow:hidden;background:#fff;font-family:Arial">`
    + `<div style="position:absolute;left:96px;top:300px;font-size:${size}px">Help us reach $10,000</div></div></body></html>`;
  const run = (size) => renderPage({
    root: DS_ROOT, pagePath: '/gfm-square-font-probe.html', html: probe(size), width: 1080, height: 1080,
    viewport: { width: 1080, height: 1080 }, scale: 1, selector: '.ig-artboard', png: path.join(dir, 'probe.png'),
    requireFonts: [], dc: false, imageTimeoutMs: 3000,
    assertions: async (pg) => fontSizeProblems(pg, SQUARE_MIN_TEXT_CSS, SQUARE_FONT_NOTE),
  });
  try {
    await assert.rejects(run(27), new RegExp(`"Help us reach \\$10,000" is 27px, below the 28px minimum \\(shown on a 390 pt phone`));
    await run(28);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the square goal line is refused at build time when declared under 28 px, before any render', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gfm-square-small-'));
  try {
    const small = { ...SQUARE_VARIANTS[1], id: 'small-goal', goalSize: 27 };
    let renders = 0;
    await assert.rejects(renderGofundmeCover({ outDir: dir, set: 'square', schemes: [small], render: async () => { renders++; }, verify: async () => [] }),
      /square small-goal refused: goalSize 27px is below the 28px minimum/);
    assert.equal(renders, 0);
    assert.deepEqual(await readdir(dir), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('square set: the QR quiet zone is one constant, shared by the module-size check and the rendered tile', () => {
  assert.equal(QR_QUIET_MODULES, QR_QUIET, 'the size rule and qrSvg read the same quiet zone');
  const [g] = buildSquare(DSP, [SQUARE_VARIANTS[1]], undefined, copyFor(validateCampaign(DEFAULT_CAMPAIGN)));
  assert.ok(g.html.includes(qrSvg(PUBLIC_URL, { ...QR_OPTS, quiet: QR_QUIET_MODULES })), 'the tile is drawn with that quiet zone');
});

test('square set: refuses to render without a verify hook (the QR decode gate), before any render', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gfm-square-noverify-'));
  try {
    let renders = 0;
    await assert.rejects(renderGofundmeCover({ outDir: dir, set: 'square', photos: SQUARE_CHURCH, render: async () => { renders++; } }),
      /the square set needs a verify hook \(the QR decode gate\); refusing to render without one/);
    assert.equal(renders, 0);
    assert.deepEqual(await readdir(dir), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('stageDir: the files are written to the staging folder, outDir gets nothing, and the HTML links are relative to outDir (where they end up)', async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'gfm-square-stage-'));
  const outDir = path.join(base, 'out');
  const stageDir = path.join(base, 'stage');
  try {
    await mkdir(outDir); await mkdir(stageDir);
    const out = await renderGofundmeCover({ outDir, stageDir, set: 'square', photos: SQUARE_CHURCH, render: fakeRender(),
      verify: async () => [] });
    assert.deepEqual(await readdir(outDir), [], 'nothing reached outDir');
    assert.ok((await readdir(stageDir)).includes('JHO_GoFundMe_Square_type-only_2160x2160.png'));
    assert.ok(out[0].png.startsWith(stageDir), 'the results point at the staged files');
    const html = await readFile(path.join(stageDir, 'JHO_GoFundMe_Square_photo-wordmark_2160x2160.html'), 'utf8');
    const dsRel = path.relative(outDir, await realpath(DS_ROOT)).split(path.sep).join('/');
    assert.ok(html.includes(`${dsRel}/assets/photos/orchestra.jpg`), 'the photo link is relative to the final folder');
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('Playwright: the Wordmark is measured on the rendered page: its host and every text span compute to the declared height; a wrong declared height is flagged', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gfm-square-wm-'));
  try {
    const v = SQUARE_VARIANTS[1];
    const [g] = buildSquare('.', [v], undefined);
    const seen = {};
    await renderPage({
      root: DS_ROOT, pagePath: '/' + g.name + '.html', html: g.html, width: 1080, height: 1080,
      viewport: { width: 1080, height: 1080 }, scale: 1, selector: '.ig-artboard', png: path.join(dir, 'wm.png'),
      assertions: async (pg) => {
        seen.marks = await measureWordmarks(pg);
        seen.right = await wordmarkProblems(pg, v.wordmarkH);
        seen.wrong = await wordmarkProblems(pg, v.wordmarkH - 8);
        return [];
      },
    });
    assert.equal(seen.marks.length, 1, 'one wordmark on the artboard');
    assert.equal(seen.marks[0].hostPx, v.wordmarkH, 'the host font-size is the measured height');
    assert.ok(seen.marks[0].spanPx.length >= 3, 'the text lives in its child spans (light DOM, no shadow root)');
    assert.deepEqual(seen.marks[0].spanPx, seen.marks[0].spanPx.map(() => v.wordmarkH), 'each span measures the same');
    assert.deepEqual(seen.right, []);
    assert.match(seen.wrong.join(';'), new RegExp(`renders at ${v.wordmarkH}px, declared ${v.wordmarkH - 8}px`));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
