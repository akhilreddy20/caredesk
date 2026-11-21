import {
  BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  aiApprovalSchema, privacySettingsPatchSchema, type AiAuditEntry, type AiAuditResponse, type AiPurpose,
  type DocumentAiStatus, type ExternalAiApproval, type ExtractionMode, type PrivacySettings,
} from '@caredesk/shared';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../common/database.service';
import type { AiDispatchMetadata, AiDocumentContext } from './privacy.types';

interface SettingsRow { local_only: boolean; allow_external_ai: boolean; sender_allowlist: string[] }
interface ItemRow { id: string; content_version: string; correction_version: number; in_scope: boolean; status: DocumentAiStatus['status'] }
interface ApprovalRow {
  id: string; item_id: string; purpose: AiPurpose; content_version: string; correction_version: number;
  created_at: Date | string; expires_at: Date | string; consumed_at: Date | string | null; revoked_at: Date | string | null;
}
const timestamp = (value: Date | string | null): string | null => value ? new Date(value).toISOString() : null;
const approvalView = (row: ApprovalRow): ExternalAiApproval => ({
  id: row.id, itemId: row.item_id, purpose: row.purpose, contentVersion: row.content_version,
  correctionVersion: row.correction_version, createdAt: timestamp(row.created_at)!, expiresAt: timestamp(row.expires_at)!,
  consumedAt: timestamp(row.consumed_at), revokedAt: timestamp(row.revoked_at),
});

@Injectable()
export class PrivacyService {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService, @Inject(ConfigService) private readonly config: ConfigService) {}

  private forceLocalOnly(): boolean { return this.config.get<boolean>('LOCAL_ONLY_MODE', false) === true; }
  private mode(): ExtractionMode { return this.config.get<ExtractionMode>('EXTRACTION_MODE', 'rules'); }
  private providerConfigured(): boolean {
    return Boolean(this.config.get<string>('EXTERNAL_AI_API_KEY')?.trim() && this.config.get<string>('EXTERNAL_AI_MODEL')?.trim());
  }
  private location(key: 'DATABASE_URL' | 'REDIS_URL'): 'loopback' | 'remote' {
    try { return ['localhost', '127.0.0.1', '[::1]', '::1'].includes(new URL(this.config.getOrThrow<string>(key)).hostname) ? 'loopback' : 'remote'; }
    catch { return 'remote'; }
  }
  private assertPolicy(settings: SettingsRow, purpose?: AiPurpose): void {
    if (this.forceLocalOnly() || settings.local_only || !settings.allow_external_ai) {
      throw new ForbiddenException('External AI is blocked. Local-only mode must be off and external AI explicitly enabled.');
    }
    if (purpose === 'extraction' && this.mode() !== 'hybrid') throw new ForbiddenException('External extraction is available only in hybrid mode.');
    if (!this.providerConfigured()) throw new ForbiddenException('An external provider is not configured on this server.');
  }

  async getSettings(userId: string): Promise<PrivacySettings> {
    const result = await this.db.query<SettingsRow>('SELECT local_only,allow_external_ai,sender_allowlist FROM users WHERE id=$1', [userId]);
    const settings = result.rows[0];
    if (!settings) throw new UnauthorizedException('Your session has ended.');
    const globalLocalOnly = this.forceLocalOnly();
    const configured = this.providerConfigured();
    const effective = !globalLocalOnly && !settings.local_only && settings.allow_external_ai && configured;
    const databaseLocation = this.location('DATABASE_URL');
    const redisLocation = this.location('REDIS_URL');
    const mode = this.mode();
    return {
      extractionMode: mode, localOnly: settings.local_only, allowExternalAi: settings.allow_external_ai,
      globalLocalOnly, externalAiEffective: effective, externalConfigured: configured, externalProviderConfigured: configured,
      externalProvider: configured ? 'anthropic' : null, externalModel: configured ? this.config.get<string>('EXTERNAL_AI_MODEL')! : null,
      hybridThreshold: this.config.get<number>('HYBRID_CONFIDENCE_THRESHOLD', 0.7), senderAllowlist: settings.sender_allowlist,
      databaseLocation, redisLocation, storageMode: databaseLocation === 'loopback' && redisLocation === 'loopback' ? 'local' : 'remote',
      localModelEndpoint: this.config.get<string>('LOCAL_MODEL_URL', 'http://127.0.0.1:11434'),
      ocrEnabled: this.config.get<boolean>('OCR_ENABLED', true),
      disclosures: {
        stored: [
          'Account email, Google identity, encrypted refresh token, language, privacy choices, and sender allow-list.',
          'Family names, aliases and dates of birth; source settings, Google IDs/links, titles and processing metadata.',
          'Extracted fields, last-four sensitive references, evidence snippets, short search chunks, corrections, links and action decisions.',
          'Email sender, subject and date plus a redacted excerpt of at most 1,500 characters.',
          'One-time approval metadata and audit hashes, byte counts, provider, purpose and dispatch times; no audit text.',
        ],
        notStored: [
          'Original document files, full email bodies, or model embeddings.',
          'Redaction mappings and external AI request/response bodies; mappings live only in request memory.',
          'Draft bodies are returned for review and are not saved or sent as email/messages by CareDesk.',
        ],
        outbound: [
          'Google receives OAuth requests, selected folder/message IDs and Gmail search queries. Source access remains read-only.',
          databaseLocation === 'remote' ? 'The configured database is remote and receives the stored records listed above.' : 'Database records go to the PostgreSQL service on this server’s loopback interface.',
          redisLocation === 'remote' ? 'The configured Redis service is remote and receives account/item/revision job IDs.' : 'Queue account/item/revision IDs go to Redis on this server’s loopback interface.',
          mode === 'local' ? 'Local extraction sends document text to the configured loopback model endpoint on this server. That model server must have cloud features disabled.' : 'Rules and OCR execute on this server.',
          effective ? 'External AI can receive redacted text only after a separate one-time approval for the current document revision and purpose. Redaction reduces identifiers; it is not a guarantee of anonymization.' : 'External AI document and draft transfers are blocked. No document content is sent to external AI by default.',
        ],
      },
    };
  }

  async updateSettings(userId: string, input: unknown): Promise<PrivacySettings> {
    const parsed = privacySettingsPatchSchema.safeParse(input);
    if (!parsed.success) throw new BadRequestException('Invalid privacy settings. Use booleans and exact sender domains.');
    const patch = parsed.data;
    await this.db.withTransaction(async (client) => {
      const selected = await client.query<SettingsRow>('SELECT local_only,allow_external_ai,sender_allowlist FROM users WHERE id=$1 FOR UPDATE', [userId]);
      const previous = selected.rows[0];
      if (!previous) throw new UnauthorizedException('Your session has ended.');
      const localOnly = patch.localOnly ?? previous.local_only;
      let external = patch.allowExternalAi ?? previous.allow_external_ai;
      if (patch.localOnly === true) external = false;
      if (external && (localOnly || this.forceLocalOnly())) throw new BadRequestException('Local-only mode blocks external AI.');
      await client.query('UPDATE users SET local_only=$2,allow_external_ai=$3,sender_allowlist=$4 WHERE id=$1',
        [userId, localOnly, external, patch.senderAllowlist ?? previous.sender_allowlist]);
    });
    return this.getSettings(userId);
  }

  async getKnownNames(userId: string): Promise<string[]> {
    const result = await this.db.query<{ name: string; aliases: string[] }>('SELECT name,aliases FROM family_members WHERE user_id=$1', [userId]);
    return [...new Set(result.rows.flatMap((row) => [row.name, ...row.aliases]))];
  }

  async getSenderAllowlist(userId: string): Promise<string[]> {
    const result = await this.db.query<{ sender_allowlist: string[] }>('SELECT sender_allowlist FROM users WHERE id=$1', [userId]);
    if (!result.rows[0]) throw new UnauthorizedException('Your session has ended.');
    return result.rows[0].sender_allowlist;
  }

  async documentStatus(userId: string, itemId: string): Promise<DocumentAiStatus> {
    const item = (await this.db.query<ItemRow>('SELECT id,content_version,correction_version,in_scope,status FROM items WHERE id=$1 AND user_id=$2', [itemId, userId])).rows[0];
    if (!item) throw new NotFoundException('Document not found.');
    const approvals = await this.db.query<ApprovalRow>('SELECT * FROM external_ai_approvals WHERE user_id=$1 AND item_id=$2 ORDER BY created_at DESC,id DESC LIMIT 20', [userId, itemId]);
    return { itemId, contentVersion: item.content_version, correctionVersion: item.correction_version, inScope: item.in_scope,
      status: item.status, approvals: approvals.rows.map(approvalView) };
  }

  async createApproval(userId: string, input: unknown): Promise<ExternalAiApproval> {
    const parsed = aiApprovalSchema.safeParse(input);
    if (!parsed.success) throw new BadRequestException('Approval requires a document, purpose and current source/correction versions.');
    const requested = parsed.data;
    return this.db.withTransaction(async (client) => {
      const settings = await this.lockSettings(client, userId);
      this.assertPolicy(settings, requested.purpose);
      const item = await this.lockItem(client, { userId, ...requested });
      if (['pending', 'processing'].includes(item.status)) throw new ConflictException('Wait for document processing to finish before approving external AI.');
      await client.query('UPDATE external_ai_approvals SET revoked_at=now() WHERE user_id=$1 AND item_id=$2 AND purpose=$3 AND consumed_at IS NULL AND revoked_at IS NULL',
        [userId, requested.itemId, requested.purpose]);
      const result = await client.query<ApprovalRow>(`INSERT INTO external_ai_approvals(user_id,item_id,purpose,content_version,correction_version)
        VALUES($1,$2,$3,$4,$5) RETURNING *`, [userId, requested.itemId, requested.purpose, requested.contentVersion, requested.correctionVersion]);
      return approvalView(result.rows[0]!);
    });
  }

  async revokeApproval(userId: string, approvalId: string): Promise<void> {
    // Lock order matches dispatch and settings changes, so a revoke cannot pass an admitted send.
    await this.db.withTransaction(async (client) => {
      await this.lockSettings(client, userId);
      const result = await client.query('UPDATE external_ai_approvals SET revoked_at=COALESCE(revoked_at,now()) WHERE id=$1 AND user_id=$2 RETURNING id', [approvalId, userId]);
      if (!result.rowCount) throw new NotFoundException('Approval not found.');
    });
  }

  async getAudit(userId: string): Promise<AiAuditResponse> {
    const result = await this.db.query<{
      id: string; item_id: string; purpose: AiPurpose; provider: string; model: string; redacted_text_sha256: string;
      redacted_text_bytes: number; status: AiAuditEntry['status']; created_at: Date; sent_at: Date | null; completed_at: Date | null;
    }>('SELECT id,item_id,purpose,provider,model,redacted_text_sha256,redacted_text_bytes,status,created_at,sent_at,completed_at FROM audit_log WHERE user_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100', [userId]);
    return { entries: result.rows.map((row) => ({ id: row.id, itemId: row.item_id, purpose: row.purpose,
      provider: row.provider, model: row.model, payloadSha256: row.redacted_text_sha256, payloadBytes: row.redacted_text_bytes,
      status: row.status, createdAt: timestamp(row.created_at)!, sentAt: timestamp(row.sent_at), completedAt: timestamp(row.completed_at) })) };
  }

  private async lockSettings(client: PoolClient, userId: string): Promise<SettingsRow> {
    const result = await client.query<SettingsRow>('SELECT local_only,allow_external_ai,sender_allowlist FROM users WHERE id=$1 FOR UPDATE', [userId]);
    if (!result.rows[0]) throw new ForbiddenException('External AI permission is unavailable.');
    return result.rows[0];
  }
  private async lockItem(client: PoolClient, context: AiDocumentContext): Promise<ItemRow> {
    const result = await client.query<ItemRow>('SELECT id,content_version,correction_version,in_scope,status FROM items WHERE id=$1 AND user_id=$2 FOR UPDATE', [context.itemId, context.userId]);
    const item = result.rows[0];
    if (!item) throw new NotFoundException('Document not found.');
    if (!item.in_scope || item.content_version !== context.contentVersion || item.correction_version !== context.correctionVersion) {
      throw new ConflictException('The document or its corrections changed. Review the current revision before approval.');
    }
    return item;
  }

  /** Reserve one send and commit its audit record before any network call is allowed. */
  async reserveDispatch(context: AiDocumentContext, metadata: AiDispatchMetadata): Promise<string> {
    return this.db.withTransaction(async (client) => {
      this.assertPolicy(await this.lockSettings(client, context.userId), metadata.purpose);
      await this.lockItem(client, context);
      const approval = await client.query<{ id: string }>(`UPDATE external_ai_approvals SET consumed_at=now()
        WHERE user_id=$1 AND item_id=$2 AND purpose=$3 AND content_version=$4 AND correction_version=$5
        AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at>now() RETURNING id`,
      [context.userId, context.itemId, metadata.purpose, context.contentVersion, context.correctionVersion]);
      const id = approval.rows[0]?.id;
      if (!id) throw new ForbiddenException('A fresh one-time approval is required for this document revision and purpose.');
      const audit = await client.query<{ id: string }>(`INSERT INTO audit_log(user_id,item_id,approval_id,purpose,provider,model,redacted_text_sha256,redacted_text_bytes,status)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'prepared') RETURNING id`,
      [context.userId, context.itemId, id, metadata.purpose, metadata.provider, metadata.model, metadata.payloadSha256, metadata.payloadBytes]);
      return audit.rows[0]!.id;
    });
  }

  /** Recheck consent under the same locks immediately before starting the request. */
  async startDispatch<T>(context: AiDocumentContext, purpose: AiPurpose, auditId: string, send: () => Promise<T>): Promise<Promise<T>[]> {
    let requestStarted = false;
    try {
      return await this.db.withTransaction(async (client) => {
        this.assertPolicy(await this.lockSettings(client, context.userId), purpose);
        await this.lockItem(client, context);
        const allowed = await client.query<{ id: string }>(`SELECT a.id FROM audit_log a JOIN external_ai_approvals p ON p.id=a.approval_id AND p.user_id=a.user_id
          WHERE a.id=$1 AND a.user_id=$2 AND a.item_id=$3 AND a.purpose=$4 AND a.status='prepared'
          AND p.revoked_at IS NULL AND p.consumed_at IS NOT NULL AND p.expires_at>now() FOR UPDATE OF a`,
        [auditId, context.userId, context.itemId, purpose]);
        if (!allowed.rows.length) throw new ForbiddenException('The external AI approval was revoked or already dispatched.');
        await client.query("UPDATE audit_log SET status='dispatching',sent_at=now() WHERE id=$1 AND user_id=$2", [auditId, context.userId]);
        // Start the promise while locks still exclude opt-out, revocation and source edits.
        // Wrap it in an array so the transaction does not await a remote response.
        requestStarted = true;
        const request = send();
        // A fast network rejection must not be an unhandled rejection while COMMIT finishes.
        void request.catch(() => undefined);
        return [request];
      });
    } catch (error) {
      await this.finishDispatch(context.userId, auditId, requestStarted ? 'failed' : 'blocked', requestStarted ? 'request_failed' : 'consent_changed');
      throw error;
    }
  }

  async finishDispatch(userId: string, auditId: string, status: 'succeeded' | 'failed' | 'blocked', code?: 'consent_changed' | 'request_failed' | 'invalid_response'): Promise<void> {
    await this.db.query('UPDATE audit_log SET status=$3,completed_at=now(),failure_code=$4 WHERE id=$1 AND user_id=$2', [auditId, userId, status, code ?? null]);
  }
}
