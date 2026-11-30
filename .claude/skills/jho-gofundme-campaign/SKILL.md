---
name: jho-gofundme-campaign
description: Yearly Jackson Heights Orchestra GoFundMe campaign. Validates a per-season campaign data file, renders the cover720 cover, the square social set and the Giving Tuesday graphics (via jho-instagram), decodes each square QR with macOS Vision and checks the 720x405 slot, uploads the finalized set to the season's Drive GoFundMe folder (dry run by default), and prints the manual steps (GoFundMe campaign creation and cover upload, donate page, archive, launch posts). Use when setting up a new season's campaign, regenerating its graphics, or checking the campaign's links. Never calls GoFundMe, Squarespace or Asana.
---

# jho-gofundme-campaign

A new GoFundMe campaign is made every summer for the new season. Launch is about Jul 1 and the season starts Aug 1.
This skill makes the graphics, checks them, and tells the operator what to do by hand. It does not publish anything.

## Facts (verified)

- **GoFundMe has no API for this.** The campaign is created by hand in the GoFundMe UI, by the JHBG liaison (Chad Tindel is the
  account owner for the Jackson Heights Beautification Group). Nothing in this skill calls GoFundMe.
- **2026-2027 campaign:** title "Support the Jackson Heights Orchestra 2026-2027 Season", goal $10,000, public link
  `https://www.gofundme.com/f/jhorchestra-20262027-season`. The organizer dashboard (`/manage/`) is never the public link.
- **Data file:** `campaign.<season>.json` in this folder. `campaign.2026-2027.json` is the checked-in example, and it is the
  same as the generators' defaults (a test pins it).
- **GoFundMe images:** the cover slot is served at 720x405 and upscaled, so the cover text must be large. The cover720
  set is for that slot (recommended: `photo-wordmark`). Up to five extra photos are served at full resolution. All GoFundMe
  images are 16:9 landscape, rendered at 2560x1440, PNG or JPEG under 20 MB. **No QR code on GoFundMe images.**
- **Instagram graphics:** 1080x1080 squares and 1080x1920 stories carry the QR code to the public link. The QR is on
  Instagram and print only.
- **Giving Tuesday** is the Tuesday after US Thanksgiving (the 4th Thursday of November). It is computed in code
  (`givingTuesdayIso` in `jho-concert-cycle/dates.mjs`): 2026 -> Dec 1, 2027 -> Nov 30.
- **Copy:** "Support the <YYYY>–<YYYY> season", "Help us reach $<goal>", the presenter line
  ("The Jackson Heights Beautification Group Presents"). No "Free Admission". No statistic, progress figure or claim.
- **Donate page:** the Hugo `content/en/donate.md` embed (iframe `https://www.gofundme.com/f/<slug>/widget/large`, plus
  a fallback link), and the live Squarespace donate page (a "Not Linked" page, its Code block; skill `jho-squarespace`).
- **Drive:** finished files go in `<season> JHO Concerts / GoFundMe`. The 2026-2027 GoFundMe folder id is
  `1p1Jql3wU83uGIWH4vSRvdiIcZDCVgrik`, under the season parent `1b7_vgJrHh0YXGO-YteeWQpSUpygIYeS7`. Both ids are in
  `campaign.2026-2027.json` and are checked against `jho-drive/folders.json`.
- **Photo:** the cover photo is `design-system/assets/photos/orchestra.jpg` (EXIF date 2025-03-19), or a user-provided
  action photo kept outside the repo. Whether it shows the current ensemble, and who holds the rights, is not known from the repo.

## Intake checklist (ask the user; never guess)

Ask for each item, and record the answer in the campaign file. Stop on any open item.

1. **Season** (`YYYY-YYYY`, one year apart) and the **title** (it must name the season, e.g. "Support the Jackson Heights
   Orchestra 2027-2028 Season").
2. **Goal**, in whole dollars. The leadership committee signs off (A020).
3. **Launch date** (default Jul 1 of the season's start year). The campaign must launch before Aug 1.
4. **Public link.** Not known until the campaign exists (A021). Ask for the slug and the `/f/` URL after it is created.
   If the slug is not known yet, stop before the graphics step: the QR and the donate page need the link.
5. **Giving Tuesday date.** Give it, or leave it to the code. The file's value must equal the computed date.
6. **Photo.** Which file (a path under `design-system/assets/photos/`, or an action photo outside the repo). Ask the user to
   **confirm the photo shows the current ensemble** and **who holds the rights** (credit). Set `photo.confirmed` to `true` only
   after that answer. The repo photo's EXIF date is 2025-03-19, so it may be out of date.
7. **Drive folder ids:** the season parent (`folders.json` has it for the known seasons) and the `GoFundMe` folder under it.
   If the folder does not exist, ask before creating it. This skill never creates a folder.
8. **Organizer** for the campaign (default: Chad Tindel for the Jackson Heights Beautification Group).
9. **Old campaign.** Close it or leave it open (A025). The default is decided by the user, not by this skill.

## Runbook (dry run first, every step)

Run from the repo root. Replace `<file>` with `.claude/skills/jho-gofundme-campaign/campaign.<season>.json`.

1. **Create the campaign file.** Copy `campaign.2026-2027.json` to `campaign.<season>.json` and edit it from the intake answers.
   Keep `photo.confirmed: false` until step 6 is answered.
2. **Validate (no render).**
   `node .claude/skills/jho-gofundme-campaign/make-campaign.mjs --data <file> --dry-run`
   It lists the outputs and any BLOCKED problems. A bad file, a missing photo, or an unconfirmed photo are all reported.
3. **Render.** After the photo is confirmed. Every set renders into one staging folder inside `pr/`; nothing is published until
   every set has rendered and every square and Giving Tuesday PNG has decoded to exactly the public link. Then all files move in at
   once. A failure at any step removes the staging folder and publishes nothing.
   `node .claude/skills/jho-gofundme-campaign/make-campaign.mjs --data <file>`
   Optional `--photos <dir>` (a folder outside the repo with `church.jpg`) adds the cover720 action-photo variant and the square
   action-photo variant. Without it, those variants are skipped and the report says so. The three square PNGs (1:1, 2160x2160, with
   the QR) are decoded with macOS Vision before they move into place: each must read exactly the campaign's public link, or the run fails. Output goes to `pr/<Giving Tuesday yyyymmdd>_GivingTuesday/` (gitignored).
   The four Giving Tuesday graphics took about 15 seconds in total. Rendering needs network access to the CDN and the fonts
   (the page loads React and the fonts from there); no GoFundMe, Drive or Squarespace call is made.
4. **Other GoFundMe extras (optional, 16:9).** The colour-scheme set and the action-photo set, from jho-instagram:
   `node .claude/skills/jho-instagram/make-gofundme-cover.mjs --data <file> --set scheme` (or `--set action --photos <dir>`).
   Each set holds at most six graphics: one cover and five extras.
5. **QR check on every Giving Tuesday PNG** (macOS Vision, no network):
   `swift .claude/skills/jho-gofundme-campaign/decode-qr.swift pr/<dir>/JHO_<GT date>_GivingTuesday-A_1x1.png`
   It must print the campaign's `publicUrl`, exactly. Do this for all four Giving Tuesday PNGs. Exit 1 means no QR was read.
6. **720x405 check.** GoFundMe shows the cover in a 720x405 slot:
   `sips -z 405 720 <cover.png> --out <scratch>/cover-720.png`, then open it and check that the headline and the goal still
   read. Keep the scratch file out of the repo.
7. **Upload to Drive, dry run first.**
   `node .claude/skills/jho-gofundme-campaign/upload-drive.mjs --data <file>` makes one read-only Drive listing of the season
   parent, to confirm that the campaign's GoFundMe folder is a folder under it, and prints that folder's name. It then lists the
   eight files of the set, each checked (a regular PNG, magic bytes, at most 20 MB, read through O_NOFOLLOW, no symlink). The
   plan refuses until `photo.confirmed` is true (or `--allow-unconfirmed-photo`). Every square and Giving Tuesday PNG must decode,
   with macOS Vision, to exactly the public link: the plan checks it, and the upload decodes a private copy of the same bytes it
   sends. The two action-photo variants are part of the set only with `--photos <dir>` (the flag make-campaign takes); without it
   they are listed as EXCLUDED with the reason, not required. Only after the user approves, add `--execute`. The exit code is 1 on
   any problem or any failed upload; files after a failure are reported `not-attempted`. An existing same-named file is skipped,
   never overwritten, and the run exits 1 naming it, unless `--allow-existing` is given. Only the 10 files with `--photos`
   (or 8 without) are uploaded: not the experiments, not the HTML.
8. **GoFundMe (manual, A021 to A023).** Create the campaign if it does not exist, with the title, the goal and the organizer
   from the file. Check that the public link is the `/f/` page. Upload the cover (`photo-wordmark` from cover720) to the cover
   slot, and up to five 16:9 extras. The Giving Tuesday squares and stories are not 16:9, so they are not GoFundMe extras. The square social graphics (`photo-wordmark`, `type-only`, `action-photo` from `square`, named `JHO_GoFundMe_Square_<id>_2160x2160.png`) are for members to post on Instagram and Facebook feeds and WhatsApp. They are 1:1, so not GoFundMe extras either.
9. **Archive the old campaign (A025)** before launch, then **update the donate page (A026)**: Hugo `content/en/donate.md` and the
   live Squarespace donate page (`jho-squarespace`, Not Linked page, Code block). Confirm both show the new link.
10. **Launch (A027-A029):** Instagram, Facebook and X posts, the Mailchimp launch email, then the amplify email. Giving
    Tuesday push (A012): posts and email. All of them link to the public `/f/` URL.
11. **Mid-season (A030) and end of season (A031):** the update and the thank-you and results report. These are annual
    items in `jho-concert-cycle/annual.json`, with due dates from the season anchors.

The annual due dates for each item are in `jho-concert-cycle/annual.json`: anchors `launch` (Jul 1), `givingTuesday`,
`midSeason`, `seasonEnd`, with a day offset per item. The campaign file does not hold due dates.

## Never does

- Never calls GoFundMe, Squarespace, Asana or Mailchimp, and never logs in to any of them. Creating and editing the GoFundMe
  campaign, the cover and the extras, and the donate page are manual steps for a person.
- Never publishes the `/manage/` (organizer dashboard) link anywhere. The campaign file refuses it, and `make-giving.mjs` refuses
  it as the QR target. The cover graphics carry no link at all.
- Never renders a real run with an unconfirmed photo (`photo.confirmed: false`). `--allow-unconfirmed-photo` exists only for
  when the user has confirmed the photo out of band.
- Never writes to Drive without `--execute`. A dry run makes one read-only listing of the season parent, and nothing else.
  Never replaces an existing Drive file (the upload uses replace off). Never uploads to a folder that is not a child of the season parent.
- Never reads a campaign file from outside the repo, and never follows a symlink for the campaign file, a rendered PNG, or the photo.
- Never creates a Drive folder. A missing folder is a stop: ask the user.
- Never puts a QR code, a URL or a statistic on a GoFundMe image.
- Never writes an action or church photo into the repo: `--photos` must be outside it.
- Never commits the rendered `pr/` outputs (gitignored), and never commits a photo the user has not cleared for the repo.
- Never adds "Free Admission", a raised-so-far figure, or a "why" claim that the user did not supply.

## Verification

- Schema and copy: `node --test .claude/skills/jho-gofundme-campaign/campaign.test.mjs` (the example equals the defaults; the
  Giving Tuesday date is computed; the public link refuses `/manage/`; a 2027-2028 run shows its own season, with no 2026 text).
- Square QR: each PNG is decoded with macOS Vision (`decode-qr.swift`) by make-campaign, through the render's verify hook, before it is moved. The decode is also one line per PNG: `swift .claude/skills/jho-gofundme-campaign/decode-qr.swift <png>`.
- Driver and upload: `node --test .claude/skills/jho-gofundme-campaign/make-campaign.test.mjs .claude/skills/jho-gofundme-campaign/upload-drive.test.mjs`.
  Injected renderers and file checks, so nothing renders and nothing is sent.
- Generators: the byte-for-byte check of the 2026-2027 output. The Giving Tuesday PNGs and the cover720 PNGs from a `--data` run were
  compared with the approved files in `pr/20261201_GivingTuesday/`, and the hashes matched.
- The whole skill suite: `node --test .claude/skills/*/*.test.mjs`.

## Files

| File | Role |
|---|---|
| `campaign.mjs` | Schema, validation, the public-link rule, `copyFor` (the text the graphics show), `DEFAULT_COPY` |
| `campaign.2026-2027.json` | The checked-in example and the defaults |
| `make-campaign.mjs` | The driver: validate, dry run, render cover720, square and Giving Tuesday into one staging folder, publish only after every QR decode passes; print the checklist |
| `gate.mjs` | The shared gates (no import of the driver, so no cycle): `decodeQrPng` (`/usr/bin/swift`, macOS only, exit codes 0/3/1/2 mapped to distinct messages), `qrVerifyProblems`, `qrVerifyBytes`, `campaignPhotoProblems`, `photoConfirmProblems`, `readRegularFileNoFollow`, `printable` |
| `upload-drive.mjs` | Drive upload of the finalized set (QR decode of the bytes sent, photo confirmation gate, loud skip report), dry run unless `--execute` |
| `decode-qr.swift` | macOS Vision QR read. Exit 0 read, 3 no QR found, 1 Vision error, 2 usage or unreadable image |
| `campaign.test.mjs`, `gate.test.mjs`, `make-campaign.test.mjs`, `upload-drive.test.mjs` | Tests (no network, no render; the decode is injected) |
| `../jho-instagram/make-giving.mjs`, `../jho-instagram/make-gofundme-cover.mjs` | The generators, with `--data` |
| `../jho-concert-cycle/annual.json` | Annual items A012 and A020-A031, with the season anchors |
