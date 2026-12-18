import fontkit from '@cantoo/fontkit';
import fs from 'fs';

import {
  collectionFaceOffsets,
  extractCollectionFace,
  isFontCollectionData,
  sfntHasCffOutlines,
} from '../../src/utils/sfnt';
import { asUint8Array } from '../asUint8Array';
import { makeFontCollection, sfntTables } from './fontFixtures';

const ubuntu = asUint8Array(
  fs.readFileSync('assets/fonts/ubuntu/Ubuntu-B.ttf'),
);
const nunito = asUint8Array(
  fs.readFileSync('assets/fonts/nunito/Nunito-Regular.ttf'),
);
const fantasque = asUint8Array(
  fs.readFileSync('assets/fonts/fantasque/OTF/FantasqueSansMono-Regular.otf'),
);

const fileChecksum = (bytes: Uint8Array) => {
  let sum = 0;
  for (let i = 0; i < bytes.length; i += 4) {
    sum =
      (sum +
        (((bytes[i] << 24) |
          ((bytes[i + 1] ?? 0) << 16) |
          ((bytes[i + 2] ?? 0) << 8) |
          (bytes[i + 3] ?? 0)) >>>
          0)) >>>
      0;
  }
  return sum;
};

describe('sfnt helpers', () => {
  const ttc = makeFontCollection([ubuntu, nunito, fantasque]);

  it('recognises collections', () => {
    expect(isFontCollectionData(ttc)).toBe(true);
    expect(isFontCollectionData(ubuntu)).toBe(false);
    expect(collectionFaceOffsets(ttc).length).toBe(3);
    expect(() => collectionFaceOffsets(ubuntu)).toThrow(
      /Not a font collection/,
    );
  });

  it('extracts each face as a standalone font with the same tables', () => {
    [ubuntu, nunito, fantasque].forEach((original, index) => {
      const face = extractCollectionFace(ttc, index);
      expect(isFontCollectionData(face)).toBe(false);
      const expected = sfntTables(original);
      const actual = sfntTables(face);
      expect([...actual.keys()].sort()).toEqual([...expected.keys()].sort());
      for (const [tag, bytes] of expected) {
        if (tag === 'head') continue; // checkSumAdjustment is recomputed
        expect(actual.get(tag)).toEqual(bytes);
      }
      expect(fileChecksum(face)).toBe(0xb1b0afba);
      const parsed = fontkit.create(face as any) as any;
      const reference = fontkit.create(original as any) as any;
      expect(parsed.postscriptName).toBe(reference.postscriptName);
      expect(parsed.numGlyphs).toBe(reference.numGlyphs);
    });
  });

  it('rejects a missing face and truncated data', () => {
    expect(() => extractCollectionFace(ttc, 3)).toThrow(/3 faces/);
    expect(() => extractCollectionFace(ttc.subarray(0, 40), 0)).toThrow();
  });

  it('detects CFF outlines', () => {
    expect(sfntHasCffOutlines(fantasque)).toBe(true);
    expect(sfntHasCffOutlines(ubuntu)).toBe(false);
    expect(sfntHasCffOutlines(extractCollectionFace(ttc, 2))).toBe(true);
  });
});
