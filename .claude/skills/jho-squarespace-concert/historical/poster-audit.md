# Poster audit (read-only, 2026-11-01)

Source: admin API `/api/content/calendars/<id>/events` (56 events, 53 published + 3 drafts) and `/concerts/<slug>?format=json` for each, plus the Asset Library.
Not committed. Classification is by filename and date; poster pixel content was not visually inspected.

## Summary

- 56 events: 53 published, 3 draft duplicates.
- **41 published events show the wrong poster**: `assetUrl` is `JHO_Poster_May_2026.webp` (the May 2026 poster, the 20260520 clone template). It is in `assetUrl` only; none of these events has an image block in the body (body images: none).
- Correct poster available for **4** of the 41: 20230315, 20230517, 20230702 (repo, low-res) and 20250706 (repo, full-res). None of the 4 is in the Asset Library.
- **37** have no correct poster anywhere (no library file, no `pr/`, no repo image). 29 of those 37 have a program PDF (the 8 without are the announced-only concerts 20140504, 20140706, 20150502, 20150705, 20160703, 20170702, 20180701, 20220703).
- 11 published events use their own poster in both `assetUrl` and body (20231212, 20240313, 20240515, 20240707, 20241211, 20250319, 20250521, 20251210, 20260318, 20260520, 20260705); 20261209 uses its own Web poster.
- 3 draft events carry other posters (`JHO_Poster_May/July/Mar_2026`), left alone.

## Asset Library posters (118 files total)

Date-prefixed posters: `20231212 20240313 20240515 20240707 20241211 20250319 20250521 20251210 20260318 20260520 20260705` `_JHO_Poster_Color.png` (1545x2000, except 20241211 4250x5499); `20261209_JHO_Poster_Web.png` (1000x1294).
Others: `JHO_Poster_May_2026.webp` (the wrong one, in use by 38 events), `JHO_Poster_Mar_2026.png`, `JHO_Poster_May_2026.png`, `JHO_Poster_July_2026.png` (legacy, used by the 3 drafts), and a stray `20261210_JHO_Concert_Poster_Display.png` (date 20261210 does not match any event; the December 2026 concert is 20261209).
No poster exists for any concert before 20231212 except the 2023 repo images above.

## Table

| slug | date | current image | belongs? | correct poster available | program PDF? | recommended action |
|---|---|---|---|---|---|---|
| 20120313 | 20120313 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | yes /s/20120313_JHO_Program.pdf | set assetUrl to empty; optional: render program PDF p1 as cover |
| 20121212 | 20121212 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | yes /s/20121212_JHO_Program.pdf | set assetUrl to empty; optional: render program PDF p1 as cover |
| 20130515 | 20130515 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | yes /s/20130515_JHO_Program.pdf | set assetUrl to empty; optional: render program PDF p1 as cover |
| 20131218 | 20131218 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | yes /s/20131218_JHO_Program.pdf | set assetUrl to empty; optional: render program PDF p1 as cover |
| 20140312 | 20140312 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | yes /s/20140312_JHO_Program.pdf | set assetUrl to empty; optional: render program PDF p1 as cover |
| 20140504 | 20140504 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | no | set assetUrl to empty |
| 20140514 | 20140514 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | yes /s/20140514_JHO_Program.pdf | set assetUrl to empty; optional: render program PDF p1 as cover |
| 20140706 | 20140706 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | no | set assetUrl to empty |
| 20141210 | 20141210 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | yes /s/20141210_JHO_Program.pdf | set assetUrl to empty; optional: render program PDF p1 as cover |
| 20150308 | 20150308 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | yes /s/20150311_JHO_Program.pdf | set assetUrl to empty; optional: render program PDF p1 as cover |
| 20150311 | 20150311 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | yes /s/20150311_JHO_Program.pdf | set assetUrl to empty; optional: render program PDF p1 as cover |
| 20150502 | 20150502 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | no | set assetUrl to empty |
| 20150513 | 20150513 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | yes /s/20150513_JHO_Program.pdf | set assetUrl to empty; optional: render program PDF p1 as cover |
| 20150705 | 20150705 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | no | set assetUrl to empty |
| 20151209 | 20151209 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | yes /s/20151209_JHO_Program.pdf | set assetUrl to empty; optional: render program PDF p1 as cover |
| 20160316 | 20160316 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | yes /s/20160316_JHO_Program.pdf | set assetUrl to empty; optional: render program PDF p1 as cover |
| 20160518 | 20160518 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | yes /s/20160518_JHO_Program.pdf | set assetUrl to empty; optional: render program PDF p1 as cover |
| 20160703 | 20160703 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | no | set assetUrl to empty |
| 20161214 | 20161214 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | yes /s/20161214_JHO_Program.pdf | set assetUrl to empty; optional: render program PDF p1 as cover |
| 20170315 | 20170315 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | yes /s/20170315_JHO_Program.pdf | set assetUrl to empty; optional: render program PDF p1 as cover |
| 20170517 | 20170517 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | yes /s/20170517_JHO_Program.pdf | set assetUrl to empty; optional: render program PDF p1 as cover |
| 20170702 | 20170702 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | no | set assetUrl to empty |
| 20171213 | 20171213 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | yes /s/20171213_JHO_Program.pdf | set assetUrl to empty; optional: render program PDF p1 as cover |
| 20180203 | 20180203 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | yes /s/20180203_JHO_Program.pdf | set assetUrl to empty; optional: render program PDF p1 as cover |
| 20180314 | 20180314 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | yes /s/20180314_JHO_Program.pdf | set assetUrl to empty; optional: render program PDF p1 as cover |
| 20180516 | 20180516 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | yes /s/20180516_JHO_Program.pdf | set assetUrl to empty; optional: render program PDF p1 as cover |
| 20180701 | 20180701 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | no | set assetUrl to empty |
| 20181215 | 20181215 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | yes /s/20181215_JHO_Program.pdf | set assetUrl to empty; optional: render program PDF p1 as cover |
| 20190209 | 20190209 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | yes /s/20190209_JHO_Program.pdf | set assetUrl to empty; optional: render program PDF p1 as cover |
| 20190313 | 20190313 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | yes /s/20190313_JHO_Program.pdf | set assetUrl to empty; optional: render program PDF p1 as cover |
| 20190515 | 20190515 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | yes /s/20190515_JHO_Program.pdf | set assetUrl to empty; optional: render program PDF p1 as cover |
| 20191211 | 20191211 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | yes /s/20191211_JHO_Program.pdf | set assetUrl to empty; optional: render program PDF p1 as cover |
| 20211215 | 20211215 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | yes /s/20211215_JHO_Program.pdf | set assetUrl to empty; optional: render program PDF p1 as cover |
| 20220309 | 20220309 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | yes /s/20220309_JHO_Program.pdf | set assetUrl to empty; optional: render program PDF p1 as cover |
| 20220511 | 20220511 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | yes /s/20220511_JHO_Program.pdf | set assetUrl to empty; optional: render program PDF p1 as cover |
| 20220703 | 20220703 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | no | set assetUrl to empty |
| 20221214 | 20221214 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | none | yes /s/20221214_JHO_Program.pdf | set assetUrl to empty; optional: render program PDF p1 as cover |
| 20230315 | 20230315 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | repo: public/images/2023/JHO_Poster_March_2023.png (540x720, low-res) | yes /s/20230315_JHO_Program.pdf | upload to concert/20230315/ as 20230315_JHO_Poster_Color.png, set assetUrl |
| 20230517 | 20230517 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | repo: public/images/2023/JHO_Poster_May_2023.png (540x720, low-res) | yes /s/20230517_JHO_Program.pdf | upload to concert/20230517/ as 20230517_JHO_Poster_Color.png, set assetUrl |
| 20230702 | 20230702 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | repo: public/images/2023/JHO_Poster_July_2023.png (612x791, low-res) | no | upload to concert/20230702/ as 20230702_JHO_Poster_Color.png, set assetUrl |
| 20231212 | 20231212 | 20231212_JHO_Poster_Color.png + body: 20231212_JHO_Poster_Color.png 1545x2000 | (a) yes | n/a | yes /s/20231212_JHO_Program_Book.pdf | keep |
| 20240313 | 20240313 | 20240313_JHO_Poster_Color.png + body: 20240313_JHO_Poster_Color.png 1545x2000 | (a) yes | n/a | no | keep |
| 20240515 | 20240515 | 20240515_JHO_Poster_Color.png + body: 20240515_JHO_Poster_Color.png 1545x2000 | (a) yes | n/a | no | keep |
| 20240707 | 20240707 | 20240707_JHO_Poster_Color.png + body: 20240707_JHO_Poster_Color.png 1545x2000 | (a) yes | n/a | no | keep |
| 20241211 | 20241211 | 20241211_JHO_Poster_Color.png + body: 20241211_JHO_Poster_Color.png 4250x5499 | (a) yes | n/a | no | keep (library file is 4250x5499, oversize vs 1545x2000 peers) |
| 20250319 | 20250319 | 20250319_JHO_Poster_Color.png + body: 20250319_JHO_Poster_Color.png 1545x2000 | (a) yes | n/a | no | keep |
| 20250521 | 20250521 | 20250521_JHO_Poster_Color.png + body: 20250521_JHO_Poster_Color.png 1545x2000 | (a) yes | n/a | no | keep |
| 20250706 | 20250706 | JHO_Poster_May_2026.webp (no body image) | (b) NO: May 2026 poster (assetUrl only) | repo: public/images/2025/JHO_Poster_July_2025.png (1545x2000) | no | upload to concert/20250706/ as 20250706_JHO_Poster_Color.png, set assetUrl |
| 20251210 | 20251210 | 20251210_JHO_Poster_Color.png + body: 20251210_JHO_Poster_Color.png 1545x2000 | (a) yes | n/a | no | keep |
| 20260318 | 20260318 | 20260318_JHO_Poster_Color.png + body: 20260318_JHO_Poster_Color.png 1545x2000 | (a) yes | n/a | no | keep |
| 20260520 | 20260520 | 20260520_JHO_Poster_Color.png + body: 20260520_JHO_Poster_Color.png 1545x2000 | (a) yes | n/a | yes /s/20260520_JHO_Program.pdf | keep |
| 20260705 | 20260705 | 20260705_JHO_Poster_Color.png + body: 20260705_JHO_Poster_Color.png 1545x2000 | (a) yes | n/a | no | keep |
| event-two-w7zrh-s4xbg-zj87b | 20260824 | JHO_Poster_May_2026.webp + body: JHO_Poster_May_2026.png 1545x2000 | (b) wrong, DRAFT duplicate | n/a | no | leave (draft, mis-dated duplicate; owner decision 2026-10-31) |
| dvok-the-new-world | 20260829 | JHO_Poster_July_2026.png + body: JHO_Poster_July_2026.png 1545x2000 | (b) wrong, DRAFT duplicate | n/a | no | leave (draft, mis-dated duplicate; owner decision 2026-10-31) |
| event-four-d2wwk-ea5hc-sh3gd | 20260925 | JHO_Poster_Mar_2026.png + body: JHO_Poster_Mar_2026.png 1545x2000 | (b) wrong, DRAFT duplicate | n/a | no | leave (draft, mis-dated duplicate; owner decision 2026-10-31) |
| 20261209 | 20261209 | 20261209_JHO_Poster_Web.png + body: 20261209_JHO_Poster_Web.png 1000x1294 | (a) yes | n/a | no | keep (Web 1000x1294 file; no concert/20261209 Color poster) |

## Result (final, 2026-11-02)

The Summary and Table above are the 2026-11-01 audit baseline. This section is the final state.

Final state: every published event except 20260520 has a correct poster, a program cover, or the placeholder. No published event uses `JHO_Poster_May_2026`; the only `assetUrl` that still contains it is draft `event-two-w7zrh-s4xbg-zj87b`, left alone. The other 2 drafts (`dvok-the-new-world`, `event-four-d2wwk-ea5hc-sh3gd`) are also left alone.

Breakdown of the 53 published events:

- **28 events with a program cover** (set as `assetUrl`; no body image): 14 from 2012-2016 and 14 from 2017-2022. 20150308 reuses the 20150311 cover; that cover reads March 8, 2015, 5 PM, St. Joseph's, so it matches 20150308.
- **15 events switched to their Web PNG** (`assetUrl` + body image block): 4 from repo posters (20230315, 20230517, 20230702, 20250706) and 11 with their own posters (20231212, 20240313, 20240515, 20240707, 20241211, 20250319, 20250521, 20251210, 20260318, 20260520, 20260705).
- **9 events with the placeholder** (`website/placeholder/JHO_Concert_Placeholder_Web.png`): 20140504, 20140706, 20150502, 20150705, 20160703, 20170702, 20180701, 20181215, 20220703. None has a body image block.
- **20261209**: its own Web poster, unchanged.

Program covers render about 1300 px tall on event pages.

Superseded plan: the earlier step D (clearing the featured image of the 37 events so they showed blank) was dropped because correct posters exist in Google Drive. Those events were handled per the groups above instead.

Backups: every published event JSON before any change, `squarespace-backup/20261101/events-before-posters/` (53 files, gitignored). Placeholder run: `squarespace-backup/20261102/placeholder-before/` (9 event JSONs).

Source images: the own-poster Color files, downloaded from the library (served as WebP, 1545x2000; 20241211 2500x3235), resized locally with PIL (`python3 -I`, LANCZOS, PNG optimize). Web PNG sizes: 20230315 540x720, 20230517 540x720, 20230702 612x791 (not upscaled), 20250706 1000x1294, 20241211 1000x1294 (original 4250x5499 kept), and the rest 1000x1294.

Web uploads (15), each into `concert/<date>/` (4 new folders created: 20230315, 20230517, 20230702, 20250706).

Verification of the first six switches (20250706, 20260705, 20260520, 20260318, 20251210, 20250521): rendered `.image-block img` and `?format=json`, 1000x1294 WebP, 265-440 KB. The other nine switches (20230315, 20230517, 20230702, 20231212, 20240313, 20240515, 20240707, 20241211, 20250319) are not verified line by line in this doc (see the final-state scan above for what was checked).

Method (the API cannot do it: a PUT of `assetUrl` is ignored and the block `imageId` is not derivable from the asset id):
Concerts panel > Past Events > row > Edit > click image block > pencil > REPLACE > Select from library > search `<date>_JHO_Poster_Web` > tile > ADD > Save > Exit;
then row "..." > Settings > REMOVE IMAGE > SEARCH FOR IMAGES > search > tile > ADD > SAVE. For a block-less event: "+" under the Code block > Image > Add an image > Select from library.

Placeholder run (2026-11-02): the 9 events above had no real poster anywhere. 20140504, 20140706, 20150502, 20150705, 20160703, 20220703 still showed JHO_Poster_May_2026; 20170702, 20180701, 20181215 had an empty featured image (blank box on Archives). Placeholder made with the jho-concert-poster toolchain (generic, no date), uploaded once into the new folder `website/placeholder`. Done by Event Settings > REMOVE IMAGE (where present) > SEARCH FOR IMAGES > tile > ADD > SAVE.
Verified: API GET of all 9 shows the placeholder filename, originalSize 1000x1294. Archives (editor preview): 52 cards, 14 seasons, 9 placeholder images, 0 May 2026 images, 0 empty-src or missing-poster boxes. All 56 events scanned: the only `assetUrl` still containing JHO_Poster_May_2026 is the draft `event-two-w7zrh-s4xbg-zj87b`; none has an empty `assetUrl`.

Library note: 20231212 folder holds two older Color PNGs plus the new Web file; nothing deleted.
