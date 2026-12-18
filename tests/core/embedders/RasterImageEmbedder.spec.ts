import { unzlibSync } from 'fflate';

import {
  BmpEmbedder,
  GifEmbedder,
  PDFArray,
  PDFContext,
  PDFDict,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
} from '../../../src/core';
import {
  bmpRows,
  makeBmp,
  makeGif,
  randomIndices,
  randomPalette,
  rng,
} from '../../utils/imageFixtures';

const streamOf = (context: PDFContext, ref: PDFRef) => {
  const stream = context.lookup(ref);
  expect(stream).toBeInstanceOf(PDFRawStream);
  return stream as PDFRawStream;
};

const num = (dict: PDFDict, key: string) =>
  (dict.get(PDFName.of(key)) as PDFNumber).asNumber();

/** Unpack `bits`-per-sample rows (byte-aligned) into one sample per byte. */
const unpack = (
  data: Uint8Array,
  width: number,
  height: number,
  bits: number,
) => {
  const rowBytes = Math.ceil((width * bits) / 8);
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const bit = x * bits;
      const byte = data[y * rowBytes + (bit >> 3)];
      out[y * width + x] = (byte >> (8 - bits - (bit & 7))) & ((1 << bits) - 1);
    }
  }
  return out;
};

describe('GifEmbedder', () => {
  it('can be constructed with GifEmbedder.for(...)', async () => {
    const gif = makeGif({
      width: 1,
      height: 1,
      globalPalette: [[0, 0, 0]],
      frames: [{ width: 1, height: 1, indices: new Uint8Array(1) }],
    });
    expect(await GifEmbedder.for(gif)).toBeInstanceOf(GifEmbedder);
  });

  for (const colors of [2, 4, 16, 256]) {
    it(`writes a ${colors}-colour GIF as /Indexed with packed samples`, async () => {
      const next = rng(colors);
      const w = 29;
      const h = 11;
      const palette = randomPalette(colors, next);
      const indices = randomIndices(w * h, colors, next);
      const embedder = await GifEmbedder.for(
        makeGif({
          width: w,
          height: h,
          globalPalette: palette,
          frames: [{ width: w, height: h, indices }],
        }),
      );
      const bits = colors <= 2 ? 1 : colors <= 4 ? 2 : colors <= 16 ? 4 : 8;
      expect(embedder.colorSpace).toBe('Indexed');
      expect(embedder.bitsPerComponent).toBe(bits);

      const context = PDFContext.create();
      const ref = await embedder.embedIntoContext(context);
      expect(context.enumerateIndirectObjects().length).toBe(1);
      const stream = streamOf(context, ref);
      const dict = stream.dict;
      expect(num(dict, 'Width')).toBe(w);
      expect(num(dict, 'Height')).toBe(h);
      expect(num(dict, 'BitsPerComponent')).toBe(bits);
      expect(dict.get(PDFName.of('Mask'))).toBeUndefined();

      const cs = dict.get(PDFName.of('ColorSpace')) as PDFArray;
      expect(cs.get(0)).toBe(PDFName.of('Indexed'));
      expect(cs.get(1)).toBe(PDFName.of('DeviceRGB'));
      expect((cs.get(2) as PDFNumber).asNumber()).toBe(colors - 1);
      expect(Array.from((cs.get(3) as PDFHexString).asBytes())).toEqual(
        palette.flat(),
      );

      expect(unpack(unzlibSync(stream.contents), w, h, bits)).toEqual(indices);
    });
  }

  it('writes the transparent colour as a colour-key mask', async () => {
    const embedder = await GifEmbedder.for(
      makeGif({
        width: 2,
        height: 1,
        globalPalette: [
          [0, 0, 0],
          [255, 255, 255],
          [1, 2, 3],
          [4, 5, 6],
        ],
        frames: [
          {
            width: 2,
            height: 1,
            indices: Uint8Array.from([2, 3]),
            transparentIndex: 2,
          },
        ],
      }),
    );
    const context = PDFContext.create();
    const dict = streamOf(
      context,
      await embedder.embedIntoContext(context),
    ).dict;
    const mask = dict.get(PDFName.of('Mask')) as PDFArray;
    expect(mask.asArray().map((n) => (n as PDFNumber).asNumber())).toEqual([
      2, 2,
    ]);
  });

  it('pads the palette to cover every index used', async () => {
    // Two palette entries but a minimum code size of 8 allows index 200.
    const embedder = await GifEmbedder.for(
      makeGif({
        width: 2,
        height: 1,
        globalPalette: [
          [9, 9, 9],
          [8, 8, 8],
        ],
        frames: [
          {
            width: 2,
            height: 1,
            indices: Uint8Array.from([0, 200]),
            minCodeSize: 8,
          },
        ],
      }),
    );
    const context = PDFContext.create();
    const dict = streamOf(
      context,
      await embedder.embedIntoContext(context),
    ).dict;
    const cs = dict.get(PDFName.of('ColorSpace')) as PDFArray;
    expect((cs.get(2) as PDFNumber).asNumber()).toBe(200);
  });

  it('can embed into a predefined ref', async () => {
    const context = PDFContext.create();
    const predefined = PDFRef.of(9999);
    const embedder = await GifEmbedder.for(
      makeGif({
        width: 1,
        height: 1,
        globalPalette: [[0, 0, 0]],
        frames: [{ width: 1, height: 1, indices: new Uint8Array(1) }],
      }),
    );
    expect(await embedder.embedIntoContext(context, predefined)).toBe(
      predefined,
    );
    expect(context.lookup(predefined)).toBeInstanceOf(PDFRawStream);
  });
});

describe('BmpEmbedder', () => {
  it('writes a 24-bit BMP as DeviceRGB without a soft mask', async () => {
    const w = 7;
    const h = 5;
    const px = (x: number, y: number) => [x * 30, y * 40, (x + y) * 10];
    const embedder = await BmpEmbedder.for(
      makeBmp({
        width: w,
        height: h,
        bpp: 24,
        data: bmpRows(w, h, 24, (x, y) => [...px(x, y)].reverse()),
      }),
    );
    expect(embedder.colorSpace).toBe('DeviceRGB');
    const context = PDFContext.create();
    const ref = await embedder.embedIntoContext(context);
    expect(context.enumerateIndirectObjects().length).toBe(1);
    const stream = streamOf(context, ref);
    expect(stream.dict.get(PDFName.of('ColorSpace'))).toBe(
      PDFName.of('DeviceRGB'),
    );
    expect(stream.dict.get(PDFName.of('SMask'))).toBeUndefined();
    const expected: number[] = [];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) expected.push(...px(x, y));
    }
    expect(Array.from(unzlibSync(stream.contents))).toEqual(expected);
  });

  it('writes 32-bit alpha as a soft mask', async () => {
    const embedder = await BmpEmbedder.for(
      makeBmp({
        width: 2,
        height: 1,
        bpp: 32,
        data: bmpRows(2, 1, 32, (x) => [1, 2, 3, x ? 0 : 200]),
      }),
    );
    const context = PDFContext.create();
    const ref = await embedder.embedIntoContext(context);
    expect(context.enumerateIndirectObjects().length).toBe(2);
    const smaskRef = streamOf(context, ref).dict.get(
      PDFName.of('SMask'),
    ) as PDFRef;
    const smask = streamOf(context, smaskRef);
    expect(smask.dict.get(PDFName.of('ColorSpace'))).toBe(
      PDFName.of('DeviceGray'),
    );
    expect(Array.from(unzlibSync(smask.contents))).toEqual([200, 0]);
  });

  it('writes an 8-bit BMP as /Indexed', async () => {
    const palette = randomPalette(256, rng(8));
    const embedder = await BmpEmbedder.for(
      makeBmp({
        width: 3,
        height: 1,
        bpp: 8,
        palette,
        data: bmpRows(3, 1, 8, (x) => x * 100),
      }),
    );
    const context = PDFContext.create();
    const stream = streamOf(context, await embedder.embedIntoContext(context));
    const cs = stream.dict.get(PDFName.of('ColorSpace')) as PDFArray;
    expect(cs.get(0)).toBe(PDFName.of('Indexed'));
    expect(Array.from(unzlibSync(stream.contents))).toEqual([0, 100, 200]);
  });
});
