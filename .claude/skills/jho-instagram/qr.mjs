/**
 * Dependency-free QR code encoder for the Giving Tuesday graphics (jho-instagram/make-giving.mjs).
 *
 * Scope, on purpose small: byte mode, error correction level M, versions 1 to 6 (at most 106 bytes).
 * The GoFundMe link is 85 bytes, so it encodes as version 6 (41 x 41 modules). Longer text throws
 * instead of being encoded wrong.
 *
 * Structure (finder, timing, alignment, format BCH, zigzag placement, mask penalty) follows
 * ISO/IEC 18004. The decoder check that matters is done outside this file: the rendered PNG is
 * decoded with a real barcode reader (see SKILL.md, "Giving Tuesday graphics").
 */

/**
 * Level M block structure per version. Every version used here has equal-size blocks.
 * dataCw: data codewords in total; ecPerBlock: Reed-Solomon codewords per block; blocks: block count;
 * align: alignment-pattern centre coordinates (ISO 18004 Annex E).
 */
const VERSIONS_M = [
  null,
  { dataCw: 16, ecPerBlock: 10, blocks: 1, align: [] },
  { dataCw: 28, ecPerBlock: 16, blocks: 1, align: [6, 18] },
  { dataCw: 44, ecPerBlock: 26, blocks: 1, align: [6, 22] },
  { dataCw: 64, ecPerBlock: 18, blocks: 2, align: [6, 26] },
  { dataCw: 86, ecPerBlock: 24, blocks: 2, align: [6, 30] },
  { dataCw: 108, ecPerBlock: 16, blocks: 4, align: [6, 34] },
];
const MAX_VERSION = VERSIONS_M.length - 1;

/* GF(256) with primitive polynomial 0x11D, as used by QR Reed-Solomon. */
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
}

function gfMul(a, b) {
  return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]];
}

/**
 * Generator polynomial of the given degree: product of (x - a^i) for i = 0..degree-1.
 * Coefficients are returned highest power first, without the implicit leading 1.
 * @param {number} degree
 * @returns {number[]}
 */
export function rsGenerator(degree) {
  const poly = new Array(degree).fill(0);
  poly[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      poly[j] = gfMul(poly[j], root);
      if (j + 1 < degree) poly[j] ^= poly[j + 1];
    }
    root = gfMul(root, 2);
  }
  return poly;
}

/**
 * Reed-Solomon remainder: the error-correction codewords for data.
 * @param {number[]} data
 * @param {number[]} gen generator from rsGenerator
 * @returns {number[]}
 */
export function rsRemainder(data, gen) {
  const rem = new Array(gen.length).fill(0);
  for (const b of data) {
    const factor = b ^ rem.shift();
    rem.push(0);
    gen.forEach((c, i) => {
      rem[i] ^= gfMul(c, factor);
    });
  }
  return rem;
}

/** Byte-mode bit stream, terminated, padded to the version's data capacity. */
function dataCodewords(bytes, version) {
  const { dataCw } = VERSIONS_M[version];
  const bits = [];
  const push = (value, n) => {
    for (let i = n - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  push(0b0100, 4); // byte mode
  push(bytes.length, 8); // character count: 8 bits for versions 1 to 9
  for (const b of bytes) push(b, 8);
  push(0, Math.min(4, dataCw * 8 - bits.length)); // terminator
  while (bits.length % 8) bits.push(0);
  const out = [];
  for (let i = 0; i < bits.length; i += 8) {
    out.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  }
  for (let pad = 0; out.length < dataCw; pad++) out.push(pad % 2 === 0 ? 0xec : 0x11);
  return out;
}

/** Split into blocks, add Reed-Solomon codewords, interleave as the spec requires. */
function interleave(data, version) {
  const { dataCw, ecPerBlock, blocks } = VERSIONS_M[version];
  const per = dataCw / blocks;
  const gen = rsGenerator(ecPerBlock);
  const dataBlocks = [];
  const eccBlocks = [];
  for (let b = 0; b < blocks; b++) {
    const d = data.slice(b * per, (b + 1) * per);
    dataBlocks.push(d);
    eccBlocks.push(rsRemainder(d, gen));
  }
  const out = [];
  for (let i = 0; i < per; i++) for (const d of dataBlocks) out.push(d[i]);
  for (let i = 0; i < ecPerBlock; i++) for (const e of eccBlocks) out.push(e[i]);
  return out;
}

const grid = (n, v) => Array.from({ length: n }, () => new Array(n).fill(v));

/**
 * Format information for level M (bits 00) and a mask: BCH(15,5) with generator 0x537, XOR 0x5412.
 * @param {number} mask 0..7
 * @returns {number} 15 bits
 */
export function formatBits(mask) {
  const data = mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}

/** Writes the 15 format bits in both copies. Also sets the fixed dark module. Marks these cells as function cells. */
function writeFormat(mod, fn, mask) {
  const N = mod.length;
  const bits = formatBits(mask);
  const bit = (i) => ((bits >>> i) & 1) === 1;
  const set = (x, y, dark) => {
    mod[y][x] = dark;
    fn[y][x] = true;
  };
  for (let i = 0; i <= 5; i++) set(8, i, bit(i));
  set(8, 7, bit(6));
  set(8, 8, bit(7));
  set(7, 8, bit(8));
  for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
  for (let i = 0; i < 8; i++) set(N - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) set(8, N - 15 + i, bit(i));
  set(8, N - 8, true);
}

/** The eight mask conditions. (x, y) = (column, row); a true result inverts a data module. */
const MASKS = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x, y) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

const P_FINDER_A = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
const P_FINDER_B = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];

/** ISO 18004 mask evaluation (rules N1 to N4). Lower is better. */
function penalty(m) {
  const N = m.length;
  let p = 0;
  const runs = (get) => {
    let total = 0;
    for (let a = 0; a < N; a++) {
      let run = 1;
      let prev = get(a, 0);
      for (let b = 1; b < N; b++) {
        const cur = get(a, b);
        if (cur === prev) {
          run++;
        } else {
          if (run >= 5) total += 3 + (run - 5);
          run = 1;
          prev = cur;
        }
      }
      if (run >= 5) total += 3 + (run - 5);
    }
    return total;
  };
  const finderLike = (get) => {
    let total = 0;
    for (let a = 0; a < N; a++) {
      for (let b = 0; b + 11 <= N; b++) {
        const seq = [];
        for (let k = 0; k < 11; k++) seq.push(get(a, b + k) ? 1 : 0);
        if (seq.every((v, i) => v === P_FINDER_A[i]) || seq.every((v, i) => v === P_FINDER_B[i])) total += 40;
      }
    }
    return total;
  };
  const rowGet = (a, b) => m[a][b];
  const colGet = (a, b) => m[b][a];
  p += runs(rowGet) + runs(colGet);
  for (let y = 0; y < N - 1; y++) {
    for (let x = 0; x < N - 1; x++) {
      const c = m[y][x];
      if (c === m[y][x + 1] && c === m[y + 1][x] && c === m[y + 1][x + 1]) p += 3;
    }
  }
  p += finderLike(rowGet) + finderLike(colGet);
  let dark = 0;
  for (const row of m) for (const c of row) if (c) dark++;
  const total = N * N;
  const k = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1;
  p += k * 10;
  return p;
}

/**
 * Encode text as a QR code (byte mode, level M, smallest version 1 to 6 that fits).
 * @param {string} text
 * @returns {{version: number, size: number, mask: number, modules: boolean[][]}} modules[row][col], true = dark;
 *   mask is the 0..7 mask the modules were encoded with (also readable from the format bits)
 */
export function encodeQr(text) {
  const bytes = [...new TextEncoder().encode(text)];
  let version = 1;
  while (version <= MAX_VERSION && 12 + 8 * bytes.length > VERSIONS_M[version].dataCw * 8) version++;
  if (version > MAX_VERSION) {
    const max = Math.floor((VERSIONS_M[MAX_VERSION].dataCw * 8 - 12) / 8);
    throw new Error(`qr: ${bytes.length} bytes does not fit version ${MAX_VERSION} at level M (max ${max} bytes)`);
  }
  const N = 17 + 4 * version;
  const mod = grid(N, false);
  const fn = grid(N, false);
  const set = (x, y, dark) => {
    mod[y][x] = dark;
    fn[y][x] = true;
  };

  // Finder patterns with their separators.
  for (const [cx, cy] of [[0, 0], [N - 7, 0], [0, N - 7]]) {
    for (let dy = -1; dy <= 7; dy++) {
      for (let dx = -1; dx <= 7; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || y < 0 || x >= N || y >= N) continue;
        const inside = dx >= 0 && dx <= 6 && dy >= 0 && dy <= 6;
        const dark = inside && (dx === 0 || dx === 6 || dy === 0 || dy === 6 || (dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4));
        set(x, y, dark);
      }
    }
  }
  // Timing patterns.
  for (let i = 8; i < N - 8; i++) {
    set(i, 6, i % 2 === 0);
    set(6, i, i % 2 === 0);
  }
  // Alignment patterns, skipping the three that would sit on a finder.
  const align = VERSIONS_M[version].align;
  const last = align[align.length - 1];
  for (const cy of align) {
    for (const cx of align) {
      if ((cx === 6 && cy === 6) || (cx === 6 && cy === last) || (cx === last && cy === 6)) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      }
    }
  }
  // Reserve the format areas (values written per mask below).
  writeFormat(mod, fn, 0);

  // Data and error-correction codewords, zigzag from the bottom-right corner.
  const codewords = interleave(dataCodewords(bytes, version), version);
  let idx = 0;
  for (let right = N - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < N; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? N - 1 - vert : vert;
        if (!fn[y][x] && idx < codewords.length * 8) {
          mod[y][x] = ((codewords[idx >>> 3] >>> (7 - (idx & 7))) & 1) === 1;
          idx++;
        }
      }
    }
  }

  // Choose the mask with the lowest penalty.
  let best = null;
  let bestMask = 0;
  let bestPenalty = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const cand = mod.map((row, y) => row.map((d, x) => (!fn[y][x] && MASKS[mask](x, y) ? !d : d)));
    writeFormat(cand, grid(N, true), mask);
    const p = penalty(cand);
    if (p < bestPenalty) {
      bestPenalty = p;
      best = cand;
      bestMask = mask;
    }
  }
  return { version, size: N, mask: bestMask, modules: best };
}

/** Quiet zone in modules, drawn on every side by qrSvg. The single source for every size check that counts it. */
export const QR_QUIET = 4;

/**
 * QR as an SVG string. One path for the dark modules, a paper-coloured rectangle behind it, and a
 * quiet zone of `quiet` modules on every side, so it is dark-on-light whatever the page ground.
 * @param {string} text
 * @param {{ink: string, paper: string, quiet?: number, style?: string}} opts colours are CSS values
 * @returns {string}
 */
export function qrSvg(text, { ink, paper, quiet = QR_QUIET, style = '' }) {
  const { size, modules } = encodeQr(text);
  const dim = size + 2 * quiet;
  let d = '';
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (modules[y][x]) d += `M${x + quiet} ${y + quiet}h1v1h-1z`;
    }
  }
  // Colours and style are caller-supplied, so they are escaped like any attribute value.
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" shape-rendering="crispEdges" `
    + `style="${escAttr(`display:block;${style}`)}"><rect width="${dim}" height="${dim}" style="fill:${escAttr(paper)}"/>`
    + `<path style="fill:${escAttr(ink)}" d="${d}"/></svg>`;
}

/** Escapes a value for a double-quoted attribute. */
function escAttr(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
