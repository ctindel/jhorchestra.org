/**
 * Dependency-free .docx writer for jho-email-drafts: a small zip writer (node:zlib deflate + CRC-32), an OOXML
 * document builder, an inline-markup parser, and the matching zip/text reader the tests use to read a file back.
 *
 * Inline markup (one paragraph string):
 *   **bold**   _italic_   [text](url) real hyperlink   <https://x> or <name@host> autolink   [[BLANK for the author]]
 * A [[...]] blank renders bold on a yellow highlight so it cannot be missed. A tab becomes a Word tab, a newline a break.
 */
import { deflateRawSync, inflateRawSync } from 'node:zlib';

/* ---------- zip ---------- */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** CRC-32 (IEEE) of a Buffer. */
export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1; // fixed stamp: the same input always gives the same bytes
const DOS_TIME = 0;

/**
 * Zip a list of files (deflate). Names are UTF-8.
 * @param {Array<{name: string, data: Buffer|string}>} files
 * @returns {Buffer}
 */
export function zip(files) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const raw = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data, 'utf8');
    const packed = deflateRawSync(raw);
    const crc = crc32(raw);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt16LE(DOS_TIME, 10);
    lh.writeUInt16LE(DOS_DATE, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(packed.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(name.length, 26);
    locals.push(lh, name, packed);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt16LE(DOS_TIME, 12);
    ch.writeUInt16LE(DOS_DATE, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(packed.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(offset, 42);
    central.push(ch, name);
    offset += lh.length + name.length + packed.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, end]);
}

/**
 * Read a zip written by zip() (or any deflate/stored zip with a central directory). Verifies each CRC.
 * @returns {Map<string, Buffer>} name -> bytes
 */
export function readZip(buf) {
  if (buf.readUInt32LE(0) !== 0x04034b50) throw new Error('not a zip (bad magic)');
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error('zip has no end-of-central-directory record');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map();
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad central directory entry');
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28);
    const xlen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    const dataStart = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
    const slice = buf.subarray(dataStart, dataStart + csize);
    const data = method === 8 ? inflateRawSync(slice) : Buffer.from(slice);
    if (crc32(data) !== crc) throw new Error(`CRC mismatch in ${name}`);
    out.set(name, data);
    p += 46 + nlen + xlen + clen;
  }
  return out;
}

/* ---------- inline markup ---------- */

const ESC_CHARS = '\\[]()*_<>`';
/** Backslash-escape markup characters so DATA (names, titles, notes) is never parsed as markup or as a blank marker. */
export function mdEsc(value) {
  return String(value).replace(/[\\[\]()*_<>`]/g, '\\$&');
}
const PUA = 0xe000;
const hide = (src) => src.replace(/[-]/g, '').replace(/\\([\\[\]()*_<>`])/g, (_, c) => String.fromCharCode(PUA + ESC_CHARS.indexOf(c)));
const show = (t) => t.replace(/[-]/g, (c) => ESC_CHARS[c.charCodeAt(0) - PUA]);

/** Only http, https and mailto links are ever written into a document. */
export function isSafeUrl(url) {
  return /^(https?:\/\/|mailto:)[^\s\x00-\x1f<>"]+$/i.test(String(url));
}

function parseRaw(src, base) {
  const runs = [];
  let buf = '';
  const flush = () => {
    if (buf) runs.push({ text: buf, ...base });
    buf = '';
  };
  let i = 0;
  while (i < src.length) {
    const rest = src.slice(i);
    let m;
    if ((m = /^\[\[([\s\S]+?)\]\]/.exec(rest))) {
      flush();
      runs.push({ text: `[[${m[1]}]]`, ...base, bold: true, highlight: true });
    } else if ((m = /^\[([^\]]+)\]\((?:<([^>\s]+)>|((?:[^()\s]|\([^()\s]*\))+))\)/.exec(rest))) {
      flush();
      const url = m[2] ?? m[3];
      runs.push(...parseRaw(m[1], isSafeUrl(url) ? { ...base, link: url } : base));
    } else if ((m = /^<((?:https?:\/\/|mailto:)[^\s<>]+|[^\s<>@]+@[^\s<>]+)>/.exec(rest))) {
      flush();
      const url = /^(https?:|mailto:)/.test(m[1]) ? m[1] : `mailto:${m[1]}`;
      runs.push({ text: m[1].replace(/^mailto:/, ''), ...base, ...(isSafeUrl(url) ? { link: url } : {}) });
    } else if ((m = /^\*\*([\s\S]+?)\*\*/.exec(rest))) {
      flush();
      runs.push(...parseRaw(m[1], { ...base, bold: true }));
    } else if ((m = /^_([^_\s](?:[^_]*[^_\s])?)_(?!\w)/.exec(rest)) && (i === 0 || !/\w/.test(src[i - 1]))) {
      flush();
      runs.push(...parseRaw(m[1], { ...base, italic: true }));
    } else {
      buf += src[i];
      i += 1;
      continue;
    }
    i += m[0].length;
  }
  flush();
  return runs;
}

/**
 * Parse inline markup into runs: {text, bold?, italic?, highlight?, link?}. A backslash escapes a markup character.
 * A link whose target is not http(s)/mailto is rendered as its plain text.
 * @param {string} src
 * @param {object} [base]
 */
export function parseInline(src, base = {}) {
  return parseRaw(hide(src), base).map((r) => ({ ...r, text: show(r.text) }));
}

/** Plain text of a markup string (markup removed, link text kept, escapes resolved). */
export function stripMarkup(src) {
  return parseInline(src).map((r) => r.text).join('');
}

/** The texts of the [[blank]] markers in a markup string, without the brackets. */
export function blanksOf(src) {
  return parseInline(src).filter((r) => r.highlight).map((r) => r.text.slice(2, -2).trim());
}

/* ---------- OOXML ---------- */

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

export function esc(value) {
  return String(value)
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function textXml(text) {
  return text
    .split(/(\t|\n)/)
    .map((part) => {
      if (part === '\t') return '<w:tab/>';
      if (part === '\n') return '<w:br/>';
      return part ? `<w:t xml:space="preserve">${esc(part)}</w:t>` : '';
    })
    .join('');
}

function runXml(run) {
  const props = [];
  if (run.bold) props.push('<w:b/>');
  if (run.italic) props.push('<w:i/>');
  if (run.link) props.push('<w:color w:val="0563C1"/>');
  if (run.size) props.push(`<w:sz w:val="${run.size}"/>`);
  if (run.highlight) props.push('<w:highlight w:val="yellow"/>');
  if (run.link) props.push('<w:u w:val="single"/>');
  const rPr = props.length ? `<w:rPr>${props.join('')}</w:rPr>` : '';
  return `<w:r>${rPr}${textXml(run.text)}</w:r>`;
}

/**
 * Build the document.xml body and the external hyperlink relationships.
 * Blocks: {type:'p', runs|text, align?, shade?, border?, spaceAfter?} | {type:'bullet', level?, text} | {type:'rule'}
 */
function buildBody(blocks) {
  const links = new Map(); // url -> rId
  const rel = (url) => {
    if (!links.has(url)) links.set(url, `rId${100 + links.size}`);
    return links.get(url);
  };
  const runsXml = (runs) => {
    let out = '';
    for (const run of runs) {
      out += run.link ? `<w:hyperlink r:id="${rel(run.link)}" w:history="1">${runXml(run)}</w:hyperlink>` : runXml(run);
    }
    return out;
  };
  const xml = blocks.map((b) => {
    if (b.type === 'rule') {
      return '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="8" w:space="1" w:color="000000"/></w:pBdr><w:spacing w:after="120"/></w:pPr></w:p>';
    }
    const runs = b.runs ?? parseInline(b.text ?? '');
    const pr = [];
    if (b.type === 'bullet') pr.push(`<w:numPr><w:ilvl w:val="${b.level ?? 0}"/><w:numId w:val="1"/></w:numPr>`);
    if (b.shade) pr.push(`<w:shd w:val="clear" w:color="auto" w:fill="${b.shade}"/>`);
    pr.push(`<w:spacing w:after="${b.spaceAfter ?? (b.type === 'bullet' ? 40 : 120)}"/>`);
    if (b.align) pr.push(`<w:jc w:val="${b.align}"/>`);
    return `<w:p><w:pPr>${pr.join('')}</w:pPr>${runsXml(runs)}</w:p>`;
  }).join('');
  return { xml, links };
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style></w:styles>`;

function numberingXml() {
  const lvls = [0, 1, 2].map((l) =>
    `<w:lvl w:ilvl="${l}"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="${['•', '–', '•'][l]}"/><w:lvlJc w:val="left"/>` +
    `<w:pPr><w:ind w:left="${720 + 360 * l}" w:hanging="360"/></w:pPr></w:lvl>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${lvls}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;
}

/**
 * Build a .docx.
 * @param {Array<object>} blocks see buildBody
 * @param {{title?: string}} [opts]
 * @returns {Buffer}
 */
export function buildDocx(blocks, { title = 'JHO email draft' } = {}) {
  const { xml, links } = buildBody(blocks);
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${NS}><w:body>${xml}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1080" w:right="1260" w:bottom="1080" w:left="1260" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const rels = [
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>',
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>',
    ...[...links].map(([url, id]) =>
      `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${esc(url)}" TargetMode="External"/>`),
  ].join('');
  return zip([
    {
      name: '[Content_Types].xml',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
        '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>' +
        '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>',
    },
    {
      name: '_rels/.rels',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>',
    },
    {
      name: 'docProps/core.xml',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ' +
        'xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>' + esc(title) + '</dc:title><dc:creator>jho-email-drafts</dc:creator></cp:coreProperties>',
    },
    { name: 'word/document.xml', data: document },
    { name: 'word/styles.xml', data: STYLES },
    { name: 'word/numbering.xml', data: numberingXml() },
    {
      name: 'word/_rels/document.xml.rels',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`,
    },
  ]);
}

/** Read a .docx back: paragraphs of text (bullets prefixed "- "), plus its hyperlink targets. */
export function readDocx(buf) {
  const files = readZip(buf);
  const xml = files.get('word/document.xml')?.toString('utf8');
  if (!xml) throw new Error('docx has no word/document.xml');
  const rels = files.get('word/_rels/document.xml.rels')?.toString('utf8') ?? '';
  const unesc = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  const links = [...rels.matchAll(/Type="[^"]*\/hyperlink" Target="([^"]*)"/g)].map((m) => unesc(m[1]));
  const paragraphs = [...xml.matchAll(/<w:p>([\s\S]*?)<\/w:p>/g)].map((p) => {
    const body = p[1];
    const text = [...body.matchAll(/<w:t(?: [^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br\/>/g)]
      .map((m) => (m[0] === '<w:tab/>' ? '\t' : m[0] === '<w:br/>' ? '\n' : unesc(m[1]))).join('');
    return (body.includes('<w:numPr>') ? '- ' : '') + text;
  });
  return { paragraphs, text: paragraphs.join('\n'), links, files, documentXml: xml };
}
