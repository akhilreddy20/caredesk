import { BadRequestException, ConflictException } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeSyncCursor, encodeSyncCursor } from './sync-cursor';

const secret = 'a'.repeat(64);
const context = { sourceId: 'source-1', userId: 'user-1', configKey: '["drive","folder-1"]', syncVersion: '2026-11-21 11:00:00.123456+00' };
afterEach(() => vi.restoreAllMocks());

describe('source preview pagination', () => {
  it('returns a provider token only for its originating owner, source, selection and preview page', () => {
    const token = encodeSyncCursor(context, 'google-page-2', secret);
    expect(decodeSyncCursor(token, context, secret)).toBe('google-page-2');
    for (const changed of [
      { userId: 'user-2' }, { sourceId: 'source-2' }, { configKey: '["drive","other-folder"]' }, { syncVersion: 'another-version' },
    ]) expect(() => decodeSyncCursor(token, { ...context, ...changed }, secret)).toThrow(ConflictException);
  });

  it('rejects tampering and expires saved page tokens after an hour', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const token = encodeSyncCursor(context, 'google-page-2', secret);
    expect(() => decodeSyncCursor(`changed${token}`, context, secret)).toThrow(BadRequestException);
    now.mockReturnValue(1_000_000 + 60 * 60 * 1000 + 1);
    expect(() => decodeSyncCursor(token, context, secret)).toThrow(ConflictException);
  });
});
