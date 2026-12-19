// Import the built ESM entry (es/index.js) with plain Node, without a bundler,
// and use a standard font so the vendored JSON font metrics are loaded.
// Guards against cantoo-scribe/pdf-lib#156 (JSON imports without
// `with { type: 'json' }` throw ERR_IMPORT_ATTRIBUTE_MISSING under Node).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const walk = (dir) =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });

const bare = walk('es')
  .filter((f) => f.endsWith('.js'))
  .flatMap((f) =>
    [
      ...readFileSync(f, 'utf8').matchAll(/from '([^']+\.json)'(?!\s+with)/g),
    ].map((m) => `${f}: ${m[1]}`),
  );
if (bare.length) {
  console.error(
    'JSON imports without an import attribute:\n' + bare.join('\n'),
  );
  process.exit(1);
}

const { PDFDocument, StandardFonts } = await import(
  pathToFileURL(join('es', 'index.js')).href
);
const doc = await PDFDocument.create();
const font = await doc.embedFont(StandardFonts.Helvetica);
doc.addPage().drawText('ESM check', { font });
const bytes = await doc.save();
console.log(`es/ imports under Node ESM (${bytes.length} byte PDF)`);
