import { z } from 'zod';

export const LEARNABLE_FIELDS = ['issue_date', 'coverage_start_date', 'expiry_date', 'due_date',
  'amount', 'reference_last4', 'vehicle_reg', 'person_name'] as const;
export type LearnableField = typeof LEARNABLE_FIELDS[number];
export const learningHintSchema = z.object({
  field: z.enum(LEARNABLE_FIELDS),
  label: z.string().trim().min(2).max(80)
    .refine((value) => !/[\r\n\u0000-\u001f]/u.test(value) && /^[\p{L}\p{M}][\p{L}\p{M}\s()./&_-]*$/u.test(value), 'Use a short source label, without the value or identifier'),
  page: z.number().int().min(1).max(10000).nullable().optional(),
  line: z.number().int().min(1).max(100000).nullable().optional(),
}).strict();
export type CorrectionLearningHint = z.infer<typeof learningHintSchema>;

/** Values are deliberately absent: a rule locates a fresh value in each new source. */
export interface LearnedFieldRule {
  id: string;
  userId: string;
  scopeType: 'provider' | 'sender';
  scopeKey: string;
  field: LearnableField;
  label: string;
  page: number | null;
  line: number | null;
  supportCount: number;
}
export interface CorrectionRule extends LearnedFieldRule {
  createdAt: string;
  updatedAt: string;
}
export interface CorrectionRuleAudit {
  id: string;
  ruleId: string | null;
  itemId: string | null;
  event: 'created' | 'reinforced' | 'applied' | 'deleted';
  field: LearnableField;
  scopeType: 'provider' | 'sender';
  scopeKey: string;
  label: string;
  createdAt: string;
}
