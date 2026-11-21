import { Module } from '@nestjs/common';
import { ExtractionService } from './extraction.service';
import { LocalRulesExtractor } from './local-rules.extractor';
import { LocalOcrService } from './local-ocr.service';

@Module({ providers: [LocalOcrService, LocalRulesExtractor, ExtractionService],
  exports: [ExtractionService, LocalRulesExtractor, LocalOcrService] })
export class ExtractionModule {}
