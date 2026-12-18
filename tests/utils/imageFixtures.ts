/**
 * Synthetic GIF and BMP fixtures for the decoder and embedder tests.
 * Everything here is generated; no third-party images are used.
 */

/** Deterministic PRNG (mulberry32). */
export const rng = (seed: number) => () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const concat = (parts: ArrayLike<number>[]): Uint8Array => {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};

const u16 = (v: number) => [v & 0xff, (v >> 8) & 0xff];
const u32 = (v: number) => [
  v & 0xff,
  (v >>> 8) & 0xff,
  (v >>> 16) & 0xff,
  (v >>> 24) & 0xff,
];

/* ------------------------------------------------------------------ GIF */

/**
 * GIF LZW encoder. With `clearWhenFull` false the table is frozen at 4096
 * entries (the "deferred clear" some encoders use).
 */
export const encodeLzw = (
  indices: Uint8Array,
  minCodeSize: number,
  clearWhenFull = true,
): Uint8Array => {
  const clear = 1 << minCodeSize;
  const eoi = clear + 1;
  const out: number[] = [];
  let bitBuf = 0;
  let bitCount = 0;
  let codeSize = minCodeSize + 1;
  const emit = (code: number) => {
    bitBuf |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      out.push(bitBuf & 0xff);
      bitBuf >>>= 8;
      bitCount -= 8;
    }
  };

  let table = new Map<number, number>();
  let nextCode = eoi + 1;
  const reset = () => {
    table = new Map();
    nextCode = eoi + 1;
    codeSize = minCodeSize + 1;
  };

  emit(clear);
  if (indices.length === 0) {
    emit(eoi);
  } else {
    let cur = indices[0];
    for (let i = 1; i < indices.length; i++) {
      const k = indices[i];
      const key = cur * 256 + k;
      const found = table.get(key);
      if (found !== undefined) {
        cur = found;
        continue;
      }
      emit(cur);
      if (nextCode < 4096) {
        table.set(key, nextCode++);
        if (nextCode > 1 << codeSize && codeSize < 12) codeSize++;
      } else if (clearWhenFull) {
        emit(clear);
        reset();
      }
      cur = k;
    }
    emit(cur);
    emit(eoi);
  }
  if (bitCount > 0) out.push(bitBuf & 0xff);
  return Uint8Array.from(out);
};

const subBlocks = (data: Uint8Array): number[] => {
  const out: number[] = [];
  for (let i = 0; i < data.length; i += 255) {
    const chunk = data.subarray(i, i + 255);
    out.push(chunk.length, ...chunk);
  }
  out.push(0);
  return out;
};

const tableBits = (entries: number) => {
  let bits = 1;
  while (1 << bits < entries) bits++;
  return bits;
};

const paddedTable = (palette: number[][]) => {
  const bits = tableBits(palette.length);
  const out: number[] = [];
  for (let i = 0; i < 1 << bits; i++) out.push(...(palette[i] ?? [0, 0, 0]));
  return { bits, bytes: out };
};

export interface GifFrame {
  left?: number;
  top?: number;
  width: number;
  height: number;
  /** Row-major indices in display order. */
  indices: Uint8Array;
  localPalette?: number[][];
  interlace?: boolean;
  transparentIndex?: number;
  minCodeSize?: number;
  clearWhenFull?: boolean;
}

export const interlaceRows = (
  indices: Uint8Array,
  width: number,
  height: number,
): Uint8Array => {
  const out = new Uint8Array(indices.length);
  let row = 0;
  for (const [start, step] of [
    [0, 8],
    [4, 8],
    [2, 4],
    [1, 2],
  ]) {
    for (let y = start; y < height; y += step) {
      out.set(indices.subarray(y * width, (y + 1) * width), row * width);
      row++;
    }
  }
  return out;
};

export const makeGif = (opts: {
  width: number;
  height: number;
  globalPalette?: number[][];
  frames: GifFrame[];
  version?: '87a' | '89a';
  extraBlocks?: number[];
}): Uint8Array => {
  const parts: ArrayLike<number>[] = [];
  parts.push([
    0x47,
    0x49,
    0x46,
    0x38,
    opts.version === '87a' ? 0x37 : 0x39,
    0x61,
  ]);
  let packed = 0;
  let gct: number[] = [];
  if (opts.globalPalette) {
    const t = paddedTable(opts.globalPalette);
    packed = 0x80 | ((t.bits - 1) << 4) | (t.bits - 1);
    gct = t.bytes;
  }
  parts.push([...u16(opts.width), ...u16(opts.height), packed, 0, 0], gct);
  if (opts.extraBlocks) parts.push(opts.extraBlocks);

  for (const f of opts.frames) {
    if (f.transparentIndex !== undefined) {
      parts.push([0x21, 0xf9, 4, 0x01, 0, 0, f.transparentIndex, 0]);
    }
    let ip = 0;
    let lct: number[] = [];
    if (f.localPalette) {
      const t = paddedTable(f.localPalette);
      ip |= 0x80 | (t.bits - 1);
      lct = t.bytes;
    }
    if (f.interlace) ip |= 0x40;
    parts.push(
      [
        0x2c,
        ...u16(f.left ?? 0),
        ...u16(f.top ?? 0),
        ...u16(f.width),
        ...u16(f.height),
        ip,
      ],
      lct,
    );
    const palEntries = (
      f.localPalette ??
      opts.globalPalette ?? [
        [0, 0, 0],
        [1, 1, 1],
      ]
    ).length;
    const minCodeSize = f.minCodeSize ?? Math.max(2, tableBits(palEntries));
    const stream = f.interlace
      ? interlaceRows(f.indices, f.width, f.height)
      : f.indices;
    parts.push(
      [minCodeSize],
      subBlocks(encodeLzw(stream, minCodeSize, f.clearWhenFull)),
    );
  }
  parts.push([0x3b]);
  return concat(parts);
};

export const randomPalette = (n: number, next: () => number) =>
  Array.from({ length: n }, () => [
    Math.floor(next() * 256),
    Math.floor(next() * 256),
    Math.floor(next() * 256),
  ]);

export const randomIndices = (
  count: number,
  colors: number,
  next: () => number,
) => Uint8Array.from({ length: count }, () => Math.floor(next() * colors));

/* ------------------------------------------------------------------ BMP */

export interface BmpOptions {
  width: number;
  height: number;
  bpp: number;
  /** 12, 40, 52, 56, 108 or 124. Default 40. */
  headerSize?: number;
  compression?: number;
  /** RGB triplets. */
  palette?: number[][];
  /** Bit masks: written after a 40-byte header, or inside V2+ headers. */
  masks?: number[];
  topDown?: boolean;
  /** Raw pixel data exactly as stored in the file. */
  data: Uint8Array;
  colorsUsed?: number;
}

export const makeBmp = (o: BmpOptions): Uint8Array => {
  const headerSize = o.headerSize ?? 40;
  const compression = o.compression ?? 0;
  let header: number[];
  if (headerSize === 12) {
    header = [
      ...u32(12),
      ...u16(o.width),
      ...u16(o.height),
      ...u16(1),
      ...u16(o.bpp),
    ];
  } else {
    const h = o.topDown ? -o.height : o.height;
    header = [
      ...u32(headerSize),
      ...u32(o.width),
      ...u32(h >>> 0),
      ...u16(1),
      ...u16(o.bpp),
      ...u32(compression),
      ...u32(o.data.length),
      ...u32(2835),
      ...u32(2835),
      ...u32(o.colorsUsed ?? 0),
      ...u32(0),
    ];
    if (headerSize > 40) {
      const masks = o.masks ?? [];
      for (let i = 0; i < 4 && header.length < headerSize; i++) {
        header.push(...u32(masks[i] ?? 0));
      }
      while (header.length < headerSize) header.push(0);
    }
  }
  const extraMasks: number[] =
    headerSize === 40 && o.masks ? o.masks.flatMap((m) => u32(m)) : [];
  const pal: number[] = [];
  for (const [r, g, b] of o.palette ?? []) {
    pal.push(b, g, r);
    if (headerSize !== 12) pal.push(0);
  }
  const dataOffset = 14 + header.length + extraMasks.length + pal.length;
  const fileSize = dataOffset + o.data.length;
  return concat([
    [0x42, 0x4d, ...u32(fileSize), 0, 0, 0, 0, ...u32(dataOffset)],
    header,
    extraMasks,
    pal,
    o.data,
  ]);
};

/** Lay out pixel rows bottom-up (or top-down) with 4-byte row padding. */
export const bmpRows = (
  width: number,
  height: number,
  bpp: number,
  pixel: (x: number, y: number) => number[] | number,
  topDown = false,
): Uint8Array => {
  const stride = Math.floor((width * bpp + 31) / 32) * 4;
  const out = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const fileRow = topDown ? y : height - 1 - y;
    const base = fileRow * stride;
    for (let x = 0; x < width; x++) {
      const v = pixel(x, y);
      if (bpp < 8) {
        const perByte = 8 / bpp;
        const shift = 8 - bpp * ((x % perByte) + 1);
        out[base + Math.floor(x / perByte)] |= (v as number) << shift;
      } else if (bpp === 8) {
        out[base + x] = v as number;
      } else {
        const bytes = v as number[];
        out.set(bytes, base + x * (bpp / 8));
      }
    }
  }
  return out;
};
