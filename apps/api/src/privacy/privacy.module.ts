import { Module } from '@nestjs/common';
import { PrivacyService } from './privacy.service';
import { PrivacyController } from './privacy.controller';
import { RedactorService } from './redactor.service';

@Module({ providers: [PrivacyService, RedactorService], controllers: [PrivacyController],
  exports: [PrivacyService, RedactorService] })
export class PrivacyModule {}
