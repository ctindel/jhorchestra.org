---
name: jho-interest-form
description: Set up the Jackson Heights Orchestra concert-cycle interest Google Form for a new concert. By default it CLONES the most recent interest form (Drive files.copy straight into the concert's folder, so the copy keeps its settings and bound personnel script), patches the copy's text through the Forms API, and creates a NEW empty response sheet for the concert. --from-scratch builds a form from the built-in spec instead. Dry run by default; --create writes. Prints a post-create checklist (link the sheet, check the personnel@ script, one test response, Settings). Use when the user asks for the interest form, RSVP form or cycle poll for a concert.
---

# jho-interest-form

Sets up `<MM.DD.YYYY> JHO Concert Interest Form` (the Drive name) for one concert from its `cycle.json` (contract: `pr/<YYYYMMDD>_Concert/cycle.json`). Each concert gets its own form and its own new response sheet, both in the concert's folder.

```bash
cd "$(git rev-parse --show-toplevel)"
# 1. Dry run (default): reads the source form, resolves the folder, prints the changes and the checklist. Writes nothing.
node .claude/skills/jho-interest-form/make-form.mjs --data pr/20270711_Concert/cycle.json
# 2. Only after the user has read and approved the plan:
node .claude/skills/jho-interest-form/make-form.mjs --data pr/20270711_Concert/cycle.json --create
# 3. By hand, per the checklist the create run prints (the API cannot do these):
#    link the new sheet (form > Responses > Link to Sheets > Select existing spreadsheet), check the personnel@ script, one test response, Settings.
```

Flags: `--source <formId>` (the form to clone; overrides cycle.json), `--from-scratch` (build from the spec, no clone; mutually exclusive with `--source`), `--collect-email yes|no`, `--instrument-required` (both modes), `--extra-cycles-question`, `--accept-warnings`, `--out <dir>` (default: the folder holding cycle.json). `--base` is now `--source`. `--data` must be under `pr/` (or this skill's `fixtures/`). All output (plan, state, values file, which hold URLs) is confined to `<repo>/pr/**` by realpath, never written through a symlink, and written with mode 0600.

## Where the source form comes from

`cycle.json` `interestForm.sourceFormId`, or `--source`. **Never guessed.** If neither is given, the run stops (exit 1) and asks: find the most recent interest form, put its id in `cycle.json`, and re-run. The source is read (GET) in every mode and is never written to.

## How it works (clone, the default)

1. Resolves the concert folder with `jho-drive/drive.mjs findConcertFolder(iso)`. Missing or ambiguous: **stop (exit 2) and ask the user**. Never another concert's folder. The folder is never created here.
2. Reads the source form, and plans the text patch against it (the same planning as before: title, description, rehearsal options, availability question, save-the-dates, season label). The copy will be patched with the same changes.
3. Lists the concert folder once, and My Drive root for the Drive name. A file already named as the form's Drive name, the form title, or the sheet name, or a form with the Drive name left in My Drive root, refuses the run (exit 1).
4. `--create`:
   1. State file `interest-form-state.json` is written next to the plan, status `creating`, before the first write.
   2. **files.copy** (one call, `name` = the Drive name, `parents` = `[concert folder]`), so the copy is born in the folder and never in My Drive. The copy keeps the source's settings and any script or add-on bound to it. The copy id is validated.
   3. **Linked-sheet check.** The copy is read (GET). If its `linkedSheetId` is set, the run stops with exit 3 and a loud warning, and the copy is not patched. If that link is the source's old sheet, the warning says so: responses would still reach the old sheet and its personnel script would still run. Do not use the copy; unlink it or delete it by hand.
   4. `forms.batchUpdate` on the **copy**: the text patch, built against the copy's own item ids. Then GET and compare with the plan: title, Drive name, description, email setting, every question and option. A mismatch stops the run before the sheet.
   5. `forms.setPublishSettings`, only if the copy is not already published and accepting responses.
   6. A **new, empty response sheet** (`files.create`, spreadsheet mime type) named `<form title> (Responses)`, in the concert folder. It is always created, never the old one. The Sheets API is not used.
   7. The values file (`interest-form-announcement-values.json`, mode 0600) is written only now. It has the copy's edit URL, its responder URL (validated as a `docs.google.com/forms/` link), the new sheet's id and URL, the deadline, the subject, the intro, the program, and the checklist. The state file is then marked `complete`.
5. Prints the **post-create checklist**:
   1. **Link the response sheet.** Form > Responses > Link to Sheets > Select existing spreadsheet > the new sheet. This replaces any old link.
   2. **Script / add-on.** Confirm the personnel@jhorchestra.org response-notification script is present on the new form, its installable trigger is installed, its authorization is granted, and it points at the new sheet. Installable triggers and add-on authorization often do NOT carry over to a copy: open the form once, authorize, and check.
   3. **One test response.** Submit one response, confirm the notification arrives at personnel@jhorchestra.org, then delete that test response from Responses.
   4. **Settings.** Check the confirmation message and the one-response limit. A copy keeps the source's values; compare them with the source.

## How it works (`--from-scratch`)

The same steps with the form built from the spec: `forms.create` (title and document name only), a move into the concert folder (the form starts in My Drive), `batchUpdate` with the description, the email setting and every question, GET and compare, publish, then the same new sheet, values file and checklist. Settings the API cannot set (confirmation message, response limit) get Google's defaults. The spec file is the only source of wording in this mode.

## Exit codes and state

Exit 0 ok. Exit 1: blockers, unaccepted warnings, a missing source id, a refusal, a state file from an earlier run, or an error before any write. Exit 2: concert folder missing or ambiguous. Exit 3: **a write may have happened**, and a later step failed, was refused, or did not verify. The output names what may exist (copy or form id, edit URL, folder, sheet) and what to do by hand.

The state file `interest-form-state.json` records the status, the source, the form id, the sheet id, the steps done, and the step that failed. While it exists, `--create` refuses and says how to clear it: check Drive, fix or delete the leftovers, then delete or move the state file.

Every Google call has a 30 s timeout. A call with no answer, or a 2xx answer that is not JSON, is reported as "the write may have succeeded, check Drive before re-running". Token text in an API error is redacted. A copy or create request is never retried.

## Intake checklist (ask the user; put answers in cycle.json)

- The source: `interestForm.sourceFormId` (the most recent interest form). Ask if you do not know it.
- Concert date, time, doors/call time (`iso`, `time`, `doors`). Call time comes from `doors`.
- Standard or summer cycle (`variant`; a Sunday concert with no variant is treated as summer). Summer cycles have no dress rehearsal: the dress option and the "Dress Rehearsal &" wording are dropped. A standard cycle without a dress is a blocker.
- Rehearsal dates confirmed, skipped ones marked `skipped: true`, one `dress`, sectionals marked (`rehearsals[]`).
- Repertoire lines: per work `composer`, `work`; for the form line also `instrumentation`, optionally `formTitle`, `formComposer`, and `soloist` (name from `soloists`). Extra lines: `interestForm.programExtras[]`.
- Venue: `venue.name`, and `interestForm.venueText` for the full line with city/zip.
- Conductor and soloist line: `conductor`, `soloists`; or write `interestForm.intro` yourself.
- Reply deadline and send date (`interestForm.deadlineIso`, `sendIso`). Default send is about 119 days before the concert, deadline 7 days after the send. `cycle.json` values (written by jho-concert-cycle) win; defaults are flagged as warnings. One reminder goes 6 days after the send (email-drafts uses `reminderIso`).
- Roster ETA (`interestForm.rosterEta`, e.g. `in late September`). Required: no default.
- Save-the-dates (`interestForm.saveTheDates[]`, full lines). The season label is computed; concerts in June or July point at the next season.
- Collect email? Instrument question required? Extra "which cycles next season" question (only when asked)?

## Defaults (pending the leadership group call: FLAG THESE)

In `FORM_CONFIG` at the top of `make-form.mjs`: collect email = yes, instrument question optional, extra question off, sectionals labelled like any rehearsal, send/deadline/reminder offsets. For a clone, the email setting is changed to the default (yes) only when the source differs, and the plan's CHANGES list shows it; `--collect-email no` keeps the source off. The plan output restates the defaults.

## What it never does

- Never writes to the source form. Never submits a response, sends email, or touches sheet data.
- Never uses a source id that was not given (cycle.json or `--source`).
- Never leaves a copy linked to a sheet: a linked copy stops the run (exit 3).
- Never writes in a dry run: every Drive and Forms call in a dry run goes through a guard that refuses non-GET requests. Never retries a POST. Never creates the concert folder.
- Never prints or stores a token.
- Never guesses missing text: a missing required value becomes a `[[MISSING: ...]]` marker plus a blocker, and `--create` refuses.
- Never hands out a form link before the form is published, and never writes the values file before the new sheet exists.

## Verification

- `node --test .claude/skills/jho-interest-form/*.test.mjs .claude/skills/jho-drive/*.test.mjs` (or the full `node --test .claude/skills/*/*.test.mjs`).
- The fake Google validates every request shape and mask (a bad mask is a 400), and does not echo the plan back. Tests assert: the source is never patched; `files.copy` is called exactly once, with the concert folder as the parent, in clone mode; there is no copy in `--from-scratch` mode; a new sheet is always created; a linked copy stops the run; the checklist is printed.
- Golden test: the Dec 9 2026 form, cloned for the Dec 9 cycle, changes only the save-the-dates block (the season label is fixed to "2026-27").

## Files

- `make-form.mjs`: the clone planner (`planClone`, restored from the original clone code), the from-scratch planner (`planFromScratch`), and the CLI. `make-form.test.mjs`: the node:test suite with injected fakes.
- `reference/interest-form.spec.json`: the question set and fixed text for `--from-scratch`.
- `reference/FORMS_SPEC.md`: research on the past forms, the API limits, and the decision record.
- `fixtures/base-form.2026-12-09.json`: the Dec 9 2026 form dump, used as the test source. `fixtures/cycle.2026-12-09.json`: sample cycle.json.
- Drive helpers in `../jho-drive/drive.mjs`: `copyFile`, `moveFile`, `createSpreadsheet`, `listNamed`, `assertId`, `plain`, `redact`, `isNoAnswer`, `REQUEST_TIMEOUT_MS`, `FORMS_SCOPE`, and the scope allow-list (drive, forms.body; no new scopes).
