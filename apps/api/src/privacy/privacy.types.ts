import type { AiPurpose } from '@caredesk/shared';

export interface AiDocumentContext {
  userId: string;
  itemId: string;
  contentVersion: string;
  correctionVersion: number;
}

export interface AiDispatchMetadata {
  purpose: AiPurpose;
  provider: 'anthropic';
  model: string;
  payloadSha256: string;
  payloadBytes: number;
}
