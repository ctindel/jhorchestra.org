#!/usr/bin/env node
/**
 * jho-instagram — Giving Tuesday graphics (Tuesday, December 1, 2026).
 *
 *   GivingTuesday-A  1:1  (700 CSS px artboard -> 1080x1080)  paper: "Giving Tuesday" + $10,000 goal
 *   GivingTuesday-B  1:1                                       ink:   "Help us reach $10,000 for the 2026–2027 season"
 *   GivingTuesday-A  9:16 (340 CSS px wide -> 1080x1920)        same ideas, key text inside the story safe zone
 *   GivingTuesday-B  9:16
 *
 * CLI:  node .claude/skills/jho-instagram/make-giving.mjs [--data <campaign.<season>.json>] [--out <dir>] [--url <https gofundme url>]
 *          [--allow-manage-url]
 *   --data takes the season, goal, Giving Tuesday date and public link from a campaign file (jho-gofundme-campaign).
 *   Without it, the 2026-2027 defaults (DEFAULT_COPY) are used, and the output is unchanged.
 *   --out defaults to <repo>/pr/<Giving Tuesday yyyymmdd>_GivingTuesday (gitignored), i.e. pr/20261201_GivingTuesday
 *   by default. It must resolve to a folder inside <repo>/pr/.
 *   --url is the link the QR encodes. It must be https on gofundme.com. Default: the campaign's public link (GIVE_URL).
 *   With --data, a --url that differs from the file's publicUrl is refused.
 *   --allow-manage-url lets a /manage/ (organizer dashboard) link be encoded. Without it, /manage/ is refused.
 *
 * Copy is fixed in this file, except the season, goal, date and link, which come from the campaign copy (DEFAULT_COPY, or
 * --data). The presenter line
 * follows the design-system rule for social graphics (design-system/CLAUDE.md). No statistic, progress bar or
 * raised-so-far figure appears, and no "why" claim is made, since none was supplied. The GoFundMe link is encoded
 * in the QR code and shown as "gofundme.com". Squares say "Link in bio". Stories say "Tap to give" and leave an
 * empty sticker area for the Instagram link sticker.
 *
 * Built on make-instagram.mjs (kit components, page shell, zoom-exact artboards, overflow check) and jho-render
 * (renderPage). The QR is from qr.mjs, which has no dependencies.
 */
import { mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderPage } from '../jho-render/render.mjs';
import { esc } from '../jho-concert-poster/make-poster.mjs';
import {
  artboard, css, isInside, mosaic, NS, overflowProblems, page, parseArgs, resolveOutDir, STORY, SQUARE, wordmark,
} from './make-instagram.mjs';
import { qrSvg, QR_QUIET } from './qr.mjs';
import { refuseUnsafeTargets } from './make-gofundme-cover.mjs';
import { decodeQrPng, qrVerifyProblems } from '../jho-gofundme-campaign/gate.mjs';
import { copyFor, DEFAULT_COPY, loadCampaign } from '../jho-gofundme-campaign/campaign.mjs';

const SKILL_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(SKILL_DIR, '../../..');
const DS_ROOT = path.join(REPO, 'design-system');
/** Output folder for the 2026-2027 campaign. Other seasons: defaultGivingOut(copy). */
const DEFAULT_OUT = path.join(REPO, 'pr', '20261201_GivingTuesday');

/** The 2026-2027 values, from DEFAULT_COPY (campaign.mjs, pinned to campaign.2026-2027.json by a test). */
export const ISO = DEFAULT_COPY.givingIso;
export const GIVING_DAY = DEFAULT_COPY.givingDay;
export const GOAL = DEFAULT_COPY.goal;
const PRESENTS = 'The Jackson Heights Beautification Group Presents';
const HANDLE = '@jhorchestra';
/** Brand line from the kit's IG-Brand card (design-system/ui_kits/print_social/Social.jsx). Not a claim. */
const BRAND_LINE = 'An orchestra as many voices — tuned to the rhythm of Jackson Heights.';

/**
 * The public donation link the QR code encodes. Confirmed by the user. renderGiving still refuses a /manage/
 * (organizer dashboard) link unless allowManageUrl is set (--allow-manage-url), so a dashboard link cannot
 * reach the graphics by accident. Override with --url for any other https gofundme.com link.
 */
export const GIVE_URL = DEFAULT_COPY.url;
/** Text shown on the graphics. The QR encodes the URL, not this. */
export const GIVE_LABEL = 'gofundme.com';
const GIVE_HOSTS = new Set(['gofundme.com', 'www.gofundme.com']);

/**
 * Story safe zones, in 1920 px output frame units. Instagram draws its header over the top of a story and its reply
 * bar over the bottom, so key content stays between them. The user set 215 px top and 255 px bottom for this layout
 * (the bottom is deeper because the reply bar is taller than the header). Content spans 215 to 1665.
 */
export const STORY_SAFE_TOP_OUT = 215;
export const STORY_SAFE_BOTTOM_OUT = 255;
const toCssY = (outY) => (outY * STORY.cssH) / STORY.outH;
/** Safe-zone insets in artboard CSS px, as used by the bounds check. */
const SAFE_CSS = { top: toCssY(STORY_SAFE_TOP_OUT), bottom: toCssY(STORY_SAFE_BOTTOM_OUT) };
/** Bottom edge of the story sticker zone and of all story content, output px (the 1665 px content edge). */
export const STORY_BOTTOM_OUT = STORY.outH - STORY_SAFE_BOTTOM_OUT;
const STORY_PAD = { top: SAFE_CSS.top, bottom: SAFE_CSS.bottom, side: 24 };
/** Empty area for the user's Instagram link sticker: 420 x 160 output px, in artboard CSS px. Keep it empty. */
const STICKER = { w: (420 * STORY.cssW) / STORY.outW, h: (160 * STORY.cssH) / STORY.outH };
/**
 * Square QR size, in CSS px. The GIVE_URL symbol is version 4, 33 modules, or 41 with its quiet zone. 128 CSS px is
 * 198 output px, which is about 4.8 output px per module, enough for a phone to read at Instagram's display size.
 */
const SQUARE_QR = 128;
/** Square wordmark height, CSS px. Reduced from 120 to make room for the larger QR. */
const SQUARE_MARK = 96;
/**
 * Story QR size, CSS px. 108 CSS px is about 343 output px, which is 41 modules (with the quiet zone) at about 8.4
 * output px each. The story QR is the largest code on any graphic, so it scans at a glance from the phone's screen.
 */
export const STORY_QR = 108;
/**
 * Story wordmark font size, CSS px, for the one-line (horizontal) lockup. The stacked lockup needs about 3.3 times
 * this in height, so one line frees the height the larger type needs. It spans nearly the full content width.
 */
const STORY_MARK = 22;

const DISPLAY = 'var(--jho-font-display)';
const TEXT = 'var(--jho-font-text)';

/** A is paper (IG-Concert family). B is ink (IG-Brand family). Both are ports of approved kit looks. */
const THEME = {
  A: {
    ground: 'var(--jho-paper)', text: 'var(--jho-ink)', muted: 'var(--jho-muted)', accent: 'var(--jho-tandoor)',
    goal: 'var(--jho-ink)', rule: 'var(--jho-ink)', footRule: 'var(--jho-border)', wordmark: 'subway',
  },
  B: {
    ground: 'var(--jho-ink)', text: 'var(--jho-paper)', muted: 'rgba(250,246,238,0.65)', accent: 'var(--jho-saffron)',
    goal: 'var(--jho-saffron)', rule: 'var(--jho-paper)', footRule: 'var(--jho-border-invert)', wordmark: 'tandoor',
  },
};

/**
 * Throws unless iso is a Tuesday. This checks the weekday only. That the date is Giving Tuesday (the Tuesday after
 * Thanksgiving, the 4th Thursday of November) is checked where the campaign file is validated, against the computed date.
 * @param {string} iso YYYY-MM-DD
 */
export function assertGivingDay(iso = ISO) {
  const [y, m, d] = iso.split('-').map(Number);
  const day = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  if (day !== 2) throw new Error(`make-giving: ${iso} is not a Tuesday (Giving Tuesday is a Tuesday)`);
}

/**
 * Validates the link the QR encodes. It must be an https URL on gofundme.com. A /manage/ path is the organizer
 * dashboard, not the public donation page, so it is refused unless allowManage is set.
 * @param {string} url
 * @param {{allowManage?: boolean}} [opts]
 * @returns {string} the url, unchanged
 */
export function checkGiveUrl(url, { allowManage = false } = {}) {
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`make-giving: the donation link is not a URL: ${url}`);
  }
  if (u.protocol !== 'https:') throw new Error(`make-giving: the donation link must be https, got ${u.protocol}`);
  if (!GIVE_HOSTS.has(u.hostname)) throw new Error(`make-giving: the donation link must be on gofundme.com, got ${u.hostname}`);
  // The QR must encode the bare public page: no userinfo, port, query (utm) or fragment. Same rules as campaign.mjs publicUrlProblems.
  if (u.username || u.password) throw new Error('make-giving: the donation link must not carry a username or password');
  if (u.port) throw new Error(`make-giving: the donation link must not carry a port, got ${u.port}`);
  if (u.search) throw new Error('make-giving: the donation link must not carry a query string (no utm or other parameters)');
  if (u.hash) throw new Error('make-giving: the donation link must not carry a fragment');
  // The QR encodes this exact string: it must already be canonical (no :443, no uppercase host, no bare ? or #).
  if (u.href !== url) throw new Error(`make-giving: the donation link must be canonical (${u.href}), got ${JSON.stringify(url)}`);
  if (/[?#]$/.test(url)) throw new Error('make-giving: the donation link must not end in a bare ? or #');
  if (/\/manage\//.test(u.pathname) && !allowManage) {
    throw new Error(
      `make-giving: ${url} is the GoFundMe organizer dashboard link (/manage/), not the public donation page. `
      + 'Use the public /f/ link with --url, or pass --allow-manage-url to encode the dashboard link anyway.',
    );
  }
  return url;
}

/**
 * The output folder must resolve (through any symlink) to a folder inside <repo>/pr/. The check is on the real path,
 * so a symlink cannot route the files elsewhere.
 * @param {string} [arg] --out, or undefined for the default folder
 * @returns {Promise<string>} real absolute path
 */
export async function resolveGivingOutDir(arg, fallback = DEFAULT_OUT) {
  const target = await resolveOutDir(arg ?? fallback);
  const prReal = path.join(await realpath(REPO), 'pr');
  if (!isInside(prReal, target)) {
    throw new Error(`make-giving: --out must be inside ${prReal}, got ${target}`);
  }
  return target;
}

/** Donate-QR block: ink modules on a paper plate with a 4-module quiet zone, so it scans on either ground. */
function qrBlock(size, t, url, { label = true } = {}) {
  return `<div style="${css({ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 5 })}">`
    + `<div style="${css({ width: size, height: size, lineHeight: 0 })}">`
    + qrSvg(url, { ink: 'var(--jho-ink)', paper: 'var(--jho-paper)', quiet: QR_QUIET, style: 'width:100%;height:100%' })
    + `</div>`
    + (label ? `<div style="${css({ fontFamily: TEXT, fontWeight: 700, fontSize: 9, letterSpacing: '0.2em', textTransform: 'uppercase',
        whiteSpace: 'nowrap', color: t.muted })}">Donate →</div>` : '')
    + `</div>`;
}

/** Link block for the 1:1 footers: the visible URL and "Link in bio" (Instagram images are not clickable). */
function linkBlock(t, { nameSize }) {
  return `<div>`
    + `<div style="${css({ fontFamily: DISPLAY, fontWeight: 800, fontSize: nameSize, letterSpacing: '-0.01em', lineHeight: 1.1, whiteSpace: 'nowrap' })}">${esc(GIVE_LABEL)}</div>`
    + `<div style="${css({ fontSize: 11, letterSpacing: '0.2em', textTransform: 'uppercase', color: t.muted, fontWeight: 700, marginTop: 3 })}">Link in bio</div>`
    + `</div>`;
}

/** Presenter line: the design-system rule applies to every social graphic (CLAUDE.md). */
function presenter(t, { size, letterSpacing, nowrap }) {
  return `<div style="${css({ fontSize: size, color: t.muted, lineHeight: 1.3, fontWeight: 600, textTransform: 'uppercase',
      letterSpacing, whiteSpace: nowrap ? 'nowrap' : 'normal', textWrap: 'balance' })}">${esc(PRESENTS)}</div>`;
}

/* ───────────────────────── 1:1 ───────────────────────── */

/** Variant A, paper. The IG-Concert masthead, then "Giving Tuesday" and the goal, then the link footer. */
function squareA(t, url, copy) {
  return `
<div>
  ${presenter(t, { size: 15, letterSpacing: '0.23em', nowrap: true })}
  <div style="${css({ marginTop: 10, display: 'flex', justifyContent: 'center' })}">${wordmark({ color: t.wordmark, height: SQUARE_MARK, align: 'center' })}</div>
  <div style="${css({ marginTop: 10 })}">${mosaic('bar')}</div>
</div>
<div style="${css({ textAlign: 'center' })}">
  <div style="${css({ fontSize: 14, color: t.accent, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.22em' })}">${esc(copy.givingDay)}</div>
  <div style="${css({ fontFamily: DISPLAY, fontWeight: 900, fontSize: 84, lineHeight: 1.02, letterSpacing: '-0.02em',
      color: t.accent, marginTop: 8, whiteSpace: 'nowrap' })}">Giving Tuesday</div>
  <div style="${css({ marginTop: 18, paddingTop: 14, borderTop: `2px solid ${t.rule}` })}">
    <div style="${css({ fontSize: 12, color: t.accent, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.22em' })}">Goal</div>
    <div style="${css({ fontFamily: DISPLAY, fontWeight: 900, fontSize: 92, lineHeight: 1, letterSpacing: '-0.02em', color: t.goal, marginTop: 4 })}">${esc(copy.goal)}</div>
    <div style="${css({ fontFamily: DISPLAY, fontStyle: 'italic', fontSize: 20, lineHeight: 1.3, color: t.muted, marginTop: 14, textWrap: 'balance' })}">Donate on GoFundMe to support the Jackson Heights Orchestra’s ${copy.season} season.</div>
  </div>
</div>
${footer(t, SQUARE_QR, url)}`;
}

/** Variant B, ink. The IG-Brand card: the headline is the ask, then the kit's brand line. Nothing else is claimed. */
function squareB(t, url, copy) {
  return `
<div>
  ${presenter(t, { size: 15, letterSpacing: '0.23em', nowrap: true })}
  <div style="${css({ marginTop: 10, display: 'flex', justifyContent: 'center' })}">${wordmark({ color: t.wordmark, height: SQUARE_MARK, align: 'center' })}</div>
  <div style="${css({ marginTop: 10 })}">${mosaic('bar')}</div>
</div>
<div style="${css({ display: 'flex', flexDirection: 'column', justifyContent: 'center' })}">
  <div style="${css({ fontSize: 14, color: t.accent, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.22em' })}">Giving Tuesday · ${esc(copy.givingDate)}</div>
  <div style="${css({ fontFamily: DISPLAY, fontWeight: 900, fontSize: 52, lineHeight: 1.04, letterSpacing: '-0.02em', color: t.text, marginTop: 14 })}">Help us reach <span style="${css({ color: t.goal })}">${esc(copy.goal)}</span> for the ${copy.season} season</div>
  <div style="${css({ fontFamily: DISPLAY, fontStyle: 'italic', fontSize: 20, lineHeight: 1.3, color: t.muted, marginTop: 16, maxWidth: 480 })}">${esc(BRAND_LINE)}</div>
</div>
${footer(t, SQUARE_QR, url)}`;
}

/** The 1:1 footer: link, QR, handle. Same three-column rhythm as IG-Concert and IG-Brand. */
function footer(t, qrSize, url) {
  return `<div style="${css({ display: 'grid', gridTemplateColumns: '1fr auto 1fr', alignItems: 'center', gap: 20, paddingTop: 12,
      borderTop: `1px solid ${t.footRule}` })}">
  ${linkBlock(t, { nameSize: 22 })}
  ${qrBlock(qrSize, t, url)}
  <div style="${css({ textAlign: 'right', fontSize: 16, color: t.accent, fontWeight: 700 })}">${esc(HANDLE)}</div>
</div>`;
}

/* ───────────────────────── 9:16 ───────────────────────── */

/**
 * The story top block: the presenter line, then the one-line wordmark. Centred, because the one-line lockup spans the
 * content width and the rest of the story is centred under it.
 */
function storyTop(t) {
  return `<div style="${css({ textAlign: 'center' })}">
  ${presenter(t, { size: 10, letterSpacing: '0.16em', nowrap: false })}
  <div style="${css({ marginTop: 6, display: 'flex', justifyContent: 'center' })}">${storyMark(t)}</div>
</div>`;
}

/**
 * The one-line (horizontal) wordmark from the kit. `height` is the font size for this lockup. The shared wordmark()
 * helper does not expose the orientation prop, so this mounts the same design-system component directly.
 */
function storyMark(t) {
  return `<x-import component-from-global-scope="${NS}.Wordmark" orientation="horizontal" color="${t.wordmark}" height="${STORY_MARK}"></x-import>`;
}

/**
 * Variant A story, paper. The goal figure is the largest type on the graphic and spans about 85% of the width. The
 * middle block is centred between the wordmark and the footer. Content spans 215 to 1665 output px.
 */
function storyA(t, url, copy) {
  return `
${storyTop(t)}
<div style="${css({ display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', textAlign: 'center' })}">
  <div style="${css({ fontFamily: DISPLAY, fontStyle: 'italic', fontWeight: 500, fontSize: 40, lineHeight: 1.02, letterSpacing: '-0.01em', color: t.accent })}">Giving Tuesday</div>
  <div style="${css({ fontSize: 14, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.18em', color: t.text, marginTop: 4 })}">${esc(copy.givingDay)}</div>
  <div style="${css({ alignSelf: 'stretch', marginTop: 10, paddingTop: 8, borderTop: `1.5px solid ${t.rule}` })}">
    <div style="${css({ fontSize: 12, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.2em', color: t.accent })}">Goal</div>
    <div style="${css({ fontFamily: DISPLAY, fontWeight: 900, fontSize: 76, lineHeight: 0.92, letterSpacing: '-0.02em', color: t.goal, marginTop: 2, whiteSpace: 'nowrap' })}">${esc(copy.goal)}</div>
    <p style="${css({ margin: '10px 0 0', fontSize: 13, lineHeight: 1.3, color: t.muted, textWrap: 'balance' })}">Donate on GoFundMe to support the Jackson Heights Orchestra’s ${copy.season} season.</p>
  </div>
</div>
${storyFooter(t, url)}`;
}

/**
 * Variant B story, ink. The headline is the ask, set large and balanced over four lines. The kit's brand line is
 * left out so the headline and the footer keep the story's safe zones.
 */
function storyB(t, url, copy) {
  return `
${storyTop(t)}
<div style="${css({ display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', textAlign: 'center' })}">
  <div style="${css({ fontSize: 12, color: t.accent, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.2em' })}">Giving Tuesday</div>
  <div style="${css({ fontSize: 18, color: t.text, fontWeight: 600, marginTop: 4 })}">${esc(copy.givingDay)}</div>
  <div style="${css({ fontFamily: DISPLAY, fontWeight: 900, fontSize: 39, lineHeight: 1.02, letterSpacing: '-0.02em', color: t.text, marginTop: 14, textWrap: 'balance' })}">Help us reach <span style="${css({ color: t.goal, whiteSpace: 'nowrap' })}">${esc(copy.goal)}</span> for the <span style="${css({ whiteSpace: 'nowrap' })}">${copy.season}</span> season</div>
</div>
${storyFooter(t, url)}`;
}

/**
 * Story bottom block: the QR with the visible URL, the handle and "Tap to give" beside it, then an empty 420 x 160 px
 * area for the user's Instagram link sticker. Stories say no "Link in bio" (the sticker is the link).
 */
function storyFooter(t, url) {
  return `<div style="${css({ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 })}">
  <div style="${css({ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 14, paddingTop: 6, alignSelf: 'stretch', borderTop: `1.5px solid ${t.footRule}` })}">
    ${qrBlock(STORY_QR, t, url, { label: false })}
    <div style="${css({ display: 'flex', flexDirection: 'column', gap: 4 })}">
      <div style="${css({ fontFamily: DISPLAY, fontWeight: 800, fontSize: 24, letterSpacing: '-0.01em', lineHeight: 1.1, whiteSpace: 'nowrap' })}">${esc(GIVE_LABEL)}</div>
      <div style="${css({ fontSize: 16, color: t.accent, fontWeight: 700 })}">${esc(HANDLE)}</div>
      <div style="${css({ fontSize: 12, color: t.accent, fontWeight: 700, letterSpacing: '0.2em', textTransform: 'uppercase', marginTop: 2 })}">Tap to give</div>
    </div>
  </div>
  <div data-sticker-zone="420x160" style="${css({ width: STICKER.w, height: STICKER.h })}"></div>
</div>`;
}

/** Artboard frame: ground, colour and padding. Square and story padding differ. */
function frame(t, ratio) {
  const pad = ratio === '1x1' ? '34px 40px 28px' : `${STORY_PAD.top}px ${STORY_PAD.side}px ${STORY_PAD.bottom}px`;
  return {
    background: t.ground, color: t.text, fontFamily: TEXT, padding: pad, boxSizing: 'border-box',
    display: 'grid', gridTemplateRows: 'auto minmax(0,1fr) auto', gap: ratio === '1x1' ? 14 : 8,
    position: 'relative', overflow: 'hidden',
  };
}

const LAYOUTS = {
  'A-1x1': { variant: 'A', ratio: '1x1', geo: SQUARE, body: squareA, inset: { l: 40, r: 40, t: 34, b: 28 } },
  'B-1x1': { variant: 'B', ratio: '1x1', geo: SQUARE, body: squareB, inset: { l: 40, r: 40, t: 34, b: 28 } },
  'A-9x16': { variant: 'A', ratio: '9x16', geo: STORY, body: storyA, inset: { l: STORY_PAD.side, r: STORY_PAD.side, t: SAFE_CSS.top, b: SAFE_CSS.bottom } },
  'B-9x16': { variant: 'B', ratio: '9x16', geo: STORY, body: storyB, inset: { l: STORY_PAD.side, r: STORY_PAD.side, t: SAFE_CSS.top, b: SAFE_CSS.bottom } },
};

/**
 * The four graphics, pure: no I/O. Each html is a standalone page served from design-system/ at dsp.
 * @param {string} dsp design-system path relative to the HTML's folder ('.' for the in-memory page)
 * @param {string} [url] the link the QR encodes (validated by renderGiving, not here)
 * @returns {Array<{key: string, variant: string, ratio: string, cssW: number, cssH: number, outW: number, outH: number,
 *   inset: {l: number, r: number, t: number, b: number}, html: string}>}
 */
export function buildGiving(dsp, url = GIVE_URL, copy = DEFAULT_COPY) {
  assertGivingDay(copy.givingIso);
  return Object.entries(LAYOUTS).map(([key, L]) => {
    const t = THEME[L.variant];
    const artboardHtml = artboard(L.geo, frame(t, L.ratio), L.body(t, url, copy));
    return {
      key, variant: L.variant, ratio: L.ratio, cssW: L.geo.cssW, cssH: L.geo.cssH, outW: L.geo.outW, outH: L.geo.outH,
      inset: L.inset, html: page(`Giving Tuesday ${L.variant} ${L.ratio}`, dsp, artboardHtml),
    };
  });
}

/**
 * Page check, run on every graphic. Everything in the artboard must sit inside its frame, not just the
 * padding. The inset is in artboard CSS px. Stories pass the story safe zones (215 px top, 255 px bottom) as inset.t and inset.b.
 * @param {import('playwright').Page} pg
 * @param {{cssW: number, inset: {l: number, r: number, t: number, b: number}}} g
 * @returns {Promise<string[]>} problems (empty when the content fits)
 */
export async function boundsProblems(pg, g) {
  return pg.evaluate(({ cssW, inset }) => {
    const art = document.querySelector('.ig-artboard');
    if (!art) return ['no .ig-artboard element on the page'];
    const r = art.getBoundingClientRect();
    const k = r.width / cssW; // output px per artboard CSS px
    const left = r.left + inset.l * k;
    const right = r.right - inset.r * k;
    const top = r.top + inset.t * k;
    const bottom = r.bottom - inset.b * k;
    const problems = [];
    for (const el of art.querySelectorAll('*')) {
      const b = el.getBoundingClientRect();
      if (b.width === 0 && b.height === 0) continue;
      if (b.left < left - 0.5 || b.right > right + 0.5 || b.top < top - 0.5 || b.bottom > bottom + 0.5) {
        const label = (el.textContent || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 40);
        problems.push(`"${label}" is outside the frame or the safe zone (${Math.round(b.left - r.left)},${Math.round(b.top - r.top)} to ${Math.round(b.right - r.left)},${Math.round(b.bottom - r.top)} px)`);
      }
    }
    return problems;
  }, { cssW: g.cssW, inset: g.inset });
}

/**
 * Write each graphic's PNG and HTML into outDir. PNGs render from the in-memory page (served at the design-system
 * root). The HTML uses paths relative to outDir, so it opens from there. HTML is written only after every PNG has
 * rendered. If any render fails, the PNGs written in this run are removed, so no partial set is left behind.
 * @param {{outDir: string, stageDir?: string, render?: typeof renderPage, url?: string, allowManageUrl?: boolean, verify?: (png: string, g: object) => Promise<string[]>}} opts
 *   stageDir, when given, receives the files instead of outDir (HTML links stay relative to outDir). verify, when given, checks
 *   each rendered PNG in the temp folder before anything is moved (the QR decode gate).
 *   outDir is a real path already checked by resolveGivingOutDir. render is injectable for tests.
 * @returns {Promise<Array<{graphic: string, ratio: string, html: string, png: string, size: string, hosts: string[], warnings: string[]}>>}
 */
export async function renderGiving({ outDir, stageDir, render = renderPage, copy = DEFAULT_COPY, url = copy.url, allowManageUrl = false, verify }) {
  checkGiveUrl(url, { allowManage: allowManageUrl });
  const dest = stageDir ?? outDir;
  await mkdir(outDir, { recursive: true });
  await mkdir(dest, { recursive: true });
  const fileDsp = path.relative(outDir, await realpath(DS_ROOT)).split(path.sep).join('/');
  const served = buildGiving('.', url, copy);
  const files = buildGiving(fileDsp, url, copy);
  const baseOf = (g) => `JHO_${copy.givingIso}_GivingTuesday-${g.variant}_${g.ratio}`;
  // Same pattern as make-gofundme-cover.mjs: render and write into a temp folder inside outDir, refuse symlinks and folders at
  // the final paths before and after, then move every file into place. A failed run leaves earlier output untouched.
  const finalPaths = served.flatMap((g) => [path.join(dest, baseOf(g) + '.png'), path.join(dest, baseOf(g) + '.html')]);
  await refuseTargets(finalPaths);
  const tmp = await mkdtemp(path.join(dest, '.gfm-giving-'));
  try {
    const results = [];
    for (const g of served) {
      const base = baseOf(g);
      const r = await render({
        root: DS_ROOT,
        pagePath: '/' + base + '.html',
        html: g.html,
        width: g.outW,
        height: g.outH,
        viewport: { width: g.outW, height: g.outH },
        scale: 1,
        selector: '.ig-artboard',
        png: path.join(tmp, base + '.png'),
        assertions: async (pg) => [...(await overflowProblems(pg)), ...(await boundsProblems(pg, g))],
      });
      if (r.png.width !== g.outW || r.png.height !== g.outH) {
        throw new Error(`${base}.png is ${r.png.width}x${r.png.height}, expected ${g.outW}x${g.outH}`);
      }
      if (verify) {
        const vp = await verify(path.join(tmp, base + '.png'), g);
        if (vp.length) throw new Error(`${base}.png failed its check: ${vp.join('; ')}`);
      }
      results.push({
        graphic: `GivingTuesday-${g.variant}`, ratio: g.ratio, html: path.join(dest, base + '.html'),
        png: path.join(dest, base + '.png'), size: `${g.outW}x${g.outH}`, hosts: r.hosts, warnings: r.warnings,
      });
    }
    // HTML paths are relative to outDir (where the files end up), so the temp folder does not change them.
    for (const f of files) {
      const g = served.find((s) => s.key === f.key);
      await writeFile(path.join(tmp, baseOf(g) + '.html'), f.html, { encoding: 'utf8', flag: 'wx' });
    }
    await refuseTargets(finalPaths);
    for (const g of served) {
      for (const ext of ['png', 'html']) await rename(path.join(tmp, `${baseOf(g)}.${ext}`), path.join(dest, `${baseOf(g)}.${ext}`));
    }
    return results;
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

/** refuseUnsafeTargets from the cover generator, with this script's name in the message. */
async function refuseTargets(paths) {
  try {
    await refuseUnsafeTargets(paths);
  } catch (err) {
    throw new Error(err.message.replace('make-gofundme-cover:', 'make-giving:'));
  }
}

/** Default output folder for a campaign: <repo>/pr/<Giving Tuesday yyyymmdd>_GivingTuesday (the 2026 value is DEFAULT_OUT). */
export function defaultGivingOut(copy) {
  return path.join(REPO, 'pr', `${copy.compact}_GivingTuesday`);
}

async function cli(argv) {
  const allowManageUrl = argv.includes('--allow-manage-url');
  const a = parseArgs(argv.filter((x) => x !== '--allow-manage-url'));
  const copy = a.data === undefined ? DEFAULT_COPY : copyFor(await loadCampaign(a.data));
  if (a.data !== undefined && a.url !== undefined && a.url !== copy.url) {
    throw new Error(`make-giving: --url ${a.url} differs from the campaign file's publicUrl (${copy.url}). Fix the file or drop --url.`);
  }
  const outDir = await resolveGivingOutDir(a.out, a.data === undefined ? DEFAULT_OUT : defaultGivingOut(copy));
  const url = a.url ?? copy.url;
  // The QR gate: every PNG must decode, with macOS Vision, to exactly the link the QR encodes.
  const verify = (png) => qrVerifyProblems(png, url, decodeQrPng);
  console.log(JSON.stringify(await renderGiving({ outDir, copy, url, allowManageUrl, verify }), null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  cli(process.argv.slice(2)).catch((err) => {
    console.error(err.message.startsWith('make-giving:') ? err.message : `make-giving: ${err.message}`);
    process.exit(1);
  });
}
