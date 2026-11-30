---
name: jho-concert-cycle
description: From one concert DATE, infer the whole Jackson Heights Orchestra concert cycle (rehearsal calendar, every task, subtask, owner, due date and a real dependency chain), let the user correct it, then create the concert's Asana project (JHO YYYY.MM.DD Concert) and call the email-drafts, interest-form, poster, Instagram, social-posts, program-notes and website skills. Dry run by default. Use when asked to plan, set up or create the Asana project/timeline for a concert.
---

# jho-concert-cycle

The user gives a concert date. This skill proposes the cycle, the user corrects it, and only after explicit approval is
anything created in Asana. Everything before that writes local files only (`pr/<YYYYMMDD>_Concert/`, gitignored).

Files (all in this folder):

| File | Purpose |
|---|---|
| `template.json` | Per-cycle task template: stable ids, group, `{placeholder}` titles, role, anchor + offset, `when` conditions, `blockedBy` edges, notes, skill hints |
| `annual.json` | Annual / next-cycle items. Listed in the plan, NEVER created in the concert project |
| `owners.json` | role -> person, NAMES ONLY (no emails). Every default is `default:true, pendingGroupDecision:true`. Gitignored `owners.local.json` `{ "Name": "email" }` is read by `create-asana.mjs` at dry-run/`--create` time only; it never enters `cycle-plan.json` |
| `safe.mjs` | Path confinement, symlink-safe writes, plan hash |
| `propose-calendar.mjs` | Rehearsal-date proposal (pure functions + CLI) |
| `plan.mjs` | Expands the template into `cycle-plan.json` + `cycle-plan.md`; writes the `cycle.json` skeleton |
| `create-asana.mjs` | Dry run (GET only) or `--create` the Asana project |
| `reference/` | Runtime copies: `TEMPLATE_SPEC.md`, `CYCLE_DATA_CONTRACT.md`, `ASANA_SUMMARY.md`, `history.json` |

Tests: `node --test .claude/skills/jho-concert-cycle/*.test.mjs` (no network).

## 1. Intake checklist (ask; never guess)

1. **Concert date**, weekday (check it against the date; a mismatch stops the run), time, doors.
2. **Who conducts and who writes and sends the conductor emails.** Assume Alex Wen for Dec/Mar/May and Wenqi Li for the
   July pops, but CONFIRM. Also confirm the coordinator (default Wenqi Li).
3. **Venue and parking**: name, address, explicit parking yes/no, whether it is a new venue (`venue.isNew` adds a tour
   task). Also ask when the venue needs the insurance certificate (see section 6).
4. **Soloists / guest artists**: name, instrument, paid or not (`paid:false` drops the W-9 task). No soloists means all
   soloist tasks are omitted, so ask explicitly.
5. **Repertoire status**: final with LC sign-off, or still open.
6. **Rehearsal calendar**: show the proposal table; get corrections including sectionals and holiday or one-off skips.
7. **Owner overrides** (`ownersOverride` in cycle.json) if any role should not use the default.
8. Variant: `standard` (Wednesday concert, dress, sectionals, program book) or `summer` (Sunday pops: 2 rehearsals, no
   dress, no sectionals, no program book, outdoor/indoor tasks). Inferred from the weekday; confirm.

## 2. Flow

```
cycle.json  ->  propose-calendar  ->  user corrections  ->  plan.mjs  ->  user reviews cycle-plan.md
            ->  (optional) sibling skills  ->  plan.mjs --confirm  ->  create-asana.mjs (dry run)  ->  user approves  ->  --create
```

1. `node .claude/skills/jho-concert-cycle/plan.mjs --data pr/<YYYYMMDD>_Concert/cycle.json --iso <date>` creates the
   skeleton when missing (conductor, sender and variant marked `_unconfirmed`) and exits 2. Fill it with the intake answers.
   The Drive concert folder id is resolved with `jho-drive` `findConcertFolder(iso)`; never guess it. A missing folder
   means stop and ask.
2. `node .claude/skills/jho-concert-cycle/propose-calendar.mjs --iso <date>` prints the proposal. Correct with
   `--skip <iso,..>`, `--add <iso:regular|sectionals|dress,..>`, `--keep <iso,..>` (override an auto-skip),
   `--first-rehearsal <iso>`, `--sectionals-index n`, `--corrections file.json`. Skipping a week extends the cycle so there
   are still 8 rehearsals (the Dec 2025 pattern). Paste the final list into `cycle.json` (`--json` gives the shape).
3. `plan.mjs --data <cycle.json>` writes `cycle-plan.md` and `cycle-plan.json` next to it (or `--out dir`). The user reads
   the md: calendar, owner defaults, unassigned list, poster chain, OVERDUE list, annual items, tasks by group.
4. Optional, each only when asked (all take `cycle.json`):
   - `jho-email-drafts`: `node .claude/skills/jho-email-drafts/make-drafts.mjs --data <cycle.json> [--upload]`. Drafts only; never sends.
   - `jho-interest-form`: `node .claude/skills/jho-interest-form/make-form.mjs --data <cycle.json>` (dry run; `--create` clones the most recent interest form into the concert folder, patches the copy, and creates its own new empty response sheet. The source id is `interestForm.sourceFormId` in cycle.json: ask the user if it is missing. `--from-scratch` builds from the spec instead).
     Say that the response sheet must be linked by hand in the Forms UI (Responses > Link to Sheets), and that the form's confirmation message and response limits must be checked in Settings.
   - `jho-concert-poster`, `jho-instagram`, `jho-social-posts`, `jho-program-notes`, `jho-squarespace-concert`
     (website upload and the program archive). These need the poster blockers in section 6 satisfied first.
5. The user approves the exact plan, then `plan.mjs --data <cycle.json> --confirm` records it (needs an existing
   `cycle-plan.json`; refused while `cycle.json` `_unconfirmed` or the plan's "Unknown" list is non-empty unless
   `--allow-unconfirmed`, which prints what is left; refused if `cycle.json` changed since the plan). It stores
   `confirmed.sha256` = sha256 of the plan without the `confirmed` field. Only the user decides this.
6. `node .claude/skills/jho-concert-cycle/create-asana.mjs --plan <cycle-plan.json> --pat-file <path outside the repo>`
   is the dry run (GET only). `--pat-file` is a file outside the repo, mode 600, for example `~/.config/jho-asana/pat`.
   `--create` makes the project. It recomputes the hash (a plan edited after confirm is refused; the first 8 hex chars
   are printed, `--confirm-sha <hex>` can pin them), refuses dependency-order violations (recomputed, not trusted)
   unless `--allow-violations`, and refuses tasks with no resolvable assignee unless `--allow-unassigned N`, where N
   must be EXACTLY the number of unassigned tasks the dry run listed (any other N is refused; a task with no owner
   name, such as T088v, counts). It also refuses name-only matches unless `--allow-name-match`. The dry run prints each
   assignee as the Asana user it resolves to (display name and email) and labels name-only matches.

`plan.mjs` also WRITES the computed `interestForm.sendIso` (default concert - 119 days) and `deadlineIso` (send + 7 days)
and `variant` into `cycle.json` when empty, so `jho-interest-form` and this skill read the same values. Values already
set are never overwritten.

`plan.mjs`, `--data`, `--out` and `--plan` are confined to `<repo>/pr/**` (symlinks resolved); outputs never follow a
symlink; the only directory it creates is `pr/<YYYYMMDD>_Concert` (a typo is an error, not a new folder).

`cycle.rehearsal.sectionalsIndex` (1-based) marks the sectionals rehearsal only when no rehearsal already has kind
`sectionals`; set it to `null` for none. Variant `summer` (Sunday pops) emits only `regular` rehearsals: no `dress`, no
`sectionals`. Consumers (e.g. the interest-form skill) must treat "no dress" as valid when `variant` is `summer`.

## 3. What it never does

- Never creates anything in Asana without `--create` AND a confirmed plan; never run `--create` while building or testing.
- Never sends email (drafts only), never posts to social media, never signs or sends anything for a person.
- Never prints, stores or commits the Asana PAT. It is read from a file the user names: single-line token only, mode 600 (group/other bits refused), realpath outside the repo. Errors never contain it.
- Never silently reorders dependencies: a blocker due after its task is flagged as a violation.
- Never puts annual items in the concert project. Never uses custom fields (free plan, HTTP 402).
- Never assigns tasks to the former personnel coordinator; there is no such owner. Nothing is signed or cc'd for them.
- Victoria Yam is the strings coordinator only (`stringsPersonnel`, Nov 29 2026 minutes). She is not on the leadership committee: she may own strings-personnel tasks, never an LC signature or cc.

## 4. Owners (`owners.json`)

role -> person, all defaults pending the leadership group decision (flagged `default`, `pendingGroupDecision`, and shown
as "(default)" in the plan). Override per concert via `ownersOverride` in cycle.json.

Source: the Nov 29 2026 leadership minutes ('Leadership Moving Forward'). Summary of the defaults:

| Role | Default owner | Notes |
|---|---|---|
| conductor, sender | Alex Wen (Wenqi Li for July pops) | unchanged |
| assistantConductor, coordinator | Wenqi Li | unchanged |
| musicLibrarian | Libby (every variant, summer pops included) | leadership decision 2026-11-29 overrides the minutes' "Wenqi - Library" |
| programBook | Libby (`alsoAssists` Vivi) | one Asana assignee |
| programNotes | Libby | leadership decision 2026-11-29 (was Melissa, assumed from the minutes); creates program notes (T100, T101); T102 is the conductor sending them |
| copyEditor | Vivi | external, unassigned |
| venue | Wenqi Li (`alsoAssists` Alex Wen) | rehearsal and concert venue |
| insuranceLiaison | Chad Tindel | certificate of insurance only: T084a, T084, A005 |
| website | David de la Nuez | Website, Tech; also the Spanish translation note; Super Admin in the Cloudflare org |
| stringsPersonnel | Victoria Yam | strings coordinator only; NOT on the leadership committee: no LC signature or cc |
| windsPersonnel | Wenqi Li | brass and winds gaps (T044) and part assignments (T046) |
| percussionKeysPersonnel | Alice Petre | percussion and keyboard gaps (T044b) |
| posterPrint | Wenqi Li | prints the posters (T121pr) |
| design | Chad Tindel | undecided: minutes ask "Posters David or Libby?" |
| social | Alice Petre | undecided: minutes ask "Social Media David?" |
| payments, mailchimp, amplify, system | Chad Tindel | unchanged (payments = Treasurer) |
| jhbgLiaison | Chad Tindel | annual JHBG / representative re-connections |
| fundraising, grantWriter, donorLiaison, volunteerCoordinator | Wenqi Li | leadership decision 2026-11-29: unassigned jobs go to Wenqi; reassign when a fundraising/grant/donor/volunteer lead is named |
| lc | Leadership Committee | group role, created unassigned |
| bowings | Susan | external, created unassigned |

Every default is flagged `default` and `pendingGroupDecision`. The only tasks left unassigned are those owned by the
group and external roles (lc, bowings, copyEditor). A role with `name: null` still works (its tasks are created
UNASSIGNED and listed under "Needs an owner"; create-asana needs `--allow-unassigned N` with N equal to that count),
but no role carries a null name today: the reference concert (Dec 9 2026) has 5 unassigned tasks (T014, T108, T112 lc;
T021 bowings; T111 copyEditor) and none under "Needs an owner".

**Emails and Asana matching.** The plan has no emails. create-asana matches each owner to a workspace user by the email
in the gitignored `owners.local.json` (`{ "Name": "email" }`) when present, otherwise by exact name. Name-only matches
are labelled in the dry run and refused by `--create` unless `--allow-name-match`. Names with no workspace match yet
(as of Nov 29 2026: Libby, David de la Nuez and Victoria Yam; their Asana accounts are unverified, and Libby now owns all library and program-notes tasks as well as the program book) show "owner name has no workspace match yet" in the dry run and are created UNASSIGNED. For each of
them, add the Asana email to `owners.local.json`. Do not commit that file, and do not put emails in owners.json or
cycle.json (cycle.json `ownersOverride` with an email is refused). `system` owns the "Draft doc ready" tasks: the draft
is produced by the skill, that person triggers it.

Email tasks come in pairs: "Draft doc ready" (system) then "{sender} fills in details and sends".

## 5. OVERDUE handling

Tasks whose due date is before today are flagged OVERDUE in the md and counted in the summary (a concert 11 days away
makes most early tasks overdue). The plan keeps the dates (it does not shift them). Decide per task with the user: do late,
compress, or drop. Edit `template.json` offsets or the plan before `--confirm`.

## 6. Dependencies the user requires

- **Poster** is blocked by: venue contracted (insurance certificate request -> sent -> contract signed -> venue info
  recorded), repertoire finalized with LC sign-off, and (only with soloists) guest soloist confirmed and contracted plus headshot/bio.
- Blocked by the poster: website upload, IG graphics, graphics distribution, social post drafts (then posting, then the
  amplify email), QNS calendar, and the first MailChimp send.
- MailChimp: three checkable to-dos, templates already exist, NO drafting task: original (blocked by the poster),
  1 week before the concert (blocked by the original), the morning of the concert (blocked by the week-before one).
- Equipment overnight (T089, venue role): asks the venue whether equipment can stay between dress and performance. Due 21
  days before the dress rehearsal, waits for the venue contract, and the run-of-show draft (T068) waits for it. Dress-only:
  skipped for the summer variant.
- Insurance certificate: default blocks signing the venue contract. Some venues only need it before the concert: ask,
  then edit the due date and remove the edge (those tasks are flagged venue-dependent).
- Program archive: after the final program PDFs exist, add the program to the event page using the WEB PDF
  (reading order, 5.5x8.5), never the print/imposed PDF, as `<YYYYMMDD>_JHO_Program.pdf`, via `jho-squarespace-concert`.
  The printer task depends on the PRINT PDF.
- Amplify email: a block with links to the live posts in the concert program-order email, plus a standalone send after
  the posts are live.
- All dates are defaults and editable.

## 7. Annual tasks live elsewhere

ASCAP, Artistic Director contract, TRCS permits for the season, summer permits, YTD expenses, season repertoire, and
next-cycle project/repertoire/interest-form/timeline tasks are in `annual.json`. Squarespace billing: A010 (replacement
card, one-time, undated) precedes A032 (card check, payments role, due 31 days before renewal), which blocks A011 (annual
bill, due on the renewal date, website role). `annual.json` entries may carry optional `notes` and `blockedBy` (annual ids);
the plan shows them but does not schedule them. The plan lists them as "belongs in
`<season>` Programming". Do not create them in the concert project.

GoFundMe campaign items (A012, A020-A031) are the annual items with due dates. An item with `anchor` and `offset`
gets `due` = anchor date + offset days. The anchors are in `annual.json` `anchors`, for the season's start year:
`seasonStart` (Aug 1), `launch` (Jul 1), `givingTuesday` (computed, the Tuesday after Thanksgiving),
`squarespaceRenewal` (Sep 11, the Squarespace renewal; Sep 11 2027 is in season 2027-2028) and, in the
second year, `midSeason` (Feb 15) and `seasonEnd` (Jun 15). Edit an anchor's `md` or an item's `offset` to move a date.
Items without `anchor` keep their free-text `when` and have no due date. The plan marks a dated item `(PAST)` when
it is before today, and lists dependency-order violations among annual items (not reordered). The GoFundMe campaign
itself is created by hand; see `.claude/skills/jho-gofundme-campaign/`.

## 8. Asana creation details

Project `JHO YYYY.MM.DD Concert` in workspace 1206293605468062, one section "To do", one top-level task per group with
the template tasks as subtasks (assignee, due date, notes with template id and blockers), then
`POST /tasks/{gid}/addDependencies` per task. Refuses if a project with that name exists unless `--into-existing <gid>`, and
that project's name must equal the derived name. Existing subtasks are matched by `Template id: <key>` in their notes (never
by title); only missing tasks and missing dependencies are added, so a failed run can be resumed. `asana-created.json`
(gid map of all tasks, gitignored) is rewritten after every phase and every error names the project gid. Retries: GET and
idempotent PUT/addDependencies on 429/5xx; POST only on 429; Retry-After clamped to 60 s; pagination capped at 200 pages
and a repeated offset is an error; fetch uses `redirect: 'error'`. The plan is validated before any request (dates, keys,
lengths, task cap 400, known acyclic dependencies, no duplicate titles). Assignees are matched by email when
`owners.local.json` supplies one, else by exact name.

Unverified against the live API (never run live from this skill): cross-parent dependencies between subtasks, and the
default section a new project starts with (the code renames a lone "Untitled section" to "To do", else creates it).
Check these on the first real run and report back.

## 9. Verification

- `node --test .claude/skills/jho-concert-cycle/*.test.mjs` passes (calendar vs history, expansion for a soloist, no-soloist
  and Wenqi July concert, acyclic and ordered dependencies, the poster chain, MailChimp, no former-coordinator owner,
  overdue flags, dry run uses only GET, `--create` call order with fakes, PAT never in output).
- `propose-calendar.mjs` reproduces Mar 18 2026 and May 20 2026 exactly; Dec 10 2025 needs one user skip (10/14).
- Read `cycle-plan.md`: zero dependency-order violations, owners as expected, unknown list empty or understood.
- Before the first `--create`: run the dry run and read the printed assignees and structure.
