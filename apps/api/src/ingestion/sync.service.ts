import { BadRequestException, ConflictException, HttpException, Inject, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { z } from 'zod';
import { DatabaseService } from '../common/database.service';
import { QueueService } from '../common/queue.service';
import { SourcesService } from '../sources/sources.service';
import { ActionsService } from '../actions/actions.service';
import { LinkingService } from '../linking/linking.service';
import { IngestionService, type ItemRow } from './ingestion.service';
import { RecordStoreService } from './record-store.service';

export interface FullSyncResponse {
  discovered: number;
  enqueued: number;
  unchanged: number;
  jobs: { itemId: string; jobId: string }[];
  errors: { sourceId?: string; itemId?: string; reason: string }[];
}

const reprocessSchema = z.object({
  contentVersion: z.string().min(1).max(1024),
  correctionVersion: z.number().int().nonnegative().max(2147483647),
}).strict();

@Injectable()
export class SyncService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(SourcesService) private readonly sources: SourcesService,
    @Inject(IngestionService) private readonly inventory: IngestionService,
    @Inject(QueueService) private readonly queue: QueueService,
    @Inject(RecordStoreService) private readonly records: RecordStoreService,
    @Inject(LinkingService) private readonly linking: LinkingService,
    @Inject(ActionsService) private readonly actions: ActionsService,
  ) {}

  /** An explicit retry permits a new extractor mode/approval on an unchanged source. */
  async reprocess(userId: string, itemId: string, input: unknown) {
    const parsed = reprocessSchema.safeParse(input);
    if (!parsed.success) throw new BadRequestException('Provide the current contentVersion and correctionVersion.');
    if (!await this.queue.isReady()) throw new ServiceUnavailableException('Redis is unavailable. Start Redis and retry.');
    const version = parsed.data;
    await this.db.withTransaction(async (client) => {
      const selected = await client.query<{ content_version: string; correction_version: number; status: string; in_scope: boolean }>(
        'SELECT content_version,correction_version,status,in_scope FROM items WHERE id=$1 AND user_id=$2 FOR UPDATE', [itemId, userId]);
      const row = selected.rows[0];
      if (!row) throw new NotFoundException('Document not found');
      if (!row.in_scope || row.content_version !== version.contentVersion || row.correction_version !== version.correctionVersion
        || ['pending', 'processing'].includes(row.status)) {
        throw new ConflictException('The document changed or is already queued. Reload it before retrying.');
      }
      // Preserve corrections. The durable request is recovered even if enqueue fails.
      await client.query(`UPDATE items SET processed_version=NULL,requested_version=content_version,
        queued_version=NULL,status='pending',failure_reason=NULL WHERE id=$1 AND user_id=$2`, [itemId, userId]);
    });
    try {
      const jobId = await this.queue.enqueue({ userId, itemId, version: version.contentVersion });
      await this.db.query(`UPDATE items SET queued_version=$3 WHERE id=$1 AND user_id=$2 AND content_version=$3 AND in_scope`,
        [itemId, userId, version.contentVersion]);
      return { itemId, jobId, status: 'pending' as const };
    } catch {
      await this.db.query(`UPDATE items SET failure_reason='Waiting for Redis; automatic recovery will retry delivery.'
        WHERE id=$1 AND user_id=$2 AND content_version=$3 AND status='pending'`, [itemId, userId, version.contentVersion]);
      throw new ServiceUnavailableException('Retry was saved. Waiting for Redis; automatic recovery will retry delivery.');
    }
  }

  async sync(userId: string): Promise<FullSyncResponse> {
    if (!await this.queue.isReady()) throw new ServiceUnavailableException('Redis is unavailable. Start Redis and retry sync.');
    const sources = await this.sources.list(userId);
    if (!sources.length) throw new BadRequestException('Select a Drive folder or Gmail query before syncing.');
    const result: FullSyncResponse = { discovered: 0, enqueued: 0, unchanged: 0, jobs: [], errors: [] };
    await this.db.query("UPDATE sources SET sync_error='Inventory refresh in progress.' WHERE user_id=$1", [userId]);
    const items: ItemRow[] = [];
    for (const source of sources) {
      try { items.push(...await this.inventory.inventoryAll(userId, source)); }
      catch (error) {
        const reason = error instanceof HttpException && error.getStatus() === 409
          ? error.message : 'The source could not be listed. Check its selection and Google connection, then retry.';
        await this.db.query('UPDATE sources SET sync_error=$3 WHERE id=$1 AND user_id=$2', [source.id, userId, reason.slice(0, 500)]);
        result.errors.push({ sourceId: source.id, reason });
      }
    }
    result.discovered = items.length;
    // All sources are inventoried before the first worker can start. Pending rows
    // keep gap detection suspended until the entire current inventory is processed.
    for (const item of items) {
      if (item.processed_version === item.content_version && ['done', 'needs_review'].includes(item.status)) {
        result.unchanged += 1;
        continue;
      }
      if (!item.content_version) continue;
      try {
        const jobId = await this.queue.enqueue({ userId, itemId: item.id, version: item.content_version });
        await this.db.query(
          `UPDATE items SET queued_version=$3,status=CASE WHEN status='failed' THEN 'pending' ELSE status END,failure_reason=NULL
           WHERE id=$1 AND user_id=$2 AND content_version=$3 AND in_scope`, [item.id, userId, item.content_version]);
        result.jobs.push({ itemId: item.id, jobId });
        result.enqueued += 1;
      } catch {
        const reason = 'Waiting for Redis; automatic recovery will retry delivery. You can also retry sync.';
        await this.db.query("UPDATE items SET status='pending',failure_reason=$4 WHERE id=$1 AND user_id=$2 AND content_version=$3 AND status<>'processing' AND processed_version IS DISTINCT FROM content_version",
          [item.id, userId, item.content_version, reason]);
        result.errors.push({ itemId: item.id, reason });
      }
    }
    await this.records.reassignUser(userId);
    await this.linking.rebuild(userId);
    await this.actions.rebuild(userId);
    return result;
  }
}
