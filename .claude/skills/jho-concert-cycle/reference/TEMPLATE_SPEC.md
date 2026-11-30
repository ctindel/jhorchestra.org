# JHO concert-cycle template spec (derived from Asana: Dec 10 2025, Mar 18 2026, May 20 2026, Jul 6 2025 + General + 2026-27 Programming)

Notation: T = concert date; D = dress rehearsal date (= T-1 for Wednesday concerts); R1 = first rehearsal; Rk = k-th rehearsal; Rs = sectionals rehearsal; F = interest-form deadline; T+n / T-n in days. Source offsets are Asana due_on minus concert date. "Evidence" cites project (Dec/Mar/May/Jul25) and task name.
Roles: [Nov 29 2026: the current owner map is owners.json; this legend is the pre-Nov 29 spec.] AD = Alex Wen (artistic director, conductor Dec/Mar/May); WL = Wenqi Li (asst conductor; conductor for July pops; owns program book, QNS calendar, ads); VY = Victoria Yam (personnel/rehearsal coordinator); COORD = configurable role (single config key `coordinator`, default Wenqi Li; USER DECISION: all former-VY non-email tasks go to Wenqi for now, likely to change) ;
SYSTEM = the draft-generation skill (Word-doc skeleton per email), triggered by CT or on schedule;
CT = Chad Tindel (<email>; venue contract, design/web, payments, W-9, QR codes); SM = social-media owner (Liz Ionescu "LIS" in Jul25 and Dec; Alice Petre "AP" in Mar and May, so Alice Petre is CURRENT; AP also helps acquire/upload sheet music); LC = leadership committee (<email> alias created 8/7/2025); Susan = bowings (paid; strings); Tish, Fred = paid personnel (Fred = principal timpanist/percussionist per Jul25 "Send Fred percussion instruments list"); Vivi = copy editor; Omar = TRCS rehearsal-space contact; JHBG = Jackson Heights Beautification Group (fiscal/presenting org; processes payments; newsletter contact Melissa Zavala).

---
## 1. CYCLE CALENDAR RULES

### 1.1 Rehearsal dates per concert (inferred from "rehearsal order" task names)
| Concert | Weekday T | Rehearsals (Tuesdays) | Dress | #reh incl. dress | R1 to D | Sectionals | Notes / exceptions |
|---|---|---|---|---|---|---|---|
| Dec 10 2025 (Wed) | Wed | 10/7, 10/21, 10/28, 11/4, 11/11, 11/18, 12/2 | Tue 12/9 | 8 | 9 wks (63d) | 11/4 = Rehearsal #4 | NO rehearsal 10/14 (no task; reason not in data) and NO 11/25 (Thanksgiving, "before T-day break"). VY absent 12/2 (Audrey subs, WL covers strings). |
| Mar 18 2026 (Wed) | Wed | 1/27, 2/3, 2/10, 2/17, 2/24, 3/3, 3/10 | Tue 3/17 | 8 | 7 wks (49d) | 2/17 = #4 | VY absent R1 1/27 (work travel). Task "Ask Omar about gym for 2/10 sectionals" is stale text; real sectionals 2/17 (2/10 order email says "sectionals on 2/17"; "reconfirm TRCS ... 2/17"). 2/24 task says "(sectionals?)". |
| May 20 2026 (Wed) | Wed | 3/31, 4/7, 4/14, 4/21, 4/28, 5/5, 5/12 | Tue 5/19 | 8 | 7 wks (49d) | UNCLEAR: 4/14 (#3, per Omar gym task + "4/14 (sectionals?)") vs 4/28 ("(sectionals?)") | Master-spreadsheet task literally asks "3rd or 4th rehearsal?" Gym task copy-pasted "2/10". |
| Jul 6 2025 (Sun, pops) | Sun | 6/24, 7/1 | none | 2 | 12d | none | 7/1 held at alternate AC space (6:30-10pm); concert is outdoors; no dress rehearsal. |
| Jul 5 2026 (Sun, pops; no project yet) | Sun | 6/23, 6/30 | none | 2 | 12d | none | from "permits for 6/23, 6/30" + "reh start 6/23". |

### 1.2 Formula (reproduces Mar and May exactly; Dec only with two flagged skips)
- D = T-1 (dress rehearsal day before concert; all 3 Wed concerts: Tue dress). Rehearsal weekday = Tuesday; concert = Wednesday.
- Rehearsals = D, then back every 7 days until 8 rehearsals incl. D, skipping holidays (extend earlier). R1 = D-49 (Mar, May).
- Dec check: back-filling 8 from 12/9 with only 11/25 skipped gives R1=10/14, but actual R1=10/7 and 10/14 was also absent. So Dec = 8 rehearsals over 9 weeks with 2 skips (11/25 Thanksgiving week; 10/14 unexplained, candidates: Sukkot/Shemini Atzeret eve, Columbus Day week). FLAG: ask the user for a holiday-skip list (Q3).
- Sectionals Rs = Rehearsal #4 (Dec, Mar). May ambiguous (#3 or #5). Default #4; allow override.
- July pops: R1 = T-12 (Tue), R2 = T-5 (Tue), concert Sunday. No D.

### 1.3 Communication cadence anchored to rehearsal dates (strong, consistent)
- Alex sends the weekly rehearsal-order email Saturday AM before the Tuesday rehearsal = Rk-3 (every Dec/Mar/May instance; "so players have extra time to practice").
- HISTORY: VY drafted it ~Rk-7 and sent to Alex (Dec: previous Tuesday; Mar/May Rk-6..-7). NEW (user decision): VY is no longer on LC; the skill auto-generates a Word-doc skeleton per email at Rk-7 (task T065[k], owner SYSTEM/CT trigger); Alex fills in week-specific details and sends Sat Rk-3 (T066[k]).
- Exception: rehearsal after a break (Dec 12/2): sent Sat 11/22 (before T-day break) plus a reminder Sat 11/29 (Rk-3).
- Heads-up about sectionals is put in the order email 1-2 rehearsals before Rs (Dec 10/21 reminder "look ahead for SECTIONALS on 11/4", VY: "Give them a heads up"; Mar 2/10 email "incl note about sectionals on 2/17").
- Sectionals rooms: ask Omar (TRCS) for gym + auditorium Rs-13; follow-up Rs-11 (Mar 2/4, 2/6 for 2/17; Dec ask only Rs-6).
- Reconfirm TRCS building security: before R1 at R1-8..-11 and again R1-4..-5 (Mar 1/16, 1/23 for 1/27; May 3/23, 3/26, 3/27 for 3/31) and before sectionals (Mar 2/6 for 2/17: Rs-11).
- Dress + concert program-order email: VY drafts T-12..-22 (Dec -17, Mar -22 then "sends Alex draft" -14, May -12), Alex finalizes and sends Fri T-5 / Sat T-4 AM at latest (Dec "Fri 12/5 or Sat 12/6 AM"; Mar 3/14; May 5/16).
- Post-concert thank-you: Alex T+1 (Dec, Mar, May); WL T+1 in July.

### 1.4 Which anchor fits which task group (observed spread, Dec/Mar/May)
| Group | Offsets vs T | Offsets vs R1 | Best anchor |
|---|---|---|---|
| Repertoire proposal to LC | -134, -139, -124 | -70, -?, -74 | T (T-130); LC sign-off T-119/-133/-119 -> T-120..-125 (Wed Exec call) |
| Venue first contact | -146, -96, -103 | | T (T-105); secured T-54/-44/-75 |
| Interest-form email (drop) | -119, -126, -89 (Jul25: ~-66) | -55, -76, -39 | T (T-119); form drop = LC sign-off + 0..16d; deadline = drop + 7d (Dec Wed 8/13 -> Wed 8/20; Mar Wed 11/12 -> Wed 11/19; May Fri 2/20 -> Fri 2/27) |
| Interest-form reminder | deadline -2/-2/-1 | | Deadline F |
| Paid-personnel contracting | = form drop | | F-7 (drop day) |
| Roster / listserv / gap work | F+1..+5 | R1-25 (gap fill), R1-14 (check-in) | F then R1 |
| Sheet music: acquire / upload raw | | -51 / -37 (Dec), -60 / -43 (Mar->May cycle), -32 (May) | R1 (upload R1-35) |
| Bowings (Susan) | | due R1-13..-16 | R1 (R1-16) |
| Part-assignment email | -78, -63, -57 (Jul25 -19) | -14, -13, -7 (Jul25 -7) | R1 (R1-14, min R1-7) |
| Rehearsal orders | | Rk-3 | Rk |
| Program notes / ads / copy edit / print | notes due T-24 (Mar, May), T-31..-38 Dec; draft T-12..-19; Vivi back T-7..-12; finalize Thu T-6 (all 3); printer Fri T-5; pickup Mon T-2; dress T-1 | | T (very consistent from T-6 on) |
| Flyer/IG design | -61, -23, -47 | | T (T-50) after venue secured |
| Social posts | create -44, -21, -47; push -23/-9, -7/-1, -20/-7/-1; final T+0 | | T |
| QNS calendar | -37, -21, -47 | | T (T-45) |
| W-9 | -6, -12, -12 (Jul25 -3) | | T (T-12) |
| Payments review / JHBG / follow-up | T+1 / T+5..+6 | | T |
| Sheet-music reimbursement | T+1 | | T |
| YTD expenses to LC | T+9 (Mar, May); Jul25 T+5 | | T |
| Ringer (paid) finalized | -25, -5, -20 (Jul25 -23) | | T (T-21) |
| Final call volunteers | | R1-4 (Dec), +43 (Mar, late), +10 (May), R1-11 (Jul25) | R1 (R1-7) |

Next-cycle project creation ("VY maps out next cycle Asana work"): Mar project 2/11 (T-35 -> for May), May project 4/17 (T-33 -> for summer); Dec project 12/28 (T+18). Default: previous concert -35d.

---
## 2. TASK TEMPLATE

OWNER CONFIG (single place, easy to change): `roles: { conductor: Alex Wen (July: Wenqi Li), coordinator: Wenqi Li, treasurer_design: Chad Tindel, social: Alice Petre, program_book: Wenqi Li, system: draft-generation skill (triggered by CT) }`. `COORD` below = `roles.coordinator`, i.e. every non-email task VY used to own (roster/Master Contacts, Google Group, Omar/TRCS permits and reconfirms, Susan bowings coordination, paid-personnel contracting/follow-ups, W-9 follow-ups, payment follow-ups, gap-filling, program-book roster proofing, LC sign-off recording, timeline/Asana mapping). USER DECISION: default Wenqi Li for now, likely to change. Email tasks: VY "drafts and sends to Alex" is replaced by `Skill-generated draft doc ... is ready` (SYSTEM) + `{conductor} fills in details and sends`. Evidence columns still say VY because they cite history.

Conventions: {T}=concert_date, {cycle}=short label e.g. "12/10", {conductor}, {reh}= rehearsal date, {venue}. "cond" = conditional. Owner defaults: role. Due format: anchor+offset; "(next Sat)" etc. "Evidence" is brief. Titles normalize duplicates/typos (typos listed in 2.9).

### 2.0 Cycle admin
| ID | Title | Owner | Due | Notes/evidence |
|---|---|---|---|---|
| T001 | Map out project timeline for {cycle} concert cycle (rehearsal dates, sectionals, deadlines; "master timing spreadsheet") | COORD | prev concert -35 (fallback T-98) | Dec/Mar/May "Map out project timeline"; Alex comment: "see 3.18.26 folder for new spreadsheet of timings" |
| T002 | {coordinator} maps out {cycle} concert cycle Asana work (create project from template) | COORD | T001 +0 | Mar "VY maps out 5/20 concert cycle Asana work" |

### 2.1 Repertoire (top-level owner Alex Wen)
| ID | Title | Owner | Due | Notes |
|---|---|---|---|---|
| T010 | Remind {conductor} to prepare {cycle} repertoire proposal (scenario plan A/B/C by venue; flag sheet-music $ costs) | COORD | T-135 | Dec 7/28 |
| T011 | {conductor} sends proposed {cycle} repertoire (+ any sheet-music costs) to LC | AD | T-130 | Dec 7/29; May 1/16 "to fit Trinity Astoria space"; Mar "determine any sheet music costs" |
| T012 | LC/Exec call: discuss and finalize {cycle} repertoire | AD + LC | T-126 (Wed) | Dec 8/5 LC call; May 1/21 Exec call |
| T013 | cond: {conductor} sends final revised repertoire to LC | AD | T-120 | Dec 8/12 only |
| T014 | LC reviews/signs off {cycle} repertoire (announce in interest form) | COORD / LC | T-119 | Dec 8/13; Mar 11/5; May "before form goes out" |
| T016 | Start to acquire {cycle} sheet music (imslp/purchase/rental; flag costs) | musicLibrarian (Libby, every variant; leadership decision 2026-11-29; was WL Dec, AD+AP Mar/May, AP summer) | R1-55 | Dec 8/17; May 1/30 |
| T017 | GAP: Scan sheet music that exists only in paper / clean-up scans | musicLibrarian (Libby) | R1-45 | not in history; proposed addition |
| T018 | Upload raw {cycle} parts to Google Drive "Music Library" folder; notify {coordinator} | musicLibrarian (Libby) + AD | R1-35 | Dec 8/31; Mar 12/15; May 2/27 |
| T019 | GAP: Share the Drive folder with all musicians (link access or roster Google Group) and test link | COORD/AD | R1-16 | history only says "link to sheet music" inside email; no sharing task |
| T020 | {coordinator} sends Susan link to raw string parts for bowings (state deadline) | COORD | R1-34 | Mar 12/16; May 2/27 |
| T021 | Susan completes string bowings and sends {coordinator} | Susan (tracked by COORD) | R1-16 | Mar 1/14; May 3/15; Dec 10/3 ("bowed" task lagged) |
| T022 | Upload bowed parts; notify {coordinator} (+ replace raw with bowed in Drive) | AD / COORD | R1-15 | Dec "Alex uploads completed bowings & notifies VY" |
| T023 | {conductor} sends {coordinator} full program percussion instrument list (tab in timing sheet) so {coordinator} can send it to principal percussionist | AD (WL Jul) | R1-7 | Dec 9/22 (R1-15), May 4/3 (R1+3), Jul25 6/30 |
| T024 | GAP: Principal percussionist (Fred) assigns aux percussion parts and confirms back to {coordinator} | COORD | R1+0 | only the "send list" half exists |

### 2.2 Personnel (top-level in history; owner VY)
| ID | Title | Owner | Due | Notes |
|---|---|---|---|---|
| T030 | Create {cycle} Concert Interest Form (Google Form; list dates, venue, repertoire) | COORD | T-133 | Dec 7/11 (earlier), Mar 11/4, May 2/4 |
| T031 | Create {cycle} Roster tab in Master Contacts spreadsheet | COORD | T-119 | Dec/Mar/May; Jul25 same |
| T032 | Skill-generated draft doc for interest-form email (E01) is ready, with form link (replaces {coordinator} drafting) | SYSTEM (CT trigger) | T-126 | Dec 8/6 (+ duplicate "Alex can expect..." merged); Mar 11/5 |
| T033 | {conductor} fills in details in draft doc (cc <email>) | AD | T-122 | Dec "CT works w/Alex to create AD+LC email account..." (done 8/7/2025, one-time) |
| T034 | {conductor} sends welcome-back / concert interest form email (deadline = drop+7d, Wed) | AD (WL Jul26) | T-119 | Dec 8/13; Mar 11/12; May 2/20 |
| T035 | {coordinator} writes Susan, Tish, Fred separately to contract them for {cycle} (Susan: extra stipend for bowings) | COORD | T-119 | all 4 projects |
| T036 | {conductor} reminder to members to fill out form by {F} | AD | F-1 | Dec 8/18; Mar 11/17; May 2/26 |
| T037 | {coordinator} follows up with paid personnel (Susan, Tish, Fred) who have not responded | COORD | F+0 | Dec F+1; Mar F+1; May F |
| T038 | {coordinator} writes individual follow-ups to missing String personnel (WL for Brass/WW) | COORD | F+0 | |
| T039 | {coordinator} sends updated roster to {conductor}/WL (identify gaps, start part mapping) | COORD | F+3 | Dec F+2; May F+5; Mar F+11 |
| T040 | {coordinator} creates Google Group (email listserv) for {cycle} roster | COORD | F+3 | Dec F+1; May F+5; Mar late; Jul25 "Gaggle" typo |
| T041 | cond: Add soloist / guest artist to roster | COORD | T-14 | Mar "Add Esther and Barbara to the 3/18 roster" |
| T042 | cond: Secure concertmaster (CM) or CM sub; check contacts | COORD | R1-33 | Dec "VY check in w/Ali Kang on filling in as CM" / "Check w/contacts for CM sub" |
| T043 | Follow up to fill String personnel gaps | VY (stringsPersonnel, Nov 29 2026: Victoria Yam, strings coordinator only; was COORD) | R1-25 | May 3/6; Dec 9/11; Mar 1/3 |
| T044 | WL follows up to fill Brass/WW gaps | WL (windsPersonnel, Nov 29 2026) | R1-25 | May 3/13 |
| T044b | Fill percussion and keyboard (harp/piano) personnel gaps | Alice Petre (percussionKeysPersonnel, Nov 29 2026; new task, same timing and blockers as T044) | R1-25 | new |
| T045 | {coordinator}/WL/{conductor} check-in on personnel gaps | COORD | R1-14 | Dec 9/21; Mar 1/13; May 3/23 |
| T046 | {conductor}/WL finalize brass & wind part assignments and send {coordinator} | WL (windsPersonnel, Nov 29 2026; Alex Dec/May) | R1-17 | Dec 9/23; Mar 1/11; May 3/22; Jul25 6/16 |
| T047 | Skill-generated draft doc for part-assignments email (final roster, Drive link with bowings, venue address) is ready | SYSTEM (CT trigger) | R1-15 | Dec 9/19; Mar 1/3; May 3/4; Jul25 6/4 |
| T048 | {conductor} fills in details and sends welcome-back / part assignments email | AD | R1-14 | Dec 9/23; Mar 1/14; May 3/24; Jul25 6/17. NOTE Dec has two duplicates (one by VY draft, plus two Alex tasks in Repertoire + Personnel) merged here |
| T049 | Final call for volunteer personnel (fill gaps) | COORD | R1-7 | Dec 10/3; Jul25 6/13; May 4/10 / Mar 3/11 late |
| T050 | Ringer (paid) personnel finalized | COORD | T-21 | Dec T-25; Mar T-5; May T-20; Jul25 T-23 |

### 2.3 Rehearsal Orders (top-level, no owner)
| ID | Title | Owner | Due | Notes |
|---|---|---|---|---|
| T060 | {conductor} shares Master rehearsal-order spreadsheet (week-by-week plan) + sectionals date with COORD and WL (feeds skill) | AD | R1-50 | Dec 9/12 (R1-25); Mar 11/14 (R1-64); May 2/6 (R1-52) |
| T061 | Ask Omar (TRCS) to reserve gym + auditorium for {Rs} sectionals | COORD | Rs-13 | Mar 2/4; May 4/15 (late) |
| T062 | Follow up w/ Omar on gym for sectionals | COORD | Rs-11 | Mar 2/6; May 4/17 |
| T063 | {coordinator} texts/calls Omar to reconfirm TRCS building security for {R1} (1st) | COORD | R1-10 | Mar 1/16; May 3/23 |
| T064 | {coordinator} texts/calls Omar to reconfirm building security for {R1} (2nd/final) | COORD | R1-4 | Mar 1/23; May 3/26, 3/27 |
| T065[k] | Skill-generated draft doc for {Rk} rehearsal-order email is ready; k=1..N-1 (k=1 is "initial") | SYSTEM (CT trigger) | Rk-7 | every project; family of N-1 tasks |
| T066[k] | {conductor} fills in week-specific details and sends {Rk} rehearsal order to {cycle} roster by Sat AM | AD | Rk-3 | family; Rs email = "sectionals rehearsal order" |
| T067 | cond: {conductor} sends reminder / heads-up (sectionals date, holiday break, {coordinator} absent) | AD | Rs-10 or break-3 | Dec 10/18 "heads up", 11/29 reminder |
| T068 | Skill-generated draft docs for {D} dress-rehearsal order, {T} concert program-order, LC run-of-show emails (+ thank-you) are ready | SYSTEM (CT trigger) | T-14 | Dec T-17; Mar T-14 (VY "sends Alex draft"); May T-12 |
| T069 | {conductor} fills in details and sends dress + concert program-order email to roster (Fri T-5 / Sat T-4 AM at latest) | AD | T-4 | Dec 12/5-6; Mar 3/14; May 5/16 |
| T070 | cond (summer outdoor): {coordinator} notifies roster whether play outdoors or indoors | COORD | T-1 | Jul25 7/5 |
| T071 | {conductor} sends post-concert thank-you email to roster (+ optional survey incl. fundraising questions); no template | AD (WL Jul) | T+1 | Dec/Mar/May/Jul25; May version adds "survey w/fundraising q's" |

### 2.4 Venue
| ID | Title | Owner | Due | Notes |
|---|---|---|---|---|
| T080r | Confirm with {venue} whether a reception follows the concert (if any) | WL (venue, Nov 29 2026) | FS-21 (same as T080) | new (Nov 29 2026) |
| T080 | WL (venue, Nov 29 2026) emails {venue_contact} at {venue} to start contract for {D} dress & {T} concert | CT | T-105 | Dec Cindy at Lexington T-146; Mar Our Lady Queen of Martyrs (Forest Hills) T-96; May Trinity Lutheran Astoria T-103 |
| T081 | cond (new venue): {conductor} tours {venue} to assess space & operational needs | AD | T-100 | Mar 12/16 |
| T082 | Confirm {cycle} performance-venue plan (needed to finalize repertoire; plan A/B/C) | CT / LC | T-132 | Dec 7/31 |
| T083 | Secure / contract dress + concert venue | WL (venue, Nov 29 2026) | T-60 | Dec T-54 ("ideally before 8/5 LC call" text is stale); Mar T-44; May T-75 |
| T084 | cond: Send Certificate of Insurance to venue | CT (insuranceLiaison, Nov 29 2026) | T-60 | General Tasks "Send Certificate of Insurance to TRCS" |
| T085 | GAP: Record venue address, parking, accessibility, load-in in concert data (feeds poster, social, program, emails); Nov 29 2026 adds parking access, time in/out, storage and tear-down times to these notes | WL (venue) | T-61 | not in history; skills require verified address/parking |
| T086 | Notify Omar (TRCS) about releasing {D} dress & {T} concert dates | COORD | T-21 | Dec T-26; Mar T-19; May T-21 |
| T087 | cond (outdoor): Tour backup indoor space; weather call with JHBG/Javier | COORD/LC/JHBG | T-10 / T-1 | Jul25 Mazda dealership tour, "Check w/JHBG & Javier if JHO moves indoors" |
| T088 | GAP: Day-of venue logistics (stands/chairs, ushers, load-in/out, stage layout) | CT/LC | T-3 | not in history. Nov 29 2026: blocked by T088v |
| T088v | Recruit and confirm door volunteers (ushers/greeters, door donations table) | volunteerCoordinator (Wenqi Li by default) | T-14 | new (Nov 29 2026) |
| T088c | Arrange set-up and tear-down crew for the concert (and dress, when there is one) | volunteerCoordinator (Wenqi Li by default) | T-14 | new (Nov 29 2026) |
| T089 | Confirm with the venue whether we can leave equipment in place overnight and all day between the dress rehearsal and the performance (storage, security/access, any fee) | CT (venue role) | D-21 (dress only) | GAP: proposed addition. Dress-only: summer pops has no dress, so skipped there (no load-in variant). Feeds the run-of-show draft T068 |

### 2.5 Program Book (owner WL in all 3; none in July)
| ID | Title | Owner | Due | Notes |
|---|---|---|---|---|
| T100 | Write the {cycle} program notes (get input from {conductor}) by Sunday {PN} | Libby (programNotes, leadership decision 2026-11-29) | T-47 | Dec T-54; Mar T-47; May T-45 |
| T101 | Check the program notes are written; remind {conductor} to send them by Sunday {PN} (completion check; gates T102) | Libby (programNotes, leadership decision 2026-11-29) | T-33 | Dec T-45; Mar T-33; May T-31 |
| T102 | {conductor} sends the program notes Libby wrote to the program-book owner (Sun); blocked by T100 and T101 | AD | T-24 | Mar 2/22; May 4/26; Dec name says 11/2 (T-38) but due 11/9 (T-31): mismatch |
| T103 | Solicit local JH/Queens businesses & JHO musicians for ad sponsorship (ad-sale template in GDrive) | WL | T-42 | Dec T-38; Mar T-40; May T-45 |
| T104 | Follow up with ad prospects (check payments with CT) | WL | T-28 | -28/-26/-31 |
| T105 | Final call to ad prospects | WL | T-21 | -21/-19/-24 |
| T106 | Confirm ad donations received by JHBG & ad images finalized | WL/CT | T-19 | -19/-17/-24 |
| T107 | GAP: Collect soloist / composer bio + headshot for program (explicit task) | WL / COORD | T-45 | history: "soloist bio if any" only inside compile task |
| T108 | GAP: Review program notes content (LC) | LC | T-21 | not in history (copy edit by Vivi only) |
| T109 | Compile ads, soloist/composer bio, program notes -> 1st draft; send to Vivi cc LC | WL | T-15 | Dec T-17; Mar T-12; May T-19 |
| T110 | {coordinator} proofs personnel roster in draft | COORD | T-14 | mentioned inside T109 text only |
| T111 | Vivi copy-edits draft, returns to WL/LC | Vivi | T-9 | Dec T-10; Mar T-7; May T-12 |
| T112 | LC finalizes program book (Thu) | WL/LC | T-6 | all three |
| T113 | Prep print layout (fold-and-staple imposed PDF + web PDF; skill jho-program-notes) | WL / CT | T-6 | history merges into send-to-printer ("laid out in print format"); skill is new |
| T114 | WL sends Triboro Printing (Astoria) final program (150 copies) for pickup Mon T-2 | WL | T-5 | all three |
| T115 | WL picks up booklets from Triboro Printing | WL | T-2 | |
| T116 | WL brings program books to {D} dress rehearsal | WL | T-1 | |
| T117 | GAP: Post web PDF of program on website after concert | David de la Nuez (website, Nov 29 2026) | T+3 | proposed (skill produces it) |

### 2.6 Promotional Flyer and IG Square (group name in Asana)
| ID | Title | Owner | Due | Notes |
|---|---|---|---|---|
| T120 | Collect soloist/composer headshot + bio (if any) | WL (COORD in Mar) | T-60 | Dec T-68; Mar T-24 (late); May T-54 |
| T121 | Design flyer/poster + IG square (color / B&W for both) incl. location (skills jho-concert-poster, jho-instagram) | CT (design; undecided: "Posters David or Libby?") | T-50 | Dec T-61; Mar T-23 (venue late); May T-47 |
| T121pr | Print concert posters (color print poster from jho-concert-poster) | Wenqi Li (posterPrint, Nov 29 2026) | T-21 | new |
| T122 | Post graphic on JHO website w/ concert location (skill jho-squarespace-concert) | David de la Nuez (website, Nov 29 2026; was CT) | T-50 | Dec "Post graphic on JHO website"; Jul25 "Post on JHO website" |
| T123 | Email B&W IG square to Melissa Zavala for next JHBG Connections newsletter | CT | T-49 | all 4 (note: newsletter deadline unknown) |
| T124 | GAP: Send final poster/graphics (PNG/PDF) to everyone who needs them: JHBG, venue, soloist/composer, SM, {conductor}, TRCS | CT | T-49 | not in history |
| T126 | Create social posts on all channels (FB, IG, X) and post first announcement (skill jho-social-posts; draft only, human posts) | SM | T-47 | Dec Liz T-44; Mar Alice T-21; May Alice T-47. NOTE Dec/Jul25 also have CT task "Update graphic w/ location & post on Facebook, Twitter/X, IG" = duplicate; merged |
| T127 | GAP: Email orchestra members links to social posts so they can like/share/amplify | AD or COORD (SM drafts) | T-45 | not in history |
| T128 | Post event on QNS calendar (events.qns.com/add-your-event) | WL | T-45 | Dec T-37; Mar T-21; May T-47. Task NOTES contain stale 2024 St. Mark's text (see 2.9) |
| T129 | Engage social audiences (FB/IG/X) to promote {T} concert | SM | T-35 | |
| T130 | Push posts again #1 | SM | T-21 | Dec T-23; May T-20 |
| T131 | Push posts again #2 | SM | T-7 | Mar T-7; May T-7; Dec T-9 |
| T132 | Push posts again #3 | SM | T-1 | Mar, May T-1 |
| T133 | Final promotional push on socials (FB, IG, X) | SM | T+0 | Mar, May, Jul25; Dec text says "7/6" (typo) |
| T134 | GAP: Second amplify email to orchestra (week-of reminder to share) | AD or COORD | T-7 | proposed |

### 2.7 Fundraising/Donations
| ID | Title | Owner | Due | Notes |
|---|---|---|---|---|
| T140a | Plan door donations: QR printouts and donation signage for the door (extends T140) | fundraising (Wenqi Li by default) | T-7 | new (Nov 29 2026) |
| T140 | Bring JHO QR-code printouts for door-usher donation check-in (Jul: clip QR on music stands) | CT (WL in Mar) | T+0 | Dec "Donation Codes" group; Mar/May "Fundraising/Donations" |

### 2.8 Legal, Payments & Reimbursements (Dec has Legal and Payments split; Mar/May merged: use merged)
| ID | Title | Owner | Due | Notes |
|---|---|---|---|---|
| T150 | Send W-9 form to all known paid personnel ahead of time (cc CT); check mailing addresses current | COORD (CT Dec, Jul25) | T-12 | Dec T-6; Mar/May T-12; Jul25 T-3 |
| T151 | GAP: Collect W-9 (and payment details) from paid soloist/guest artist | COORD/CT | T-12 | not in history; "soloist" appears only for headshots/bios |
| T152 | CT & COORD review personnel payments; CT sends to JHBG with any reimbursements | CT | T+1 | |
| T153 | {coordinator} follows up with CT on JHBG payments to paid personnel | COORD | T+6 | Dec T+6; Mar T+5; May T+6 |
| T154 | cond: Reimburse {name} ${amount} for sheet music (attach receipt) | CT | T+1 | placeholder "INSERT NAME $XX.XX" never filled; attachments=1 |
| T155 | CT updates & sends {conductor}/LC link to YTD expenses so Exec can review | CT | T+9 | Mar, May; Jul25 "before 7/15 call" T+5; Dec "before 7/15 call" |

### 2.9 Annual / season-level tasks (NOT per cycle; live in "JHO General Tasks" or a season project)
| ID | Title | Owner | Due | Evidence |
|---|---|---|---|---|
| A001 | ASCAP renewal due 10/1 | WL | 9/15 each year | duplicated in Dec (9/26), Mar (9/18), May (9/4) and General "ASCAP Membership Renewal" |
| A002 | Revise/sign AD contract (LC edits, CT sends PDF, deadline to sign) | LC/CT/AD | Jul 17 -> Oct 5 | Dec only (Legal) |
| A003 | Confirm TRCS rehearsal permits for season (was {coordinator} texting Omar; repeated 8/4, 8/13, 8/21, 10/16) | COORD | Aug (fall) / Jun-Jul (next season) | Dec; Mar 7/7; May 6/4 |
| A004 | Confirm TRCS permits for summer rehearsals (6/23, 6/30) | COORD | T_summer_R1-55, -48, -40 | Mar project (4/29, 5/6, 5/14) |
| A005 | Certificate of insurance to TRCS | CT (insuranceLiaison, Nov 29 2026) | annual | General (done) |
| A006 | Plan season repertoire (anchor pieces, Dec program by end of May); LC sign-off | AD/WL/LC | Apr-May | May project; "2026-2027 Programming" project |
| A007 | Fundraising (Samuels Foundation; Fundraiser at the Q) | CT | n/a | General |
| A008 | Venue search (Louis Armstrong MS, Renaissance Charter) | | n/a | General |
| A010 | Get the replacement debit card (card on file has expired) and update the Squarespace billing details | David de la Nuez (website role, Nov 29 2026) | now, one-time (first year) | Proposed addition (user request). One-time: no one-time flag in annual.json, so noted in notes. Must precede A011 |
| A011 | Pay the annual Squarespace bill | David de la Nuez (website role, Nov 29 2026) | annual; Sep 11 renewal (`squarespaceRenewal` anchor, offset 0; $348/yr read 2026-11-29) | Proposed addition (user request). Blocked by A010 and A032 |
| A032 | Squarespace: one month before renewal, confirm the card on file is valid | Chad Tindel (payments role; Asana task held by Chad) | `squarespaceRenewal` -31 (Aug 11) | Proposed addition (Nov 29 2026, user request). Blocks A011. Id A032 is the next after A031; A016-A019 are unused gaps |
| A012 | Giving Tuesday campaign (graphics via jho-instagram make-giving, GoFundMe post, social posts, email) | fundraising (Wenqi Li by default) | Giving Tuesday (computed, Dec 1 2026), offset 0; blockedBy A022 | new (Nov 29 2026); updated in the GoFundMe pass (anchor, blockedBy, notes); not duplicated |
| A020 | Decide the campaign goal, story and timeline (LC sign-off) | fundraising (Wenqi Li by default) | launch -30 (about Jun 1) | GoFundMe pass |
| A021 | Create the new GoFundMe campaign for the season (manual in the GoFundMe UI) | JHBG liaison (Chad Tindel) | launch -16 (about Jun 15); after A020 | GoFundMe pass. Record the slug and public URL in campaign.<season>.json |
| A022 | Generate the GoFundMe graphics: cover720, extras, Instagram squares and stories (jho-gofundme-campaign) | design (Chad Tindel) | launch -14 (about Jun 17); after A021 | GoFundMe pass |
| A023 | Upload the cover (cover720 photo-wordmark) and the extra photos to GoFundMe | design (Chad Tindel) | launch -10 (about Jun 21); after A022 | GoFundMe pass. Extras are 16:9 only |
| A024 | Upload the finished set to the Drive GoFundMe folder | design (Chad Tindel) | launch -10 (about Jun 21); after A022 | GoFundMe pass. Dry-run default upload script |
| A025 | Archive last year's GoFundMe campaign (close or leave open) before the new one launches | fundraising (Wenqi Li by default) | launch -3 (about Jun 28) | GoFundMe pass |
| A026 | Update the donate page (Hugo donate.md and the Squarespace donate page) to the new campaign | website (David de la Nuez) | launch 0 (Jul 1); after A021 and A025 | GoFundMe pass |
| A027 | Announce the launch on Instagram, Facebook and X | social (Alice Petre) | launch 0 (Jul 1); after A023 and A026 | GoFundMe pass |
| A028 | Announce the launch by Mailchimp email | mailchimp (Chad Tindel) | launch 0 (Jul 1); after A026 | GoFundMe pass |
| A029 | Orchestra amplify email after the launch posts are live | amplify (Chad Tindel) | launch +1 (Jul 2); after A027 | GoFundMe pass |
| A030 | Mid-season update on the GoFundMe campaign | fundraising (Wenqi Li by default) | midSeason (Feb 15 of the second year); after A026 | GoFundMe pass |
| A031 | End-of-season thank-you and results report | fundraising (Wenqi Li by default) | seasonEnd (Jun 15 of the second year); after A030 | GoFundMe pass |
| A013 | Grant writing: identify and apply for grants | grantWriter (Wenqi Li by default) | ongoing | new (Nov 29 2026) |
| A014 | Donor list and donor liaison: maintain donor list, thank donors | donorLiaison (Wenqi Li by default) | ongoing | new (Nov 29 2026) |
| A015 | JHBG / representative re-connections | Chad Tindel (jhbgLiaison) | ongoing | new (Nov 29 2026) |

### 2.10 Typos / stale text found (normalize in template)
- Dec "Final promotions on socials about 7/6 concert" -> {T}. Dec Promo also copies "7/6".
- Dec "ALEX sends 10/21 rehearsal order ... by Sat. 10/1" -> 10/18.
- Dec "VY creates 12/2 ... by Sat. 11/22" fine; "reminder Sat 11/29" fine.
- Dec program notes name says "Sun 11/2" but due 11/9 (T-31); task owner for "Ask Alex to create program notes" is WL.
- Dec "CT checks w/Leslie on AD payment schedule..." assigned to VY (mismatch). Dec "VY notifies Omar..." assigned to CT.
- Mar "Alex sends reminder ... by Wed. 11/1" -> 11/19; Mar "VY follows up w/paid personnel ... about the 12/10 cycle" -> 3/18 cycle; Mar "notifies Omar ... 3/19 concert" -> 3/18; Mar "Alex sends ... 5/20" cycle tasks live inside.
- May "Follow up w/Omar ... 2/10 sectionals" -> 4/14; May "Alex sends proposed draft ... by Thurs. 4/20" (4/20 is Monday); "Alex sends proposed draft ... Sun 4/19" duplicate with a 4/30 due date; "WL works w/Alice..." and "AP uploads ..." duplicates for the same 7/5 sheet music; interest-form "drops Thurs 2/19" vs task Fri 2/20; "Map out 12/9 cycle timeline" assigned to Alex (VY elsewhere).
- All 4 QNS tasks carry notes naming "Wednesday, March 13, 2024 at St. Mark's Episcopal Church" (copy-paste from 2024).
- Jul25 "Create Gaggle" -> Google Group; Jul25 "Send 7/6 roster the concert program order email w.\/dress code" fine.
- Task completion hygiene: all Dec Program Book and most Promo tasks still open although concert passed; group-level parents marked complete while children open. Do not infer "not done"; ask.
- Duplicated near-identical tasks repeated 3 times in Dec ("VY texts Omar to confirm permits"), 3 in May ("reconfirm building security for 3/31"), 3x ad solicit/follow-up/final-call (normalized as 3 distinct touches).

---
## 3. DEPENDENCY CHAIN (Asana has 0 today)
Format: task blocked-by predecessor(s). [k] families: T065[k] blocked-by T066[k-1].

Cycle/timeline: T002<-T001
Repertoire: T010 | T011<-T010,T082 | T012<-T011 | T014<-T012 | T016<-T014 | T017<-T016 | T018<-T017 | T019<-T018 | T020<-T018 | T021<-T020 | T022<-T021 | T023<-T018 | T024<-T023
Personnel: T030<-T012 | T031<-T030 | T032<-T030 | T034<-T032,T014 | T035<-T014 | T036<-T034 | T037<-T035 | T038<-T036 | T039<-T037,T038 | T040<-T039 | T051<-T014 [when soloists] | T041<-T039,T051 [when soloists] | T042<-T039 | T043<-T039 | T044<-T039 | T044b<-T039 | T045<-T043,T044,T044b | T046<-T045 | T047<-T046 | T048<-T047,T022,T019,T082 | T049<-T045 | T050<-T045
Rehearsal orders: T060 | T061<-T060 [when sectionals] | T062<-T061 [when sectionals] | T063<-T060 | T064<-T063 | T065<-T066[k-1] | T066<-T065[k] | T067<-T060 [when sectionals] | T068<-T083,T060,T089 | T069<-T068,T085,T126p | T070<-T087 [when summer]
Venue: T080 | T080r<-T080 | T081<-T080 [when venueNew] | T082<-T080 | T084a<-T082 | T084<-T084a | T083<-T082,T081,T084 | T085<-T083 | T086<-T083 [when notSummer] | T087<-T083 [when summer] | T088<-T083,T088v | T088v<-T085 | T088c<-T085 | T089<-T083 [when dress]
Program book: T100<-T014 [when notSummer] | T101<-T100 [when notSummer] | T102<-T100,T101 [when notSummer] | T103<-T014 [when notSummer] | T104<-T103 [when notSummer] | T105<-T104 [when notSummer] | T106<-T105 [when notSummer] | T108<-T102 [when notSummer] | T109<-T102,T106,T108,T120 [when notSummer] | T110<-T109 [when notSummer] | T111<-T109 [when notSummer] | T112<-T110,T111 [when notSummer] | T113<-T112 [when notSummer] | T113w<-T112 [when notSummer] | T114<-T113 [when notSummer] | T115<-T114 [when notSummer] | T116<-T115 [when notSummer]
Promo: T120<-T051 [when soloists] | T121<-T083,T014,T051,T120,T085 | T121i<-T121 | T121pr<-T121 | T123<-T121i | T124<-T121,T121i | T126<-T121,T121i | T126p<-T126 | T127<-T126p | T128<-T121,T085 | T129<-T126p | T130<-T129 | T131<-T130 | T132<-T131 | T133<-T132
Fundraising: T140<-T121,T088,T140a | T140a
Payments: T150<-T050,T035 | T151<-T051 [when paidSoloists] | T152<-T150,T151,T071 | T153<-T152 | T154<-T018
Website & Mailchimp: T122<-T121,T085 | T160<-T121 | T161<-T160 | T162<-T161
Post-concert: T071<-T069 | T117<-T113w,T122 [when notSummer]
Cross-cycle: next cycle's T001 <- this cycle's T133? (no) ; next-cycle T030 <- next T014 (already). A006 (season plan) -> next-season T011.

---
## 4. REQUIRED COVERAGE CHECK (user's list)
| Need | Template task | In history? |
|---|---|---|
| Decide repertoire | T010-T014 | yes |
| Acquire sheet music | T016 | yes |
| Scan it | T017 | GAP: proposed addition |
| Upload to Google Drive | T018 | yes |
| Available to all musicians | T019 (+T048 link) | partial; GAP for sharing/permissions check |
| Collect W-9s | T150 (paid personnel) | yes for paid personnel |
| W-9 for soloist | T151 | GAP |
| Soloist/composer headshot | T120 | yes |
| Soloist/composer bio | T107 | GAP as explicit task (only in compile text) |
| Poster + social graphic design | T121 | yes (skills now generate) |
| Send graphics to whoever needs them | T123 (JHBG only), T124 | GAP beyond JHBG |
| Post on all social channels | T126 | yes ("Create social media posts on all channels"; Dec also "post on FB/X/IG") |
| Email orchestra with links to amplify | T127, T134 | GAP |
| Program notes content creation | T100-T102 | yes |
| Review | T108 (LC), T111 (Vivi) | copy edit yes; content review GAP |
| Prep for print | T113 | partial (inside printer task) |
| Send to printer | T114 | yes |
| Scanning, soloist W-9, amplify email, venue day-of logistics, venue info record, post web PDF | T017, T151, T127/T134, T088, T085, T117 | GAPs |

---
## 5. EMAILS (drive for email-drafting skill)
Draft/send NOTE: VY no longer drafts; the skill generates a Word-doc draft skeleton for every email VY used to draft (marked SK below); Alex fills in details and sends. History column shows who did it. Recipients: roster = {cycle} Google Group/listserv; all members = whole JHO list; exec = <email>.
| ID | Email | Timing | To | Key content | Draft / Send |
|---|---|---|---|---|---|
| E01 | Welcome-back / concert interest form | T-119 (Wed), deadline +7d | all members (cc the exec alias) | cycle repertoire, dates (R1, sectionals, D, T), venue, form link, deadline; Jul26 variant adds sneak peek of Dec program and next-season dates (Jul25 form carried 2025-26 season dates) | SK draft (T-126); AD fills in + sends (WL for July 2026); history: VY drafted |
| E02 | Form reminder | F-1 | all members | deadline tomorrow | AD (WL July); Jul25 VY |
| E03 | Paid-personnel contracting (Susan, Tish, Fred, separately) | T-119 | each individually | cycle dates, rate/stipend, Susan extra for bowings | COORD (was VY) writes+sends; not a conductor email |
| E04 | Follow up non-responding paid personnel | F+0 | Susan/Tish/Fred | | VY |
| E05 | Individual follow-ups to missing String (VY) / Brass-WW (WL) | F+0 | individuals | | VY / WL |
| E06 | Bowings request to Susan with Drive link | R1-34 | Susan | deadline R1-16 | COORD (was VY) |
| E07 | Welcome back + part assignments + sheet-music-with-bowings link + venue address | R1-14 | roster | final roster, assignments, link, schedule | SK draft (R1-15); AD fills in + sends; history: VY drafted |
| E08 | Percussion list to principal percussionist | R1-7 | Fred (+Justin, Najee in Jul25) | instrument list from timing sheet | COORD forwards AD's list (was VY) |
| E09 | Weekly rehearsal order (k=1..N-1) | Sat Rk-3 AM | roster | order of pieces, notes, sectionals heads-up, VY-absent coverage | SK draft (Rk-7); AD fills in + sends Sat AM; history: VY drafted |
| E10 | Heads-up/reminder (sectionals, holiday break, VY absent) | Rs-10; break-3 | roster | | AD |
| E11 | Sectionals order email (Rs) | Rs-3 | roster | room split (gym + auditorium) | SK draft; AD fills in + sends |
| E12 | Dress-rehearsal order + concert program order | Fri T-5 / Sat T-4 AM | roster | call times, dress code, program order, parking, venue | SK draft (T-14); AD fills in + sends; history: VY drafted; Jul25 VY sent, WL edited |
| E13 | LC run-of-show email | with E12 | LC | schedule for the evening | SK draft; AD fills in; sender not stated |
| E14 | Post-concert thank-you (+ survey, May incl. fundraising questions) | T+1 | roster | | AD; "no template" (Dec/Mar/May); WL Jul25 |
| E15 | Outdoor/indoor notice (summer) | T-1 | roster | | VY |
| E16 | Repertoire proposal / final to LC | T-130, T-120 | LC | plan A/B/C, costs | AD; VY reminds (T-135) |
| E17 | Ad-sponsor solicitation, follow-up, final call | T-42, -28, -21 | local JH/Queens businesses + JHO musicians | ad-sale template in GDrive | WL (not conductor); check payments with CT |
| E18 | Program-notes request + reminder (internal) | T-47, T-33 | AD | | WL |
| E19 | Amplify email: links to social posts | T-45, T-7 | roster | share/like links (FB, IG, X posts, poster) | GAP: proposed; SM drafts, AD/VY sends |
| E20 | W-9 request (check mailing address) | T-12 | paid personnel (cc CT) | | VY/WL (CT Dec) |
| E21 | JHBG newsletter submission | T-49 | Melissa Zavala | B&W IG square | CT (non-conductor) |
| E22 | Next-cycle interest form (E01 for next cycle) | next T-119 | all members | | as E01 |
Skill-drafted now (formerly VY): E01, E07, E09, E11, E12, E13 (plus reminders E02, E10 if wanted). Written by COORD (was VY) without conductor: E03, E04, E05, E06, E08, E15, E20. No template today (candidates for skill drafts): E14, E16, E17, E19.

---
## 6. VARIANTS
- July pops (Wenqi conducting, Sunday outdoor): no dress rehearsal, no sectionals, 2 rehearsals; VY sends emails herself; WL edits program-order email; weather/indoor backup tasks; AC rehearsal space; no Program Book group; QR code clipped to music stand; sheet music via AP; select bowings by Susan only ("select bowings" Jun 2026); interest form dropped by WL; Jul26 project not created yet (tasks embedded in May project). Project name pattern "JHO 2025.07.06 Concert Travers" (Travers Park inferred).
- Venue: rehearsal space always TRCS (Omar, permits, building-security reconfirms); performance venue changes (Lexington; Our Lady Queen of Martyrs Forest Hills; Trinity Lutheran Astoria; JHO TRCS for none). Contract by CT; tour if new; repertoire may depend on venue size (Dec plan A/B/C, May "fit Trinity Astoria space"); poster needs location.
- Soloist/composer: Dec none ("if any"); Mar two soloists (Barbara Novick, Esther Chung; flute/harp concerto, joined the roster); May living composer Michael Lee (bio, headshot, strings parts by Lee). Soloist adds T041, T107, T120, T151.
- Overlap / next-cycle tasks embedded in current project (should live in the NEXT cycle's project, created at prev T-35 or earlier):
  - In Dec: Mar repertoire timeline (T-54), deadline finalize Mar repertoire (T-42), LC sign-off (T-35), Mar sheet-music upload (T+12), VY maps Mar Asana (T+18).
  - In Mar: May interest form create (T-42), drop (T-26), reminder (T-20), roster tab/listserv (T-14), May repertoire proposal/finalize (T-61/-56), May sheet-music acquire/upload (T-47/-19), summer permits (T+42..+57), 2026-27 permits (T+111), ASCAP.
  - In May: summer 7/5 form create/drop/reminder, listserv, personnel gaps, repertoire, sheet music, Susan bowings, 12/9 timeline, 2026-27 season repertoire (3 tasks duplicated in "2026-2027 Programming" project with same gids), ASCAP, 2026-27 permits.
  - Rule: generator should create project N as soon as T_N is known (about T_N-160) so tasks never need to be embedded; leave season-level (A00x) in General.

---
## 7. QUESTIONS FOR THE USER
(Former-VY non-email tasks are NOT questions: owner = `roles.coordinator` = Wenqi Li per user decision; revisit later. Open sub-question: who triggers the SYSTEM draft tasks, CT or automatic on schedule?)
1. Who currently owns social media: Alice Petre (Mar, May) replaced Liz Ionescu (Dec, Jul25)? Is liz.ionescu still active? Alice's email?
2. Should the generated project assume Wednesday concert + Tuesday rehearsals + dress day before, with 8 rehearsals incl. dress (7 weeks) as default, and a holiday-skip list I should hard-code (Thanksgiving week; what was missing 10/14 in Dec)?
3. Sectionals: always rehearsal #4 (Dec, Mar) or #3 (May 4/14)? Is the single gym+auditorium booking needed every cycle?
4. Who is the music librarian (acquire/scan/upload): Wenqi (Dec), Alex+Alice (Mar/May), Alice (summer)? RESOLVED 2026-11-29: Libby for all library work, every variant. Still open: who scans, and is scanning done at all?
5. Who posts social: SM (Alice) or CT? Dec/Jul25 have both CT "post on FB/X/IG" and Liz "create social posts". Which wins, and do the skills' drafts go to Alice?
6. Do paid soloists/guests/composers exist (need W-9, contract)? Are Barbara Novick, Esther Chung, Michael Lee paid? Who contracts them (VY)? Are Tish, Fred ringers or core paid (roles, rates)?
7. Where should the amplify email (E19) come from (Alex, VY, Alice), and to whom (roster list or all members)?
8. Who sends the LC run-of-show email (E13) and what is in it?
9. Should the interest form drop at T-119, or tie to the prior concert (e.g., LC sign-off then +0..16d)? May cycle was T-89 because repertoire was late; is T-119 a goal or an average?
10. Should annual items (ASCAP, AD contract, TRCS permits, YTD expenses to LC) be removed from per-cycle projects into General/season project, and is "YTD expenses" per concert or twice yearly?
11. Many Dec Program Book/Promo tasks are still open although the concert passed: are they really not done (e.g. ads, QNS), or just not ticked? Affects whether any are really optional.
12. July pops: assume the same template minus dress/program-book/sectionals, or separate summer template? Who is conductor for Dec 9 2026 and what are the Dec 2026 rehearsal dates (first Tuesday, holiday skips)?
13. Hard dates: when must the JHBG newsletter submission and Triboro order be in (printer lead time)? Is print count always 150?
14. Do we want Asana tasks for each rehearsal-order email (2 per week, 14 per cycle, as in history) or one recurring pair per week with subtasks?
15. Names/acronyms to confirm: TRCS (full name), Leslie/Javier/Cindy roles at JHBG, Audrey, Justin and Najee (percussion), what "LIS" and "AP" stand for.
