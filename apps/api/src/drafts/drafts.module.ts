import { Module } from '@nestjs/common';
import { DocumentsModule } from '../documents/documents.module';
import { DraftsController } from './drafts.controller';
import { DraftsService } from './drafts.service';
import { DraftContextService } from './draft-context.service';

@Module({ imports: [DocumentsModule], controllers: [DraftsController], providers: [DraftsService, DraftContextService], exports: [DraftsService] })
export class DraftsModule {}
