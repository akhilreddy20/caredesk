import { Module } from '@nestjs/common';
import { DriveModule } from '../drive/drive.module';
import { GmailModule } from '../gmail/gmail.module';
import { SourcesModule } from '../sources/sources.module';
import { IngestionController } from './ingestion.controller';
import { IngestionService } from './ingestion.service';
import { FamilyModule } from '../family/family.module';
import { ExtractionModule } from '../extraction/extraction.module';
import { LinkingModule } from '../linking/linking.module';
import { ActionsModule } from '../actions/actions.module';
import { RecordStoreService } from './record-store.service';
import { SyncService } from './sync.service';
import { ProcessingService } from './processing.service';
import { WorkerService } from './worker.service';
import { RecoveryService } from './recovery.service';
import { PrivacyModule } from '../privacy/privacy.module';
import { TriageModule } from '../triage/triage.module';
import { CorrectionsModule } from '../corrections/corrections.module';

@Module({
  imports: [SourcesModule, DriveModule, GmailModule, FamilyModule, ExtractionModule, LinkingModule, ActionsModule, PrivacyModule, TriageModule, CorrectionsModule],
  controllers: [IngestionController],
  providers: [IngestionService, RecordStoreService, SyncService, ProcessingService, RecoveryService, WorkerService],
  exports: [IngestionService, RecordStoreService, ProcessingService, SyncService],
})
export class IngestionModule {}
