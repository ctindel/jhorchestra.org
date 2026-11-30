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
  buildGofundmeCover, COVER, GRAPHICS, HEADLINE, parseCoverArgs, PHOTO, photoProblems, PRESENTS,
  refuseUnsafeTargets, renderGofundmeCover, resolveCoverOutDir, safeInset, SHARE, safeZoneProblems,
} from './make-gofundme-cover.mjs';

const DSP = '../design-system';
const REPO = fileURLToPath(new URL('../../..', import.meta.url));
const DS_ROOT = path.join(REPO, 'design-system');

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

test('two graphics at the exact sizes: 1280x720 cover and 1200x630 share', () => {
  const out = buildGofundmeCover(DSP);
  assert.deepEqual(out.map((g) => [g.name, g.outW, g.outH]), [
    ['JHO_GoFundMe_Cover_1280x720', 1280, 720],
    ['JHO_GoFundMe_Share_1200x630', 1200, 630],
  ]);
  assert.equal(COVER.outW, 1280);
  assert.equal(SHARE.outH, 630);
});

test('the copy is the brief: presenter line, en-dash headline, and the sub with the goal', () => {
  assert.equal(PRESENTS, 'The Jackson Heights Beautification Group Presents');
  assert.equal(HEADLINE, 'Support the 2026–2027 season');
  assert.ok(HEADLINE.includes('–'), 'the season range uses an en dash');
  for (const g of buildGofundmeCover(DSP)) {
    const t = visibleText(g.html);
    assert.ok(t.includes('The Jackson Heights Beautification Group Presents'), g.name);
    assert.ok(t.includes('Support the 2026–2027 season'), g.name);
    assert.ok(t.includes('Help us reach $10,000'), g.name);
  }
});

test('"Free Admission" is not on the image: design-system pairs it with the $20 donation, which does not fit a fundraiser', () => {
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

test('resolveCoverOutDir: the default folder is inside pr/; a folder elsewhere in the repo is refused', async () => {
  const inside = await resolveCoverOutDir(undefined);
  assert.equal(path.basename(inside), '20261201_GivingTuesday');
  assert.equal(path.basename(path.dirname(inside)), 'pr');
  // A repo folder that is not under pr/ takes the pr/ branch and is refused there.
  await assert.rejects(resolveCoverOutDir(path.join(REPO, 'content')), /make-gofundme-cover: --out must be inside .*[\\/]pr, got .*[\\/]content/);
  await assert.rejects(resolveCoverOutDir(path.join(REPO, 'design-system', 'x')), /must not be inside design-system|must be inside/);
  // Outside the repo is refused by the repo check, before the pr/ check.
  await assert.rejects(resolveCoverOutDir(os.tmpdir()), /must be inside/);
});

test('parseCoverArgs accepts only --out <dir>; any other flag or form is an error', () => {
  assert.deepEqual(parseCoverArgs([]), {});
  assert.deepEqual(parseCoverArgs(['--out', '/x/y']), { out: '/x/y' });
  assert.throws(() => parseCoverArgs(['--foo']), /unknown argument --foo \(only --out/);
  assert.throws(() => parseCoverArgs(['--url', 'https://x']), /unknown argument --url/);
  assert.throws(() => parseCoverArgs(['--allow-manage-url']), /unknown argument --allow-manage-url/);
  assert.throws(() => parseCoverArgs(['positional']), /unknown argument positional/);
  assert.throws(() => parseCoverArgs(['--out']), /needs a folder path/);
  assert.throws(() => parseCoverArgs(['--out', '--foo']), /needs a folder path/);
  assert.throws(() => parseCoverArgs(['--out', 'a', '--out', 'b']), /more than once/);
});

test('success: both pairs move into outDir, replacing earlier files, and no temp folder is left', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gfm-out-'));
  try {
    await writeFile(path.join(dir, 'JHO_GoFundMe_Cover_1280x720.png'), 'OLD');
    const render = async (o) => {
      await writeFile(o.png, 'NEW');
      return { png: { width: o.width, height: o.height }, hosts: [], warnings: [] };
    };
    const results = await renderGofundmeCover({ outDir: dir, render });
    assert.deepEqual(results.map((r) => r.size), ['1280x720', '1200x630']);
    assert.equal(results[0].png, path.join(dir, 'JHO_GoFundMe_Cover_1280x720.png'));
    assert.equal(await readFile(path.join(dir, 'JHO_GoFundMe_Cover_1280x720.png'), 'utf8'), 'NEW');
    assert.deepEqual((await readdir(dir)).sort(), [
      'JHO_GoFundMe_Cover_1280x720.html', 'JHO_GoFundMe_Cover_1280x720.png',
      'JHO_GoFundMe_Share_1200x630.html', 'JHO_GoFundMe_Share_1200x630.png',
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('failure leaves earlier good output untouched and removes only the temp folder', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gfm-out-'));
  try {
    const good = ['JHO_GoFundMe_Cover_1280x720.png', 'JHO_GoFundMe_Cover_1280x720.html',
      'JHO_GoFundMe_Share_1200x630.png', 'JHO_GoFundMe_Share_1200x630.html'];
    for (const f of good) await writeFile(path.join(dir, f), 'GOOD ' + f);
    let n = 0;
    const render = async (o) => {
      n++;
      if (n === 2) throw new Error('render checks failed: overflow');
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

test('a size mismatch, found after every render, also leaves earlier output untouched', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gfm-out-'));
  try {
    await writeFile(path.join(dir, 'JHO_GoFundMe_Share_1200x630.png'), 'GOOD');
    const render = async (o) => {
      await writeFile(o.png, 'NEW');
      return { png: { width: o.width - 1, height: o.height }, hosts: [], warnings: [] };
    };
    await assert.rejects(renderGofundmeCover({ outDir: dir, render }), /expected 1280x720/);
    assert.deepEqual(await readdir(dir), ['JHO_GoFundMe_Share_1200x630.png']);
    assert.equal(await readFile(path.join(dir, 'JHO_GoFundMe_Share_1200x630.png'), 'utf8'), 'GOOD');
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
    const link = path.join(dir, 'JHO_GoFundMe_Share_1200x630.html');
    await symlink(target, link);
    let renders = 0;
    const render = async () => { renders++; throw new Error('should not render'); };
    await assert.rejects(renderGofundmeCover({ outDir: dir, render }), /refusing to write .*Share_1200x630\.html: it is a symbolic link/);
    assert.equal(renders, 0, 'refused before rendering');
    assert.equal(await readFile(target, 'utf8'), 'TARGET');
    assert.equal(await readlink(link), target, 'the link is left as it was');
    assert.deepEqual((await readdir(dir)).sort(), ['JHO_GoFundMe_Share_1200x630.html'], 'no temp folder left');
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
    await rm(path.join(dir, 'folder'), { recursive: true, force: true });
    await mkdir(path.join(dir, 'folder'));
    await assert.rejects(refuseUnsafeTargets([path.join(dir, 'folder')]), /it is a folder/);
    assert.ok((await lstat(path.join(dir, 'folder'))).isDirectory());
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
