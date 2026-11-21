import { createHmac, timingSafeEqual } from 'node:crypto';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { z } from 'zod';

const cursorSchema = z.object({
  sourceId: z.string(), userId: z.string(), configKey: z.string(), syncVersion: z.string(),
  providerToken: z.string().min(1).max(2048), issuedAt: z.number().int(),
}).strict();
type Cursor = z.infer<typeof cursorSchema>;
export type CursorContext = Pick<Cursor, 'sourceId' | 'userId' | 'configKey'> & { syncVersion: string | null };

function signature(encoded: string, secret: string): Buffer {
  return createHmac('sha256', secret).update(`caredesk:preview-cursor:${encoded}`).digest();
}

/** Bind provider pagination to the account, selection and exact preceding preview page. */
export function encodeSyncCursor(context: CursorContext & { syncVersion: string }, providerToken: string, secret: string): string {
  const encoded = Buffer.from(JSON.stringify({ ...context, providerToken, issuedAt: Date.now() })).toString('base64url');
  return `${encoded}.${signature(encoded, secret).toString('base64url')}`;
}

export function decodeSyncCursor(token: string, context: CursorContext, secret: string): string {
  const [encoded, signed, extra] = token.split('.');
  if (!encoded || !signed || extra) throw new BadRequestException('Invalid preview page token. Refresh from the first page.');
  const actual = Buffer.from(signed, 'base64url');
  const expected = signature(encoded, secret);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw new BadRequestException('Invalid preview page token. Refresh from the first page.');
  }
  let parsed: unknown;
  try { parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8')); }
  catch { throw new BadRequestException('Invalid preview page token. Refresh from the first page.'); }
  const result = cursorSchema.safeParse(parsed);
  if (!result.success) throw new BadRequestException('Invalid preview page token. Refresh from the first page.');
  const cursor = result.data;
  if (cursor.userId !== context.userId || cursor.sourceId !== context.sourceId || cursor.configKey !== context.configKey
      || cursor.syncVersion !== context.syncVersion || Date.now() - cursor.issuedAt > 60 * 60 * 1000 || cursor.issuedAt > Date.now()) {
    throw new ConflictException('This preview changed or its page token expired. Refresh from the first page.');
  }
  return cursor.providerToken;
}
