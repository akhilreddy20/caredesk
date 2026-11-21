import { extractionOutputSchema, learningHintSchema } from '@caredesk/shared';
import { z } from 'zod';

/** Stored overrides can contain a server-computed vehicle key, never parser metadata. */
export const storedFieldsPatchSchema = z.object(extractionOutputSchema.shape).omit({ processing: true }).partial().strict();
/** Dates are validated again after merge, when their correction evidence is available. */
export const documentFieldsPatchSchema = storedFieldsPatchSchema.omit({ vehicle_match_key: true }).extend({ reviewed: z.boolean().optional(),
  learn: z.array(learningHintSchema).min(1).max(8).optional() })
  .refine((value) => Object.keys(value).some((key) => !['reviewed', 'learn'].includes(key)) || value.reviewed === true,
    'Provide a field to correct or explicitly confirm review');
export type DocumentFieldsPatch = z.infer<typeof documentFieldsPatchSchema>;

export function correctionPrecondition(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const match = /^"(0|[1-9]\d*)"$/.exec(value);
  if (!match) throw new Error('If-Match must contain a quoted correction version');
  const version = Number(match[1]);
  if (!Number.isSafeInteger(version)) throw new Error('Correction version is out of range');
  return version;
}
