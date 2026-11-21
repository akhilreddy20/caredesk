import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { extractionOutputSchema, type ActionItem, type FamilyMember, type Language, type Relation } from '@caredesk/shared';
import type { PoolClient, QueryResultRow } from 'pg';
import { z } from 'zod';
import { DatabaseService } from '../common/database.service';
import { JsonLlmService } from '../extraction/json-llm.service';
import type { LinkDocument, ProposedLink } from '../linking/linking.rules';
import { generateActions, indianToday, type ActionCandidate } from './action-rules';
import { actionFingerprint, translateAction, type ActionTranslation } from './action-translations';
import type { ActionsQuery, UpdateActionBody } from './actions.dto';

interface MemberRow extends QueryResultRow {
  id: string; user_id: string; name: string; relation: Relation; date_of_birth: string | null;
  aliases: string[]; created_at: Date | string;
}
interface DocumentRow extends QueryResultRow {
  item_id: string; user_id: string; member_id: string | null; source_type: 'drive' | 'gmail';
  fields: unknown; covered_member_ids: string[]; status: string;
}
interface LinkRow extends QueryResultRow {
  from_item_id: string; to_item_id: string | null; to_member_id: string | null;
  relation: ProposedLink['relation']; score: string | number; reason: string; conflicts: unknown;
}
interface ActionRow extends QueryResultRow {
  id: string; user_id: string; member_id: string | null; kind: ActionItem['kind']; severity: ActionItem['severity'];
  title: string; detail: string; title_en: string | null; detail_en: string | null;
  title_hi: string | null; detail_hi: string | null; suggested_next_step: string; suggested_next_step_hi: string;
  due_date: string | null; evidence_item_ids: string[]; status: ActionItem['status'];
  handled_at: Date | string | null; snoozed_until: Date | string | null; resolved_at: Date | string | null;
  dedupe_key: string; translation_fingerprint: string | null; translation_status: 'pending' | 'generated';
  updated_at: Date | string;
}
export interface ActionView extends ActionItem {
  suggestedNextStep: string;
  translations: { en: { title: string; detail: string; suggestedNextStep: string }; hi: { title: string; detail: string; suggestedNextStep: string } };
  translationStatus: 'pending' | 'generated';
  snoozedUntil: string | null;
  resolvedAt: string | null;
  updatedAt: string;
}
interface Snapshot {
  members: FamilyMember[];
  documents: LinkDocument[];
  links: ProposedLink[];
  pending: number;
  fingerprint: string;
}
const conflictSchema = z.array(z.object({
  kind: z.enum(['expiry_date', 'amount']), itemIds: z.array(z.string().uuid()).min(2),
  detail: z.string(), left: z.union([z.string(), z.number().finite()]), right: z.union([z.string(), z.number().finite()]),
}).strict());
const COLUMNS = `id,user_id,member_id,kind,severity,title,detail,title_en,detail_en,title_hi,detail_hi,
  suggested_next_step,suggested_next_step_hi,due_date::text AS due_date,evidence_item_ids,status,
  handled_at,snoozed_until,resolved_at,dedupe_key,translation_fingerprint,translation_status,updated_at`;
const iso = (value: string | Date | null) => value ? new Date(value).toISOString() : null;

@Injectable()
export class ActionsService {
  private readonly rebuilding = new Map<string, Promise<void>>();

  constructor(@Inject(DatabaseService) private readonly db: DatabaseService, @Inject(JsonLlmService) private readonly llm: JsonLlmService) {}

  /** The sync worker and the daily schedule both call the same idempotent rules. */
  async rebuild(userId: string, today = indianToday()): Promise<void> {
    const previous = this.rebuilding.get(userId) ?? Promise.resolve();
    const running = previous.catch(() => undefined).then(() => this.rebuildSnapshot(userId, today));
    this.rebuilding.set(userId, running);
    try { await running; }
    finally { if (this.rebuilding.get(userId) === running) this.rebuilding.delete(userId); }
  }

  private async lock(client: PoolClient, userId: string): Promise<void> {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`actions:${userId}`]);
  }

  private async snapshot(client: PoolClient, userId: string): Promise<Snapshot> {
    const family = await client.query<MemberRow>(
      'SELECT id,user_id,name,relation,date_of_birth::text,aliases,created_at FROM family_members WHERE user_id=$1 ORDER BY id', [userId],
    );
    const records = await client.query<DocumentRow>(
      `SELECT e.item_id,e.user_id,e.member_id,i.source_type,e.fields,e.covered_member_ids,i.status
       FROM extractions e JOIN items i ON i.id=e.item_id AND i.user_id=e.user_id
       WHERE e.user_id=$1 AND i.in_scope AND i.status IN('done','needs_review') AND i.processed_version=i.content_version ORDER BY e.item_id`, [userId],
    );
    const storedLinks = await client.query<LinkRow>(
      `SELECT from_item_id,to_item_id,to_member_id,relation,score,reason,conflicts
       FROM links WHERE user_id=$1 ORDER BY from_item_id,to_item_id,to_member_id,relation`, [userId],
    );
    const pendingResult = await client.query<{ count: number }>(
      `SELECT ((SELECT count(*) FROM items WHERE user_id=$1 AND in_scope AND status IN('pending','processing'))
        + (SELECT count(*) FROM sources WHERE user_id=$1 AND (last_inventory_at IS NULL OR sync_error IS NOT NULL)))::int AS count`, [userId],
    );
    const members: FamilyMember[] = family.rows.map((row) => ({
      id: row.id, userId: row.user_id, name: row.name, relation: row.relation, dateOfBirth: row.date_of_birth,
      aliases: row.aliases, createdAt: new Date(row.created_at).toISOString(),
    }));
    const documents: LinkDocument[] = records.rows.flatMap((row) => {
      const parsed = extractionOutputSchema.safeParse(row.fields);
      return parsed.success ? [{
        itemId: row.item_id, userId: row.user_id, memberId: row.member_id, sourceType: row.source_type,
        fields: parsed.data, coveredMemberIds: row.covered_member_ids, status: row.status,
      }] : [];
    });
    const itemIds = new Set(documents.map((document) => document.itemId));
    const links: ProposedLink[] = storedLinks.rows.filter((row) => itemIds.has(row.from_item_id) && (!row.to_item_id || itemIds.has(row.to_item_id))).map((row) => {
      const parsed = conflictSchema.safeParse(row.conflicts);
      return {
        fromItemId: row.from_item_id, toItemId: row.to_item_id, toMemberId: row.to_member_id,
        relation: row.relation, score: Number(row.score), reason: row.reason, conflicts: parsed.success ? parsed.data : [],
      };
    });
    const pending = Number(pendingResult.rows[0]?.count ?? 0);
    const data = { members, documents, links, pending };
    return { ...data, fingerprint: createHash('sha256').update(JSON.stringify(data)).digest('hex') };
  }

  private cached(candidate: ActionCandidate, row: ActionRow | undefined): ActionTranslation | null {
    if (!row || row.translation_status !== 'generated' || row.translation_fingerprint !== actionFingerprint(candidate)
      || !row.title_en || !row.detail_en || !row.title_hi || !row.detail_hi || !row.suggested_next_step || !row.suggested_next_step_hi) return null;
    return {
      en: { title: row.title_en, detail: row.detail_en, suggestedNextStep: row.suggested_next_step },
      hi: { title: row.title_hi, detail: row.detail_hi, suggestedNextStep: row.suggested_next_step_hi },
      fingerprint: row.translation_fingerprint, status: 'generated',
    };
  }

  private async rebuildSnapshot(userId: string, today: string): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const read = await this.db.withTransaction(async (client) => {
        await this.lock(client, userId);
        const snapshot = await this.snapshot(client, userId);
        const existing = await client.query<ActionRow>(`SELECT ${COLUMNS} FROM action_items WHERE user_id=$1`, [userId]);
        return { snapshot, existing: new Map(existing.rows.map((row) => [row.dedupe_key, row])) };
      });
      const candidates = generateActions({ userId, ...read.snapshot, today, deferGaps: read.snapshot.pending > 0 });
      const translated: Array<{ candidate: ActionCandidate; translation: ActionTranslation }> = [];
      // Keep network work outside transactions. The second snapshot rejects a
      // stale result if ingestion, corrections or family edits finished meanwhile.
      for (let offset = 0; offset < candidates.length; offset += 3) {
        const batch = await Promise.all(candidates.slice(offset, offset + 3).map(async (candidate) => ({
          candidate, translation: this.cached(candidate, read.existing.get(candidate.dedupeKey)) ?? await translateAction(candidate, this.llm),
        })));
        translated.push(...batch);
      }
      const committed = await this.db.withTransaction(async (client) => {
        await this.lock(client, userId);
        const current = await this.snapshot(client, userId);
        if (current.fingerprint !== read.snapshot.fingerprint) return false;
        for (const entry of translated) await this.upsert(client, entry.candidate, entry.translation);
        await client.query(
          `UPDATE action_items SET status='open',snoozed_until=NULL,handled_at=NULL,updated_at=now()
           WHERE user_id=$1 AND status='snoozed' AND snoozed_until<=now() AND resolved_at IS NULL`, [userId],
        );
        // An incomplete sync must neither invent gaps nor resolve existing alerts.
        if (current.pending === 0) {
          await client.query(
            `UPDATE action_items SET resolved_at=now(),updated_at=now()
             WHERE user_id=$1 AND resolved_at IS NULL AND NOT(dedupe_key=ANY($2::text[]))`,
            [userId, candidates.map((candidate) => candidate.dedupeKey)],
          );
        }
        return true;
      });
      if (committed) return;
    }
    // Another worker will rebuild after its write; no stale snapshot is persisted.
  }

  private async upsert(client: PoolClient, candidate: ActionCandidate, translation: ActionTranslation): Promise<void> {
    await client.query(
      `INSERT INTO action_items(user_id,member_id,kind,severity,title,detail,due_date,evidence_item_ids,dedupe_key,
         title_en,detail_en,title_hi,detail_hi,suggested_next_step,suggested_next_step_hi,translation_fingerprint,translation_status)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$5,$6,$10,$11,$12,$13,$14,$15)
       ON CONFLICT(dedupe_key) DO UPDATE SET
         member_id=excluded.member_id,kind=excluded.kind,severity=excluded.severity,title=excluded.title,detail=excluded.detail,
         due_date=excluded.due_date,evidence_item_ids=excluded.evidence_item_ids,title_en=excluded.title_en,detail_en=excluded.detail_en,
         title_hi=excluded.title_hi,detail_hi=excluded.detail_hi,suggested_next_step=excluded.suggested_next_step,
         suggested_next_step_hi=excluded.suggested_next_step_hi,translation_fingerprint=excluded.translation_fingerprint,
         translation_status=excluded.translation_status,
         status=CASE WHEN action_items.resolved_at IS NOT NULL OR (action_items.status='snoozed' AND action_items.snoozed_until<=now()) THEN 'open' ELSE action_items.status END,
         handled_at=CASE WHEN action_items.resolved_at IS NOT NULL THEN NULL ELSE action_items.handled_at END,
         snoozed_until=CASE WHEN action_items.resolved_at IS NOT NULL OR action_items.snoozed_until<=now() THEN NULL ELSE action_items.snoozed_until END,
         resolved_at=NULL,updated_at=now()
       WHERE action_items.user_id=excluded.user_id`,
      [candidate.userId, candidate.memberId, candidate.kind, candidate.severity, translation.en.title, translation.en.detail,
        candidate.dueDate, candidate.evidenceItemIds, candidate.dedupeKey, translation.hi.title, translation.hi.detail,
        translation.en.suggestedNextStep, translation.hi.suggestedNextStep, translation.fingerprint, translation.status],
    );
  }

  private toPublic(row: ActionRow, language: Language): ActionView {
    const en = { title: row.title_en ?? row.title, detail: row.detail_en ?? row.detail, suggestedNextStep: row.suggested_next_step };
    const hi = { title: row.title_hi ?? en.title, detail: row.detail_hi ?? en.detail, suggestedNextStep: row.suggested_next_step_hi || en.suggestedNextStep };
    return {
      id: row.id, userId: row.user_id, memberId: row.member_id, kind: row.kind, severity: row.severity,
      ...(language === 'hi' ? hi : en), translations: { en, hi }, translationStatus: row.translation_status,
      dueDate: row.due_date, evidenceItemIds: row.evidence_item_ids, status: row.status, handledAt: iso(row.handled_at),
      snoozedUntil: iso(row.snoozed_until), resolvedAt: iso(row.resolved_at), dedupeKey: row.dedupe_key, updatedAt: iso(row.updated_at)!,
    };
  }

  async list(userId: string, query: ActionsQuery = {}): Promise<{ actions: ActionView[]; total: number; page: number; pageSize: number }> {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 25;
    // A page load also wakes an expired snooze, even before the daily job runs.
    await this.db.query(
      `UPDATE action_items SET status='open',snoozed_until=NULL,handled_at=NULL,updated_at=now()
       WHERE user_id=$1 AND status='snoozed' AND snoozed_until<=now() AND resolved_at IS NULL`, [userId],
    );
    const values: unknown[] = [userId, query.status ?? 'open'];
    const filters = ['user_id=$1', 'status=$2', 'resolved_at IS NULL'];
    for (const [column, value] of [['member_id', query.memberId], ['kind', query.kind], ['severity', query.severity]] as const) {
      if (value) { values.push(value); filters.push(`${column}=$${values.length}`); }
    }
    const where = filters.join(' AND ');
    const count = await this.db.query<{ count: number }>(`SELECT count(*)::int AS count FROM action_items WHERE ${where}`, values);
    const result = await this.db.query<ActionRow>(
      `SELECT ${COLUMNS} FROM action_items WHERE ${where}
       ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'warn' THEN 1 ELSE 2 END,due_date ASC NULLS LAST,id
       LIMIT $${values.length + 1} OFFSET $${values.length + 2}`, [...values, pageSize, (page - 1) * pageSize],
    );
    return { actions: result.rows.map((row) => this.toPublic(row, query.language ?? 'en')), total: Number(count.rows[0]?.count ?? 0), page, pageSize };
  }

  async update(userId: string, id: string, body: UpdateActionBody, language: Language = 'en'): Promise<ActionView> {
    if (!['handled', 'snoozed'].includes(body.status)) throw new BadRequestException('Choose handled or snoozed.');
    if (body.status === 'handled' && body.snoozedUntil !== undefined) throw new BadRequestException('A handled action cannot have a snooze date.');
    let snoozedUntil: string | null = null;
    if (body.status === 'snoozed') {
      const now = Date.now();
      const requested = body.snoozedUntil ? Date.parse(body.snoozedUntil) : now + 7 * 86_400_000;
      if ((body.snoozedUntil && !/T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(body.snoozedUntil))
        || !Number.isFinite(requested) || requested <= now || requested > now + 30 * 86_400_000) {
        throw new BadRequestException('Snooze until a future date and time, with a timezone, within thirty days.');
      }
      snoozedUntil = new Date(requested).toISOString();
    }
    const result = await this.db.query<ActionRow>(
      `UPDATE action_items SET status=$3,handled_at=CASE WHEN $3='handled' THEN now() ELSE NULL END,
         snoozed_until=$4,updated_at=now() WHERE user_id=$1 AND id=$2 AND resolved_at IS NULL RETURNING ${COLUMNS}`,
      [userId, id, body.status, snoozedUntil],
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundException('Action not found');
    return this.toPublic(row, language);
  }
}
