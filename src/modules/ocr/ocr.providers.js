import { scanPage } from './localScan.js';
import { env } from '../../config/env.js';
import { ServiceUnavailableError } from '../../utils/errors.js';
import { extractStructuredFieldsFromText, OcrProviderInterface } from './ocr.interface.js';

/**
 * Embedded PDF text extractor (uses pdf-parse to detect and extract selectable text per page).
 * Works out of the box with zero external API keys.
 */
export class EmbeddedPdfOcrProvider extends OcrProviderInterface {
  get name() {
    return 'embedded';
  }

  async extract(buffer) {
    // Dynamic import of internal parser avoids pdf-parse's test-file quirk on ESM startup
    const { default: pdfParse } = await import('pdf-parse/lib/pdf-parse.js');
    const pageTexts = [];

    const options = {
      max: 50,
      pagerender: async (pageData) => {
        const textContent = await pageData.getTextContent();
        let lastY;
        let text = '';
        for (const item of textContent.items) {
          if (lastY === item.transform[5] || lastY === undefined) {
            text += item.str;
          } else {
            text += `\n${item.str}`;
          }
          lastY = item.transform[5];
        }
        pageTexts[pageData.pageNumber - 1] = text.trim();
        return text;
      },
    };

    const result = await pdfParse(new Uint8Array(buffer), options);
    const pageCount = result.numpages;
    if (!pageCount || pageCount > options.max) throw new Error('Upload a PDF with 1 to 50 pages.');
    const pages = [];
    for (let i = 0; i < pageCount; i++) {
      const embedded = pageTexts[i] || '';
      const needsScan = embedded.length <= 10;
      const scan = needsScan ? await scanPage(buffer, i) : null;
      const rawText = scan?.rawText ?? embedded;
      const { fields, tables } = extractStructuredFieldsFromText(rawText);
      pages.push({
        pageNumber: i + 1, rawText,
        method: scan?.method ?? 'embedded_text',
        evidence: scan?.evidence,
        confidence: null,
        extractedFields: fields,
        extractedTables: tables,
      });
    }

    return { pageCount, pages };
  }
}

/**
 * Google Document AI adapter — requires GOOGLE_DOCUMENT_AI_* env configuration.
 */
export class GoogleDocumentAiProvider extends OcrProviderInterface {
  get name() {
    return 'google_document_ai';
  }

  async extract(buffer, { mimeType = 'application/pdf' } = {}) {
    if (
      !env.GOOGLE_DOCUMENT_AI_PROJECT_ID ||
      !env.GOOGLE_DOCUMENT_AI_PROCESSOR_ID ||
      !env.OCR_API_KEY
    ) {
      throw new ServiceUnavailableError(
        'Google Document AI is not configured. Set GOOGLE_DOCUMENT_AI_PROJECT_ID, GOOGLE_DOCUMENT_AI_PROCESSOR_ID, and OCR_API_KEY in backend/.env.',
        'OCR_PROVIDER_NOT_CONFIGURED'
      );
    }

    const endpoint = `https://${env.GOOGLE_DOCUMENT_AI_LOCATION}-documentai.googleapis.com/v1/projects/${env.GOOGLE_DOCUMENT_AI_PROJECT_ID}/locations/${env.GOOGLE_DOCUMENT_AI_LOCATION}/processors/${env.GOOGLE_DOCUMENT_AI_PROCESSOR_ID}:process`;

    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.OCR_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        rawDocument: {
          content: buffer.toString('base64'),
          mimeType,
        },
      }),
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Google Document AI error (${response.status}): ${errText.slice(0, 300)}`);
    }

    const data = await response.json();
    const docText = data.document?.text || '';
    const docPages = data.document?.pages || [];

    const pages = docPages.length
      ? docPages.map((p, idx) => {
          const sliceText = (p.layout?.textAnchor?.textSegments || [])
            .map((seg) => docText.slice(Number(seg.startIndex || 0), Number(seg.endIndex || 0)))
            .join('')
            .trim();
          const { fields, tables } = extractStructuredFieldsFromText(sliceText || docText);
          return {
            pageNumber: idx + 1,
            rawText: sliceText || docText,
            method: 'google_document_ai',
            confidence: p.layout?.confidence ?? null,
            extractedFields: fields,
            extractedTables: tables,
          };
        })
      : [
          {
            pageNumber: 1,
            rawText: docText,
            method: 'google_document_ai',
            confidence: null,
            ...(() => {
              const s = extractStructuredFieldsFromText(docText);
              return { extractedFields: s.fields, extractedTables: s.tables };
            })(),
          },
        ];

    return { pageCount: pages.length, pages };
  }
}

export function getOcrProvider(providerName = env.OCR_PROVIDER) {
  if (providerName === 'google_document_ai') {
    return new GoogleDocumentAiProvider();
  }
  return new EmbeddedPdfOcrProvider();
}
