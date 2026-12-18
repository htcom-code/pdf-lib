import { Font, Fontkit, isFontCollection } from '../types/fontkit';
import { BinaryData, assertIs, toUint8Array } from '../utils';

/** One face of a font file, as listed by [[getFontFaces]]. */
export interface FontFaceInfo {
  /** Position of the face in its file (0 for a single-font file). */
  index: number;
  /** Pass this as `EmbedFontOptions.postscriptName` to embed the face. */
  postscriptName: string | null;
  familyName: string | null;
  subfamilyName: string | null;
  /** `OS/2` usWeightClass (400 regular, 700 bold), when the font has one. */
  weight: number | null;
}

/**
 * List the faces of a font file. A single-font file (`.ttf`, `.otf`) gives
 * one entry; a collection (`.ttc`, `.otc`, `.dfont`) gives one per face.
 * Use it, for example, to let a user pick which face of a collection a font
 * registry should embed:
 *
 * ```js
 * import fontkit from '@cantoo/fontkit'
 * const faces = await getFontFaces(fontkit, ttcBytes)
 * // [{ index: 0, postscriptName: 'MyGothic-Regular', ... }, ...]
 * const font = await pdfDoc.embedFont(ttcBytes, {
 *   postscriptName: faces[1].postscriptName,
 * })
 * ```
 *
 * @param fontkit The fontkit instance (the same one given to
 *                [[PDFDocument.registerFontkit]]).
 * @param data The font file: bytes, an `ArrayBuffer`, or base64.
 */
export const getFontFaces = async (
  fontkit: Fontkit,
  data: BinaryData,
): Promise<FontFaceInfo[]> => {
  assertIs(data, 'data', ['string', ArrayBuffer, 'ArrayBufferView']);
  const result = await fontkit.create(toUint8Array(data));
  if (!result) throw new Error('fontkit.create() could not read the font');
  const faces: Font[] = isFontCollection(result) ? result.fonts : [result];
  return faces.map((face, index) => ({
    index,
    postscriptName: face.postscriptName ?? null,
    familyName: face.familyName ?? null,
    subfamilyName: face.subfamilyName ?? null,
    weight: face['OS/2']?.usWeightClass ?? null,
  }));
};
