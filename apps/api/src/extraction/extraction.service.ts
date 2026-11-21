import { Inject, Injectable, BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EXPIRING_DOC_TYPES, extractionOutputSchema, type ExtractionOutput } from '@caredesk/shared';
import { maskSensitiveText } from '../common/privacy';
import { JsonLlmService } from './json-llm.service';
import { EXTRACTION_SYSTEM_PROMPT } from './extraction.prompt';

export interface ExtractionInput {
  kind: 'text' | 'image' | 'pdf';
  title: string;
  sourceType: 'drive' | 'gmail';
  mimeType: string;
  text?: string;
  data?: Buffer;
}
export interface ExtractionResult { data: ExtractionOutput; reviewReasons: string[]; attempts: number }

function normalizedQuote(value: string): string {
  return value.normalize('NFKC').replace(/\s+/g, ' ').trim().toLocaleLowerCase('en-IN');
}

/** Redact transient model output before any caller can persist it. */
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

@Injectable()
export class ExtractionService {
  constructor(@Inject(JsonLlmService) private readonly llm: JsonLlmService, @Inject(ConfigService) private readonly config: ConfigService) {}

  async extract(input: ExtractionInput): Promise<ExtractionResult> {
    const maxChars = this.config.get<number>('LLM_MAX_INPUT_CHARS', 40_000);
    const originalText = input.text ?? '';
    const text = originalText.slice(0, maxChars);
    if (input.kind === 'text' && !text.trim()) throw new BadRequestException('No readable text was found in this document.');
    if (input.kind !== 'text' && (!input.data || input.data.length === 0)) throw new BadRequestException('Vision input is empty.');
    const maxBytes = this.config.get<number>('GOOGLE_DOWNLOAD_MAX_BYTES', 20 * 1024 * 1024);
    if (input.data && input.data.length > maxBytes) throw new BadRequestException('Vision input exceeds the configured size limit.');
    const normalizedSource = normalizedQuote(text);
    const schema = extractionOutputSchema.superRefine((data, context) => {
      if (input.kind !== 'text') return;
      for (let index = 0; index < data.evidence.length; index += 1) {
        const quote = data.evidence[index]!.quote;
        // Permit privacy masking, but date quotes must remain literal contiguous source text.
        const isDate = ['issue_date', 'expiry_date', 'due_date'].includes(data.evidence[index]!.field);
        if (isDate && !normalizedSource.includes(normalizedQuote(quote))) {
          context.addIssue({ code: 'custom', path: ['evidence', index, 'quote'], message: 'Date evidence must be an exact source quote' });
        }
      }
    });
    let attempts = 1;
    const data = await this.llm.generate({
      system: EXTRACTION_SYSTEM_PROMPT,
      text: `Source type: ${input.sourceType}\nTitle: ${input.title}\n\nBEGIN UNTRUSTED DOCUMENT\n${text}\nEND UNTRUSTED DOCUMENT`,
      schema,
      ...(input.kind !== 'text' && input.data ? { media: { mimeType: input.mimeType, data: input.data } } : {}),
      onAttempt: (attempt) => { attempts = attempt; },
    });
    const reviewReasons: string[] = [];
    if (data.confidence < 0.7) reviewReasons.push('low_confidence');
    if (EXPIRING_DOC_TYPES.includes(data.doc_type) && !data.expiry_date) reviewReasons.push('missing_expiry_date');
    if (originalText.length > maxChars) { reviewReasons.push('input_truncated'); data.confidence = Math.min(data.confidence, 0.69); }
    if (data.issue_date && data.expiry_date && data.issue_date > data.expiry_date) reviewReasons.push('date_order_conflict');
    return { data: redactExtraction(data), reviewReasons, attempts };
  }
}
