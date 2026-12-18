/**
 * Helpers for sfnt font files (TrueType / OpenType) and TrueType collections
 * (`.ttc` / `.otc`).
 */

const tag = (bytes: Uint8Array, offset: number) =>
  String.fromCharCode(
    bytes[offset],
    bytes[offset + 1],
    bytes[offset + 2],
    bytes[offset + 3],
  );

/** True when `bytes` is a TrueType/OpenType collection (`ttcf` header). */
export const isFontCollectionData = (bytes: Uint8Array): boolean =>
  bytes.length >= 12 && tag(bytes, 0) === 'ttcf';

/** Byte offsets of each face's table directory in a collection. */
export const collectionFaceOffsets = (bytes: Uint8Array): number[] => {
  if (!isFontCollectionData(bytes)) throw new Error('Not a font collection');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const numFonts = view.getUint32(8);
  if (12 + numFonts * 4 > bytes.length) {
    throw new Error('Font collection header is truncated');
  }
  const offsets: number[] = [];
  for (let i = 0; i < numFonts; i++) offsets.push(view.getUint32(12 + i * 4));
  return offsets;
};

const checksum = (bytes: Uint8Array, start: number, length: number) => {
  let sum = 0;
  const end = start + length;
  for (let i = start; i < end; i += 4) {
    const word =
      ((bytes[i] << 24) |
        ((bytes[i + 1] ?? 0) << 16) |
        ((bytes[i + 2] ?? 0) << 8) |
        (bytes[i + 3] ?? 0)) >>>
      0;
    sum = (sum + word) >>> 0;
  }
  return sum;
};

/**
 * Copy face `index` of a collection into a standalone sfnt file: its table
 * directory and the tables it points at, 4-byte aligned, with the `head`
 * table's checkSumAdjustment recomputed for the new file. Tables shared with
 * other faces are copied, so the result does not depend on the collection.
 */
export const extractCollectionFace = (
  bytes: Uint8Array,
  index: number,
): Uint8Array => {
  const offsets = collectionFaceOffsets(bytes);
  if (index < 0 || index >= offsets.length) {
    throw new Error(
      `Font collection has ${offsets.length} faces; face ${index} does not exist`,
    );
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dir = offsets[index];
  if (dir + 12 > bytes.length) throw new Error('Font collection is truncated');
  const sfntVersion = view.getUint32(dir);
  const numTables = view.getUint16(dir + 4);
  if (dir + 12 + numTables * 16 > bytes.length) {
    throw new Error('Font collection is truncated');
  }

  const tables: {
    tag: number;
    checkSum: number;
    offset: number;
    length: number;
  }[] = [];
  for (let i = 0; i < numTables; i++) {
    const rec = dir + 12 + i * 16;
    const t = {
      tag: view.getUint32(rec),
      checkSum: view.getUint32(rec + 4),
      offset: view.getUint32(rec + 8),
      length: view.getUint32(rec + 12),
    };
    if (t.offset + t.length > bytes.length) {
      throw new Error('Font collection table lies outside the file');
    }
    tables.push(t);
  }
  // Table records must be sorted by tag.
  tables.sort((a, b) => a.tag - b.tag);

  const headerSize = 12 + numTables * 16;
  let size = headerSize;
  for (const t of tables) size += (t.length + 3) & ~3;
  const out = new Uint8Array(size);
  const ov = new DataView(out.buffer);

  let entrySelector = 0;
  while (1 << (entrySelector + 1) <= numTables) entrySelector++;
  const searchRange = (1 << entrySelector) * 16;
  ov.setUint32(0, sfntVersion);
  ov.setUint16(4, numTables);
  ov.setUint16(6, searchRange);
  ov.setUint16(8, entrySelector);
  ov.setUint16(10, numTables * 16 - searchRange);

  const HEAD = 0x68656164; // 'head'
  let headOffset = -1;
  let at = headerSize;
  tables.forEach((t, i) => {
    const rec = 12 + i * 16;
    ov.setUint32(rec, t.tag);
    ov.setUint32(rec + 4, t.checkSum);
    ov.setUint32(rec + 8, at);
    ov.setUint32(rec + 12, t.length);
    out.set(bytes.subarray(t.offset, t.offset + t.length), at);
    if (t.tag === HEAD && t.length >= 12) headOffset = at;
    at += (t.length + 3) & ~3;
  });

  if (headOffset >= 0) {
    ov.setUint32(headOffset + 8, 0);
    const adjustment = (0xb1b0afba - checksum(out, 0, out.length)) >>> 0;
    ov.setUint32(headOffset + 8, adjustment);
  }
  return out;
};

/** True when the sfnt's table directory has a `CFF ` or `CFF2` table. */
export const sfntHasCffOutlines = (bytes: Uint8Array): boolean => {
  if (bytes.length < 12) return false;
  if (tag(bytes, 0) === 'OTTO') return true;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const numTables = view.getUint16(4);
  for (let i = 0; i < numTables; i++) {
    const rec = 12 + i * 16;
    if (rec + 4 > bytes.length) return false;
    const t = tag(bytes, rec);
    if (t === 'CFF ' || t === 'CFF2') return true;
  }
  return false;
};
