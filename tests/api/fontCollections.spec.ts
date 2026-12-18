import fontkit from '@cantoo/fontkit';
import fs from 'fs';

import {
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
  PDFRef,
  getFontFaces,
} from '../../src/index';
import { unzlibSync } from 'fflate';
import { asUint8Array } from '../asUint8Array';
import { makeFontCollection } from '../utils/fontFixtures';

const read = (p: string) => asUint8Array(fs.readFileSync(p));
const ubuntu = read('assets/fonts/ubuntu/Ubuntu-B.ttf');
const nunito = read('assets/fonts/nunito/Nunito-Regular.ttf');
const fantasqueR = read(
  'assets/fonts/fantasque/OTF/FantasqueSansMono-Regular.otf',
);
const fantasqueB = read(
  'assets/fonts/fantasque/OTF/FantasqueSansMono-Bold.otf',
);

const ttc = makeFontCollection([ubuntu, nunito]);
const otc = makeFontCollection([fantasqueR, fantasqueB]);

/** Embed, draw, save and reload; return the descendant font dict and program. */
const embedAndInspect = async (
  bytes: Uint8Array,
  options: { subset: boolean; postscriptName?: string },
) => {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(bytes, options);
  doc.addPage().drawText('Hello 123', { font, size: 20 });
  const reloaded = await PDFDocument.load(await doc.save());
  const ctx = reloaded.context;
  let cidFont: PDFDict | undefined;
  for (const [, obj] of ctx.enumerateIndirectObjects()) {
    if (
      obj instanceof PDFDict &&
      String(obj.get(PDFName.of('Subtype'))).startsWith('/CIDFontType')
    ) {
      cidFont = obj;
    }
  }
  if (!cidFont) throw new Error('no CIDFont');
  const descriptor = ctx.lookup(
    cidFont.get(PDFName.of('FontDescriptor')) as PDFRef,
  ) as PDFDict;
  const key = descriptor.get(PDFName.of('FontFile2'))
    ? 'FontFile2'
    : 'FontFile3';
  const stream = ctx.lookup(
    descriptor.get(PDFName.of(key)) as PDFRef,
  ) as PDFRawStream;
  return {
    subtype: String(cidFont.get(PDFName.of('Subtype'))),
    key,
    streamSubtype: String(stream.dict.get(PDFName.of('Subtype')) ?? ''),
    program: unzlibSync(stream.contents),
  };
};

const magic = (b: Uint8Array) => String.fromCharCode(...b.subarray(0, 4));

describe('embedding faces of font collections', () => {
  const ttcFaces = (fontkit.create(ttc as any) as any).fonts.map(
    (f: any) => f.postscriptName,
  );
  const otcFaces = (fontkit.create(otc as any) as any).fonts.map(
    (f: any) => f.postscriptName,
  );

  it('needs a postscriptName for a collection', async () => {
    const doc = await PDFDocument.create();
    doc.registerFontkit(fontkit);
    await expect(doc.embedFont(ttc)).rejects.toThrow(/postscriptName/);
  });

  for (const subset of [true, false]) {
    it(`embeds each TrueType collection face as one font (subset: ${subset})`, async () => {
      for (const name of ttcFaces) {
        const r = await embedAndInspect(ttc, { subset, postscriptName: name });
        expect(r.subtype).toBe('/CIDFontType2');
        expect(r.key).toBe('FontFile2');
        expect(magic(r.program)).not.toBe('ttcf');
        if (!subset) {
          const parsed = fontkit.create(Buffer.from(r.program)) as any;
          expect(parsed.fonts).toBeUndefined();
          expect(parsed.postscriptName).toBe(name);
        }
      }
    });

    it(`embeds each CFF collection face as CIDFontType0C (subset: ${subset})`, async () => {
      for (const name of otcFaces) {
        const r = await embedAndInspect(otc, { subset, postscriptName: name });
        expect(r.subtype).toBe('/CIDFontType0');
        expect(r.key).toBe('FontFile3');
        expect(r.streamSubtype).toBe('/CIDFontType0C');
        expect(r.program[0]).toBe(1); // bare CFF, major version 1
      }
    });
  }

  it('embeds a whole CFF .otf as CIDFontType0 with every glyph', async () => {
    const r = await embedAndInspect(fantasqueR, { subset: false });
    expect(r.subtype).toBe('/CIDFontType0');
    expect(r.key).toBe('FontFile3');
    expect(r.streamSubtype).toBe('/CIDFontType0C');
    const subsetted = await embedAndInspect(fantasqueR, { subset: true });
    expect(r.program.length).toBeGreaterThan(subsetted.program.length * 5);
  });

  it('still embeds a whole TrueType font unchanged', async () => {
    const r = await embedAndInspect(ubuntu, { subset: false });
    expect(r.subtype).toBe('/CIDFontType2');
    expect(r.program).toEqual(ubuntu);
  });
});

describe('getFontFaces()', () => {
  it('lists the faces of a collection', async () => {
    const faces = await getFontFaces(fontkit, otc);
    expect(faces.map((f) => f.index)).toEqual([0, 1]);
    expect(faces.map((f) => f.postscriptName)).toEqual([
      'FantasqueSansMono-Regular',
      'FantasqueSansMono-Bold',
    ]);
    expect(faces[0].familyName).toBe('Fantasque Sans Mono');
    expect(faces[1].subfamilyName).toBe('Bold');
    expect(faces[0].weight).toBe(400);
    expect(faces[1].weight).toBe(700);
  });

  it('lists one face for a single font, from bytes or base64', async () => {
    const faces = await getFontFaces(
      fontkit,
      Buffer.from(ubuntu).toString('base64'),
    );
    expect(faces).toHaveLength(1);
    expect(faces[0].postscriptName).toBe('Ubuntu-Bold');
  });
});
