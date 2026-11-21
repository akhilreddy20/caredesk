import { Module } from '@nestjs/common';
import { ExtractionModule } from '../extraction/extraction.module';
import { SearchController } from './search.controller';
import { SearchService } from './search.service';

@Module({ imports: [ExtractionModule], controllers: [SearchController], providers: [SearchService], exports: [SearchService] })
export class SearchModule {}
