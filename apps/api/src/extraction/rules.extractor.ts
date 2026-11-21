import { Inject, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { redactSensitiveText } from '../common/privacy';
import { parseDocumentText } from './text-parser';
import { emptyExtraction, reviewExtraction } from './extraction-output';
import type { Extractor, ExtractionInput, ExtractionResult, PreparedText } from './extractor';
import { LocalOcrService } from './local-ocr.service';

@Injectable()
export class RulesExtractor implements Extractor {
  private readonly ocr: LocalOcrService;
  constructor(@Inject(ConfigService) private readonly config: ConfigService,
    @Optional() @Inject(LocalOcrService) ocr?: LocalOcrService) {
    this.ocr = ocr ?? new LocalOcrService(config);
  }

  async prepare(input: ExtractionInput): Promise<PreparedText> {
    const maxChars = this.config.get<number>('EXTRACT_MAX_INPUT_CHARS', 40000);
    let text = input.text ?? '';
    let complete = input.kind === 'text';
    let ocrUsed = false;
    let ocrConfidence: number | null = null;
    const reasons = new Set<string>();
    if (input.kind !== 'text') {
      const result = await this.ocr.recognize(input);
      if (result.text.trim()) { text = result.text; ocrUsed = true; ocrConfidence = result.confidence; }
      for (const reason of result.reviewReasons) reasons.add(reason);
      complete = result.complete;
      if (!complete) reasons.add('manual_entry_required');
    }
    if (text.length > maxChars) { text = text.slice(0, maxChars); reasons.add('input_truncated'); complete = false; }
    if (!text.trim()) { reasons.add('manual_entry_required'); reasons.add('no_readable_text'); complete = false; }
    return { text, reviewReasons: [...reasons], complete, ocrUsed, ocrConfidence };
  }

  fromPrepared(prepared: PreparedText): ExtractionResult {
    const parsed = prepared.text.trim() ? parseDocumentText(prepared.text) : { data: emptyExtraction(), reviewReasons: [] };
    if (prepared.ocrConfidence !== null) parsed.data.confidence = Math.min(parsed.data.confidence, prepared.ocrConfidence);
    const result = reviewExtraction(parsed.data, [...parsed.reviewReasons, ...prepared.reviewReasons]);
    return { ...result, attempts: 1, modeUsed: 'rules', externalAttempted: false, ocrUsed: prepared.ocrUsed,
      ...(prepared.ocrUsed ? { sourceText: redactSensitiveText(prepared.text) } : {}) };
  }

  async extract(input: ExtractionInput): Promise<ExtractionResult> {
    return this.fromPrepared(await this.prepare(input));
  }
}
