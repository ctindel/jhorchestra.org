// Why: the footer renders owner-entered jho-data (links, programNotes) as HTML on the public site.
// These tests fail if a javascript: URL, markup in a label, or a malformed value could reach the page,
// and if the data-only contract (new link types need no footer edit) is broken.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
// Copies of the footer's own helpers (needed by the extras block).
const prelude = `
  const window = { location: { protocol: 'https:', origin: 'https://site.example' } };
  function escapeHTML(v){ if(v===null||v===undefined) return ""; return String(v).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#039;"); }
  function cleanText(v){ if(v===null||v===undefined) return ""; if(typeof v==="object"){ return v.text?String(v.text):""; } return String(v).replace(/<[^>]*>/g," ").replace(/\\s+/g," ").trim(); }
  function cleanURL(v){ if(!v) return ""; let u=String(v).trim(); const m=u.match(/^\\[.*?\\]\\((.*?)\\)$/); if(m) u=m[1]; u=u.trim(); if(u.startsWith("//")) return window.location.protocol+u; if(u.startsWith("/")) return window.location.origin+u; return u; }
`;
const code = readFileSync(join(here, 'footer-extras.js'), 'utf8');
const { getExtras, renderExtraLinks, renderExtraNotes } =
  new Function(prelude + code + '; return { getExtras, renderExtraLinks, renderExtraNotes };')();

const ev = (data) => ({ data });

test('no extras keys: nothing rendered (backward compatible for events without them)', () => {
  assert.equal(renderExtraLinks(ev({})), '');
  assert.equal(renderExtraNotes(ev({})), '');
  assert.equal(renderExtraLinks({}), '');
});

test('links render as buttons in order, new-tab and noopener', () => {
  const h = renderExtraLinks(ev({ links: [{ label: 'Interview', url: 'https://a.example/x' }, { label: 'Photos', url: '/photos' }] }), 'c');
  assert.match(h, /^<a class="c" href="https:\/\/a\.example\/x" target="_blank" rel="noopener noreferrer">Interview<\/a><a class="c" href="https:\/\/site\.example\/photos"/);
  assert.match(h, />Photos<\/a>$/);
});

test('javascript:, data:, vbscript: and relative-junk URLs are dropped (XSS)', () => {
  for (const url of ['javascript:alert(1)', ' JaVaScRiPt:alert(1)', 'data:text/html,<script>1</script>', 'vbscript:x', 'foo', 'https://a b', '', null, 5, {}]) {
    assert.deepEqual(getExtras(ev({ links: [{ label: 'x', url }] })).links, [], String(url));
  }
});

test('labels are escaped and stripped of markup', () => {
  const h = renderExtraLinks(ev({ links: [{ label: '<img src=x onerror=alert(1)>Hi "q" & <b>b</b>', url: 'https://a.example/?a=1&b="2"' }] }));
  assert.ok(!h.includes('<img') && !h.includes('<b>'));
  assert.ok(h.includes('href="https://a.example/?a=1&amp;b=&quot;2&quot;"'));
  assert.ok(h.includes('Hi &quot;q&quot; &amp; b'));
});

test('malformed shapes never throw and render nothing', () => {
  for (const data of [{ links: 'x' }, { links: [null, 1, 'a', [], { url: 'https://a.example' }, { label: 'x' }] }, { programNotes: 5 }, { programNotes: null }, { programNotes: {} }]) {
    assert.doesNotThrow(() => getExtras(ev(data)));
    assert.deepEqual(getExtras(ev(data)), { links: [], notes: '' });
  }
});

test('programNotes: text becomes an escaped paragraph, url object becomes a "Program Notes" button first', () => {
  assert.equal(renderExtraNotes(ev({ programNotes: 'A <script>x</script> & b' })), '<div class="jho-extra-notes">A x &amp; b</div>');
  const e = getExtras(ev({ programNotes: { url: 'https://n.example' }, links: [{ label: 'Z', url: 'https://z.example' }] }));
  assert.deepEqual(e.links.map((l) => l.label), ['Program Notes', 'Z']);
  assert.equal(e.notes, '');
  assert.equal(getExtras(ev({ programNotes: { url: 'javascript:1' } })).links.length, 0);
});

test('repo jho-data files use only valid links/programNotes shapes', () => {
  const dir = join(here, 'jho-data');
  for (const f of readdirSync(dir).filter((f) => /^\d{8}\.json$/.test(f))) {
    const d = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    if ('links' in d) {
      assert.ok(Array.isArray(d.links), `${f}: links must be an array`);
      for (const l of d.links) {
        assert.ok(l && typeof l.label === 'string' && l.label.trim(), `${f}: link needs label`);
        assert.match(l.url, /^(https?:\/\/\S+|\/\S*)$/, `${f}: link url must be http(s) or site-relative`);
      }
    }
    if ('programNotes' in d) {
      const p = d.programNotes;
      assert.ok(typeof p === 'string' || (p && /^(https?:\/\/\S+|\/\S*)$/.test(p.url)), `${f}: programNotes must be text or {label,url}`);
    }
  }
});
