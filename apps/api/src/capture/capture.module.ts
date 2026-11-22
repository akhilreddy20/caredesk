import { Module } from '@nestjs/common';
import { ExtractionModule } from '../extraction/extraction.module';
import { CaptureController, CaptureUploadCleanupInterceptor } from './capture.controller';
import { CaptureService } from './capture.service';

@Module({ imports: [ExtractionModule], controllers: [CaptureController], providers: [CaptureService, CaptureUploadCleanupInterceptor] })
export class CaptureModule {}
