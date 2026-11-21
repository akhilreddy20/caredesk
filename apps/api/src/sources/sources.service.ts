import { Inject, Injectable, InternalServerErrorException, NotFoundException } from '@nestjs/common';
import type { Source, SourceType } from '@caredesk/shared';
import { z } from 'zod';
import { DatabaseService } from '../common/database.service';
import { DriveService } from '../drive/drive.service';
import { GmailService } from '../gmail/gmail.service';
import type { SelectGmailSourceDto } from './sources.dto';

export interface SourceRow {
  id: string;
  user_id: string;
  type: SourceType;
  config: unknown;
  last_synced_at: Date | string | null;
  sync_version: string | null;
}

const driveConfigSchema = z.object({ folderId: z.string(), folderName: z.string() });
const gmailConfigSchema = z.object({ query: z.string(), labelId: z.string().optional() });

export function sourceFromRow(row: SourceRow): Source {
  const base = {
    id: row.id,
    userId: row.user_id,
    lastSyncedAt: row.last_synced_at instanceof Date ? row.last_synced_at.toISOString() : row.last_synced_at,
  };
  if (row.type === 'drive') {
    const config = driveConfigSchema.safeParse(row.config);
    if (config.success) return { ...base, type: 'drive', config: config.data };
  }
  if (row.type === 'gmail') {
    const config = gmailConfigSchema.safeParse(row.config);
    if (config.success) return { ...base, type: 'gmail', config: config.data };
  }
  throw new InternalServerErrorException('The saved source configuration is invalid. Reconnect this source.');
}

/** Folder display-name changes do not invalidate a selection or its loaded items. */
export function sourceConfigurationKey(source: Pick<Source, 'type' | 'config'>): string {
  if (source.type === 'drive' && 'folderId' in source.config) return JSON.stringify(['drive', source.config.folderId]);
  if (source.type === 'gmail' && 'query' in source.config) return JSON.stringify(['gmail', source.config.query, source.config.labelId ?? null]);
  throw new InternalServerErrorException('The saved source configuration is invalid.');
}

@Injectable()
export class SourcesService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(DriveService) private readonly drive: DriveService,
    @Inject(GmailService) private readonly gmail: GmailService,
  ) {}

  async list(userId: string): Promise<Source[]> {
    const result = await this.database.query<SourceRow>(
      'SELECT *, last_synced_at::text AS sync_version FROM sources WHERE user_id = $1 ORDER BY type', [userId],
    );
    return result.rows.map(sourceFromRow);
  }

  async getOwnedRecord(userId: string, sourceId: string): Promise<SourceRow> {
    const result = await this.database.query<SourceRow>(
      'SELECT *, last_synced_at::text AS sync_version FROM sources WHERE id = $1 AND user_id = $2', [sourceId, userId],
    );
    const source = result.rows[0];
    if (!source) throw new NotFoundException('Source not found.');
    return source;
  }

  async selectDrive(userId: string, folderId: string): Promise<Source> {
    const folder = await this.drive.getFolder(userId, folderId);
    return this.save(userId, { type: 'drive', config: { folderId: folder.id, folderName: folder.name } });
  }

  async selectGmail(userId: string, input: SelectGmailSourceDto): Promise<Source> {
    if (input.labelId) await this.gmail.validateLabel(userId, input.labelId);
    return this.save(userId, {
      type: 'gmail',
      config: { query: input.query, ...(input.labelId ? { labelId: input.labelId } : {}) },
    });
  }

  private async save(userId: string, selected: Pick<Source, 'type' | 'config'>): Promise<Source> {
    return this.database.withTransaction(async (client) => {
      // Serialize first creation as well as edits; FOR UPDATE alone cannot lock a missing row.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`source:${userId}:${selected.type}`]);
      const existing = await client.query<SourceRow>(
        'SELECT *, last_synced_at::text AS sync_version FROM sources WHERE user_id = $1 AND type = $2 FOR UPDATE',
        [userId, selected.type],
      );
      const previous = existing.rows[0];
      if (previous) {
        const changed = sourceConfigurationKey(sourceFromRow(previous)) !== sourceConfigurationKey(selected);
        if (changed) {
          // Keep extraction history and corrections when changing a selection.
          await client.query('UPDATE items SET in_scope=false WHERE source_id=$1 AND user_id=$2', [previous.id, userId]);
        }
        const updated = await client.query<SourceRow>(
          `UPDATE sources SET config = $3::jsonb,
            last_synced_at = CASE WHEN $4 THEN NULL ELSE last_synced_at END,
            last_inventory_at = CASE WHEN $4 THEN NULL ELSE last_inventory_at END,
            sync_error = CASE WHEN $4 THEN NULL ELSE sync_error END
           WHERE id = $1 AND user_id = $2 RETURNING *, last_synced_at::text AS sync_version`,
          [previous.id, userId, JSON.stringify(selected.config), changed],
        );
        const row = updated.rows[0];
        if (!row) throw new NotFoundException('Source not found.');
        return sourceFromRow(row);
      }
      const created = await client.query<SourceRow>(
        'INSERT INTO sources (user_id, type, config) VALUES ($1, $2, $3::jsonb) RETURNING *, last_synced_at::text AS sync_version',
        [userId, selected.type, JSON.stringify(selected.config)],
      );
      const row = created.rows[0];
      if (!row) throw new InternalServerErrorException('The source could not be saved.');
      return sourceFromRow(row);
    });
  }
}
