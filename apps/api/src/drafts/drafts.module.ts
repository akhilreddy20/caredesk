import { Module } from '@nestjs/common';
import { DocumentsModule } from '../documents/documents.module';
import { DraftsController } from './drafts.controller';
import { DraftsService } from './drafts.service';

@Module({ imports: [DocumentsModule], controllers: [DraftsController], providers: [DraftsService], exports: [DraftsService] })
export class DraftsModule {}
