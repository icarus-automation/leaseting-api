import { dirname, resolve, sep } from 'node:path';

import pdfMake from 'pdfmake';
import robotoFonts from 'pdfmake/fonts/Roboto.js';
import type { TDocumentDefinitions } from 'pdfmake/interfaces';

const FONT_DIR = resolve(dirname(require.resolve('pdfmake/fonts/Roboto.js')), 'Roboto') + sep;

// A document can load its own fonts and nothing else: no URL, no other file.
pdfMake.setFonts(robotoFonts as never);
pdfMake.setUrlAccessPolicy(() => false);
pdfMake.setLocalAccessPolicy((path) => resolve(path).startsWith(FONT_DIR));

export async function renderPdfDefinition(definition: TDocumentDefinitions): Promise<Buffer> {
  return pdfMake.createPdf(definition).getBuffer();
}
