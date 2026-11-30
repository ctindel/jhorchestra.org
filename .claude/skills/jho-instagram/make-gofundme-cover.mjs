#!/usr/bin/env node
/**
 * jho-instagram — GoFundMe campaign cover and link-preview image for "Support the Jackson Heights Orchestra 2026–2027 season".
 *
 *   JHO_GoFundMe_Cover_1280x720   16:9 landscape, used for the cover
 *   JHO_GoFundMe_Share_1200x630   link preview / social card
 *
 * CLI:  node .claude/skills/jho-instagram/make-gofundme-cover.mjs [--out <dir>]
 *   Only --out is accepted. --out defaults to <repo>/pr/20261201_GivingTuesday (gitignored) and must resolve to a
 *   folder inside <repo>/pr/.
 *
 * Look: the Giving Tuesday paper variant (make-giving.mjs), using the same Wordmark, MosaicRule, fonts and colours.
 * Layout: a full-bleed band of the approved ensemble photo (design-system/assets/photos/orchestra.jpg), unstyled,
 * then the copy on a solid paper ground below it. No duotone, overlay or gradient sits under the type, and the
 * wordmark is never set on the photo (design-system/readme.md: "no protection gradients", "never set on a busy photo").
 * The individual headshots are not used.
 *
 * Copy is fixed in this file, from design-system/CLAUDE.md and the campaign brief. No statistic, progress figure,
 * or claim is made. No QR code and no URL: the image lives on the GoFundMe page.
 *
 * Key content stays inside the central 85% of each frame, so it survives cropping on mobile, on desktop and in link
 * previews. The photo band is full bleed. Only text and rules are held to the 85% zone.
 *
 * Writes go to a temp folder inside the output folder. Files move into place only after every render and check has
 * passed. A failed run deletes its temp folder and leaves any earlier output untouched. A symlink at an output path
 * is refused.
 *
 * Built on make-instagram.mjs (artboard, page, css, wordmark, mosaic, overflowProblems) and jho-render (renderPage).
 */
import { lstat, mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderPage } from '../jho-render/render.mjs';
import { esc } from '../jho-concert-poster/make-poster.mjs';
import {
  artboard, css, isInside, mosaic, NS, overflowProblems, page, resolveOutDir,
} from './make-instagram.mjs';
import { GOAL } from './make-giving.mjs';

const SKILL_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(SKILL_DIR, '../../..');
const DS_ROOT = path.join(REPO, 'design-system');
const DEFAULT_OUT = path.join(REPO, 'pr', '20261201_GivingTuesday');

/** The one group photo used. Real documentary ensemble photography (design-system/readme.md, Imagery). */
export const PHOTO = 'assets/photos/orchestra.jpg';
/** Alt text. Names no individual. */
export const PHOTO_ALT = 'The Jackson Heights Orchestra on stage';

/** Presenter line, design-system/CLAUDE.md: required on all posters, programs and social graphics. */
export const PRESENTS = 'The Jackson Heights Beautification Group Presents';
/** Headline and sub, from the campaign brief. The en dash is U+2013. */
export const HEADLINE = 'Support the 2026–2027 season';
export const SUB_LEAD = 'Help us reach ';

/** Share of each side kept clear of key content (the central 85%, so a 7.5% margin on each side). */
export const SAFE_MARGIN = 0.075;

/** The two graphics. bandH is the photo band height in CSS px (= output px); the copy block sits below it. */
export const COVER = { name: 'JHO_GoFundMe_Cover_1280x720', cssW: 1280, cssH: 720, outW: 1280, outH: 720, bandH: 360 };
export const SHARE = { name: 'JHO_GoFundMe_Share_1200x630', cssW: 1200, cssH: 630, outW: 1200, outH: 630, bandH: 290 };
export const GRAPHICS = [COVER, SHARE];

const DISPLAY = 'var(--jho-font-display)';
const TEXT = 'var(--jho-font-text)';
/** Giving Tuesday paper variant (make-giving.mjs THEME.A). */
const PAPER = { ground: 'var(--jho-paper)', text: 'var(--jho-ink)', muted: 'var(--jho-muted)', accent: 'var(--jho-tandoor)', wordmark: 'subway' };
/** Mosaic bar width, CSS px. The bar geometry (4 px tall, 3 px gaps) is fixed by the design system. */
const MOSAIC_W = 360;

/** Inset of the 85% safe zone for a graphic, in its own CSS px. */
export function safeInset(g) {
  return { l: g.cssW * SAFE_MARGIN, r: g.cssW * SAFE_MARGIN, t: g.cssH * SAFE_MARGIN, b: g.cssH * SAFE_MARGIN };
}

/** Horizontal (one-line) Wordmark, live Playfair 900 type. Layout is on the wrapper, appearance on props. */
function horizontalMark(height) {
  return `<x-import component-from-global-scope="${NS}.Wordmark" orientation="horizontal" color="${PAPER.wordmark}" height="${height}"></x-import>`;
}

/** Top block: the photo band. Full bleed, so it is marked data-frame and the safe-zone check skips it. */
function photoBand(g, dsp) {
  return `<div data-frame style="${css({ position: 'relative', height: g.bandH, overflow: 'hidden', display: 'block' })}">`
    + `<img data-frame src="${esc(`${dsp}/${PHOTO}`)}" alt="${esc(PHOTO_ALT)}" style="${css({ position: 'absolute', top: 0, left: 0,
        width: '100%', height: '100%', objectFit: 'cover', objectPosition: '50% 10%', display: 'block' })}">`
    + `</div>`;
}

/**
 * Copy block: on the solid paper ground, below the band. Centred. Its box is the full width (data-frame), but every
 * line of text inside it is held to the 85% safe zone. The padding is that zone.
 */
function copyBlock(g) {
  const i = safeInset(g);
  return `<div data-frame style="${css({ padding: `${i.t}px ${i.l}px ${i.b}px`, boxSizing: 'border-box', display: 'flex',
      flexDirection: 'column', justifyContent: 'center', alignItems: 'center', textAlign: 'center', minHeight: 0 })}">`
    + `<div style="${css({ fontSize: 15, color: PAPER.muted, lineHeight: 1.3, fontWeight: 600, textTransform: 'uppercase',
        letterSpacing: '0.23em', whiteSpace: 'nowrap' })}">${esc(PRESENTS)}</div>`
    + `<div style="${css({ marginTop: 12, display: 'flex', justifyContent: 'center' })}">${horizontalMark(40)}</div>`
    + `<div style="${css({ marginTop: 12, width: MOSAIC_W })}">${mosaic('bar')}</div>`
    + `<div style="${css({ fontFamily: DISPLAY, fontWeight: 900, fontSize: 56, lineHeight: 1.04, letterSpacing: '-0.02em',
        color: PAPER.text, marginTop: 16, whiteSpace: 'nowrap' })}">${esc(HEADLINE)}</div>`
    + `<div style="${css({ fontFamily: DISPLAY, fontStyle: 'italic', fontSize: 28, lineHeight: 1.3, color: PAPER.text, marginTop: 10,
        whiteSpace: 'nowrap' })}">${esc(SUB_LEAD)}<strong style="${css({ fontStyle: 'normal', fontWeight: 900, color: PAPER.accent })}">${esc(GOAL)}</strong></div>`
    + `</div>`;
}

/** Artboard: paper ground, band on top, copy block filling the rest. Export is flat (no radius, no shadow). */
function artboardFor(g, dsp) {
  return artboard({ cssW: g.cssW, cssH: g.cssH, outW: g.outW, outH: g.outH }, {
    background: PAPER.ground, color: PAPER.text, fontFamily: TEXT, position: 'relative', overflow: 'hidden',
    display: 'grid', gridTemplateRows: `${g.bandH}px minmax(0,1fr)`, boxSizing: 'border-box', padding: 0,
  }, photoBand(g, dsp) + copyBlock(g));
}

/**
 * The two graphics as standalone pages. Pure: no I/O.
 * @param {string} dsp design-system path relative to the HTML's folder ('.' for the in-memory page)
 * @returns {Array<{name: string, cssW: number, cssH: number, outW: number, outH: number, inset: object, html: string}>}
 */
export function buildGofundmeCover(dsp) {
  return GRAPHICS.map((g) => ({
    name: g.name, cssW: g.cssW, cssH: g.cssH, outW: g.outW, outH: g.outH, inset: safeInset(g),
    html: page(`GoFundMe ${g.name}`, dsp, artboardFor(g, dsp)),
  }));
}

/**
 * Safe-zone check, run on every graphic. Every line of text must sit inside the 85% zone, measured from the glyphs:
 * a Range over each element's own text nodes gives the real text extent, so a nowrap line that runs past its box is
 * caught. Elements with no text of their own (wrappers, the wordmark and mosaic mounts) are measured by their box.
 * Elements marked data-frame are full-bleed boxes and are skipped; their text children are still checked.
 * @param {import('playwright').Page} pg
 * @param {{cssW: number, inset: {l: number, r: number, t: number, b: number}}} g
 * @returns {Promise<string[]>} problems (empty when the content fits)
 */
export async function safeZoneProblems(pg, g) {
  return pg.evaluate(({ cssW, inset }) => {
    const art = document.querySelector('.ig-artboard');
    if (!art) return ['no .ig-artboard element on the page'];
    const r = art.getBoundingClientRect();
    const k = r.width / cssW; // output px per artboard CSS px
    const left = r.left + inset.l * k;
    const right = r.right - inset.r * k;
    const top = r.top + inset.t * k;
    const bottom = r.bottom - inset.b * k;
    /** The union of the glyph rects of an element's own text, or null when it has no own text. */
    const textExtent = (el) => {
      const texts = [...el.childNodes].filter((n) => n.nodeType === 3 && n.nodeValue.trim() !== '');
      if (!texts.length) return null;
      const range = document.createRange();
      let box = null;
      for (const t of texts) {
        range.selectNodeContents(t);
        const b = range.getBoundingClientRect();
        if (b.width === 0 && b.height === 0) continue;
        box = box
          ? { left: Math.min(box.left, b.left), top: Math.min(box.top, b.top), right: Math.max(box.right, b.right), bottom: Math.max(box.bottom, b.bottom) }
          : { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
      }
      return box;
    };
    const problems = [];
    for (const el of art.querySelectorAll('*')) {
      if (el.hasAttribute('data-frame')) continue;
      const b = textExtent(el) ?? el.getBoundingClientRect();
      if (b.right - b.left === 0 && b.bottom - b.top === 0) continue;
      if (b.left < left - 0.5 || b.right > right + 0.5 || b.top < top - 0.5 || b.bottom > bottom + 0.5) {
        const label = (el.textContent || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 40);
        problems.push(`"${label}" is outside the 85% safe zone (${Math.round(b.left - r.left)},${Math.round(b.top - r.top)} to ${Math.round(b.right - r.left)},${Math.round(b.bottom - r.top)} px)`);
      }
    }
    return problems;
  }, { cssW: g.cssW, inset: g.inset });
}

/**
 * Photo check: every image on the artboard must have loaded (naturalWidth > 0). A missing or broken photo would
 * otherwise ship as an empty band.
 * @param {import('playwright').Page} pg
 * @returns {Promise<string[]>} problems (empty when the photo loaded)
 */
export async function photoProblems(pg) {
  return pg.evaluate(() => {
    const imgs = [...document.querySelectorAll('.ig-artboard img')];
    if (!imgs.length) return ['no photo on the page'];
    return imgs
      .filter((i) => !(i.complete && i.naturalWidth > 0))
      .map((i) => `photo did not load: ${i.getAttribute('src')}`);
  });
}

/**
 * The output folder must resolve (through any symlink) to a folder inside <repo>/pr/.
 * @param {string} [arg] --out, or undefined for the default folder
 * @returns {Promise<string>} real absolute path
 */
export async function resolveCoverOutDir(arg) {
  const target = await resolveOutDir(arg ?? DEFAULT_OUT);
  const prReal = path.join(await realpath(REPO), 'pr');
  if (!isInside(prReal, target)) {
    throw new Error(`make-gofundme-cover: --out must be inside ${prReal}, got ${target}`);
  }
  return target;
}

/**
 * Parses the CLI. Only --out <dir> is accepted. Any other flag, a positional argument, a repeated --out or a missing
 * value is an error, so a typo cannot silently change where files go.
 * @param {string[]} argv
 * @returns {{out?: string}}
 */
export function parseCoverArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a !== '--out') throw new Error(`make-gofundme-cover: unknown argument ${a} (only --out <dir> is accepted)`);
    if (args.out !== undefined) throw new Error('make-gofundme-cover: --out given more than once');
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) throw new Error('make-gofundme-cover: --out needs a folder path');
    args.out = v;
    i++;
  }
  return args;
}

/**
 * Refuses any output path that already exists as a symlink or a folder. A symlink would route the write to wherever it
 * points, and a folder cannot be replaced by a file. A missing path is fine.
 * @param {string[]} paths
 */
export async function refuseUnsafeTargets(paths) {
  for (const p of paths) {
    let st;
    try {
      st = await lstat(p);
    } catch (err) {
      if (err.code === 'ENOENT') continue;
      throw err;
    }
    if (st.isSymbolicLink()) throw new Error(`make-gofundme-cover: refusing to write ${p}: it is a symbolic link`);
    if (st.isDirectory()) throw new Error(`make-gofundme-cover: refusing to write ${p}: it is a folder`);
  }
}

/**
 * Renders both graphics into a temp folder inside outDir, then moves the four files into outDir. Nothing reaches outDir
 * until every render and check has passed. On any failure the temp folder is removed, so only temp files are deleted
 * and earlier output is untouched.
 * @param {{outDir: string, render?: typeof renderPage}} opts outDir is a real path already checked by resolveCoverOutDir
 * @returns {Promise<Array<{name: string, html: string, png: string, size: string, hosts: string[], warnings: string[]}>>}
 */
export async function renderGofundmeCover({ outDir, render = renderPage }) {
  await mkdir(outDir, { recursive: true });
  const finalPaths = GRAPHICS.flatMap((g) => [path.join(outDir, g.name + '.png'), path.join(outDir, g.name + '.html')]);
  await refuseUnsafeTargets(finalPaths);
  const fileDsp = path.relative(outDir, await realpath(DS_ROOT)).split(path.sep).join('/');
  const served = buildGofundmeCover('.');
  const files = buildGofundmeCover(fileDsp);
  const tmp = await mkdtemp(path.join(outDir, '.gfm-cover-'));
  try {
    const results = [];
    for (const g of served) {
      const tmpPng = path.join(tmp, g.name + '.png');
      const r = await render({
        root: DS_ROOT,
        pagePath: '/' + g.name + '.html',
        html: g.html,
        width: g.outW,
        height: g.outH,
        viewport: { width: g.outW, height: g.outH },
        scale: 1,
        selector: '.ig-artboard',
        png: tmpPng,
        assertions: async (pg) => [
          ...(await overflowProblems(pg)), ...(await safeZoneProblems(pg, g)), ...(await photoProblems(pg)),
        ],
      });
      if (r.png.width !== g.outW || r.png.height !== g.outH) {
        throw new Error(`${g.name}.png is ${r.png.width}x${r.png.height}, expected ${g.outW}x${g.outH}`);
      }
      results.push({ name: g.name, size: `${g.outW}x${g.outH}`, hosts: r.hosts, warnings: r.warnings });
    }
    // Exclusive create in the fresh temp folder: nothing is overwritten or followed while writing.
    for (const f of files) {
      await writeFile(path.join(tmp, f.name + '.html'), f.html, { encoding: 'utf8', flag: 'wx' });
    }
    // Every check has passed. Re-check the targets, then move the files into place.
    await refuseUnsafeTargets(finalPaths);
    for (const g of GRAPHICS) {
      for (const ext of ['png', 'html']) {
        await rename(path.join(tmp, `${g.name}.${ext}`), path.join(outDir, `${g.name}.${ext}`));
      }
    }
    return results.map((r) => ({
      ...r,
      html: path.join(outDir, r.name + '.html'),
      png: path.join(outDir, r.name + '.png'),
    }));
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

async function cli(argv) {
  const a = parseCoverArgs(argv);
  const outDir = await resolveCoverOutDir(a.out);
  console.log(JSON.stringify(await renderGofundmeCover({ outDir }), null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  cli(process.argv.slice(2)).catch((err) => {
    console.error(err.message.startsWith('make-gofundme-cover:') ? err.message : `make-gofundme-cover: ${err.message}`);
    process.exit(1);
  });
}
