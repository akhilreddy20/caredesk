import { z } from 'zod';

export const EXTRACTION_MODES = ['rules', 'local', 'hybrid'] as const;
export type ExtractionMode = typeof EXTRACTION_MODES[number];
export const AI_PURPOSES = ['extraction', 'draft_polish'] as const;
export type AiPurpose = typeof AI_PURPOSES[number];
export const senderDomainSchema = z.string().trim().toLowerCase().min(3).max(253)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, 'Enter an exact domain, without @, paths, or wildcards');
export const privacySettingsPatchSchema = z.object({
  localOnly: z.boolean().optional(),
  allowExternalAi: z.boolean().optional(),
  senderAllowlist: z.array(senderDomainSchema).max(100).transform((values) => [...new Set(values)]).optional(),
}).strict().refine((value) => Object.keys(value).length > 0, 'Provide a setting to change');
export type PrivacySettingsPatch = z.infer<typeof privacySettingsPatchSchema>;
export const aiApprovalSchema = z.object({
  itemId: z.string().uuid(),
  purpose: z.enum(AI_PURPOSES),
  contentVersion: z.string().min(1).max(1024),
  correctionVersion: z.number().int().nonnegative().max(2147483647),
}).strict();
export type AiApprovalInput = z.infer<typeof aiApprovalSchema>;

export interface PrivacySettings {
  extractionMode: ExtractionMode;
  /** Legacy no-AI flags; these do not assert that storage is on the user's device. */
  localOnly: boolean;
  allowExternalAi: boolean;
  globalLocalOnly: boolean;
  externalAiEffective: boolean;
  externalConfigured: boolean;
  externalProviderConfigured: boolean;
  externalProvider: 'anthropic' | null;
  externalModel: string | null;
  hybridThreshold: number;
  senderAllowlist: string[];
  databaseLocation: 'loopback' | 'remote';
  /** `remote` includes the allowed private Docker Redis host; it is not hosted Redis. */
  redisLocation: 'loopback' | 'remote';
  /** Persistent PostgreSQL location relative to the app server, excluding the private queue. */
  storageMode: 'local' | 'remote';
  localModelEndpoint: string;
  ocrEnabled: boolean;
  disclosures: { stored: string[]; outbound: string[]; notStored: string[] };
}

export interface ExternalAiApproval {
  id: string;
  itemId: string;
  purpose: AiPurpose;
  contentVersion: string;
  correctionVersion: number;
  createdAt: string;
  expiresAt: string;
  consumedAt: string | null;
  revokedAt: string | null;
}

export interface DocumentAiStatus {
  itemId: string;
  contentVersion: string;
  correctionVersion: number;
  inScope: boolean;
  status: 'pending' | 'processing' | 'done' | 'needs_review' | 'failed';
  approvals: ExternalAiApproval[];
}

export interface AiAuditEntry {
  id: string;
  itemId: string;
  purpose: AiPurpose;
  provider: string;
  model: string;
  payloadSha256: string;
  payloadBytes: number;
  status: 'prepared' | 'dispatching' | 'succeeded' | 'failed' | 'blocked';
  createdAt: string;
  sentAt: string | null;
  completedAt: string | null;
}
export interface AiAuditResponse { entries: AiAuditEntry[] }
