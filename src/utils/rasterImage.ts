/**
 * A decoded raster image, in the shape the image embedders write into a PDF.
 *
 * - `indexed`: one palette index per pixel (row-major, top-down). `palette`
 *   holds RGB triplets. `transparentIndex`, when set, is a palette entry that
 *   must be shown as fully transparent (written as a colour-key mask).
 * - `rgb`: three bytes per pixel (row-major, top-down). `alpha`, when set,
 *   holds one byte per pixel (written as a soft mask).
 */
export type RasterImage =
  | {
      kind: 'indexed';
      width: number;
      height: number;
      palette: Uint8Array;
      indices: Uint8Array;
      transparentIndex?: number;
    }
  | {
      kind: 'rgb';
      width: number;
      height: number;
      rgb: Uint8Array;
      alpha?: Uint8Array;
    };

const MAX_PALETTE_ENTRIES = 256;

/**
 * Build an indexed image whose pixels flagged in `transparent` must render
 * as fully transparent. Uses, in order: the given transparent index, a new
 * palette entry when the palette has room, or an RGB image with an alpha
 * channel when it does not.
 */
export const indexedWithTransparency = (
  width: number,
  height: number,
  palette: Uint8Array,
  indices: Uint8Array,
  transparent: Uint8Array | undefined,
  transparentIndex: number | undefined,
): RasterImage => {
  if (!transparent) {
    return {
      kind: 'indexed',
      width,
      height,
      palette,
      indices,
      transparentIndex,
    };
  }

  if (transparentIndex !== undefined) {
    for (let i = 0, len = indices.length; i < len; i++) {
      if (transparent[i]) indices[i] = transparentIndex;
    }
    return {
      kind: 'indexed',
      width,
      height,
      palette,
      indices,
      transparentIndex,
    };
  }

  const entries = palette.length / 3;
  if (entries < MAX_PALETTE_ENTRIES) {
    const extended = new Uint8Array(palette.length + 3);
    extended.set(palette);
    for (let i = 0, len = indices.length; i < len; i++) {
      if (transparent[i]) indices[i] = entries;
    }
    return {
      kind: 'indexed',
      width,
      height,
      palette: extended,
      indices,
      transparentIndex: entries,
    };
  }

  return indexedToRgb(width, height, palette, indices, transparent);
};

const indexedToRgb = (
  width: number,
  height: number,
  palette: Uint8Array,
  indices: Uint8Array,
  transparent: Uint8Array,
): RasterImage => {
  const count = width * height;
  const rgb = new Uint8Array(count * 3);
  const alpha = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const p = indices[i] * 3;
    rgb[i * 3] = palette[p];
    rgb[i * 3 + 1] = palette[p + 1];
    rgb[i * 3 + 2] = palette[p + 2];
    alpha[i] = transparent[i] ? 0 : 255;
  }
  return { kind: 'rgb', width, height, rgb, alpha };
};

/**
 * Make sure every index used by `indices` has a palette entry, padding the
 * palette with black. A PDF reader may reject an index above `hival`.
 */
export const paletteCoveringIndices = (
  palette: Uint8Array,
  indices: Uint8Array,
): Uint8Array => {
  let max = 0;
  for (let i = 0, len = indices.length; i < len; i++) {
    if (indices[i] > max) max = indices[i];
  }
  const needed = (max + 1) * 3;
  if (palette.length >= needed) return palette;
  const padded = new Uint8Array(needed);
  padded.set(palette);
  return padded;
};

/** Smallest PDF bit depth (1, 2, 4 or 8) able to hold `entries` indices. */
export const bitsForPaletteSize = (entries: number): 1 | 2 | 4 | 8 => {
  if (entries <= 2) return 1;
  if (entries <= 4) return 2;
  if (entries <= 16) return 4;
  return 8;
};

/**
 * Pack one byte per sample into `bits` bits per sample, each row starting on
 * a byte boundary as PDF image data requires.
 */
export const packSamples = (
  samples: Uint8Array,
  width: number,
  height: number,
  bits: 1 | 2 | 4 | 8,
): Uint8Array => {
  if (bits === 8) return samples;
  const rowBytes = Math.ceil((width * bits) / 8);
  const out = new Uint8Array(rowBytes * height);
  const perByte = 8 / bits;
  for (let y = 0; y < height; y++) {
    const src = y * width;
    const dst = y * rowBytes;
    for (let x = 0; x < width; x++) {
      const shift = 8 - bits * ((x % perByte) + 1);
      out[dst + Math.floor(x / perByte)] |= samples[src + x] << shift;
    }
  }
  return out;
};

/** True when every byte of `alpha` is 255, so no soft mask is needed. */
export const isOpaque = (alpha: Uint8Array): boolean => {
  for (let i = 0, len = alpha.length; i < len; i++) {
    if (alpha[i] !== 255) return false;
  }
  return true;
};
