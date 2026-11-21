import { ConflictException, Inject, Injectable, InternalServerErrorException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Item, ItemsResponse, ItemStatus, SourceType, SyncResponse } from '@caredesk/shared';
import { DatabaseService } from '../common/database.service';
import { maskSensitiveText } from '../common/privacy';
import { DriveService } from '../drive/drive.service';
import { GmailService } from '../gmail/gmail.service';
import { sourceConfigurationKey, sourceFromRow, SourcesService, type SourceRow } from '../sources/sources.service';
import type { ItemsQueryDto } from './ingestion.dto';
import { decodeSyncCursor, encodeSyncCursor } from './sync-cursor';

interface InventoryRecord {
  externalId: string;
  title: string;
  mimeType: string;
  externalLink: string;
  modifiedAt: string | null;
}

export interface ItemRow {
  id: string;
  user_id: string;
  source_id: string;
  external_id: string;
  source_type: SourceType;
  title: string;
  mime_type: string;
  status: ItemStatus;
  external_link: string;
  modified_at: Date | string | null;
  created_at: Date | string;
}

function timestamp(value: Date | string): string { return value instanceof Date ? value.toISOString() : value; }

export function itemFromRow(row: ItemRow): Item {
  return {
    id: row.id,
    userId: row.user_id,
    sourceId: row.source_id,
    externalId: row.external_id,
    sourceType: row.source_type,
    title: maskSensitiveText(row.title),
    mimeType: row.mime_type,
    status: row.status,
    externalLink: row.external_link,
    modifiedAt: row.modified_at ? timestamp(row.modified_at) : null,
    createdAt: timestamp(row.created_at),
  };
}

@Injectable()
export class IngestionService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(SourcesService) private readonly sources: SourcesService,
    @Inject(DriveService) private readonly drive: DriveService,
    @Inject(GmailService) private readonly gmail: GmailService,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  async syncPreview(userId: string, sourceId: string, pageToken?: string): Promise<SyncResponse> {
    const snapshot = await this.sources.getOwnedRecord(userId, sourceId);
    const source = sourceFromRow(snapshot);
    const configKey = sourceConfigurationKey(source);
    const secret = this.config.getOrThrow<string>('JWT_SECRET');
    const context = { sourceId, userId, configKey, syncVersion: snapshot.sync_version };
    const providerToken = pageToken ? decodeSyncCursor(pageToken, context, secret) : undefined;
    let records: InventoryRecord[];
    let nextPageToken: string | undefined;

    // Google calls happen outside the database transaction so no locks span network requests.
    if (source.type === 'drive') {
      const page = await this.drive.listFiles(userId, {
        folderId: source.config.folderId,
        ...(providerToken ? { pageToken: providerToken } : {}),
      });
      records = page.files.map((file) => ({
        externalId: file.id, title: file.name, mimeType: file.mimeType,
        externalLink: file.webViewLink, modifiedAt: file.modifiedTime,
      }));
      nextPageToken = page.nextPageToken;
    } else {
      const page = await this.gmail.previewMessages(userId, {
        query: source.config.query,
        ...(source.config.labelId ? { labelId: source.config.labelId } : {}),
        ...(providerToken ? { pageToken: providerToken } : {}),
      });
      records = page.messages.map((message) => ({
        externalId: message.id, title: message.title, mimeType: 'message/rfc822',
        externalLink: message.externalLink, modifiedAt: message.receivedAt,
      }));
      nextPageToken = page.nextPageToken;
    }

    return this.database.withTransaction(async (client) => {
      const locked = await client.query<SourceRow>(
        'SELECT *, last_synced_at::text AS sync_version FROM sources WHERE id = $1 AND user_id = $2 FOR UPDATE',
        [sourceId, userId],
      );
      const current = locked.rows[0];
      if (!current) throw new NotFoundException('Source not found.');
      if (sourceConfigurationKey(sourceFromRow(current)) !== configKey || current.sync_version !== snapshot.sync_version) {
        throw new ConflictException('This source changed while loading. Refresh its preview from the first page.');
      }

      if (!pageToken) {
        // Phase 1 maintains a loaded preview, not a durable processing ledger. A new
        // first page replaces the old loaded inventory; later pages append. This also
        // removes deleted/moved/out-of-query items. IDs for re-seen rows are preserved.
        // Future extraction phases must replace this strategy before persisting work.
        await client.query(
          'DELETE FROM items WHERE source_id = $1 AND user_id = $2 AND external_id <> ALL($3::text[])',
          [sourceId, userId, records.map((record) => record.externalId)],
        );
      }

      const items: Item[] = [];
      for (const record of records) {
        const upserted = await client.query<ItemRow>(
          `INSERT INTO items (user_id, source_id, external_id, source_type, title, mime_type, external_link, modified_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (user_id, source_type, external_id) DO UPDATE
           SET source_id = EXCLUDED.source_id,
               title = EXCLUDED.title,
               mime_type = EXCLUDED.mime_type,
               external_link = EXCLUDED.external_link,
               modified_at = EXCLUDED.modified_at,
               status = CASE WHEN items.modified_at IS DISTINCT FROM EXCLUDED.modified_at
                             THEN 'pending' ELSE items.status END
           RETURNING *`,
          [userId, sourceId, record.externalId, source.type, maskSensitiveText(record.title), record.mimeType,
            record.externalLink, record.modifiedAt],
        );
        const row = upserted.rows[0];
        if (!row) throw new InternalServerErrorException('The preview item could not be saved.');
        items.push(itemFromRow(row));
      }
      const updated = await client.query<SourceRow>(
        'UPDATE sources SET last_synced_at = clock_timestamp() WHERE id = $1 AND user_id = $2 RETURNING *, last_synced_at::text AS sync_version',
        [sourceId, userId],
      );
      const updatedRow = updated.rows[0];
      if (!updatedRow?.sync_version) throw new InternalServerErrorException('The preview sync could not be completed.');
      return {
        source: sourceFromRow(updatedRow),
        items,
        syncedCount: items.length,
        ...(nextPageToken ? {
          nextPageToken: encodeSyncCursor({ ...context, syncVersion: updatedRow.sync_version }, nextPageToken, secret),
        } : {}),
      };
    });
  }

  async listItems(userId: string, query: ItemsQueryDto): Promise<ItemsResponse> {
    const filter = 'user_id = $1 AND ($2::text IS NULL OR source_type = $2)';
    const values = [userId, query.sourceType ?? null];
    const counted = await this.database.query<{ total: string }>(`SELECT COUNT(*)::text AS total FROM items WHERE ${filter}`, values);
    const result = await this.database.query<ItemRow>(
      `SELECT * FROM items WHERE ${filter} ORDER BY modified_at DESC NULLS LAST, id LIMIT $3 OFFSET $4`,
      [...values, query.pageSize, (query.page - 1) * query.pageSize],
    );
    return {
      items: result.rows.map(itemFromRow),
      total: Number(counted.rows[0]?.total ?? '0'),
      page: query.page,
      pageSize: query.pageSize,
    };
  }
}
