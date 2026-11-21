import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthService } from '../auth/auth.service';
import type { DatabaseService } from '../common/database.service';
import { contentVersion } from '../common/source-version';
import { GmailService, messagePreview } from './gmail.service';

const mocks = vi.hoisted(() => ({ get: vi.fn(), attachment: vi.fn() }));
vi.mock('googleapis/build/src/apis/gmail', () => ({ gmail: () => ({ users: { messages: { get: mocks.get, attachments: { get: mocks.attachment } } } }) }));

describe('Gmail immutable source identity and inventory binding', () => {
  const text = 'Private synthetic renewal body.';
  const message = {
    id: 'gmail-message', internalDate: String(Date.parse('2026-11-21T06:00:00.000Z')),
    payload: { mimeType: 'text/plain', headers: [{ name: 'Subject', value: 'Policy number LIC-123456789 renewal' },
      { name: 'From', value: 'family@example.test' }], body: { data: Buffer.from(text).toString('base64url'), size: Buffer.byteLength(text) } },
  };
  let service: GmailService;
  beforeEach(() => {
    mocks.get.mockReset(); mocks.attachment.mockReset();
    mocks.get.mockResolvedValueOnce({ data: { id: message.id, sizeEstimate: text.length } }).mockResolvedValueOnce({ data: message });
    service = new GmailService({ getGoogleClient: vi.fn().mockResolvedValue({}) } as unknown as AuthService,
      {} as DatabaseService, new ConfigService({ GOOGLE_DOWNLOAD_MAX_BYTES: 1024 }));
  });
  function expectedVersion() {
    const preview = messagePreview(message, 'owner@example.test');
    return contentVersion('gmail', { externalId: preview.id, title: preview.title, mimeType: 'message/rfc822',
      modifiedAt: preview.receivedAt, externalLink: preview.externalLink });
  }

  it('uses the same masked subject/internalDate hash as inventory before returning body text', async () => {
    const result = await service.fetchMessageText('owner', message.id, expectedVersion());
    expect(result).toMatchObject({ messageId: message.id, text, date: '2026-11-21T06:00:00.000Z', sender: 'family@example.test' });
    expect(result.subject).not.toContain('LIC-123456789');
    expect(mocks.get).toHaveBeenCalledTimes(2);
  });

  it.each([
    { id: 'another-message' }, { internalDate: String(Number(message.internalDate) + 1) }, { internalDate: 'invalid' }, { internalDate: null },
  ])('rejects an unexpected message identity/timestamp: %j', async (change) => {
    mocks.get.mockReset().mockResolvedValueOnce({ data: { id: message.id, sizeEstimate: text.length } }).mockResolvedValueOnce({ data: { ...message, ...change } });
    await expect(service.fetchMessageText('owner', message.id, expectedVersion())).rejects.toThrow(/different message|no longer matches/);
    expect(mocks.attachment).not.toHaveBeenCalled();
  });

  it('rejects a changed subject before downloading an externalized text part', async () => {
    const changed = { ...message, payload: { ...message.payload, headers: [{ name: 'Subject', value: 'A different subject' }],
      body: { attachmentId: 'must-not-fetch', size: text.length } } };
    mocks.get.mockReset().mockResolvedValueOnce({ data: { id: message.id, sizeEstimate: text.length } }).mockResolvedValueOnce({ data: changed });
    await expect(service.fetchMessageText('owner', message.id, expectedVersion())).rejects.toThrow('no longer matches');
    expect(mocks.attachment).not.toHaveBeenCalled();
  });

  it('rejects a different message from the size preflight without fetching any body', async () => {
    mocks.get.mockReset().mockResolvedValueOnce({ data: { id: 'another-message', sizeEstimate: text.length } });
    await expect(service.fetchMessageText('owner', message.id, expectedVersion())).rejects.toThrow('different message');
    expect(mocks.get).toHaveBeenCalledTimes(1);
  });

  it('preserves callers without an expected version while validating returned immutable id', async () => {
    expect((await service.fetchMessageText('owner', message.id)).text).toBe(text);
    mocks.get.mockReset().mockResolvedValueOnce({ data: { sizeEstimate: text.length } }).mockResolvedValueOnce({ data: { ...message, id: undefined } });
    await expect(service.fetchMessageText('owner', message.id)).rejects.toThrow('different message');
  });

  it('uses the no-subject fallback consistently with inventory', async () => {
    const missing = { ...message, payload: { ...message.payload, headers: [] } };
    mocks.get.mockReset().mockResolvedValueOnce({ data: { id: message.id, sizeEstimate: text.length } }).mockResolvedValueOnce({ data: missing });
    const preview = messagePreview(missing, 'owner@example.test');
    const expected = contentVersion('gmail', { externalId: preview.id, title: preview.title, modifiedAt: preview.receivedAt, mimeType: 'message/rfc822', externalLink: '' });
    expect((await service.fetchMessageText('owner', message.id, expected)).text).toBe(text);
  });
});
