import { ExecutionError } from '../../../shared/src/errors.js';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

export type TextPage = { text: string; page?: number };
export function chunkPages(pages: TextPage[], size: number, overlap: number) {
  const chunks: { text: string; page?: number; offset: number }[] = [];
  for (const page of pages) {
    const text = page.text
      .normalize('NFC')
      .replaceAll('\u0000', '')
      .replace(/\s+/gu, ' ')
      .trim();
    const characters = [...text];
    for (let offset = 0; offset < characters.length; offset += size - overlap) {
      if (chunks.length >= 32)
        throw new ExecutionError('PERMANENT', 'DOCUMENT_CHUNK_LIMIT');
      const chunk = characters.slice(offset, offset + size).join('');
      if (Buffer.byteLength(chunk) > 8192)
        throw new ExecutionError('PERMANENT', 'DOCUMENT_CHUNK_BYTE_LIMIT');
      chunks.push({ text: chunk, offset, page: page.page });
      if (offset + size >= characters.length) break;
    }
  }
  if (!chunks.length)
    throw new ExecutionError('PERMANENT', 'DOCUMENT_NO_EXTRACTABLE_TEXT');
  return chunks;
}

export async function extractText(
  source: Uint8Array,
  type: string,
  signal: AbortSignal,
): Promise<TextPage[]> {
  try {
    if (type !== 'application/pdf')
      return [
        { text: new TextDecoder('utf-8', { fatal: true }).decode(source) },
      ];
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const assets = dirname(
      createRequire(__filename).resolve('pdfjs-dist/package.json'),
    );
    const assetUrl = (directory: string) =>
      `${resolve(assets, directory).replaceAll('\\', '/')}/`;
    signal.throwIfAborted();
    const task = getDocument({
      data: Uint8Array.from(source),
      disableFontFace: true,
      useSystemFonts: false,
      useWasm: false,
      stopAtErrors: true,
      disableRange: true,
      disableStream: true,
      standardFontDataUrl: assetUrl('standard_fonts'),
      cMapUrl: assetUrl('cmaps'),
    });
    const abort = () => {
      void task.destroy().catch(() => {});
    };
    signal.addEventListener('abort', abort, { once: true });
    try {
      const pdf = await task.promise;
      if (pdf.numPages > 32)
        throw new ExecutionError('PERMANENT', 'DOCUMENT_PAGE_LIMIT');
      const result: TextPage[] = [];
      let chars = 0;
      for (let page = 1; page <= pdf.numPages; page++) {
        signal.throwIfAborted();
        const item = await pdf.getPage(page);
        const text = (await item.getTextContent()).items
          .map((v) => ('str' in v ? v.str : ''))
          .join(' ');
        chars += text.length;
        if (chars > 131072)
          throw new ExecutionError('PERMANENT', 'DOCUMENT_TEXT_LIMIT');
        result.push({ page, text });
        item.cleanup();
      }
      return result;
    } finally {
      signal.removeEventListener('abort', abort);
      await task.destroy();
    }
  } catch (error) {
    if (error instanceof ExecutionError) throw error;
    if (signal.aborted)
      throw new ExecutionError('CANCELLED', 'DOCUMENT_PARSE_CANCELLED');
    throw new ExecutionError('PERMANENT', 'DOCUMENT_INVALID_CONTENT');
  }
}
