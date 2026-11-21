import { Inject, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LocalRulesExtractor } from './local-rules.extractor';
import type { ExtractionInput, ExtractionResult } from './extractor';

export type { Extractor, ExtractionInput, ExtractionResult, ExtractionContext, ExtractionMode } from './extractor';
export { emptyExtraction, redactExtraction } from './extraction-output';

/** Compatibility facade; LocalRulesExtractor is the only extractor implementation. */
@Injectable()
export class ExtractionService {
  private readonly rules: LocalRulesExtractor;
  constructor(@Inject(ConfigService) config: ConfigService,
    @Optional() @Inject(LocalRulesExtractor) rules?: LocalRulesExtractor) {
    this.rules = rules ?? new LocalRulesExtractor(config);
  }
  extract(input: ExtractionInput): Promise<ExtractionResult> { return this.rules.extract(input); }
}
