import type { ExtractionOutput, SourceType, LearnedFieldRule } from '@caredesk/shared';

import type { SourceLocation } from './text-parser';

export type ExtractionMode = 'rules';
export interface ExtractionContext {
  userId: string;
  itemId: string;
  contentVersion: string;
  correctionVersion: number;
}

/** Source content is transient. Never serialize an input into a job or application log. */
export interface ExtractionInput {
  kind: 'text' | 'image' | 'pdf';
  title: string;
  sourceType: SourceType;
  mimeType: string;
  text?: string;
  data?: Buffer;
  sender?: string;
  knownNames?: string[];
  context?: ExtractionContext;
  locations?: SourceLocation[];
  learnedRules?: readonly LearnedFieldRule[];
  /** Internal benchmark switch; production callers leave provider profiles enabled. */
  providerProfiles?: boolean;
}

export interface ExtractionResult {
  data: ExtractionOutput;
  reviewReasons: string[];
  attempts: number;
  /** Bounded, identifier-masked text for short source excerpts; never original bytes. */
  sourceText?: string;
  modeUsed?: ExtractionMode;
  externalAttempted?: boolean;
  ocrUsed?: boolean;
  /** Explicit local reader/OCR availability reason for diagnostic reporting. */
  unavailableReason?: string;
}

export interface Extractor {
  extract(input: ExtractionInput): Promise<ExtractionResult>;
}

export interface PreparedText {
  text: string;
  reviewReasons: string[];
  ocrUsed: boolean;
  ocrConfidence: number | null;
  complete: boolean;
  locations?: SourceLocation[];
}
