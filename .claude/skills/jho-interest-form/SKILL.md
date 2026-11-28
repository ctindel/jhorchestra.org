---
name: jho-interest-form
description: Set up the Jackson Heights Orchestra concert-cycle interest Google Form for a new concert. Clones the most recent interest form with Drive files.copy, files the copy in the concert's own Drive folder, and patches the text (title, description, rehearsal options, availability question, save-the-dates) through the Forms API. Dry run by default; --create copies. Use when the user asks for the interest form, RSVP form or cycle poll for a concert.
---

# jho-interest-form

Builds `<MM.DD.YYYY> JHO Concert Interest Form` for one concert from its `cycle.json` (contract: `pr/<YYYYMMDD>_Concert/cycle.json`).

```bash
cd "$(git rev-parse --show-toplevel)"
# 1. Dry run (default): reads the base form, resolves the folder, prints before/after, writes interest-form-plan.json
node .claude/skills/jho-interest-form/make-form.mjs --data pr/20270711_Concert/cycle.json [--base <formId>]
# 2. Only after the user has read and approved the plan:
node .claude/skills/jho-interest-form/make-form.mjs --data pr/20270711_Concert/cycle.json --create
```

Flags: `--base <formId>` (clone source), `--collect-email yes|no`, `--instrument-required`, `--extra-cycles-question`,
`--accept-warnings` (create despite warnings), `--out <dir>` (default: the folder holding cycle.json). `--data` must be under `pr/` (or this skill's `fixtures/`), and all output (plan, announcement values, which hold the form's URLs) is confined to `<repo>/pr/**` by realpath and never written through a symlink. Fixture data therefore needs `--out pr/...`.

## How it works

1. Resolves the concert folder with `jho-drive/drive.mjs findConcertFolder(iso)`. Missing or ambiguous folder: **stop (exit 2) and ask the user**. Never another concert's folder.
2. GETs the base form (Forms API, scope `forms.body`; `forms.body.readonly` is not delegated).
3. Builds the patched form and the `forms.batchUpdate` requests: `updateFormInfo` (title + description), `updateItem` for the rehearsal question (stem and options) and the availability question, `updateSettings` / instrument `required` only when they differ from the base, `createItem` for the optional cycles question.
4. Stale-string check: every date, season label, venue, composer, soloist and roster-ETA string of the BASE concert that is not also in the NEW concert's own text must be absent from the patched form. Any survivor is a blocker.
5. `--create`: Drive `files.copy` (base -> concert folder, new name) so confirmation message, one-response limit and edit-after-submit survive (the Forms API cannot read or set them), then GET the copy, rebuild the requests against the COPY's item ids, `batchUpdate` the copy, GET again and compare. The base form id is never written.
6. Writes `interest-form-plan.json` (always) and `interest-form-announcement-values.json` (create only: form edit and public URLs, deadline, subject, intro, program lines, roster ETA, save-the-dates) for the `jho-email-drafts` skill.

## Intake checklist (ask the user; put answers in cycle.json)

- Concert date, time, doors/call time (`iso`, `time`, `doors`). Call time comes from `doors`.
- Standard or summer cycle (`variant`; a Sunday concert with no variant is treated as summer). Summer cycles have no dress rehearsal: the dress option and the "Dress Rehearsal &" wording are dropped. A standard cycle without a dress is a blocker.
- Rehearsal dates confirmed, skipped ones marked `skipped: true`, one `dress`, sectionals marked (`rehearsals[]`).
- Repertoire lines: per work `composer`, `work`; for the form line also `instrumentation` (e.g. `2.2.2.2 - 4.2.0.0 - Timp - Str`), optionally `formTitle`, `formComposer`, and `soloist` (name from `soloists`). Extra lines: `interestForm.programExtras[]`.
- Venue: `venue.name`, and `interestForm.venueText` for the full line with city/zip (otherwise name + address only, flagged).
- Conductor and soloist line: `conductor`, `soloists`; or write `interestForm.intro` yourself.
- Reply deadline and send date (`interestForm.deadlineIso`, `sendIso`). Default send is about 119 days before the concert, deadline 7 days after the send (7-8 observed; `FORM_CONFIG.deadlineDays`). `cycle.json` values (`sendIso`, `deadlineIso`, written by jho-concert-cycle) win; defaults apply only when empty and are flagged as warnings. One reminder goes 6 days after the send (email-drafts uses `reminderIso`).
- Roster ETA (`interestForm.rosterEta`, e.g. `in late September`). Required: no default.
- Save-the-dates (`interestForm.saveTheDates[]`, full lines with weekday, date, time, rehearsal start). The season label ("rest of this 2026-27 season") is computed; concerts in June or July point at the next season.
- Rehearsal-space text if it is not the TRCS paragraph in the base (`interestForm.rehearsalSpaceText`).
- Collect email? Instrument question required? Extra "which cycles next season" question (only when asked)? Which base form?
- Use the freshest clean form as base. Default: the Dec 9 2026 form (`1SEInMOEGEaMIRqviFJPwkb-Ly3hwNlIG4Gq9cJqlksc`). Change the default in `FORM_CONFIG.baseFormId`.

Exit codes: 0 ok; 1 blockers, refusal or error; 2 concert folder missing/ambiguous; 3 the copy was made but patching failed (the output prints the copy's id and edit URL with `UNPATCHED: delete or fix by hand`; a re-run refuses on the same-name clash and points at that copy).

Stale-string check: strings of the base concert that survive in rewritten fields or question options are blockers; dates found only in inherited Note/hardship/rehearsal-space text are warnings. Times of day and weekdays count as strings.

## Defaults (single place: `FORM_CONFIG` at the top of make-form.mjs) - FLAG THESE

Pending the leadership group call: collect email = yes (as the Dec 9 2026 form), instrument optional, base = Dec 9 2026 form, dress option wording "required to play the concert" (copied from the base when it has one), sectionals labelled like any rehearsal (past forms never labelled them; set `sectionalsSuffix` to change), hardship clause included. The plan output restates the first three.

## What it never does

- Never submits a response, never sends email, never touches a response sheet or any form other than the base (read) and its own copy (write).
- Never writes without `--create`. Never creates the folder. Never prints or stores a token.
- Never guesses missing text: a missing required value becomes a `[[MISSING: ...]]` marker plus a blocker, and `--create` refuses.

## After `--create`: MANUAL STEP

The Forms API cannot create a linked response sheet. The output says: **MANUAL STEP: open the form > Responses > Link to Sheets** and gives the edit URL and the responder (public) URL. Also glance at Settings: the confirmation message and response limits are inherited from the base and cannot be read by API.

## Verification

- Dry run first; read every before/after with the user. `CHANGES` should show only this concert's strings.
- `node --test .claude/skills/jho-interest-form/*.test.mjs .claude/skills/jho-drive/*.test.mjs .claude/skills/jho-concert-poster/*.test.mjs`
- After create the CLI re-GETs the copy and compares title, description, email setting and rehearsal options with the plan (exit 1 on a mismatch). Then open the public URL once and check the page; do not submit a test response.

## Files

- `make-form.mjs`, `make-form.test.mjs`, `fixtures/` (Dec 9 2026 base form dump without respondent data, sample cycle.json).
- `reference/FORMS_SPEC.md`: research on every past interest form and survey (question text, option lists, per-concert strings).
- Drive helper additions in `../jho-drive/drive.mjs`: `scope` parameter on `mintAccessToken` (allow-list: drive, forms.body), `FORMS_SCOPE`, `copyFile`.
