import { Module } from '@nestjs/common';
import { DriveModule } from '../drive/drive.module';
import { GmailModule } from '../gmail/gmail.module';
import { SourcesModule } from '../sources/sources.module';
import { IngestionController } from './ingestion.controller';
import { IngestionService } from './ingestion.service';

@Module({
  imports: [SourcesModule, DriveModule, GmailModule],
  controllers: [IngestionController],
  providers: [IngestionService],
  exports: [IngestionService],
})
export class IngestionModule {}
