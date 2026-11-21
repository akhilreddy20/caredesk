import { Module } from '@nestjs/common';
import { ExtractionService } from './extraction.service';
import { PrivacyModule } from '../privacy/privacy.module';
import { RulesExtractor } from './rules.extractor';
import { LocalOcrService } from './local-ocr.service';
import { LocalModelClient } from './local-model.client';
import { LocalModelExtractor } from './local-model.extractor';
import { HybridExtractor } from './hybrid.extractor';
@Module({ imports: [PrivacyModule],
  providers: [LocalOcrService, RulesExtractor, LocalModelClient, LocalModelExtractor, HybridExtractor, ExtractionService],
  exports: [ExtractionService, RulesExtractor, LocalOcrService, LocalModelExtractor, HybridExtractor] })
export class ExtractionModule {}
