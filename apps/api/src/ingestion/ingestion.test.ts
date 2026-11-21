import 'reflect-metadata';
import { ConflictException, NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { PoolClient } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import type { DatabaseService } from '../common/database.service';
import type { DriveService } from '../drive/drive.service';
import type { GmailService } from '../gmail/gmail.service';
import type { SourceRow, SourcesService } from '../sources/sources.service';
import { IngestionService } from './ingestion.service';

const source: SourceRow = {
  id: 'source-1', user_id: 'owner-1', type: 'drive',
  config: { folderId: 'folder-1', folderName: 'Family papers' }, last_synced_at: null, sync_version: null,
};

function fixture() {
  const query = vi.fn();
  const client = { query } as unknown as PoolClient;
  const database = { withTransaction: vi.fn(async <T>(operation: (connection: PoolClient) => Promise<T>) => operation(client)) };
  const sources = { getOwnedRecord: vi.fn().mockResolvedValue(source) };
  const drive = { listFiles: vi.fn().mockResolvedValue({ files: [{
    id: 'file-1', name: 'Insurance.pdf', mimeType: 'application/pdf', modifiedTime: '2026-11-21T00:00:00Z',
    webViewLink: 'https://drive.google.com/file/d/file-1/view',
  }] }) };
  const gmail = { previewMessages: vi.fn() };
  const config = { getOrThrow: vi.fn().mockReturnValue('test-secret'.repeat(8)) };
  const service = new IngestionService(
    database as unknown as DatabaseService,
    sources as unknown as SourcesService,
    drive as unknown as DriveService,
    gmail as unknown as GmailService,
    config as unknown as ConfigService,
  );
  return { service, query, database, sources, drive, gmail };
}

describe('metadata preview isolation and concurrency', () => {
  it('does not read Google data for a source the caller does not own', async () => {
    const test = fixture();
    test.sources.getOwnedRecord.mockRejectedValue(new NotFoundException());
    await expect(test.service.syncPreview('intruder', 'source-1')).rejects.toThrow(NotFoundException);
    expect(test.sources.getOwnedRecord).toHaveBeenCalledWith('intruder', 'source-1');
    expect(test.drive.listFiles).not.toHaveBeenCalled();
    expect(test.database.withTransaction).not.toHaveBeenCalled();
  });

  it('rejects a page fetched while the source selection changed, before writing any item', async () => {
    const test = fixture();
    test.query.mockResolvedValueOnce({ rows: [{ ...source, config: { folderId: 'new-folder', folderName: 'New' } }] });
    await expect(test.service.syncPreview('owner-1', 'source-1')).rejects.toThrow(ConflictException);
    expect(test.query).toHaveBeenCalledTimes(1);
    expect(test.query.mock.calls[0]?.[0]).toContain('user_id = $2 FOR UPDATE');
    expect(test.query.mock.calls[0]?.[1]).toEqual(['source-1', 'owner-1']);
  });

  it('atomically replaces the loaded first page using only owner-scoped metadata', async () => {
    const test = fixture();
    test.query
      .mockResolvedValueOnce({ rows: [source] })
      .mockResolvedValueOnce({ rows: [], rowCount: 2 })
      .mockResolvedValueOnce({ rows: [{
        id: 'item-1', user_id: 'owner-1', source_id: 'source-1', external_id: 'file-1', source_type: 'drive',
        title: 'Insurance.pdf', mime_type: 'application/pdf', status: 'pending',
        external_link: 'https://drive.google.com/file/d/file-1/view', modified_at: '2026-11-21T00:00:00Z',
        created_at: '2026-11-21T01:00:00Z',
      }] })
      .mockResolvedValueOnce({ rows: [{ ...source, last_synced_at: '2026-11-21T01:00:00Z', sync_version: '2026-11-21 01:00:00+00' }] });
    const response = await test.service.syncPreview('owner-1', 'source-1');
    expect(response.syncedCount).toBe(1);
    expect(response.items[0]).toMatchObject({ id: 'item-1', status: 'pending', externalId: 'file-1' });
    const deleted = test.query.mock.calls[1];
    expect(deleted?.[0]).toContain('source_id = $1 AND user_id = $2');
    expect(deleted?.[1]).toEqual(['source-1', 'owner-1', ['file-1']]);
    const inserted = test.query.mock.calls[2];
    expect(inserted?.[1]).toEqual([
      'owner-1', 'source-1', 'file-1', 'drive', 'Insurance.pdf', 'application/pdf',
      'https://drive.google.com/file/d/file-1/view', '2026-11-21T00:00:00Z',
    ]);
  });
});
