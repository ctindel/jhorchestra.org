/**
 * Ink measurement for the Giving Tuesday graphics: the visible pixels of each block, read from a screenshot, not the layout boxes.
 * A line box or a glyph box includes leading and internal space that prints as background, so gaps measured on boxes can differ from
 * the gaps the eye sees by tens of pixels (the 34 px headline's leading is the case that prompted this). Here each block is isolated:
 * every other element is made invisible (visibility keeps the layout), the artboard is screenshotted, and the first and last rows
 * that differ from the artboard ground are the block's ink.
 *
 * Only what this skill needs: 8-bit, non-interlaced PNG, colour type 2 (RGB) or 6 (RGBA), which is what the browser writes.
 */
import { inflateSync } from 'node:zlib';

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

/**
 * Decodes an 8-bit, non-interlaced PNG (RGB or RGBA) to raw pixels.
 * @param {Buffer} buf the PNG file
 * @returns {{w: number, h: number, ch: number, data: Buffer}} data is w*h*ch bytes, rows top to bottom
 */
export function decodePng(buf) {
  if (!buf.subarray(0, 8).equals(SIGNATURE)) throw new Error('ink: not a PNG');
  let p = 8;
  let w = 0;
  let h = 0;
  let colourType = -1;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p);
    const type = buf.toString('latin1', p + 4, p + 8);
    const data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      if (data[8] !== 8 || data[12] !== 0) throw new Error('ink: PNG must be 8-bit and non-interlaced');
      colourType = data[9];
    }
    if (type === 'IDAT') idat.push(data);
    p += 12 + len;
  }
  if (colourType !== 2 && colourType !== 6) throw new Error(`ink: PNG colour type ${colourType} is not supported (RGB or RGBA)`);
  const ch = colourType === 6 ? 4 : 3;
  const raw = inflateSync(Buffer.concat(idat));
  const stride = w * ch;
  const out = Buffer.alloc(stride * h);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = out.subarray(y * stride, (y + 1) * stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= ch ? cur[i - ch] : 0;
      const b = prev[i];
      const c = i >= ch ? prev[i - ch] : 0;
      const x = line[i];
      let v;
      if (f === 0) v = x;
      else if (f === 1) v = x + a;
      else if (f === 2) v = x + b;
      else if (f === 3) v = x + ((a + b) >> 1);
      else if (f === 4) {
        const pp = a + b - c;
        const pa = Math.abs(pp - a);
        const pb = Math.abs(pp - b);
        const pc = Math.abs(pp - c);
        v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      } else throw new Error(`ink: unknown PNG filter ${f}`);
      cur[i] = v & 0xff;
    }
    prev = cur;
  }
  return { w, h, ch, data: out };
}

/**
 * The first and last rows that hold ink: a pixel is ink when it differs from the ground by more than tol (sum of the channel
 * differences). The bottom is exclusive (the row after the last ink row), so bottom - top is the ink height.
 * @param {{w: number, h: number, ch: number, data: Buffer}} img
 * @param {number[]} ground [r, g, b]
 * @param {number} [tol]
 * @returns {{top: number, bottom: number} | null} null when the image is all ground
 */
export function inkRows(img, ground, tol = 30) {
  let top = -1;
  let bottom = -1;
  for (let y = 0; y < img.h; y++) {
    const row = y * img.w * img.ch;
    for (let x = 0; x < img.w; x++) {
      const i = row + x * img.ch;
      const d = Math.abs(img.data[i] - ground[0]) + Math.abs(img.data[i + 1] - ground[1]) + Math.abs(img.data[i + 2] - ground[2]);
      if (d > tol) {
        if (top < 0) top = y;
        bottom = y;
        break;
      }
    }
  }
  return top < 0 ? null : { top, bottom: bottom + 1 };
}

/**
 * Ink of each named block on the artboard, from screenshots. Each block is isolated: everything in the artboard is made invisible,
 * then the block's own selector (and its descendants) is made visible, and the artboard is screenshotted. The ground is the artboard's
 * computed background. Coordinates are artboard px (the page is at scale 1, so these are output px).
 * @param {import('playwright').Page} pg
 * @param {Array<[string, string]>} blocks [name, CSS selector] pairs, each selector matching one element
 * @returns {Promise<Record<string, {top: number, bottom: number}>>} a block with no ink is reported as null
 */
export async function measureInk(pg, blocks) {
  const ground = await pg.evaluate(() => {
    const m = getComputedStyle(document.querySelector('.ig-artboard')).backgroundColor.match(/[\d.]+/g);
    return m.slice(0, 3).map(Number);
  });
  const out = {};
  const art = pg.locator('.ig-artboard');
  for (const [name, selector] of blocks) {
    const matched = await pg.evaluate((sel) => document.querySelectorAll(sel).length, selector);
    if (matched !== 1) throw new Error(`ink: block "${name}" matched ${matched} elements for ${selector}`);
    await pg.evaluate((sel) => {
      const s = document.createElement('style');
      s.id = 'ink-isolate';
      s.textContent = `.ig-artboard *{visibility:hidden !important}`
        + `${sel},${sel} *{visibility:visible !important}`;
      document.head.appendChild(s);
    }, selector);
    try {
      const png = await art.screenshot();
      out[name] = inkRows(decodePng(png), ground);
    } finally {
      await pg.evaluate(() => document.getElementById('ink-isolate')?.remove());
    }
  }
  return out;
}
