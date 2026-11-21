import { Inject, Injectable } from '@nestjs/common';
import { RulesExtractor } from './rules.extractor';
import { LocalModelClient, LocalModelError } from './local-model.client';
import { reviewExtraction, validateModelExtraction } from './extraction-output';
import type { Extractor, ExtractionInput, ExtractionResult } from './extractor';

@Injectable()
export class LocalModelExtractor implements Extractor {
  constructor(@Inject(RulesExtractor) private readonly rules: RulesExtractor,
    @Inject(LocalModelClient) private readonly client: LocalModelClient) {}

  async extract(input: ExtractionInput): Promise<ExtractionResult> {
    const prepared = await this.rules.prepare(input);
    const fallback = this.rules.fromPrepared(prepared);
    if (!prepared.complete || !prepared.text.trim()) return { ...fallback, unavailableReason: 'local_model_incomplete_input' };
    let ready: Awaited<ReturnType<LocalModelClient['assertReady']>>;
    try { ready = await this.client.assertReady(); }
    catch (error) {
      const reason = error instanceof LocalModelError ? error.code : 'local_model_unavailable';
      return { ...fallback, ...reviewExtraction(fallback.data, [...fallback.reviewReasons, reason]), unavailableReason: reason };
    }
    let failure = 'local_model_invalid_response';
    let attempts = 0;
    for (let attempt = 1; attempt <= 2; attempt++) {
      attempts = attempt;
      try {
        const generated = await this.client.generate(ready, prepared.text, attempt > 1);
        const grounded = validateModelExtraction(generated, prepared.text);
        const data = { ...grounded, confidence: Math.min(grounded.confidence, prepared.ocrConfidence ?? 1) };
        const result = reviewExtraction(data, prepared.reviewReasons);
        return { ...fallback, ...result, attempts: attempt, modeUsed: 'local', unavailableReason: undefined };
      } catch (error) {
        failure = error instanceof LocalModelError ? error.code : 'local_model_invalid_response';
        if (failure !== 'local_model_invalid_response') break;
      }
    }
    return { ...fallback, ...reviewExtraction(fallback.data, [...fallback.reviewReasons, failure]), attempts, unavailableReason: failure };
  }
}
