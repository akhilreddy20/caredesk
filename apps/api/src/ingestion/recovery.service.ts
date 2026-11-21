import { Inject, Injectable } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import { DatabaseService } from '../common/database.service';
import { QueueService } from '../common/queue.service';

interface RequestedItem extends QueryResultRow {
  id: string;
  user_id: string;
  content_version: string;
}

/** Repairs the inventory-commit/queue-add crash window without retrying failed work. */
@Injectable()
export class RecoveryService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(QueueService) private readonly queue: QueueService,
  ) {}

  async recoverRequested(): Promise<number> {
    if (!await this.queue.isReady()) return 0;
    const requested = await this.db.query<RequestedItem>(
      `SELECT i.id,i.user_id,i.content_version
       FROM items i JOIN users u ON u.id=i.user_id
       JOIN sources s ON s.id=i.source_id AND s.user_id=i.user_id AND s.type=i.source_type
       WHERE i.in_scope=true AND i.status IN('pending','processing')
         AND i.requested_version=i.content_version AND i.content_version<>''
         AND i.processed_version IS DISTINCT FROM i.content_version
       ORDER BY i.created_at,i.id LIMIT 200`,
    );
    let dispatched = 0;
    for (const item of requested.rows) {
      try {
        const marked = await this.db.withTransaction(async (client) => {
          // Recheck under a row lock: a terminal failure or source edit may have
          // happened after discovery. Hold the lock only across bounded Redis I/O.
          const current = await client.query(
            `SELECT id FROM items
             WHERE id=$1 AND user_id=$2 AND content_version=$3 AND requested_version=$3
               AND in_scope=true AND status IN('pending','processing')
               AND processed_version IS DISTINCT FROM content_version FOR UPDATE`,
            [item.id, item.user_id, item.content_version],
          );
          if (!current.rows.length) return 0;
          // Deterministic IDs deduplicate waiting, delayed, and active jobs. The row
          // lock prevents a failed job being removed and recreated during dispatch.
          await this.queue.enqueue({ userId: item.user_id, itemId: item.id, version: item.content_version });
          const updated = await client.query(
            `UPDATE items SET queued_version=$3,
               failure_reason=CASE WHEN status='pending' AND failure_reason LIKE 'Waiting for Redis;%' THEN NULL ELSE failure_reason END
             WHERE id=$1 AND user_id=$2 AND content_version=$3 AND requested_version=$3
               AND in_scope=true AND status IN('pending','processing')
               AND processed_version IS DISTINCT FROM content_version RETURNING id`,
            [item.id, item.user_id, item.content_version],
          );
          return updated.rowCount ?? updated.rows.length;
        });
        dispatched += marked;
      } catch {
        // The durable request remains pending. A later bounded recovery pass can
        // retry delivery; terminal failed records are intentionally never selected.
      }
    }
    return dispatched;
  }
}
