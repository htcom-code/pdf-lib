import { RasterImage, indexedWithTransparency } from './rasterImage';

/**
 * Decoder for the first frame of a GIF87a / GIF89a image.
 *
 * The frame is placed on the logical screen the way browsers draw a still
 * GIF: pixels outside the frame, and pixels of the transparent colour, are
 * transparent. The background colour index is ignored, as browsers do.
 */

const MAX_LZW_CODES = 4096;
const MAX_PIXELS = 0x10000000; // 268M pixels: refuse absurd headers

class ByteReader {
  pos = 0;
  constructor(readonly bytes: Uint8Array) {}

  get remaining() {
    return this.bytes.length - this.pos;
  }

  u8(): number {
    if (this.pos >= this.bytes.length) {
      throw new Error('GIF: unexpected end of data');
    }
    return this.bytes[this.pos++];
  }

  u16(): number {
    const lo = this.u8();
    return lo | (this.u8() << 8);
  }

  take(n: number): Uint8Array {
    if (this.pos + n > this.bytes.length) {
      throw new Error('GIF: unexpected end of data');
    }
    const out = this.bytes.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }

  /** Skip a chain of data sub-blocks, ending with a zero-length block. */
  skipSubBlocks() {
    for (;;) {
      if (this.remaining <= 0) return;
      const size = this.u8();
      if (size === 0) return;
      this.pos = Math.min(this.pos + size, this.bytes.length);
    }
  }

  /** Concatenate a chain of data sub-blocks. Tolerates a missing terminator. */
  readSubBlocks(): Uint8Array {
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (this.remaining > 0) {
      const size = this.u8();
      if (size === 0) break;
      const n = Math.min(size, this.remaining);
      chunks.push(this.take(n));
      total += n;
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }
}

export const isGif = (bytes: Uint8Array): boolean =>
  bytes.length >= 6 &&
  bytes[0] === 0x47 && // G
  bytes[1] === 0x49 && // I
  bytes[2] === 0x46 && // F
  bytes[3] === 0x38 && // 8
  (bytes[4] === 0x37 || bytes[4] === 0x39) && // 7 | 9
  bytes[5] === 0x61; // a

/**
 * Decode GIF LZW data into `out` (one palette index per pixel). Stops when
 * `out` is full or the data ends; pixels never reached stay 0, as browsers
 * leave a truncated image.
 */
export const decodeLzw = (
  data: Uint8Array,
  minCodeSize: number,
  out: Uint8Array,
): number => {
  if (minCodeSize < 1 || minCodeSize > 11) {
    throw new Error(`GIF: invalid LZW minimum code size ${minCodeSize}`);
  }
  const clearCode = 1 << minCodeSize;
  const endCode = clearCode + 1;

  const prefix = new Uint16Array(MAX_LZW_CODES);
  const suffix = new Uint8Array(MAX_LZW_CODES);
  const firstByte = new Uint8Array(MAX_LZW_CODES);
  const lengths = new Uint16Array(MAX_LZW_CODES);
  for (let i = 0; i < clearCode; i++) {
    suffix[i] = i;
    firstByte[i] = i;
    lengths[i] = 1;
  }

  let codeSize = minCodeSize + 1;
  let codeMask = (1 << codeSize) - 1;
  let nextCode = endCode + 1;
  let prev = -1;

  let bitBuffer = 0;
  let bitCount = 0;
  let inPos = 0;
  let outPos = 0;
  const outLen = out.length;

  while (outPos < outLen) {
    while (bitCount < codeSize) {
      if (inPos >= data.length) return outPos;
      bitBuffer |= data[inPos++] << bitCount;
      bitCount += 8;
    }
    const code = bitBuffer & codeMask;
    bitBuffer >>>= codeSize;
    bitCount -= codeSize;

    if (code === clearCode) {
      codeSize = minCodeSize + 1;
      codeMask = (1 << codeSize) - 1;
      nextCode = endCode + 1;
      prev = -1;
      continue;
    }
    if (code === endCode) return outPos;

    let emitCode: number;
    if (prev === -1) {
      if (code >= clearCode) {
        // A code that is not a literal right after a clear: corrupt data.
        return outPos;
      }
      emitCode = code;
    } else if (code < nextCode) {
      emitCode = code;
      if (nextCode < MAX_LZW_CODES) {
        prefix[nextCode] = prev;
        suffix[nextCode] = firstByte[code];
        firstByte[nextCode] = firstByte[prev];
        lengths[nextCode] = lengths[prev] + 1;
        nextCode++;
      }
    } else if (code === nextCode && nextCode < MAX_LZW_CODES) {
      // The KwKwK case: the new entry is prev + first byte of prev.
      prefix[nextCode] = prev;
      suffix[nextCode] = firstByte[prev];
      firstByte[nextCode] = firstByte[prev];
      lengths[nextCode] = lengths[prev] + 1;
      emitCode = nextCode;
      nextCode++;
    } else {
      return outPos;
    }

    // Write the string for emitCode backwards into its place in `out`.
    const len = lengths[emitCode];
    let end = outPos + len;
    let c = emitCode;
    if (end > outLen) {
      // Skip the bytes that fall past the end of the image.
      for (let skip = end - outLen; skip > 0; skip--) c = prefix[c];
      end = outLen;
    }
    for (let p = end - 1; p >= outPos; p--) {
      out[p] = suffix[c];
      c = prefix[c];
    }
    outPos = end;

    prev = code;
    if (nextCode > codeMask && codeSize < 12) {
      codeSize++;
      codeMask = (1 << codeSize) - 1;
    }
  }
  return outPos;
};

const grayscalePalette = () => {
  const palette = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    palette[i * 3] = palette[i * 3 + 1] = palette[i * 3 + 2] = i;
  }
  return palette;
};

/** Expand an interlaced frame's rows into display order. */
const deinterlace = (pixels: Uint8Array, width: number, height: number) => {
  const out = new Uint8Array(pixels.length);
  const passes: [number, number][] = [
    [0, 8],
    [4, 8],
    [2, 4],
    [1, 2],
  ];
  let srcRow = 0;
  for (const [start, step] of passes) {
    for (let y = start; y < height; y += step) {
      out.set(pixels.subarray(srcRow * width, (srcRow + 1) * width), y * width);
      srcRow++;
    }
  }
  return out;
};

export const decodeGif = (bytes: Uint8Array): RasterImage => {
  if (!isGif(bytes)) throw new Error('GIF: missing GIF87a/GIF89a signature');
  const r = new ByteReader(bytes);
  r.pos = 6;

  const screenWidth = r.u16();
  const screenHeight = r.u16();
  const packed = r.u8();
  r.u8(); // background colour index: ignored, browsers draw transparent
  r.u8(); // pixel aspect ratio: ignored

  let globalPalette: Uint8Array | undefined;
  if (packed & 0x80) {
    globalPalette = r.take(3 * (1 << ((packed & 0x07) + 1)));
  }

  let transparentIndex: number | undefined;

  for (;;) {
    if (r.remaining <= 0) throw new Error('GIF: no image data');
    const introducer = r.u8();

    if (introducer === 0x3b) throw new Error('GIF: no image data');

    if (introducer === 0x21) {
      const label = r.u8();
      if (label === 0xf9) {
        const block = r.readSubBlocks();
        if (block.length >= 4 && block[0] & 0x01) transparentIndex = block[3];
      } else {
        r.skipSubBlocks();
      }
      continue;
    }

    if (introducer !== 0x2c) {
      throw new Error(`GIF: unknown block 0x${introducer.toString(16)}`);
    }

    const left = r.u16();
    const top = r.u16();
    const frameWidth = r.u16();
    const frameHeight = r.u16();
    const imagePacked = r.u8();

    let palette = globalPalette;
    if (imagePacked & 0x80) {
      palette = r.take(3 * (1 << ((imagePacked & 0x07) + 1)));
    }
    if (!palette) palette = grayscalePalette();

    const width = screenWidth || frameWidth;
    const height = screenHeight || frameHeight;
    if (width === 0 || height === 0) throw new Error('GIF: empty image');
    if (width * height > MAX_PIXELS || frameWidth * frameHeight > MAX_PIXELS) {
      throw new Error(`GIF: image too large (${width}x${height})`);
    }

    const minCodeSize = r.u8();
    const data = r.readSubBlocks();

    let frame = new Uint8Array(frameWidth * frameHeight);
    decodeLzw(data, minCodeSize, frame);
    if (imagePacked & 0x40) frame = deinterlace(frame, frameWidth, frameHeight);

    const coversScreen =
      left === 0 && top === 0 && frameWidth === width && frameHeight === height;

    let indices: Uint8Array;
    let outside: Uint8Array | undefined;
    if (coversScreen) {
      indices = frame;
    } else {
      indices = new Uint8Array(width * height);
      outside = new Uint8Array(width * height).fill(1);
      const rows = Math.min(frameHeight, Math.max(0, height - top));
      const cols = Math.min(frameWidth, Math.max(0, width - left));
      for (let y = 0; y < rows; y++) {
        const src = y * frameWidth;
        const dst = (top + y) * width + left;
        indices.set(frame.subarray(src, src + cols), dst);
        outside.fill(0, dst, dst + cols);
      }
    }

    // Copy so a later palette extension does not write into `bytes`.
    const paletteCopy = new Uint8Array(palette);
    const tIndex =
      transparentIndex !== undefined && transparentIndex < 256
        ? transparentIndex
        : undefined;

    return indexedWithTransparency(
      width,
      height,
      paletteCopy,
      indices,
      outside,
      tIndex,
    );
  }
};
