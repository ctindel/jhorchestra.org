---
name: jho-instagram
description: Render the four Instagram graphics the JHO design system defines (IG 1:1 concert tile, IG 1:1 brand/season card, and the 9:16 stories Concert and Artist Spotlight) from a concert JSON. Writes a standalone HTML and a PNG for each into pr/<YYYYMMDD>_Concert/. Use for any JHO Instagram post or story request.
---

# jho-instagram

Turns a concert JSON into the Instagram set in `design-system/ui_kits/print_social/Social.jsx`.
Nothing beyond those four graphics is produced.

```bash
cd "$(git rev-parse --show-toplevel)"
node .claude/skills/jho-instagram/make-instagram.mjs \
  --data .claude/skills/jho-concert-poster/concert.2026-12-09.json [--out <dir>] [--allow-past]
```

- `--out` defaults to `<repo>/pr/<YYYYMMDD>_Concert/`, from the concert's `iso` (2026-12-09 -> `pr/20261209_Concert/`).
  `--out` replaces that folder. It must resolve (through any symlink) to a folder inside the repo and
  not inside `design-system/`.
- `--allow-past` is needed only when the concert's date has already passed. Without it, a past date is refused.
- The command prints a JSON array, one entry per graphic, with the HTML path, PNG path, pixel size, the
  hosts the render requested, and any warnings. A graphic that is skipped (see the premiere rule below)
  is reported on stderr as `make-instagram: skipped <name>: <reason>`.
- Exit code is 1 on any failure, with a message.
- Tests: `node --test .claude/skills/jho-instagram/make-instagram.test.mjs` (includes browser renders).

## Outputs

Written on every run as `JHO_<iso>_<name>_<ratio>.html` plus `.png`:

| Graphic | Kit component | Artboard (CSS px) | PNG |
| --- | --- | --- | --- |
| `IG-Concert_1x1` | `IGConcert` | 700 x 700 | 1080 x 1080 |
| `IG-Brand_1x1` | `IGBrand` | 700 x 700 | 1080 x 1080 |
| `Story-Concert_9x16` | `StoryConcert` (paper) | 340 x 604.44 | 1080 x 1920 |
| `Story-Artist-Spotlight_9x16` | `StoryArtistSpotlight` (newsprint) | 340 x 604.44 | 1080 x 1920 |

**Story-Artist-Spotlight is conditional.** It is built only when a work has a tag containing "premiere"
(any case). The spotlight uses that work, wherever it is in the list. If no work is tagged, the graphic is
skipped with a console notice, and the other graphics are still written. It is never built with a made-up premiere.

No PDF is produced. Instagram takes raster images, so a PDF would be an artifact nobody uploads.

Rendering goes through `../jho-render/render.mjs` (`renderPage`), so its wait and failure rules apply.
Each PNG is checked against the expected pixel size and the run fails if it is wrong.

## Input (concert JSON)

Same schema as `jho-concert-poster`. Read that skill's SKILL.md for the field table. This skill
uses the same validator (`validateConcert` from `make-poster.mjs`), so the same rules apply:

- `works`: 1 to 4 entries. `tag` is optional on every work. A tag containing "premiere" (any case) marks the
  premiere, which the spotlight uses. Example: `{"composer": "...", "work": "...", "tag": "Premiere"}`.
- Roster format is accepted: `"conductor": {"name": ...}` and `"soloists": [...]`, resolved from `roster.json`
  (the same as jho-concert-poster). Explicit `people[]` also works. The Dec 2026 file is roster format.
- `people`: conductor first. This skill needs **at least 2**, because the 1:1 tile and the
  artist spotlight feature `people[1]`. A solo (1-person) concert is rejected.
- `people[i].photo`: must exist under `design-system/`.
- `iso`: `YYYY-MM-DD`, used in file names.

### What comes from the JSON, and what does not

- From the JSON: title, works (composer, work, tag), people (name, role, photo), dayname, date,
  time, venue, address, parking, iso.
- Fixed copy, from `design-system/CLAUDE.md`, never from the JSON:
  - Presenter line: "The Jackson Heights Beautification Group Presents"
  - "Free Admission" / "$20 Suggested Donation"
  - jhorchestra.org, @jhorchestra, the donate QR
- Season copy, verbatim from `Social.jsx`: the `IGBrand` season list. It is a constant at the top of
  `make-instagram.mjs` (`BRAND_SEASON`). Check it against the current season before posting, and change it
  there if the season has moved. See quirks.
- The `StoryArtistSpotlight` headline is the kit sentence with the JSON filled in:
  "A new work, *premiere.work*, premieres *date*." The eyebrow is the premiere's `tag`, shown as written.

## How it is built (read before changing it)

- **Standalone HTML.** Each file in the output folder is a complete page. It loads `../design-system/styles.css`,
  `_ds_bundle.js` and the DC runtime from `design-system/templates/concert-poster/support.js`, by
  relative path. The runtime is referenced, not copied. Opening the file needs the repo layout and
  a network connection (fonts and React load from the CDN).
- **PNGs are rendered from the same page, served from memory.** The render serves `design-system/` as its
  root with the page's HTML supplied in memory, with paths relative to the design-system root (`./styles.css`).
  The file in the output folder differs only in that prefix (`../design-system/`). The server never sees the repo or the output folder.
- **Overflow check.** Every artboard must fit. A text block that runs past its artboard, or into the block below,
  fails the render (`overflow: block N runs X px into block N+1`). A clipped list would drop a composer from a post
  with no error, so this is loud on purpose. The Dec 2026 four-work tile originally overflowed by about 30 CSS px.
  It was fixed by tightening spacing in `igConcert` only: outer padding 34/26 to 26/22, block gap 12 to 10,
  works column gap 8 to 4, work row top padding 6 to 4, and composer size 18 to 17.

- **Design-system components.** `Wordmark` (live Playfair 900, never an `<img>`) and `MosaicRule`
  are mounted with `<x-import>` from the bundle, with layout on wrapper divs and appearance as
  props, per `design-system/CLAUDE.md`.
- **Mirrored, not imported.** `Portrait` and `DonateQR` are not in the bundle, and `x-import` drops
  layout styles, so both are reproduced in `make-instagram.mjs` with the kit's exact inline
  styles. If `Portrait.jsx` or `DonateQR` (in `ui_kits/print_social/Poster.jsx`) changes, update
  `portrait()` and `donateQR()` by hand.
- **Exact sizes via zoom.** The artboard is laid out in kit CSS px and zoomed to the output size
  (`zoom: 1080/700` or `1080/340`), then captured at device scale 1. Chromium rounds element
  captures up to whole CSS px. A device-scale factor of 1080/340 produced 1922 px tall, not 1920.
- **Export corners.** `border-radius` and `box-shadow` are forced to 0 / none on the artboard.
  The kit's 4-6 px radius and tile shadow let the page ground and the shadow tint the corners
  of the PNG. The kit callers keep their values; only the export is flat.
- **Kit ported, not redesigned.** Style objects are ported from `Social.jsx` one-for-one. Only the
  deliberate changes above, the fixed copy, and the JSON fills differ.

## Giving Tuesday graphics

Not from a concert JSON. `make-giving.mjs` writes four graphics for Giving Tuesday (Tuesday, December 1, 2026)
into `pr/20261201_GivingTuesday/` (gitignored): variant A (paper, "Giving Tuesday" + $10,000 goal) and variant B
(ink, "Help us reach $10,000 for the 2026–2027 season"), each as 1080x1080 and 1080x1920. Every graphic has the QR code.

```bash
cd "$(git rev-parse --show-toplevel)"
node .claude/skills/jho-instagram/make-giving.mjs [--data <campaign.<season>.json>] [--out <dir>] [--url <https gofundme url>] [--allow-manage-url] [--no-gt-logo]
```

- **GivingTuesday logo (hero).** The official GivingTuesday one-line logo is the hero of each graphic, on by default. It is
  GivingTuesday's trademark, used unaltered under their brand guidance: no recolour, stretch, crop, rotation, effect or plate.
  Two files, both 2292 x 504 RGBA from givingtuesday.org/logos: `design-system/assets/logos/GT_logo_oneline_color.png` (navy text,
  red heart) on the paper graphics (variant A), and `GT_logo_oneline_reverse.png` (white text, red heart) on the ink graphics
  (variant B). The version follows the ground, so the lettering keeps 4.5:1 contrast.
  - **Squares:** the logo replaces the "Giving Tuesday" headline (A) or the kicker (B). Box 720 px wide, centred. The date and rule
    (A) or date and headline (B) keep their places. The visible artwork is about 616 px wide, because of the file's transparent margins.
  - **Stories:** the logo replaces the italic "Giving Tuesday" line (A) or the kicker (B), high in the middle block. Box 640 px wide,
    centred. The visible artwork is about 550 px wide. The stack is wordmark, logo, date, then the headline (B) or the rule (A),
    with the slack below it. The headline is 34 px on B and the goal 66 px on A, to fit under the logo.
  - **Gaps are measured by ink, not boxes.** `ink.mjs` isolates each block (everything else made invisible), screenshots the
    artboard and takes the first and last rows that differ from the ground. Ink gaps, out px: stories 62 (wordmark to logo, logo
    to date, date to headline on B or to the rule on A); squares 70 (A: date to logo, logo to rule), 75 (B: mosaic to logo, logo to date).
    The logo above and below must match within 2 px, and every gap must be at least the heart width (62 on stories, 69 on squares).
    On stories the three gaps must match within 2 px. Square B's date and headline are a deliberate tight pair.
  - **The 45–50 px target conflicts with clear space.** Clear space is the heart width, 62 px on stories and 69 px on squares
    at these logo widths, so gaps of 45–50 px would sit inside the clear space the brief requires. The gaps are set to the floor.
    A logo about 500 px wide would make the heart 48 px, and so allow 45–50 px gaps. That is a smaller logo.
  - **`--no-gt-logo`** restores the original design exactly: each graphic is byte-identical to the HTML from before the logo work
    (SHA-256 pinned in the tests). `make-campaign.mjs` passes the same flag through.
  - **Checks:** the logo must load at 2292 x 504, not be distorted or upscaled, sit inside the safe zone, keep clear space, and have
    lettering at 4.5:1 and heart at 3:1 on its ground. The logo above and below must match within 2 px. On stories, the three
    rhythm gaps must match within 2 px. Problems are prefixed with the graphic name.

- **Campaign data.** `--data` takes the season, goal, Giving Tuesday date and public link from a campaign file
  (`.claude/skills/jho-gofundme-campaign/`). Without it the 2026-2027 defaults are used and the output is byte-identical to before.
  A `--url` that differs from the file's `publicUrl` is refused. The yearly runbook is in `jho-gofundme-campaign`.
- **Output.** `--out` defaults to `<repo>/pr/<Giving Tuesday yyyymmdd>_GivingTuesday/` (`20261201` for 2026). It must resolve (through symlinks) to a folder
  inside `<repo>/pr/`. HTML is written only after all four PNGs render. If a render fails, the PNGs from that run are removed.
- **Copy.** Without `--data`, the copy is the 2026-2027 values (`DEFAULT_COPY`, from `jho-gofundme-campaign/campaign.mjs`). The date, the goal and the link are not typed into the layouts.
  The presenter line follows the design-system social rule in `design-system/CLAUDE.md`. No progress bar, no
  raised-so-far figure, no "why" claim (none was supplied).
- **The link.** The QR encodes `GIVE_URL`, the confirmed public page
  `https://www.gofundme.com/f/jhorchestra-20262027-season`, unless `--url` gives another link.
  `--url` must be https on gofundme.com. The run refuses any `/manage/` (organizer dashboard) link unless
  `--allow-manage-url` is passed. The visible text is `gofundme.com`.
- **Squares** say "Link in bio". **Stories** do not. Instead the bottom block has the QR (343 px box), the handle,
  "Tap to give", and an empty 420 x 160 px area (`data-sticker-zone`) for the user's Instagram link sticker, placed
  directly below the QR row in the lower third. The sticker zone ends at y=1665 px. Keep that area empty.
- **Story layout.** Content spans y=215 to 1665 of the 1920 px frame. The top 215 px and the bottom 255 px are the story
  safe zones (`STORY_SAFE_TOP_OUT`, `STORY_SAFE_BOTTOM_OUT`), chosen for Instagram's header and reply bar. The wordmark is
  the one-line lockup, and the story is centred. Gaps between blocks stay under about 120 px.
- **QR** (`qr.mjs`) is dependency-free: byte mode, level M, versions 1 to 6 (the 54-byte link is version 4, 33 modules).
  It is drawn as SVG with a 4-module quiet zone on a paper plate, so it is dark on light on both grounds.
  Verified by decoding the rendered PNGs with macOS Vision (`VNDetectBarcodesRequest`), which returned the exact
  link for all four graphics. There is no decoder in the repo, so that check is manual. Repeat it after any change to the URL.
- **Checks.** Every render runs the block-overflow check from `make-instagram.mjs`, a bounds check (all content must
  sit inside the padding, and stories inside the 215 px top and 255 px bottom safe zones) and the logo check (`logoProblems`).
  Sizes are verified after render.
- Tests: `node --test .claude/skills/jho-instagram/make-giving.test.mjs` (QR math, copy rules, injected renderer, the logo's
  file hash and placement, and a real-render test that a moved or low-contrast logo fails). Needs the same Playwright setup and
  network as the rest of this skill when you run the CLI.

## GoFundMe cover

`make-gofundme-cover.mjs` writes the campaign cover for "Support the Jackson Heights Orchestra 2026–2027 season" into
`pr/20261201_GivingTuesday/` (gitignored). There is one size, a 2560x1440 PNG (16:9 landscape, used for the cover), in five colour
schemes. Each is a PNG and a standalone HTML: `JHO_GoFundMe_Cover_<scheme>_2560x1440`. The layout is 1280x720 CSS px rendered at
device scale 2, so the live text (wordmark, presenter, headline, sub) is sharp when GoFundMe or a viewer scales the image down or up.
Every safe-zone, contrast and layout check runs on the 1280x720 CSS layout, and the contrast sampling reads the 2x screenshot.

| Scheme | Look | Notes |
| --- | --- | --- |
| `paper` | paper ground, ink headline, tandoor goal, subway wordmark | **Recommended cover.** Brand-led, highest contrast, full mosaic bar. |
| `ink` | ink ground, paper text, saffron goal, cilantro wordmark | Second choice. |
| `blue` | subway ground, paper text, saffron goal and wordmark | The mosaic bar's blue segment disappears on this ground. |
| `saffron` | saffron ground, ink text | Stand-in for the refused tandoor ground. The bar's saffron segment disappears. |
| `paper-bottom` | the paper scheme, photo band at the bottom | Same copy and photo, different order. |

```bash
cd "$(git rev-parse --show-toplevel)"
node .claude/skills/jho-instagram/make-gofundme-cover.mjs [--data <campaign.<season>.json>] [--out <dir>] [--scheme <id>]
```

- **CLI.** Only `--data <file>` (season, goal and photo path from a campaign file; default: the 2026-2027 copy), `--out <dir>`, `--scheme <id>`, `--set <scheme|action|cover720|square>`, `--photos <dir>` and `--allow-unconfirmed-photo` are accepted. Without the last one, a set that uses the campaign photo refuses while `photo.confirmed` is false. `--scheme` takes one id from the chosen set and defaults to all of it (all five for the default `scheme` set).
  Any other flag, a positional argument, a repeated flag or an unknown id is an error. `--out` must resolve (through symlinks)
  to a folder inside `<repo>/pr/`.
- **Limits.** GoFundMe takes one cover plus up to five extra photos, so the generator refuses more than six graphics. Each PNG
  must be under 20 MB, and the generator checks this. The scheme PNGs are about 2.1 MB each; the action PNGs are 1.1 to 3.2 MB.
- **Colour.** Every colour is a design-system token (`design-system/tokens/colors.css`) used through `var(--jho-…)`. No hex
  literal or rgba reaches the HTML. Each scheme is checked against WCAG 2.x contrast on the token hex values before it renders:
  body text (the 15px presenter) needs 4.5:1, and the large headline and goal and the wordmark need 3:1. A scheme below its
  minimum throws. Grounds are paper, ink, subway or saffron. Wordmark colours are the Wordmark component's documented colourways.
- **Refused.** A tandoor ground: ink on tandoor is 4.30:1 and paper on tandoor 3.74:1, below 4.5:1 for the presenter. A roosevelt
  (teal) ground: readme rule 3 says Roosevelt never appears alone, so it is mosaic-only.
- **Look (scheme set, the default).** Presenter line, live-type horizontal Wordmark, bar mosaic, headline and sub. The photo is
  `design-system/assets/photos/orchestra.jpg`, the approved ensemble photo, unstyled: a full-bleed band with the copy on a solid
  ground beside it. No overlay, duotone or gradient, and the wordmark is never on the photo (design-system readme: "no protection
  gradients", "never set on a busy photo"). The individual headshots are not used. A left-half photo crop was not made: a 640x720
  portrait cut from the 2.8:1 panorama shows about a third of the ensemble.
- **Copy** is fixed in the script: presenter line, "Support the 2026–2027 season", "Help us reach $10,000". No "Free Admission"
  (the design system pairs it with the $20 suggested donation, which does not suit a fundraiser). No QR, no URL, no statistic.
- **Safe zone.** All text sits inside the central 85% (7.5% margin per side), so key content survives cropping on mobile, desktop and
  in link previews. The check measures each line's glyph extent (a Range over its text), so a nowrap line that runs past its box is
  caught. The photo band is full bleed and marked `data-frame`.
- **Checks.** On every render: the overflow check from `make-instagram.mjs`, the glyph-measured 85% safe-zone check, a photo check
  (every image on the artboard must have `naturalWidth > 0`), the exact-size check, and the 20 MB check.
- **Writes.** Graphics render into a temp folder inside `--out`. Files move into place only after every render and check passes. A
  failed run deletes its temp folder and leaves any earlier output untouched. A symlink or folder at an output path is refused before
  writing.
- Tests: `node --test .claude/skills/jho-instagram/make-gofundme-cover.test.mjs`. Most are unit tests (injected renderer, stub DOM,
  temp folders, scheme tokens and contrast). Real Chromium renders cover a nowrap overflow, a broken photo, and the pixel contrast check.

### Action-photo set (`--set action`), exploration

User-requested, for the GoFundMe cover only. It is a **departure** from the design-system photo rules: the copy is layered ON a
real action photo, where `design-system/readme.md` says "no protection gradients", "never set on a busy photo", and photos are
unstyled. The default (`--set scheme`) output is unchanged. Nothing from this set goes into `design-system/`.

```bash
node .claude/skills/jho-instagram/make-gofundme-cover.mjs --set action --photos <dir> [--scheme <A-E>] [--out <dir>]
```

- **Photos.** `--photos <dir>` must hold `church.jpg` (conductor top-right, strings, church wall) and `stage.jpg` (full orchestra on
  a stage with a red backdrop). They are read as JPEG data URIs and embedded in each standalone HTML, so the render needs no repo
  asset. The folder must be **outside the repo** (the run refuses otherwise), each file must be a JPEG under 8 MB, and symlinks are
  refused. Make the copies with `sips -s format jpeg -s formatOptions 85 -Z 2560 <orig> --out <dir>/<name>.jpg` (2560 px wide, quality 85).
- **Variants.** Five, A to E, cap six (its own cap; the scheme set keeps its cap of six). Files are
  `JHO_GoFundMe_Cover_action-<id>_2560x1440.png` and `.html` (2x device scale, as the scheme set).
  - A: stage photo, copy top-left on the dark ceiling and red backdrop, no plate or scrim.
  - B: stage photo, solid paper plate bottom-left holding the wordmark, bar, headline and sub; the photo shows through the rest.
  - C: church photo, solid subway plate across the left third; the conductor stays visible on the right.
  - D: church photo, one flat ink scrim (55%) and the large paper headline bottom-left over the players' backs.
  - E: stage photo as an ink/saffron duotone (greyscale multiplied over saffron, lifted to ink in lighten mode), copy top-right.
- **The rules that still hold.** Tokens only (`var(--jho-…)`, no hex, no rgba). Brand fonts. The wordmark is live type. Copy is the
  same as the scheme set (no Free Admission, no URL, no QR, no statistic). Each variant is one full-bleed photo, at most one flat
  scrim (`color-mix` of `--jho-ink`, a tint, not a gradient), at most one solid plate in paper, ink or subway, and the duotone on E
  only. No blur, no backdrop, no gradient, no added element.
- **Contrast on the pixels (`contrastCheck`).** For every text element, the glyph box (the union of its own text, or the wordmark's
  box) is sampled from a screenshot of the artboard with the copy hidden, so only the photo, scrim and plate are measured. The
  verdict is the 10th-percentile WCAG contrast over the box: 4.5:1 for small text (the presenter line) and 3:1 for large text (the
  headline, the sub, the goal and the wordmark). A variant below its minimum is refused. Plates are also checked statically
  (`actionProblems`), since their ground is solid.
- **Measured values** (this run, 10th percentile, per text element): see the run output in `contrast` for each PNG. Each one
  is printed in the CLI JSON.
- **Checks.** Everything from the scheme set (overflow, 85% safe zone, photo `naturalWidth`, exact size, 20 MB), plus the contrast
  check. Writes go through the same temp folder and atomic move.
- Tests: the `action` cases in `make-gofundme-cover.test.mjs` (cap, static refusal, percentile rule, stubbed and real Chromium contrast,
  photo reader, data-URI embed, no committed photos, token-only colour, one scrim at most, duotone on E only).

### 720 cover set (`--set cover720`), for the slot GoFundMe shows small

GoFundMe serves the cover slot (the first image) through its own resizer at 720x405, and shows it about 722 CSS px wide on a
2x retina screen. So the cover is upscaled 2x and soft. Only the extra photos are served at full resolution. This set is
designed for that 720 downscale: every text element is at least **23 CSS px** at the 1280 layout, which is 13 px at 720 wide
(x-height about 9 px). No presenter line and no small goal line. Everything is large Playfair, with solid plates only.

```bash
node .claude/skills/jho-instagram/make-gofundme-cover.mjs --set cover720 [--photos <dir>] [--scheme <id>] [--out <dir>]
```

| Variant id | Look | Notes |
| --- | --- | --- |
| `photo-wordmark` | the approved ensemble photo full bleed (`design-system/assets/photos/orchestra.jpg`, centre crop), a full-width solid paper band at the bottom with the live wordmark (64 px), bar and headline (56 px, one line) | **Recommended cover.** A real photo, with the largest type that still reads at 720. The goal is on the GoFundMe page. |
| `type-only` | paper ground, no photo; headline 108 px on two lines, wordmark 48 px, `Help us reach $10,000` at 52 px | Biggest type and the only variant with the goal line. No photo to soften. |
| `action-photo` | church action photo full bleed, top-aligned 16:9 crop (conductor kept); a solid ink plate down the left half with the stacked wordmark (saffron, 49 px font) and headline (48 px, two lines) | Needs `--photos <dir>` holding `church.jpg`. |

Files are `JHO_GoFundMe_Cover720_<id>_2560x1440.png` and `.html`. The set's cap is six, like the others.

- **Photo for action-photo.** Make the copy with `sips -s format jpeg -s formatOptions 85 -Z 2560 <orig> --out <dir>/church.jpg`.
  The folder must be outside the repo, as for the action set. Only `church.jpg` is read, and only when a chosen variant needs it.
- **Min font size (runtime).** `fontSizeProblems` reads each text element's computed font-size on the rendered page. Any
  element under 23 px fails the render, with its label. The wordmark is checked by its height: font-size is the height for
  the horizontal lockup, and height / 3.26 for the stacked one. The static test also reads every declared size.
- **Contrast.** Every text role must reach **4.5:1** on its solid ground (no large-text exemption, since the copy is only 13 px
  when shown). Measured on the token hex values: ink on paper 16.09:1, subway on paper 6.36:1, paper on ink 16.09:1, saffron on
  ink 8.68:1. Refused: tandoor on paper (3.74:1) and cilantro on paper (3.66:1) or on ink (4.39:1).
- **Fonts.** Requires Playfair 900 only (`COVER720_FONTS`). The default renderer list requires Inter 600, which these pages
  never load, so every variant would fail without this.
- **Checks.** Overflow, the 85% safe zone, photo loaded (skipped for `type-only`), the 23 px font-size minimum, the exact size,
  the 20 MB limit, and the atomic temp-folder move, as for the other sets.
- **Simulation.** A 720x405 downscale and 2x upscale (sips) of each final PNG keeps every line legible. Check this after any
  change: `sips -z 405 720 <png> --out <a>.png` then `sips -z 810 1440 <a>.png --out <b>.png`.
- Tests: the `cover720` cases in `make-gofundme-cover.test.mjs` (count and cap, static contrast and layout refusals, the
  23 px declared-size test, no presenter line, photo sourcing, `readPhotos` by name, CLI parsing, and two real-Chromium checks:
  a 22 px probe and a 22 px goal that the real render refuses with no output written).

### Square set (`--set square`), for members to share on social media and WhatsApp

1:1 social graphics, each with a QR code for the public campaign link and the words **Scan to give** beside it (or above it,
in the action variant) and **gofundme.com** under it. The layout is 1080x1080 CSS at device scale 2, so each PNG is
**2160x2160**. Text stays inside the central 90% (a 54 px margin on each side). Solid grounds only, and nothing overlays the QR.

```bash
node .claude/skills/jho-instagram/make-gofundme-cover.mjs --set square --data <campaign.<season>.json> [--photos <dir>] [--scheme <id>] [--out <dir>]
```

| Variant id | Look | Notes |
| --- | --- | --- |
| `photo-wordmark` | the orchestra photo band across the top (centre crop, 380 px), then a paper block with the live wordmark (64 px), bar, `Support the <season>` headline (80 px, two lines) and the QR | No goal line: there is no room at this size. |
| `type-only` | paper ground, no photo; the headline (92 px, two lines), the wordmark (72 px), `Help us reach $<goal>` at 56 px, and the QR | The only variant with the goal line. |
| `action-photo` | church action photo full bleed (object-position 80% 0%, so the conductor stays in frame), with a solid ink plate across the bottom: the wordmark (saffron) and headline (64 px) on the left, and the QR on the right with `Scan to give` above it | Needs `--photos <dir>` holding `church.jpg`. Skipped by make-campaign without it. |

Files are `JHO_GoFundMe_Square_<id>_2160x2160.png` and `.html`. The set's cap is six.

- **Campaign copy.** `--data` sets the season (headline), the goal (type-only), the public link (the QR encodes it exactly) and the
  photo path. Without `--data` the 2026-2027 copy is used. The campaign's photo must be confirmed before make-campaign renders it.
- **QR.** Version 4 (33 modules) plus its 4-module quiet zone, drawn at 220 CSS px, so 440 output px: about 10.7 output px per module
  and above the 300 px and 4 px-per-module minimums (`qrProblems`). Ink modules on a paper tile, so it scans on the paper or ink
  ground. `qrOverlapProblems` fails the render if anything sits on the QR. The link must pass the public-link rules (https,
  gofundme.com, `/f/<slug>`, never `/manage/`).
- **Min font size.** 28 CSS px at the 1080 layout (about 10 pt on a 390 pt phone). `fontSizeProblems` checks every rendered text
  element, and `squareProblems` checks the declared sizes and the wordmark height. The render reports the measured minimum as
  `minFontPx`. The presenter line is omitted: at 28 px it would take two lines, and the spec allows that.
- **Contrast.** Every text colour must reach **4.5:1** on its solid ground (the same rule as cover720). There is no text over a
  photo, so there is no pixel check.
- **Fonts.** The default renderer list (Playfair 900 and Inter 600) applies, since the labels are Inter.
- **Checks.** Overflow, the 90% safe zone, photo loaded (skipped for `type-only`), the 28 px minimum, the QR overlap, the exact
  2160x2160 size, the 20 MB limit, and the atomic temp-folder move. The Wordmark is measured on the page (its `role=img` host and
  each text span, which are light DOM), and must compute to the declared height. The render requires a `verify` hook (the QR gate),
  and refuses to run without one. The standalone CLI supplies it: each PNG must decode, with macOS Vision, to exactly the campaign
  link. The CLI also applies the campaign photo gate (a regular file under `assets/photos`, confirmed), unless
  `--allow-unconfirmed-photo` is given.
- Tests: the `square` cases in `make-gofundme-cover.test.mjs` (names and size, cap, the 90% inset, static contrast and size
  refusals, QR size and link rules, the QR tile equal to `qrSvg(copy.url)` for a 2027-2028 file, copy checks, no "Link in bio",
  photo sourcing, the verify hook, and real-Chromium probes for the 28 px minimum and QR overlap).

## Known quirks (found while building this)

1. **Story artboard is not exactly 9:16.** The kit's story is 340 x 604, and 340 x 604 is not
   9:16 (604.44 is). The export uses 604.44 so the PNG is exactly 1080 x 1920. The difference is
   0.44 CSS px.
2. **IG-Brand's season text is hard-coded from the design kit.** It is the `BRAND_SEASON` list in
   `make-instagram.mjs`, rendered verbatim, and it does not come from the concert JSON. Check it against
   the current season before posting. If the season has changed, edit `BRAND_SEASON` first.
3. **The concert JSON may be in the past.** `concert.2026-05-20.json` is dated May 20, 2026. Rendering it
   needs `--allow-past`, and `Story-Concert` says "Next concert" either way. Those labels are wrong for
   publishing now. Render from a current concert JSON before posting. `concert.2026-12-09.json` is current.
4. **Admission copy in the kit is lowercase.** `Poster.jsx` and `Social.jsx` carry "Free
   admission" and "$20 suggested donation". The locked copy in `CLAUDE.md` is "Free Admission" /
   "$20 Suggested Donation". This skill uses the locked copy.
5. **`assets/reference/20260520-ig.png` is not a layout reference for `IGConcert`.** It is older
   art that breaks the locked rules. Its wordmark is a multi-colour wide sans, not live Playfair
   900. Its presenter line names the venue ("... and Trinity Lutheran Church Present"). It has a
   griffin seal, a yellow programme block, and a title "Artistic Director" (the JSON says
   "Conductor"). The facts (date, time, venue, works, people) match the JSON. The layout does not.
   `design-system/readme.md` calls that PNG "ground truth", which conflicts with `CLAUDE.md`. This
   skill follows `CLAUDE.md` and `Social.jsx`.
6. **Kit alignment in `IGBrand`.** The wordmark is centred (the kit passes `alignItems: center`).
   The brand's own stacked lockup is flush-left (`Wordmark.jsx`). The kit's choice is kept.
7. **Story venue line.** The kit's `StoryArtistSpotlight` hard-codes "Trinity Lutheran Church,
   Astoria". This skill uses `venue · address` from the JSON, matching `StoryConcert`. The address is the
   printed address line from the poster code (`addressLine`): the street address and city, plus "(parking available)"
   only when `parking` is true. Set `parking` in the JSON; it is never assumed.
8. **"Learn more" / "Read the notes" have no arrow.** The readme says forward CTAs take `→`. The
   kit's buttons do not. The kit is kept.
9. **Corner radius is removed from the export** (see How it is built). The kit's tile still has it.

## Verification

Run on 2026-10-29 with `concert.2026-12-09.json` (four works, roster format, no tags):

- Three graphics rendered: IG-Concert, IG-Brand, Story-Concert, at 1080x1080 (x2) and 1080x1920. Story-Artist-Spotlight
  was skipped with the notice, because no work is tagged Premiere. The run wrote three PNGs for this concert.
- IG-Brand was opened and checked. Its season list is the `BRAND_SEASON` copy, unchanged (quirk 2). IG-Concert and
  Story-Concert were rendered in an earlier run and were not re-opened in this pass.
- Premiere path, fixed: a copy of this JSON with works[0] tagged "World Premiere" used to fail the overflow check on
  Story-Artist-Spotlight (artboard scroll 340x608, frame 340x604). The spotlight now uses 28 px top/bottom padding and a
  12 px block gap (was 36 and 16), set in `storyArtistSpotlight` only, so Story-Concert is unchanged. Three browser
  tests cover it (4-work and 1-work premiere renders at 1080x1920, and no "undefined" in the spotlight text).
  The headroom is about 20 CSS px at the Dec 9 title length. A much longer premiere title can still trip the overflow
  check, which fails loudly and does not clip.
- Automated tests cover the premiere rule, the skip notice, `--allow-past`, `--out` containment, escaping of
  the design-system path, and the overflow check (a deliberately overflowing four-work concert must fail).
- Earlier (2026-05-20) renders are in `pr/20260520_Concert/`. They were made before the overflow fix and the premiere rule,
  so re-render them rather than post them.

Not verified: a pixel diff against the kit's own JSX render (`ui_kits/print_social/index.html`);
opening the HTML in a browser other than Chromium; and how Instagram itself crops the 1:1 and 9:16
files in the feed or profile grid.

## Requirements

- Playwright and Chromium, set up by `jho-render` (`npm install` and `npx playwright install
  chromium` in `.claude/skills/jho-render/`).
- Network: the DC runtime loads React 18.3.1 from unpkg (SRI-pinned), and `styles.css` loads
  Playfair, Inter and JetBrains Mono from Google Fonts. Offline, the render fails with
  "required font not loaded" or "page did not settle".

## Output

Files go to `<repo>/pr/<YYYYMMDD>_Concert/` (or the `--out` folder), which is gitignored. Do not commit them.
