/**
 * Tests for make-gofundme-cover.mjs. Unit level: no browser. The renderer is injected. The safe-zone check runs against
 * a small stub DOM, so the test controls each box's position. The PNGs themselves are checked by the CLI run (exact
 * size, overflow and safe-zone assertions).
 * Run: node --test .claude/skills/jho-instagram/make-gofundme-cover.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildGofundmeCover, COVER, GRAPHICS, HEADLINE, PHOTO, PRESENTS, renderGofundmeCover, resolveCoverOutDir,
  safeInset, SHARE, safeZoneProblems, FREE_LINE,
} from './make-gofundme-cover.mjs';

const DSP = '../design-system';
const REPO = fileURLToPath(new URL('../../..', import.meta.url));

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

/** Minimal stub of the DOM the safe-zone check reads: one artboard with children at given boxes. */
function stubDom(artRect, children) {
  const box = (r) => ({ left: r.x, top: r.y, right: r.x + r.w, bottom: r.y + r.h, width: r.w, height: r.h });
  const els = children.map((c) => ({
    tagName: 'DIV', textContent: c.text ?? '', attrs: new Set(c.frame ? ['data-frame'] : []),
    hasAttribute(n) { return this.attrs.has(n); },
    getBoundingClientRect() { return box(c.r); },
  }));
  const art = { getBoundingClientRect() { return box(artRect); }, querySelectorAll: () => els };
  globalThis.document = { querySelector: (sel) => (sel === '.ig-artboard' ? art : null) };
}
const fakePage = { evaluate: (fn, arg) => fn(arg) };

test('two graphics at the exact sizes: 1280x720 cover and 1200x630 share', () => {
  const out = buildGofundmeCover(DSP);
  assert.deepEqual(out.map((g) => [g.name, g.outW, g.outH]), [
    ['JHO_GoFundMe_Cover_1280x720', 1280, 720],
    ['JHO_GoFundMe_Share_1200x630', 1200, 630],
  ]);
  assert.equal(COVER.outW, 1280);
  assert.equal(SHARE.outH, 630);
});

test('the copy is the brief: presenter line, en-dash headline, sub with the goal, approved free line', () => {
  assert.equal(PRESENTS, 'The Jackson Heights Beautification Group Presents');
  assert.equal(HEADLINE, 'Support the 2026–2027 season');
  assert.ok(HEADLINE.includes('–'), 'the season range uses an en dash');
  assert.equal(FREE_LINE, 'Free Admission');
  for (const g of buildGofundmeCover(DSP)) {
    const t = visibleText(g.html);
    assert.ok(t.includes('The Jackson Heights Beautification Group Presents'), g.name);
    assert.ok(t.includes('Support the 2026–2027 season'), g.name);
    assert.ok(t.includes('Help us reach $10,000'), g.name);
    assert.ok(t.includes('Free Admission'), g.name);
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
  assert.ok(existsSync(path.join(REPO, 'design-system', PHOTO)), 'the photo file exists in design-system/');
  for (const g of buildGofundmeCover(DSP)) {
    const srcs = [...g.html.matchAll(/<img [^>]*src="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(srcs, [`${DSP}/${PHOTO}`], g.name);
    assert.doesNotMatch(g.html, /alex-wen|michael-lee|wenqi-li|nicholas-pappone/, g.name);
  }
});

test('the photo is unstyled: no filter, blend, gradient, overlay or blur sits on it (design-system imagery and no-protection-gradient rules)', () => {
  for (const g of buildGofundmeCover(DSP)) {
    assert.doesNotMatch(g.html, /filter:|mix-blend|gradient|backdrop|opacity:0\.[0-7]/i, g.name);
  }
});

test('the wordmark is live type (x-import Wordmark), never an <img>, and the mosaic is the bar variant', () => {
  for (const g of buildGofundmeCover(DSP)) {
    assert.match(g.html, /component-from-global-scope="JacksonHeightsOrchestraDesignSystem_6e3e82\.Wordmark"[^>]*orientation="horizontal"/, g.name);
    assert.match(g.html, /component-from-global-scope="JacksonHeightsOrchestraDesignSystem_6e3e82\.MosaicRule" variant="bar"/, g.name);
    assert.doesNotMatch(g.html, /wordmark[^"]*\.png/i, g.name);
  }
});

test('the safe inset is the central 85%: a 7.5% margin on each side', () => {
  for (const g of GRAPHICS) {
    const i = safeInset(g);
    assert.equal(i.l, g.cssW * 0.075);
    assert.equal(i.r, g.cssW * 0.075);
    assert.equal(i.t, g.cssH * 0.075);
    assert.equal(i.b, g.cssH * 0.075);
  }
});

test('esc() is applied: a path with a quote is escaped in the HTML, not left raw', () => {
  const [g] = buildGofundmeCover('a"b');
  assert.ok(g.html.includes('a&quot;b/assets/photos/orchestra.jpg'), 'dsp is escaped in the img src');
  assert.doesNotMatch(g.html, /a"b\//);
});

test('safeZoneProblems: a text box outside the 85% zone is flagged, with its label', async () => {
  const g = { cssW: 1280, cssH: 720, inset: safeInset(COVER) };
  stubDom({ x: 0, y: 0, w: 1280, h: 720 }, [
    { text: 'Too far left', r: { x: 10, y: 300, w: 200, h: 30 } },
  ]);
  const problems = await safeZoneProblems(fakePage, g);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /"Too far left" is outside the 85% safe zone/);
});

test('safeZoneProblems: text inside the zone passes, and a data-frame box spanning the full frame is not flagged', async () => {
  const g = { cssW: 1280, cssH: 720, inset: safeInset(COVER) };
  stubDom({ x: 0, y: 0, w: 1280, h: 720 }, [
    { text: 'Headline', r: { x: 200, y: 400, w: 880, h: 60 } },
    { text: '', frame: true, r: { x: 0, y: 0, w: 1280, h: 380 } },
  ]);
  assert.deepEqual(await safeZoneProblems(fakePage, g), []);
});

test('safeZoneProblems reports a missing artboard', async () => {
  globalThis.document = { querySelector: () => null };
  assert.deepEqual(await safeZoneProblems(fakePage, { cssW: 1280, inset: safeInset(COVER) }),
    ['no .ig-artboard element on the page']);
});

test('resolveCoverOutDir: the default folder is inside pr/; folders outside pr/ are refused', async () => {
  const inside = await resolveCoverOutDir(undefined);
  assert.equal(path.basename(inside), '20261201_GivingTuesday');
  assert.equal(path.basename(path.dirname(inside)), 'pr');
  await assert.rejects(resolveCoverOutDir(path.join(REPO, 'src-not-pr')), /must be inside/);
  await assert.rejects(resolveCoverOutDir(path.join(REPO, 'design-system', 'x')), /must not be inside design-system|must be inside/);
  await assert.rejects(resolveCoverOutDir(os.tmpdir()), /must be inside/);
});

test('renderGofundmeCover writes both PNG and HTML pairs, with the renderer given the exact sizes', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gfm-cover-'));
  try {
    const calls = [];
    const render = async (o) => {
      calls.push(o);
      await writeFile(o.png, 'png');
      return { png: { path: o.png, width: o.width, height: o.height, scale: 1 }, hosts: ['127.0.0.1'], warnings: [] };
    };
    const results = await renderGofundmeCover({ outDir: dir, render });
    assert.deepEqual(calls.map((c) => [c.width, c.height, c.scale, c.selector]), [
      [1280, 720, 1, '.ig-artboard'], [1200, 630, 1, '.ig-artboard'],
    ]);
    assert.deepEqual(results.map((r) => r.size), ['1280x720', '1200x630']);
    assert.deepEqual((await readdir(dir)).sort(), [
      'JHO_GoFundMe_Cover_1280x720.html', 'JHO_GoFundMe_Cover_1280x720.png',
      'JHO_GoFundMe_Share_1200x630.html', 'JHO_GoFundMe_Share_1200x630.png',
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('renderGofundmeCover writes no HTML, and removes the PNG it wrote, when the second render fails', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gfm-cover-'));
  try {
    let n = 0;
    const render = async (o) => {
      n++;
      if (n === 2) throw new Error('render checks failed: overflow');
      await writeFile(o.png, 'png');
      return { png: { width: o.width, height: o.height }, hosts: [], warnings: [] };
    };
    await assert.rejects(renderGofundmeCover({ outDir: dir, render }), /overflow/);
    assert.deepEqual(await readdir(dir), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('renderGofundmeCover fails when a PNG is not the expected size', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gfm-cover-'));
  try {
    const render = async (o) => {
      await writeFile(o.png, 'png');
      return { png: { width: o.width - 1, height: o.height }, hosts: [], warnings: [] };
    };
    await assert.rejects(renderGofundmeCover({ outDir: dir, render }), /expected 1280x720/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
