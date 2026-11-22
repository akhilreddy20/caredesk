import { Inject, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { parseDocumentText } from './text-parser';
import { emptyExtraction, reviewExtraction } from './extraction-output';
import type { Extractor, ExtractionInput, ExtractionResult, PreparedText } from './extractor';
import { LocalOcrService } from './local-ocr.service';
import { redactRuleSource } from './source-redaction';

@Injectable()
export class LocalRulesExtractor implements Extractor {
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
    let locations = input.locations;
    const reasons = new Set<string>();
    if (input.kind !== 'text') {
      const result = await this.ocr.recognize(input);
      if (result.text.trim()) { text = result.text; ocrUsed = true; ocrConfidence = result.confidence; locations = result.locations; }
      for (const reason of result.reviewReasons) reasons.add(reason);
      complete = result.complete;
      if (!complete) reasons.add('manual_entry_required');
    }
    if (text.length > maxChars) { text = text.slice(0, maxChars); reasons.add('input_truncated'); complete = false; }
    if (!text.trim()) { reasons.add('manual_entry_required'); reasons.add('no_readable_text'); complete = false; }
    return { text, reviewReasons: [...reasons], complete, ocrUsed, ocrConfidence, locations };
  }

  fromPrepared(prepared: PreparedText, input?: ExtractionInput): ExtractionResult {
    const parsed = prepared.text.trim() ? parseDocumentText(prepared.text, { sender: input?.sender, locations: prepared.locations, learnedRules: input?.learnedRules,
      providerProfiles: input?.providerProfiles, classificationThreshold: this.config.get<number>('CLASSIFICATION_CONFIDENCE_THRESHOLD', 0.7) }) : { data: emptyExtraction(), reviewReasons: [] };
    if (prepared.ocrConfidence !== null) {
      // Poor OCR cannot be rescued by strong labels or a confident classifier.
      const fieldConfidence = Math.min(prepared.ocrConfidence,
        ...parsed.data.evidence.flatMap((entry) => entry.ocrConfidence === undefined ? [] : [entry.ocrConfidence]));
      parsed.data.confidence = Math.min(fieldConfidence, parsed.data.confidence * fieldConfidence);
      if (parsed.data.processing) parsed.data.processing.ocrConfidence = fieldConfidence;
      parsed.data.evidence = parsed.data.evidence.map((entry) => ({ ...entry, ocrConfidence: entry.ocrConfidence ?? prepared.ocrConfidence! }));
    }
    const result = reviewExtraction(parsed.data, [...parsed.reviewReasons, ...prepared.reviewReasons]);
    return { ...result, attempts: 1, modeUsed: 'rules', externalAttempted: false, ocrUsed: prepared.ocrUsed,
      sourceText: redactRuleSource(prepared.text, input?.sender, input?.learnedRules) };
  }

  async extract(input: ExtractionInput): Promise<ExtractionResult> {
    return this.fromPrepared(await this.prepare(input), input);
  }
}
