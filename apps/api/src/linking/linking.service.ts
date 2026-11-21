import { Inject, Injectable } from '@nestjs/common';
import { extractionOutputSchema, type FamilyMember } from '@caredesk/shared';
import type { QueryResultRow } from 'pg';
import { DatabaseService } from '../common/database.service';
import { buildLinks, type LinkDocument } from './linking.rules';

interface DocumentRow extends QueryResultRow {
  item_id: string;
  user_id: string;
  member_id: string | null;
  source_type: 'drive' | 'gmail';
  fields: unknown;
  covered_member_ids: string[];
  status: string;
}
interface MemberRow extends QueryResultRow {
  id: string;
  user_id: string;
  name: string;
  relation: FamilyMember['relation'];
  date_of_birth: string | null;
  aliases: string[];
  created_at: Date;
}

@Injectable()
export class LinkingService {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService) {}

  async rebuild(userId: string): Promise<void> {
    await this.database.withTransaction(async (client) => {
      // Every snapshot is taken after the same per-user lock. Older concurrent rebuilds
      // cannot replace links produced from a newer extraction snapshot.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`linking:${userId}`]);
      const result = await client.query<DocumentRow>(`
        SELECT i.id AS item_id, i.user_id, i.source_type, i.status,
               e.member_id, e.fields, e.covered_member_ids
        FROM items i JOIN extractions e ON e.item_id = i.id AND e.user_id = i.user_id
        WHERE i.user_id = $1 AND i.in_scope = true
          AND i.status IN ('done', 'needs_review') AND i.processed_version = i.content_version
        ORDER BY i.id`, [userId]);
      const members = await client.query<MemberRow>(`
        SELECT id, user_id, name, relation, date_of_birth::text, aliases, created_at
        FROM family_members WHERE user_id = $1 ORDER BY id`, [userId]);
      const docs: LinkDocument[] = [];
      for (const row of result.rows) {
        const validated = extractionOutputSchema.safeParse(row.fields);
        if (!validated.success) continue;
        docs.push({
          itemId: row.item_id, userId: row.user_id, memberId: row.member_id,
          sourceType: row.source_type, fields: validated.data,
          coveredMemberIds: row.covered_member_ids, status: row.status,
        });
      }
      const proposed = buildLinks(docs, members.rows.map((row) => ({
        id: row.id, userId: row.user_id, name: row.name, relation: row.relation,
        dateOfBirth: row.date_of_birth, aliases: row.aliases, createdAt: row.created_at.toISOString(),
      })));
      const retained: string[] = [];
      for (const link of proposed) {
        const conflictTarget = link.toMemberId
          ? '(from_item_id, to_member_id, relation) WHERE to_member_id IS NOT NULL'
          : '(from_item_id, to_item_id, relation)';
        const saved = await client.query<{ id: string }>(`
          INSERT INTO links (user_id, from_item_id, to_item_id, to_member_id, relation, score, reason, conflicts)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
          ON CONFLICT ${conflictTarget} DO UPDATE
          SET score = EXCLUDED.score, reason = EXCLUDED.reason, conflicts = EXCLUDED.conflicts
          WHERE links.user_id = EXCLUDED.user_id
          RETURNING id`, [
          userId, link.fromItemId, link.toItemId, link.toMemberId, link.relation,
          link.score, link.reason, JSON.stringify(link.conflicts),
        ]);
        if (saved.rows[0]) retained.push(saved.rows[0].id);
      }
      // Phase 2 has automatic links only. Cascades and tenant-scoped replacement
      // remove obsolete relationships after source changes or user corrections.
      await client.query('DELETE FROM links WHERE user_id = $1 AND NOT (id = ANY($2::uuid[]))', [userId, retained]);
    });
  }
}
