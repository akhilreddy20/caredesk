import { extractionOutputSchema } from '@caredesk/shared';
import { z } from 'zod';

/** Dates are validated again after merge, when their correction evidence is available. */
export const documentFieldsPatchSchema = z.object(extractionOutputSchema.shape).partial().strict()
  .refine((value) => Object.keys(value).length > 0, 'Provide at least one field to correct');
export type DocumentFieldsPatch = z.infer<typeof documentFieldsPatchSchema>;

export function correctionPrecondition(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const match = /^"(0|[1-9]\d*)"$/.exec(value);
  if (!match) throw new Error('If-Match must contain a quoted correction version');
  const version = Number(match[1]);
  if (!Number.isSafeInteger(version)) throw new Error('Correction version is out of range');
  return version;
}
