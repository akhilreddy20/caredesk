import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { extractionOutputSchema, normalizeVehicleRegistration, type ExtractionOutput, type FamilyMember, type ItemStatus } from '@caredesk/shared';
import type { QueryResultRow } from 'pg';
import { ZodError } from 'zod';
import { ActionsService } from '../actions/actions.service';
import { DatabaseService } from '../common/database.service';
import { maskSensitiveText } from '../common/privacy';
import { emptyExtraction, redactExtraction } from '../extraction/extraction.service';
import { mergeManualOverrides, RecordStoreService } from '../ingestion/record-store.service';
import { LinkingService } from '../linking/linking.service';
import type { LinkConflict, ProposedLink } from '../linking/linking.rules';
import { buildFamilyOverview, type OverviewDocument } from './coverage';
import { documentFieldsPatchSchema, storedFieldsPatchSchema } from './documents.dto';
import { CorrectionsService } from '../corrections/corrections.service';

interface DocumentRow extends QueryResultRow {
  id: string;
  user_id: string;
  title: string;
  mime_type: string;
  source_type: 'drive' | 'gmail';
  external_link: string;
  status: ItemStatus;
  modified_at: Date | null;
  created_at: Date;
  processed_at: Date | null;
  content_version: string;
  processed_version: string | null;
  correction_version: number;
  in_scope: boolean;
  review_reasons: string[];
  failure_reason: string | null;
  email_sender: string | null;
  extraction_id: string | null;
  member_id: string | null;
  fields: unknown;
  covered_member_ids: string[] | null;
  assignment_score: string | null;
  assignment_reason: string | null;
  manual_overrides: unknown;
  updated_at: Date | null;
}
interface LinkRow extends QueryResultRow {
  id: string;
  from_item_id: string;
  to_item_id: string | null;
  to_member_id: string | null;
  relation: ProposedLink['relation'];
  score: string;
  reason: string;
  conflicts: LinkConflict[];
  related_item_id: string | null;
  related_title: string | null;
  related_link: string | null;
}
interface MemberRow extends QueryResultRow {
  id: string; user_id: string; name: string; relation: FamilyMember['relation'];
  date_of_birth: string | null; aliases: string[]; created_at: Date;
}
const DOCUMENT_COLUMNS = `
  i.id, i.user_id, i.title, i.mime_type, i.source_type, i.external_link, i.status,
  i.modified_at, i.created_at, i.processed_at, i.content_version, i.processed_version,
  i.correction_version, i.in_scope, i.review_reasons, i.failure_reason, i.email_sender,
  e.id AS extraction_id, e.member_id, e.fields, e.covered_member_ids,
  e.assignment_score, e.assignment_reason, e.manual_overrides, e.updated_at`;

/** Internal matching metadata is neither an editable field nor a display value. */
function displayFields(fields: ExtractionOutput): Omit<ExtractionOutput, 'vehicle_match_key'> {
  const { vehicle_match_key: _vehicleIdentity, ...visible } = redactExtraction(fields);
  return visible;
}

@Injectable()
export class DocumentsService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(RecordStoreService) private readonly records: RecordStoreService,
    @Inject(LinkingService) private readonly linking: LinkingService,
    @Inject(ActionsService) private readonly actions: ActionsService,
    @Optional() @Inject(CorrectionsService) private readonly corrections?: CorrectionsService,
  ) {}

  private async ownedDocument(userId: string, itemId: string): Promise<DocumentRow> {
    const result = await this.database.query<DocumentRow>(`
      SELECT ${DOCUMENT_COLUMNS}
      FROM items i LEFT JOIN extractions e ON e.item_id=i.id AND e.user_id=i.user_id
      WHERE i.id=$1 AND i.user_id=$2`, [itemId, userId]);
    const row = result.rows[0];
    if (!row) throw new NotFoundException('Document not found');
    return row;
  }

  async get(userId: string, itemId: string) {
    const row = await this.ownedDocument(userId, itemId);
    const parsed = extractionOutputSchema.safeParse(row.fields);
    const current = row.in_scope && row.processed_version === row.content_version && parsed.success
      && (row.status === 'done' || row.status === 'needs_review');
    const links = current ? await this.database.query<LinkRow>(`
      SELECT l.id,l.from_item_id,l.to_item_id,l.to_member_id,l.relation,l.score,l.reason,l.conflicts,
        target.id AS related_item_id,target.title AS related_title,target.external_link AS related_link
      FROM links l
      LEFT JOIN items target ON target.id=CASE WHEN l.from_item_id=$1 THEN l.to_item_id ELSE l.from_item_id END
        AND target.user_id=$2
      WHERE l.user_id=$2 AND (l.from_item_id=$1 OR l.to_item_id=$1)
        AND (l.to_member_id IS NOT NULL OR (target.in_scope AND target.processed_version=target.content_version))
      ORDER BY l.relation,l.id`, [itemId, userId]) : { rows: [] as LinkRow[] };
    const overrides = storedFieldsPatchSchema.safeParse(row.manual_overrides);
    return {
      id: row.id, contentVersion: row.content_version, correctionVersion: row.correction_version, current,
      item: {
        id: row.id, title: maskSensitiveText(row.title), mimeType: row.mime_type,
        sourceType: row.source_type, externalLink: row.external_link, status: row.status,
        modifiedAt: row.modified_at ? new Date(row.modified_at).toISOString() : null,
        createdAt: new Date(row.created_at).toISOString(),
        processedAt: row.processed_at ? new Date(row.processed_at).toISOString() : null,
        inScope: row.in_scope, reviewReasons: [
          ...row.review_reasons, ...(row.extraction_id && !parsed.success ? ['extraction_validation_failed'] : []),
        ], failureReason: row.failure_reason ? maskSensitiveText(row.failure_reason) : null,
      },
      extraction: parsed.success && row.extraction_id ? {
        id: row.extraction_id, fields: displayFields(parsed.data),
        memberId: row.member_id, coveredMemberIds: row.covered_member_ids ?? [],
        assignmentScore: row.assignment_score === null ? null : Number(row.assignment_score),
        assignmentReason: row.assignment_reason,
        manuallyCorrectedFields: overrides.success ? Object.keys(overrides.data).filter((field) => field !== 'vehicle_match_key').sort() : [],
        updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
      } : null,
      links: links.rows.map((link) => ({
        id: link.id, relation: link.relation, score: Number(link.score), reason: link.reason,
        direction: link.from_item_id === row.id ? 'outgoing' : 'incoming',
        fromItemId: link.from_item_id, toItemId: link.to_item_id, toMemberId: link.to_member_id,
        conflicts: link.conflicts,
        source: link.related_item_id ? {
          itemId: link.related_item_id, title: maskSensitiveText(link.related_title ?? ''), externalLink: link.related_link,
        } : null,
      })),
    };
  }

  async correct(userId: string, itemId: string, input: unknown, expectedVersion?: number) {
    const patch = documentFieldsPatchSchema.safeParse(input);
    if (!patch.success) throw new BadRequestException(patch.error.issues.map((issue) => issue.message));
    const row = await this.ownedDocument(userId, itemId);
    if (expectedVersion !== undefined && expectedVersion !== row.correction_version) {
      throw new ConflictException('The document was corrected elsewhere. Reload it before saving.');
    }
    const base = extractionOutputSchema.safeParse(row.fields);
    const initial = !row.extraction_id || !base.success;
    if (!row.in_scope || !row.content_version || row.status === 'processing' || row.status === 'pending'
      || (!initial && row.processed_version !== row.content_version)) {
      throw new ConflictException('The source changed or is being processed. Sync it and reload before correcting.');
    }
    const { reviewed, learn, ...changes } = patch.data;
    if (Object.hasOwn(changes, 'vehicle_reg')) {
      if (base.success && changes.vehicle_reg === base.data.vehicle_reg) {
        // Forms show the stored suffix. An unchanged value is not a new vehicle
        // correction and must preserve the existing server-owned identity.
        delete changes.vehicle_reg;
      } else if (changes.vehicle_reg !== null && !normalizeVehicleRegistration(changes.vehicle_reg)) {
        throw new BadRequestException('Enter the full Indian registration when changing the vehicle; only its last four characters will be stored.');
      }
    }
    if (initial && (reviewed !== true || changes.doc_type === undefined)) {
      throw new BadRequestException('Choose a document type and confirm manual review before creating its record.');
    }
    const previous = storedFieldsPatchSchema.safeParse(row.manual_overrides);
    // One means explicitly checked by a person here; it is not a model confidence.
    const overrides = { ...(previous.success ? previous.data : {}), ...changes, ...(reviewed ? { confidence: 1 } : {}) };
    // A new registration must never reuse a fingerprint attached to an older
    // manual override. RecordStore computes its new key from the transient value.
    if (Object.hasOwn(changes, 'vehicle_reg')) delete overrides.vehicle_match_key;
    let merged: ExtractionOutput;
    try { merged = mergeManualOverrides(base.success ? base.data : emptyExtraction(), overrides); }
    catch (error) {
      if (error instanceof ZodError) throw new BadRequestException(error.issues.map((issue) => issue.message));
      throw error;
    }
    const validated = extractionOutputSchema.safeParse(redactExtraction(merged));
    if (!validated.success) throw new BadRequestException(validated.error.issues.map((issue) => issue.message));
    // Persist only the redacted version of each override; it survives later source reprocessing.
    const redactedOverrides = Object.fromEntries(Object.keys(overrides).map((key) => [key, validated.data[key as keyof typeof validated.data]]));
    const correctionContext = { userId, itemId, contentVersion: row.content_version, correctionVersion: row.correction_version };
    if (learn?.length && !this.corrections) throw new BadRequestException('Correction-rule learning is unavailable.');
    const learned = this.corrections ? await this.corrections.prepareLearning(correctionContext,
      base.success ? base.data : emptyExtraction(), changes, learn, validated.data.provider, row.email_sender) : [];
    const saved = await this.records.persist({
      userId, itemId, contentVersion: row.content_version, correctionVersion: row.correction_version,
      sourceType: row.source_type, fields: validated.data,
      // Partial corrections do not silently approve an unreadable scan or an
      // ambiguous parse. Structural and assignment reasons are recomputed below.
      reviewReasons: reviewed ? [] : row.review_reasons.filter((reason) =>
        !['low_confidence', 'missing_expiry_date', 'date_order_conflict'].includes(reason)
        && !reason.startsWith('person_') && !reason.startsWith('covered_person_')),
      manualOverrides: redactedOverrides, correction: true,
      ...(learned.length ? { onPersist: (client) => this.corrections!.commitLearning(client, correctionContext, learned) } : {}),
    });
    if (!saved) throw new ConflictException('The source or corrections changed during saving. Reload and try again.');
    await this.linking.rebuild(userId);
    await this.actions.rebuild(userId);
    return this.get(userId, itemId);
  }

  async familyOverview(userId: string, memberId: string) {
    const result = await this.database.query<MemberRow>(`
      SELECT id,user_id,name,relation,date_of_birth::text,aliases,created_at
      FROM family_members WHERE id=$1 AND user_id=$2`, [memberId, userId]);
    const row = result.rows[0];
    if (!row) throw new NotFoundException('Family member not found');
    const member: FamilyMember = {
      id: row.id, userId: row.user_id, name: row.name, relation: row.relation,
      dateOfBirth: row.date_of_birth, aliases: row.aliases, createdAt: new Date(row.created_at).toISOString(),
    };
    const records = await this.database.query<DocumentRow>(`
      SELECT ${DOCUMENT_COLUMNS}
      FROM items i JOIN extractions e ON e.item_id=i.id AND e.user_id=i.user_id
      WHERE i.user_id=$1 AND i.in_scope=true AND (e.member_id=$2 OR $2=ANY(e.covered_member_ids))
      ORDER BY i.id`, [userId, memberId]);
    const docs: OverviewDocument[] = [];
    for (const record of records.rows) {
      const fields = extractionOutputSchema.safeParse(record.fields);
      if (!fields.success) continue;
      docs.push({
        id: record.id, title: maskSensitiveText(record.title), externalLink: record.external_link,
        sourceType: record.source_type, status: record.status, fields: redactExtraction(fields.data),
        memberId: record.member_id, coveredMemberIds: record.covered_member_ids ?? [],
        current: record.processed_version === record.content_version,
      });
    }
    const incomplete = await this.database.query<{ count: number }>(
      `SELECT ((SELECT count(*) FROM items WHERE user_id=$1 AND in_scope AND status IN('pending','processing','failed','needs_review'))
        + (SELECT count(*) FROM sources WHERE user_id=$1 AND (last_inventory_at IS NULL OR sync_error IS NOT NULL)))::int AS count`, [userId]);
    return buildFamilyOverview(member, docs, undefined, Number(incomplete.rows[0]?.count ?? 0) > 0);
  }
}
