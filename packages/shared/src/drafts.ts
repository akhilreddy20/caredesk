import type { DocType, SourceType } from './index';

export const DRAFT_KINDS = ['renewal_email', 'checklist', 'parent_message', 'payment_note'] as const;
export type DraftKind = typeof DRAFT_KINDS[number];
/** Supported values come from the server's file-based template catalogue. */
export type DraftLanguage = string;

export interface DraftTemplateLanguage {
  code: string;
  name: string;
  nativeName: string;
  reviewStatus: 'draft' | 'native_reviewed';
}

export interface DraftMoney { value: number; currency: string }
export interface DraftFacts {
  docType: DocType;
  holder: string | null;
  provider: string | null;
  providerContact: string | null;
  policyLast4: string | null;
  expiryDate: string | null;
  dueDate: string | null;
  lastPremium: DraftMoney | null;
  paymentAmount: DraftMoney | null;
  vehicleLast4: string | null;
}

export const DRAFT_SLOTS = ['doc_type', 'holder', 'provider', 'provider_contact', 'reference_last4',
  'expiry_date', 'due_date', 'last_premium', 'payment_amount', 'vehicle_last4'] as const;
export type DraftSlot = typeof DRAFT_SLOTS[number];
export type DraftFieldSources = Partial<Record<DraftSlot, string[]>>;

export interface DraftSource {
  itemId: string;
  title: string;
  externalLink: string;
  sourceType: SourceType;
  docType: DocType | null;
  contentVersion: string;
  correctionVersion: number;
  current: boolean;
  needsReview: boolean;
}

export const DRAFT_WARNING_CODES = ['source_needs_review', 'source_outdated', 'ambiguous_policy',
  'conflicting_holder', 'conflicting_provider', 'conflicting_reference', 'conflicting_expiry_date',
  'conflicting_due_date', 'conflicting_payment_amount', 'conflicting_last_premium',
  'conflicting_contact', 'receipt_date_missing', 'linked_records_truncated'] as const;
export type DraftWarningCode = typeof DRAFT_WARNING_CODES[number];

export interface DraftContext {
  facts: DraftFacts;
  sources: DraftSource[];
  fieldSources: DraftFieldSources;
  warnings: DraftWarningCode[];
}

/** Existing draft fields remain stable; provenance/contact metadata is additive. */
export interface DocumentDraft {
  kind: DraftKind;
  language: DraftLanguage;
  subject: string | null;
  text: string;
  recipient: string | null;
  sourceItemIds: string[];
  sources: DraftSource[];
  fieldSources: DraftFieldSources;
  generation: 'template';
  reviewRequired: boolean;
  missingFields: string[];
  warnings: string[];
  contentVersion: string;
  correctionVersion: number;
  templateVersion: string;
  contextVersion: string;
  languageReviewStatus: DraftTemplateLanguage['reviewStatus'];
}
