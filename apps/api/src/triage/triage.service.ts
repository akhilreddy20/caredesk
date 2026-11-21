import { Inject, Injectable } from '@nestjs/common';
import { PrivacyService } from '../privacy/privacy.service';
import { triageDocument, type TriageInput } from './triage.rules';

@Injectable()
export class TriageService {
  constructor(@Inject(PrivacyService) private readonly privacy: PrivacyService) {}

  async classify(userId: string, input: TriageInput) {
    return triageDocument(input, input.sourceType === 'gmail' ? await this.privacy.getSenderAllowlist(userId) : []);
  }
}
