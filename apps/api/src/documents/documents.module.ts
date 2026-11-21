import { Module } from '@nestjs/common';
import { ActionsModule } from '../actions/actions.module';
import { FamilyModule } from '../family/family.module';
import { IngestionModule } from '../ingestion/ingestion.module';
import { LinkingModule } from '../linking/linking.module';
import { DocumentsController, FamilyOverviewController } from './documents.controller';
import { DocumentsService } from './documents.service';

@Module({
  imports: [IngestionModule, ActionsModule, LinkingModule, FamilyModule],
  controllers: [DocumentsController, FamilyOverviewController], providers: [DocumentsService], exports: [DocumentsService],
})
export class DocumentsModule {}
