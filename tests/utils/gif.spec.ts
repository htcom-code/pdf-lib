import { decodeGif, decodeLzw, isGif } from '../../src/utils/gif';
import {
  encodeLzw,
  makeGif,
  randomIndices,
  randomPalette,
  rng,
} from './imageFixtures';

const flat = (palette: number[][]) => Uint8Array.from(palette.flat());

describe('decodeLzw', () => {
  it('round-trips random data at every minimum code size', () => {
    const next = rng(1);
    for (let min = 2; min <= 8; min++) {
      const src = randomIndices(5000, 1 << min, next);
      const out = new Uint8Array(src.length);
      const n = decodeLzw(encodeLzw(src, min), min, out);
      expect(n).toBe(src.length);
      expect(out).toEqual(src);
    }
  });

  it('handles a full table with a clear code and with a frozen table', () => {
    const next = rng(2);
    // Low-entropy data grows the table past 4096 entries quickly.
    const src = Uint8Array.from({ length: 200_000 }, (_, i) =>
      next() < 0.9 ? (i >> 5) & 0xff : Math.floor(next() * 256),
    );
    for (const clearWhenFull of [true, false]) {
      const out = new Uint8Array(src.length);
      decodeLzw(encodeLzw(src, 8, clearWhenFull), 8, out);
      expect(out).toEqual(src);
    }
  });

  it('round-trips a long run (KwKwK codes)', () => {
    const src = new Uint8Array(70_000).fill(3);
    const out = new Uint8Array(src.length);
    decodeLzw(encodeLzw(src, 2), 2, out);
    expect(out).toEqual(src);
  });

  it('stops at the end of truncated data without throwing', () => {
    const src = randomIndices(4000, 16, rng(3));
    const data = encodeLzw(src, 4);
    const out = new Uint8Array(src.length);
    const n = decodeLzw(data.subarray(0, data.length >> 1), 4, out);
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThan(src.length);
    expect(out.subarray(0, n)).toEqual(src.subarray(0, n));
  });

  it('ignores data past the end of the image', () => {
    const src = randomIndices(1000, 4, rng(4));
    const out = new Uint8Array(600);
    expect(decodeLzw(encodeLzw(src, 2), 2, out)).toBe(600);
    expect(out).toEqual(src.subarray(0, 600));
  });

  it('rejects an invalid minimum code size', () => {
    expect(() => decodeLzw(new Uint8Array(4), 0, new Uint8Array(1))).toThrow();
    expect(() => decodeLzw(new Uint8Array(4), 12, new Uint8Array(1))).toThrow();
  });
});

describe('decodeGif', () => {
  it('detects the signature', () => {
    expect(
      isGif(
        makeGif({
          width: 1,
          height: 1,
          globalPalette: [[0, 0, 0]],
          frames: [{ width: 1, height: 1, indices: new Uint8Array(1) }],
        }),
      ),
    ).toBe(true);
    expect(isGif(new TextEncoder().encode('GIF88a'))).toBe(false);
    expect(() => decodeGif(new Uint8Array([1, 2, 3]))).toThrow(/signature/);
  });

  it('decodes a full-screen frame with a global palette', () => {
    const next = rng(10);
    const palette = randomPalette(16, next);
    const indices = randomIndices(37 * 23, 16, next);
    const img = decodeGif(
      makeGif({
        width: 37,
        height: 23,
        globalPalette: palette,
        frames: [{ width: 37, height: 23, indices }],
      }),
    );
    expect(img.kind).toBe('indexed');
    if (img.kind !== 'indexed') return;
    expect(img.width).toBe(37);
    expect(img.height).toBe(23);
    expect(img.indices).toEqual(indices);
    expect(img.palette).toEqual(flat(palette));
    expect(img.transparentIndex).toBeUndefined();
  });

  it('decodes GIF87a, interlaced rows and a local palette', () => {
    const next = rng(11);
    const local = randomPalette(256, next);
    const indices = randomIndices(19 * 41, 256, next);
    const img = decodeGif(
      makeGif({
        version: '87a',
        width: 19,
        height: 41,
        globalPalette: randomPalette(4, next),
        frames: [
          {
            width: 19,
            height: 41,
            indices,
            localPalette: local,
            interlace: true,
          },
        ],
      }),
    );
    if (img.kind !== 'indexed') throw new Error('expected indexed');
    expect(img.indices).toEqual(indices);
    expect(img.palette).toEqual(flat(local));
  });

  it('keeps the transparent index', () => {
    const indices = Uint8Array.from([0, 1, 2, 3, 3, 2, 1, 0]);
    const img = decodeGif(
      makeGif({
        width: 4,
        height: 2,
        globalPalette: [
          [255, 0, 0],
          [0, 255, 0],
          [0, 0, 255],
          [9, 9, 9],
        ],
        frames: [{ width: 4, height: 2, indices, transparentIndex: 3 }],
      }),
    );
    if (img.kind !== 'indexed') throw new Error('expected indexed');
    expect(img.transparentIndex).toBe(3);
    expect(img.indices).toEqual(indices);
  });

  it('places a smaller frame on a transparent screen', () => {
    const img = decodeGif(
      makeGif({
        width: 4,
        height: 3,
        globalPalette: [
          [1, 1, 1],
          [2, 2, 2],
        ],
        frames: [
          {
            left: 1,
            top: 1,
            width: 2,
            height: 2,
            indices: Uint8Array.from([1, 1, 1, 0]),
          },
        ],
      }),
    );
    if (img.kind !== 'indexed') throw new Error('expected indexed');
    // A third palette entry was added for the transparent area.
    expect(img.transparentIndex).toBe(2);
    expect(Array.from(img.indices)).toEqual([
      2, 2, 2, 2, 2, 1, 1, 2, 2, 1, 0, 2,
    ]);
  });

  it('falls back to RGB + alpha when a full palette has no room', () => {
    const next = rng(12);
    const palette = randomPalette(256, next);
    const img = decodeGif(
      makeGif({
        width: 3,
        height: 1,
        globalPalette: palette,
        frames: [
          { left: 1, width: 2, height: 1, indices: Uint8Array.from([5, 255]) },
        ],
      }),
    );
    if (img.kind !== 'rgb') throw new Error('expected rgb');
    expect(Array.from(img.alpha!)).toEqual([0, 255, 255]);
    expect(Array.from(img.rgb.subarray(3))).toEqual([
      ...palette[5],
      ...palette[255],
    ]);
  });

  it('uses the first frame of an animation and skips extensions', () => {
    const app = [
      0x21,
      0xff,
      11,
      ...new TextEncoder().encode('NETSCAPE2.0'),
      3,
      1,
      0,
      0,
      0,
    ];
    const comment = [0x21, 0xfe, 3, 0x61, 0x62, 0x63, 0];
    const img = decodeGif(
      makeGif({
        width: 2,
        height: 1,
        globalPalette: [
          [0, 0, 0],
          [255, 255, 255],
        ],
        extraBlocks: [...app, ...comment],
        frames: [
          { width: 2, height: 1, indices: Uint8Array.from([1, 0]) },
          { width: 2, height: 1, indices: Uint8Array.from([0, 1]) },
        ],
      }),
    );
    if (img.kind !== 'indexed') throw new Error('expected indexed');
    expect(Array.from(img.indices)).toEqual([1, 0]);
  });

  it('uses a grayscale palette when the file has none', () => {
    const img = decodeGif(
      makeGif({
        width: 2,
        height: 1,
        frames: [
          {
            width: 2,
            height: 1,
            indices: Uint8Array.from([0, 1]),
            minCodeSize: 8,
          },
        ],
      }),
    );
    if (img.kind !== 'indexed') throw new Error('expected indexed');
    expect(img.palette.length).toBe(256 * 3);
    expect(Array.from(img.palette.subarray(3, 6))).toEqual([1, 1, 1]);
  });

  it('throws on files without image data', () => {
    const header = makeGif({
      width: 1,
      height: 1,
      globalPalette: [[0, 0, 0]],
      frames: [],
    });
    expect(() => decodeGif(header)).toThrow(/no image data/);
    expect(() => decodeGif(header.subarray(0, header.length - 1))).toThrow();
  });

  it('throws on an unknown block', () => {
    const gif = makeGif({
      width: 1,
      height: 1,
      globalPalette: [[0, 0, 0]],
      frames: [],
      extraBlocks: [0x99],
    });
    expect(() => decodeGif(gif)).toThrow(/unknown block/);
  });

  it('survives random corruption without hanging', () => {
    const next = rng(13);
    const base = makeGif({
      width: 30,
      height: 30,
      globalPalette: randomPalette(64, next),
      frames: [
        { width: 30, height: 30, indices: randomIndices(900, 64, next) },
      ],
    });
    for (let i = 0; i < 300; i++) {
      const bytes = base.slice();
      for (let k = 0; k < 4; k++) {
        bytes[13 + Math.floor(next() * (bytes.length - 13))] = Math.floor(
          next() * 256,
        );
      }
      try {
        decodeGif(bytes);
      } catch (e) {
        expect((e as Error).message).toEqual(expect.any(String));
      }
    }
  });
});
