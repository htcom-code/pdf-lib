import { decodeBmp, isBmp } from '../../src/utils/bmp';
import { RasterImage } from '../../src/utils/rasterImage';
import { bmpRows, makeBmp, randomPalette, rng } from './imageFixtures';

const BI_RLE8 = 1;
const BI_RLE4 = 2;
const BI_BITFIELDS = 3;
const BI_ALPHABITFIELDS = 6;

const indexed = (img: RasterImage) => {
  if (img.kind !== 'indexed') {
    throw new Error(`expected indexed, got ${img.kind}`);
  }
  return img;
};
const rgb = (img: RasterImage) => {
  if (img.kind !== 'rgb') throw new Error(`expected rgb, got ${img.kind}`);
  return img;
};

describe('decodeBmp', () => {
  it('detects the signature', () => {
    expect(isBmp(new Uint8Array(30))).toBe(false);
    expect(() => decodeBmp(new Uint8Array(30))).toThrow(/signature/);
  });

  for (const bpp of [1, 2, 4, 8]) {
    for (const topDown of [false, true]) {
      it(`decodes ${bpp}-bit indexed (${topDown ? 'top-down' : 'bottom-up'})`, () => {
        const next = rng(bpp * 10 + (topDown ? 1 : 0));
        const w = 13;
        const h = 7;
        const colors = 1 << bpp;
        const palette = randomPalette(colors, next);
        const px = Array.from({ length: w * h }, () =>
          Math.floor(next() * colors),
        );
        const img = indexed(
          decodeBmp(
            makeBmp({
              width: w,
              height: h,
              bpp,
              palette,
              topDown,
              data: bmpRows(w, h, bpp, (x, y) => px[y * w + x], topDown),
            }),
          ),
        );
        expect(Array.from(img.indices)).toEqual(px);
        expect(Array.from(img.palette)).toEqual(palette.flat());
        expect(img.transparentIndex).toBeUndefined();
      });
    }
  }

  it('honours biClrUsed for a short palette', () => {
    const img = indexed(
      decodeBmp(
        makeBmp({
          width: 2,
          height: 1,
          bpp: 8,
          colorsUsed: 2,
          palette: [
            [10, 20, 30],
            [40, 50, 60],
          ],
          data: bmpRows(2, 1, 8, (x) => x),
        }),
      ),
    );
    expect(Array.from(img.palette)).toEqual([10, 20, 30, 40, 50, 60]);
  });

  it('decodes a BITMAPCOREHEADER image with a 3-byte palette', () => {
    const img = indexed(
      decodeBmp(
        makeBmp({
          headerSize: 12,
          width: 3,
          height: 2,
          bpp: 4,
          palette: Array.from({ length: 16 }, (_, i) => [i, i * 2, i * 3]),
          data: bmpRows(3, 2, 4, (x, y) => x + y * 3),
        }),
      ),
    );
    expect(Array.from(img.indices)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(Array.from(img.palette.subarray(15, 18))).toEqual([5, 10, 15]);
  });

  it('decodes 24-bit BGR', () => {
    const next = rng(24);
    const w = 5;
    const h = 3;
    const px = Array.from({ length: w * h }, () =>
      [0, 0, 0].map(() => Math.floor(next() * 256)),
    );
    const img = rgb(
      decodeBmp(
        makeBmp({
          width: w,
          height: h,
          bpp: 24,
          data: bmpRows(w, h, 24, (x, y) => [...px[y * w + x]].reverse()),
        }),
      ),
    );
    expect(Array.from(img.rgb)).toEqual(px.flat());
    expect(img.alpha).toBeUndefined();
  });

  it('decodes 16-bit 5-5-5 (BI_RGB default) and 5-6-5 (bit fields)', () => {
    const p555 = (r: number, g: number, b: number) => (r << 10) | (g << 5) | b;
    const img555 = rgb(
      decodeBmp(
        makeBmp({
          width: 2,
          height: 1,
          bpp: 16,
          data: bmpRows(2, 1, 16, (x) => {
            const v = x === 0 ? p555(31, 0, 16) : p555(0, 31, 1);
            return [v & 0xff, v >> 8];
          }),
        }),
      ),
    );
    expect(Array.from(img555.rgb)).toEqual([255, 0, 132, 0, 255, 8]);

    const p565 = (r: number, g: number, b: number) => (r << 11) | (g << 5) | b;
    const img565 = rgb(
      decodeBmp(
        makeBmp({
          width: 1,
          height: 1,
          bpp: 16,
          compression: BI_BITFIELDS,
          masks: [0xf800, 0x07e0, 0x001f],
          data: bmpRows(1, 1, 16, () => {
            const v = p565(31, 63, 0);
            return [v & 0xff, v >> 8];
          }),
        }),
      ),
    );
    expect(Array.from(img565.rgb)).toEqual([255, 255, 0]);
  });

  it('treats 32-bit BI_RGB with all-zero alpha as opaque', () => {
    const img = rgb(
      decodeBmp(
        makeBmp({
          width: 2,
          height: 1,
          bpp: 32,
          data: bmpRows(2, 1, 32, (x) => [x, 2, 3, 0]),
        }),
      ),
    );
    expect(Array.from(img.rgb)).toEqual([3, 2, 0, 3, 2, 1]);
    expect(img.alpha).toBeUndefined();
  });

  it('keeps a real alpha channel in 32-bit BI_RGB', () => {
    const img = rgb(
      decodeBmp(
        makeBmp({
          width: 2,
          height: 1,
          bpp: 32,
          data: bmpRows(2, 1, 32, (x) => [1, 2, 3, x ? 255 : 128]),
        }),
      ),
    );
    expect(Array.from(img.alpha!)).toEqual([128, 255]);
  });

  it('drops a fully opaque alpha channel', () => {
    const img = rgb(
      decodeBmp(
        makeBmp({
          width: 2,
          height: 1,
          bpp: 32,
          data: bmpRows(2, 1, 32, () => [1, 2, 3, 255]),
        }),
      ),
    );
    expect(img.alpha).toBeUndefined();
  });

  for (const headerSize of [40, 56, 108, 124]) {
    it(`reads alpha bit fields with a ${headerSize}-byte header`, () => {
      const masks = [0x0000ff00, 0x00ff0000, 0xff000000, 0x000000ff]; // BGRA-ish order
      const img = rgb(
        decodeBmp(
          makeBmp({
            headerSize,
            width: 1,
            height: 2,
            bpp: 32,
            compression: headerSize === 40 ? BI_ALPHABITFIELDS : BI_BITFIELDS,
            masks,
            data: bmpRows(1, 2, 32, (_x, y) => [y ? 255 : 64, 10, 20, 30]),
          }),
        ),
      );
      // byte0 = alpha, byte1 = red, byte2 = green, byte3 = blue
      expect(Array.from(img.rgb)).toEqual([10, 20, 30, 10, 20, 30]);
      expect(Array.from(img.alpha!)).toEqual([64, 255]);
    });
  }

  it('decodes RLE8 with runs, absolute mode, delta and end of line', () => {
    // 4x3, rows stored bottom-up:
    //   bottom row: run of 3 x idx1, end of line
    //   middle row: absolute [2,3,4] (padded to a word), end of line
    //   top row:    delta (1,0), run of 2 x idx5, end of bitmap
    const data = Uint8Array.from([
      3, 1, 0, 0, 0, 3, 2, 3, 4, 0, 0, 0, 0, 2, 1, 0, 2, 5, 0, 1,
    ]);
    const img = indexed(
      decodeBmp(
        makeBmp({
          width: 4,
          height: 3,
          bpp: 8,
          compression: BI_RLE8,
          palette: randomPalette(8, rng(5)),
          data,
        }),
      ),
    );
    // Skipped pixels are opaque black, as Chromium draws them: the palette
    // has no black entry, so one was added at index 8.
    const t = 8;
    expect(img.transparentIndex).toBeUndefined();
    expect(Array.from(img.palette.subarray(t * 3))).toEqual([0, 0, 0]);
    expect(Array.from(img.indices)).toEqual([
      t,
      5,
      5,
      t,
      2,
      3,
      4,
      t,
      1,
      1,
      1,
      t,
    ]);
  });

  it('reuses a black palette entry for skipped RLE pixels', () => {
    const img = indexed(
      decodeBmp(
        makeBmp({
          width: 3,
          height: 1,
          bpp: 8,
          compression: BI_RLE8,
          palette: [
            [9, 9, 9],
            [0, 0, 0],
            [7, 7, 7],
          ],
          data: Uint8Array.from([1, 2, 0, 1]),
        }),
      ),
    );
    expect(Array.from(img.indices)).toEqual([2, 1, 1]);
    expect(img.palette.length).toBe(9);
  });

  it('honours an explicit all-zero alpha mask', () => {
    const img = rgb(
      decodeBmp(
        makeBmp({
          headerSize: 56,
          width: 2,
          height: 1,
          bpp: 32,
          compression: BI_BITFIELDS,
          masks: [0x00ff0000, 0x0000ff00, 0x000000ff, 0xff000000],
          data: bmpRows(2, 1, 32, () => [1, 2, 3, 0]),
        }),
      ),
    );
    expect(Array.from(img.alpha!)).toEqual([0, 0]);
  });

  it('decodes RLE4 runs and absolute mode', () => {
    // 6x1: run of 3 alternating (1,2), then absolute 3 pixels (3,4,5)
    // padded to a 16-bit boundary. (An absolute run needs n >= 3: n = 2 is
    // the delta escape.)
    const data = Uint8Array.from([3, 0x12, 0, 3, 0x34, 0x50, 0, 1]);
    const img = indexed(
      decodeBmp(
        makeBmp({
          width: 6,
          height: 1,
          bpp: 4,
          compression: BI_RLE4,
          palette: randomPalette(16, rng(6)),
          data,
        }),
      ),
    );
    expect(Array.from(img.indices)).toEqual([1, 2, 1, 3, 4, 5]);
    expect(img.transparentIndex).toBeUndefined();
  });

  it('rejects unsupported and malformed files', () => {
    const base = { width: 1, height: 1, data: new Uint8Array(4) };
    expect(() =>
      decodeBmp(makeBmp({ ...base, bpp: 24, compression: 4 })),
    ).toThrow(/JPEG\/PNG/);
    expect(() =>
      decodeBmp(
        makeBmp({
          ...base,
          bpp: 24,
          compression: BI_BITFIELDS,
          masks: [1, 2, 4],
        }),
      ),
    ).toThrow();
    expect(() =>
      decodeBmp(
        makeBmp({
          ...base,
          bpp: 8,
          compression: BI_BITFIELDS,
          masks: [1, 2, 4],
        }),
      ),
    ).toThrow();
    expect(() => decodeBmp(makeBmp({ ...base, bpp: 7 }))).toThrow(/bit depth/);
    expect(() => decodeBmp(makeBmp({ ...base, width: 0, bpp: 24 }))).toThrow(
      /empty/,
    );
    expect(() =>
      decodeBmp(makeBmp({ ...base, width: 100000, height: 100000, bpp: 24 })),
    ).toThrow(/too large/);
    const bmp = makeBmp({ ...base, bpp: 24 });
    expect(() => decodeBmp(bmp.subarray(0, 20))).toThrow();
  });

  it('survives random corruption without hanging', () => {
    const next = rng(77);
    const base = makeBmp({
      width: 20,
      height: 20,
      bpp: 8,
      compression: BI_RLE8,
      palette: randomPalette(256, next),
      data: Uint8Array.from({ length: 400 }, () => Math.floor(next() * 256)),
    });
    for (let i = 0; i < 300; i++) {
      const bytes = base.slice();
      for (let k = 0; k < 4; k++) {
        bytes[54 + Math.floor(next() * (bytes.length - 54))] = Math.floor(
          next() * 256,
        );
      }
      try {
        decodeBmp(bytes);
      } catch (e) {
        expect((e as Error).message).toEqual(expect.any(String));
      }
    }
  });
});
