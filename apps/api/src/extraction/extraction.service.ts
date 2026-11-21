import { Inject, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RulesExtractor } from './rules.extractor';
import { LocalModelExtractor } from './local-model.extractor';
import { LocalModelClient } from './local-model.client';
import { HybridExtractor } from './hybrid.extractor';
import type { Extractor, ExtractionInput, ExtractionResult, ExtractionMode } from './extractor';

export type { Extractor, ExtractionInput, ExtractionResult, ExtractionContext, ExtractionMode } from './extractor';
export { emptyExtraction, redactExtraction } from './extraction-output';

/** Rules are the default. External requests require the consent-enforcing hybrid strategy. */
@Injectable()
export class ExtractionService implements Extractor {
  private readonly rules: RulesExtractor;
  private readonly local: LocalModelExtractor;
  constructor(@Inject(ConfigService) private readonly config: ConfigService,
    @Optional() @Inject(RulesExtractor) rules?: RulesExtractor,
    @Optional() @Inject(LocalModelExtractor) local?: LocalModelExtractor,
    @Optional() @Inject(HybridExtractor) private readonly hybrid?: HybridExtractor) {
    this.rules = rules ?? new RulesExtractor(config);
    this.local = local ?? new LocalModelExtractor(this.rules, new LocalModelClient(config));
  }

  async extract(input: ExtractionInput): Promise<ExtractionResult> {
    const mode = this.config.get<ExtractionMode>('EXTRACTION_MODE', 'rules');
    if (mode === 'local') return this.local.extract(input);
    if (mode === 'hybrid') {
      // A standalone script without the DB-backed consent module stays local.
      if (!this.hybrid) return { ...await this.rules.extract(input), unavailableReason: 'external_ai_not_approved' };
      return this.hybrid.extract(input);
    }
    return this.rules.extract(input);
  }
}
