# JHO Google Forms spec (read-only research, 2026-11-28)

Decision (current, coordinator, after a reversal): the default is to CLONE the most recent interest form (files.copy into the concert folder) and patch the copy; --from-scratch builds from the built-in spec. Section 6 is the plan. Sections 0 and 1 are research.

Raw API dumps (verbatim, no respondent data): `raw/<name>.json`; compact text render of every form incl. full description text, options and ids: `raw/_render.txt` (same dir as this file). That render is the verbatim source for descriptions; this file summarizes and diffs.

## 0. Feasibility with the current delegation
Service account `/Users/ctindel/.config/gws-jho-chad-tindel/service-account.json`, subject `chad.tindel@jhorchestra.org`.
- `forms.body.readonly`: NOT delegated. Token mint fails: `unauthorized_client: Client is unauthorized to retrieve access tokens using this method, or client not authorized for any of the scopes requested.`
- `forms.body` (read+write): delegated. Token minted; `GET forms/{id}` returned 200 on all 8 forms. This scope also covers `forms.create` and `forms.batchUpdate` (create/clone path); not exercised, per instructions.
- `drive` (full): delegated. `files.list`, `files.get` work; `capabilities.canCopy=true` on the latest interest form -> `files.copy` is the likely clone route (not tested; nothing copied/created).
- Sheets API `values.get` works under the `drive` scope (header rows read for 4 of 5 sheets).
- Not reachable: the Dec 9 2026 response sheet `10F744AWkNRt3QHZaxg5Z43xrBrQXuh8B3IAJDgxxq24` (Drive files.get 404 / Sheets 403: owned by wenqi.li, not shared with chad.tindel). Its headers are inferred from the form (section 3).
- Forms API v1 does NOT expose: confirmation message, "limit to 1 response", edit-after-submit, progress bar, shuffle, "send responders a copy", theme/header image, or notification settings. Only `emailCollectionType`, quizSettings and publishSettings. So these cannot be read (or set) via API; a Drive copy preserves them, create-from-scratch loses them. (Unverified in UI: no browser used.)
- Forms API cannot create a linked response spreadsheet. A Drive copy of a form does not carry a linked sheet (unverified; expected). Linking needs a UI step ("Link to Sheets") or Apps Script `FormApp.setDestination` (needs a script scope, not tested).
- Owners differ per form (3/18 form: victoria.yam@; 12/9 form: wenqi.li@; a copy made by chad.tindel would be owned by chad.tindel). Folder per concert exists (e.g. 'December 9 2026 Concert' 1OEDBl-K9rJd4pwI7u9dRQksVLMIoqHBq); files.copy takes `parents` to place it.

## 1. Interest forms (all: single page, no sections, all fields plain-text/choice, no grids)

Common settings: `isPublished=true, isAcceptingResponses=true`. Form title (`info.title`, what respondents see) vs Drive filename (`documentTitle`) differ.

| form | formId | info.title (respondent-visible) | documentTitle / Drive name | emailCollectionType | linked sheet |
|---|---|---|---|---|---|
| Dec 10 2025 | 118Jm95bQAuKVTckOmVjJ0KApFhV5Xi78Wp5zscOYh2w (folder 16EBLuYGQ3xEuUHp8r-2e3H1kKv9LiJAN) | Wed. 12/10/2025 Jackson Heights Orchestra (JHO) Concert Interest Form | 12.10.2025 JHO Concert Interest Form | DO_NOT_COLLECT | 1QlQrnNcjD7gT9o2XcEKuVF6qmzKXbJi2BgLtYdWGlwU |
| Mar 18 2026 | 1YUb6rORNFH7rjlyc1LVqBzKjeHNSG--Eo2PkiecX1Kg | Wed. 3/18/2026 Jackson Heights Orchestra (JHO) Concert Interest Form | 03.18.2026 JHO Concert Interest Form | DO_NOT_COLLECT | 1S3n4lS6X7V_58BJwLw9n5i_RvP3JgCBlJfthD9tYT4k |
| May 20 2026 | 1J1QmkgggrcjF0v-iM3nyNX6IkQ2TcyVXxT2yTZ4BERE | Wed. 5/20/2026 Jackson Heights Orchestra (JHO) Concert Interest Form | 05.20.2026 JHO Concert Interest Form | DO_NOT_COLLECT | 1KNt_GltCMo1KPxqgx4oAYZPW5kgKeNwUmxNstW6BtUI |
| Jul 5 2026 | 1ZDi9RemMZ3XXZHNED32VqfvxcqMNJn_zjHqt2Xrszzs | Sun. 7/5/2026 Jackson Heights Orchestra (JHO) OUTDOOR Concert Interest Form | 2026.07.05 JHO Concert Interest Form | DO_NOT_COLLECT | 1L7MFCDK8YmeBc8s6tE1trQuJm4uPoQVCxUBeCu0RHL8 |
| Dec 9 2026 (freshest) | 1SEInMOEGEaMIRqviFJPwkb-Ly3hwNlIG4Gq9cJqlksc | Wed. 12/9/2026 Jackson Heights Orchestra (JHO) Concert Interest Form | 12.09.2026 JHO Concert Interest Form | RESPONDER_INPUT (collects email as an extra auto-field) | 10F744AW... (not readable by us) |

Public URL of each: `responderUri` in the raw json (Dec 9 2026: https://docs.google.com/forms/d/e/1FAIpQLSe5Bu-EcscRjb0MMdGxGoLDmrwkZSCd5FFqS0yGFa5NMqJsSg/viewform).

### 1a. Questions, in order (stable template = Mar/May 2026; deviations noted)
1. "Full Name" - short text, REQUIRED. (Jul 5: "First & Last Name".)
2. "Your Pronouns (check all that apply)" - checkboxes, REQUIRED: he/him, she/her, they/them, Other (free text).
3. "Email" - short text, REQUIRED.
4. "Cell Phone" - short text, REQUIRED.
5. "What instrument(s) do you play? If you have instruments in multiple keys, please be specific and please note which is your primary instrument." - short text, REQUIRED. (Jul 5: parentheses around the second sentence, no period. **Dec 9 2026: OPTIONAL.**)
6. "Rehearsals are on Tuesdays from 7:15-9:45pm.\n\nPlease check off which rehearsals you'd have to MISS:" - checkboxes, REQUIRED. Options = one per rehearsal Tuesday ("M/D rehearsal"), last is "M/D dress rehearsal (required in order to play in the concert)", then three fixed tail options (see 1b).
7. "Are you available to perform the concert on <Weekday>, <Month> <D>, <YYYY>? (call time: 7pm; downbeat: 7:30pm)" - multiple choice (radio), REQUIRED: "Yes, I'm available" / "No, I'm not available". (Dec 9 2026: "Yes, I am available." / "No, I am not available".)
8. (Jul 5 ONLY, inserted before Comments) "Do you anticipate being interested/available to play the following cycles during the 2026-2027 Season? (We understand this may change, but an estimate really help us figure out concert programming!)" - checkboxes, optional; options = upcoming cycles + Other.
9. "Comments/other?" - long text (paragraph), optional.

No section breaks, no images/videos, no quiz, no conditional routing (no goToSectionId anywhere).

### 1b. Rehearsal-question option lists (verbatim)
- Dec 10 2025: `10/7 rehearsal`, `10/21 rehearsal`, `10/28 rehearsal`, `11/4 rehearsal`, `11/11 rehearsal`, `11/18 rehearsal`, `12/2 rehearsal`, `12/9 dress rehearsal (required in order to play in the concert)` (note 10/14 skipped; and 11/25 skipped: holidays)
- Mar 18 2026: `1/27 rehearsal`, `2/3`, `2/10`, `2/17`, `2/24`, `3/3`, `3/10 rehearsal`, `3/17 dress rehearsal (required in order to play in the concert)` (each "N/N rehearsal")
- May 20 2026: `3/31 rehearsal`, `4/7`, `4/14`, `4/21`, `4/28`, `5/5`, `5/12 rehearsal`, `5/19 dress rehearsal (required in order to play in the concert)`
- Jul 5 2026: `6/23 rehearsal`, `6/30 dress rehearsal`
- Dec 9 2026: first option `I will not miss any rehearsals :)` then `10/13 rehearsal`, `10/20`, `10/27`, `11/3`, `11/10`, `11/17`, `12/1 rehearsal`, `12/8 dress rehearsal (required to play the concert)` (note 11/24 skipped: Thanksgiving week)
- Tail options (after rehearsals in Dec25/Mar/May/Jul; Dec 9 2026 puts the "will not miss" first): 
  - `I will not miss any rehearsals! ;)` (Jul 5 uses `:)`; Dec 9 2026 `:)` without `!`)
  - `Though I cannot perform this cycle, I'm open to being called to volunteer sub at rehearsal(s) where there is low attendance`
  - `Unfortunately, I cannot perform at all during this cycle.`

### 1c. Description text structure (info.description, plain text, newlines)
The description is one long block. Paragraphs, in order (full verbatim text of each form in `raw/_render.txt`):
1. **Intro** (VARIES): "We are polling for our <Month D, YYYY> Jackson Heights Orchestra cycle [+ hook sentence] !"
2. **Schedule** (VARIES dates): "For the <Month> cycle, weekly Tuesday rehearsals will begin on Tuesday, <M/D> [and take place during our regular time] from 7:15-9:45pm, with the concert itself on Wednesday, <M/D> (call time is 7pm; downbeat is 7:30pm). We ask musicians to bring their own music (printed or digital) and music stands (however, if this is a hardship to you, please let the LC know, and they can arrange for printed parts for you). " (Dec 2025 and Jul 2026 drop the hardship clause; Dec 9 2026 says "their own music and music stands", dropping "(printed or digital)").
3. **Program** (VARIES): "The program will be:" then lines indented 3 spaces: `   -COMPOSER, Title (winds-brass-timp/perc-[hp]-Str)` (instrumentation shorthand: fl.ob.cl.bn - hn.tpt.tbn.tuba), optional ` - featuring ...`.
4. **Locations** (VARIES venue/dates; rehearsal space is stable text): "Locations: \n   -Rehearsal Space from <M/D>-<M/D>: 2nd floor auditorium at The Renaissance Charter School (TRCS) Jackson Heights located at 35-59 81st St, Queens, NY 11372. There are stairs and an accessible elevator to the 2nd floor. After buzzing into the building, everyone will need to present a photo ID to the security guard on duty. The space will have stackable chairs for us to set up and tear down, as we've done previously. \n -<M/D> Dress Rehearsal & <M/D> Concert Day Venue: <venue name + address>". Jul 2026 uses a different rehearsal venue (Blessed Sacrament, summer construction) and a different structure.
5. **Reply deadline** (VARIES): "Please reply [ASAP | by Friday, M/D | Friday, M/D or sooner] indicating your interest and availability to play this <M/D> concert cycle, as well as providing all the relevant information below. We aim to be in touch to announce the roster with part assignments and a link to the sheet music folder <by mid <Month> | in late <Month>>. "
6. **LC note** (STABLE, about 150 words, starts "Note: This interest form is being disseminated to our full JHO musician network, ... We appreciate your understanding."). Minor drift: Jul 2026 ends "..., then we will share a link to the sheet music prior to the cycle start."
7. **Save the dates** (VARIES): "Can't play in this concert cycle? Save the dates for Tuesday evening rehearsals leading up to these concert dates for the rest of this <YYYY-YY> season:" then one `-` line per future concert.

## 2. Per-concert variable strings (verbatim)

### Dec 10 2025
- Intro: "The Jackson Heights Orchestra (JHO) Leadership Committee is happy to welcome you back to a new season! We would like to gather your RSVP for the first concert of our 2025-26 season under the direction of Alex Wen, Artistic Director, with Wenqi Li as Assistant Conductor."
- Schedule: "For this December cycle, weekly Tuesday rehearsals will begin on Tuesday, 10/7 and take place during our regular time from 7:15-9:45pm, with the concert itself on Wednesday, 12/10 (call time is 7pm; downbeat is 7:30pm). We ask musicians to bring their own music (printed or digital) and music stands. "
- Program: COLERIDGE-TAYLOR, Idyll, Op. 44 (2.2.2.2 - 4.2.3.1 - Timp - Hp - Str) / HAYDN, Symphony No. 26 in D minor (0.2.0.0 - 2.0.0.0  - Str) / TCHAIKOVSKY, Symphony No. 1 - Mvt I. Winter Dreams (2.2.2.2 - 4.2.0.0 - Timp - Str) / Arr. STROMMEN, There's Christmas in the Air (2.1.2.bcl.1 - 4.3.3.1 - Perc1.Drumset - Str) / Arr. CERULLI, Christmas Sing-Along (1.2.2.2 - 4.2.3.1 - Timp.Perc - Str) / Arr. KROGSTAD, Christmas at the Movies (2.2.2.2 - 4.3.3.1 - Timp.Perc - Str) / HANDEL, Messiah: Hallelujah Chorus (2.2.2.2 - 2.2.0.0 - Timp - Str)
- Rehearsal space: "from 10/7-12/2"; concert venue: "12/9 Dress Rehearsal & 12/10 Concert Day Venue: we will be welcomed back to The Lexington School for the Deaf at 25-26 75th St, East Elmhurst, NY 11370 (ground floor auditorium). Musicians will be able to use the gated back packing lot off 25th Ave available (easier for loading in/out), plus there are more parking spaces in the front of the school as well for the general public; it is also close to the 77th St/25th Av Q47 bus stop in Jackson Heights."
- Deadline: "Please reply ASAP ..."; roster "by mid September".
- Save the dates ("2025-26 season"): Wednesday, March 18, 2026 @7:30pm (rehearsals start 1/27) / Wednesday, May 20, 2026 @7:30pm (rehearsals start 3/31) / Sunday, July 5, 2026 @6pm (rehearsals on 6/23 & 6/30) - outdoor concert at Travers Park

### Mar 18 2026
- Intro: "We are polling for our March 18, 2026 Jackson Heights Orchestra cycle and are excited to announce the feature of our very own Barbara Novick (flute) and renowned harpist Susan Jolles in the Mozart Flute & Harp concerto for this next concert!"
- Schedule: rehearsals begin Tuesday, 1/27; concert Wednesday, 3/18; hardship clause present.
- Program: MOZART, Concerto for Flute and Harp (0.2.0.0 - 2.0.0.0 - Str) - featuring our very own Barbara Novick on flute and Susan Jolles on harp! / BRAHMS, Symphony No. 2 (2.2.2.2 - 4.2.3.1 - Timp - Str)
- Rehearsal space "from 1/27-3/10"; venue: "3/17 Dress Rehearsal & 3/18 Concert Day Venue: We will be hosted at a new location at Our Lady Queen of Martyrs at 110-06 Queens Blvd, Forest Hills, NY 11375."
- Deadline: "Please reply ASAP ..."; roster "by mid January".
- Save the dates: May 20, 2026 @7:30pm (rehearsals start 3/31) / Sunday, July 5, 2026 @6pm (rehearsals on 6/23 & 6/30) - outdoor concert at Travers Park

### May 20 2026
- Intro: "We are polling for our May 20, 2026 Jackson Heights Orchestra cycle where we will be celebrating Trinity Lutheran Church's Centennial in Astoria, Queens!"
- Schedule: begin Tuesday, 3/31; concert Wednesday, 5/20; hardship clause present.
- Program: MENDELSSOHN, FANNY, Overture in C Major (2.2.2.2 - 4.2.0.0 - Timp - Str) / LEE, Michael, Commissioned Work TBA (2.2.2(bscl).2 - 4.2.3(bstbn).0 - TimpPerc(hand) - Str) / MENDELSSOHN, FELIX, Symphony No. 5 "Reformation" (2.2.2.2.cbn - 2.2.3.0 - Timp - Str)
- Rehearsal space "from 3/31-5/12"; venue: "5/19 Dress Rehearsal & 5/20 Concert Day Venue: We will return to Trinity Lutheran Church of LIC & Astoria located at 31-18 37th St, Astoria, NY 11103."
- Deadline: "Please reply ASAP or by Friday, 2/27 ..."; roster "in late March".
- Save the dates: Sunday, July 5, 2026 @6pm (rehearsals on 6/23 & 6/30) - outdoor concert at Travers Park

### Jul 5 2026 (outdoor pops; structurally different)
- Title has "OUTDOOR", weekday "Sun."; intro: "The Jackson Heights Orchestra (JHO) Leadership Committee is excited to gather your RSVPs for the upcoming Sunday, July 5, 2026 JHO outdoor concert cycle, conducted by our Assistant Conductor, Wenqi Li."
- Schedule: "we will have two (2) rehearsals, both on Tuesdays at our regular time from 7:15-9:45pm on 6/23 and 6/30, with the outdoor concert itself on Sunday, 7/5 (call time is 5pm; downbeat is 6pm). ... The program will be a pops concert featuring marches, movie themes, and popular tunes!" (no program list)
- Venue: rehearsal at Blessed Sacrament Church Jackson Heights, 34-43 93rd St, Jackson Heights, NY 11372 (entrance on 93rd St; parking lot); concert at Travers Park under a covered tent, rain plan announced a day prior.
- Q7 text: "Are you available to perform the outdoor concert at Travers Park in JH on Sunday, July 5, 2026? (call time: 5pm; downbeat: 6pm)"
- Deadline: "Please reply Friday, 6/5 or sooner ..."; roster "by mid-June".
- Save the dates ("2026-27 season"): Wednesday, December 9, 2026 @7:30pm (rehearsals start 10/7) / Sunday, March 7 (Manhattan) and Wednesday, March 10 (Queens), 2027 @7:30pm (potential collab for choral-orchestral work, rehearsals start 1/20) / Wednesday, May 19, 2027 @7:30pm (rehearsals start 3/31) / Sunday, July 4 or 11 TBD, 2026 @6pm (rehearsals on two weeks prior) - outdoor concert at Travers Park. (Inconsistencies: Dec rehearsals start "10/7" here vs 10/13 in the Dec form; Q8 says May "rehearsals start 3/30"; year of July 4/11 should be 2027.)
- Extra Q8 options: `Wednesday, December 9, 2026 @7:30pm (rehearsals start 10/7)`, `Sunday, March 7 (Manhattan) and Wednesday, March 10 (Queens), 2027 @7:30pm (rehearsals start 1/20)`, `Wednesday, May 19, 2027 @7:30pm (rehearsals start 3/30)`, `Sunday, July 4 or 11 TBD, 2026 @6pm`, Other.

### Dec 9 2026 (latest; current upcoming)
- Intro: "We are polling for our December 9, 2026 Jackson Heights Orchestra cycle at Blessed Sacrament in Jackson Heights, conducted by our Artistic Director, Alex Wen."
- Schedule: "For the December cycle, weekly Tuesday rehearsals will begin on Tuesday, 10/13 from 7:15-9:45pm, with the concert itself on Wednesday, 12/9 (call time is 7pm; downbeat is 7:30pm). We ask musicians to bring their own music and music stands (however, if this is a hardship ...). "
- Program: MOZART, Overture to The Magic Flute (2.2.2.2 - 2.2.3.0 - Timp - Str) / BEACH, Bal Masque (2(=picc).2.2.2 - 4.2.0.0 - Timp.Perc2(glock/tri) - Hp - Str) / CHAUSSON, Poeme (2.2.2.2 - 4.2.3.1 - Timp - Hp - Str) - featuring guest soloist, Nicholas Pappone, violin / BEETHOVEN, Symphony No.1 (2.2.2.2 - 2.2.0.0 - Timp - Str) / Additional holiday encores
- Rehearsal space "from 10/13-12/1"; venue: "12/8 Dress Rehearsal & 12/9 Concert Day Venue: Blessed Sacrament Church in Jackson Heights at 34-43 93rd St, Jackson Heights, NY 11372" (bullet dashes dropped on the Locations lines vs earlier forms)
- Deadline: "Please reply by Friday, 8/28 ..."; roster "in late September".
- Save the dates: "for the rest of this 2025-26 season:" [STALE: should be 2026-27] -March 7 and 10 (Double concert in Manhattan and Queens! More details to follow.) / -May 19 / -July 11 (outdoor pops concert)  [also lacks year/time].
- Also differs: email collection ON (RESPONDER_INPUT) and instrument question optional, "Yes, I am available."; response sheet columns will therefore likely include "Email Address" first (inferred).

## 3. Response-sheet header rows (row 1 only; no respondent data read)
Common (Dec 2025, Mar 2026, May 2026), 9 columns:
`Timestamp` | `Full Name` | `Your Pronouns (check all that apply)` | `Email` | `Cell Phone` | `What instrument(s) do you play? If you have instruments in multiple keys, please be specific and please note which is your primary instrument.` | `Rehearsals are on Tuesdays from 7:15-9:45pm.\n\nPlease check off which rehearsals you'd have to MISS:` | `Are you available to perform the concert on <Weekday>, <Month D, YYYY>? (call time: 7pm; downbeat: 7:30pm)` | `Comments/other?`
- Dec 2025 col 8: `... Wednesday, December 10, 2025? ...`; Mar: `... Wednesday, March 18, 2026? ...`; May: `... Wednesday, May 20, 2026? ...`.
- Jul 5 2026: 10 columns; name col `First & Last Name`; instrument col uses parentheses version; col 8 `Are you available to perform the outdoor concert at Travers Park in JH on Sunday, July 5, 2026? (call time: 5pm; downbeat: 6pm)`; col 10 = the "Do you anticipate being interested/available ... 2026-2027 Season? ..." question (appended after Comments because the question was added later).
- Dec 9 2026: sheet 10F744AWkNRt3QHZaxg5Z43xrBrQXuh8B3IAJDgxxq24 not accessible to chad.tindel (owner wenqi.li). Not read.
Note the sheet header is the question title: renaming a question title later changes the header only for new... (Sheets keeps old header; behavior unverified). Downstream consumers keyed on header text break if the date appears in col 8, so key by position.

## 4. Post-concert surveys (all anonymous: DO_NOT_COLLECT; no linked sheet found via API (linkedSheetId absent); no response sheet located in the Drive search)
Shared description (all three): "Thank you for being part of this concert cycle. Your feedback directly shapes our programming, rehearsals, and growth as a community ensemble. Please feel free to answer honestly and creatively as submissions will be anonymous."
Title: "Jackson Heights Orchestra - Post Concert Survey MM-DD-YY"; Drive name appends " LONG" or " SHORT". Only the date in the title varies (03-18-26 vs 05-20-26). SHORT 03-18 and SHORT 05-20 are IDENTICAL in every item/option (same itemIds); so the SHORT survey is a pure date-title swap. Folders: 03-18 ones in 1uoFAohXNLOoap2EheR9_4p4_UjQd78uP (March concert folder), 05-20 in 1mvyLCWrJDLojLKHA2ztyMl0eB6tHJ7Z3.

### 4a. SHORT survey (10 questions, one page, no sections). R=required
1. Instrument / Section - radio R: Violin, Viola, Cello, Bass, Woodwinds, Brass, Percussion, Other
2. How many rehearsals did you attend this cycle? - radio R: `0-2`, `3-5`, `6-7 (all)`
3. What types of repertoire are you most excited to play? (select up to 3) - checkbox R: Large symphonic works (e.g. Beethoven, Mahler); Smaller orchestral / chamber orchestra works; Chamber music within the ensemble; Concertos with invited soloists; Choral/orchestral collaborations; Pops / film / Broadway programs; Contemporary / living composers; Underrepresented composers / diverse programming  ("up to 3" is label only, not enforced by API data)
4. What is your TOP programming preference? - radio R; description (probably a leftover bug): "Select exactly one option in each column (your top 3 choices)."; options: Large symphonic works; Smaller orchestral works; Chamber music; Concertos with soloists; Choral collaborations; Pops / film / Broadway; Contemporary works; Underrepresented composers
5. Name 1–2 pieces or composers you'd love to perform - short text, optional
6. Overall, how effective were rehearsals this cycle? - linear scale 1-5, low "Not effective", high "Very effective", optional
7. What is ONE thing that would most improve rehearsals? - short text, optional
8. How likely are you to continue next season? - scale 1-5, "Unlikely"/"Definitely", R
9. What level of commitment feels realistic for you? - radio R: Every concert cycle; 2–3 concerts per year; Occasional participation
10. Would you be interested in contributing skills beyond playing? - checkbox R: Marketing / social media; Fundraising / donor outreach; Graphic design / web design; Event planning; Admin / operations; Education / outreach; Not at this time
(Note: Q1-Q3 of SHORT: the survey asks about "6-7 (all)" rehearsals, which assumes 7-8 rehearsals; for cycles with other counts (e.g. Jul outdoor: 2) bucket labels need changing.)

### 4b. LONG survey (03-18-26 only; 31 items, 5 section pages, all optional)
Section "About You": Instrument / Section (radio: same 7 + Other); How long have you been playing with the orchestra? (This was my first concert / Less than 1 year / 1-3 years / 3+ years); How many rehearsals did you attend this cycle? (0-2 / 3-5 / 6-7 (all)).
Section "Programming": repertoire types (checkbox, "select all that apply", same 8 + Other); GRID "Rank your top 3 preferred programming types" (desc: "Select exactly one option in each column (your top 3 choices)."; rows = the 8 repertoire types verbatim; columns radio `1st choice`,`2nd choice`,`3rd choice`); "Are there specific pieces or composers you'd love to perform?" (short text); "How do you feel about the balance of programming this season?" (scale 1-5 "Strongly disliked"/"Strongly liked"); GRID "Would you be interested in:" rows: Playing more technically challenging repertoire / Playing lighter / more accessible repertoire / Participating in chamber music concerts / Collaborating with guest artists / Performing throughout Queens; columns `1 - Least interested`,`2`,`3`,`4`,`5 - Most interested`.
Section "Rehearsal Experience": Overall, how effective were rehearsals this cycle? (scale 1-5 Not effective/Very effective); What worked well in rehearsals? (text); What could be improved? (text); Rehearsal pacing felt: (Too slow/About right/Too fast); How prepared did you feel coming into rehearsals? (scale 1-5 Not prepared/Very prepared); Would you find sectionals helpful? (Yes (regularly scheduled)/Yes (only for difficult repertoire)/No); Any feedback on communication (emails, schedules, materials)? (text).
Section "Commitments & Engagement": How likely are you to continue playing with the orchestra next season? (scale 1-5 Unlikely/Definitely); What level of commitment feels realistic for you? (Every concert cycle/2–3 concerts per year/Occasional participation/Unsure); What factors most affect your ability to commit? (radio: Schedule conflicts/Rehearsal location/Repertoire/Skill level / difficulty/Work / personal obligations/Other); Would you be open to increased expectations (e.g., more practice, higher attendance standards)? (Yes/Maybe/No).
Section "Community and Contributions": Do you have skills you’d be willing to contribute to the ensemble? (checkbox: Marketing / social media; Graphic design; Fundraising / donor outreach; Grant writing; Event planning; Photography / videography; Website / tech support; Community outreach; Education / teaching; Administrative support; Other); Would you like to take an active role in any of the above? (Yes/Maybe (tell me more)/Not at this time); If yes, please briefly describe your experience or interest area (text).
Section "Open Feedback": What is one thing we should definitely continue doing? / What is one thing we should change or improve next season? / Any additional comments or ideas? (all text).
Exact itemIds/qids in `raw/survey_0318_LONG.json`.

## 5. Stable vs per-concert (diff)
STABLE across all 5 interest forms: items 1-5 and 8/9 (name, pronouns, email, phone, instrument, comments; except the 3 noted tweaks), item 6 stem, item 6 tail options, availability stem except date, "call time 7pm; downbeat 7:30pm" (Jul: 5pm/6pm), TRCS rehearsal-space paragraph (except the date range and Jul), LC "Note:" paragraph, "Save the dates" lead sentence, settings (except email collection in Dec 2026), no sections.
PER CONCERT (placeholders):
- `{FORM_TITLE}`: "Wed. M/D/YYYY Jackson Heights Orchestra (JHO) Concert Interest Form" (Jul: "Sun. ..." + "OUTDOOR")
- `{DRIVE_NAME}`: "MM.DD.YYYY JHO Concert Interest Form" (Jul 5 used "YYYY.MM.DD": inconsistent)
- `{INTRO}` incl. conductor/soloist/hook sentence; `{CYCLE_MONTH}`; `{FIRST_REHEARSAL}` M/D; `{CONCERT_MD}`; hardship clause toggle; `{PROGRAM_LINES}`; `{REHEARSAL_RANGE}` M/D-M/D; `{DRESS_MD}`; `{CONCERT_VENUE_TEXT}`; `{REPLY_DEADLINE}` ("ASAP" or "by Friday, M/D"); `{ROSTER_ETA}`; `{SEASON_LABEL}` (YYYY-YY); `{SAVE_THE_DATES_LINES}`
- Q6 option list: `{REHEARSAL_DATES[]}` + dress (and optionally the "will not miss" first/last); Q7 title: `{WEEKDAY, MONTH D, YYYY}`, `{CALL_TIME}`, `{DOWNBEAT}`; Q7 and Q6 stem phrase.
- Sheet col 8 header (derived).
- Surveys: only `{MM-DD-YY}` in title (+ rehearsal-count buckets + LONG/SHORT choice).
Known bugs worth fixing in the template: Dec 9 2026 "2025-26 season" stale in Save-the-dates; Jul form's inconsistent dates; survey Q4 description text mismatched with a radio; "up to 3" not enforced.

## 6. Build plan (DECIDED: clone the latest form, new sheet per concert)
Why clone: the latest interest form carries a script (add-on) that emails personnel@jhorchestra.org on every response. A Drive copy carries that script, so respondents' answers keep reaching the same personnel mailbox without re-creating the automation. Caveat: installable triggers and add-on authorization often do not carry over to a copy, so the user must authorize and test it once (the checklist does this).
1. Source id: cycle.json `interestForm.sourceFormId` or `--source`. Never guessed; missing = stop and ask.
2. `files.copy` (drive scope; granted) with `name` = the Drive name and `parents` = [concert folder]. One call; the copy is born in the folder.
3. GET the copy. Its `linkedSheetId` must be absent. If present (the old sheet, or any sheet), stop with exit 3: a copy linked to a response sheet would keep sending responses there.
4. `forms.batchUpdate` on the copy (forms.body; granted): `updateFormInfo` (title, description, mask `title,description`), `updateSettings` (emailCollectionType, only when it differs), `updateItem` (rehearsal stem and options, availability title, instrument required), `createItem` (the optional next-cycles question). The item ids are the copy's, so the requests are built against the copy.
5. Verify: GET the copy and compare title, documentTitle, description, email setting, and every question and option with the plan.
6. `forms.setPublishSettings` (forms.body) only when the copy is not already published and accepting responses; then GET again.
7. Drive `files.create` (mimeType `application/vnd.google-apps.spreadsheet`, parents = concert folder) for a NEW empty response sheet named `<title> (Responses)`. Always new; never the old sheet. No Sheets API call.
8. Manual: form > Responses > Link to Sheets > Select existing spreadsheet > the new sheet (this replaces any old link). Then the checklist: confirm the personnel@jhorchestra.org script and its trigger/authorization on the new form, submit one test response, confirm the mail arrives, delete the test response, check Settings (the API cannot set the confirmation message, one-response limit or edit-after-submit; a copy keeps the source values).
9. `--from-scratch` (fallback): `forms.create` (title, documentTitle only), Drive `files.update` move into the folder, `batchUpdate` from the spec, verify, publish, the same new sheet and checklist. No script comes along in this mode, so the personnel script must be added by hand.
Do NOT auto-send emails. Surveys are out of scope for this skill.

## 7. Open questions for the user
1. Confirm that the most recent interest form is the one to clone (its id goes in cycle.json `interestForm.sourceFormId`).
2. Does the personnel@jhorchestra.org script need to be re-authorized on each new form? (Expected yes: triggers often do not carry over.)
3. Email collection default: ON (Dec 9 2026 style) or OFF. A clone keeps the source's value unless the default differs, which changes it.
4. Owner of the copy: the signed-in user (chad.tindel) owns the copy, as the earlier forms were owned by other staff.
