import { Module } from '@nestjs/common';
import { PrivacyService } from './privacy.service';
import { PrivacyController } from './privacy.controller';
import { RedactorService } from './redactor.service';
import { ExternalAiGateway } from './external-ai.gateway';

@Module({ providers: [PrivacyService, RedactorService, ExternalAiGateway], controllers: [PrivacyController],
  exports: [PrivacyService, RedactorService, ExternalAiGateway] })
export class PrivacyModule {}
