import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { extractionOutputSchema, type DraftContext, type ItemStatus, type SourceType } from '@caredesk/shared';
import type { QueryResultRow } from 'pg';
import { DatabaseService } from '../common/database.service';
import type { DocumentsService } from '../documents/documents.service';
import { buildDraftContext, type DraftContextRecord } from './draft-context';

const MAX_CONTEXT_ITEMS = 64;
interface ContextRow extends QueryResultRow {
  id: string; user_id: string; title: string; external_link: string; source_type: SourceType;
  content_version: string; processed_version: string | null; correction_version: number;
  in_scope: boolean; status: ItemStatus; fields: unknown; member_id: string | null;
  covered_member_ids: string[] | null; policy_ids: string[];
  email_sender: string | null; email_excerpt: string | null; total_count: string | number;
}

/** All joins carry ownership checks, including deliberately corrupt historical links. */
const CONTEXT_SQL = `
  WITH root AS (
    SELECT i.id,i.in_scope,i.status,i.content_version,i.processed_version,e.fields
    FROM items i LEFT JOIN extractions e ON e.item_id=i.id AND e.user_id=i.user_id
    WHERE i.user_id=$1 AND i.id=$2
  ), policy_ids AS (
    SELECT r.id FROM root r
    WHERE r.in_scope AND r.processed_version=r.content_version AND r.status IN ('done','needs_review')
      AND r.fields->>'doc_type' IN ('health_insurance','term_insurance','motor_insurance')
    UNION
    SELECT target.id FROM root r
    JOIN links l ON l.user_id=$1 AND l.from_item_id=r.id
      AND ((r.fields->>'doc_type'='renewal_notice' AND l.relation='renewal_notice_for')
        OR (r.fields->>'doc_type'='premium_receipt' AND l.relation='receipt_for')) AND l.score>=0.7
    JOIN items target ON target.id=l.to_item_id AND target.user_id=$1
      AND target.in_scope AND target.processed_version=target.content_version AND target.status IN ('done','needs_review')
    JOIN extractions e ON e.item_id=target.id AND e.user_id=target.user_id
      AND e.fields->>'doc_type' IN ('health_insurance','term_insurance','motor_insurance')
    WHERE r.in_scope AND r.processed_version=r.content_version AND r.status IN ('done','needs_review')
  ), candidate_ids AS (
    SELECT id FROM root UNION SELECT id FROM policy_ids
    UNION
    SELECT candidate.id FROM policy_ids p
    JOIN links l ON l.user_id=$1 AND l.to_item_id=p.id AND l.score>=0.7
    JOIN items candidate ON candidate.id=l.from_item_id AND candidate.user_id=$1
      AND candidate.in_scope AND candidate.processed_version=candidate.content_version AND candidate.status IN ('done','needs_review')
    JOIN extractions e ON e.item_id=candidate.id AND e.user_id=candidate.user_id
      AND ((l.relation='receipt_for' AND e.fields->>'doc_type'='premium_receipt')
        OR (l.relation='renewal_notice_for' AND e.fields->>'doc_type'='renewal_notice'))
  )
  SELECT i.id,i.user_id,i.title,i.external_link,i.source_type,i.content_version,i.processed_version,
    i.correction_version,i.in_scope,i.status,e.fields,e.member_id,e.covered_member_ids,i.email_sender,i.email_excerpt,
    ARRAY(SELECT target.id FROM links l
      JOIN items target ON target.id=l.to_item_id AND target.user_id=$1
        AND target.in_scope AND target.processed_version=target.content_version AND target.status IN ('done','needs_review')
      JOIN extractions policy ON policy.item_id=target.id AND policy.user_id=target.user_id
        AND policy.fields->>'doc_type' IN ('health_insurance','term_insurance','motor_insurance')
      WHERE l.user_id=$1 AND l.from_item_id=i.id AND l.score>=0.7
        AND ((l.relation='receipt_for' AND e.fields->>'doc_type'='premium_receipt')
          OR (l.relation='renewal_notice_for' AND e.fields->>'doc_type'='renewal_notice'))
      ORDER BY target.id) AS policy_ids,
    COUNT(*) OVER() AS total_count
  FROM candidate_ids c JOIN items i ON i.id=c.id AND i.user_id=$1
  LEFT JOIN extractions e ON e.item_id=i.id AND e.user_id=i.user_id
  ORDER BY CASE WHEN i.id=$2 THEN 0 WHEN i.id IN (SELECT id FROM policy_ids) THEN 1 ELSE 2 END,i.id
  LIMIT $3`;

@Injectable()
export class DraftContextService {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService) {}

  async get(userId: string, itemId: string, document: Awaited<ReturnType<DocumentsService['get']>>): Promise<DraftContext> {
    const result = await this.database.query<ContextRow>(CONTEXT_SQL, [userId, itemId, MAX_CONTEXT_ITEMS + 1]);
    const records = result.rows.map((row): DraftContextRecord => {
      const parsed = extractionOutputSchema.safeParse(row.fields);
      return {
        itemId: row.id, userId: row.user_id, title: row.title, externalLink: row.external_link,
        sourceType: row.source_type, contentVersion: row.content_version, correctionVersion: row.correction_version,
        current: row.in_scope && row.content_version === row.processed_version && parsed.success
          && ['done', 'needs_review'].includes(row.status), status: row.status,
        fields: parsed.success ? parsed.data : null, memberId: row.member_id,
        coveredMemberIds: row.covered_member_ids ?? [], policyIds: row.policy_ids,
        emailSender: row.email_sender, emailExcerpt: row.email_excerpt,
      };
    });
    const root = records.find((record) => record.itemId === itemId && record.userId === userId);
    if (!root) throw new NotFoundException('Document not found.');
    if (root.contentVersion !== document.contentVersion || root.correctionVersion !== document.correctionVersion
      || root.current !== document.current || root.status !== document.item.status) {
      throw new ConflictException('The document changed while preparing the draft. Reload it and try again.');
    }
    const truncated = Number(result.rows[0]?.total_count ?? 0) > MAX_CONTEXT_ITEMS;
    return buildDraftContext(userId, itemId, records.slice(0, MAX_CONTEXT_ITEMS), { truncated });
  }
}
