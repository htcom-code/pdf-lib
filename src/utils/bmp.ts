import { RasterImage, isOpaque } from './rasterImage';

/**
 * Decoder for Windows / OS/2 BMP (DIB) images.
 *
 * Supports BITMAPCOREHEADER (12), OS/2 v2 (16/64), BITMAPINFOHEADER (40) and
 * the V2/V3/V4/V5 headers (52/56/108/124); 1, 2, 4, 8, 16, 24 and 32 bits per
 * pixel; BI_RGB, BI_RLE8, BI_RLE4, BI_BITFIELDS and BI_ALPHABITFIELDS;
 * bottom-up and top-down rows.
 *
 * Edge cases follow Chromium, which draws the image in the report viewer:
 * a 32-bit BI_RGB image whose fourth bytes are all zero is opaque, and pixels
 * an RLE image skips (delta / end of line / end of bitmap) are opaque black.
 */

const BI_RGB = 0;
const BI_RLE8 = 1;
const BI_RLE4 = 2;
const BI_BITFIELDS = 3;
const BI_JPEG = 4;
const BI_PNG = 5;
const BI_ALPHABITFIELDS = 6;

const MAX_PIXELS = 0x10000000; // 268M pixels: refuse absurd headers

export const isBmp = (bytes: Uint8Array): boolean =>
  bytes.length >= 26 && bytes[0] === 0x42 && bytes[1] === 0x4d; // "BM"

class Channel {
  readonly shift: number;
  readonly max: number;
  constructor(readonly mask: number) {
    let shift = 0;
    let m = mask >>> 0;
    if (m !== 0) {
      while ((m & 1) === 0) {
        m >>>= 1;
        shift++;
      }
    }
    this.shift = shift;
    this.max = m;
  }

  /** Extract this channel from `pixel` scaled to 0..255. */
  read(pixel: number): number {
    if (this.max === 0) return 0;
    const v = ((pixel & this.mask) >>> 0) >>> this.shift;
    return this.max === 255 ? v : Math.round((v * 255) / this.max);
  }
}

const err = (msg: string) => new Error(`BMP: ${msg}`);

export const decodeBmp = (bytes: Uint8Array): RasterImage => {
  if (!isBmp(bytes)) throw err('missing "BM" signature');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (o: number) => {
    if (o + 2 > bytes.length) throw err('unexpected end of data');
    return view.getUint16(o, true);
  };
  const u32 = (o: number) => {
    if (o + 4 > bytes.length) throw err('unexpected end of data');
    return view.getUint32(o, true);
  };
  const i32 = (o: number) => {
    if (o + 4 > bytes.length) throw err('unexpected end of data');
    return view.getInt32(o, true);
  };

  const dataOffset = u32(10);
  const headerSize = u32(14);
  const h = 14; // start of the DIB header

  let width: number;
  let rawHeight: number;
  let bpp: number;
  let compression = BI_RGB;
  let colorsUsed = 0;
  let paletteEntrySize = 4;
  let masks: number[] | undefined;

  if (headerSize === 12) {
    width = u16(h + 4);
    rawHeight = view.getInt16(h + 6, true);
    bpp = u16(h + 10);
    paletteEntrySize = 3;
  } else if (headerSize >= 16) {
    width = i32(h + 4);
    rawHeight = i32(h + 8);
    bpp = u16(h + 14);
    if (headerSize >= 20) compression = u32(h + 16);
    if (headerSize >= 36) colorsUsed = u32(h + 32);
    if (headerSize >= 52) {
      masks = [u32(h + 40), u32(h + 44), u32(h + 48)];
      if (headerSize >= 56) masks.push(u32(h + 52));
    }
    // OS/2 v2 headers (16 or 64 bytes) reuse 3 and 4 for Huffman/RLE24.
    if ((headerSize === 16 || headerSize === 64) && compression >= 3) {
      throw err(`OS/2 compression ${compression} is not supported`);
    }
  } else {
    throw err(`unknown header size ${headerSize}`);
  }

  if (compression === BI_JPEG || compression === BI_PNG) {
    throw err('embedded JPEG/PNG data is not supported; embed it directly');
  }
  if (width <= 0 || rawHeight === 0) throw err('empty image');
  const topDown = rawHeight < 0;
  const height = Math.abs(rawHeight);
  if (width * height > MAX_PIXELS) {
    throw err(`image too large (${width}x${height})`);
  }

  let afterHeader = h + headerSize;
  if (
    headerSize === 40 &&
    (compression === BI_BITFIELDS || compression === BI_ALPHABITFIELDS)
  ) {
    const count = compression === BI_ALPHABITFIELDS ? 4 : 3;
    masks = [];
    for (let i = 0; i < count; i++) masks.push(u32(afterHeader + i * 4));
    afterHeader += count * 4;
  }

  const rowIndex = (y: number) => (topDown ? y : height - 1 - y);

  // Indexed formats.
  if (bpp <= 8) {
    if (![1, 2, 4, 8].includes(bpp)) throw err(`unsupported bit depth ${bpp}`);
    const maxEntries = 1 << bpp;
    let entries = colorsUsed > 0 ? Math.min(colorsUsed, 256) : maxEntries;
    const room = Math.floor(
      (Math.min(dataOffset, bytes.length) - afterHeader) / paletteEntrySize,
    );
    if (room < entries) entries = Math.max(0, room);
    const palette = new Uint8Array(Math.max(entries, 1) * 3);
    for (let i = 0; i < entries; i++) {
      const p = afterHeader + i * paletteEntrySize;
      palette[i * 3] = bytes[p + 2];
      palette[i * 3 + 1] = bytes[p + 1];
      palette[i * 3 + 2] = bytes[p];
    }

    const indices = new Uint8Array(width * height);
    let skipped: Uint8Array | undefined;

    if (compression === BI_RLE8 || compression === BI_RLE4) {
      if (topDown) throw err('RLE images cannot be top-down');
      skipped = decodeRle(
        bytes,
        dataOffset,
        width,
        height,
        compression === BI_RLE4,
        indices,
      );
    } else if (compression === BI_RGB) {
      const stride = Math.floor((width * bpp + 31) / 32) * 4;
      const perByte = 8 / bpp;
      const mask = (1 << bpp) - 1;
      for (let y = 0; y < height; y++) {
        const row = dataOffset + rowIndex(y) * stride;
        const dst = y * width;
        for (let x = 0; x < width; x++) {
          const byteAt = row + Math.floor(x / perByte);
          if (byteAt >= bytes.length) break;
          const shift = 8 - bpp * ((x % perByte) + 1);
          indices[dst + x] = (bytes[byteAt] >> shift) & mask;
        }
      }
    } else {
      throw err(`compression ${compression} is invalid for ${bpp}-bit images`);
    }

    if (skipped) {
      return fillSkippedBlack(width, height, palette, indices, skipped);
    }
    return { kind: 'indexed', width, height, palette, indices };
  }

  // Direct-colour formats.
  if (bpp !== 16 && bpp !== 24 && bpp !== 32) {
    throw err(`unsupported bit depth ${bpp}`);
  }

  let useMasks = false;
  if (compression === BI_BITFIELDS || compression === BI_ALPHABITFIELDS) {
    if (bpp === 24) throw err('bit fields are invalid for 24-bit images');
    if (!masks) throw err('missing bit field masks');
    useMasks = true;
  } else if (compression !== BI_RGB) {
    throw err(`compression ${compression} is invalid for ${bpp}-bit images`);
  }

  let m: number[];
  if (useMasks && masks) {
    m = masks;
  } else {
    // BI_RGB defaults. A V3+ header may still carry an alpha mask.
    const alphaMask = masks && masks.length > 3 ? masks[3] : 0;
    m =
      bpp === 16
        ? [0x7c00, 0x03e0, 0x001f, 0]
        : [
            0x00ff0000,
            0x0000ff00,
            0x000000ff,
            bpp === 32 ? alphaMask || 0xff000000 : 0,
          ];
  }
  const red = new Channel(m[0]);
  const green = new Channel(m[1]);
  const blue = new Channel(m[2]);
  const alphaChannel = m.length > 3 && m[3] ? new Channel(m[3]) : undefined;

  const count = width * height;
  const rgb = new Uint8Array(count * 3);
  const alpha = alphaChannel ? new Uint8Array(count) : undefined;
  const stride = Math.floor((width * bpp + 31) / 32) * 4;
  const bytesPerPixel = bpp / 8;

  for (let y = 0; y < height; y++) {
    const row = dataOffset + rowIndex(y) * stride;
    const dst = y * width;
    for (let x = 0; x < width; x++) {
      const p = row + x * bytesPerPixel;
      if (p + bytesPerPixel > bytes.length) break;
      const o = (dst + x) * 3;
      if (bpp === 24) {
        rgb[o] = bytes[p + 2];
        rgb[o + 1] = bytes[p + 1];
        rgb[o + 2] = bytes[p];
        continue;
      }
      const pixel =
        bpp === 16
          ? bytes[p] | (bytes[p + 1] << 8)
          : (bytes[p] |
              (bytes[p + 1] << 8) |
              (bytes[p + 2] << 16) |
              (bytes[p + 3] << 24)) >>>
            0;
      rgb[o] = red.read(pixel);
      rgb[o + 1] = green.read(pixel);
      rgb[o + 2] = blue.read(pixel);
      if (alpha) alpha[dst + x] = alphaChannel!.read(pixel);
    }
  }

  // A 32-bit BI_RGB image stores its fourth byte in a "reserved" slot that
  // many writers leave zero; like browsers, treat an all-zero channel there
  // as opaque. An alpha mask given explicitly (bit fields) is honoured as is.
  let finalAlpha = alpha;
  if (alpha) {
    if (isOpaque(alpha)) {
      finalAlpha = undefined;
    } else if (!useMasks) {
      let allZero = true;
      for (let i = 0; i < count; i++) {
        if (alpha[i] !== 0) {
          allZero = false;
          break;
        }
      }
      if (allZero) finalAlpha = undefined;
    }
  }

  return { kind: 'rgb', width, height, rgb, alpha: finalAlpha };
};

/**
 * Decode BI_RLE8 / BI_RLE4 data (always bottom-up) into top-down `indices`.
 * Returns a per-pixel flag array marking pixels the data never wrote, or
 * undefined when every pixel was written.
 */
const decodeRle = (
  bytes: Uint8Array,
  start: number,
  width: number,
  height: number,
  rle4: boolean,
  indices: Uint8Array,
): Uint8Array | undefined => {
  const written = new Uint8Array(width * height);
  let x = 0;
  let y = 0; // counted from the bottom row
  let p = start;
  const len = bytes.length;

  const put = (index: number) => {
    if (x < width && y < height) {
      const i = (height - 1 - y) * width + x;
      indices[i] = index;
      written[i] = 1;
    }
    x++;
  };

  while (p + 1 < len && y < height) {
    const count = bytes[p];
    const value = bytes[p + 1];
    p += 2;
    if (count > 0) {
      for (let i = 0; i < count; i++) {
        put(rle4 ? (i & 1 ? value & 0x0f : value >> 4) : value);
      }
    } else if (value === 0) {
      x = 0;
      y++;
    } else if (value === 1) {
      break;
    } else if (value === 2) {
      if (p + 1 >= len) break;
      x += bytes[p];
      y += bytes[p + 1];
      p += 2;
    } else {
      // Absolute mode: `value` literal pixels, padded to a 16-bit boundary.
      const n = value;
      const dataBytes = rle4 ? Math.ceil(n / 2) : n;
      for (let i = 0; i < n; i++) {
        const b = bytes[p + (rle4 ? i >> 1 : i)];
        if (b === undefined) break;
        put(rle4 ? (i & 1 ? b & 0x0f : b >> 4) : b);
      }
      p += dataBytes + (dataBytes & 1);
    }
  }

  for (let i = 0, n = written.length; i < n; i++) {
    if (!written[i]) {
      const skipped = new Uint8Array(written.length);
      for (let j = i; j < n; j++) skipped[j] = written[j] ? 0 : 1;
      return skipped;
    }
  }
  return undefined;
};

/**
 * Paint the pixels an RLE image skipped as opaque black, as Chromium does.
 * Reuses a black palette entry, adds one when the palette has room, or
 * falls back to RGB.
 */
const fillSkippedBlack = (
  width: number,
  height: number,
  palette: Uint8Array,
  indices: Uint8Array,
  skipped: Uint8Array,
): RasterImage => {
  const entries = palette.length / 3;
  let black = -1;
  for (let i = 0; i < entries; i++) {
    if (
      palette[i * 3] === 0 &&
      palette[i * 3 + 1] === 0 &&
      palette[i * 3 + 2] === 0
    ) {
      black = i;
      break;
    }
  }
  if (black < 0 && entries < 256) {
    const extended = new Uint8Array(palette.length + 3);
    extended.set(palette);
    palette = extended;
    black = entries;
  }
  if (black >= 0) {
    for (let i = 0, n = indices.length; i < n; i++) {
      if (skipped[i]) indices[i] = black;
    }
    return { kind: 'indexed', width, height, palette, indices };
  }
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0, n = indices.length; i < n; i++) {
    if (skipped[i]) continue;
    const p = indices[i] * 3;
    rgb[i * 3] = palette[p];
    rgb[i * 3 + 1] = palette[p + 1];
    rgb[i * 3 + 2] = palette[p + 2];
  }
  return { kind: 'rgb', width, height, rgb };
};
