import { ConflictException, Inject, Injectable, InternalServerErrorException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Item, ItemsResponse, ItemStatus, Source, SourceType, SyncResponse } from '@caredesk/shared';
import { DatabaseService } from '../common/database.service';
import { maskSensitiveText } from '../common/privacy';
import { DriveService } from '../drive/drive.service';
import { GmailService } from '../gmail/gmail.service';
import { sourceConfigurationKey, sourceFromRow, SourcesService, type SourceRow } from '../sources/sources.service';
import type { ItemsQueryDto } from './ingestion.dto';
import { decodeSyncCursor, encodeSyncCursor } from './sync-cursor';

export interface InventoryRecord {
  externalId: string; title: string; mimeType: string; externalLink: string; modifiedAt: string | null;
}
export interface ItemRow {
  id: string; user_id: string; source_id: string; external_id: string; source_type: SourceType;
  title: string; mime_type: string; status: ItemStatus; external_link: string;
  modified_at: Date | string | null; created_at: Date | string;
  content_version?: string; processed_version?: string | null; queued_version?: string | null;
  failure_reason?: string | null; review_reasons?: string[]; processed_at?: Date | string | null;
  correction_version?: number; in_scope?: boolean;
}
function timestamp(value: Date | string): string { return value instanceof Date ? value.toISOString() : value; }
export function itemFromRow(row: ItemRow): Item {
  return {
    id: row.id, userId: row.user_id, sourceId: row.source_id, externalId: row.external_id,
    sourceType: row.source_type, title: maskSensitiveText(row.title), mimeType: row.mime_type,
    status: row.status, externalLink: row.external_link,
    modifiedAt: row.modified_at ? timestamp(row.modified_at) : null, createdAt: timestamp(row.created_at),
    failureReason: row.failure_reason ?? null, reviewReasons: row.review_reasons ?? [],
    processedAt: row.processed_at ? timestamp(row.processed_at) : null,
  };
}
export function contentVersion(sourceType: SourceType, record: InventoryRecord): string {
  return createHash('sha256').update(JSON.stringify([sourceType, record.externalId, record.modifiedAt, record.title, record.mimeType])).digest('hex');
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

  async fetchPage(userId: string, source: Source, pageToken?: string): Promise<{ records: InventoryRecord[]; nextPageToken?: string }> {
    if (source.type === 'drive') {
      const page = await this.drive.listFiles(userId, { folderId: source.config.folderId, ...(pageToken ? { pageToken } : {}) });
      return { records: page.files.map((file) => ({ externalId: file.id, title: file.name, mimeType: file.mimeType,
        externalLink: file.webViewLink, modifiedAt: file.modifiedTime })), ...(page.nextPageToken ? { nextPageToken: page.nextPageToken } : {}) };
    }
    const page = await this.gmail.previewMessages(userId, {
      query: source.config.query, ...(source.config.labelId ? { labelId: source.config.labelId } : {}), ...(pageToken ? { pageToken } : {}),
    });
    return { records: page.messages.map((message) => ({ externalId: message.id, title: message.title, mimeType: 'message/rfc822',
      externalLink: message.externalLink, modifiedAt: message.receivedAt })), ...(page.nextPageToken ? { nextPageToken: page.nextPageToken } : {}) };
  }

  private async upsert(client: PoolClient, userId: string, source: Source, records: InventoryRecord[]): Promise<ItemRow[]> {
    const items: ItemRow[] = [];
    for (const record of records) {
      const result = await client.query<ItemRow>(
        `INSERT INTO items(user_id,source_id,external_id,source_type,title,mime_type,external_link,modified_at,content_version)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT(user_id,source_type,external_id) DO UPDATE SET source_id=EXCLUDED.source_id,
           title=EXCLUDED.title,mime_type=EXCLUDED.mime_type,external_link=EXCLUDED.external_link,
           modified_at=EXCLUDED.modified_at,content_version=EXCLUDED.content_version,in_scope=true,
           correction_version=items.correction_version+CASE WHEN items.content_version<>EXCLUDED.content_version THEN 1 ELSE 0 END,
           status=CASE WHEN items.content_version<>EXCLUDED.content_version THEN 'pending' ELSE items.status END,
           failure_reason=CASE WHEN items.content_version<>EXCLUDED.content_version THEN NULL ELSE items.failure_reason END,
           queued_version=CASE WHEN items.content_version<>EXCLUDED.content_version THEN NULL ELSE items.queued_version END
         RETURNING *`,
        [userId, source.id, record.externalId, source.type, maskSensitiveText(record.title), record.mimeType,
          record.externalLink, record.modifiedAt, contentVersion(source.type, record)],
      );
      const row = result.rows[0];
      if (!row) throw new InternalServerErrorException('The preview item could not be saved.');
      items.push(row);
    }
    return items;
  }

  async syncPreview(userId: string, sourceId: string, pageToken?: string): Promise<SyncResponse> {
    const snapshot = await this.sources.getOwnedRecord(userId, sourceId);
    const source = sourceFromRow(snapshot);
    const configKey = sourceConfigurationKey(source);
    const secret = this.config.getOrThrow<string>('JWT_SECRET');
    const context = { sourceId, userId, configKey, syncVersion: snapshot.sync_version };
    const providerToken = pageToken ? decodeSyncCursor(pageToken, context, secret) : undefined;
    const page = await this.fetchPage(userId, source, providerToken);
    return this.database.withTransaction(async (client) => {
      const locked = await client.query<SourceRow>('SELECT *, last_synced_at::text AS sync_version FROM sources WHERE id = $1 AND user_id = $2 FOR UPDATE', [sourceId, userId]);
      const current = locked.rows[0];
      if (!current) throw new NotFoundException('Source not found.');
      if (sourceConfigurationKey(sourceFromRow(current)) !== configKey || current.sync_version !== snapshot.sync_version) {
        throw new ConflictException('This source changed while loading. Refresh its preview from the first page.');
      }
      // A page is not a complete inventory. Only a completed POST /sync may mark
      // absent items out of scope; previews never delete extraction/correction data.
      const items = await this.upsert(client, userId, source, page.records);
      const updated = await client.query<SourceRow>(
        'UPDATE sources SET last_synced_at=clock_timestamp() WHERE id=$1 AND user_id=$2 RETURNING *,last_synced_at::text AS sync_version', [sourceId, userId]);
      const row = updated.rows[0];
      if (!row?.sync_version) throw new InternalServerErrorException('The preview sync could not be completed.');
      return { source: sourceFromRow(row), items: items.map(itemFromRow), syncedCount: items.length,
        ...(page.nextPageToken ? { nextPageToken: encodeSyncCursor({ ...context, syncVersion: row.sync_version }, page.nextPageToken, secret) } : {}) };
    });
  }

  /** Enumerates every page before changing scope; partial/failed listings never erase coverage. */
  async inventoryAll(userId: string, source: Source): Promise<ItemRow[]> {
    const configKey = sourceConfigurationKey(source);
    const snapshot = await this.sources.getOwnedRecord(userId, source.id);
    if (sourceConfigurationKey(sourceFromRow(snapshot)) !== configKey) throw new ConflictException('Source selection changed. Retry sync.');
    const maximum = this.config.get<number>('SYNC_MAX_ITEMS_PER_SOURCE', 1000);
    const records = new Map<string, InventoryRecord>();
    const seenTokens = new Set<string>();
    let pageToken: string | undefined;
    do {
      const page = await this.fetchPage(userId, source, pageToken);
      for (const record of page.records) records.set(record.externalId, record);
      if (records.size > maximum || (records.size === maximum && page.nextPageToken)) {
        throw new ConflictException('This selection exceeds the sync item limit. Choose a narrower folder or Gmail query.');
      }
      pageToken = page.nextPageToken;
      if (pageToken && seenTokens.has(pageToken)) throw new ConflictException('Google repeated a page token. Retry sync.');
      if (pageToken) seenTokens.add(pageToken);
      if (seenTokens.size > Math.ceil(maximum / 50) + 5) throw new ConflictException('This source needs too many pages. Narrow its selection.');
    } while (pageToken);

    return this.database.withTransaction(async (client) => {
      const locked = await client.query<SourceRow>('SELECT *,last_synced_at::text AS sync_version FROM sources WHERE id=$1 AND user_id=$2 FOR UPDATE', [source.id, userId]);
      const current = locked.rows[0];
      if (!current) throw new NotFoundException('Source not found.');
      if (sourceConfigurationKey(sourceFromRow(current)) !== configKey || current.sync_version !== snapshot.sync_version) {
        throw new ConflictException('Source selection or inventory changed while syncing. Retry sync.');
      }
      const items = await this.upsert(client, userId, source, [...records.values()]);
      await client.query('UPDATE items SET requested_version=content_version WHERE source_id=$1 AND user_id=$2 AND external_id=ANY($3::text[])',
        [source.id, userId, [...records.keys()]]);
      await client.query('UPDATE items SET in_scope=false WHERE source_id=$1 AND user_id=$2 AND external_id<>ALL($3::text[])', [source.id, userId, [...records.keys()]]);
      await client.query('UPDATE sources SET last_synced_at=clock_timestamp(),last_inventory_at=clock_timestamp(),sync_error=NULL WHERE id=$1 AND user_id=$2', [source.id, userId]);
      return items;
    });
  }

  async listItems(userId: string, query: ItemsQueryDto): Promise<ItemsResponse> {
    const filter = 'user_id=$1 AND in_scope=true AND ($2::text IS NULL OR source_type=$2)';
    const values = [userId, query.sourceType ?? null];
    const counted = await this.database.query<{ total: string }>(`SELECT COUNT(*)::text AS total FROM items WHERE ${filter}`, values);
    const result = await this.database.query<ItemRow>(`SELECT * FROM items WHERE ${filter} ORDER BY modified_at DESC NULLS LAST,id LIMIT $3 OFFSET $4`,
      [...values, query.pageSize, (query.page - 1) * query.pageSize]);
    return { items: result.rows.map(itemFromRow), total: Number(counted.rows[0]?.total ?? '0'), page: query.page, pageSize: query.pageSize };
  }
}
