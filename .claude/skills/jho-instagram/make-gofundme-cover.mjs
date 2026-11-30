#!/usr/bin/env node
/**
 * jho-instagram — GoFundMe campaign cover for "Support the Jackson Heights Orchestra 2026–2027 season".
 *
 * One size only: 2560x1440 PNG (1280x720 CSS layout at device scale 2), 16:9 landscape, used for the cover. Five colour schemes (GoFundMe allows one cover plus
 * five extra photos, so at most six graphics), each written as
 *   JHO_GoFundMe_Cover_<scheme>_2560x1440.png and .html
 *   paper          paper ground, ink headline, tandoor goal, subway wordmark. RECOMMENDED COVER: brand-led, highest
 *                  contrast, full mosaic bar visible
 *   ink            ink ground, paper text, saffron (gold) goal, cilantro wordmark
 *   blue           subway (brand blue) ground, paper text, saffron goal and wordmark. The mosaic bar's blue segment
 *                  vanishes on this ground, so not recommended
 *   saffron        saffron ground, ink text (stand-in for the refused tandoor ground). The mosaic bar's saffron
 *                  segment vanishes on this ground, so not recommended
 *   paper-bottom   the paper scheme with the photo band at the bottom
 *
 * 720 cover set (--set cover720): GoFundMe serves the cover slot at 720x405 and shows it about 722 CSS px wide on a 2x
 * screen, so it is upscaled 2x and soft. These are designed for that: every text element is at least MIN_TEXT_CSS (23)
 * px at the 1280 layout, so 13 px at 720. Only large text, no presenter line, no small goal line. See COVER720_VARIANTS.
 *
 * Square set (--set square): 1080x1080 CSS layout at device scale 2, so 2160x2160 PNG, for members to share on social media
 * and WhatsApp. Three variants (SQUARE_VARIANTS): photo-wordmark, type-only, action-photo. Each carries a QR code for the
 * public campaign link (copy.url), with 'Scan to give' beside it and 'gofundme.com' under it. Text is 28 CSS px or more and
 * inside the central 90%. The QR is never overlaid. The action-photo variant reads church.jpg from --photos. Decode check:
 * make-campaign.mjs (decode-qr.swift).
 *
 * CLI:  node .claude/skills/jho-instagram/make-gofundme-cover.mjs [--data <campaign.<season>.json>] [--out <dir>] [--scheme <id>]
 *          [--set scheme|action|cover720|square] [--photos <dir>]
 *   --data takes the season, goal and photo path from a campaign file (jho-gofundme-campaign). Without it the 2026-2027
 *   copy and photo (DEFAULT_COPY) are used, and the output is unchanged.
 *   --scheme takes one id of the chosen set and defaults to all of it. --set defaults to scheme (the five colour
 *   schemes above). --set action renders the ACTION_VARIANTS exploration (A to E), which needs --photos <dir>: a folder
 *   outside the repo holding church.jpg and stage.jpg (see readPhotos). --set cover720 renders COVER720_VARIANTS;
 *   --photos <dir> is needed only for the action-photo variant and reads church.jpg alone. Each set has its own cap of six graphics.
 *   --out defaults to <repo>/pr/20261201_GivingTuesday (gitignored) and must resolve to a folder inside <repo>/pr/.
 *
 * Action set: a departure from the design-system default, made at the user's request for the GoFundMe cover only
 * (exploration). Copy sits ON a real action photo. Allowed: the full-bleed photo, at most one flat ink scrim, at most
 * one solid plate in a brand ground, and the duotone on E. No gradient, no blur, no added element. Each variant's text
 * is checked against the rendered pixels behind it (10th percentile of contrast over each glyph box: 4.5:1 small,
 * 3:1 large). A variant below that is refused.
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
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderPage } from '../jho-render/render.mjs';
import { esc } from '../jho-concert-poster/make-poster.mjs';
import {
  artboard, css, isInside, mosaic, NS, overflowProblems, page, resolveOutDir,
} from './make-instagram.mjs';
import {
  copyFor, DEFAULT_CAMPAIGN, DEFAULT_COPY, loadCampaign, publicUrlProblems, validateCampaign,
} from '../jho-gofundme-campaign/campaign.mjs';
import {
  campaignPhotoProblems, decodeQrPng, photoConfirmProblems, qrVerifyProblems,
} from '../jho-gofundme-campaign/gate.mjs';
import { encodeQr, qrSvg, QR_QUIET } from './qr.mjs';

const SKILL_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(SKILL_DIR, '../../..');
const DS_ROOT = path.join(REPO, 'design-system');
/** Output folder for the 2026-2027 campaign (the --out default). Other seasons: pr/<Giving Tuesday yyyymmdd>_GivingTuesday. */
const DEFAULT_OUT = path.join(REPO, 'pr', '20261201_GivingTuesday');

/** The one group photo used. Real documentary ensemble photography (design-system/readme.md, Imagery). */
export const PHOTO = DEFAULT_COPY.photo;
/** Alt text. Names no individual. */
export const PHOTO_ALT = 'The Jackson Heights Orchestra on stage';

/** Presenter line, design-system/CLAUDE.md: required on all posters, programs and social graphics. */
export const PRESENTS = 'The Jackson Heights Beautification Group Presents';
/** Headline and sub, from the campaign brief. The en dash is U+2013. The 2026-2027 values, from DEFAULT_COPY. */
export const HEADLINE = DEFAULT_COPY.headline;
export const SUB_LEAD = 'Help us reach ';
/** The headline on two lines in the action set: a forced break keeps the date from splitting at the en dash. */
export const HEADLINE_LINES = DEFAULT_COPY.headlineLines;

/** Fraction of each side kept clear of key content (the central 85%, so a 7.5% margin on each side). */
export const SAFE_MARGIN = 0.075;
/** The square set keeps all text in the central 90% (a 5% margin on each side). */
export const SQUARE_MARGIN = 0.05;

/** The one size. bandH is the photo band height in CSS px (= output px). */
export const COVER = { cssW: 1280, cssH: 720, scale: 2, outW: 2560, outH: 1440, bandH: 360 };
/** The square set (--set square): 1080x1080 CSS layout at device scale 2, for social feed posts and WhatsApp. */
export const SQUARE = { cssW: 1080, cssH: 1080, scale: 2, outW: 2160, outH: 2160 };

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

/**
 * Action-photo set (--set action). EXPLORATION, user-requested for the GoFundMe cover only: the copy is layered ON a
 * real action photo, which departs from design-system/readme.md ("no protection gradients", "never set on a busy
 * photo"). Kept to: a full-bleed photo, at most one flat ink scrim, at most one solid plate in a brand ground, and
 * the duotone on variant E. Text is checked against the rendered pixels behind it (see contrastCheck).
 *   photo     'church' (conductor top-right, strings, church wall) or 'stage' (full orchestra, red backdrop)
 *   scrim     flat ink tint over the whole photo, percent (0 = none). Never a gradient.
 *   plate     a solid brand ground behind the copy { ground, x, y, w, h } in CSS px, or null
 *   copy      { side: 'left'|'right', x: distance from that edge, top | bottom, width, align }
 *   duotone   the photo as ink/saffron (greyscale, multiplied over saffron, lifted to ink)
 */
export const ACTION_VARIANTS = [
  { id: 'A', photo: 'stage', pos: '50% 0%', scrim: 0, duotone: false, plate: null,
    copy: { side: 'left', x: 96, top: 54, width: 560, align: 'left' },
    colors: { presenter: 'newsprint', text: 'paper', goal: 'saffron', wordmark: 'saffron' },
    headline: 56, sub: 28, bar: 320, wordmarkH: 40 },
  { id: 'B', photo: 'stage', pos: '50% 0%', scrim: 0, duotone: false,
    plate: { ground: 'paper', x: 0, y: 340, w: 700, h: 380 },
    copy: { side: 'left', x: 96, top: 372, width: 540, align: 'left' },
    colors: { presenter: 'muted', text: 'ink', goal: 'tandoor', wordmark: 'subway' },
    headline: 56, sub: 28, bar: 360, wordmarkH: 40 },
  { id: 'C', photo: 'church', pos: '50% 0%', scrim: 0, duotone: false,
    plate: { ground: 'subway', x: 0, y: 0, w: 520, h: 720 },
    copy: { side: 'left', x: 96, top: 232, width: 404, align: 'left' },
    colors: { presenter: 'paper', text: 'paper', goal: 'saffron', wordmark: 'saffron' },
    headline: 48, sub: 26, bar: 280, wordmarkH: 32 },
  { id: 'D', photo: 'church', pos: '50% 0%', scrim: 55, duotone: false, plate: null,
    copy: { side: 'left', x: 96, bottom: 54, width: 620, align: 'left' },
    colors: { presenter: 'newsprint', text: 'paper', goal: 'saffron', wordmark: 'saffron' },
    headline: 64, sub: 30, bar: 360, wordmarkH: 40 },
  { id: 'E', photo: 'stage', pos: '50% 0%', scrim: 0, duotone: true, plate: null,
    copy: { side: 'right', x: 96, top: 54, width: 520, align: 'right' },
    colors: { presenter: 'newsprint', text: 'paper', goal: 'saffron', wordmark: 'saffron' },
    headline: 56, sub: 28, bar: 320, wordmarkH: 40 },
];

/** The photo files read from --photos <dir> for the action set. Never in the repo (see readPhotos). */
export const PHOTO_FILES = { church: 'church.jpg', stage: 'stage.jpg' };
/** Largest accepted action photo, bytes. Keeps each standalone HTML to a sane size. */
export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;

/**
 * Minimum computed font-size, CSS px at the 1280 layout, for every text element of the 720 cover set. The cover slot is
 * shown at 720 px wide, so this is 13 px there (x-height about 9 px). Checked on the rendered page (fontSizeProblems).
 */
export const MIN_TEXT_CSS = 23;
/**
 * The fonts the 720 set must load. All its text is Playfair (the live wordmark and headline), with no Inter line, so the
 * renderer's default list (which requires Inter 600) would fail every variant. Passed as requireFonts for this set only.
 */
export const COVER720_FONTS = [{ family: 'Playfair Display', weight: 900 }];
/** Minimum WCAG 2.x contrast for every text role of the 720 cover set. Stricter than the scheme set: no large-text exemption. */
export const CONTRAST_720_MIN = 4.5;

/**
 * The 720 cover set (--set cover720). Every text element is large, with no presenter line and no small goal line.
 * Solid plates only; no gradient, no blur, no overlay. Each variant names tokens only.
 *   photo-band   'photo-wordmark': the orchestra photo full bleed (centre crop, 16:9). A full-width solid paper band at the
 *                bottom holds the live wordmark, the bar and the headline on one line.
 *   type         'type-only': paper ground, no photo. The headline very large on two lines, the wordmark and the goal.
 *   photo-plate  'action-photo': the church action photo full bleed (conductor top-right, kept by a top-aligned crop). A
 *                solid ink plate down the left half holds the stacked wordmark, the bar and the headline on two lines.
 *   photo        'orchestra' (design-system photo, served by path) or 'church' (from --photos, embedded as a data URI), or
 *                null for no photo.
 */
export const COVER720_VARIANTS = [
  { id: 'photo-wordmark', layout: 'photo-band', photo: 'orchestra', pos: '50% 50%',
    plate: { ground: 'paper', h: 280 }, colors: { text: 'ink', wordmark: 'subway' },
    wordmarkH: 64, headline: 56, bar: 360 },
  { id: 'type-only', layout: 'type', photo: null, ground: 'paper', colors: { text: 'ink', wordmark: 'subway', goal: 'subway' },
    wordmarkH: 48, headline: 108, goalSize: 52, bar: 480 },
  { id: 'action-photo', layout: 'photo-plate', photo: 'church', pos: '50% 0%',
    plate: { ground: 'ink', w: 640 }, colors: { text: 'paper', wordmark: 'saffron' },
    wordmarkH: 160, headline: 48, bar: 360 },
];

/**
 * Minimum computed font-size, CSS px at the 1080 square layout, for every text element of the square set (and the wordmark
 * height, which is its font-size). Checked on the rendered page (fontSizeProblems) and on the static variant rules.
 */
export const SQUARE_MIN_TEXT_CSS = 28;
/** Size of the 'Scan to give' and 'gofundme.com' labels beside the QR, CSS px at the 1080 layout. */
export const SQUARE_LABEL_PX = 28;
/** Appended to a square font-size problem: 1080 px shown at a 390 pt phone width makes 28 px about 10 pt. */
export const SQUARE_FONT_NOTE = '(shown on a 390 pt phone screen that is about 10 pt, too small to read in a feed or WhatsApp)';
/** QR tile size, CSS px at the 1080 layout (the tile includes its 4-module quiet zone). 220 px is 440 output px. */
export const SQUARE_QR_CSS = 220;
/** The QR must be at least this many output px across, and at least this many output px per module. */
export const QR_MIN_OUT_PX = 300;
export const QR_MIN_PX_PER_MODULE = 4;
/** Quiet zone, modules on each side, that qrSvg draws (its default). Counted in the module check. */
export const QR_QUIET_MODULES = QR_QUIET;

/**
 * Square set (--set square). Social-share graphics for members to post (Instagram and Facebook feed, WhatsApp): 1:1, the QR
 * encodes the public campaign link, and the text under it says gofundme.com. Not GoFundMe extras (those are 16:9).
 *   photo-wordmark  'photo-band': the orchestra photo, a centre crop, over a paper block with the live wordmark, the bar,
 *                   the 'Support the <season>' headline and the QR (Scan to give beside it). No goal line: no room at size.
 *   type-only       'type': paper ground, no photo. Headline very large on two lines, the wordmark, the goal line and the QR.
 *   action-photo    'photo-plate': the church action photo (--photos), full bleed, with a solid ink plate at the bottom
 *                   holding the wordmark and headline on the left and the QR on the right, with 'Scan to give' above it.
 * Every text colour is a token, checked at 4.5:1 against its solid ground. There is no text over a photo, so there is no
 * pixel check. No presenter line: at 28 px it would take two lines, and the spec allows it to be omitted.
 *   ground   the solid ground under the text (paper, or ink for the action plate)
 *   colors   text, label (Scan to give and gofundme.com), goal, wordmark (a Wordmark colourway)
 */
export const SQUARE_VARIANTS = [
  { id: 'photo-wordmark', layout: 'photo-band', photo: 'orchestra', pos: '50% 50%', bandH: 380, ground: 'paper',
    colors: { text: 'ink', label: 'ink', wordmark: 'subway' },
    wordmarkH: 64, headline: 80, bar: 360, qrPlace: 'beside' },
  { id: 'type-only', layout: 'type', photo: null, ground: 'paper',
    colors: { text: 'ink', label: 'ink', goal: 'subway', wordmark: 'subway' },
    wordmarkH: 72, headline: 92, goalSize: 56, bar: 480, qrPlace: 'beside' },
  { id: 'action-photo', layout: 'photo-plate', photo: 'church', pos: '80% 0%', ground: 'ink',
    plate: { h: 470 }, colors: { text: 'paper', label: 'paper', wordmark: 'saffron' },
    wordmarkH: 60, headline: 64, bar: 340, qrPlace: 'above' },
];

/**
 * The sets. scheme is the default (five colour schemes); action is the --set action exploration; cover720 is the 720 cover
 * set; square is the 1080 social set. Each has its own cap.
 */
export const SETS = {
  scheme: { items: SCHEMES, cap: MAX_VARIANTS },
  action: { items: ACTION_VARIANTS, cap: MAX_VARIANTS },
  cover720: { items: COVER720_VARIANTS, cap: MAX_VARIANTS },
  square: { items: SQUARE_VARIANTS, cap: MAX_VARIANTS },
};

/** Minimum pixel contrast, measured as the 10th percentile over the glyph box (WCAG 1.4.3 thresholds). */
export const PIXEL_PERCENTILE = 0.1;

/** WCAG 2.x relative luminance of an sRGB colour given as 0-255 channels. */
export function relLum(r, g, b) {
  const [R, G, B] = [r, g, b].map((v) => v / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * R + 0.7152 * G + 0.0722 * B;
}

/** WCAG 2.x relative luminance of a #RRGGBB colour. */
export function luminance(hex) {
  return relLum(...[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)));
}

/** WCAG 2.x contrast ratio of two relative luminances, 1 to 21. */
export function contrastOfLum(x, y) {
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** WCAG 2.x contrast ratio of two #RRGGBB colours, 1 to 21. */
export function contrast(a, b) {
  return contrastOfLum(luminance(a), luminance(b));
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

/** Inset of the safe zone for a graphic, in its own CSS px. Default: the 85% zone (SAFE_MARGIN). */
export function safeInset(g, margin = SAFE_MARGIN) {
  return { l: g.cssW * margin, r: g.cssW * margin, t: g.cssH * margin, b: g.cssH * margin };
}

/** Horizontal (one-line) Wordmark, live Playfair 900 type. Layout is on the wrapper, appearance on props. */
function horizontalMark(s, height) {
  return `<x-import component-from-global-scope="${NS}.Wordmark" orientation="horizontal" color="${s.wordmark}" height="${height}"></x-import>`;
}

/** The photo band. Full bleed, so it is marked data-frame and the safe-zone check skips it. */
function photoBand(dsp, copy = DEFAULT_COPY) {
  return `<div data-frame style="${css({ position: 'relative', height: COVER.bandH, overflow: 'hidden', display: 'block' })}">`
    + `<img data-frame src="${esc(`${dsp}/${copy.photo}`)}" alt="${esc(PHOTO_ALT)}" style="${css({ position: 'absolute', top: 0, left: 0,
        width: '100%', height: '100%', objectFit: 'cover', objectPosition: '50% 10%', display: 'block' })}">`
    + `</div>`;
}

/**
 * Copy block: on the solid ground, beside the band. Centred. Its box is the full width (data-frame), but every line of
 * text inside it is held to the 85% safe zone. The padding is that zone.
 */
function copyBlock(s, copy = DEFAULT_COPY) {
  const i = safeInset(COVER);
  const col = (t) => `var(--jho-${t})`;
  return `<div data-frame style="${css({ padding: `${i.t}px ${i.l}px ${i.b}px`, boxSizing: 'border-box', display: 'flex',
      flexDirection: 'column', justifyContent: 'center', alignItems: 'center', textAlign: 'center', minHeight: 0 })}">`
    + `<div style="${css({ fontSize: 15, color: col(s.presenter), lineHeight: 1.3, fontWeight: 600, textTransform: 'uppercase',
        letterSpacing: '0.23em', whiteSpace: 'nowrap' })}">${esc(PRESENTS)}</div>`
    + `<div style="${css({ marginTop: 12, display: 'flex', justifyContent: 'center' })}">${horizontalMark(s, 40)}</div>`
    + `<div style="${css({ marginTop: 12, width: 360 })}">${mosaic('bar')}</div>`
    + `<div style="${css({ fontFamily: 'var(--jho-font-display)', fontWeight: 900, fontSize: 56, lineHeight: 1.04, letterSpacing: '-0.02em',
        color: col(s.text), marginTop: 16, whiteSpace: 'nowrap' })}">${esc(copy.headline)}</div>`
    + `<div style="${css({ fontFamily: 'var(--jho-font-display)', fontStyle: 'italic', fontSize: 28, lineHeight: 1.3, color: col(s.text),
        marginTop: 10, whiteSpace: 'nowrap' })}">${esc(SUB_LEAD)}<strong style="${css({ fontStyle: 'normal', fontWeight: 900, color: col(s.goal) })}">${esc(copy.goal)}</strong></div>`
    + `</div>`;
}

/** Artboard: ground, band and copy block in the scheme's order. Export is flat (no radius, no shadow). */
function artboardFor(s, dsp, copy = DEFAULT_COPY) {
  const top = s.layout === 'band-top';
  const rows = top ? `${COVER.bandH}px minmax(0,1fr)` : `minmax(0,1fr) ${COVER.bandH}px`;
  const inner = top ? photoBand(dsp, copy) + copyBlock(s, copy) : copyBlock(s, copy) + photoBand(dsp, copy);
  return artboard({ cssW: COVER.cssW, cssH: COVER.cssH, outW: COVER.cssW, outH: COVER.cssH }, {
    background: `var(--jho-${s.ground})`, color: `var(--jho-${s.text})`, fontFamily: 'var(--jho-font-text)', position: 'relative',
    overflow: 'hidden', display: 'grid', gridTemplateRows: rows, boxSizing: 'border-box', padding: 0,
  }, inner);
}

/**
 * File stem: JHO_GoFundMe_Cover_<id>_2560x1440 for the scheme set, JHO_GoFundMe_Cover_action-<id>_2560x1440 for action,
 * and JHO_GoFundMe_Cover720_<id>_2560x1440 for the 720 cover set.
 */
export function graphicName(id, set = 'scheme') {
  if (set === 'square') return `JHO_GoFundMe_Square_${id}_${SQUARE.outW}x${SQUARE.outH}`;
  const kind = set === 'cover720' ? 'Cover720' : 'Cover';
  const prefix = set === 'action' ? 'action-' : '';
  return `JHO_GoFundMe_${kind}_${prefix}${id}_${COVER.outW}x${COVER.outH}`;
}

/**
 * Problems with a square variant before it renders: layout, photo, ground, colourway, the contrast of every text colour on
 * its solid ground (4.5:1, no large-text exemption, as the 720 set), and every text size and the wordmark height against
 * SQUARE_MIN_TEXT_CSS. The rendered font sizes are checked again on the page.
 * @param {object} v one of SQUARE_VARIANTS
 * @returns {string[]}
 */
export function squareProblems(v) {
  const problems = [];
  if (!['photo-band', 'type', 'photo-plate'].includes(v.layout)) {
    problems.push(`layout ${v.layout} is not photo-band, type or photo-plate`);
  }
  if (![null, 'orchestra', 'church'].includes(v.photo)) problems.push(`photo ${v.photo} is not orchestra, church or none`);
  if (!GROUNDS.includes(v.ground)) problems.push(`ground ${v.ground} is not an approved ground (${GROUNDS.join(', ')})`);
  if (!WORDMARK_COLORS.includes(v.colors.wordmark)) problems.push(`wordmark ${v.colors.wordmark} is not a Wordmark colourway`);
  for (const [role, token] of Object.entries(v.colors)) {
    if (!(token in TOKEN_HEX)) {
      problems.push(`${role} ${token} is not a design-system token`);
      continue;
    }
    if (!TOKEN_HEX[v.ground]) continue;
    const ratio = contrast(TOKEN_HEX[token], TOKEN_HEX[v.ground]);
    if (ratio < CONTRAST_720_MIN) problems.push(`${role} ${token} on ${v.ground} is ${ratio.toFixed(2)}:1, below ${CONTRAST_720_MIN}:1`);
  }
  for (const key of ['wordmarkH', 'headline', 'goalSize']) {
    if (v[key] !== undefined && v[key] < SQUARE_MIN_TEXT_CSS) {
      problems.push(`${key} ${v[key]}px is below the ${SQUARE_MIN_TEXT_CSS}px minimum`);
    }
  }
  if (SQUARE_LABEL_PX < SQUARE_MIN_TEXT_CSS) problems.push(`label ${SQUARE_LABEL_PX}px is below the ${SQUARE_MIN_TEXT_CSS}px minimum`);
  if (v.qrPlace !== 'beside' && v.qrPlace !== 'above') problems.push(`qrPlace ${v.qrPlace} is not beside or above`);
  return problems;
}

/**
 * Problems with the QR for a link: the link must pass the campaign's public-link rules, the code must fit the version 1 to 6
 * encoder, and the tile must be at least QR_MIN_OUT_PX output px across and QR_MIN_PX_PER_MODULE output px per module
 * (quiet zone included, since the tile draws it).
 * @param {string} url
 * @returns {string[]}
 */
export function qrProblems(url) {
  const problems = publicUrlProblems(url);
  if (problems.length) return problems;
  let size;
  try {
    size = encodeQr(url).size;
  } catch (e) {
    return [`QR cannot encode the link: ${e.message}`];
  }
  const outPx = SQUARE_QR_CSS * SQUARE.scale;
  const perModule = outPx / (size + 2 * QR_QUIET_MODULES);
  if (outPx < QR_MIN_OUT_PX) problems.push(`QR is ${outPx} output px, below ${QR_MIN_OUT_PX}`);
  if (perModule < QR_MIN_PX_PER_MODULE) problems.push(`QR is ${perModule.toFixed(2)} output px per module, below ${QR_MIN_PX_PER_MODULE}`);
  return problems;
}

/**
 * Problems with an action variant before it renders: unknown photo, scrim, plate, token or copy position. Where there is
 * a plate, the copy's colours are also checked against it (a solid ground, so the static contrast is exact). Photo-backed
 * text is checked on the rendered pixels by contrastCheck.
 * @param {object} v one of ACTION_VARIANTS
 * @returns {string[]}
 */
export function actionProblems(v) {
  const problems = [];
  if (!(v.photo in PHOTO_FILES)) problems.push(`photo ${v.photo} is not one of ${Object.keys(PHOTO_FILES).join(', ')}`);
  if (!Number.isInteger(v.scrim) || v.scrim < 0 || v.scrim > 60) problems.push(`scrim ${v.scrim}% is outside 0-60 (a subtle flat tint)`);
  if (v.plate && !['paper', 'ink', 'subway'].includes(v.plate.ground)) {
    problems.push(`plate ground ${v.plate.ground} is not paper, ink or subway`);
  }
  if (!['left', 'right'].includes(v.copy.side)) problems.push(`copy side ${v.copy.side} is not left or right`);
  if ((v.copy.top === undefined) === (v.copy.bottom === undefined)) problems.push('copy needs exactly one of top or bottom');
  for (const role of Object.keys(CONTRAST_MIN)) {
    const token = v.colors[role];
    if (!(token in TOKEN_HEX)) problems.push(`${role} ${token} is not a design-system token`);
  }
  if (v.plate) {
    const ground = TOKEN_HEX[v.plate.ground];
    for (const role of Object.keys(CONTRAST_MIN)) {
      const token = v.colors[role];
      if (!(token in TOKEN_HEX) || !ground) continue;
      const ratio = contrast(TOKEN_HEX[token], ground);
      if (ratio < CONTRAST_MIN[role]) {
        problems.push(`${role} ${token} on the ${v.plate.ground} plate is ${ratio.toFixed(2)}:1, below ${CONTRAST_MIN[role]}:1`);
      }
    }
  }
  return problems;
}

/** A solid brand ground behind the copy. data-frame: a box, not text, so the safe-zone check skips it. */
function plateHtml(p) {
  return `<div data-frame style="${css({ position: 'absolute', left: p.x, top: p.y, width: p.w, height: p.h,
    background: `var(--jho-${p.ground})` })}"></div>`;
}

/** The photo, full bleed, cropped to 16:9 by object-fit, with the given object-position. */
function actionPhotoHtml(src, pos, extra = {}) {
  return `<img data-frame src="${esc(src)}" alt="${esc(PHOTO_ALT)}" style="${css({ position: 'absolute', top: 0, left: 0,
    width: '100%', height: '100%', objectFit: 'cover', objectPosition: pos, display: 'block', ...extra })}">`;
}

/**
 * The duotone: the photo greyscaled and multiplied over saffron, then lifted to ink by an ink layer in lighten mode.
 * Shadows become ink, highlights saffron. isolation keeps the blends inside this box.
 */
function duotoneHtml(src, pos) {
  return `<div data-frame style="${css({ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', overflow: 'hidden',
      isolation: 'isolate', background: 'var(--jho-saffron)' })}">`
    + actionPhotoHtml(src, pos, { filter: 'grayscale(1)', mixBlendMode: 'multiply' })
    + `<div data-frame style="${css({ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%',
        background: 'var(--jho-ink)', mixBlendMode: 'lighten' })}"></div>`
    + `</div>`;
}

/** The one flat scrim: ink at a percentage, through color-mix so it is a token, not an rgba literal. */
function scrimHtml(pct) {
  return `<div data-frame style="${css({ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%',
    background: `color-mix(in srgb, var(--jho-ink) ${pct}%, transparent)` })}"></div>`;
}

/**
 * The copy for an action variant. Its wrapper is a data-frame box at the chosen side, so the safe-zone check measures
 * the text lines inside it. data-copy lets contrastCheck hide the text and sample the photo behind it. Each text element
 * carries data-fg (token) and data-contrast (small or large) for that check.
 */
function actionCopyHtml(v, copy = DEFAULT_COPY) {
  const c = v.copy;
  const col = (t) => `var(--jho-${t})`;
  const place = { [c.side]: c.x, ...(c.top !== undefined ? { top: c.top } : { bottom: c.bottom }) };
  const leaf = (role, cls, style, inner) => `<div data-fg="${v.colors[role]}" data-contrast="${cls}" style="${css(style)}">${inner}</div>`;
  return `<div data-frame data-copy style="${css({ position: 'absolute', ...place, width: c.width, display: 'flex',
      flexDirection: 'column', alignItems: c.align === 'right' ? 'flex-end' : 'flex-start', textAlign: c.align, boxSizing: 'border-box' })}">`
    + leaf('presenter', 'small', { fontSize: 15, color: col(v.colors.presenter), lineHeight: 1.3, fontWeight: 600,
        textTransform: 'uppercase', letterSpacing: '0.23em' }, esc(PRESENTS))
    + `<div data-fg="${v.colors.wordmark}" data-contrast="large" style="${css({ marginTop: 12, lineHeight: 0 })}">`
    + horizontalMark({ wordmark: v.colors.wordmark }, v.wordmarkH) + `</div>`
    + `<div style="${css({ marginTop: 12, width: v.bar })}">${mosaic('bar')}</div>`
    + leaf('text', 'large', { fontFamily: 'var(--jho-font-display)', fontWeight: 900, fontSize: v.headline, lineHeight: 1.04,
        letterSpacing: '-0.02em', color: col(v.colors.text), marginTop: 16 },
      `${esc(copy.headlineLines[0])}<br>${esc(copy.headlineLines[1])}`)
    + leaf('text', 'large', { fontFamily: 'var(--jho-font-display)', fontStyle: 'italic', fontSize: v.sub, lineHeight: 1.3,
        color: col(v.colors.text), marginTop: 10 },
      `${esc(SUB_LEAD)}<strong data-fg="${v.colors.goal}" data-contrast="large" style="${css({ fontStyle: 'normal', fontWeight: 900,
        color: col(v.colors.goal) })}">${esc(copy.goal)}</strong>`)
    + `</div>`;
}

/**
 * One action variant as an artboard: photo (or duotone), its flat scrim, its plate, then the copy. Nothing else.
 * @param {object} v
 * @param {string} src the photo as a data URI
 */
function actionArtboard(v, src, copy = DEFAULT_COPY) {
  const photo = v.duotone ? duotoneHtml(src, v.pos) : actionPhotoHtml(src, v.pos);
  const scrim = v.scrim ? scrimHtml(v.scrim) : '';
  const plate = v.plate ? plateHtml(v.plate) : '';
  return artboard({ cssW: COVER.cssW, cssH: COVER.cssH, outW: COVER.cssW, outH: COVER.cssH }, {
    background: 'var(--jho-ink)', color: 'var(--jho-paper)', fontFamily: 'var(--jho-font-text)', position: 'relative',
    overflow: 'hidden', boxSizing: 'border-box', padding: 0,
  }, photo + scrim + plate + actionCopyHtml(v, copy));
}

/** Markup for the Wordmark component as live type. Horizontal: font-size = height. Stacked: font-size = height / 3.26. */
function markTag(orientation, color, height) {
  return `<x-import component-from-global-scope="${NS}.Wordmark" orientation="${orientation}" color="${color}" height="${height}"></x-import>`;
}

/**
 * Problems with a 720 variant before it renders: layout, photo, ground, and the contrast of every text role on its ground
 * (the grounds are solid, so the token ratio is exact). The font size is checked on the rendered page (fontSizeProblems).
 * @param {object} v one of COVER720_VARIANTS
 * @returns {string[]}
 */
export function cover720Problems(v) {
  const problems = [];
  if (!['photo-band', 'type', 'photo-plate'].includes(v.layout)) {
    problems.push(`layout ${v.layout} is not photo-band, type or photo-plate`);
  }
  if (![null, 'orchestra', 'church'].includes(v.photo)) problems.push(`photo ${v.photo} is not orchestra, church or none`);
  const ground = v.layout === 'type' ? v.ground : v.plate?.ground;
  if (!GROUNDS.includes(ground)) problems.push(`ground ${ground} is not an approved ground (${GROUNDS.join(', ')})`);
  if (!WORDMARK_COLORS.includes(v.colors.wordmark)) problems.push(`wordmark ${v.colors.wordmark} is not a Wordmark colourway`);
  for (const [role, token] of Object.entries(v.colors)) {
    if (!(token in TOKEN_HEX)) {
      problems.push(`${role} ${token} is not a design-system token`);
      continue;
    }
    if (!TOKEN_HEX[ground]) continue;
    const ratio = contrast(TOKEN_HEX[token], TOKEN_HEX[ground]);
    if (ratio < CONTRAST_720_MIN) problems.push(`${role} ${token} on ${ground} is ${ratio.toFixed(2)}:1, below ${CONTRAST_720_MIN}:1`);
  }
  return problems;
}

/** photo-band: the photo full bleed, then a full-width solid band at the bottom with the wordmark, bar and headline. */
function photoBandHtml(v, src, copy = DEFAULT_COPY) {
  const i = safeInset(COVER);
  return actionPhotoHtml(src, v.pos)
    + `<div data-frame style="${css({ position: 'absolute', left: 0, right: 0, bottom: 0, height: v.plate.h,
        background: `var(--jho-${v.plate.ground})`, padding: `${i.t}px ${i.r}px ${i.b}px ${i.l}px`, boxSizing: 'border-box',
        display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', textAlign: 'center' })}">`
    + `<div style="${css({ display: 'flex', justifyContent: 'center' })}">${markTag('horizontal', v.colors.wordmark, v.wordmarkH)}</div>`
    + `<div style="${css({ marginTop: 14, width: v.bar })}">${mosaic('bar')}</div>`
    + `<div style="${css({ fontFamily: 'var(--jho-font-display)', fontWeight: 900, fontSize: v.headline, lineHeight: 1.04,
        letterSpacing: '-0.02em', color: `var(--jho-${v.colors.text})`, marginTop: 16, whiteSpace: 'nowrap' })}">${esc(copy.headline)}</div>`
    + `</div>`;
}

/** type: paper ground, no photo. The headline very large on two lines, then the wordmark, bar and the goal. */
function typeHtml(v, copy = DEFAULT_COPY) {
  const i = safeInset(COVER);
  const col = (t) => `var(--jho-${t})`;
  return `<div data-frame style="${css({ position: 'absolute', left: 0, top: 0, width: '100%', height: '100%',
      padding: `${i.t}px ${i.r}px ${i.b}px ${i.l}px`, boxSizing: 'border-box', display: 'flex', flexDirection: 'column',
      justifyContent: 'center', alignItems: 'flex-start', textAlign: 'left' })}">`
    + `<div style="${css({ display: 'flex' })}">${markTag('horizontal', v.colors.wordmark, v.wordmarkH)}</div>`
    + `<div style="${css({ marginTop: 22, width: v.bar })}">${mosaic('bar')}</div>`
    + `<div style="${css({ fontFamily: 'var(--jho-font-display)', fontWeight: 900, fontSize: v.headline, lineHeight: 1,
        letterSpacing: '-0.02em', color: col(v.colors.text), marginTop: 26, whiteSpace: 'nowrap' })}">${esc(copy.headlineLines[0])}<br>${esc(copy.headlineLines[1])}</div>`
    + `<div style="${css({ fontFamily: 'var(--jho-font-display)', fontStyle: 'italic', fontSize: v.goalSize, lineHeight: 1.3,
        color: col(v.colors.text), marginTop: 20, whiteSpace: 'nowrap' })}">${esc(SUB_LEAD)}<strong style="${css({ fontStyle: 'normal',
        fontWeight: 900, color: col(v.colors.goal) })}">${esc(copy.goal)}</strong></div>`
    + `</div>`;
}

/**
 * photo-plate: the photo full bleed, then a solid plate down the left half with the stacked wordmark, bar and headline on
 * two lines. The plate's right padding is 48 px, so the copy has room to sit inside the 85% zone on the left.
 */
function photoPlateHtml(v, src, copy = DEFAULT_COPY) {
  const i = safeInset(COVER);
  const col = (t) => `var(--jho-${t})`;
  return actionPhotoHtml(src, v.pos)
    + `<div data-frame style="${css({ position: 'absolute', left: 0, top: 0, width: v.plate.w, height: '100%',
        background: `var(--jho-${v.plate.ground})`, padding: `${i.t}px 48px ${i.b}px ${i.l}px`, boxSizing: 'border-box',
        display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'flex-start', textAlign: 'left' })}">`
    + `<div style="${css({ display: 'flex' })}">${markTag('stacked', v.colors.wordmark, v.wordmarkH)}</div>`
    + `<div style="${css({ marginTop: 22, width: v.bar })}">${mosaic('bar')}</div>`
    + `<div style="${css({ fontFamily: 'var(--jho-font-display)', fontWeight: 900, fontSize: v.headline, lineHeight: 1.04,
        letterSpacing: '-0.02em', color: col(v.colors.text), marginTop: 26, whiteSpace: 'nowrap' })}">${esc(copy.headlineLines[0])}<br>${esc(copy.headlineLines[1])}</div>`
    + `</div>`;
}

/** One 720 variant as an artboard. Export is flat (no radius, no shadow). */
function cover720Artboard(v, dsp, photos, copy = DEFAULT_COPY) {
  const src = v.photo === 'church' ? photos.church : `${dsp}/${copy.photo}`;
  const inner = v.layout === 'type' ? typeHtml(v, copy) : v.layout === 'photo-band' ? photoBandHtml(v, src, copy) : photoPlateHtml(v, src, copy);
  return artboard({ cssW: COVER.cssW, cssH: COVER.cssH, outW: COVER.cssW, outH: COVER.cssH }, {
    background: `var(--jho-${v.layout === 'type' ? v.ground : 'ink'})`, color: 'var(--jho-ink)', fontFamily: 'var(--jho-font-text)',
    position: 'relative', overflow: 'hidden', boxSizing: 'border-box', padding: 0,
  }, inner);
}

/**
 * The 720 cover graphics as standalone pages. Pure: no I/O. Throws if a variant fails its static rules, or needs the church
 * photo and none was read, so a refused variant never renders.
 * @param {string} dsp design-system path relative to the HTML's folder ('.' for the in-memory page)
 * @param {object[]} variants
 * @param {{church?: string}} [photos] data URI of church.jpg, from readPhotos(dir, ['church'])
 * @returns {Array<{id: string, name: string, cssW: number, cssH: number, outW: number, outH: number, inset: object, html: string, photo: string | null}>}
 */
export function buildCover720(dsp, variants, photos, copy = DEFAULT_COPY) {
  for (const v of variants) {
    const problems = cover720Problems(v);
    if (problems.length) throw new Error(`make-gofundme-cover: cover720 ${v.id} refused: ${problems.join('; ')}`);
    if (v.photo === 'church' && !photos?.church) {
      throw new Error(`make-gofundme-cover: cover720 ${v.id} needs the church photo (--photos <dir> with church.jpg)`);
    }
  }
  return variants.map((v) => ({
    id: v.id, name: graphicName(v.id, 'cover720'), cssW: COVER.cssW, cssH: COVER.cssH, outW: COVER.outW, outH: COVER.outH,
    inset: safeInset(COVER), photo: v.photo, html: page(`GoFundMe cover 720 ${v.id}`, dsp, cover720Artboard(v, dsp, photos, copy)),
  }));
}

/* Square set markup. Built from SQUARE_VARIANTS only: the photo, its band or plate, the copy and the QR block. */

/** A QR tile for a link: ink modules on a paper tile with its quiet zone (qrSvg draws both), so it scans on any ground. */
function squareQrTile(url) {
  return `<div data-qr style="${css({ width: SQUARE_QR_CSS, height: SQUARE_QR_CSS, lineHeight: 0, flexShrink: 0 })}">`
    + qrSvg(url, { ink: 'var(--jho-ink)', paper: 'var(--jho-paper)', quiet: QR_QUIET_MODULES, style: 'width:100%;height:100%' })
    + `</div>`;
}

/** A label beside or under the QR: Inter 600 at SQUARE_LABEL_PX, nowrap, the text exactly as given. */
function squareLabel(text, color) {
  return `<div style="${css({ fontFamily: 'var(--jho-font-text)', fontWeight: 600, fontSize: SQUARE_LABEL_PX, lineHeight: 1.2,
    color: `var(--jho-${color})`, whiteSpace: 'nowrap' })}">${esc(text)}</div>`;
}

/**
 * The QR block. 'beside': 'Scan to give' on the left, the QR with 'gofundme.com' under it on the right. 'above': 'Scan to
 * give' over the QR, with 'gofundme.com' under it (for a narrow column).
 */
function squareQrBlock(v, url) {
  const site = squareLabel('gofundme.com', v.colors.label);
  if (v.qrPlace === 'above') {
    return `<div style="${css({ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 })}">`
      + squareLabel('Scan to give', v.colors.label) + squareQrTile(url) + site + `</div>`;
  }
  return `<div style="${css({ display: 'flex', alignItems: 'center', gap: 24 })}">`
    + squareLabel('Scan to give', v.colors.label)
    + `<div style="${css({ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 })}">`
    + squareQrTile(url) + site + `</div></div>`;
}

/** The square wordmark, live type, horizontal: font-size equals the height. */
function squareWordmark(v) {
  return `<div style="${css({ display: 'flex' })}">${markTag('horizontal', v.colors.wordmark, v.wordmarkH)}</div>`;
}

/** Headline on two lines, the same break as the 720 set (copy.headlineLines), nowrap, Playfair 900. */
function squareHeadline(v, copy, { color, marginTop }) {
  return `<div style="${css({ fontFamily: 'var(--jho-font-display)', fontWeight: 900, fontSize: v.headline, lineHeight: 1.02,
    letterSpacing: '-0.02em', color: `var(--jho-${color})`, marginTop, whiteSpace: 'nowrap' })}">`
    + `${esc(copy.headlineLines[0])}<br>${esc(copy.headlineLines[1])}</div>`;
}

/** photo-band: the orchestra photo across the top (centre crop), then the paper block with the wordmark, bar, headline and QR. */
function squarePhotoBandHtml(v, src, copy, url) {
  const i = safeInset(SQUARE, SQUARE_MARGIN);
  return `<div data-frame style="${css({ position: 'absolute', left: 0, top: 0, width: '100%', height: v.bandH, overflow: 'hidden' })}">`
    + `<img data-frame src="${esc(src)}" alt="${esc(PHOTO_ALT)}" style="${css({ position: 'absolute', top: 0, left: 0, width: '100%',
        height: '100%', objectFit: 'cover', objectPosition: v.pos, display: 'block' })}"></div>`
    + `<div data-frame style="${css({ position: 'absolute', left: 0, right: 0, top: v.bandH, bottom: 0, background: `var(--jho-${v.ground})`,
        padding: `${i.t}px ${i.r}px ${i.b}px ${i.l}px`, boxSizing: 'border-box', display: 'flex', flexDirection: 'column',
        justifyContent: 'center', alignItems: 'center', textAlign: 'center' })}">`
    + squareWordmark(v)
    + `<div style="${css({ marginTop: 14, width: v.bar })}">${mosaic('bar')}</div>`
    + squareHeadline(v, copy, { color: v.colors.text, marginTop: 22 })
    + `<div style="${css({ marginTop: 28 })}">${squareQrBlock(v, url)}</div>`
    + `</div>`;
}

/** type: paper ground, no photo. Wordmark, bar, the headline on two lines, the goal, then the QR block. Left aligned. */
function squareTypeHtml(v, copy, url) {
  const i = safeInset(SQUARE, SQUARE_MARGIN);
  return `<div data-frame style="${css({ position: 'absolute', left: 0, top: 0, width: '100%', height: '100%',
      padding: `${i.t}px ${i.r}px ${i.b}px ${i.l}px`, boxSizing: 'border-box', display: 'flex', flexDirection: 'column',
      justifyContent: 'center', alignItems: 'flex-start', textAlign: 'left', background: `var(--jho-${v.ground})` })}">`
    + squareWordmark(v)
    + `<div style="${css({ marginTop: 22, width: v.bar })}">${mosaic('bar')}</div>`
    + squareHeadline(v, copy, { color: v.colors.text, marginTop: 28 })
    + `<div style="${css({ fontFamily: 'var(--jho-font-display)', fontStyle: 'italic', fontSize: v.goalSize, lineHeight: 1.3,
        color: `var(--jho-${v.colors.text})`, marginTop: 18, whiteSpace: 'nowrap' })}">${esc(SUB_LEAD)}`
    + `<strong style="${css({ fontStyle: 'normal', fontWeight: 900, color: `var(--jho-${v.colors.goal})` })}">${esc(copy.goal)}</strong></div>`
    + `<div style="${css({ marginTop: 36 })}">${squareQrBlock(v, url)}</div>`
    + `</div>`;
}

/**
 * photo-plate: the church photo full bleed (conductor kept in frame by the 80% object-position), then a solid ink plate across
 * the bottom with the wordmark, bar and headline on the left, and the QR on the right.
 */
function squarePhotoPlateHtml(v, src, copy, url) {
  const i = safeInset(SQUARE, SQUARE_MARGIN);
  return actionPhotoHtml(src, v.pos)
    + `<div data-frame style="${css({ position: 'absolute', left: 0, right: 0, bottom: 0, height: v.plate.h, background: `var(--jho-${v.ground})`,
        padding: `${i.t}px ${i.r}px ${i.b}px ${i.l}px`, boxSizing: 'border-box', display: 'flex', flexDirection: 'row',
        justifyContent: 'space-between', alignItems: 'center' })}">`
    + `<div style="${css({ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', textAlign: 'left', minWidth: 0 })}">`
    + squareWordmark(v)
    + `<div style="${css({ marginTop: 14, width: v.bar })}">${mosaic('bar')}</div>`
    + squareHeadline(v, copy, { color: v.colors.text, marginTop: 18 })
    + `</div>`
    + squareQrBlock(v, url)
    + `</div>`;
}

/** One square variant as an artboard. Export is flat (no radius, no shadow). */
function squareArtboard(v, dsp, photos, copy, url) {
  const src = v.photo === 'church' ? photos.church : v.photo === 'orchestra' ? `${dsp}/${copy.photo}` : null;
  const inner = v.layout === 'type' ? squareTypeHtml(v, copy, url)
    : v.layout === 'photo-band' ? squarePhotoBandHtml(v, src, copy, url)
      : squarePhotoPlateHtml(v, src, copy, url);
  return artboard({ cssW: SQUARE.cssW, cssH: SQUARE.cssH, outW: SQUARE.cssW, outH: SQUARE.cssH }, {
    background: `var(--jho-${v.ground})`, color: `var(--jho-${v.colors.text})`, fontFamily: 'var(--jho-font-text)',
    position: 'relative', overflow: 'hidden', boxSizing: 'border-box', padding: 0,
  }, inner);
}

/**
 * The square graphics as standalone pages. Pure: no I/O. The QR encodes copy.url (the campaign's public link), checked by
 * qrProblems. Throws if a variant or the QR fails its static rules, or needs the church photo and none was read.
 * @param {string} dsp design-system path relative to the HTML's folder ('.' for the in-memory page)
 * @param {object[]} variants
 * @param {{church?: string}} [photos] data URI of church.jpg, from readPhotos(dir, ['church'])
 * @param {object} [copy] from copyFor(campaign)
 * @returns {Array<{id: string, name: string, cssW: number, cssH: number, outW: number, outH: number, inset: object, html: string, photo: string | null}>}
 */
export function buildSquare(dsp, variants, photos, copy = DEFAULT_COPY) {
  for (const v of variants) {
    const problems = [...squareProblems(v), ...qrProblems(copy.url)];
    if (problems.length) throw new Error(`make-gofundme-cover: square ${v.id} refused: ${problems.join('; ')}`);
    if (v.photo === 'church' && !photos?.church) {
      throw new Error(`make-gofundme-cover: square ${v.id} needs the church photo (--photos <dir> with church.jpg)`);
    }
  }
  return variants.map((v) => ({
    id: v.id, name: graphicName(v.id, 'square'), cssW: SQUARE.cssW, cssH: SQUARE.cssH, outW: SQUARE.outW, outH: SQUARE.outH,
    inset: safeInset(SQUARE, SQUARE_MARGIN), photo: v.photo, wordmarkH: v.wordmarkH,
    html: page(`GoFundMe square ${v.id}`, dsp, squareArtboard(v, dsp, photos, copy, copy.url)),
  }));
}

/**
 * The Wordmark on the rendered page, measured. It is light DOM (no shadow root): a span[role=img] labelled with the name, whose
 * text sits in child spans that inherit its font-size. This reads the computed font-size of that host and of each text span
 * inside it. Nothing is estimated from the markup.
 * @param {import('playwright').Page} pg
 * @returns {Promise<Array<{label: string, hostPx: number, spanPx: number[]}>>} one entry per wordmark on the artboard
 */
export async function measureWordmarks(pg) {
  return pg.evaluate(() => {
    const hosts = [...document.querySelectorAll('.ig-artboard [role="img"][aria-label]')]
      .filter((el) => /Jackson Heights Orchestra/.test(el.getAttribute('aria-label')));
    return hosts.map((el) => {
      const textSpans = [...el.querySelectorAll('span')].filter((sp) => [...sp.childNodes].some((n) => n.nodeType === 3 && n.nodeValue.trim()));
      return {
        label: el.getAttribute('aria-label'),
        hostPx: parseFloat(getComputedStyle(el).fontSize),
        spanPx: textSpans.map((sp) => parseFloat(getComputedStyle(sp).fontSize)),
      };
    });
  });
}

/**
 * The wordmark check for a square graphic: at least one wordmark, and the host and every text span of each one compute to the
 * declared height (font-size is the height for the horizontal lockup), which is also at least SQUARE_MIN_TEXT_CSS.
 * @param {import('playwright').Page} pg
 * @param {number} expectPx the variant's wordmarkH
 * @returns {Promise<string[]>} problems (empty when the measured wordmark is the declared size)
 */
export async function wordmarkProblems(pg, expectPx) {
  const marks = await measureWordmarks(pg);
  if (!marks.length) return ['no wordmark on the page'];
  const problems = [];
  for (const m of marks) {
    for (const px of [m.hostPx, ...m.spanPx]) {
      if (Math.abs(px - expectPx) > 0.5) problems.push(`wordmark "${m.label}" renders at ${px}px, declared ${expectPx}px`);
      if (px < SQUARE_MIN_TEXT_CSS) problems.push(`wordmark "${m.label}" renders at ${px}px, below the ${SQUARE_MIN_TEXT_CSS}px minimum`);
    }
  }
  return problems;
}

/**
 * Font-size check, run on the rendered page. Every element with its own text must compute to at least minPx CSS px (the
 * artboard is at 1x zoom, so computed px are the layout's CSS px). The note says what the size means on the shown graphic.
 * @param {import('playwright').Page} pg
 * @param {number} minPx
 * @param {string} [note] appended to each problem
 * @returns {Promise<string[]>} problems (empty when every text element is large enough)
 */
export async function fontSizeProblems(pg, minPx, note = '(at 720 wide that is under 13px, too small for the GoFundMe cover)') {
  return pg.evaluate(({ min, note }) => {
    const art = document.querySelector('.ig-artboard');
    if (!art) return ['no .ig-artboard element on the page'];
    const problems = [];
    for (const el of art.querySelectorAll('*')) {
      const hasText = [...el.childNodes].some((n) => n.nodeType === 3 && n.nodeValue.trim() !== '');
      if (!hasText) continue;
      const px = parseFloat(getComputedStyle(el).fontSize);
      if (px < min) {
        const label = (el.textContent || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 40);
        problems.push(`"${label}" is ${px}px, below the ${min}px minimum ${note}`);
      }
    }
    return problems;
  }, { min: minPx, note });
}

/**
 * The smallest computed font-size, CSS px, of any element with its own text on the rendered page. This is the measured
 * value reported for the square set. null when the page has no text.
 * @param {import('playwright').Page} pg
 * @returns {Promise<number | null>}
 */
export async function minTextFontPx(pg) {
  return pg.evaluate(() => {
    const art = document.querySelector('.ig-artboard');
    if (!art) return null;
    let min = null;
    for (const el of art.querySelectorAll('*')) {
      if (![...el.childNodes].some((n) => n.nodeType === 3 && n.nodeValue.trim() !== '')) continue;
      const px = parseFloat(getComputedStyle(el).fontSize);
      if (min === null || px < min) min = px;
    }
    return min;
  });
}

/**
 * Nothing overlays the QR. Every element that is not the QR, its ancestors or its descendants must not overlap the QR's
 * box, when it is drawn after the QR (later in the DOM) or is not a full-bleed frame. The plate and photo come before the
 * QR, so they are the ground under it, not an overlay.
 * @param {import('playwright').Page} pg
 * @returns {Promise<string[]>} problems (empty when the QR is clear)
 */
export async function qrOverlapProblems(pg) {
  return pg.evaluate(() => {
    const art = document.querySelector('.ig-artboard');
    if (!art) return ['no .ig-artboard element on the page'];
    const q = art.querySelector('[data-qr]');
    if (!q) return ['no QR on the page'];
    const r = q.getBoundingClientRect();
    const problems = [];
    for (const el of art.querySelectorAll('*')) {
      if (el === q || el.contains(q) || q.contains(el)) continue;
      const frame = el.hasAttribute('data-frame');
      const after = !!(q.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
      if (frame && !after) continue;
      const b = el.getBoundingClientRect();
      if (b.width === 0 || b.height === 0) continue;
      if (b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top) {
        const label = (el.textContent || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 40);
        problems.push(`"${label}" overlaps the QR code; nothing may sit on the QR`);
      }
    }
    return problems;
  });
}

/**
 * The action-set graphics as standalone pages, with the photos embedded as data URIs (so the render needs no repo
 * asset). Pure: no I/O. Throws if a variant fails its static rules, so a refused variant never renders.
 * @param {string} dsp design-system path relative to the HTML's folder ('.' for the in-memory page)
 * @param {object[]} variants
 * @param {{church: string, stage: string}} photos data URIs, from readPhotos
 * @returns {Array<{id: string, name: string, cssW: number, cssH: number, outW: number, outH: number, inset: object, html: string, photo: string}>}
 */
export function buildActionCover(dsp, variants, photos, copy = DEFAULT_COPY) {
  for (const v of variants) {
    const problems = actionProblems(v);
    if (problems.length) throw new Error(`make-gofundme-cover: action ${v.id} refused: ${problems.join('; ')}`);
    if (!photos || !photos[v.photo]) throw new Error(`make-gofundme-cover: action ${v.id} needs the ${v.photo} photo`);
  }
  return variants.map((v) => ({
    id: v.id, name: graphicName(v.id, 'action'), cssW: COVER.cssW, cssH: COVER.cssH, outW: COVER.outW, outH: COVER.outH,
    inset: safeInset(COVER), photo: v.photo,
    html: page(`GoFundMe cover action ${v.id}`, dsp, actionArtboard(v, photos[v.photo], copy)),
  }));
}

/**
 * The graphics for the given schemes as standalone pages. Pure: no I/O. Throws if any scheme fails its contrast or
 * colour rules, so a refused scheme never renders.
 * @param {string} dsp design-system path relative to the HTML's folder ('.' for the in-memory page)
 * @param {object[]} [schemes] defaults to every scheme
 * @returns {Array<{id: string, name: string, cssW: number, cssH: number, outW: number, outH: number, inset: object, html: string}>}
 */
export function buildGofundmeCover(dsp, schemes = SCHEMES, copy = DEFAULT_COPY) {
  for (const s of schemes) {
    const problems = schemeProblems(s);
    if (problems.length) {
      throw new Error(`make-gofundme-cover: scheme ${s.id ?? '(unnamed)'} refused: ${problems.join('; ')}`);
    }
  }
  return schemes.map((s) => ({
    id: s.id, name: graphicName(s.id), cssW: COVER.cssW, cssH: COVER.cssH, outW: COVER.outW, outH: COVER.outH,
    inset: safeInset(COVER), html: page(`GoFundMe cover ${s.id}`, dsp, artboardFor(s, dsp, copy)),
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
export async function renderedPhotoProblems(pg) {
  return pg.evaluate(() => {
    const imgs = [...document.querySelectorAll('.ig-artboard img')];
    if (!imgs.length) return ['no photo on the page'];
    return imgs
      .filter((i) => !(i.complete && i.naturalWidth > 0))
      .map((i) => `photo did not load: ${i.getAttribute('src')}`);
  });
}

/**
 * Contrast of text over the pixels behind it. Pure. rgba is a flat RGBA array (4 bytes a pixel) of the background
 * sampled inside one glyph box. Each pixel gives a contrast ratio against the text colour, and the verdict is the
 * 10th-percentile ratio: 90% of the box is at least that contrast. Small text needs 4.5:1, large text 3:1.
 * @param {string} fgHex text colour, #RRGGBB
 * @param {ArrayLike<number>} rgba
 * @param {boolean} large
 * @returns {{pixels: number, p10: number, median: number, min: number, ok: boolean}}
 */
export function contrastVerdict(fgHex, rgba, large) {
  const fg = luminance(fgHex);
  const ratios = [];
  for (let k = 0; k + 3 < rgba.length; k += 4) {
    ratios.push(contrastOfLum(fg, relLum(rgba[k], rgba[k + 1], rgba[k + 2])));
  }
  if (!ratios.length) throw new Error('contrastVerdict: no pixels sampled');
  ratios.sort((a, b) => a - b);
  const p10 = ratios[Math.floor(PIXEL_PERCENTILE * (ratios.length - 1))];
  const median = ratios[Math.floor(0.5 * (ratios.length - 1))];
  const min = large ? CONTRAST_MIN.text : CONTRAST_MIN.presenter;
  return { pixels: ratios.length, p10: +p10.toFixed(2), median: +median.toFixed(2), min, ok: p10 >= min };
}

/**
 * Text-over-photo contrast, run on every action variant. Reads each [data-fg] element's glyph box (the union of its own
 * text, or its box for the wordmark), hides the copy (visibility only, so layout is unchanged), screenshots the artboard
 * to get the background alone, and samples the pixels inside each glyph box. The style is removed before the page's
 * final PNG is taken.
 * @param {import('playwright').Page} pg
 * @param {number} [scale=1] device scale of the render: the screenshot is scale times the CSS px of the boxes
 * @returns {Promise<{problems: string[], measured: object[]}>}
 */
export async function contrastCheck(pg, scale = 1) {
  const targets = await pg.evaluate(() => {
    const art = document.querySelector('.ig-artboard');
    if (!art) return { error: 'no .ig-artboard element on the page' };
    const r = art.getBoundingClientRect();
    return [...art.querySelectorAll('[data-fg]')].map((el) => {
      const texts = [...el.childNodes].filter((n) => n.nodeType === 3 && n.nodeValue.trim() !== '');
      let b = null;
      if (texts.length) {
        const range = document.createRange();
        for (const t of texts) {
          range.selectNodeContents(t);
          const q = range.getBoundingClientRect();
          if (q.width === 0 && q.height === 0) continue;
          b = b
            ? { left: Math.min(b.left, q.left), top: Math.min(b.top, q.top), right: Math.max(b.right, q.right), bottom: Math.max(b.bottom, q.bottom) }
            : { left: q.left, top: q.top, right: q.right, bottom: q.bottom };
        }
      }
      if (!b) b = el.getBoundingClientRect();
      const x = Math.max(0, Math.floor(b.left - r.left));
      const y = Math.max(0, Math.floor(b.top - r.top));
      const w = Math.min(Math.ceil(b.right - r.left) - x, Math.round(r.width) - x);
      const h = Math.min(Math.ceil(b.bottom - r.top) - y, Math.round(r.height) - y);
      return {
        label: (el.innerText || el.textContent || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 40),
        fg: el.dataset.fg, large: el.dataset.contrast === 'large', x, y, w, h,
      };
    });
  });
  if (!Array.isArray(targets)) return { problems: [targets.error], measured: [] };
  if (!targets.length) return { problems: ['no text found to check against the photo'], measured: [] };

  const handle = await pg.addStyleTag({ content: '[data-copy]{visibility:hidden !important}' });
  let shot;
  try {
    shot = await pg.locator('.ig-artboard').screenshot({ type: 'png', animations: 'disabled', caret: 'hide' });
  } finally {
    await handle.evaluate((n) => n.remove());
  }
  const pixels = await pg.evaluate(async ({ b64, rects, k }) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    return rects.map((q) => Array.from(ctx.getImageData(q.x * k, q.y * k, q.w * k, q.h * k).data));
  }, { b64: shot.toString('base64'), rects: targets, k: scale });

  const problems = [];
  const measured = targets.map((t, i) => {
    const v = contrastVerdict(TOKEN_HEX[t.fg], pixels[i], t.large);
    if (!v.ok) {
      problems.push(`"${t.label}" over the photo: 10th-percentile contrast ${v.p10}:1 with ${t.fg}, below ${v.min}:1`);
    }
    return { label: t.label, fg: t.fg, large: t.large, w: t.w, h: t.h, ...v };
  });
  return { problems, measured };
}

/**
 * The output folder must resolve (through any symlink) to a folder inside <repo>/pr/.
 * @param {string} [arg] --out, or undefined for the default folder
 * @returns {Promise<string>} real absolute path
 */
export async function resolveCoverOutDir(arg, fallback = DEFAULT_OUT) {
  const target = await resolveOutDir(arg ?? fallback);
  const prReal = path.join(await realpath(REPO), 'pr');
  if (!isInside(prReal, target)) {
    throw new Error(`make-gofundme-cover: --out must be inside ${prReal}, got ${target}`);
  }
  return target;
}

/**
 * Reads the action photos from a folder outside the repo, as data URIs. The folder must not be inside <repo> (so the
 * photos cannot be committed), each file must be a JPEG and a regular file (no symlink), and each is under 8 MB.
 * @param {string} dir the --photos folder
 * @param {string[]} [names] the photo keys to read (PHOTO_FILES keys). Defaults to all of them.
 * @returns {Promise<{church?: string, stage?: string}>}
 */
export async function readPhotos(dir, names = Object.keys(PHOTO_FILES)) {
  const real = await realpath(dir);
  const repoReal = await realpath(REPO);
  if (isInside(repoReal, real)) {
    throw new Error(`make-gofundme-cover: --photos must be outside the repo, got ${real}; the photos are not committed`);
  }
  const out = {};
  for (const key of names) {
    const name = PHOTO_FILES[key];
    const file = path.join(real, name);
    const st = await lstat(file).catch((err) => {
      throw new Error(`make-gofundme-cover: missing photo ${file} (${err.code})`);
    });
    if (!st.isFile()) throw new Error(`make-gofundme-cover: ${file} is not a regular file`);
    if (st.size > MAX_PHOTO_BYTES) throw new Error(`make-gofundme-cover: ${file} is ${st.size} bytes, over the 8 MB photo limit`);
    const buf = await readFile(file);
    if (buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) throw new Error(`make-gofundme-cover: ${file} is not a JPEG`);
    out[key] = `data:image/jpeg;base64,${buf.toString('base64')}`;
  }
  return out;
}

/**
 * Parses the CLI. Only --out <dir>, --scheme <id>, --set <name> and --photos <dir> are accepted. --set is scheme (the
 * default), action or cover720; --photos is required for action, optional for cover720 and refused for scheme. Any other
 * flag, a positional argument, a repeated flag, an unknown id for the chosen set or a missing value is an error, so a typo
 * cannot silently change where files go or which graphics render.
 * @param {string[]} argv
 * @returns {{out?: string, scheme?: string, set?: string, photos?: string}}
 */
export function parseCoverArgs(argvIn) {
  const allowUnconfirmedPhoto = argvIn.includes('--allow-unconfirmed-photo');
  const argv = argvIn.filter((x) => x !== '--allow-unconfirmed-photo');
  const args = {};
  const flags = ['--out', '--scheme', '--set', '--photos', '--data'];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!flags.includes(a)) {
      throw new Error(`make-gofundme-cover: unknown argument ${a} (only --out <dir>, --scheme <id>, --set <name> and --photos <dir> are accepted)`);
    }
    const key = a.slice(2);
    if (args[key] !== undefined) throw new Error(`make-gofundme-cover: ${a} given more than once`);
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) throw new Error(`make-gofundme-cover: ${a} needs a value`);
    args[key] = v;
    i++;
  }
  if (args.set !== undefined && !(args.set in SETS)) {
    throw new Error(`make-gofundme-cover: unknown set ${args.set} (one of ${Object.keys(SETS).join(', ')})`);
  }
  const set = args.set ?? 'scheme';
  if (args.photos !== undefined && !['action', 'cover720', 'square'].includes(set)) {
    throw new Error('make-gofundme-cover: --photos is only for --set action, cover720 or square');
  }
  if (set === 'action' && args.photos === undefined) throw new Error('make-gofundme-cover: --set action needs --photos <dir>');
  if (args.scheme !== undefined) {
    const ids = SETS[set].items.map((s) => s.id);
    if (!ids.includes(args.scheme)) {
      throw new Error(`make-gofundme-cover: unknown scheme ${args.scheme} (one of ${ids.join(', ')})`);
    }
  }
  return allowUnconfirmedPhoto ? { ...args, allowUnconfirmedPhoto: true } : args;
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
 * @param {{outDir: string, render?: typeof renderPage, set?: string, schemes?: object[], photos?: object, copy?: object,
 *   verify?: (png: string, g: object) => Promise<string[]>}} opts outDir is a real path already checked by
 *   resolveCoverOutDir. set picks the graphics (scheme, the default, action, cover720 or square), and schemes defaults to
 *   that set's items. photos (action, and the square church variant) comes from readPhotos. verify, if given, checks each
 *   rendered PNG in the temp folder before anything is moved; any problem it returns fails the whole run (the square set's
 *   QR decode check is passed in by make-campaign.mjs).
 * @returns {Promise<Array<{id: string, name: string, html: string, png: string, size: string, bytes: number, hosts: string[], warnings: string[], contrast: object[] | null, minFontPx: number | null}>>}
 */
export async function renderGofundmeCover({ outDir, stageDir, render = renderPage, set = 'scheme', schemes, photos, copy = DEFAULT_COPY, verify }) {
  // Files are written to stageDir when given (make-campaign publishes them later), else to outDir. The HTML paths are
  // always relative to outDir, the final folder, so a staged file moves without changing its links.
  const dest = stageDir ?? outDir;
  if (!(set in SETS)) throw new Error(`make-gofundme-cover: unknown set ${set}`);
  const items = schemes ?? SETS[set].items;
  const cap = SETS[set].cap;
  if (items.length > cap) throw new Error(`make-gofundme-cover: ${items.length} variants, the limit is ${cap} (1 cover + 5 extras)`);
  if (set === 'square' && typeof verify !== 'function') {
    throw new Error('make-gofundme-cover: the square set needs a verify hook (the QR decode gate); refusing to render without one');
  }
  const build = (dsp) => {
    if (set === 'action') return buildActionCover(dsp, items, photos, copy);
    if (set === 'cover720') return buildCover720(dsp, items, photos, copy);
    if (set === 'square') return buildSquare(dsp, items, photos, copy);
    return buildGofundmeCover(dsp, items, copy);
  };
  const served = build('.');
  const files = build(path.relative(outDir, await realpathOrCreate(outDir, DS_ROOT)).split(path.sep).join('/'));
  await mkdir(outDir, { recursive: true });
  await mkdir(dest, { recursive: true });
  const finalPaths = served.flatMap((g) => [path.join(dest, g.name + '.png'), path.join(dest, g.name + '.html')]);
  await refuseUnsafeTargets(finalPaths);
  const tmp = await mkdtemp(path.join(dest, '.gfm-cover-'));
  try {
    const results = [];
    for (const g of served) {
      const tmpPng = path.join(tmp, g.name + '.png');
      let contrastRows = null;
      let minFontPx = null;
      let wordmarkPx = null;
      const r = await render({
        root: DS_ROOT,
        pagePath: '/' + g.name + '.html',
        html: g.html,
        width: g.cssW,
        height: g.cssH,
        viewport: { width: g.cssW, height: g.cssH },
        scale: set === 'square' ? SQUARE.scale : COVER.scale,
        selector: '.ig-artboard',
        png: tmpPng,
        ...(set === 'cover720' ? { requireFonts: COVER720_FONTS } : {}),
        assertions: async (pg) => {
          const problems = [
            ...(await overflowProblems(pg)), ...(await safeZoneProblems(pg, g)),
            // A variant with no photo (cover720 type-only) has no image to check.
            ...(g.photo === null ? [] : await renderedPhotoProblems(pg)),
          ];
          if (set === 'cover720') problems.push(...(await fontSizeProblems(pg, MIN_TEXT_CSS)));
          if (set === 'square') {
            problems.push(...(await fontSizeProblems(pg, SQUARE_MIN_TEXT_CSS, SQUARE_FONT_NOTE)));
            problems.push(...(await qrOverlapProblems(pg)));
            minFontPx = await minTextFontPx(pg);
            problems.push(...(await wordmarkProblems(pg, g.wordmarkH)));
            wordmarkPx = (await measureWordmarks(pg))[0]?.hostPx ?? null;
          }
          if (set === 'action') {
            const c = await contrastCheck(pg, COVER.scale);
            contrastRows = c.measured;
            problems.push(...c.problems);
          }
          return problems;
        },
      });
      if (r.png.width !== g.outW || r.png.height !== g.outH) {
        throw new Error(`${g.name}.png is ${r.png.width}x${r.png.height}, expected ${g.outW}x${g.outH}`);
      }
      const bytes = (await stat(tmpPng)).size;
      if (bytes >= MAX_BYTES) throw new Error(`${g.name}.png is ${bytes} bytes, over the 20 MB cover limit`);
      if (verify) {
        const vp = await verify(tmpPng, g);
        if (vp.length) throw new Error(`${g.name}.png failed its check: ${vp.join('; ')}`);
      }
      results.push({ id: g.id, name: g.name, size: `${g.outW}x${g.outH}`, bytes, hosts: r.hosts, warnings: r.warnings,
        contrast: contrastRows, minFontPx, wordmarkPx });
    }
    // Exclusive create in the fresh temp folder: nothing is overwritten or followed while writing.
    for (const f of files) {
      await writeFile(path.join(tmp, f.name + '.html'), f.html, { encoding: 'utf8', flag: 'wx' });
    }
    // Every check has passed. Re-check the targets, then move the files into place.
    await refuseUnsafeTargets(finalPaths);
    for (const g of served) {
      for (const ext of ['png', 'html']) {
        await rename(path.join(tmp, `${g.name}.${ext}`), path.join(dest, `${g.name}.${ext}`));
      }
    }
    return results.map((r) => ({
      ...r,
      html: path.join(dest, r.name + '.html'),
      png: path.join(dest, r.name + '.png'),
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

/**
 * The file-level gate for the campaign photo, as make-campaign applies it: the photo is a regular file under assets/photos (no
 * symlink, the real path stays inside the folder), and it is confirmed unless allowed. Every set but action uses the photo.
 * @param {object} campaign a validated campaign
 * @param {string} set
 * @param {{allowUnconfirmedPhoto?: boolean}} [opts]
 * @returns {Promise<string[]>} problems (empty when the set may render)
 */
export async function campaignFileGateProblems(campaign, set, { allowUnconfirmedPhoto = false } = {}) {
  if (set === 'action') return [];
  return [...(await campaignPhotoProblems(campaign.photo.path)), ...photoConfirmProblems(campaign, { allow: allowUnconfirmedPhoto })];
}

async function cli(argv) {
  const a = parseCoverArgs(argv);
  const set = a.set ?? 'scheme';
  const campaign = a.data === undefined ? validateCampaign(DEFAULT_CAMPAIGN) : await loadCampaign(a.data);
  const copy = copyFor(campaign);
  const outDir = await resolveCoverOutDir(a.out, a.data === undefined ? DEFAULT_OUT : path.join(REPO, 'pr', `${copy.compact}_GivingTuesday`));
  const items = SETS[set].items;
  const schemes = a.scheme ? items.filter((s) => s.id === a.scheme) : items;
  // action reads both photos. cover720 reads only the photos its chosen variants embed (church, for action-photo).
  const needed = [...new Set(schemes.map((s) => s.photo))].filter((k) => k in PHOTO_FILES);
  const photos = a.photos === undefined ? undefined
    : await readPhotos(path.resolve(a.photos), set === 'action' ? undefined : needed);
  // The file-level gates make-campaign applies, here too: the campaign photo is a regular file under assets/photos, and it is
  // confirmed. Every set but action uses it. --allow-unconfirmed-photo is the explicit override.
  const gate = await campaignFileGateProblems(campaign, set, { allowUnconfirmedPhoto: a.allowUnconfirmedPhoto === true });
  if (gate.length) throw new Error(`make-gofundme-cover: refused to render:\n  - ${gate.join('\n  - ')}`);
  // The square set's QR gate: every PNG must decode, with macOS Vision, to exactly the campaign's public link.
  const verify = set === 'square' ? (png) => qrVerifyProblems(png, copy.url, decodeQrPng) : undefined;
  console.log(JSON.stringify(await renderGofundmeCover({ outDir, set, schemes, photos, copy, verify }), null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  cli(process.argv.slice(2)).catch((err) => {
    console.error(err.message.startsWith('make-gofundme-cover:') ? err.message : `make-gofundme-cover: ${err.message}`);
    process.exit(1);
  });
}
