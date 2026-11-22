import { BadRequestException, ForbiddenException, Inject, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { privacySettingsPatchSchema, type AiAuditEntry, type AiAuditResponse, type AiPurpose,
  type DocumentAiStatus, type ExternalAiApproval, type PrivacySettings } from '@caredesk/shared';
import { DatabaseService } from '../common/database.service';
import { databaseTarget, redisTarget } from '../../../../scripts/storage-policy.cjs';

interface SettingsRow { sender_allowlist: string[] }
interface ItemRow { id: string; content_version: string; correction_version: number; in_scope: boolean; status: DocumentAiStatus['status'] }
const timestamp = (value: Date | string | null): string | null => value ? new Date(value).toISOString() : null;
export const LOCAL_ONLY_MESSAGE = 'Language-model processing and external AI are unavailable in CareDesk.';

/** Legacy response fields remain stable, but no account or configuration can enable AI. */
@Injectable()
export class PrivacyService {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService, @Inject(ConfigService) private readonly config: ConfigService) {}

  private location(key: 'DATABASE_URL' | 'REDIS_URL'): 'loopback' | 'remote' {
    try { return ['localhost', '127.0.0.1', '[::1]', '::1'].includes(new URL(this.config.getOrThrow<string>(key)).hostname) ? 'loopback' : 'remote'; }
    catch { return 'remote'; }
  }

  async getSettings(userId: string): Promise<PrivacySettings> {
    const row = (await this.db.query<SettingsRow>('SELECT sender_allowlist FROM users WHERE id=$1', [userId])).rows[0];
    if (!row) throw new UnauthorizedException('Your session has ended.');
    const databaseLocation = this.location('DATABASE_URL');
    const redisLocation = this.location('REDIS_URL');
    const databaseProvider = databaseTarget(this.config.getOrThrow<string>('DATABASE_URL'),
      this.config.get<'verify-full' | 'disable'>('DATABASE_SSL_MODE', 'verify-full')).location;
    const redisUsesTls = redisTarget(this.config.getOrThrow<string>('REDIS_URL')).tls;
    const databaseName = databaseProvider === 'rds' ? 'Amazon RDS PostgreSQL' : 'Supabase PostgreSQL';
    return {
      extractionMode: 'rules', localOnly: true, allowExternalAi: false, globalLocalOnly: true,
      externalAiEffective: false, externalConfigured: false, externalProviderConfigured: false,
      externalProvider: null, externalModel: null, hybridThreshold: 0.7, localModelEndpoint: '',
      senderAllowlist: row.sender_allowlist, databaseLocation, redisLocation,
      // Location retains its existing socket enum. A non-loopback Docker
      // service still stores records on this deployment's application host.
      storageMode: ['loopback', 'private-docker'].includes(databaseProvider) ? 'local' : 'remote',
      ocrEnabled: this.config.get<boolean>('OCR_ENABLED', true),
      disclosures: {
        stored: [
          'Account email, Google identity, encrypted refresh token, language and sender allow-list.',
          'Family names, aliases and dates of birth; source settings, Google IDs/links, masked titles and processing metadata.',
          'Extracted fields, last-four sensitive references, positioned evidence snippets, short search chunks, corrections, links and action decisions.',
          'Vehicle registrations retain only their last four characters and a per-account keyed matching fingerprint; full registrations are used only in processing memory.',
          'A bounded in-memory triage cache holds account-scoped hashes and rule decisions for up to five minutes; it contains no document bodies and is cleared for the account on deletion.',
          'Email sender, subject and date plus an identifier-masked excerpt of at most 1,500 characters.',
          'Provider/sender-scoped correction rules containing labels and positions, plus creation, application and deletion audit metadata; rules do not store corrected personal values.',
          'Historical approval/audit metadata from older releases remains until account deletion. It cannot authorize processing in this release.',
        ],
        notStored: [
          'Original document files, full email bodies, model embeddings, or language-model request/response bodies.',
          'OCR images and full acquired text exist only in bounded processing memory.',
          'Draft bodies are returned for review and are not saved or sent as messages by CareDesk.',
        ],
        outbound: [
          'Google receives read-only OAuth requests, selected folder/message IDs and Gmail search queries. Google returns selected source content.',
          databaseProvider === 'private-docker'
            ? 'Stored records go over verified TLS to private PostgreSQL on the CareDesk app server’s Docker network. This is server storage, not storage on your device.'
            : databaseLocation === 'remote'
            ? `Stored account and family data, extracted records, short excerpts, learned rules and audit history are sent over verified TLS to the configured ${databaseName} database.`
            : 'Stored records go to PostgreSQL on the app server’s loopback interface. This is server storage, not storage on your device.',
          redisLocation === 'remote'
            ? `Queue account/item/revision IDs and job state go ${redisUsesTls ? 'over verified TLS ' : ''}to private Redis on this deployment’s Docker network. Original files and full email bodies are not queued.`
            : 'Queue account/item/revision IDs and job state go to Redis on the app server’s loopback interface. Original files and full email bodies are not queued.',
          'Your browser receives the account, family and document records needed for CareDesk pages, plus any template drafts you request.',
          'OCR, classification, field extraction, linking, actions and template rendering run on the CareDesk app server. No language model or external AI service receives content.',
        ],
      },
    };
  }

  async updateSettings(userId: string, input: unknown): Promise<PrivacySettings> {
    const parsed = privacySettingsPatchSchema.safeParse(input);
    if (!parsed.success) throw new BadRequestException('Invalid privacy settings. Use exact sender domains.');
    const patch = parsed.data;
    if (patch.localOnly === false || patch.allowExternalAi === true) throw new ForbiddenException(LOCAL_ONLY_MESSAGE);
    const result = await this.db.query(
      'UPDATE users SET local_only=true,allow_external_ai=false,sender_allowlist=COALESCE($2::text[],sender_allowlist) WHERE id=$1 RETURNING id',
      [userId, patch.senderAllowlist ?? null]);
    if (!result.rowCount) throw new UnauthorizedException('Your session has ended.');
    return this.getSettings(userId);
  }

  async getKnownNames(userId: string): Promise<string[]> {
    const result = await this.db.query<{ name: string; aliases: string[] }>('SELECT name,aliases FROM family_members WHERE user_id=$1', [userId]);
    return [...new Set(result.rows.flatMap((row) => [row.name, ...row.aliases]))];
  }

  async getSenderAllowlist(userId: string): Promise<string[]> {
    const row = (await this.db.query<SettingsRow>('SELECT sender_allowlist FROM users WHERE id=$1', [userId])).rows[0];
    if (!row) throw new UnauthorizedException('Your session has ended.');
    return row.sender_allowlist;
  }

  async documentStatus(userId: string, itemId: string): Promise<DocumentAiStatus> {
    const item = (await this.db.query<ItemRow>('SELECT id,content_version,correction_version,in_scope,status FROM items WHERE id=$1 AND user_id=$2', [itemId, userId])).rows[0];
    if (!item) throw new NotFoundException('Document not found.');
    // No legacy approval is active or reusable, even before the upgrade migration runs.
    return { itemId, contentVersion: item.content_version, correctionVersion: item.correction_version,
      inScope: item.in_scope, status: item.status, approvals: [] };
  }

  async createApproval(_userId: string, _input: unknown): Promise<ExternalAiApproval> {
    throw new ForbiddenException(LOCAL_ONLY_MESSAGE);
  }

  async revokeApproval(userId: string, approvalId: string): Promise<void> {
    const result = await this.db.query('UPDATE external_ai_approvals SET revoked_at=COALESCE(revoked_at,now()) WHERE id=$1 AND user_id=$2 RETURNING id', [approvalId, userId]);
    if (!result.rowCount) throw new NotFoundException('Approval not found.');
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
}
