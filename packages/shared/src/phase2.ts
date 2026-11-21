import { z } from 'zod';
import { findIndianDates, parseIndianDate } from './india';

export const PHASE2_DOC_TYPES = [
  'health_insurance', 'term_insurance', 'motor_insurance', 'rc', 'puc',
  'driving_licence', 'identity', 'rent_agreement', 'property_tax', 'utility_bill',
  'premium_receipt', 'renewal_notice', 'lab_report', 'warranty', 'other',
] as const;
export type Phase2DocType = typeof PHASE2_DOC_TYPES[number];
export const EXPIRING_DOC_TYPES: readonly Phase2DocType[] = [
  'health_insurance', 'term_insurance', 'motor_insurance', 'rc', 'puc',
  'driving_licence', 'rent_agreement', 'warranty',
];

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => parseIndianDate(value) === value, 'Use a real YYYY-MM-DD calendar date');
const evidenceField = z.enum([
  'doc_type', 'person_name', 'provider', 'reference_last4', 'amount', 'amount.value', 'amount.currency',
  'issue_date', 'expiry_date', 'due_date', 'coverage_start_date', 'covered_persons', 'vehicle_reg', 'summary', 'confidence', 'product_name',
]);
const shortNullableText = (length: number) => z.string().trim().min(1).max(length).nullable();

export function summarySentenceCount(value: string): number {
  return [...new Intl.Segmenter('en', { granularity: 'sentence' }).segment(value)]
    .filter((part) => part.segment.trim().length > 0).length;
}

export const extractionOutputSchema = z.object({
  doc_type: z.enum(PHASE2_DOC_TYPES),
  person_name: shortNullableText(120),
  provider: shortNullableText(160),
  reference_last4: z.string().regex(/^[\p{L}\p{N}]{1,4}$/u).nullable(),
  amount: z.object({ value: z.number().finite().nonnegative().max(9_999_999_999_999_999), currency: z.string().regex(/^[A-Z]{3}$/) }).strict().nullable(),
  issue_date: isoDate.nullable(),
  // Optional for records created before local parsing supported explicit cover commencement.
  coverage_start_date: isoDate.nullable().optional(),
  expiry_date: isoDate.nullable(),
  due_date: isoDate.nullable(),
  covered_persons: z.array(z.string().trim().min(1).max(120)).max(30),
  vehicle_reg: z.string().trim().min(4).max(24).regex(/^[A-Z0-9 -]+$/).nullable(),
  // Server-owned, per-user HMAC. A visible suffix is never a vehicle identity.
  vehicle_match_key: z.string().regex(/^[a-f0-9]{64}$/).nullable().optional(),
  summary: z.string().trim().min(1).max(500).refine((value) => summarySentenceCount(value) <= 2, 'Summary must contain at most two sentences'),
  confidence: z.number().min(0).max(1),
  evidence: z.array(z.object({
    field: evidenceField,
    quote: z.string().trim().min(1).max(500),
    // One-based positions; null page means a reflowed email or DOCX, not a PDF page.
    page: z.number().int().positive().max(100000).nullable().optional(),
    line: z.number().int().positive().max(1000000).optional(),
    ocrConfidence: z.number().min(0).max(1).optional(),
  }).strict()).max(40),
  // Optional for pre-refactor records; stored in the existing fields JSONB.
  processing: z.object({
    engine: z.literal('local_rules'),
    ocrConfidence: z.number().min(0).max(1).nullable(),
    classificationConfidence: z.number().min(0).max(1),
    labelStrength: z.number().min(0).max(1),
    candidateAgreement: z.number().min(0).max(1),
    providerProfile: z.string().max(100).nullable(),
    appliedRuleIds: z.array(z.string().min(1).max(100)).max(100),
  }).strict().optional(),
}).strict().superRefine((data, context) => {
  for (const field of ['issue_date', 'expiry_date', 'due_date', 'coverage_start_date'] as const) {
    const date = data[field];
    if (date && !data.evidence.some((entry) => entry.field === field && findIndianDates(entry.quote).includes(date))) {
      context.addIssue({ code: 'custom', path: [field], message: `${field} needs a supporting quote containing that explicit date` });
    }
  }
});

export type ExtractionOutput = z.infer<typeof extractionOutputSchema>;
