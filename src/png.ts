/**
 * Just enough PNG to compare two screenshots and draw them side by side, with no image library to install.
 * Reads 8- and 16-bit, non-interlaced files (what browsers, simulators and emulators write); anything else is null.
 */

import { deflateSync, inflateSync } from "node:zlib";

export interface Picture {
  width: number;
  height: number;
  data: Buffer; // RGBA
}

const MAGIC = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
/** From where to where a wide picture shows anything: its sides, where every row goes on as it began, left out. Null for a phone's. */
export function filled(p: Picture): [number, number] | null {
  const { width: w, height: h, data } = p;
  if (w < 600) return null;
  const px = new Uint32Array(data.buffer.slice(data.byteOffset, data.byteOffset + w * h * 4));
  let [from, to] = [w, 0];
  for (let y = 0; y < h; y++) {
    const [a, b] = [y * w, (y + 1) * w - 1];
    let x = 0;
    while (x < from && px[a + x] === px[a]) x++;
    from = Math.min(from, x);
    x = w - 1;
    while (x >= to && px[a + x] === px[b]) x--;
    to = Math.max(to, x + 1);
  }
  return from < to ? [from, to] : [0, w];
}

const MAX_PIXELS = 60_000_000; // a corrupt header can claim any size

export function readPng(file: Buffer): Picture | null {
  if (!file.subarray(0, 8).equals(MAGIC)) return null;
  let width = 0;
  let height = 0;
  let depth = 0;
  let type = 0;
  let palette: Buffer | null = null;
  let alpha: Buffer | null = null;
  const parts: Buffer[] = [];
  for (let at = 8; at + 8 <= file.length; ) {
    const len = file.readUInt32BE(at);
    const name = file.toString("latin1", at + 4, at + 8);
    const body = file.subarray(at + 8, at + 8 + len);
    if (name === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      [depth, type] = [body[8], body[9]];
      if (body[12] || (depth !== 8 && depth !== 16) || !width || !height || width * height > MAX_PIXELS) return null;
    } else if (name === "PLTE") palette = body;
    else if (name === "tRNS") alpha = body;
    else if (name === "IDAT") parts.push(body);
    else if (name === "IEND") break;
    at += len + 12;
  }
  const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[type];
  if (!channels || !parts.length || (type === 3 && !palette)) return null;
  const bpp = (channels * depth) / 8;
  const stride = width * bpp;
  let raw: Buffer;
  try {
    raw = inflateSync(Buffer.concat(parts), { maxOutputLength: (stride + 1) * height });
  } catch {
    return null;
  }
  if (raw.length < (stride + 1) * height) return null;
  const px = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const from = y * (stride + 1) + 1;
    const to = y * stride;
    for (let i = 0; i < stride; i++) {
      const left = i >= bpp ? px[to + i - bpp] : 0;
      const up = y ? px[to + i - stride] : 0;
      let add = 0;
      if (filter === 1) add = left;
      else if (filter === 2) add = up;
      else if (filter === 3) add = (left + up) >> 1;
      else if (filter === 4) {
        const corner = y && i >= bpp ? px[to + i - stride - bpp] : 0;
        const p = left + up - corner;
        const [a, b, c] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
        add = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      px[to + i] = raw[from + i] + add;
    }
  }
  const data = Buffer.alloc(width * height * 4);
  const step = depth / 8; // of 16 bits, the high byte
  for (let i = 0; i < width * height; i++) {
    const at = i * bpp;
    const o = i * 4;
    if (type === 3) {
      const c = px[at];
      data[o] = palette![c * 3];
      data[o + 1] = palette![c * 3 + 1];
      data[o + 2] = palette![c * 3 + 2];
      data[o + 3] = alpha && c < alpha.length ? alpha[c] : 255;
    } else {
      const grey = channels < 3;
      data[o] = px[at];
      data[o + 1] = px[at + (grey ? 0 : step)];
      data[o + 2] = px[at + (grey ? 0 : 2 * step)];
      data[o + 3] = channels === 4 ? px[at + 3 * step] : channels === 2 ? px[at + step] : 255;
    }
  }
  return { width, height, data };
}

const CRC = Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
function chunk(name: string, body: Buffer): Buffer {
  const out = Buffer.alloc(body.length + 12);
  out.writeUInt32BE(body.length, 0);
  out.write(name, 4, "latin1");
  body.copy(out, 8);
  let crc = 0xffffffff;
  for (let i = 4; i < body.length + 8; i++) crc = CRC[(crc ^ out[i]) & 255] ^ (crc >>> 8);
  out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, body.length + 8);
  return out;
}

export function writePng(p: Picture): Buffer {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(p.width, 0);
  head.writeUInt32BE(p.height, 4);
  head.set([8, 6, 0, 0, 0], 8);
  const stride = p.width * 4;
  const raw = Buffer.alloc((stride + 1) * p.height);
  for (let y = 0; y < p.height; y++) {
    // "up" keeps flat areas small, which most of a screen is
    raw[y * (stride + 1)] = 2;
    for (let i = 0; i < stride; i++) raw[y * (stride + 1) + 1 + i] = p.data[y * stride + i] - (y ? p.data[(y - 1) * stride + i] : 0);
  }
  return Buffer.concat([MAGIC, chunk("IHDR", head), chunk("IDAT", deflateSync(raw, { level: 2 })), chunk("IEND", Buffer.alloc(0))]);
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface Difference {
  pixels: number;
  share: number; // of the larger picture
  box: Box | null; // around everything that changed; where only one of them has a page at all, around what's on it
}

/** What's different between two pictures. `moving`: a second take of `b`; where those two differ doesn't count. */
export function difference(a: Picture, b: Picture, opts: { moving?: Picture | null; ignoreTop?: number } = {}): Difference {
  const width = Math.max(a.width, b.width);
  const height = Math.max(a.height, b.height);
  const again = opts.moving && opts.moving.width === b.width && opts.moving.height === b.height ? opts.moving : null;
  // most pixels are the same: one comparison instead of three
  const whole = (p: Picture) => (p.data.byteOffset % 4 ? null : new Uint32Array(p.data.buffer, p.data.byteOffset, p.width * p.height));
  const [wa, wb] = [whole(a), whole(b)];
  const far = (p: Picture, i: number, q: Picture, j: number) => Math.abs(p.data[i] - q.data[j]) > 12 || Math.abs(p.data[i + 1] - q.data[j + 1]) > 12 || Math.abs(p.data[i + 2] - q.data[j + 2]) > 12;
  // What moves by itself (a clock, a random number) differs between the two takes of `b`. It can match itself in places
  // by chance, and a clock's minute differs only from the older picture: so its surroundings count as moving too, and
  // so does whatever else is different beside it on the same line.
  const CELL = 16;
  const across = Math.ceil(width / CELL);
  const cellsOf = (p: Picture, q: Picture) => {
    const cells = new Set<number>();
    for (let y = 0; y < Math.min(p.height, q.height); y++) {
      for (let x = 0; x < Math.min(p.width, q.width); x++) {
        const cell = Math.floor(y / CELL) * across + Math.floor(x / CELL);
        if (!cells.has(cell) && far(p, (y * p.width + x) * 4, q, (y * q.width + x) * 4)) cells.add(cell);
      }
    }
    return cells;
  };
  const restless = new Set<number>();
  if (again) {
    const NEAR = 3;
    for (const c of cellsOf(b, again)) {
      const [cy, cx] = [Math.floor(c / across), c % across];
      for (let dy = -1; dy <= 1; dy++) for (let dx = -NEAR; dx <= NEAR; dx++) if (cy + dy >= 0 && cx + dx >= 0 && cx + dx < across) restless.add((cy + dy) * across + cx + dx);
    }
    if (restless.size) {
      const changed = cellsOf(a, b);
      for (const from of [...restless]) {
        for (const way of [-1, 1]) {
          let still = 0;
          for (let c = from + way; still <= NEAR && c >= 0 && Math.floor(c / across) === Math.floor(from / across); c += way) {
            if (restless.has(c)) break; // it looks further on from there itself
            if (!changed.has(c)) still++;
            else {
              for (let k = c; k !== from; k -= way) restless.add(k);
              still = 0;
            }
          }
        }
      }
    }
  }
  let pixels = 0;
  let [x0, y0, x1, y1] = [width, height, -1, -1];
  for (let y = opts.ignoreTop ?? 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const inA = x < a.width && y < a.height;
      const inB = x < b.width && y < b.height;
      if (inA && inB) {
        if (wa && wb && wa[y * a.width + x] === wb[y * b.width + x]) continue;
        const i = (y * a.width + x) * 4;
        const j = (y * b.width + x) * 4;
        if (!far(a, i, b, j) || (restless.size && restless.has(Math.floor(y / CELL) * across + Math.floor(x / CELL)))) continue;
      } else if (!inA && !inB) continue;
      else {
        // one page is longer: its empty margins aren't something to look at
        pixels++;
        const [p, i] = inA ? [a, y * a.width + x] : [b, y * b.width + x];
        if (!far(p, i * 4, p, (y * p.width) * 4)) continue;
        pixels--;
      }
      pixels++;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (pixels && x1 < 0) return { pixels, share: pixels / (width * height), box: { x: 0, y: Math.min(a.height, b.height), width, height: Math.max(1, height - Math.min(a.height, b.height)) } };
  return { pixels, share: pixels / (width * height), box: pixels ? { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 } : null };
}

// ---------------------------------------------------------------- one picture of both

// the letters of BEFORE, AFTER, NEW and REMOVED, five wide and seven high
const LETTERS: Record<string, number[]> = {
  A: [14, 17, 17, 31, 17, 17, 17], B: [30, 17, 17, 30, 17, 17, 30], D: [30, 17, 17, 17, 17, 17, 30], E: [31, 16, 16, 30, 16, 16, 31], F: [31, 16, 16, 30, 16, 16, 16], M: [17, 27, 21, 21, 17, 17, 17],
  N: [17, 25, 21, 19, 17, 17, 17], O: [14, 17, 17, 17, 17, 17, 14], R: [30, 17, 17, 30, 20, 18, 17], T: [31, 4, 4, 4, 4, 4, 4], V: [17, 17, 17, 17, 17, 10, 4], W: [17, 17, 17, 21, 21, 27, 17],
};
const PAPER = [245, 245, 247];
const INK = [29, 29, 31];
const MARK = [229, 72, 77];

/** Half the size, each pixel the average of four. */
function halve(p: Picture): Picture {
  const out: Picture = { width: p.width >> 1, height: p.height >> 1, data: Buffer.alloc((p.width >> 1) * (p.height >> 1) * 4) };
  const row = p.width * 4;
  for (let y = 0; y < out.height; y++)
    for (let x = 0; x < out.width; x++)
      for (let k = 0; k < 4; k++) {
        const i = y * 2 * row + x * 8 + k;
        out.data[(y * out.width + x) * 4 + k] = (p.data[i] + p.data[i + 4] + p.data[i + row] + p.data[i + row + 4] + 2) >> 2;
      }
  return out;
}

/** Before on the left and after on the right, labelled, with a line around what changed. Long pages show the part around it. */
export function sideBySide(before: Picture | null, after: Picture | null, box: Box | null): Picture {
  // a TV's or a tablet's screen twice over is more than anyone, or any model, can look at in one go
  if (Math.max(before?.width ?? 0, after?.width ?? 0) > 1500) {
    const half = box && { x: box.x >> 1, y: box.y >> 1, width: Math.ceil(box.width / 2), height: Math.ceil(box.height / 2) };
    return sideBySide(before && halve(before), after && halve(after), half);
  }
  const both = [before, after];
  const tall = Math.max(before?.height ?? 0, after?.height ?? 0);
  const wide = Math.max(before?.width ?? 0, after?.width ?? 0);
  let top = 0;
  let height = tall;
  const room = Math.max(900, Math.round(wide * 0.75));
  if (box && tall > room * 1.4) {
    height = Math.min(tall, Math.max(room, box.height + 240));
    top = Math.max(0, Math.min(tall - height, Math.round(box.y + box.height / 2 - height / 2)));
  } else if (!box) height = Math.min(tall, room * 2);
  const unit = Math.max(2, Math.round(wide / 320)); // a letter's dot
  const gap = unit * 6;
  const head = unit * 7 + gap * 2;
  const out: Picture = { width: wide * 2 + gap * 3, height: height + head + gap, data: Buffer.alloc(0) };
  out.data = Buffer.alloc(out.width * out.height * 4, Buffer.from([...PAPER, 255]));
  const dot = (x: number, y: number, c: number[]) => {
    if (x < 0 || y < 0 || x >= out.width || y >= out.height) return;
    const i = (y * out.width + x) * 4;
    out.data[i] = c[0];
    out.data[i + 1] = c[1];
    out.data[i + 2] = c[2];
  };
  both.forEach((p, side) => {
    const left = gap + side * (wide + gap);
    const label = side ? (before ? "AFTER" : "NEW") : after ? "BEFORE" : "REMOVED";
    if (p) {
      [...label].forEach((ch, n) =>
        LETTERS[ch].forEach((bits, r) => {
          for (let c = 0; c < 5; c++) if (bits & (16 >> c)) for (let dy = 0; dy < unit; dy++) for (let dx = 0; dx < unit; dx++) dot(left + (n * 6 + c) * unit + dx, gap + r * unit + dy, INK);
        }),
      );
      for (let y = top; y < Math.min(p.height, top + height); y++)
        for (let x = 0; x < p.width; x++) {
          const i = (y * p.width + x) * 4;
          const a = p.data[i + 3] / 255; // see-through parts show the white behind them, as in a browser
          dot(left + x, head + y - top, a === 1 ? [p.data[i], p.data[i + 1], p.data[i + 2]] : [0, 1, 2].map((k) => Math.round(p.data[i + k] * a + 255 * (1 - a))));
        }
    }
    if (box && p && before && after) {
      const pad = unit * 3;
      const [x0, x1] = [Math.max(-gap / 2, box.x - pad), Math.min(wide + gap / 2, box.x + box.width + pad)];
      const [y0, y1] = [Math.max(top, box.y - pad), Math.min(top + height, box.y + box.height + pad)];
      for (let t = 0; t < unit; t++) {
        for (let x = Math.round(x0); x < x1; x++) for (const y of [y0 + t, y1 - 1 - t]) dot(left + x, head + y - top, MARK);
        for (let y = y0; y < y1; y++) for (const x of [x0 + t, x1 - 1 - t]) dot(left + Math.round(x), head + y - top, MARK);
      }
    }
  });
  return out;
}
