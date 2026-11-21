import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'node:crypto';
import { EXPIRING_DOC_TYPES, extractionOutputSchema, normalizeVehicleRegistration, vehicleDisplayLast4, vehicleMatchIdentity, type ExtractionOutput, type SourceType } from '@caredesk/shared';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../common/database.service';
import { redactSensitiveText, maskSensitiveText } from '../common/privacy';
import { AssignmentService } from '../family/assignment.service';
import { FamilyService } from '../family/family.service';
import { redactExtraction } from '../extraction/extraction.service';

export interface PersistRecordInput {
  userId: string;
  itemId: string;
  contentVersion: string;
  correctionVersion: number;
  fields: ExtractionOutput;
  reviewReasons: string[];
  sourceType: SourceType;
  sourceText?: string;
  manualOverrides?: Partial<ExtractionOutput>;
  correction?: boolean;
  /** Runs only after the current owned record is locked and saved, in the same transaction. */
  onPersist?: (client: PoolClient) => Promise<void>;
  email?: { excerpt: string; sender: string; date: string | null };
}
export interface StoredChunk { content: string; origin: 'source' | 'extraction' | 'correction' }

export function mergeManualOverrides(base: ExtractionOutput, overrides: Partial<ExtractionOutput>): ExtractionOutput {
  const merged = { ...base, ...overrides };
  if (Object.hasOwn(overrides, 'vehicle_reg')) {
    // A suffix-only legacy override must not borrow the identity of a newly
    // parsed, potentially different vehicle. Only its own stored key can survive.
    if (!overrides.vehicle_reg || normalizeVehicleRegistration(overrides.vehicle_reg) || !overrides.vehicle_match_key) {
      delete merged.vehicle_match_key;
    }
  } else {
    // Keys are metadata attached to a vehicle correction, not independent edits.
    if (base.vehicle_match_key !== undefined) merged.vehicle_match_key = base.vehicle_match_key;
    else delete merged.vehicle_match_key;
  }
  let evidence = [...merged.evidence];
  for (const field of Object.keys(overrides) as (keyof ExtractionOutput)[]) {
    if (field === 'evidence' || field === 'processing' || field === 'vehicle_match_key') continue;
    evidence = evidence.filter((entry) => entry.field !== field && !entry.field.startsWith(`${field}.`));
    const value = merged[field];
    if (value !== null) {
      const rendered = typeof value === 'string' ? value : JSON.stringify(value);
      evidence.push({ field, quote: `User correction: ${field}=${rendered}`.slice(0, 500) });
    }
  }
  if (!Object.hasOwn(overrides, 'summary') && Object.keys(overrides).some((key) => !['evidence', 'confidence', 'vehicle_match_key'].includes(key))) {
    merged.summary = `This ${merged.doc_type.replaceAll('_', ' ')} record includes user corrections. Review the linked source for its original wording.`;
  }
  return redactExtraction(extractionOutputSchema.parse({ ...merged, evidence }));
}

export function fieldReviewReasons(fields: ExtractionOutput): string[] {
  const reasons: string[] = [];
  if (fields.confidence < 0.7) reasons.push('low_confidence');
  if (EXPIRING_DOC_TYPES.includes(fields.doc_type) && !fields.expiry_date) reasons.push('missing_expiry_date');
  if (fields.issue_date && fields.expiry_date && fields.issue_date > fields.expiry_date) reasons.push('date_order_conflict');
  if (fields.coverage_start_date && fields.expiry_date && fields.coverage_start_date > fields.expiry_date) reasons.push('date_order_conflict');
  if (fields.doc_type === 'renewal_notice' && !fields.due_date) reasons.push('missing_due_date');
  if (['renewal_notice', 'premium_receipt', 'utility_bill'].includes(fields.doc_type) && !fields.amount) reasons.push('missing_amount');
  if (fields.doc_type === 'premium_receipt' && !fields.issue_date) reasons.push('missing_issue_date');
  if (['rc', 'puc', 'motor_insurance'].includes(fields.doc_type) && !fields.vehicle_reg) reasons.push('missing_vehicle_reg');
  if (fields.vehicle_reg && !vehicleMatchIdentity(fields)) reasons.push('vehicle_identity_needs_review');
  return reasons;
}

/** Full plates are transient. Persist only their display suffix and a scoped HMAC. */
export function protectVehicleForStorage(userId: string, input: ExtractionOutput, overrides: Partial<ExtractionOutput>, key: Buffer): {
  fields: ExtractionOutput; manualOverrides: Partial<ExtractionOutput>;
} {
  if (key.length !== 32) throw new Error('The vehicle identity key must contain exactly 32 bytes');
  const full = normalizeVehicleRegistration(input.vehicle_reg);
  const matchKey = full
    ? createHmac('sha256', key).update('caredesk:vehicle-match:v1\0').update(userId).update('\0').update(full).digest('hex')
    : input.vehicle_reg && input.vehicle_match_key && /^[a-f0-9]{64}$/u.test(input.vehicle_match_key)
      ? input.vehicle_match_key : null;
  const fields = redactExtraction(extractionOutputSchema.parse({ ...input,
    vehicle_reg: vehicleDisplayLast4(input.vehicle_reg), vehicle_match_key: matchKey }));
  // Persist the canonical redacted value of each override, never the caller's
  // original prose or full identifiers. Keep the identity with a vehicle override.
  const manualOverrides: Partial<ExtractionOutput> = Object.fromEntries(Object.keys(overrides)
    .filter((field) => field !== 'processing' && field !== 'vehicle_match_key' && Object.hasOwn(fields, field))
    .map((field) => [field, fields[field as keyof ExtractionOutput]]));
  if (Object.hasOwn(manualOverrides, 'vehicle_reg')) manualOverrides.vehicle_match_key = matchKey;
  return { fields, manualOverrides };
}

/** Bounded, redacted chunks; the source string itself is never persisted. */
export function splitChunks(text: string, origin: StoredChunk['origin'], limit = 24): StoredChunk[] {
  const clean = redactSensitiveText(text).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim();
  const chunks: StoredChunk[] = [];
  let start = 0;
  while (start < clean.length && chunks.length < limit) {
    let end = Math.min(start + 1200, clean.length);
    if (end < clean.length) {
      const boundary = Math.max(clean.lastIndexOf('\n', end), clean.lastIndexOf(' ', end));
      if (boundary > start + 700) end = boundary;
    }
    const content = clean.slice(start, end).trim();
    if (content) chunks.push({ content, origin });
    start = end;
  }
  return chunks;
}

export function structuredText(fields: ExtractionOutput, correction = false): string {
  const lines = [correction ? 'User-corrected record (may differ from the original source).' : 'Extracted document record.',
    `Document type: ${fields.doc_type.replaceAll('_', ' ')}`, `Person: ${fields.person_name ?? 'not stated'}`,
    fields.provider ? `Provider: ${fields.provider}` : '',
    fields.reference_last4 ? `Reference ending: ${fields.reference_last4}` : '',
    fields.amount ? `Amount: ${fields.amount.currency} ${fields.amount.value}` : '',
    ...(['issue_date', 'coverage_start_date', 'expiry_date', 'due_date'] as const).map((field) => fields[field] ? `${field.replaceAll('_', ' ')}: ${fields[field]}` : ''),
    fields.vehicle_reg ? `Vehicle registration ending: ${vehicleDisplayLast4(fields.vehicle_reg)}` : '',
    fields.covered_persons.length ? `Covered persons: ${fields.covered_persons.join(', ')}` : '',
    // Original quotes may mention an old amount in otherwise valid date evidence.
    // Corrected retrieval therefore uses canonical fields only, with provenance.
    ...(!correction ? [fields.summary, ...fields.evidence.map((entry) => `${entry.field}: ${entry.quote}`)] : []),
  ];
  return lines.filter(Boolean).join('\n');
}

@Injectable()
export class RecordStoreService {
  private readonly vehicleIdentityKey: Buffer;
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(FamilyService) private readonly family: FamilyService,
    @Inject(AssignmentService) private readonly assignment: AssignmentService,
    @Inject(ConfigService) config: ConfigService,
  ) {
    this.vehicleIdentityKey = Buffer.from(config.getOrThrow<string>('TOKEN_ENCRYPTION_KEY'), 'base64');
    if (this.vehicleIdentityKey.length !== 32) throw new Error('TOKEN_ENCRYPTION_KEY must contain exactly 32 bytes');
  }

  async persist(input: PersistRecordInput): Promise<boolean> {
    const { fields, manualOverrides: overrides } = protectVehicleForStorage(input.userId,
      extractionOutputSchema.parse(input.fields), input.manualOverrides ?? {}, this.vehicleIdentityKey);
    const members = await this.family.list(input.userId);
    const assignment = this.assignment.assign(fields.person_name, fields.covered_persons, members);
    const reviewReasons = [...new Set([...input.reviewReasons, ...fieldReviewReasons(fields), ...assignment.reviewReasons])];
    const hasCorrections = input.correction || Object.keys(overrides).length > 0;
    const chunks: StoredChunk[] = [];
    // Once corrected, retain only the corrected record in retrieval so source text
    // cannot silently contradict it. The original source remains linked for inspection.
    if (!hasCorrections) {
      const allowedSource = input.sourceType === 'gmail' ? (input.email?.excerpt ?? '').slice(0, 1500) : (input.sourceText ?? '');
      chunks.push(...splitChunks(allowedSource, 'source', input.sourceType === 'gmail' ? 2 : 20));
    }
    chunks.push(...splitChunks(structuredText(fields, Boolean(hasCorrections)), hasCorrections ? 'correction' : 'extraction', 4));

    return this.db.withTransaction(async (client) => {
      const locked = await client.query<{ id: string; has_extraction: boolean }>(
        `SELECT id,EXISTS(SELECT 1 FROM extractions e WHERE e.item_id=items.id AND e.user_id=items.user_id) AS has_extraction
         FROM items WHERE id=$1 AND user_id=$2 AND content_version=$3
          AND correction_version=$4 AND in_scope=true
          AND ($5::boolean OR processed_version IS DISTINCT FROM content_version) FOR UPDATE`,
        [input.itemId, input.userId, input.contentVersion, input.correctionVersion, Boolean(input.correction)],
      );
      if (!locked.rows.length) return false;
      // The member list can be edited concurrently. Recheck assignments with a
      // fresh locked snapshot before writing foreign keys/coverage membership.
      const stillOwned = await client.query<{ id: string }>('SELECT id FROM family_members WHERE user_id=$1 FOR KEY SHARE', [input.userId]);
      const owned = new Set(stillOwned.rows.map((member) => member.id));
      if ((assignment.memberId && !owned.has(assignment.memberId)) || assignment.coveredMemberIds.some((id) => !owned.has(id))) return false;
      await client.query(
        `INSERT INTO extractions(user_id,item_id,member_id,doc_type,fields,confidence,expiry_date,issue_date,due_date,
           amount,currency,provider,reference_last4,summary,evidence,person_name,covered_persons,covered_member_ids,
           vehicle_reg,assignment_score,assignment_reason,manual_overrides)
         VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16,$17,$18,$19,$20,$21,$22::jsonb)
         ON CONFLICT(item_id) DO UPDATE SET
           member_id=EXCLUDED.member_id,doc_type=EXCLUDED.doc_type,fields=EXCLUDED.fields,confidence=EXCLUDED.confidence,
           expiry_date=EXCLUDED.expiry_date,issue_date=EXCLUDED.issue_date,due_date=EXCLUDED.due_date,
           amount=EXCLUDED.amount,currency=EXCLUDED.currency,provider=EXCLUDED.provider,reference_last4=EXCLUDED.reference_last4,
           summary=EXCLUDED.summary,evidence=EXCLUDED.evidence,person_name=EXCLUDED.person_name,
           covered_persons=EXCLUDED.covered_persons,covered_member_ids=EXCLUDED.covered_member_ids,
           vehicle_reg=EXCLUDED.vehicle_reg,assignment_score=EXCLUDED.assignment_score,assignment_reason=EXCLUDED.assignment_reason,
           manual_overrides=EXCLUDED.manual_overrides,updated_at=now()
         WHERE extractions.user_id=EXCLUDED.user_id`,
        [input.userId, input.itemId, assignment.memberId, fields.doc_type, JSON.stringify(fields), fields.confidence,
          fields.expiry_date, fields.issue_date, fields.due_date, fields.amount?.value ?? null, fields.amount?.currency ?? 'INR',
          fields.provider, fields.reference_last4, fields.summary, JSON.stringify(fields.evidence), fields.person_name,
          fields.covered_persons, assignment.coveredMemberIds, fields.vehicle_reg, assignment.score, assignment.reason, JSON.stringify(overrides)],
      );
      await client.query('DELETE FROM chunks WHERE item_id=$1', [input.itemId]);
      for (const [index, chunk] of chunks.entries()) {
        await client.query('INSERT INTO chunks(item_id,content,idx,origin) VALUES($1,$2,$3,$4)',
          [input.itemId, chunk.content, index, chunk.origin]);
      }
      await client.query(
        `UPDATE items SET status=$3,review_reasons=$4,failure_reason=NULL,processed_version=content_version,processed_at=now(),
           correction_version=correction_version+$5,
           email_excerpt=CASE WHEN $6 THEN $7 ELSE email_excerpt END,
           email_sender=CASE WHEN $6 THEN $8 ELSE email_sender END,
           email_date=CASE WHEN $6 THEN $9::timestamptz ELSE email_date END
         WHERE id=$1 AND user_id=$2`,
        // Re-extraction can replace fields even when Google reports the same source
        // version. Advance the ETag after dispatch/persistence, invalidating old
        // forms, drafts and any unused approvals for the previous extracted record.
        [input.itemId, input.userId, reviewReasons.length ? 'needs_review' : 'done', reviewReasons, input.correction || locked.rows[0]!.has_extraction ? 1 : 0,
          Boolean(input.email), input.email ? redactSensitiveText(input.email.excerpt).slice(0, 1500) : null,
          input.email ? maskSensitiveText(input.email.sender) : null, input.email?.date ?? null],
      );
      if (input.onPersist) await input.onPersist(client);
      return true;
    });
  }

  /** Re-evaluate aliases without parsing documents again after family edits. */
  async reassignUser(userId: string): Promise<void> {
    const members = await this.family.list(userId);
    const rows = await this.db.query<{ item_id: string; fields: unknown; review_reasons: string[]; content_version: string; correction_version: number }>(
      `SELECT e.item_id,e.fields,i.review_reasons,i.content_version,i.correction_version
       FROM extractions e JOIN items i ON i.id=e.item_id AND i.user_id=e.user_id
       WHERE e.user_id=$1 AND i.in_scope AND i.processed_version=i.content_version AND i.status IN('done','needs_review')`, [userId]);
    await this.db.withTransaction(async (client: PoolClient) => {
      for (const row of rows.rows) {
        const parsed = extractionOutputSchema.safeParse(row.fields);
        if (!parsed.success) continue;
        const assigned = this.assignment.assign(parsed.data.person_name, parsed.data.covered_persons, members);
        const reasons = [...new Set([...row.review_reasons.filter((reason) => !reason.startsWith('person_') && !reason.startsWith('covered_person_')), ...assigned.reviewReasons])];
        const updated = await client.query(
          `UPDATE items SET review_reasons=$3,status=$4 WHERE id=$1 AND user_id=$2 AND content_version=$5
             AND processed_version=content_version AND correction_version=$6 AND status IN('done','needs_review') RETURNING id`,
          [row.item_id, userId, reasons, reasons.length ? 'needs_review' : 'done', row.content_version, row.correction_version]);
        if (!updated.rowCount) continue;
        await client.query(
          `UPDATE extractions SET member_id=$3,covered_member_ids=$4,assignment_score=$5,assignment_reason=$6,updated_at=now()
           WHERE item_id=$1 AND user_id=$2`, [row.item_id, userId, assigned.memberId, assigned.coveredMemberIds, assigned.score, assigned.reason]);
      }
    });
  }
}
