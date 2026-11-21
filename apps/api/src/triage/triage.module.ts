import { Module } from '@nestjs/common';
import { PrivacyModule } from '../privacy/privacy.module';
import { TriageService } from './triage.service';

@Module({ imports: [PrivacyModule], providers: [TriageService], exports: [TriageService] })
export class TriageModule {}
