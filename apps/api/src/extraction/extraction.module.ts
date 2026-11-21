import { Module } from '@nestjs/common';
import { JsonLlmService } from './json-llm.service';
import { ExtractionService } from './extraction.service';
@Module({ providers: [JsonLlmService, ExtractionService], exports: [JsonLlmService, ExtractionService] })
export class ExtractionModule {}
