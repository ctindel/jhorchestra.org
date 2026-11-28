---
name: jho-email-drafts
description: Generate the rough-draft Word (.docx) emails for a Jackson Heights Orchestra concert cycle from its cycle.json - interest form and reminder, roster + sheet music, one rehearsal order per rehearsal (sectionals variant), dress + concert details, run of show, post-concert thank-you, social amplify, General Info doc. Pre-filled where data exists, yellow-highlighted blanks for the conductor to fill. Optional upload to the concert's Drive folder. Never sends email.
---

# jho-email-drafts

Writes one `.docx` per conductor email into `pr/<YYYYMMDD>_Concert/emails/` (gitignored). The conductor (Alex Wen,
or Wenqi Li for the July pops concert) opens the draft, fills in the highlighted blanks and **sends it
themselves**. The skill never sends, never creates a Gmail draft, and never touches the mailing lists.

```bash
cd "$(git rev-parse --show-toplevel)"
node .claude/skills/jho-email-drafts/make-drafts.mjs --data pr/<YYYYMMDD>_Concert/cycle.json \
  [--out <dir>] [--only <id,..>] [--upload] [--replace] [--dry-run]
```

Dependency-free: the .docx writer is a small OOXML + zip writer on `node:zlib` (no npm packages, no pandoc, no
python-docx). Needs Node 20+. LibreOffice is only used by hand to eyeball a draft (see Verification).

## Intake checklist (ask the user before running; do not guess)

1. **Who conducts and who sends?** Default Alex Wen for Dec/Mar/May and Wenqi Li for July. Confirm every cycle, then
   set `conductor` and `sender` in cycle.json. The sender decides the voice, signature, and the `ALEX/WENQI FILLS IN` labels.
2. **Concert date, time, venue.** `iso`, `time`, `venue.name`, `venue.address`; `venue.mapsUrl` if there is a maps link.
3. **Parking.** Ask explicitly: does the venue have parking? Set `venue.parking` true/false. Parking lines are added only
   when true; if it is unset the run warns and adds none.
4. **Rehearsals.** The full list in `rehearsals` (ISO date, `kind` regular|sectionals|dress, `skipped`, `note`). Confirm
   holiday skips and which rehearsal is sectionals (or `rehearsal.sectionalsIndex`, 1-based over non-skipped rehearsals, used
   only when none is marked). Also `rehearsal.weekday`, `rehearsal.time` (the start; every agenda time, hours and doors
   time derive from it, and a null time gives visible blanks, never a silent default), and `rehearsal.location` (e.g. TRCS).
   **Summer/pops (`variant: "summer"`, a Sunday concert, or no dress entry): there is no dress rehearsal.** The concert-details
   email and run of show drop the dress parts and send dates come from the real last rehearsal.
5. **Repertoire and soloists** (`repertoire[]`, `soloists[]`).
6. **Links, if they exist yet** (`links.*`): sheet music folder, General Info doc, interest form, Facebook / Instagram / X
   posts (Chad supplies these after the social-posts skill runs), poster in Drive, post-concert survey, attendance form.
   Anything missing becomes a visible blank, never a dead link.
7. **Interest-form dates** (`interestForm.sendIso`, `deadlineIso`, `saveTheDates[]`). Defaults: send = concert - 119 days,
   deadline = send + 8.
8. Optional: `coordinators[]` (role, name, instrument, email, phone) if a section-coordinator block should appear in the
   rehearsal order (it is omitted by default, as in the March and May 2026 emails; phone numbers are never baked in),
   `recruitmentNeeds`, `lcNames` (signature list, default Alice, Chad & Wenqi), `ownersOverride`.
9. Is the one-off **donation drive** email wanted? It is generated only with `--only E-DONATION-DRIVE`.

## Email types

| id | what | sender | send by | prior example |
|---|---|---|---|---|
| `E-INTEREST` | interest form announcement | sender | concert - 119 days | yes (Dec 2025 draft; sent Mar/May/Dec 2026) |
| `E-INTEREST-REMINDER` | reminder | sender | announcement + 6 days | **NEW** (sent reminders exist, no draft) |
| `E-GENERAL-INFO-REMINDERS` | text of the per-cycle General Info Google Doc | LC | before the roster email | yes |
| `E-ROSTER-SHEETMUSIC` | roster + sheet music | sender | first rehearsal - 14 days | yes |
| `E-REHEARSAL-ORDER-<iso>` | one per rehearsal not skipped and not the dress rehearsal; sectionals variant by `kind` | sender | the Saturday before the rehearsal | yes (**NEW** for July) |
| `E-DRESS-CONCERT-ORDER` | dress rehearsal order + concert details + social-amplify block | sender | the Saturday before concert week | yes |
| `E-RUN-OF-SHOW` | leadership-only run of show | LC | before the dress rehearsal | yes |
| `E-AMPLIFY` | standalone social-amplify email | Chad | when the posts are live | sent emails only |
| `E-THANKYOU` | post-concert thank-you with survey link | sender | concert + 1 day | **NEW** |
| `E-DONATION-DRIVE` | one-off fundraising announcement | sender | one-off | yes; only with `--only` |

`--only` takes ids or base types: `--only E-REHEARSAL-ORDER` (all) or `--only E-REHEARSAL-ORDER-2026-10-13` (one).
The dress rehearsal gets the dress email, not a rehearsal order, and a skipped date gets nothing. The first rehearsal
order repeats the sheet-music reminder. The order after a skipped week gets `(NO rehearsal on M/D!)` in its subject.
No MailChimp drafts: those templates already exist.

File names follow the Drive convention `YYYY.MM.DD <initials> send-<MM.DD> <description>.docx` (initials only on the roster
and amplify drafts, as in the history; the first date is the send date, `send-` the event it is for), e.g.
`2026.10.10 send-10.13 JHO rehearsal order email.docx`.

## What each document contains

Top to bottom: a grey "rough draft, not sent" banner; the title; **NEW – no prior example** where it applies; an **AUTHOR
CHECKLIST** (auto-built from the blanks actually in the body, plus review notes); the header block (TO, CC, BCC if any,
Subject, Send by, From); a rule; the body. Blanks are `[[ALEX FILLS IN: ...]]` (bold on yellow highlight; `WENQI`,
`CHAD` or `LC` as appropriate). An unknown header value (subject, recipient) is a highlighted blank too, and is in the checklist. Real hyperlinks wherever the URL is known.

Fixed historical errors (pinned by tests): the hard-coded "TRCS security" doors line (now only when `rehearsal.location`
is TRCS, otherwise "Doors open at <location> at 6:30pm" or a blank), `/2025` dates in a 2026 run of show (the year comes
from the concert), "BRHAMS", "TCRS", the duplicated 10/21 drafts, wrong file names, "upcomiing". Victoria Yam does not
appear anywhere (sender, signature, cc, run-of-show tasks, absence boilerplate).

Run-of-show and other role names come from `.claude/skills/jho-concert-cycle/owners.json` (`roles.<role>.name`) when it
exists, with `cycle.json ownersOverride` on top; otherwise the constants in `templates/_config.json` are used (the run
prints which source it used).

## Templates (self-contained)

`templates/<ID>.json` is one file per email type with `{{placeholders}}`; `_snippets.json` holds shared boilerplate
(recruitment paragraph, LC prioritization note, ushers, jho-social blurb, footer); `_config.json` holds the
organizational addresses, LC names, role fallbacks and timing defaults. The language is documented at the top of
`emails.mjs`. Edit wording in the JSON; no code change is needed. Source drafts and sent emails are named in each
template's `source` field. `sample.cycle.2026-12-09.json` is a worked cycle file (also the test fixture).

## Upload to Drive (`--upload`)

Uses `.claude/skills/jho-drive/drive.mjs`. The concert folder is found with `findConcertFolder(iso)` under the season
parent, never guessed. **A missing or ambiguous folder stops the upload (exit 1) and nothing is created: tell the
user and ask.** The local files are still written. A same-named file is skipped (reported, exit 1) unless `--replace`
(updates it in place; Drive keeps the old version). A dry run that would skip also exits 1. The folder is listed once per run. Drafts upload as `.docx` (MIME
`application/vnd.openxmlformats-officedocument.wordprocessingml.document`), not converted to Google Docs. The
Drive client's `uploadFile` accepts `.docx` as well as `.png`/`.pdf`; nothing else.

Upload only after the user has seen the drafts. Do not upload while testing.

## What it never does

- Never sends email, creates Gmail drafts, or touches a mailing list.
- Never uploads without `--upload`; never writes to Drive in `--dry-run`.
- Never writes outside `<repo>/pr/` (`--out` must resolve under it, no `..`, not inside `design-system/`; anything else is refused), and never writes through a symlink.
- Never makes a link from anything but an http(s) or mailto URL; text from cycle.json is escaped so a title or name can never become markup, a link or a blank marker.
- Never invents a link, phone number, or recipient: unknown means a visible blank.
- Never names Victoria Yam or reproduces her tasks.

## Dry run first

`--dry-run` writes nothing, locally or in Drive, and prints the list (id, send-by date, blank count, NEW flag, file name).
With `--upload` it also looks up the Drive folder (read-only) and reports `would-upload` / `would-skip-exists` /
`would-replace`. Run it, show the user the list, then run for real.

## Verification

```bash
node --test .claude/skills/jho-email-drafts/*.test.mjs .claude/skills/jho-drive/*.test.mjs .claude/skills/jho-concert-poster/*.test.mjs
```

The tests cover every email type, parking true/false, Alex vs Wenqi, rehearsal counts and the sectionals variant, the
Saturday-before date math, no "VY"/"Victoria"/"BRHAMS", package validity (zip magic, CRCs, `[Content_Types].xml`,
well-formed parts, hyperlink relationships), upload dry-run making no POST, and uploads targeting the resolved folder.

To eyeball a draft: `soffice --headless --convert-to pdf --outdir <scratch> "<file>.docx"` then render a page to PNG
(`pdftoppm -r 70 -png`). Spot-check: yellow blanks visible, links blue, checklist matches the blanks, no stale venue or year.

Never ask the conductor to trust the skill's text: the rehearsal order times, closing lines and every highlighted blank are theirs.
