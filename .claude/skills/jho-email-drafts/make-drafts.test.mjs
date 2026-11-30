/**
 * Tests for jho-email-drafts. Run: node --test .claude/skills/jho-email-drafts/*.test.mjs
 *
 * No network and no credentials: Drive goes to a fake fetch and a fake token. Scratch repos are temp directories.
 * Each test says why the rule matters: a draft that names a former member, carries a stale venue line, or lands in the
 * wrong concert's Drive folder is a visible mistake sent under the conductor's name.
 */
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDocx, readDocx, readZip, zip, crc32, parseInline, mdEsc, blanksOf } from './docx.mjs';
import {
  loadKit, generate, validateCycle, saturdayBefore, addDays, weekdayOf, fmtTime, ownerOf, doorsLine, DEFAULT_TYPES, cleanUrl,
} from './emails.mjs';
import { run, parseArgs, resolveOutDir, defaultOutDir, safeWrite, plain } from './make-drafts.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SAMPLE = JSON.parse(await readFile(path.join(HERE, 'sample.cycle.2026-12-09.json'), 'utf8'));
const KIT = await loadKit();
const clone = (o) => JSON.parse(JSON.stringify(o));
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

const scratch = [];
after(async () => { for (const d of scratch) await rm(d, { recursive: true, force: true }); });
async function tmp(prefix) { const d = await mkdtemp(path.join(os.tmpdir(), prefix)); scratch.push(d); return d; }

/** A scratch repo with design-system/ and a cycle.json. */
async function fakeRepo(cycle = SAMPLE) {
  const repo = await tmp('jho-drafts-repo-');
  await mkdir(path.join(repo, 'design-system'), { recursive: true });
  const data = path.join(repo, 'cycle.json');
  await writeFile(data, JSON.stringify(cycle));
  return { repo, data };
}

/**
 * Real (if small) XML well-formedness check: a tokenizer that walks every tag and text run. Tags must balance and nest,
 * attribute values must be quoted with only valid entities, text may hold only valid entities, and there is one root.
 */
function assertWellFormed(xml, name) {
  const body = xml.replace(/^<\?xml[^>]*\?>\s*/, '');
  const tag = /<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[A-Za-z_][\w:.-]*="(?:[^"<&]|&(?:amp|lt|gt|quot|apos|#\d+);)*")*)\s*(\/?)>/y;
  const entityOk = (t, where) => assert.ok(!/&(?!(?:amp|lt|gt|quot|apos|#\d+);)/.test(t), `${name}: bad entity in ${where}`);
  const stack = [];
  let roots = 0;
  let i = 0;
  while (i < body.length) {
    if (body[i] === '<') {
      tag.lastIndex = i;
      const m = tag.exec(body);
      assert.ok(m, `${name}: malformed tag at ${i}: ${body.slice(i, i + 50)}`);
      entityOk(m[3], 'attributes');
      if (m[1]) assert.equal(stack.pop(), m[2], `${name}: </${m[2]}> does not match the open tag`);
      else {
        if (!stack.length) roots += 1;
        if (!m[4]) stack.push(m[2]);
      }
      i = tag.lastIndex;
    } else {
      const j = body.indexOf('<', i);
      const text = body.slice(i, j < 0 ? body.length : j);
      entityOk(text, 'text');
      if (!stack.length) assert.ok(!text.trim(), `${name}: text outside the root element`);
      i = j < 0 ? body.length : j;
    }
  }
  assert.equal(stack.length, 0, `${name}: unclosed ${stack.join(',')}`);
  assert.equal(roots, 1, `${name}: expected exactly one root element`);
}

/** All text of a generated set plus the raw document.xml of every docx, for string-absence checks. */
function everything(emails) {
  return emails.map((e) => e.text + '\n' + readDocx(buildDocx(e.blocks)).documentXml).join('\n');
}

describe('generation', () => {
  const { emails, warnings } = generate(SAMPLE, KIT);
  const byType = (t) => emails.filter((e) => e.type === t);

  test('every default type is generated for the Dec 9 2026 cycle; the donation one-off is not', () => {
    for (const t of DEFAULT_TYPES) assert.ok(byType(t).length >= 1, `missing ${t}`);
    assert.equal(byType('E-DONATION-DRIVE').length, 0, 'the one-off must only appear when asked for');
    assert.equal(emails.length, 15);
    assert.deepEqual(warnings, []);
  });

  test('--only E-DONATION-DRIVE generates just that, and a bad id is refused', () => {
    const only = generate(SAMPLE, KIT, { only: ['E-DONATION-DRIVE'] });
    assert.deepEqual(only.emails.map((e) => e.id), ['E-DONATION-DRIVE']);
    assert.equal(only.emails[0].file, 'Donation Drive Announcement Email.docx');
    assert.throws(() => generate(SAMPLE, KIT, { only: ['E-NOPE'] }), /unknown email id/);
  });

  test('--only a rehearsal date picks one order; the dress rehearsal and a skipped date match nothing', () => {
    assert.deepEqual(generate(SAMPLE, KIT, { only: ['E-REHEARSAL-ORDER-2026-10-13'] }).emails.map((e) => e.id), ['E-REHEARSAL-ORDER-2026-10-13']);
    assert.throws(() => generate(SAMPLE, KIT, { only: ['E-REHEARSAL-ORDER-2026-11-24'] }), /matched nothing/);
    assert.throws(() => generate(SAMPLE, KIT, { only: ['E-REHEARSAL-ORDER-2026-12-08'] }), /matched nothing/);
  });

  test('one rehearsal order per rehearsal that is not skipped and not the dress rehearsal (that gets the dress email)', () => {
    const orders = byType('E-REHEARSAL-ORDER');
    const expected = SAMPLE.rehearsals.filter((r) => !r.skipped && r.kind !== 'dress').map((r) => r.iso);
    assert.deepEqual(orders.map((e) => e.id.replace('E-REHEARSAL-ORDER-', '')), expected);
    assert.equal(orders.length, 7);
    assert.ok(!orders.some((e) => e.id.endsWith('2026-11-24')), 'skipped Thanksgiving week must not get an email');
    const noSkips = clone(SAMPLE);
    noSkips.rehearsals.forEach((r) => { r.skipped = false; });
    assert.equal(generate(noSkips, KIT).emails.filter((e) => e.type === 'E-REHEARSAL-ORDER').length, 8);
  });

  test('sectionals rehearsal gets the sectionals variant; regular ones do not', () => {
    const sect = emails.find((e) => e.id === 'E-REHEARSAL-ORDER-2026-11-03');
    assert.match(sect.text, /Subject: 11\/3 JHO Rehearsal Order \(sectionals\)/);
    assert.match(sect.text, /11\/3 JHO Rehearsal Order - Sectionals/);
    assert.match(sect.text, /sectional group and piece/);
    assert.match(sect.file, /sectionals rehearsal order/);
    const reg = emails.find((e) => e.id === 'E-REHEARSAL-ORDER-2026-11-10');
    assert.ok(!/sectionals/i.test(reg.text));
  });

  test('the rehearsal after a skipped week says so in the subject (as 11/22 -> 12/2 did in 2025)', () => {
    const after24 = emails.find((e) => e.id === 'E-REHEARSAL-ORDER-2026-12-01');
    assert.match(after24.text, /Subject: 12\/1 JHO Rehearsal Order \(NO rehearsal on 11\/24!\)/);
    assert.match(after24.text, /Thanksgiving week/);
    assert.ok(!/NO rehearsal/.test(emails.find((e) => e.id === 'E-REHEARSAL-ORDER-2026-11-17').text.split('Dear')[0]));
  });

  test('only the first rehearsal order repeats the sheet-music reminder', () => {
    assert.match(emails.find((e) => e.id === 'E-REHEARSAL-ORDER-2026-10-13').text, /As a reminder, here is a link to the 12\/9 sheet music library/);
    assert.ok(!/As a reminder, here is a link/.test(emails.find((e) => e.id === 'E-REHEARSAL-ORDER-2026-10-20').text));
  });

  test('the dress email lists the repertoire in order with a break and the hard stop', () => {
    const t = byType('E-DRESS-CONCERT-ORDER')[0].text;
    assert.ok(t.indexOf('MOZART') < t.indexOf('AMY BEACH') && t.indexOf('AMY BEACH') < t.indexOf('BEETHOVEN'));
    assert.match(t, /BREAK/);
    assert.match(t, /9:45pm\tEND \(pack up\/leave by 10pm\)/);
    assert.match(t, /Subject: IMPORTANT: 12\/8 JHO Dress Rehearsal Order & 12\/9 Concert Details \(Blessed Sacrament Church\)/);
  });

  test('the run of show is leadership-only, derives the year from the concert, and the other docs carry a header', () => {
    const ros = byType('E-RUN-OF-SHOW')[0].text;
    assert.match(ros, /Internal LC Use Only/);
    assert.match(ros, /Wednesday, 12\/9\/2026 \(concert\)/);
    assert.ok(!/\/2025/.test(ros), 'a copied-forward year (3/18/2025 in a 2026 doc) is a known historical error');
    assert.ok(!/^TO:/m.test(ros), 'an internal doc has no recipients');
  });

  test('NEW flag: thank-you, interest reminder and July rehearsal orders only', () => {
    assert.ok(byType('E-THANKYOU')[0].isNew && /NEW – no prior example/.test(byType('E-THANKYOU')[0].text));
    assert.ok(byType('E-INTEREST-REMINDER')[0].isNew);
    for (const t of ['E-INTEREST', 'E-ROSTER-SHEETMUSIC', 'E-DRESS-CONCERT-ORDER', 'E-RUN-OF-SHOW', 'E-AMPLIFY', 'E-GENERAL-INFO-REMINDERS']) assert.ok(!byType(t)[0].isNew, t);
    assert.ok(byType('E-REHEARSAL-ORDER').every((e) => !e.isNew));
    const july = clone(SAMPLE);
    Object.assign(july, { iso: '2027-07-14', rehearsals: [{ iso: '2027-06-22', kind: 'regular' }, { iso: '2027-06-29', kind: 'regular' }, { iso: '2027-07-06', kind: 'dress' }] });
    assert.ok(generate(july, KIT).emails.filter((e) => e.type === 'E-REHEARSAL-ORDER').every((e) => e.isNew && /NEW – no prior example/.test(e.text)));
  });

  test('the checklist at the top lists exactly the blanks in the header and body', () => {
    for (const e of emails) {
      const inContent = new Set([...e.header.map(([, v]) => v), ...e.body.map((b) => b.text)].flatMap(blanksOf));
      assert.deepEqual(new Set(e.blanks), inContent, e.id);
      for (const b of e.blanks) assert.ok(e.text.includes(b), `${e.id}: checklist item missing`);
    }
  });
});

describe('date math', () => {
  test('Saturday before: Tuesday, Saturday, Sunday and Wednesday inputs', () => {
    assert.equal(saturdayBefore('2026-10-13'), '2026-10-10');
    assert.equal(saturdayBefore('2026-10-10'), '2026-10-03', 'strictly before: a Saturday maps to the previous Saturday');
    assert.equal(saturdayBefore('2026-10-11'), '2026-10-10');
    assert.equal(saturdayBefore('2026-12-09'), '2026-12-05');
    assert.equal(weekdayOf(saturdayBefore('2027-01-05')), 'Saturday');
  });

  test('send dates follow the observed timings, and file names follow the Drive convention', () => {
    const { emails } = generate(SAMPLE, KIT);
    const f = (id) => emails.find((e) => e.id === id).file;
    assert.equal(f('E-REHEARSAL-ORDER-2026-10-13'), '2026.10.10 send-10.13 JHO rehearsal order email.docx');
    assert.equal(f('E-REHEARSAL-ORDER-2026-12-01'), '2026.11.28 send-12.01 JHO rehearsal order email.docx');
    assert.equal(f('E-DRESS-CONCERT-ORDER'), '2026.12.05 send-12.08 and 12.09 JHO dress and concert order email.docx');
    assert.equal(f('E-ROSTER-SHEETMUSIC'), '2026.09.29 AW send-12.09 Roster and Sheet Music.docx', 'two weeks before the 10/13 start');
    assert.equal(f('E-INTEREST'), '2026.08.20 send-12.09 JHO concert interest form email.docx');
    assert.equal(f('E-INTEREST-REMINDER'), '2026.08.26 send-12.09 JHO interest form reminder email.docx', '6 days after the announcement');
    assert.equal(f('E-THANKYOU'), '2026.12.10 send-12.09 JHO post-concert thank-you email.docx');
    assert.equal(f('E-AMPLIFY'), '2026.11.27 CT send-12.09 JHO social amplify email.docx');
    assert.equal(f('E-RUN-OF-SHOW'), '2026.12.09-JHO Concert Run of Show-LC use only.docx');
    for (const e of emails) assert.ok(!/[\\/:*?"<>|]/.test(e.file), e.file);
  });

  test('defaults when cycle.json has no interestForm dates: send = concert - 119 days, deadline = send + 8', () => {
    const c = clone(SAMPLE);
    delete c.interestForm;
    const e = generate(c, KIT, { only: ['E-INTEREST'] }).emails[0];
    assert.equal(e.sendIso, addDays('2026-12-09', -119));
    assert.match(e.text, new RegExp(`please sign up by ${weekdayOf(addDays(e.sendIso, 8)).slice(0, 3)}\\. ${+addDays(e.sendIso, 8).slice(5, 7)}/${+addDays(e.sendIso, 8).slice(8)}`));
  });

  test('times: 7:30 PM -> 7:30pm, 7:00 PM -> 7pm, junk -> empty', () => {
    assert.equal(fmtTime('7:30 PM'), '7:30pm');
    assert.equal(fmtTime('Doors 7:00 PM'), '7pm');
    assert.equal(fmtTime('<from history>'), '');
  });
});

describe('content rules', () => {
  const all = generate(SAMPLE, KIT, { only: [...DEFAULT_TYPES, 'E-DONATION-DRIVE'] }).emails;

  test('Victoria Yam (strings coordinator, not LC) is not in signatures or cc: she is absent from the LC names and the LC address, for either sender', () => {
    // Nov 29 2026 minutes: she owns strings-personnel tasks only. The email skill never signs or copies her.
    assert.ok(!KIT.config.lcNames.some((n) => /Victoria|Yam|\bVY\b/i.test(n)), 'lcNames excludes her');
    assert.doesNotMatch(KIT.config.addresses.lc, /victoria|yam|\bvy\b/i, 'the LC address is not hers');
    for (const sender of ['Alex Wen', 'Wenqi Li']) {
      const c = clone(SAMPLE);
      c.sender = { name: sender };
      const out = everything(generate(c, KIT, { only: [...DEFAULT_TYPES, 'E-DONATION-DRIVE'] }).emails);
      assert.ok(!/\bVY\b|Victoria|\bYam\b/i.test(out), `${sender}: she appears in an email (signature or cc)`);
    }
    assert.equal(all.length, 16, 'the 15 default drafts plus the one-off');
  });

  test('known historical errors are not reproduced', () => {
    const out = everything(all);
    assert.ok(!/BRHAMS/i.test(out));
    assert.ok(!/TCRS/.test(out), 'the historical "TCRS" typo for TRCS');
    assert.ok(!/upcomiing/.test(out));
    assert.ok(!/\b\d{1,2}\/\d{1,2}\/2025\b/.test(out), 'no 2025 date in a 2026 cycle');
  });

  test('the TRCS security line only appears when rehearsals are at TRCS', () => {
    const trcs = all.find((e) => e.id === 'E-REHEARSAL-ORDER-2026-10-13').text;
    assert.match(trcs, /TRCS security will start allowing players in starting at 6:30pm/);
    const c = clone(SAMPLE);
    c.rehearsal.location = 'Blessed Sacrament Church';
    const other = generate(c, KIT, { only: ['E-REHEARSAL-ORDER-2026-10-13'] }).emails[0].text;
    assert.ok(!/TRCS/.test(other), 'hard-coded TRCS doors line at another venue is a known historical error');
    assert.match(other, /Doors open at Blessed Sacrament Church at 6:30pm/);
    c.rehearsal.location = '<from history, e.g. TRCS>';
    const unknown = generate(c, KIT, { only: ['E-REHEARSAL-ORDER-2026-10-13'] }).emails[0].text;
    assert.ok(!/TRCS security/.test(unknown));
    assert.match(unknown, /FILLS IN: doors note for the rehearsal space/);
    assert.equal(doorsLine('TRCS', '6:30pm', 'Custom note'), 'Custom note');
  });

  test('parking lines only when venue.parking is true', () => {
    const withP = generate(SAMPLE, KIT, { only: ['E-DRESS-CONCERT-ORDER', 'E-GENERAL-INFO-REMINDERS', 'E-ROSTER-SHEETMUSIC', 'E-INTEREST', 'E-RUN-OF-SHOW'] }).emails;
    const c = clone(SAMPLE);
    c.venue.parking = false;
    const noP = generate(c, KIT, { only: ['E-DRESS-CONCERT-ORDER', 'E-GENERAL-INFO-REMINDERS', 'E-ROSTER-SHEETMUSIC', 'E-INTEREST', 'E-RUN-OF-SHOW'] });
    for (const e of withP) assert.match(e.text, /[Pp]arking/, `${e.id} should mention parking`);
    for (const e of noP.emails) assert.ok(!/parking/i.test(e.text), `${e.id} must not mention parking when the venue has none`);
    assert.deepEqual(noP.warnings, [], 'an explicit false is a decision, not a gap');
    delete c.venue.parking;
    const unset = generate(c, KIT, { only: ['E-DRESS-CONCERT-ORDER'] });
    assert.match(unset.warnings.join('\n'), /venue\.parking is not set/);
    const unsetBody = unset.emails[0].blocks.slice(unset.emails[0].blocks.findIndex((x) => x.type === 'rule')).map((x) => x.text ?? '').join('\n');
    assert.ok(!/parking/i.test(unsetBody), 'an unset parking flag adds no parking line to the body');
  });

  test('Alex vs Wenqi: signature, voice and fill-in label follow the sender', () => {
    const alex = generate(SAMPLE, KIT, { only: ['E-ROSTER-SHEETMUSIC'] }).emails[0].text;
    assert.match(alex, /Alex & The Leadership Committee \(“LC”: Alice, Chad & Wenqi\)/);
    assert.match(alex, /ALEX FILLS IN/);
    assert.ok(!/WENQI FILLS IN/.test(alex));
    const c = clone(SAMPLE);
    c.sender = { name: 'Wenqi Li' };
    const w = generate(c, KIT, { only: ['E-ROSTER-SHEETMUSIC', 'E-THANKYOU'] }).emails;
    assert.match(w[0].text, /Wenqi & the rest of the Leadership Committee \(“LC”: Alice, Chad & Wenqi\)/);
    assert.match(w[0].text, /Thanks for signing up for our 12\/9 JHO concert cycle!/);
    assert.ok(!/excited to conduct/.test(w[0].text), 'Wenqi sends but Alex conducts: no "I conduct" line');
    c.conductor = { name: 'Wenqi Li' };
    assert.match(generate(c, KIT, { only: ['E-ROSTER-SHEETMUSIC'] }).emails[0].text, /I’m excited to conduct this one/);
    c.conductor = clone(SAMPLE).conductor;
    assert.match(w[0].text, /WENQI FILLS IN/);
    assert.ok(!/ALEX FILLS IN/.test(w[0].text));
    assert.match(w[0].file, / WL send-12\.09 /);
    assert.match(w[1].text, /wenqi\.li@jhorchestra\.org/);
  });

  test('the amplify email is Chad’s: his label, his sign-off, the posts as bare links', () => {
    const c = clone(SAMPLE);
    c.links.facebook = 'https://www.facebook.com/x/posts/1';
    c.links.instagram = 'https://www.instagram.com/p/abc/';
    c.links.x = 'https://x.com/jhorchestra/status/1';
    const e = generate(c, KIT, { only: ['E-AMPLIFY'] }).emails[0];
    assert.match(e.text, /CHAD FILLS IN/);
    assert.match(e.text, /Subject: Social Media Posts for upcoming JHO December 9, 2026 concert/);
    assert.match(e.text, /CC: jho-members@jhorchestra\.org/);
    const docx = readDocx(buildDocx(e.blocks));
    for (const u of [c.links.facebook, c.links.instagram, c.links.x]) assert.ok(docx.links.includes(u), u);
    assert.ok(e.text.trimEnd().endsWith('Chad'));
  });

  test('links from cycle.json become real hyperlinks; missing required links become visible blanks', () => {
    const none = generate(SAMPLE, KIT, { only: ['E-DRESS-CONCERT-ORDER'] }).emails[0];
    assert.match(none.text, /CHAD FILLS IN: Facebook post link/);
    const c = clone(SAMPLE);
    Object.assign(c.links, { facebook: 'https://fb.example/1', instagram: 'https://ig.example/1', x: 'https://x.example/1', generalInfo: 'https://docs.google.com/document/d/ABC/edit', poster: 'https://drive.google.com/file/d/P/view' });
    const set = generate(c, KIT, { only: ['E-DRESS-CONCERT-ORDER'] }).emails[0];
    assert.ok(!/Facebook post link|General Info document\]\]/.test(set.text.split('Dear')[1]));
    const d = readDocx(buildDocx(set.blocks));
    for (const u of [c.links.facebook, c.links.generalInfo, c.links.poster, 'https://jhorchestra.org/']) assert.ok(d.links.includes(u), u);
  });

  test('a blank header value is a highlighted blank like the body ones, and is in the checklist', () => {
    const e = generate(SAMPLE, KIT, { only: ['E-DONATION-DRIVE'] }).emails[0];
    assert.match(e.text, /Subject: \[\[ALEX FILLS IN: subject line\]\]/);
    assert.ok(e.blanks.includes('ALEX FILLS IN: subject line'), 'header blanks are listed in the author checklist');
    const xml = readDocx(buildDocx(e.blocks)).documentXml;
    assert.match(xml, /<w:highlight w:val="yellow"\/><\/w:rPr><w:t xml:space="preserve">\[\[ALEX FILLS IN: subject line/);
    assert.ok(!/\{\{/.test(e.text), 'no raw {{placeholder}} anywhere');
  });

  test('coordinators come from cycle.json only: no phone numbers are baked into the templates', () => {
    const out = everything(all);
    assert.ok(!/\d{3}-\d{3}-\d{4}/.test(out));
    const c = clone(SAMPLE);
    c.coordinators = [{ role: 'Personnel Coordinator', name: 'Pat Example', instrument: 'viola', email: 'pat@example.org', phone: '555-010-0000' }];
    const t = generate(c, KIT, { only: ['E-REHEARSAL-ORDER-2026-10-13'] }).emails[0].text;
    assert.match(t, /Personnel Coordinator: Pat Example \(viola\) pat@example\.org; cell: 555-010-0000/);
  });

  test('soloists and tags show in program lists', () => {
    const c = clone(SAMPLE);
    c.repertoire[1].tag = 'NY premiere';
    const t = generate(c, KIT, { only: ['E-ROSTER-SHEETMUSIC'] }).emails[0].text;
    assert.match(t, /AMY BEACH, Bal Masqué \(NY premiere\)/);
    assert.match(t, /Soloist: Nicholas Pappone, Violin/);
  });

  test('owners: cycle override beats owners.json beats the fallback constants', () => {
    const kitNoOwners = { ...KIT, owners: null };
    assert.equal(ownerOf(kitNoOwners, {}, 'programBook'), 'Libby', 'fallback mirrors owners.json (Nov 29 2026 minutes)');
    assert.equal(ownerOf(KIT, { ownersOverride: { programBook: 'Alice Petre' } }, 'programBook'), 'Alice Petre');
    assert.equal(ownerOf({ ...KIT, owners: { roles: { programBook: { name: 'Sam Example' } } } }, {}, 'programBook'), 'Sam Example');
    const c = clone(SAMPLE);
    c.ownersOverride = { programBook: 'Alice Petre' };
    assert.match(generate(c, KIT, { only: ['E-RUN-OF-SHOW'] }).emails[0].text, /Bring program books - Alice/);
  });

  test('a template that uses an undefined variable fails loudly', () => {
    const kit = { ...KIT, templates: new Map(KIT.templates) };
    kit.templates.set('E-AMPLIFY', { ...KIT.templates.get('E-AMPLIFY'), body: ['{{no_such_var}}'] });
    assert.throws(() => generate(SAMPLE, kit, { only: ['E-AMPLIFY'] }), /unknown variable \{\{no_such_var\}\}/);
  });
});

describe('cycle validation', () => {
  test('lists every problem', () => {
    assert.throws(() => validateCycle({}), (e) => /iso:/.test(e.message) && /sender/.test(e.message) && /venue\.name/.test(e.message) && /rehearsals/.test(e.message));
  });
  test('rejects a bad kind, a rehearsal after the concert, a duplicate, and an all-skipped list', () => {
    const base = clone(SAMPLE);
    assert.throws(() => validateCycle({ ...base, rehearsals: [{ iso: '2026-10-13', kind: 'party' }] }), /kind must be one of/);
    assert.throws(() => validateCycle({ ...base, rehearsals: [{ iso: '2026-12-10' }] }), /before the concert/);
    assert.throws(() => validateCycle({ ...base, rehearsals: [{ iso: '2026-10-13' }, { iso: '2026-10-13' }] }), /listed twice/);
    assert.throws(() => validateCycle({ ...base, rehearsals: [{ iso: '2026-10-13', skipped: true }] }), /no non-skipped rehearsal/);
    assert.throws(() => validateCycle({ ...base, rehearsals: [{ iso: '2026-02-30' }] }), /not a real calendar date/);
  });
  test('rehearsals are sorted; a list with no dress entry means NO dress rehearsal (never concert - 1 day)', () => {
    const c = clone(SAMPLE);
    c.rehearsals = c.rehearsals.filter((r) => r.kind !== 'dress').reverse();
    const e = generate(c, KIT, { only: ['E-DRESS-CONCERT-ORDER'] }).emails[0];
    assert.ok(!/dress rehearsal/i.test(e.text));
    assert.match(e.file, /send-12\.09 JHO concert details email/);
    assert.equal(e.sendIso, '2026-11-28', 'from the real last rehearsal (12/1), not a dress invented on 12/8');
  });
  test('variant, rehearsal.weekday and sectionalsIndex are validated', () => {
    assert.throws(() => validateCycle({ ...clone(SAMPLE), variant: 'winter' }), /variant must be/);
    assert.throws(() => validateCycle({ ...clone(SAMPLE), rehearsal: { weekday: 'Funday' } }), /rehearsal\.weekday/);
    const c = clone(SAMPLE);
    c.rehearsals.forEach((r) => { if (r.kind === 'sectionals') r.kind = 'regular'; });
    c.rehearsal.sectionalsIndex = 99;
    assert.throws(() => validateCycle(c), /sectionalsIndex 99/);
    c.rehearsal.sectionalsIndex = 8; // the 8th non-skipped rehearsal is the dress rehearsal
    assert.throws(() => validateCycle(c), /points at the dress rehearsal/);
  });
});

describe('docx files', () => {
  const { emails } = generate(SAMPLE, KIT, { only: [...DEFAULT_TYPES, 'E-DONATION-DRIVE'] });

  test('every generated docx is a valid package: zip magic, content types, well-formed parts, CRCs, hyperlink rels', () => {
    for (const e of emails) {
      const buf = buildDocx(e.blocks, { title: e.file });
      assert.equal(buf.readUInt32LE(0), 0x04034b50, 'zip magic');
      const parts = readZip(buf); // verifies CRCs
      for (const name of ['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/_rels/document.xml.rels', 'word/styles.xml', 'word/numbering.xml']) {
        assert.ok(parts.has(name), `${e.id}: missing ${name}`);
        assertWellFormed(parts.get(name).toString('utf8'), `${e.id} ${name}`);
      }
      assert.match(parts.get('[Content_Types].xml').toString(), /wordprocessingml\.document\.main\+xml/);
      const doc = parts.get('word/document.xml').toString();
      const rels = parts.get('word/_rels/document.xml.rels').toString();
      for (const m of doc.matchAll(/<w:hyperlink r:id="([^"]+)"/g)) assert.ok(rels.includes(`Id="${m[1]}"`), `${e.id}: hyperlink ${m[1]} has no relationship`);
    }
  });

  test('text reads back: the checklist, header and body survive the round trip, including emoji and tabs', () => {
    const e = emails.find((x) => x.id === 'E-REHEARSAL-ORDER-2026-10-13');
    const back = readDocx(buildDocx(e.blocks));
    assert.match(back.text, /AUTHOR CHECKLIST/);
    assert.match(back.text, /Subject: 10\/13 JHO Rehearsal Order/);
    assert.match(back.text, /7:15pm\tTune\/Announcements/);
    assert.match(back.text, /👋Recruitment/);
    assert.match(back.text, /\[\[ALEX FILLS IN: intro text/);
  });

  test('a blank is highlighted yellow and bold so it cannot be missed', () => {
    const xml = readDocx(buildDocx(emails.find((x) => x.id === 'E-INTEREST').blocks)).documentXml;
    assert.match(xml, /<w:rPr><w:b\/><w:highlight w:val="yellow"\/><\/w:rPr><w:t xml:space="preserve">\[\[ALEX FILLS IN/);
  });

  test('inline markup: bold, italic, links, autolinks, blanks, and underscores inside words are left alone', () => {
    const r = parseInline('**b** _i_ [t](https://x.test/a_b_c) <a@b.org> [[X FILLS IN: y]] snake_case_name');
    assert.deepEqual(r.filter((x) => x.bold && !x.highlight).map((x) => x.text), ['b']);
    assert.deepEqual(r.filter((x) => x.italic).map((x) => x.text), ['i']);
    assert.deepEqual(r.filter((x) => x.link).map((x) => [x.text, x.link]), [['t', 'https://x.test/a_b_c'], ['a@b.org', 'mailto:a@b.org']]);
    assert.ok(r.some((x) => x.highlight && x.text === '[[X FILLS IN: y]]'));
    assert.ok(r.map((x) => x.text).join('').endsWith('snake_case_name'));
  });

  test('XML-hostile text is escaped and the zip layer detects corruption', () => {
    const buf = buildDocx([{ type: 'p', text: 'a & b < c > "d" \u0001' }]);
    const back = readDocx(buf);
    assert.equal(back.paragraphs[0], 'a & b < c > "d" ');
    assertWellFormed(back.documentXml, 'hostile');
    const bad = Buffer.from(buf);
    bad[60] ^= 0xff; // inside the first part's compressed data
    assert.throws(() => readZip(bad));
    assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926, 'CRC-32 check value');
    assert.equal(readZip(zip([{ name: 'a.txt', data: 'hello' }])).get('a.txt').toString(), 'hello');
  });

  test('output is deterministic: the same cycle gives byte-identical files', () => {
    const a = buildDocx(emails[0].blocks);
    assert.ok(a.equals(buildDocx(emails[0].blocks)));
  });
});

describe('CLI: arguments and --out', () => {
  test('parseArgs: required --data, unknown flags and missing values are errors; --replace needs --upload', () => {
    assert.throws(() => parseArgs([]), /--data/);
    assert.throws(() => parseArgs(['--data', 'x', '--nope']), /unknown argument/);
    assert.throws(() => parseArgs(['--data']), /needs a value/);
    assert.throws(() => parseArgs(['--data', 'x', '--replace']), /--replace only makes sense with --upload/);
    assert.deepEqual(parseArgs(['--data', 'x', '--only', 'A, B', '--upload', '--dry-run']).only, ['A', 'B']);
  });

  test('default folder is pr/<YYYYMMDD>_Concert/emails', () => {
    assert.equal(defaultOutDir('2026-12-09', '/r'), path.join('/r', 'pr', '20261209_Concert', 'emails'));
  });

  test('--out must be inside the repo, have no "..", and not be inside design-system/', async () => {
    const { repo } = await fakeRepo();
    await assert.rejects(resolveOutDir('pr/../x', { repo }), /"\.\."/);
    await assert.rejects(resolveOutDir(`${repo}/../elsewhere`, { repo }), /"\.\."/);
    await assert.rejects(resolveOutDir(os.tmpdir(), { repo }), /inside the repo/);
    await assert.rejects(resolveOutDir(path.join(repo, 'elsewhere'), { repo }), /under <repo>\/pr\//, 'inside the repo but outside pr/ is refused, not just warned');

    await assert.rejects(resolveOutDir(repo, { repo }), /inside the repo/);
    await assert.rejects(resolveOutDir(path.join(repo, 'design-system', 'emails'), { repo }), /design-system/);
    await assert.rejects(resolveOutDir('', { repo }), /folder path/);
    const outside = await tmp('jho-outside-');
    await symlink(outside, path.join(repo, 'link'));
    await assert.rejects(resolveOutDir(path.join(repo, 'link', 'x'), { repo }), /inside the repo/, 'a symlink out of the repo is followed and refused');
    assert.match(await resolveOutDir(path.join(repo, 'pr', 'new', 'emails'), { repo }), /pr\/new\/emails$/);
  });
});

/* ---------- Drive fakes ---------- */

const PARENT = 'PARENT-2627';
const FOLDERS = { patterns: { seasonConcertParent: { ids: { '2026-2027': PARENT } } } };

/** A fake Drive: children by parent id; records every call. Uploads are POST/PATCH to /upload/. */
function fakeDrive({ children = {} } = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method ?? 'GET';
    const rec = { method, path: u.pathname, url: String(url) };
    calls.push(rec);
    const reply = (obj) => ({ ok: true, status: 200, text: async () => JSON.stringify(obj) });
    if (method === 'GET' && u.pathname === '/drive/v3/files') {
      const parent = /'([^']+)' in parents/.exec(u.searchParams.get('q'))[1];
      return reply({ files: children[parent] ?? [] });
    }
    if (u.pathname.startsWith('/upload/drive/v3/files')) {
      const body = Buffer.from(init.body);
      const text = body.toString('latin1');
      rec.metadata = JSON.parse(/\r\n\r\n(\{[^\r]*\})\r\n--/.exec(text)[1]);
      rec.fileMime = /--jho-[0-9a-f]+\r\nContent-Type: ([^\r]+)\r\n\r\nPK/.exec(text)?.[1];
      rec.startsWithZip = text.includes('\r\n\r\nPK');
      return reply({ id: `NEW-${calls.length}`, name: rec.metadata.name });
    }
    throw new Error(`unexpected request ${method} ${url}`);
  };
  return { fetch, calls, writes: () => calls.filter((c) => c.method !== 'GET') };
}
const token = async () => 'fake-token';
const quiet = () => { const chunks = []; return { write: (s) => { chunks.push(s); return true; }, text: () => chunks.join('') }; };
const CONCERT = { id: 'FOLDER-DEC9', name: 'December 9 2026 Concert', mimeType: FOLDER_MIME };

describe('CLI: writing and uploading', () => {
  test('default run writes every .docx locally into pr/<date>/emails and prints the list; no Drive call', async () => {
    const { repo, data } = await fakeRepo();
    const out = quiet();
    const drive = fakeDrive();
    const { code, report } = await run(['--data', data], { repo, fetch: drive.fetch, token, folders: FOLDERS, stdout: out, stderr: quiet() });
    assert.equal(code, 0);
    const dir = path.join(repo, 'pr', '20261209_Concert', 'emails');
    const files = (await readdir(dir)).sort();
    assert.equal(files.length, 15);
    assert.deepEqual(files, report.emails.map((e) => e.file).sort());
    assert.ok(files.every((f) => f.endsWith('.docx')));
    assert.equal(drive.calls.length, 0, 'no network without --upload');
    assert.match(out.text(), /Wrote 15 draft\(s\)/);
    assert.match(out.text(), /E-REHEARSAL-ORDER-2026-10-13/);
    for (const f of files) readDocx(await readFile(path.join(dir, f))); // opens and parses
  });

  test('--dry-run writes nothing at all', async () => {
    const { repo, data } = await fakeRepo();
    const { code } = await run(['--data', data, '--dry-run'], { repo, stdout: quiet(), stderr: quiet() });
    assert.equal(code, 0);
    await assert.rejects(readdir(path.join(repo, 'pr')), /ENOENT/);
  });

  test('--upload --dry-run makes no POST/PATCH and writes no local file; it reports would-upload', async () => {
    const { repo, data } = await fakeRepo();
    const drive = fakeDrive({ children: { [PARENT]: [CONCERT], 'FOLDER-DEC9': [] } });
    const out = quiet();
    const { code, report } = await run(['--data', data, '--upload', '--dry-run'], { repo, fetch: drive.fetch, token, folders: FOLDERS, stdout: out, stderr: quiet() });
    assert.equal(code, 0);
    assert.deepEqual(drive.writes(), [], 'a dry run must not write to Drive');
    assert.equal(report.upload.length, 15);
    assert.ok(report.upload.every((r) => r.status === 'would-upload'));
    await assert.rejects(readdir(path.join(repo, 'pr')), /ENOENT/);
    assert.match(out.text(), /would-upload/);
  });

  test('--upload sends each .docx, as a .docx, into the resolved concert folder (and no other)', async () => {
    const { repo, data } = await fakeRepo();
    const other = { id: 'FOLDER-OTHER', name: 'December 10 2025 Concert', mimeType: FOLDER_MIME };
    const drive = fakeDrive({ children: { [PARENT]: [other, CONCERT], 'FOLDER-DEC9': [], 'FOLDER-OTHER': [] } });
    const { code, report } = await run(['--data', data, '--upload', '--only', 'E-DRESS-CONCERT-ORDER,E-RUN-OF-SHOW'], { repo, fetch: drive.fetch, token, folders: FOLDERS, stdout: quiet(), stderr: quiet() });
    assert.equal(code, 0);
    const posts = drive.writes();
    assert.equal(posts.length, 2);
    for (const p of posts) {
      assert.equal(p.method, 'POST');
      assert.deepEqual(p.metadata.parents, ['FOLDER-DEC9'], 'the concert folder resolved by date, not another concert');
      assert.match(p.metadata.name, /\.docx$/);
      assert.equal(p.fileMime, DOCX_MIME, 'uploaded as Word, not converted');
      assert.ok(p.startsWithZip, 'the body is the docx bytes');
    }
    assert.ok(!drive.calls.some((c) => c.url.includes('FOLDER-OTHER')));
    assert.deepEqual(report.upload.map((r) => r.status), ['uploaded', 'uploaded']);
    assert.equal(report.folder.id, 'FOLDER-DEC9');
  });

  test('a same-named file is skipped (exit 1, nothing written for it) unless --replace, which updates it in place', async () => {
    const { repo, data } = await fakeRepo();
    const name = '2026.12.05 send-12.08 and 12.09 JHO dress and concert order email.docx';
    const children = { [PARENT]: [CONCERT], 'FOLDER-DEC9': [{ id: 'EXISTING-1', name, mimeType: DOCX_MIME }] };
    const d1 = fakeDrive({ children });
    const errs = quiet();
    const r1 = await run(['--data', data, '--upload', '--only', 'E-DRESS-CONCERT-ORDER'], { repo, fetch: d1.fetch, token, folders: FOLDERS, stdout: quiet(), stderr: errs });
    assert.equal(r1.code, 1);
    assert.equal(r1.report.upload[0].status, 'exists-skipped');
    assert.deepEqual(d1.writes(), []);
    assert.match(errs.text(), /--replace/);
    const d2 = fakeDrive({ children });
    const r2 = await run(['--data', data, '--upload', '--replace', '--only', 'E-DRESS-CONCERT-ORDER'], { repo, fetch: d2.fetch, token, folders: FOLDERS, stdout: quiet(), stderr: quiet() });
    assert.equal(r2.code, 0);
    assert.equal(r2.report.upload[0].status, 'replaced');
    assert.equal(d2.writes()[0].method, 'PATCH');
    assert.match(d2.writes()[0].path, /EXISTING-1$/);
  });

  test('a missing concert folder stops the upload with the Drive message: nothing is created or uploaded', async () => {
    const { repo, data } = await fakeRepo();
    const drive = fakeDrive({ children: { [PARENT]: [{ id: 'X', name: 'December 10 2025 Concert', mimeType: FOLDER_MIME }] } });
    const out = quiet();
    const { code, report } = await run(['--data', data, '--upload', '--only', 'E-RUN-OF-SHOW'], { repo, fetch: drive.fetch, token, folders: FOLDERS, stdout: out, stderr: quiet() });
    assert.equal(code, 1);
    assert.match(report.blocked, /no folder named "December 9 2026 Concert"/);
    assert.match(out.text(), /UPLOAD STOPPED/);
    assert.deepEqual(drive.writes(), []);
    assert.equal(report.upload.length, 0);
  });

  test('an upload error stops the run at that file and is reported', async () => {
    const { repo, data } = await fakeRepo();
    const name = '2026.12.05 send-12.08 and 12.09 JHO dress and concert order email.docx';
    const children = { [PARENT]: [CONCERT], 'FOLDER-DEC9': [{ id: 'G1', name, mimeType: 'application/vnd.google-apps.document' }] };
    const drive = fakeDrive({ children });
    const { code, report } = await run(['--data', data, '--upload', '--only', 'E-DRESS-CONCERT-ORDER,E-RUN-OF-SHOW'], { repo, fetch: drive.fetch, token, folders: FOLDERS, stdout: quiet(), stderr: quiet() });
    assert.equal(code, 1);
    assert.equal(report.upload[0].status, 'error');
    assert.match(report.upload[0].message, /name taken by a non-matching item/);
    assert.equal(report.upload.length, 1, 'nothing after the failure is sent');
    assert.deepEqual(drive.writes(), []);
  });

  test('--only E-DONATION-DRIVE writes only the one-off, under its history file name', async () => {
    const { repo, data } = await fakeRepo();
    const { report } = await run(['--data', data, '--only', 'E-DONATION-DRIVE'], { repo, stdout: quiet(), stderr: quiet() });
    assert.deepEqual(report.emails.map((e) => e.file), ['Donation Drive Announcement Email.docx']);
  });

  test('the CLI never touches the network or sends mail: run() has no mail path and no --send flag', async () => {
    assert.throws(() => parseArgs(['--data', 'x', '--send']), /unknown argument/);
    const src = await readFile(path.join(HERE, 'make-drafts.mjs'), 'utf8') + await readFile(path.join(HERE, 'emails.mjs'), 'utf8');
    assert.ok(!/nodemailer|smtp|gmail\.googleapis|messages\/send|drafts\.create/i.test(src.replace(/NEVER sends/g, '')));
  });
});

/* ---------- review fixes ---------- */

/** Text of a set with the type ids and the legitimate "dress code" removed, for the no-dress checks. */
const noDressText = (emails) => emails.map((e) => e.text + '\n' + e.file).join('\n').replace(/E-DRESS-CONCERT-ORDER/g, '').replace(/[Dd]ress [Cc]ode/g, '');
const hasDressWord = (t) => /\bdress/i.test(t);

const SUMMER = (() => {
  const c = clone(SAMPLE);
  Object.assign(c, {
    iso: '2027-07-11', dayname: 'Sunday', time: '6:00 PM', doors: 'Doors 5:30 PM', variant: 'summer', season: '2026-2027',
    conductor: { name: 'Wenqi Li' }, sender: { name: 'Wenqi Li' },
    venue: { name: 'Travers Park', address: '34-65 78th St, Jackson Heights', parking: false },
    rehearsal: { weekday: 'Tuesday', time: '7:15 PM', location: 'Blessed Sacrament Church', sectionalsIndex: null },
    rehearsals: [{ iso: '2027-06-29', kind: 'regular' }, { iso: '2027-07-06', kind: 'regular' }],
    interestForm: {},
  });
  return c;
})();

describe('summer / Sunday concert (no dress rehearsal)', () => {
  const { emails } = generate(SUMMER, KIT, { only: [...DEFAULT_TYPES, 'E-DONATION-DRIVE'] });
  const get = (id) => emails.find((e) => e.id === id);

  test('a Sunday concert is a summer cycle even without variant: no dress string anywhere', () => {
    assert.ok(!hasDressWord(noDressText(emails)), 'no dress rehearsal text, titles or file names');
    const noVariant = clone(SUMMER);
    delete noVariant.variant;
    assert.ok(!hasDressWord(noDressText(generate(noVariant, KIT).emails)));
    assert.equal(weekdayOf('2027-07-11'), 'Sunday');
  });

  test('send dates come from the real rehearsals, never a fake dress on concert - 1 day', () => {
    assert.equal(get('E-DRESS-CONCERT-ORDER').sendIso, '2027-07-03', 'Saturday before the last rehearsal (7/6)');
    assert.equal(get('E-DRESS-CONCERT-ORDER').file, '2027.07.03 send-07.11 JHO concert details email.docx');
    assert.equal(get('E-RUN-OF-SHOW').sendIso, '2027-07-03');
    assert.equal(get('E-REHEARSAL-ORDER-2027-06-29').sendIso, '2027-06-26');
    assert.equal(get('E-REHEARSAL-ORDER-2027-07-06').sendIso, '2027-07-03');
    assert.equal(get('E-ROSTER-SHEETMUSIC').sendIso, '2027-06-15');
    assert.equal(get('E-THANKYOU').sendIso, '2027-07-12');
    assert.ok(!emails.some((e) => /2027-07-10|07\.10/.test(`${e.sendIso} ${e.file}`)), 'the Saturday before a concert-1-day "dress" must not appear');
  });

  test('the concert-details email has the summer subject and body; rehearsal orders are NEW; no sectionals', () => {
    const t = get('E-DRESS-CONCERT-ORDER').text;
    assert.match(t, /Subject: IMPORTANT: 7\/11 JHO Concert Details \(Travers Park\)/);
    assert.match(t, /Concert week! Please remember that the concert is at Travers Park \(not Blessed Sacrament Church\) on Sun 7\/11/);
    assert.match(t, /Call for the concert on Sun\. 7\/11/);
    assert.ok(!/Conductor’s Corner/.test(t.split('Dear')[1]), 'no dress rehearsal order');
    assert.equal(emails.filter((e) => e.type === 'E-REHEARSAL-ORDER').length, 2);
    assert.ok(emails.filter((e) => e.type === 'E-REHEARSAL-ORDER').every((e) => e.isNew));
    assert.ok(!/sectionals/i.test(emails.map((e) => e.text).join('\n')));
  });

  test('the run of show has a concert-only title and no dress lines', () => {
    const t = get('E-RUN-OF-SHOW').text;
    assert.match(t, /Sunday, 7\/11\/2027 \(concert\)/);
    assert.match(t, /Before the concert:/);
    assert.ok(!/Dress Rehearsal/.test(t));
  });

  test('a dress entry in a summer cycle is refused rather than silently used', () => {
    const c = clone(SUMMER);
    c.rehearsals.push({ iso: '2027-07-09', kind: 'dress' });
    assert.throws(() => generate(c, KIT), /no dress rehearsal/);
  });

  test('sectionalsIndex does not create sectionals in a summer cycle', () => {
    const c = clone(SUMMER);
    c.rehearsal.sectionalsIndex = 1;
    assert.ok(!/sectionals/i.test(generate(c, KIT).emails.map((e) => e.text).join('\n')));
  });
});

describe('rehearsal weekday and time come from cycle.json', () => {
  const MON = (() => {
    const c = clone(SAMPLE);
    c.rehearsal = { weekday: 'Monday', time: '7:30 PM', location: 'TRCS', sectionalsIndex: 4 };
    c.rehearsals = [{ iso: '2026-10-12' }, { iso: '2026-10-19' }, { iso: '2026-10-26' }, { iso: '2026-11-02' }, { iso: '2026-11-09' }, { iso: '2026-12-07', kind: 'dress' }];
    return c;
  })();
  const { emails } = generate(MON, KIT);
  const get = (id) => emails.find((e) => e.id === id);

  test('the agenda is computed from the start time: 7:30pm start, not the old hard-coded 7:15/7:20/8:00', () => {
    const t = get('E-REHEARSAL-ORDER-2026-10-19').text;
    assert.match(t, /7:30pm\tTune\/Announcements\n7:35pm\t\[\[ALEX FILLS IN: piece or segment\]\]\n8:15pm\t.*\n8:45pm\tBREAK\n9:00pm\t.*\n9:30pm\t/);
    assert.ok(!/7:15pm|7:20pm|9:45pm/.test(t));
    assert.match(t, /TRCS security will start allowing players in starting at 6:45pm/);
  });

  test('general info, interest and run of show use the weekday and hours, not Tuesday 7:15-9:45', () => {
    const gi = get('E-GENERAL-INFO-REMINDERS').text;
    assert.match(gi, /Mondays from 7:30-10:00pm, doors open no earlier than 6:45pm/);
    assert.ok(!/Tuesday|7:15/.test(gi));
    assert.match(get('E-INTEREST').text, /Save the dates for Monday evening rehearsals/);
    assert.match(get('E-RUN-OF-SHOW').text, /Dress Rehearsal: from 7:30-10:00pm/);
    const dress = get('E-DRESS-CONCERT-ORDER').text;
    assert.match(dress, /7:30pm\tTune\/Announcements/);
    assert.match(dress, /10:00pm\tEND \(pack up\/leave by 10:15pm\)/);
  });

  test('sectionalsIndex marks the sectionals rehearsal when none is marked (index over non-skipped rehearsals)', () => {
    assert.match(get('E-REHEARSAL-ORDER-2026-11-02').text, /Subject: 11\/2 JHO Rehearsal Order \(sectionals\)/);
    assert.ok(!/sectionals/i.test(get('E-REHEARSAL-ORDER-2026-10-26').text));
  });

  test('rehearsal.time null: visible blanks instead of a silent 7:15pm default', () => {
    const c = clone(SAMPLE);
    c.rehearsal.time = null;
    const g = generate(c, KIT).emails;
    const t = g.find((e) => e.id === 'E-REHEARSAL-ORDER-2026-10-13').text;
    assert.match(t, /\[\[ALEX FILLS IN: rehearsal start time \(set rehearsal\.time in cycle\.json\)\]\]\tTune\/Announcements/);
    assert.ok(!/7:15|7:20|9:15/.test(t));
    assert.match(t, /FILLS IN: doors note for the rehearsal space/);
    assert.match(g.find((e) => e.type === 'E-GENERAL-INFO-REMINDERS').text, /FILLS IN: rehearsal hours/);
    assert.match(g.find((e) => e.type === 'E-RUN-OF-SHOW').text, /FILLS IN: rehearsal hours/);
    assert.ok(!/7:15|9:45/.test(g.map((e) => e.text).join('\n')));
  });

  test('a rehearsal on a different weekday than rehearsal.weekday is flagged', () => {
    const c = clone(MON);
    c.rehearsal.weekday = 'Thursday';
    assert.match(generate(c, KIT).warnings.join('\n'), /not a Thursday/);
  });
});

describe('run of show times come from cycle.json', () => {
  test('no hard-coded 6:15/6:45/7:35/7:40 or ~7pm: derived from time, doors, musicianDoors and lcArrival, else blank', () => {
    const c = clone(SAMPLE);
    Object.assign(c, { time: '8:00 PM', doors: 'Doors 7:15 PM', musicianDoors: '6:00 PM', callTime: '6:45 PM', lcArrival: '5:30 PM' });
    const t = generate(c, KIT, { only: ['E-RUN-OF-SHOW'] }).emails[0].text;
    assert.match(t, /call is 6:45pm/);
    assert.match(t, /5:30pm: LC arrives/);
    assert.match(t, /6pm: Musicians start to arrive/);
    assert.match(t, /7:15pm: .*doors open to the audience/);
    assert.match(t, /8pm-.*Concert Program/);
    assert.match(t, /8pm-8:05pm: Intro acknowledgements/);
    assert.ok(!/6-6:15|6:30-6:45|6:45-7:00|7:35|7:40/.test(t));
    const noDoors = clone(SAMPLE);
    noDoors.doors = null;
    const blank = generate(noDoors, KIT, { only: ['E-RUN-OF-SHOW'] }).emails[0].text;
    assert.match(blank, /FILLS IN: LC arrival time/);
    assert.match(blank, /FILLS IN: time doors open for the audience/);
    assert.ok(!/~7pm/.test(generate(SAMPLE, KIT, { only: ['E-DRESS-CONCERT-ORDER'] }).emails[0].text));
  });

  test('the ushers line uses the audience doors time', () => {
    const c = clone(SAMPLE);
    c.doors = 'Doors 7:00 PM';
    assert.match(generate(c, KIT, { only: ['E-DRESS-CONCERT-ORDER'] }).emails[0].text, /collecting donations \(around 7pm\)/);
  });
});

describe('titles, owners and initials', () => {
  test('conductor titles come from the people config, and "Assistant Conductor & Conductor" never appears', () => {
    const w = clone(SAMPLE);
    w.sender = { name: 'Wenqi Li' };
    const a = generate(w, KIT, { only: ['E-GENERAL-INFO-REMINDERS', 'E-THANKYOU'] }).emails;
    assert.match(a[0].text, /Artistic Director & Conductor: Alex Wen/);
    assert.match(a[0].text, /Assistant Conductor: Wenqi Li/);
    assert.match(a[1].text, /Wenqi Li\nAssistant Conductor\nJackson Heights Orchestra/);
    const x = clone(SAMPLE);
    x.conductor = { name: 'Wenqi Li', title: 'Artistic Director' }; // a wrong title in cycle.json is not trusted
    const b = generate(x, KIT, { only: ['E-GENERAL-INFO-REMINDERS', 'E-THANKYOU'] }).emails;
    assert.match(b[0].text, /\nConductor: Wenqi Li\n/);
    assert.ok(!/Assistant Conductor & Conductor|Artistic Director & Conductor: Wenqi/.test(b[0].text));
    assert.ok(!/Assistant Conductor: Wenqi/.test(b[0].text), 'the conductor is not also listed as assistant');
    assert.match(b[1].text, /Alex Wen\nArtistic Director\n/);
  });

  test('fill-in labels name the sender and the design owner from config, not hard-coded Alex/Chad', () => {
    const c = clone(SAMPLE);
    c.sender = { name: 'Sam Example' };
    c.conductor = { name: 'Sam Example' };
    c.ownersOverride = { design: 'Dana Example' };
    const g = generate(c, KIT, { only: ['E-ROSTER-SHEETMUSIC', 'E-AMPLIFY', 'E-DRESS-CONCERT-ORDER'] }).emails;
    assert.ok(g.every((e) => !/ALEX|CHAD|WENQI/.test(e.text)), 'no hard-coded person in a marker');
    const by = (t) => g.find((e) => e.type === t);
    assert.match(by('E-ROSTER-SHEETMUSIC').text, /SAM FILLS IN: intro/);
    assert.match(by('E-AMPLIFY').text, /DANA FILLS IN/);
    assert.match(by('E-AMPLIFY').text, /Dana\s*$/);
    assert.match(by('E-DRESS-CONCERT-ORDER').text, /DANA FILLS IN: Facebook post link/);
    assert.match(by('E-DRESS-CONCERT-ORDER').text, /SAM FILLS IN: absence/);
    assert.match(by('E-ROSTER-SHEETMUSIC').file, / SE send-12\.09 /);
  });

  test('initials take the first code point, so emoji and non-BMP names give valid files', async () => {
    const c = clone(SAMPLE);
    c.sender = { name: '😀 Smith' };
    c.conductor = { name: '😀 Smith' };
    const e = generate(c, KIT, { only: ['E-ROSTER-SHEETMUSIC'] }).emails[0];
    assert.match(e.file, /^2026\.09\.29 😀S send-12\.09 Roster and Sheet Music\.docx$/u);
    assert.ok(!/[\ud800-\udfff]/.test(e.file.replace(/[\ud800-\udbff][\udc00-\udfff]/g, '')), 'no lone surrogate');
    const { repo, data } = await fakeRepo(c);
    const r = await run(['--data', data, '--only', 'E-ROSTER-SHEETMUSIC'], { repo, stdout: quiet(), stderr: quiet() });
    assert.equal(r.code, 0);
    assert.ok((await readdir(path.join(repo, 'pr', '20261209_Concert', 'emails'))).includes(e.file));
  });
});

describe('gap and year rules', () => {
  test('the "(NO rehearsal on ...)" suffix is not added to the first rehearsal when a skipped date precedes it', () => {
    const c = clone(SAMPLE);
    c.rehearsals.unshift({ iso: '2026-10-06', kind: 'regular', skipped: true, note: 'venue closed' });
    const g = generate(c, KIT).emails;
    assert.ok(!/NO rehearsal/.test(g.find((e) => e.id === 'E-REHEARSAL-ORDER-2026-10-13').text.split('Dear')[0]));
    assert.match(g.find((e) => e.id === 'E-REHEARSAL-ORDER-2026-12-01').text, /NO rehearsal on 11\/24/, 'a gap after the first rehearsal still counts');
  });

  test('no literal year leaks: every 20xx in the output comes from cycle.json or a computed date (two different years)', () => {
    const years = (c) => new Set(JSON.stringify(c).match(/20\d\d/g));
    const wed = (start) => { let d = start; while (weekdayOf(d) !== 'Wednesday') d = addDays(d, 1); return d; };
    const c2 = clone(SAMPLE);
    const iso = wed('2031-05-12');
    Object.assign(c2, { iso, season: '2030-2031', interestForm: {} });
    c2.rehearsals = [0, 1, 2, 3, 4, 5, 6].map((k) => ({ iso: addDays(iso, -1 - 7 * (6 - k)), kind: k === 6 ? 'dress' : 'regular' }));
    for (const c of [SAMPLE, c2]) {
      const g = generate(c, KIT, { only: [...DEFAULT_TYPES, 'E-DONATION-DRIVE'] }).emails;
      const allowed = years(c);
      g.forEach((e) => { if (e.sendIso) allowed.add(e.sendIso.slice(0, 4)); });
      const found = new Set(g.map((e) => e.text + e.file).join('\n').match(/\b20\d\d\b/g));
      for (const y of found) assert.ok(allowed.has(y), `year ${y} appears in the output but not in cycle.json or a computed send date`);
    }
  });
});

describe('links and markup safety', () => {
  test('only http(s) and mailto links become hyperlinks; javascript:, file: and smb: never do', () => {
    for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'smb://host/share', 'data:text/html,x', 'JaVaScRiPt:alert(1)', 'ftp://x.test/a']) {
      assert.equal(cleanUrl(bad), '', bad);
      assert.ok(parseInline(`[click](${bad})`).every((x) => !x.link), `${bad}: no link`);
    }
    const c = clone(SAMPLE);
    c.links.facebook = 'javascript:alert(1)';
    c.links.generalInfo = 'file:///etc/passwd';
    c.links.sheetMusic = 'smb://evil/share';
    c.venue.mapsUrl = 'javascript:void(0)';
    const g = generate(c, KIT, { only: ['E-DRESS-CONCERT-ORDER', 'E-ROSTER-SHEETMUSIC'] });
    for (const e of g.emails) {
      const d = readDocx(buildDocx(e.blocks));
      assert.ok(d.links.every((u) => /^(https?:\/\/|mailto:)/.test(u)), `link targets: ${d.links.join(' ')}`);
      assert.ok(!/javascript|file:|smb:/i.test(d.files.get('word/_rels/document.xml.rels').toString()));
    }
    assert.match(g.emails.find((e) => e.type === 'E-DRESS-CONCERT-ORDER').text, /CHAD FILLS IN: Facebook post link/, 'a refused template link becomes a visible blank');
    assert.match(g.emails.find((e) => e.type === 'E-ROSTER-SHEETMUSIC').text, /FILLS IN: link to the sheet music folder/);
    assert.match(g.warnings.join('\n'), /links\.facebook is not a usable http\(s\) URL/);
    assert.ok(!g.warnings.join('\n').includes('javascript'), 'the bad value is not echoed');
  });

  test('a URL containing ")" survives as one hyperlink (percent-encoded), in merged data and in angle-bracket form', () => {
    const c = clone(SAMPLE);
    c.links.generalInfo = 'https://en.example.org/wiki/Poeme_(Chausson)?a=1';
    const d = readDocx(buildDocx(generate(c, KIT, { only: ['E-ROSTER-SHEETMUSIC'] }).emails[0].blocks));
    assert.ok(d.links.includes('https://en.example.org/wiki/Poeme_%28Chausson%29?a=1'), d.links.join(' '));
    const r = parseInline('[w](<https://x.test/a_(b)>) and [v](https://x.test/c_(d))');
    assert.deepEqual(r.filter((x) => x.link).map((x) => x.link), ['https://x.test/a_(b)', 'https://x.test/c_(d)']);
  });

  test('cycle.json data is never parsed as markup or as a blank marker', () => {
    const c = clone(SAMPLE);
    const sneaky = 'Piece _with_ **bold** [[ALEX FILLS IN: sneaky]] [link](https://evil.test) <b@c.org>';
    c.repertoire[0].work = sneaky;
    c.repertoire[0].composer = 'A_B*C';
    c.venue.name = 'Church [of] (the) *Stars*';
    c.rehearsals.find((r) => r.iso === '2026-10-20').note = 'note with ]] and [[ marker';
    c.soloists[0].name = 'Pat **Star**';
    const g = generate(c, KIT, { only: ['E-ROSTER-SHEETMUSIC', 'E-REHEARSAL-ORDER-2026-10-20', 'E-DRESS-CONCERT-ORDER'] }).emails;
    const roster = g[0];
    assert.ok(roster.text.includes(`A_B*C, ${sneaky}`.replace('A_B*C', 'A_B*C'.toUpperCase())), 'the title shows literally');
    assert.ok(!roster.blanks.some((b) => /sneaky/.test(b)), 'a "[[" in a title is not a blank for the author');
    const d = readDocx(buildDocx(roster.blocks));
    assert.ok(!d.links.includes('https://evil.test') && !d.links.includes('mailto:b@c.org'), 'no link from data');
    assert.ok(!/<w:i\/><w:t[^>]*>with</.test(d.documentXml), 'underscores in a title do not italicise');
    assert.match(roster.text, /Pat \*\*Star\*\*/);
    const o = g.find((e) => e.id.endsWith('10-20'));
    assert.match(o.text, /note with \]\] and \[\[ marker/);
    for (const e of g) for (const b of e.blanks) assert.match(b, /FILLS IN|NEW/, `unexpected blank: ${b}`);
    assert.match(g.find((e) => e.type === 'E-DRESS-CONCERT-ORDER').text, /Church \[of\] \(the\) \*Stars\*/);
    assert.equal(mdEsc('a_b[c](d)*<e>`'), 'a\\_b\\[c\\]\\(d\\)\\*\\<e\\>\\`');
  });

  test('coordinator data is escaped in the order block', () => {
    const c = clone(SAMPLE);
    c.coordinators = [{ role: 'Role_x', name: '[[Name]]', instrument: 'vn_1' }];
    const t = generate(c, KIT, { only: ['E-REHEARSAL-ORDER-2026-10-13'] }).emails[0];
    assert.match(t.text, /Role_x: \[\[Name\]\] \(vn_1\)/);
    assert.ok(!t.blanks.includes('Name'));
  });
});

describe('local writes and messages', () => {
  test('safeWrite refuses a symlink leaf (to a file elsewhere) and does not write through it', async () => {
    const dir = await tmp('jho-safewrite-');
    const victim = path.join(dir, 'victim.txt');
    await writeFile(victim, 'keep me');
    const link = path.join(dir, 'link.docx');
    await symlink(victim, link);
    await assert.rejects(safeWrite(link, Buffer.from('x')), /symlink/);
    assert.equal(await readFile(victim, 'utf8'), 'keep me');
    await symlink(path.join(dir, 'dangling-target'), path.join(dir, 'dangling.docx'));
    await assert.rejects(safeWrite(path.join(dir, 'dangling.docx'), Buffer.from('x')), /symlink/);
    await safeWrite(path.join(dir, 'ok.docx'), Buffer.from('fine'));
    await safeWrite(path.join(dir, 'ok.docx'), Buffer.from('again'));
    assert.equal(await readFile(path.join(dir, 'ok.docx'), 'utf8'), 'again', 'a regular file is overwritten');
  });

  test('run() refuses to write a draft through a symlink planted at the target name', async () => {
    const { repo, data } = await fakeRepo();
    const dir = path.join(repo, 'pr', '20261209_Concert', 'emails');
    await mkdir(dir, { recursive: true });
    const victim = path.join(repo, 'victim.txt');
    await writeFile(victim, 'keep me');
    await symlink(victim, path.join(dir, 'Donation Drive Announcement Email.docx'));
    await assert.rejects(run(['--data', data, '--only', 'E-DONATION-DRIVE'], { repo, stdout: quiet(), stderr: quiet() }), /symlink/);
    assert.equal(await readFile(victim, 'utf8'), 'keep me');
  });

  test('--out outside pr/ is refused even inside the repo', async () => {
    const { repo, data } = await fakeRepo();
    await assert.rejects(run(['--data', data, '--out', path.join(repo, 'content')], { repo, stdout: quiet(), stderr: quiet() }), /under <repo>\/pr\//);
  });

  test('bad JSON in --data gives a fixed message without file content; a missing file does too', async () => {
    const { repo } = await fakeRepo();
    const bad = path.join(repo, 'bad.json');
    await writeFile(bad, '{"secret": "TOP-SECRET-VALUE", oops');
    await assert.rejects(run(['--data', bad], { repo, stdout: quiet(), stderr: quiet() }), (e) => /is not valid JSON/.test(e.message) && !/TOP-SECRET|oops/.test(e.message));
    await assert.rejects(run(['--data', path.join(repo, 'nope.json')], { repo, stdout: quiet(), stderr: quiet() }), /cannot read .*ENOENT/);
  });

  test('names echoed to the terminal have control and bidi characters stripped', async () => {
    assert.equal(plain('a\u001b[31mb\nc‮d\u0085e'), 'a[31mbcde');
    const c = clone(SAMPLE);
    c.sender = { name: 'Alex\u001b[2J Wen‮' };
    const { repo, data } = await fakeRepo(c);
    const err = quiet();
    const out = quiet();
    await run(['--data', data, '--only', 'E-RUN-OF-SHOW'], { repo, stdout: out, stderr: err });
    assert.ok(!/[\u001b‮]/.test(err.text() + out.text()));
  });

  test('upload lists the concert folder once, not once per file; a dry run that would skip exits 1 like the real run', async () => {
    const { repo, data } = await fakeRepo();
    const name = '2026.12.05 send-12.08 and 12.09 JHO dress and concert order email.docx';
    const drive = fakeDrive({ children: { [PARENT]: [CONCERT], 'FOLDER-DEC9': [{ id: 'E1', name, mimeType: DOCX_MIME }] } });
    const only = 'E-DRESS-CONCERT-ORDER,E-RUN-OF-SHOW,E-AMPLIFY';
    const r = await run(['--data', data, '--upload', '--dry-run', '--only', only], { repo, fetch: drive.fetch, token, folders: FOLDERS, stdout: quiet(), stderr: quiet() });
    assert.equal(drive.calls.filter((c) => c.url.includes('%27FOLDER-DEC9%27') || c.url.includes("'FOLDER-DEC9'") || c.url.includes('FOLDER-DEC9')).length, 1, 'one listing of the concert folder');
    assert.deepEqual(r.report.upload.map((x) => x.status), ['would-skip-exists', 'would-upload', 'would-upload']);
    assert.equal(r.code, 1);
    const d2 = fakeDrive({ children: { [PARENT]: [CONCERT], 'FOLDER-DEC9': [] } });
    await run(['--data', data, '--upload', '--only', only], { repo, fetch: d2.fetch, token, folders: FOLDERS, stdout: quiet(), stderr: quiet() });
    assert.equal(d2.calls.filter((c) => c.method === 'GET' && c.url.includes('FOLDER-DEC9')).length, 1, 'real uploads also list once');
    assert.equal(d2.writes().length, 3);
  });
});
