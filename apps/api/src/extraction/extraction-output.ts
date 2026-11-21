import { EXPIRING_DOC_TYPES, extractionOutputSchema, type ExtractionOutput } from '@caredesk/shared';
import { maskSensitiveText } from '../common/privacy';

/** A reviewable empty record is preferable to invented information. */
export function emptyExtraction(): ExtractionOutput {
  return {
    doc_type: 'other', person_name: null, provider: null, reference_last4: null, amount: null,
    issue_date: null, expiry_date: null, due_date: null, coverage_start_date: null, covered_persons: [], vehicle_reg: null,
    summary: 'No readable document fields have been confirmed.', confidence: 0, evidence: [],
  };
}

/** Mask persistent identifiers independently of extraction strategy. */
export function redactExtraction(data: ExtractionOutput): ExtractionOutput {
  return {
    ...data,
    person_name: data.person_name ? maskSensitiveText(data.person_name) : null,
    provider: data.provider ? maskSensitiveText(data.provider) : null,
    covered_persons: data.covered_persons.map(maskSensitiveText),
    summary: maskSensitiveText(data.summary),
    evidence: data.evidence.map((entry) => ({
      ...entry,
      quote: maskSensitiveText(entry.quote).replace(
        /[\p{L}\p{N}][\p{L}\p{N}_/-]{4,}/gu,
        (token) => /reference|policy|aadhaar|pan|identity/i.test(entry.field) && /\p{N}/u.test(token)
          ? `••••${Array.from(token.replace(/[_/-]/g, '')).slice(-4).join('')}` : token,
      ),
    })),
  };
}

export function reviewExtraction(data: ExtractionOutput, extraReasons: string[] = []): { data: ExtractionOutput; reviewReasons: string[] } {
  const reasons = new Set(extraReasons);
  if (EXPIRING_DOC_TYPES.includes(data.doc_type) && !data.expiry_date) reasons.add('missing_expiry_date');
  if (data.issue_date && data.expiry_date && data.issue_date > data.expiry_date) reasons.add('date_order_conflict');
  if (data.coverage_start_date && data.expiry_date && data.coverage_start_date > data.expiry_date) reasons.add('date_order_conflict');
  if (reasons.size) data = { ...data, confidence: Math.min(data.confidence, 0.6) };
  if (data.confidence < 0.7) reasons.add('low_confidence');
  return { data: extractionOutputSchema.parse(redactExtraction(data)), reviewReasons: [...reasons] };
}
