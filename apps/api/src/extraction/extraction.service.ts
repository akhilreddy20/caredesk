import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EXPIRING_DOC_TYPES, extractionOutputSchema, type ExtractionOutput } from '@caredesk/shared';
import { maskSensitiveText } from '../common/privacy';
import { parseDocumentText } from './text-parser';

export interface ExtractionInput {
  kind: 'text' | 'image' | 'pdf';
  title: string;
  sourceType: 'drive' | 'gmail';
  mimeType: string;
  text?: string;
  /** Retained for reader compatibility only. This service never reads or transmits media bytes. */
  data?: Buffer;
}
export interface ExtractionResult { data: ExtractionOutput; reviewReasons: string[]; attempts: number }

/** A valid empty record lets the user complete a scan without any model or OCR. */
export function emptyExtraction(): ExtractionOutput {
  return {
    doc_type: 'other', person_name: null, provider: null, reference_last4: null, amount: null,
    issue_date: null, expiry_date: null, due_date: null, coverage_start_date: null, covered_persons: [], vehicle_reg: null,
    summary: 'No readable document fields have been confirmed.', confidence: 0, evidence: [],
  };
}

/** Protect extracted facts before they leave the local parser or are persisted. */
export function redactExtraction(data: ExtractionOutput): ExtractionOutput {
  return {
    ...data,
    person_name: data.person_name ? maskSensitiveText(data.person_name) : null,
    provider: data.provider ? maskSensitiveText(data.provider) : null,
    covered_persons: data.covered_persons.map(maskSensitiveText),
    summary: maskSensitiveText(data.summary),
    evidence: data.evidence.map((entry) => ({
      ...entry,
      quote: maskSensitiveText(entry.quote).replace(
        /[\p{L}\p{N}][\p{L}\p{N}_/-]{4,}/gu,
        (token) => /reference|policy|aadhaar|pan|identity/i.test(entry.field) && /\p{N}/u.test(token)
          ? `••••${Array.from(token.replace(/[_/-]/g, '')).slice(-4).join('')}` : token,
      ),
    })),
  };
}

/** Local explicit-label rules only: no AI SDK, network request, OCR, or learned model. */
@Injectable()
export class ExtractionService {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  async extract(input: ExtractionInput): Promise<ExtractionResult> {
    const maxChars = this.config.get<number>('EXTRACT_MAX_INPUT_CHARS', 40_000);
    const originalText = input.text ?? '';
    const text = originalText.slice(0, maxChars);
    if (!text.trim()) {
      return { data: emptyExtraction(), reviewReasons: ['manual_entry_required', 'no_readable_text', 'low_confidence'], attempts: 1 };
    }
    const parsed = parseDocumentText(text);
    const data = parsed.data;
    const reasons = new Set(parsed.reviewReasons);
    // Text recovered from only part of a scanned PDF must not establish complete coverage.
    if (input.kind !== 'text') reasons.add('manual_entry_required');
    if (originalText.length > maxChars) reasons.add('input_truncated');
    if (EXPIRING_DOC_TYPES.includes(data.doc_type) && !data.expiry_date) reasons.add('missing_expiry_date');
    if (data.issue_date && data.expiry_date && data.issue_date > data.expiry_date) reasons.add('date_order_conflict');
    if (data.coverage_start_date && data.expiry_date && data.coverage_start_date > data.expiry_date) reasons.add('date_order_conflict');
    if (reasons.size) data.confidence = Math.min(data.confidence, 0.6);
    if (data.confidence < 0.7) reasons.add('low_confidence');
    return { data: extractionOutputSchema.parse(redactExtraction(data)), reviewReasons: [...reasons], attempts: 1 };
  }
}
