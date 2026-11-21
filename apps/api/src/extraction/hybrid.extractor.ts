import { Inject, Injectable, HttpException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrivacyService } from '../privacy/privacy.service';
import { RedactorService } from '../privacy/redactor.service';
import { ExternalAiGateway, ExternalAiDispatchError } from '../privacy/external-ai.gateway';
import { RulesExtractor } from './rules.extractor';
import { reviewExtraction, validateModelExtraction } from './extraction-output';
import type { Extractor, ExtractionInput, ExtractionResult } from './extractor';

@Injectable()
export class HybridExtractor implements Extractor {
  constructor(@Inject(ConfigService) private readonly config: ConfigService,
    @Inject(RulesExtractor) private readonly rules: RulesExtractor,
    @Inject(PrivacyService) private readonly privacy: PrivacyService,
    @Inject(RedactorService) private readonly redactor: RedactorService,
    @Inject(ExternalAiGateway) private readonly external: ExternalAiGateway) {}

  async extract(input: ExtractionInput): Promise<ExtractionResult> {
    const prepared = await this.rules.prepare(input);
    const rules = this.rules.fromPrepared(prepared);
    if (rules.data.confidence >= this.config.get<number>('HYBRID_CONFIDENCE_THRESHOLD', 0.7)) return rules;
    if (!prepared.complete || !prepared.text.trim()) return { ...rules, unavailableReason: 'hybrid_incomplete_input' };
    if (!input.context) return { ...rules, unavailableReason: 'external_ai_not_approved' };
    let externalAttempted = false;
    try {
      const names = [...await this.privacy.getKnownNames(input.context.userId), ...(input.knownNames ?? [])];
      // Metadata is source material too: redact it together with the body.
      const source = `Document title: ${input.title}\n${input.sender ? `Sender: ${input.sender}\n` : ''}${prepared.text}`;
      const payload = this.redactor.redact(source, { names });
      const generated = await this.external.extract(input.context, payload);
      externalAttempted = true;
      const restored = this.redactor.restore(generated, payload);
      if (restored && typeof restored === 'object' && !Array.isArray(restored) && 'reference_last4' in restored && typeof restored.reference_last4 === 'string') {
        (restored as Record<string, unknown>).reference_last4 = Array.from(restored.reference_last4.replace(/[^\p{L}\p{N}]/gu, '')).slice(-4).join('') || null;
      }
      // A filename or sender label must not create document facts on its own.
      const grounded = validateModelExtraction(restored, prepared.text);
      const data = { ...grounded, confidence: Math.min(grounded.confidence, prepared.ocrConfidence ?? 1) };
      return { ...rules, ...reviewExtraction(data, prepared.reviewReasons), attempts: 2, modeUsed: 'hybrid', externalAttempted: true };
    } catch (error) {
      if (error instanceof ExternalAiDispatchError) externalAttempted = error.externalAttempted;
      const blocked = !externalAttempted && error instanceof HttpException && [403, 404, 409].includes(error.getStatus());
      const redactionFailed = !externalAttempted && error instanceof HttpException && error.getStatus() === 400;
      const reason = blocked ? 'external_ai_not_approved' : redactionFailed ? 'external_ai_redaction_failed'
        : externalAttempted && !(error instanceof ExternalAiDispatchError) ? 'external_ai_invalid_response' : 'external_ai_unavailable';
      return { ...rules, ...reviewExtraction(rules.data, [...rules.reviewReasons, reason]), attempts: rules.attempts + (externalAttempted ? 1 : 0), externalAttempted, unavailableReason: reason };
    }
  }
}
