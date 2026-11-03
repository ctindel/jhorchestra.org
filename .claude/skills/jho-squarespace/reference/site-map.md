# Site map (VERIFIED)

Public site: https://bamboo-crow-nkt9.squarespace.com (no custom domain yet).
Admin: https://bamboo-crow-nkt9.squarespace.com/config/

## Admin navigation

Home, Website (Pages, Styles, Assets, SEO / AI Visibility), Products & Services, Content & Memberships,
Scheduling, Donations, and others.

| Area | URL |
| --- | --- |
| Pages | `/config/pages` |
| Custom CSS | `/config/pages/custom-css` |
| Code Injection | `/config/pages/code-injection` (also: expand the collapsed "Custom Code" section at the bottom of the Pages panel) |
| Site Styles | `/config/site-styles` |
| Asset Library | `/config/asset-library` |
| Asset folder | `/config/asset-library/folders/<uuid>` |
| Event collection page | `/config/pages/6a7952feaa0a3f0876d04511` |

Site Styles: the Misc section has only Animations, Spacing and Image Blocks. Custom CSS is **not** there.
Use `/config/pages/custom-css`.

## Pages

- **Main navigation:** About, Join, Media, Schedule, Archives, Contact.
- **Not Linked:** Donate, Concerts (Events collection, `/concerts`), Home, concert (blog, **disabled** 2026-11-02), Shop (**disabled** 2026-11-02).
- **Blog and Shop disabled (2026-11-02, owner: "we don't need a blog or the shop"):** the blog (Pages panel name "concert", slug
  `/concertdetails`, 3 placeholder 2019 posts) and the Shop (`/shop`, 6 demo products) have Enable Page turned OFF. Not deleted.
  Anonymous requests return 404 (curl, cache-bypassed); a logged-in admin session still gets 200 for both, so verify with curl, not
  the admin tab. To re-enable: Pages panel, hover the page, gear icon, General, turn **Enable Page** on, Save. The owner will delete
  them later if desired (never delete without being asked). Quirk: saving the Store Settings dialog showed "Couldn't update
  collection, HTTP 400", but the Enable Page toggle had persisted (reopened dialog showed it off, /shop 404 anonymously).
  `sitemap.xml` still listed the 4 `/concertdetails` and 7 `/shop` URLs right after the change (lag; recheck, see Verify notes).
- **Deleted Pages** exists. Do not restore or purge from it without asking.

Public routes used by the backup and the verification steps: `/`, `/about`, `/join`, `/media`, `/schedule`,
`/archives`, `/contact`, `/donate`, `/concert`, `/shop`, `/concerts`.
When logged in, these redirect to the admin. To check a rendered page, use the preview (`ui-recipes.md`).

## Code injection

- **Header** (785 characters): the tab switcher script (ids `cs-tab-*`).
- **Footer** (about 56 KB): the JHO concert system. It is an IIFE guarded by `window.__JHO_CONCERT_SYSTEM_LOADED__`
  with `CONFIG = {collection: "/concerts", seasonStartMonth: 9, pageSize: 20, maxPages: 20, defaultUpcomingLimit: 3}`.
  It injects its own CSS and renders into these elements:
  - `data-jho="upcoming"` on the home page (`data-limit="3"`),
  - `data-jho="schedule"` on the Schedule page,
  - `data-jho="archive"` on the Archives page (with the season select `#jho-archive-season-select`).
  - Seasons run September to August, labelled like `2025–2026`.
- **Custom CSS:** about 4.6 KB.

Edit the footer only with a full backup in hand (`SKILL.md` section 3). Keep the guard and the `CONFIG` object as they are unless the change is intended.

## Pages editor

1. Pages panel: click the page.
2. **Edit** (top left).
3. Click a block. Its toolbar shows a pencil (edit content), a link icon and a trash icon.
4. Save with **Save** (top left). **Exit** is next to it.

Section toolbar, at the right: Edit Section, View Layouts, **Remove** (deletes the whole section; avoid).

## Home hero (current, VERIFIED)

- Full-width orchestra photo: `JHO_Photo_20250319_Banner_Cropped.jpg` (5402 x 1932 original), cropped to about 2.56:1 by its block.
- Over the photo, five colour tiles in a row: yellow (2 columns), green (3), orange (2), blue (3), purple (2).
  The owner chose the 2-3-2-3-2 widths. Five equal tiles do not fit a 12-column grid.
- Button "Upcoming Concert" text contains a real U+00A0 (see `ui-recipes.md`).
- The "About the Orchestra" button was removed on 2026-10-31 (the About page is in the menu).

## Home page sections (2026-11-02)

Top to bottom: hero + five tiles; "A Community Orchestra Rooted in Queens"; Schedule / Upcoming Concert (`data-jho="upcoming"`);
Media & Performances; footer. Removed 2026-11-02 at the owner's request, both whole sections via the section toolbar Remove:
- "2025-2026 SEASON HIGHLIGHTS" (section id `6a76b971eb7a4f7fe124b9d9`, a summary list of the blog posts, the only Home link to
  `/concertdetails`; Home now has zero `concertdetails` text).
- "Join the JHO Mailing List" (section id `6a76e75adf92b25c73a528d2`, a Mailchimp-style email form; the owner has no mailing list).
  Sections have no hide option (Edit Section offers only Design, Background, Colors), so Remove was the only way.
HTML of both sections, and pre-change page HTML/JSON, are in `squarespace-backup/20261102/pre-season-highlights/`. To restore, re-add a
section and rebuild from that HTML (no import exists). Desktop and mobile checked: no gap after Media, footer follows directly.
- **Mobile (VERIFIED 2026-10-31):** Fluid Engine cannot place a block narrower than 2 of the 8 mobile columns, so five
  tiles wrapped and shrank the photo. A `@media (max-width: 767px)` block at the end of Custom CSS pins the photo and the
  five tiles with `!important` longhand `grid-row-start/end` and `grid-column-start/end` on each `.fe-block-<id>`.
  Do not write `a/b/c/d` shorthand there: the CSS preprocessor treats the slashes as division.

## Media page

- Hero button "See Program Details" (a plain button block linking to the 20231212 program PDF, not footer-script output) was deleted 2026-11-01 at the owner's request. Other pages do not contain that text.
- Bottom gallery (a gallery section, grid layout) had 16 items: 5 photos (JHO - 00000007/30/32/35/37) were uploaded twice as separate assets (byte-identical, different asset ids). The 5 later copies were removed; 11 unique items remain in original order. The page HTML also renders a hidden lightbox list, so a raw `img` count is double the visible grid.

## Contact and Join

- **Contact page:** three full-width cards: General Inquiries (info@jhorchestra.org), Auditions & Membership
  (no email since 2026-11-01: text "...please visit our Join page." with "Join page" linked to `/join`, per owner),
  Stay Connected with social icons. **No contact form** (owner decision).
- **Mailing List card (2026-11-02, owner request):** a fourth card, "MAILING LIST", below Stay Connected (duplicated from the Stay Connected blocks; desktop rows 24-30, mobile layout reordered separately so it follows Stay Connected). Body links "JHBG Contact page" to `https://www.jhbg.org/contact` (new tab). The "We're Here for You" group was moved down 6 rows (section extended). Fluid Engine notes: key moves need ~1 s between presses, section height drag handle works in steps of under 100 px, and the mobile layout is separate (check it after any desktop move).
- **Join page:** the hero "Contact Us" button links to `/contact`.

## Asset Library

Folders nest to several levels.

```
concert/
  <YYYYMMDD>/   20231212 20240313 20240515 20240707 20241211 20250319 20250521
                20251210 20260318 20260520 20260705 20261209
website/
  logos/  icons/  photos/  qr-codes/  ai-generated/  stock/  jhbg/  press/
```

- All 117 files are inside folders. The root is empty.
- **Naming, going forward:**
  - concert files: `<YYYYMMDD>_JHO_<Thing>.<ext>`, stored in `concert/<YYYYMMDD>/`;
  - website assets: in `website/<kind>/`.
- **Still numbered, left for the owner:** logo (2), logo (3), logo (4), people (2), location (2).

- **Event posters, Web files (2026-11-01):** each concert folder `concert/<YYYYMMDD>/` holds `<YYYYMMDD>_JHO_Poster_Web.png`
  (width <= 1000; originals kept, never upscaled). Uploaded: 20230315 (540x720), 20230517 (540x720), 20230702 (612x791),
  20231212, 20240313, 20240515, 20240707, 20241211, 20250319, 20250521, 20250706, 20251210, 20260318, 20260520, 20260705
  (all 1000x1294). Switched to the Web file for assetUrl and body image block: 20250706, 20260705, 20260520, 20260318,
  20251210, 20250521. Still pending: see `jho-squarespace-concert/historical/poster-audit.md`, Result.
  An event's featured image cannot be set through the admin API (a PUT of `assetUrl` is ignored); use Event Settings.
- **Generic placeholder poster (2026-11-02):** `website/placeholder/JHO_Concert_Placeholder_Web.png` (1000x1294, generic JHO
  "Past Concert", no date; uploaded once). It is the featured image (`assetUrl`) of the 9 events that have no real poster
  and no body image block: 20140504, 20140706, 20150502, 20150705, 20160703, 20170702, 20180701, 20181215, 20220703.
  Archives cards for these show it (no blank boxes, no May 2026 poster). Do not upload it again; pick it from My Library.
- **Event poster (2026-11-01):** the 20261209 event's featured image and its body image block use
  `concert/20261209/20261209_JHO_Poster_Web.png` (1000x1294, 344 KB file). The older `20261210_JHO_Concert_Poster_Display.png`
  files (4250x5500, served about 2500 px / 1.2 MB, and showing "December 10") stay in the folder but are not used. Rule for
  every event: the Web PNG from `jho-concert-poster`, never the print or hi-res poster
  (`jho-squarespace-concert`, section 3a).

Mechanics are in `ui-recipes.md`.

## The /concerts collection page (2026-11-01)

`/concerts` is the Events collection. It renders a full list of events (31 items) and was reachable by URL only (and, until 2026-11-02, hidden from search): not in any
navigation (it is under Not Linked), no page links to it. Sources of the link: the sitemap.xml `<loc>`, and the
"Back to All Events" link on every event page (`/concerts/<YYYYMMDD>`, template-level, not editable per event).
- **A URL mapping `/concerts -> /schedule 301` does nothing** (tested; Squarespace applies mappings only when no real page
  exists, and the collection is a real page). It was saved, verified a no-op, and removed; URL Mappings is empty again
  (`/config/settings/developer-tools/url-mappings`).
- **Search visibility (2026-11-02, owner decision "we definitely want the entire site indexed"):** the collection's
  Settings > SEO > "Hide Page from Search Results" was turned OFF (it had been ON since 2026-11-01). That one setting also
  put `<meta name="ROBOTS" content="NOINDEX">` on every event page: events have no per-event hide flag (the admin API item
  has no SEO field). Now no page has a robots meta or X-Robots-Tag, and "Block Search Engine Crawlers" (Settings > Website >
  Crawlers) is off. Do not turn "Hide Page from Search Results" back on. The earlier hide is superseded.
  `sitemap.xml` itself is always served with `X-Robots-Tag: noindex` by Squarespace (normal, not a page block). Right after
  the change the sitemap still listed no `/concerts` or event URLs, but by the recheck on 2026-11-02 (no edit made) it had
  regenerated on its own: 73 URLs, including `/concerts` and 53 `/concerts/<slug>` event pages (plus 4 `/concertdetails`, 7 `/shop`, and
  the 9 top-level pages). New events are added automatically; there is no manual sitemap step (lag not measured; see the concert skill, Verify 5a).
  "Back to All Events" links to `/concerts`, which is now indexable.
- **Feed pagination (checked 2026-11-02):** `/concerts?format=json` returns 1 upcoming + 30 past = 31 items per page
  (`pagination.pageSize` 30, `nextPage` true, `nextPageOffset`). Following `/concerts?format=json&offset=<nextPageOffset>` gives 22
  more: 53 unique events, equal to the 53 `/concerts/<slug>` sitemap URLs. It is only the page limit, not a problem; the footer
  script already follows `nextPageOffset`.
- **Must stay working:** `/concerts?format=json` (the footer script's feed: 1 upcoming, 30 past) and event pages
  `/concerts/<YYYYMMDD>`. The collection cannot be deleted and "Enable Page" must stay on, or the feed and event URLs break.
