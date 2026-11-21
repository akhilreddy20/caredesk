import { BadRequestException } from '@nestjs/common';
import { PDFParse } from 'pdf-parse';
import mammoth from 'mammoth';
import type { ExtractionInput } from '../extraction/extraction.service';

export interface ReadContentResult { input: ExtractionInput; sourceText: string; reviewReasons: string[] }

/** Readers consume in-memory bytes only; they never write original documents. */
export async function readDriveContent(data: Buffer, mimeType: string, title: string): Promise<ReadContentResult> {
  const base = { title, sourceType: 'drive' as const, mimeType };
  if (mimeType === 'image/jpeg' || mimeType === 'image/png') {
    return { input: { ...base, kind: 'image', data }, sourceText: '', reviewReasons: [] };
  }
  if (mimeType === 'application/pdf') {
    const parser = new PDFParse({ data });
    try {
      const parsed = await parser.getText();
      const usefulCharacters = parsed.text.replace(/[^\p{L}\p{N}]/gu, '').length;
      const scanPages = parsed.pages.some((page) => page.text.replace(/[^\p{L}\p{N}]/gu, '').length < 30);
      if (usefulCharacters < 80 || scanPages) {
        return { input: { ...base, kind: 'pdf', data }, sourceText: '', reviewReasons: [] };
      }
      return { input: { ...base, kind: 'text', text: parsed.text }, sourceText: parsed.text, reviewReasons: [] };
    } catch {
      // PDF text extraction may fail on scans or unusual encodings. Vision gets
      // the original PDF transiently; unsupported/password-protected PDFs fail safely.
      return { input: { ...base, kind: 'pdf', data }, sourceText: '', reviewReasons: [] };
    } finally { await parser.destroy(); }
  }
  if (mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    const result = await mammoth.extractRawText({ buffer: data });
    if (!result.value.trim()) throw new BadRequestException('DOCX has no readable text. Export image-only Word documents as PDF first.');
    return { input: { ...base, kind: 'text', text: result.value }, sourceText: result.value,
      reviewReasons: result.messages.some((entry) => entry.type === 'warning') ? ['document_read_warning'] : [] };
  }
  throw new BadRequestException('This document type is not supported for processing.');
}
