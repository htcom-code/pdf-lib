/**
 * Build a TrueType/OpenType collection (.ttc / .otc) from single sfnt fonts,
 * for tests. Each face's tables are copied (no sharing), 4-byte aligned.
 */
export const makeFontCollection = (fonts: Uint8Array[]): Uint8Array => {
  const views = fonts.map(
    (f) => new DataView(f.buffer, f.byteOffset, f.byteLength),
  );
  const headerLen = 12 + 4 * fonts.length;
  const dirLens = views.map((v) => 12 + 16 * v.getUint16(4));
  let dataOffset = headerLen + dirLens.reduce((a, b) => a + b, 0);

  const dirs: Uint8Array[] = [];
  const blobs: Uint8Array[] = [];
  const faceOffsets: number[] = [];
  let dirOffset = headerLen;
  fonts.forEach((font, i) => {
    faceOffsets.push(dirOffset);
    const v = views[i];
    const numTables = v.getUint16(4);
    const dir = font.slice(0, 12 + 16 * numTables);
    const dv = new DataView(dir.buffer);
    for (let t = 0; t < numTables; t++) {
      const rec = 12 + t * 16;
      const offset = v.getUint32(rec + 8);
      const length = v.getUint32(rec + 12);
      dv.setUint32(rec + 8, dataOffset);
      const blob = new Uint8Array((length + 3) & ~3);
      blob.set(font.subarray(offset, offset + length));
      blobs.push(blob);
      dataOffset += blob.length;
    }
    dirs.push(dir);
    dirOffset += dir.length;
  });

  const header = new Uint8Array(headerLen);
  const hv = new DataView(header.buffer);
  header.set([0x74, 0x74, 0x63, 0x66]); // 'ttcf'
  hv.setUint32(4, 0x00010000);
  hv.setUint32(8, fonts.length);
  faceOffsets.forEach((o, i) => hv.setUint32(12 + 4 * i, o));

  const parts = [header, ...dirs, ...blobs];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

/** Read an sfnt's tables as tag → bytes. */
export const sfntTables = (font: Uint8Array): Map<string, Uint8Array> => {
  const v = new DataView(font.buffer, font.byteOffset, font.byteLength);
  const tables = new Map<string, Uint8Array>();
  for (let t = 0; t < v.getUint16(4); t++) {
    const rec = 12 + t * 16;
    const tag = String.fromCharCode(...font.subarray(rec, rec + 4));
    const offset = v.getUint32(rec + 8);
    tables.set(tag, font.subarray(offset, offset + v.getUint32(rec + 12)));
  }
  return tables;
};
