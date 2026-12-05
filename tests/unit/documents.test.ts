import { expect, it } from 'vitest';
import {
  chunkPages,
  extractText,
} from '../../packages/ai-engine/src/rag/documents.js';
import {
  dimension,
  mockEmbedding,
  vectorParameter,
} from '../../packages/ai-engine/src/rag/embedding.js';

it('normalizes Unicode, bounds chunks and preserves page-relative offsets', () => {
  expect(chunkPages([{ page: 3, text: '  A  B  C  D  E  ' }], 5, 1)).toEqual([
    { page: 3, offset: 0, text: 'A B C' },
    { page: 3, offset: 4, text: 'C D E' },
  ]);
  expect(() => chunkPages([{ text: 'a'.repeat(1000) }], 10, 5)).toThrow(
    'DOCUMENT_CHUNK_LIMIT',
  );
  expect(mockEmbedding('Express Shipping')).toEqual(
    mockEmbedding('shipping express'),
  );
  expect(mockEmbedding('tracking')).toHaveLength(dimension);
  expect(() => vectorParameter(Array(dimension).fill(0))).toThrow(
    'EMBEDDING_INVALID_VECTOR',
  );
});

it('extracts text and page provenance from an isolated synthetic PDF', async () => {
  const content = 'BT /F1 12 Tf 10 30 Td (Invoice INV-42) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 100] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let pdf = '%PDF-1.7\n';
  const offsets = objects.map((value, i) => {
    const start = pdf.length;
    pdf += `${i + 1} 0 obj\n${value}\nendobj\n`;
    return start;
  });
  const xref = pdf.length;
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.map((v) => `${String(v).padStart(10, '0')} 00000 n \n`).join('')}`;
  pdf += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  await expect(
    extractText(Buffer.from(pdf), 'application/pdf', AbortSignal.timeout(8000)),
  ).resolves.toEqual([{ text: 'Invoice INV-42', page: 1 }]);
});
