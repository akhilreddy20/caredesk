import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { resolve } from 'node:path';
import { validateEnv } from './common/env';
import { CommonModule } from './common/common.module';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { FamilyModule } from './family/family.module';
import { DriveModule } from './drive/drive.module';
import { GmailModule } from './gmail/gmail.module';
import { SourcesModule } from './sources/sources.module';
import { IngestionModule } from './ingestion/ingestion.module';
import { ExtractionModule } from './extraction/extraction.module';
import { LinkingModule } from './linking/linking.module';
import { ActionsModule } from './actions/actions.module';
import { NotificationsModule } from './notifications/notifications.module';
import { SearchModule } from './search/search.module';
import { DocumentsModule } from './documents/documents.module';
import { PrivacyModule } from './privacy/privacy.module';
import { DraftsModule } from './drafts/drafts.module';
import { EvaluationModule } from './evaluation/evaluation.module';
import { CaptureModule } from './capture/capture.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, envFilePath: resolve(__dirname, '../../../.env'), validate: validateEnv, cache: true }),
    CommonModule, UsersModule, AuthModule, FamilyModule, DriveModule, GmailModule, SourcesModule, IngestionModule,
    ExtractionModule, LinkingModule, ActionsModule, NotificationsModule, SearchModule, DocumentsModule, PrivacyModule, DraftsModule,
    EvaluationModule, CaptureModule,
  ],
})
export class AppModule {}
