import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { LEARNABLE_FIELDS, learningHintSchema, type CorrectionLearningHint, type CorrectionRule,
  type CorrectionRuleAudit, type ExtractionOutput, type LearnedFieldRule, type LearnableField } from '@caredesk/shared';
import type { PoolClient, QueryResultRow } from 'pg';
import { DatabaseService } from '../common/database.service';
import { learnRuleFromCorrection, normalizeRuleLabel, type LearnedRuleDraft, type SourceLine } from './rule-engine';

interface RuleRow extends QueryResultRow {
  id: string; user_id: string; scope_type: 'provider' | 'sender'; scope_key: string;
  field: LearnableField; label: string; source_page: number | null; source_line: number | null;
  support_count: number; created_at: Date | string; updated_at: Date | string;
}
interface AuditRow extends QueryResultRow {
  id: string; rule_id: string | null; item_id: string | null; event: CorrectionRuleAudit['event'];
  field: LearnableField; scope_type: 'provider' | 'sender'; scope_key: string; label: string; created_at: Date | string;
}
export interface CorrectionContext {
  userId: string; itemId: string; contentVersion: string; correctionVersion: number;
}
const serialize = (row: RuleRow): CorrectionRule => ({
  id: row.id, userId: row.user_id, scopeType: row.scope_type, scopeKey: row.scope_key, field: row.field,
  label: row.label, page: row.source_page, line: row.source_line, supportCount: Number(row.support_count),
  createdAt: new Date(row.created_at).toISOString(), updatedAt: new Date(row.updated_at).toISOString(),
});

@Injectable()
export class CorrectionsService {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  async list(userId: string): Promise<{ rules: CorrectionRule[] }> {
    const rows = await this.db.query<RuleRow>('SELECT * FROM correction_rules WHERE user_id=$1 ORDER BY updated_at DESC,id LIMIT 1000', [userId]);
    return { rules: rows.rows.map(serialize) };
  }

  /** Tenant filtering happens before rules enter the in-memory extractor. */
  async forExtraction(userId: string): Promise<LearnedFieldRule[]> {
    return (await this.list(userId)).rules;
  }

  async audit(userId: string): Promise<{ entries: CorrectionRuleAudit[] }> {
    const result = await this.db.query<AuditRow>(
      'SELECT id,rule_id,item_id,event,field,scope_type,scope_key,label,created_at FROM correction_rule_audit WHERE user_id=$1 ORDER BY created_at DESC,id DESC LIMIT 200', [userId]);
    return { entries: result.rows.map((row) => ({ id: row.id, ruleId: row.rule_id, itemId: row.item_id, event: row.event,
      field: row.field, scopeType: row.scope_type, scopeKey: row.scope_key, label: row.label, createdAt: new Date(row.created_at).toISOString() })) };
  }

  async delete(userId: string, ruleId: string): Promise<void> {
    await this.db.withTransaction(async (client) => {
      const result = await client.query<RuleRow>('SELECT * FROM correction_rules WHERE id=$1 AND user_id=$2 FOR UPDATE', [ruleId, userId]);
      const rule = result.rows[0];
      if (!rule) throw new NotFoundException('Correction rule not found');
      await client.query(`INSERT INTO correction_rule_audit(user_id,rule_id,origin_rule_id,event,field,scope_type,scope_key,label)
        VALUES($1,$2,$2,'deleted',$3,$4,$5,$6)`, [userId, ruleId, rule.field, rule.scope_type, rule.scope_key, rule.label]);
      await client.query('DELETE FROM correction_rules WHERE id=$1 AND user_id=$2', [ruleId, userId]);
    });
  }

  /** Read only bounded existing snippets; do not fetch or retain an original file. */
  async prepareLearning(context: CorrectionContext, previous: ExtractionOutput, changes: Partial<ExtractionOutput>,
    hints: CorrectionLearningHint[] | undefined, provider: string | null, sender: string | null): Promise<LearnedRuleDraft[]> {
    const changedFields = LEARNABLE_FIELDS.filter((field) => Object.hasOwn(changes, field) && changes[field] != null);
    if (!changedFields.length && !hints?.length) return [];
    if (hints?.some((hint) => !changedFields.includes(hint.field))) {
      throw new BadRequestException('A learned label must accompany a non-empty correction to the same field.');
    }
    const chunks = await this.db.query<{ content: string }>(`SELECT c.content FROM chunks c
      JOIN items i ON i.id=c.item_id WHERE i.id=$1 AND i.user_id=$2 AND i.content_version=$3
      AND i.correction_version=$4 AND c.origin='source' ORDER BY c.idx`,
    [context.itemId, context.userId, context.contentVersion, context.correctionVersion]);
    const sourceEvidence = previous.evidence.filter((entry) => !entry.quote.startsWith('User correction:'));
    const text = [...chunks.rows.map((row) => row.content), ...sourceEvidence.map((entry) => entry.quote)].join('\n');
    const locations: SourceLine[] = sourceEvidence.filter((entry) => entry.line != null).map((entry) => ({
      page: entry.page ?? null, line: entry.line!, text: entry.quote,
    }));
    const proposals: { hint: CorrectionLearningHint; explicit: boolean }[] = (hints ?? []).map((hint) => ({ hint, explicit: true }));
    for (const field of changedFields) {
      if (hints?.some((hint) => hint.field === field)) continue;
      for (const evidence of sourceEvidence.filter((entry) => entry.field === field)) {
        // Only a literal labelled original quote can create an automatic rule.
        const label = /^([^:：=\n]{2,80})\s*[:：=]/u.exec(evidence.quote)?.[1]?.trim();
        const parsed = learningHintSchema.safeParse({ field, label });
        if (parsed.success) proposals.push({ hint: parsed.data, explicit: false });
      }
    }
    const learned: LearnedRuleDraft[] = [];
    for (const { hint, explicit } of proposals) {
      // Use positions only when the exact labelled source was retained with
      // coordinates. Otherwise learn its verified literal label, not a guess.
      const hasLocatedLabel = locations.some((entry) => normalizeRuleLabel(entry.text).startsWith(normalizeRuleLabel(hint.label)));
      // Check the complete retained source first; a short located quote must not
      // hide a conflicting second occurrence elsewhere in those source chunks.
      let draft = learnRuleFromCorrection({ text, hint: { field: hint.field, label: hint.label },
        correctedValue: changes[hint.field], provider, sender });
      if (draft && hasLocatedLabel) {
        const located = learnRuleFromCorrection({ text, hint, correctedValue: changes[hint.field], provider, sender, locations });
        if (located) draft = located;
        else if (hint.page != null || hint.line != null) draft = null;
      } else if (hint.page != null || hint.line != null) draft = null;
      if (!draft && explicit) throw new BadRequestException('The selected label does not uniquely support the corrected value in retained source evidence. Use a source label without its value.');
      if (draft && !learned.some((entry) => entry.field === draft.field && normalizeRuleLabel(entry.label) === normalizeRuleLabel(draft.label))) learned.push(draft);
    }
    return learned;
  }

  /** Called inside RecordStore's checked transaction; all-or-nothing with correction. */
  async commitLearning(client: PoolClient, context: CorrectionContext, drafts: readonly LearnedRuleDraft[]): Promise<void> {
    const ordered = [...drafts].sort((a, b) => [a.scopeType, a.scopeKey, a.field, normalizeRuleLabel(a.label)].join(':')
      .localeCompare([b.scopeType, b.scopeKey, b.field, normalizeRuleLabel(b.label)].join(':')));
    for (const draft of ordered) {
      const result = await client.query<RuleRow>(`INSERT INTO correction_rules(user_id,scope_type,scope_key,field,label,normalized_label,source_page,source_line)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)
        ON CONFLICT(user_id,scope_type,scope_key,field,normalized_label) DO UPDATE SET label=correction_rules.label
        RETURNING *`, [context.userId, draft.scopeType, draft.scopeKey, draft.field, draft.label,
        normalizeRuleLabel(draft.label), draft.page, draft.line]);
      const rule = result.rows[0]!;
      const observation = await client.query(`INSERT INTO correction_rule_audit(user_id,rule_id,origin_rule_id,item_id,event,source_version,correction_version,field,scope_type,scope_key,label)
        VALUES($1,$2,$2,$3,$4,$5,$6,$7,$8,$9,$10)
        ON CONFLICT(origin_rule_id,item_id,source_version) WHERE event IN('created','reinforced') DO NOTHING RETURNING id`,
      [context.userId, rule.id, context.itemId, rule.support_count === 0 ? 'created' : 'reinforced', context.contentVersion,
        context.correctionVersion, draft.field, draft.scopeType, draft.scopeKey, draft.label]);
      if (observation.rowCount) await client.query('UPDATE correction_rules SET support_count=LEAST(support_count+1,1000000),updated_at=now() WHERE id=$1 AND user_id=$2', [rule.id, context.userId]);
    }
  }

  /** Called by ingestion inside the record transaction, not for rejected/old jobs. */
  async recordApplications(client: PoolClient, context: CorrectionContext, ruleIds: readonly string[]): Promise<void> {
    for (const ruleId of [...new Set(ruleIds)].sort()) {
      const current = await client.query('SELECT id FROM correction_rules WHERE id=$1 AND user_id=$2 AND support_count>0 FOR KEY SHARE', [ruleId, context.userId]);
      if (!current.rows.length) throw new ConflictException('A correction rule changed during processing. Retry with the current local rules.');
      await client.query(`INSERT INTO correction_rule_audit(user_id,rule_id,origin_rule_id,item_id,event,source_version,correction_version,field,scope_type,scope_key,label)
        SELECT user_id,id,id,$3,'applied',$4,$5,field,scope_type,scope_key,label FROM correction_rules
        WHERE id=$1 AND user_id=$2 AND support_count>0
        ON CONFLICT(origin_rule_id,item_id,source_version,correction_version) WHERE event='applied' DO NOTHING`,
      [ruleId, context.userId, context.itemId, context.contentVersion, context.correctionVersion]);
    }
  }
}
