import { BadRequestException } from '@nestjs/common';
import { PDFParse } from 'pdf-parse';
import mammoth from 'mammoth';
import type { ExtractionInput } from '../extraction/extraction.service';

/** Preserve original page boundaries; DOCX and email lines have no stable page. */
export function textLocations(text: string, page: number | null = null) {
  return text.replace(/\r\n?/g, '\n').split('\n').map((line, index) => ({ page, line: index + 1, text: line }));
}

export interface ReadContentResult { input: ExtractionInput; sourceText: string; reviewReasons: string[] }

/** Readers never persist originals. OCR-eligible bytes stay transient until extraction finishes. */
export async function readDriveContent(data: Buffer, mimeType: string, title: string): Promise<ReadContentResult> {
  const base = { title, sourceType: 'drive' as const, mimeType };
  if (mimeType === 'image/jpeg' || mimeType === 'image/png') {
    return { input: { ...base, kind: 'image', data }, sourceText: '', reviewReasons: [] };
  }
  if (mimeType === 'application/pdf') {
    const parser = new PDFParse({ data, verbosity: 0, isEvalSupported: false, useWorkerFetch: false });
    try {
      const parsed = await parser.getText();
      const locations = parsed.pages.flatMap((page, index) => textLocations(page.text, index + 1));
      const text = parsed.pages.map((page) => page.text).join('\n\n');
      const usefulCharacters = parsed.text.replace(/[^\p{L}\p{N}]/gu, '').length;
      const scanPages = parsed.pages.some((page) => page.text.replace(/[^\p{L}\p{N}]/gu, '').length < 30);
      if (usefulCharacters < 80 || scanPages) {
        return { input: { ...base, kind: 'pdf', text, locations, data }, sourceText: text, reviewReasons: [] };
      }
      return { input: { ...base, kind: 'text', text, locations }, sourceText: text, reviewReasons: [] };
    } catch {
      // Local OCR may recover the text; otherwise the extractor marks manual review.
      return { input: { ...base, kind: 'pdf', data }, sourceText: '', reviewReasons: [] };
    } finally { await parser.destroy(); }
  }
  if (mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    try {
      const result = await mammoth.extractRawText({ buffer: data });
      return { input: { ...base, kind: 'text', text: result.value, locations: textLocations(result.value) }, sourceText: result.value,
        reviewReasons: [...(!result.value.trim() ? ['manual_entry_required'] : []),
          ...(result.messages.some((entry) => entry.type === 'warning') ? ['document_read_warning'] : [])] };
    } catch {
      return { input: { ...base, kind: 'text', text: '' }, sourceText: '', reviewReasons: ['manual_entry_required', 'document_read_warning'] };
    }
  }
  throw new BadRequestException('This document type is not supported for processing.');
}
