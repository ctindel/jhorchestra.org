---
name: jho-interest-form
description: Build the Jackson Heights Orchestra concert-cycle interest Google Form for a new concert from scratch. Creates a new form with the Forms API from a built-in spec, moves it into the concert's own Drive folder, publishes it, and creates an empty response sheet in that folder. Nothing is copied or patched from an earlier form. Dry run by default; --create writes. The response sheet must be linked by hand (Responses > Link to Sheets). Use when the user asks for the interest form, RSVP form or cycle poll for a concert.
---

# jho-interest-form

Builds `<MM.DD.YYYY> JHO Concert Interest Form` (the Drive name) for one concert from its `cycle.json` (contract: `pr/<YYYYMMDD>_Concert/cycle.json`). Each concert gets its own new form and its own new response sheet. No earlier form is cloned (no Drive `files.copy`) or patched.

```bash
cd "$(git rev-parse --show-toplevel)"
# 1. Dry run (default): resolves the folder, checks for same-named files, prints the form content, writes interest-form-plan.json. No writes.
node .claude/skills/jho-interest-form/make-form.mjs --data pr/20270711_Concert/cycle.json
# 2. Only after the user has read and approved the plan:
node .claude/skills/jho-interest-form/make-form.mjs --data pr/20270711_Concert/cycle.json --create
# 3. By hand, once (the API cannot do it): open the form > Responses > Link to Sheets > Select existing spreadsheet > the sheet named in the output.
```

Flags: `--collect-email yes|no`, `--instrument-required`, `--extra-cycles-question`, `--accept-warnings` (create despite warnings), `--out <dir>` (default: the folder holding cycle.json). `--base` was removed (it was the clone source) and is refused with an explanation. `--data` must be under `pr/` (or this skill's `fixtures/`). All output (plan, state, announcement values, which hold the form's and sheet's URLs) is confined to `<repo>/pr/**` by realpath, never written through a symlink, and written with mode 0600. Fixture data needs `--out pr/...`.

## How it works

1. Resolves the concert folder with `jho-drive/drive.mjs findConcertFolder(iso)`. Missing or ambiguous: **stop (exit 2) and ask the user**. Never another concert's folder. The folder is never created here.
2. Lists the concert folder once, and My Drive root for the form's Drive name. A file already named as the form's Drive name, the form title, or the sheet name (`<form title> (Responses)`) in the folder, or the Drive name in My Drive root (a form a failed move left behind), refuses the run (exit 1). Leftovers must be fixed or deleted by hand first.
3. Builds the form content from `reference/interest-form.spec.json` (questions, the fixed paragraphs) and the cycle: dates, venue, program, rehearsal options from `cycle.rehearsals` (skipped rehearsals left out, the dress labelled), availability question, save-the-dates.
4. `--create`. Each step runs once; nothing is retried:
   1. A state file, `interest-form-state.json`, is written next to the plan with status `creating`, before the first write.
   2. `forms.create` with `info.title` and `info.documentTitle` (POST, scope `forms.body`). The form starts in My Drive. Its id is validated; the state file is updated with it.
   3. Drive `files.update` with `addParents` (the concert folder) and `removeParents` (every other parent), `fields=id,parents`. The form must end with exactly that one parent, or the run stops with "moved, but parents are [..]".
   4. `forms.batchUpdate`: `updateFormInfo` (description), `updateSettings` (emailCollectionType), then one `createItem` per question, in order.
   5. `forms.get`, compared with the plan: title, Drive name (`documentTitle`), description, email setting, and every question and option. A mismatch stops the run before the sheet.
   6. `forms.setPublishSettings` (POST, scope `forms.body`), only when the form is not already published and accepting responses. Then `forms.get` again; the run stops unless both flags are true.
   7. Drive `files.create`: an empty spreadsheet (`application/vnd.google-apps.spreadsheet`) named `<form title> (Responses)`, in the concert folder. The response must carry a valid id and that one parent. The Sheets API is not used.
   8. The announcement values file (`interest-form-announcement-values.json`) is written only now, after publish and the sheet: it carries the form edit URL, responder URL (validated as a `docs.google.com/forms/` link), sheet id and URL, deadline, subject, intro, program lines, roster ETA, save-the-dates. The state file is then marked `complete`.
5. Writes `interest-form-plan.json` (always) for review.

Order note: the form is moved into the concert folder before its content is written, so a failed batch leaves a same-named form where the duplicate guard can see it (not in My Drive root).

State file: while `interest-form-state.json` exists in the concert's output folder, `--create` refuses (exit 1) and prints how to clear it. It records status, form id, sheet id and the steps done. Check the form and sheet in Drive, fix or delete what is wrong, then delete or move the state file.

Exit codes: 0 ok; 1 blockers, unaccepted warnings, a refusal, a state file from an earlier run, or an error before any write; 2 concert folder missing or ambiguous; 3 **a write may have happened** and a later step failed or did not verify. The output then says what may exist now (form id, edit URL, folder, sheet) and what to do by hand.

Every Google call has a 30 s timeout. A call with no answer, or a 2xx answer that is not JSON, is reported as "the write may have succeeded, check Drive before re-running". Token text in an API error is redacted.

## Intake checklist (ask the user; put answers in cycle.json)

- Concert date, time, doors/call time (`iso`, `time`, `doors`). Call time comes from `doors`.
- Standard or summer cycle (`variant`; a Sunday concert with no variant is treated as summer). Summer cycles have no dress rehearsal: the dress option and the "Dress Rehearsal &" wording are dropped. A standard cycle without a dress is a blocker.
- Rehearsal dates confirmed, skipped ones marked `skipped: true`, one `dress`, sectionals marked (`rehearsals[]`).
- Repertoire lines: per work `composer`, `work`; for the form line also `instrumentation` (e.g. `2.2.2.2 - 4.2.0.0 - Timp - Str`), optionally `formTitle`, `formComposer`, and `soloist` (name from `soloists`). Extra lines: `interestForm.programExtras[]`.
- Venue: `venue.name`, and `interestForm.venueText` for the full line with city/zip (otherwise name + address only, flagged).
- Conductor and soloist line: `conductor`, `soloists`; or write `interestForm.intro` yourself.
- Reply deadline and send date (`interestForm.deadlineIso`, `sendIso`). Default send is about 119 days before the concert, deadline 7 days after the send (7-8 observed). `cycle.json` values (`sendIso`, `deadlineIso`, written by jho-concert-cycle) win; defaults apply only when empty and are flagged as warnings. One reminder goes 6 days after the send (email-drafts uses `reminderIso`).
- Roster ETA (`interestForm.rosterEta`, e.g. `in late September`). Required: no default.
- Save-the-dates (`interestForm.saveTheDates[]`, full lines with weekday, date, time, rehearsal start). The season label ("rest of this 2026-27 season") is computed; concerts in June or July point at the next season.
- Rehearsal-space text if it is not the standard TRCS paragraph (`interestForm.rehearsalSpaceText`).
- Collect email? Instrument question required? Extra "which cycles next season" question (only when asked)?

## Defaults (pending the leadership group call: FLAG THESE)

Set in `FORM_CONFIG` at the top of `make-form.mjs`: collect email = yes (as the Dec 9 2026 form), instrument question optional, extra "next cycles" question off, sectionals labelled like any rehearsal (`sectionalsSuffix`), send/deadline/reminder offsets. Wording (questions, hardship clause, dress note, rehearsal-space text, LC note) is in the spec file. The plan output restates the defaults.

## The spec file

`reference/interest-form.spec.json` holds the question set and the fixed paragraphs, taken from the Dec 9 2026 form. Edit wording there. `{name}` placeholders are filled from the cycle (an unknown name is an error). `$rehearsals` and `$saveTheDates` mark where the generated option lists go. The fixed text carries no concert-specific string (a test checks this). A season label in the built text that is not this concert's season is a blocker, so a stale season cannot be shipped.

## What it never does

- Never copies a file (no `files.copy`), and never reads or edits an existing form or sheet. The spec file is the only source of wording.
- Never submits a response, sends email, or touches sheet data.
- Never writes in a dry run: every Drive and Forms call in a dry run goes through a guard that refuses non-GET requests (tests assert zero writes). Never retries a POST. Never creates the concert folder.
- Never prints or stores a token. Any token text echoed in an API error is redacted.
- Never guesses missing text: a missing required value becomes a `[[MISSING: ...]]` marker plus a blocker, and `--create` refuses.
- Never hands out a form link before the form is published, and never writes the values file before the sheet exists.

## After `--create`: manual steps

1. **MANUAL STEP (required): open the form > Responses > Link to Sheets > Select existing spreadsheet > the sheet named in the output.** The Forms API cannot link a response destination.
2. **Check Settings by hand.** The API cannot set the confirmation message, the one-response limit or edit-after-submit, so a new form has Google's defaults for them.
3. Open the responder URL once to check the page. Do not submit a test response.

## Verification

- `node --test .claude/skills/jho-interest-form/*.test.mjs .claude/skills/jho-drive/*.test.mjs` (or the full `node --test .claude/skills/*/*.test.mjs`).
- The fake Google validates every request shape and mask the way the Forms and Drive APIs would (a bad mask is a 400), and does not echo the plan back.
- Golden test: the Dec 9 2026 fixture rebuilds the Dec 9 form paragraph for paragraph and question for question. The only intended differences are this concert's save-the-dates block and the stale season label, now "2026-27" instead of "2025-26".
- Read the dry-run content with the user before `--create`.

## Files

- `make-form.mjs`: the builder and the CLI. `make-form.test.mjs`: node:test suite with injected fakes (no network, no credentials).
- `reference/interest-form.spec.json`: the built-in question set and fixed text.
- `reference/FORMS_SPEC.md`: research on the past forms (wording per concert, API limits, open questions).
- `fixtures/base-form.2026-12-09.json`: the Dec 9 2026 form dump, now only the golden reference for the tests. `fixtures/cycle.2026-12-09.json`: sample cycle.json.
- Drive helpers in `../jho-drive/drive.mjs`: `moveFile`, `createSpreadsheet`, `listNamed` (added for this skill), `assertId`, the full `plain` sanitizer, `redact`, `isNoAnswer`, `REQUEST_TIMEOUT_MS`, `FORMS_SCOPE`, and the scope allow-list (drive, forms.body; no new scopes).
