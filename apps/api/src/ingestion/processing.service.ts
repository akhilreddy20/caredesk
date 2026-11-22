import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { extractionOutputSchema, type ExtractionOutput, type SourceType } from '@caredesk/shared';
import { DatabaseService } from '../common/database.service';
import type { ProcessingJob } from '../common/queue.service';
import { redactSensitiveText } from '../common/privacy';
import { DriveService } from '../drive/drive.service';
import { GmailService } from '../gmail/gmail.service';
import { ExtractionService } from '../extraction/extraction.service';
import { LinkingService } from '../linking/linking.service';
import { ActionsService } from '../actions/actions.service';
import { readDriveContent, textLocations } from './content-reader';
import { mergeManualOverrides, RecordStoreService } from './record-store.service';
import { PrivacyService } from '../privacy/privacy.service';
import { TriageService } from '../triage/triage.service';
import { CorrectionsService } from '../corrections/corrections.service';

interface WorkItem {
  id: string; source_type: SourceType; external_id: string; mime_type: string; title: string;
  content_version: string; processed_version: string | null; correction_version: number;
  manual_overrides: Partial<ExtractionOutput> | null; review_reasons: string[];
}
export interface ProcessingResult { itemId: string; outcome: 'processed' | 'already_processed' | 'skipped' }

@Injectable()
export class ProcessingService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(DriveService) private readonly drive: DriveService,
    @Inject(GmailService) private readonly gmail: GmailService,
    @Inject(ExtractionService) private readonly extraction: ExtractionService,
    @Inject(RecordStoreService) private readonly records: RecordStoreService,
    @Inject(LinkingService) private readonly linking: LinkingService,
    @Inject(ActionsService) private readonly actions: ActionsService,
    @Inject(PrivacyService) private readonly privacy: PrivacyService,
    @Inject(TriageService) private readonly triage: TriageService,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(CorrectionsService) private readonly corrections: CorrectionsService,
  ) {}

  async processItem(job: ProcessingJob, terminalAttempt = false): Promise<ProcessingResult> {
    const selected = await this.db.query<WorkItem>(
      `SELECT i.id,i.source_type,i.external_id,i.mime_type,i.title,i.content_version,i.processed_version,
        i.correction_version,i.review_reasons,e.manual_overrides
       FROM items i LEFT JOIN extractions e ON e.item_id=i.id AND e.user_id=i.user_id
       WHERE i.id=$1 AND i.user_id=$2 AND i.content_version=$3 AND i.in_scope`, [job.itemId, job.userId, job.version]);
    const item = selected.rows[0];
    if (!item) return { itemId: job.itemId, outcome: 'skipped' };
    let stage = 'fetch';
    try {
      if (item.processed_version === item.content_version) {
        await this.db.query("UPDATE items SET status=CASE WHEN cardinality(review_reasons)>0 THEN 'needs_review' ELSE 'done' END,failure_reason=NULL WHERE id=$1 AND user_id=$2 AND content_version=$3 AND correction_version=$4",
          [item.id, job.userId, job.version, item.correction_version]);
        stage = 'link';
        await this.linking.rebuild(job.userId);
        await this.actions.rebuild(job.userId);
        return { itemId: item.id, outcome: 'already_processed' };
      }
      const claimed = await this.db.query("UPDATE items SET status='processing',failure_reason=NULL WHERE id=$1 AND user_id=$2 AND content_version=$3 AND correction_version=$4 AND in_scope RETURNING id",
        [item.id, job.userId, job.version, item.correction_version]);
      if (!claimed.rowCount) return { itemId: item.id, outcome: 'skipped' };
      let sourceText = '';
      let email: { excerpt: string; sender: string; date: string | null } | undefined;
      let readWarnings: string[] = [];
      const context = { userId: job.userId, itemId: item.id, contentVersion: job.version, correctionVersion: item.correction_version };
      const knownNames = await this.privacy.getKnownNames(job.userId);
      const learnedRules = await this.corrections.forExtraction(job.userId);
      let extracted: Awaited<ReturnType<ExtractionService['extract']>>;
      if (item.source_type === 'gmail') {
        const message = await this.gmail.fetchMessageText(job.userId, item.external_id, job.version);
        sourceText = message.text;
        email = { excerpt: redactSensitiveText(message.text).slice(0, 1500), sender: message.sender, date: message.date };
        const triage = await this.triage.classify(job.userId, { sourceType: 'gmail', title: message.subject || item.title,
          sender: message.sender, mimeType: 'message/rfc822',
          contentHash: createHash('sha256').update(message.text, 'utf8').digest('hex') });
        readWarnings.push(...triage.reviewReasons);
        stage = 'extract';
        const text = `Subject: ${message.subject || item.title}\nFrom: ${message.sender}\nDate: ${message.date ?? 'not stated'}\n\n${message.text}`;
        extracted = await this.extraction.extract({ kind: 'text', sourceType: 'gmail', title: item.title,
          mimeType: 'message/rfc822', context, knownNames, learnedRules, sender: message.sender, text, locations: textLocations(text) });
        // Custom learned identifier labels are masked by the extractor too.
        email.excerpt = (extracted.sourceText ?? redactSensitiveText(sourceText)).slice(0, 1500);
        // Full text remains local to this stack frame. RecordStore accepts only the
        // excerpt for Gmail, even if a future caller accidentally passes sourceText.
      } else {
        // OCR is entirely local. Bytes exist only while reading this job and are
        // never included in an external AI request, queue payload, or database.
        const bytes = ['image/jpeg', 'image/png'].includes(item.mime_type) && !this.config.get<boolean>('OCR_ENABLED', true)
          ? Buffer.alloc(0) : await this.drive.downloadFile(job.userId, item.external_id, job.version);
        stage = 'read';
        const triage = await this.triage.classify(job.userId, { sourceType: 'drive', title: item.title,
          filename: item.title, mimeType: item.mime_type,
          ...(bytes.length ? { contentHash: createHash('sha256').update(bytes).digest('hex') } : {}) });
        const read = await readDriveContent(bytes, item.mime_type, item.title);
        sourceText = read.sourceText;
        readWarnings = [...read.reviewReasons, ...triage.reviewReasons];
        stage = 'extract';
        extracted = await this.extraction.extract({ ...read.input, context, knownNames, learnedRules });
        if (extracted.sourceText !== undefined) sourceText = extracted.sourceText;
      }
      // Human confirmation applies to the extraction that was reviewed, not to
      // new output from a different mode or retry. Keep explicit field corrections
      // while requiring a fresh confirmation for automatically replaced records.
      const { confidence: _previousHumanConfidence, ...overrides } = item.manual_overrides ?? {};
      const previousManualReview = Object.keys(item.manual_overrides ?? {}).length > 0;
      const fields = mergeManualOverrides(extractionOutputSchema.parse(extracted.data), overrides);
      stage = 'store';
      const saved = await this.records.persist({
        userId: job.userId, itemId: item.id, contentVersion: job.version, correctionVersion: item.correction_version,
        fields, reviewReasons: [...extracted.reviewReasons.filter((reason) => !['low_confidence', 'missing_expiry_date', 'date_order_conflict'].includes(reason)), ...readWarnings,
          ...(Object.keys(overrides).length > 0 && item.processed_version !== null && item.processed_version !== item.content_version
            ? ['source_changed_after_manual_review'] : []),
          ...(previousManualReview ? ['manual_review_needs_reconfirmation'] : []),
          ...item.review_reasons.filter((reason) => ['source_changed_after_manual_review', 'manual_review_needs_reconfirmation'].includes(reason))], sourceType: item.source_type,
        sourceText: item.source_type === 'drive' ? sourceText : undefined, manualOverrides: overrides, ...(email ? { email } : {}),
        onPersist: (client) => this.corrections.recordApplications(client, context, extracted.data.processing?.appliedRuleIds ?? []),
      });
      if (!saved) {
        // An edited source is handled by its new job. A same-source user correction
        // already contains newer facts; neither case may be overwritten by this job.
        const current = await this.db.query<{ processed: boolean }>('SELECT processed_version=content_version AS processed FROM items WHERE id=$1 AND user_id=$2 AND content_version=$3',
          [item.id, job.userId, job.version]);
        if (!current.rows.length || current.rows[0]?.processed) return { itemId: item.id, outcome: 'skipped' };
        throw new Error('The record changed while it was being processed.');
      }
      stage = 'link';
      await this.linking.rebuild(job.userId);
      await this.actions.rebuild(job.userId);
      return { itemId: item.id, outcome: 'processed' };
    } catch (error) {
      const reasons: Record<string, string> = {
        fetch: 'The source could not be fetched. Check the Google connection and file access, then retry sync.',
        read: 'Document text could not be read. Check the file format or export the document as an unlocked PDF.',
        extract: 'Document parsing failed. Open the original source and enter or review its fields manually.',
        store: 'The record or its search excerpts could not be saved. Check the database, then retry sync.',
        link: 'The extracted record was saved, but follow-up linking or action generation failed. Retry sync.',
      };
      const reason = reasons[stage] ?? 'Document processing failed. Retry sync.';
      await this.db.query(`UPDATE items SET status=$4,failure_reason=$5 WHERE id=$1 AND user_id=$2
        AND content_version=$3 AND correction_version=$6 AND in_scope
        AND ($7::boolean OR processed_version IS DISTINCT FROM content_version)`,
        [item.id, job.userId, job.version, terminalAttempt ? 'failed' : 'pending', reason, item.correction_version, stage === 'link']);
      if (terminalAttempt) {
        await this.linking.rebuild(job.userId).catch(() => undefined);
        await this.actions.rebuild(job.userId).catch(() => undefined);
      }
      throw new Error(reason);
    }
  }

  /** BullMQ can exhaust stalled-job recovery without re-entering the processor. */
  async reconcileTerminalFailure(job: ProcessingJob): Promise<void> {
    await this.db.query(
      `UPDATE items SET status='failed',failure_reason='The worker stopped before processing completed. Retry sync.'
       WHERE id=$1 AND user_id=$2 AND content_version=$3 AND in_scope
         AND status IN('pending','processing') AND processed_version IS DISTINCT FROM content_version`,
      [job.itemId, job.userId, job.version]);
    await this.linking.rebuild(job.userId);
    await this.actions.rebuild(job.userId);
  }
}
