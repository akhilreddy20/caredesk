import 'reflect-metadata';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { ConfigService } from '@nestjs/config';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthService } from '../auth/auth.service';
import { contentVersion } from '../common/source-version';
import { DriveService } from './drive.service';

const mocks = vi.hoisted(() => ({ get: vi.fn(), list: vi.fn() }));
vi.mock('googleapis/build/src/apis/drive', () => ({ drive: () => ({ files: mocks }) }));

describe('Drive inventory and downloaded source revision binding', () => {
  const bytes = Buffer.from('Synthetic private PDF bytes');
  const initial = {
    id: 'drive-document', name: 'Policy number LIC-123456789.pdf', mimeType: 'application/pdf',
    modifiedTime: '2026-11-21T06:00:00.000Z', version: '22',
    md5Checksum: createHash('md5').update(bytes).digest('hex'), size: String(bytes.length),
    capabilities: { canDownload: true }, trashed: false,
  };
  let service: DriveService;
  let stream: Readable;
  beforeEach(() => {
    mocks.get.mockReset(); mocks.list.mockReset();
    stream = Readable.from([bytes.subarray(0, 10), bytes.subarray(10)]);
    mocks.get.mockResolvedValueOnce({ data: { ...initial } }).mockResolvedValueOnce({ data: stream }).mockResolvedValueOnce({ data: { ...initial } });
    service = new DriveService({ getGoogleClient: vi.fn().mockResolvedValue({}) } as unknown as AuthService, new ConfigService({ GOOGLE_DOWNLOAD_MAX_BYTES: 1024 }));
  });
  async function inventoryVersion() {
    mocks.list.mockResolvedValue({ data: { files: [{ ...initial }] } });
    const result = await service.listFiles('owner', { folderId: 'folder' });
    const file = result.files[0]!;
    return contentVersion('drive', { externalId: file.id, title: file.name, mimeType: file.mimeType,
      modifiedAt: file.modifiedTime, externalLink: file.webViewLink, sourceVersion: file.version, contentChecksum: file.md5Checksum });
  }

  it('includes monotonic revision/checksum in inventory and returns verified transient bytes', async () => {
    const expected = await inventoryVersion();
    expect(mocks.list.mock.calls[0]?.[0].fields).toContain('version,md5Checksum');
    expect(await service.downloadFile('owner', initial.id, expected)).toEqual(bytes);
    expect(mocks.get).toHaveBeenCalledTimes(3);
    expect(mocks.get.mock.calls[0]?.[0].fields).toContain('id,name,mimeType,modifiedTime,version,md5Checksum');
    expect(stream.destroyed).toBe(true);
  });

  it('rejects a changed source before fetching media, even when modifiedTime was restored', async () => {
    const expected = await inventoryVersion();
    mocks.get.mockReset().mockResolvedValueOnce({ data: { ...initial, version: '23' } });
    await expect(service.downloadFile('owner', initial.id, expected)).rejects.toThrow('changed after inventory');
    expect(mocks.get).toHaveBeenCalledTimes(1);
  });

  it.each([
    { version: '23' }, { modifiedTime: '2026-11-21T07:00:00.000Z' }, { name: 'Changed document.pdf' },
    { md5Checksum: 'a'.repeat(32) }, { id: 'different-file' },
  ])('rejects a metadata change during the download: %j', async (change) => {
    const expected = await inventoryVersion();
    mocks.get.mockReset().mockResolvedValueOnce({ data: { ...initial } })
      .mockResolvedValueOnce({ data: stream }).mockResolvedValueOnce({ data: { ...initial, ...change } });
    await expect(service.downloadFile('owner', initial.id, expected)).rejects.toThrow(/changed during|different document/);
    expect(stream.destroyed).toBe(true);
  });

  it('rejects content whose checksum differs even if metadata claims the same revision', async () => {
    const expected = await inventoryVersion();
    const badBytes = Buffer.from(bytes); badBytes[0] ^= 1;
    stream = Readable.from([badBytes]);
    mocks.get.mockReset().mockResolvedValueOnce({ data: { ...initial } }).mockResolvedValueOnce({ data: stream }).mockResolvedValueOnce({ data: { ...initial } });
    await expect(service.downloadFile('owner', initial.id, expected)).rejects.toThrow('checksum');
    expect(stream.destroyed).toBe(true);
  });

  it('rejects a truncated stream without releasing its partial bytes', async () => {
    const expected = await inventoryVersion();
    stream = Readable.from([bytes.subarray(0, bytes.length - 1)]);
    mocks.get.mockReset().mockResolvedValueOnce({ data: { ...initial } }).mockResolvedValueOnce({ data: stream }).mockResolvedValueOnce({ data: { ...initial } });
    await expect(service.downloadFile('owner', initial.id, expected)).rejects.toThrow('size');
    expect(stream.destroyed).toBe(true);
  });

  it('preserves legacy fixture hashes when Drive revision metadata is absent', async () => {
    const legacy = { id: 'legacy', name: 'Document.pdf', mimeType: 'application/pdf', modifiedTime: initial.modifiedTime, size: String(bytes.length) };
    const record = { externalId: legacy.id, title: legacy.name, mimeType: legacy.mimeType, modifiedAt: legacy.modifiedTime, externalLink: '' };
    const oldHash = createHash('sha256').update(JSON.stringify(['drive', record.externalId, record.modifiedAt, record.title, record.mimeType])).digest('hex');
    expect(contentVersion('drive', record)).toBe(oldHash);
    mocks.get.mockReset().mockResolvedValueOnce({ data: legacy }).mockResolvedValueOnce({ data: stream }).mockResolvedValueOnce({ data: legacy });
    expect(await service.downloadFile('owner', legacy.id, oldHash)).toEqual(bytes);
  });

  it('supports an omitted expectedVersion while still checking before/after revision consistency', async () => {
    expect(await service.downloadFile('owner', initial.id)).toEqual(bytes);
    expect(mocks.get).toHaveBeenCalledTimes(3);
  });

  it('preserves the download bound and never returns provider details on an error', async () => {
    mocks.get.mockReset().mockResolvedValueOnce({ data: { ...initial, size: '2000' } });
    await expect(service.downloadFile('owner', initial.id)).rejects.toThrow('size limit');
    expect(mocks.get).toHaveBeenCalledTimes(1);
    mocks.get.mockReset().mockRejectedValue({ response: { status: 500 }, config: { Authorization: 'SECRET' }, source: bytes });
    const failure = await service.downloadFile('owner', initial.id).catch((error: unknown) => error);
    expect(String(failure)).not.toMatch(/SECRET|Synthetic private/);
  });
});
