import { Module } from '@nestjs/common';
import { DocumentsModule } from '../documents/documents.module';
import { PrivacyModule } from '../privacy/privacy.module';
import { DraftsController } from './drafts.controller';
import { DraftsService } from './drafts.service';

@Module({ imports: [DocumentsModule, PrivacyModule], controllers: [DraftsController], providers: [DraftsService], exports: [DraftsService] })
export class DraftsModule {}
