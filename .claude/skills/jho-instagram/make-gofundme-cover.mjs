#!/usr/bin/env node
/**
 * jho-instagram — GoFundMe campaign cover for "Support the Jackson Heights Orchestra 2026–2027 season".
 *
 * One size only: 1280x720, 16:9 landscape, used for the cover. Five colour schemes (GoFundMe allows one cover plus
 * five extra photos, so at most six graphics), each written as
 *   JHO_GoFundMe_Cover_<scheme>_1280x720.png and .html
 *   paper          paper ground, ink headline, tandoor goal, subway wordmark. RECOMMENDED COVER: brand-led, highest
 *                  contrast, full mosaic bar visible
 *   ink            ink ground, paper text, saffron (gold) goal, cilantro wordmark
 *   blue           subway (brand blue) ground, paper text, saffron goal and wordmark. The mosaic bar's blue segment
 *                  vanishes on this ground, so not recommended
 *   saffron        saffron ground, ink text (stand-in for the refused tandoor ground). The mosaic bar's saffron
 *                  segment vanishes on this ground, so not recommended
 *   paper-bottom   the paper scheme with the photo band at the bottom
 *
 * CLI:  node .claude/skills/jho-instagram/make-gofundme-cover.mjs [--out <dir>] [--scheme <id>]
 *   Only --out and --scheme are accepted. --scheme takes one id above and defaults to all five.
 *   --out defaults to <repo>/pr/20261201_GivingTuesday (gitignored) and must resolve to a folder inside <repo>/pr/.
 *
 * Colour: every colour is a design-system token (design-system/tokens/colors.css), used through var(--jho-…). No hex
 * literal reaches the HTML. Each scheme is checked against WCAG 2.x contrast on the token hex values before it renders.
 * Body text needs 4.5:1. Large text (the 56px headline, the 28px sub) and the wordmark need 3:1. A scheme that misses
 * its minimum throws. Grounds are limited to paper, ink, subway and saffron, and wordmark colours to the Wordmark
 * component's documented colourways.
 * Refused: a tandoor ground (ink on tandoor is 4.30:1 and paper on tandoor 3.74:1, below 4.5 for the 15px presenter),
 * and a roosevelt (teal) ground (readme: Jacaranda, Hibiscus and Roosevelt "never appear alone", so it is mosaic-only).
 *
 * Copy is fixed in this file, from design-system/CLAUDE.md and the campaign brief. No "Free Admission" line, no
 * statistic, progress figure or claim, no QR code and no URL: the image lives on the GoFundMe page.
 *
 * Layout: a full-bleed band of the approved ensemble photo (design-system/assets/photos/orchestra.jpg), unstyled. The
 * copy sits on the solid ground beside it. No overlay, duotone or gradient is ever on the photo, and the wordmark is
 * never set on it (design-system/readme.md: "no protection gradients", "never set on a busy photo"). The individual
 * headshots are not used. Key content stays inside the central 85% of the frame.
 *
 * Writes go to a temp folder inside the output folder. Files move into place only after every render and check has
 * passed. A failed run deletes its temp folder and leaves any earlier output untouched. A symlink or folder at an
 * output path is refused.
 *
 * Built on make-instagram.mjs (artboard, page, css, wordmark, mosaic, overflowProblems) and jho-render (renderPage).
 */
import { lstat, mkdir, mkdtemp, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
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

/** Fraction of each side kept clear of key content (the central 85%, so a 7.5% margin on each side). */
export const SAFE_MARGIN = 0.075;

/** The one size. bandH is the photo band height in CSS px (= output px). */
export const COVER = { cssW: 1280, cssH: 720, outW: 1280, outH: 720, bandH: 360 };

/** Design-system colour tokens used by the schemes, with their hex values from design-system/tokens/colors.css. */
export const TOKEN_HEX = {
  paper: '#FAF6EE',
  ink: '#141A2A',
  newsprint: '#F3ECDC',
  muted: '#6A6555',
  tandoor: '#E04B2A',
  saffron: '#F2A93B',
  cilantro: '#3A8F6B',
  subway: '#2A5D8F',
};
/** Grounds a scheme may use. Roosevelt (teal) and Tandoor are not here; see the header. */
export const GROUNDS = ['paper', 'ink', 'subway', 'saffron'];
/** The Wordmark component's documented colourways (components/brand/Wordmark.d.ts). White is browser chrome only. */
export const WORDMARK_COLORS = ['subway', 'tandoor', 'cilantro', 'saffron', 'black'];
/** Minimum WCAG 2.x contrast per role. Presenter is 15px body text; the others are large (24px+) or a logo. */
export const CONTRAST_MIN = { presenter: 4.5, text: 3, goal: 3, wordmark: 3 };

/** GoFundMe allows one cover plus up to five extra photos, so at most six graphics. */
export const MAX_VARIANTS = 6;
/** GoFundMe cover photo limit: under 20 MB. Every PNG is checked against it. */
export const MAX_BYTES = 20 * 1024 * 1024;

/** The five schemes. Each names tokens only. The first is the recommended cover. */
export const SCHEMES = [
  { id: 'paper', layout: 'band-top', ground: 'paper', presenter: 'muted', text: 'ink', goal: 'tandoor', wordmark: 'subway' },
  { id: 'ink', layout: 'band-top', ground: 'ink', presenter: 'newsprint', text: 'paper', goal: 'saffron', wordmark: 'cilantro' },
  { id: 'blue', layout: 'band-top', ground: 'subway', presenter: 'paper', text: 'paper', goal: 'saffron', wordmark: 'saffron' },
  { id: 'saffron', layout: 'band-top', ground: 'saffron', presenter: 'ink', text: 'ink', goal: 'ink', wordmark: 'subway' },
  { id: 'paper-bottom', layout: 'band-bottom', ground: 'paper', presenter: 'muted', text: 'ink', goal: 'tandoor', wordmark: 'subway' },
];

/** WCAG 2.x relative luminance of a #RRGGBB colour. */
export function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2.x contrast ratio of two #RRGGBB colours, 1 to 21. */
export function contrast(a, b) {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/**
 * Problems with a scheme: a ground or colour that is not allowed, a token that does not exist, or a role below its
 * contrast minimum. Empty when the scheme may render.
 * @param {{id?: string, ground: string, presenter: string, text: string, goal: string, wordmark: string}} s
 * @returns {string[]}
 */
export function schemeProblems(s) {
  const problems = [];
  if (!GROUNDS.includes(s.ground)) {
    problems.push(`ground ${s.ground} is not an approved ground (${GROUNDS.join(', ')})`);
  }
  if (!WORDMARK_COLORS.includes(s.wordmark)) {
    problems.push(`wordmark ${s.wordmark} is not a Wordmark colourway (${WORDMARK_COLORS.join(', ')})`);
  }
  const ground = TOKEN_HEX[s.ground];
  for (const role of Object.keys(CONTRAST_MIN)) {
    const token = s[role];
    if (!(token in TOKEN_HEX)) {
      problems.push(`${role} ${token} is not a design-system token`);
      continue;
    }
    if (!ground) continue;
    const ratio = contrast(TOKEN_HEX[token], ground);
    if (ratio < CONTRAST_MIN[role]) {
      problems.push(`${role} ${token} on ${s.ground} is ${ratio.toFixed(2)}:1, below ${CONTRAST_MIN[role]}:1`);
    }
  }
  return problems;
}

/** Inset of the 85% safe zone for a graphic, in its own CSS px. */
export function safeInset(g) {
  return { l: g.cssW * SAFE_MARGIN, r: g.cssW * SAFE_MARGIN, t: g.cssH * SAFE_MARGIN, b: g.cssH * SAFE_MARGIN };
}

/** Horizontal (one-line) Wordmark, live Playfair 900 type. Layout is on the wrapper, appearance on props. */
function horizontalMark(s, height) {
  return `<x-import component-from-global-scope="${NS}.Wordmark" orientation="horizontal" color="${s.wordmark}" height="${height}"></x-import>`;
}

/** The photo band. Full bleed, so it is marked data-frame and the safe-zone check skips it. */
function photoBand(dsp) {
  return `<div data-frame style="${css({ position: 'relative', height: COVER.bandH, overflow: 'hidden', display: 'block' })}">`
    + `<img data-frame src="${esc(`${dsp}/${PHOTO}`)}" alt="${esc(PHOTO_ALT)}" style="${css({ position: 'absolute', top: 0, left: 0,
        width: '100%', height: '100%', objectFit: 'cover', objectPosition: '50% 10%', display: 'block' })}">`
    + `</div>`;
}

/**
 * Copy block: on the solid ground, beside the band. Centred. Its box is the full width (data-frame), but every line of
 * text inside it is held to the 85% safe zone. The padding is that zone.
 */
function copyBlock(s) {
  const i = safeInset(COVER);
  const col = (t) => `var(--jho-${t})`;
  return `<div data-frame style="${css({ padding: `${i.t}px ${i.l}px ${i.b}px`, boxSizing: 'border-box', display: 'flex',
      flexDirection: 'column', justifyContent: 'center', alignItems: 'center', textAlign: 'center', minHeight: 0 })}">`
    + `<div style="${css({ fontSize: 15, color: col(s.presenter), lineHeight: 1.3, fontWeight: 600, textTransform: 'uppercase',
        letterSpacing: '0.23em', whiteSpace: 'nowrap' })}">${esc(PRESENTS)}</div>`
    + `<div style="${css({ marginTop: 12, display: 'flex', justifyContent: 'center' })}">${horizontalMark(s, 40)}</div>`
    + `<div style="${css({ marginTop: 12, width: 360 })}">${mosaic('bar')}</div>`
    + `<div style="${css({ fontFamily: 'var(--jho-font-display)', fontWeight: 900, fontSize: 56, lineHeight: 1.04, letterSpacing: '-0.02em',
        color: col(s.text), marginTop: 16, whiteSpace: 'nowrap' })}">${esc(HEADLINE)}</div>`
    + `<div style="${css({ fontFamily: 'var(--jho-font-display)', fontStyle: 'italic', fontSize: 28, lineHeight: 1.3, color: col(s.text),
        marginTop: 10, whiteSpace: 'nowrap' })}">${esc(SUB_LEAD)}<strong style="${css({ fontStyle: 'normal', fontWeight: 900, color: col(s.goal) })}">${esc(GOAL)}</strong></div>`
    + `</div>`;
}

/** Artboard: ground, band and copy block in the scheme's order. Export is flat (no radius, no shadow). */
function artboardFor(s, dsp) {
  const top = s.layout === 'band-top';
  const rows = top ? `${COVER.bandH}px minmax(0,1fr)` : `minmax(0,1fr) ${COVER.bandH}px`;
  const inner = top ? photoBand(dsp) + copyBlock(s) : copyBlock(s) + photoBand(dsp);
  return artboard({ cssW: COVER.cssW, cssH: COVER.cssH, outW: COVER.outW, outH: COVER.outH }, {
    background: `var(--jho-${s.ground})`, color: `var(--jho-${s.text})`, fontFamily: 'var(--jho-font-text)', position: 'relative',
    overflow: 'hidden', display: 'grid', gridTemplateRows: rows, boxSizing: 'border-box', padding: 0,
  }, inner);
}

/** File stem for a scheme: JHO_GoFundMe_Cover_<scheme>_1280x720. */
export function graphicName(id) {
  return `JHO_GoFundMe_Cover_${id}_${COVER.outW}x${COVER.outH}`;
}

/**
 * The graphics for the given schemes as standalone pages. Pure: no I/O. Throws if any scheme fails its contrast or
 * colour rules, so a refused scheme never renders.
 * @param {string} dsp design-system path relative to the HTML's folder ('.' for the in-memory page)
 * @param {object[]} [schemes] defaults to every scheme
 * @returns {Array<{id: string, name: string, cssW: number, cssH: number, outW: number, outH: number, inset: object, html: string}>}
 */
export function buildGofundmeCover(dsp, schemes = SCHEMES) {
  for (const s of schemes) {
    const problems = schemeProblems(s);
    if (problems.length) {
      throw new Error(`make-gofundme-cover: scheme ${s.id ?? '(unnamed)'} refused: ${problems.join('; ')}`);
    }
  }
  return schemes.map((s) => ({
    id: s.id, name: graphicName(s.id), cssW: COVER.cssW, cssH: COVER.cssH, outW: COVER.outW, outH: COVER.outH,
    inset: safeInset(COVER), html: page(`GoFundMe cover ${s.id}`, dsp, artboardFor(s, dsp)),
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
 * Parses the CLI. Only --out <dir> and --scheme <id> are accepted. Any other flag, a positional argument, a repeated
 * flag, an unknown scheme id or a missing value is an error, so a typo cannot silently change where files go or
 * which schemes render.
 * @param {string[]} argv
 * @returns {{out?: string, scheme?: string}}
 */
export function parseCoverArgs(argv) {
  const args = {};
  const ids = SCHEMES.map((s) => s.id);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a !== '--out' && a !== '--scheme') {
      throw new Error(`make-gofundme-cover: unknown argument ${a} (only --out <dir> and --scheme <id> are accepted)`);
    }
    const key = a.slice(2);
    if (args[key] !== undefined) throw new Error(`make-gofundme-cover: ${a} given more than once`);
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) throw new Error(`make-gofundme-cover: ${a} needs a value`);
    if (key === 'scheme' && !ids.includes(v)) {
      throw new Error(`make-gofundme-cover: unknown scheme ${v} (one of ${ids.join(', ')})`);
    }
    args[key] = v;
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
 * Renders the chosen schemes into a temp folder inside outDir, then moves the files into outDir. Nothing reaches outDir
 * until every render and check has passed. On any failure the temp folder is removed, so only temp files are deleted
 * and earlier output is untouched.
 * @param {{outDir: string, render?: typeof renderPage, schemes?: object[]}} opts outDir is a real path already checked
 *   by resolveCoverOutDir
 * @returns {Promise<Array<{id: string, name: string, html: string, png: string, size: string, bytes: number, hosts: string[], warnings: string[]}>>}
 */
export async function renderGofundmeCover({ outDir, render = renderPage, schemes = SCHEMES }) {
  if (schemes.length > MAX_VARIANTS) throw new Error(`make-gofundme-cover: ${schemes.length} variants, the limit is ${MAX_VARIANTS} (1 cover + 5 extras)`);
  const served = buildGofundmeCover('.', schemes);
  const files = buildGofundmeCover(path.relative(outDir, await realpathOrCreate(outDir, DS_ROOT)).split(path.sep).join('/'), schemes);
  await mkdir(outDir, { recursive: true });
  const finalPaths = served.flatMap((g) => [path.join(outDir, g.name + '.png'), path.join(outDir, g.name + '.html')]);
  await refuseUnsafeTargets(finalPaths);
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
      const bytes = (await stat(tmpPng)).size;
      if (bytes >= MAX_BYTES) throw new Error(`${g.name}.png is ${bytes} bytes, over the 20 MB cover limit`);
      results.push({ id: g.id, name: g.name, size: `${g.outW}x${g.outH}`, bytes, hosts: r.hosts, warnings: r.warnings });
    }
    // Exclusive create in the fresh temp folder: nothing is overwritten or followed while writing.
    for (const f of files) {
      await writeFile(path.join(tmp, f.name + '.html'), f.html, { encoding: 'utf8', flag: 'wx' });
    }
    // Every check has passed. Re-check the targets, then move the files into place.
    await refuseUnsafeTargets(finalPaths);
    for (const g of served) {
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

/**
 * The real path of outDir, when it exists, or of the design-system root relative to it. outDir may not exist yet on
 * the first run, so the design-system path is resolved directly.
 */
async function realpathOrCreate(outDir, dsRoot) {
  await mkdir(outDir, { recursive: true });
  return realpath(dsRoot);
}

async function cli(argv) {
  const a = parseCoverArgs(argv);
  const outDir = await resolveCoverOutDir(a.out);
  const schemes = a.scheme ? SCHEMES.filter((s) => s.id === a.scheme) : SCHEMES;
  console.log(JSON.stringify(await renderGofundmeCover({ outDir, schemes }), null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  cli(process.argv.slice(2)).catch((err) => {
    console.error(err.message.startsWith('make-gofundme-cover:') ? err.message : `make-gofundme-cover: ${err.message}`);
    process.exit(1);
  });
}
