import { Module } from '@nestjs/common';
import { ExtractionModule } from '../extraction/extraction.module';
import { ActionsController } from './actions.controller';
import { ActionsService } from './actions.service';
@Module({ imports: [ExtractionModule], controllers: [ActionsController], providers: [ActionsService], exports: [ActionsService] })
export class ActionsModule {}
