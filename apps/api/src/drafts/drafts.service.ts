import { BadGatewayException, BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { DocumentsService } from '../documents/documents.service';
import { emptyExtraction } from '../extraction/extraction.service';
import { PrivacyService } from '../privacy/privacy.service';
import { RedactorService } from '../privacy/redactor.service';
import { ExternalAiGateway } from '../privacy/external-ai.gateway';
import { approvedWordingVariants } from '../common/wording';
import { DRAFT_KINDS, renderDraft, unchangedLiteralFacts } from './draft-templates';

const draftQuerySchema = z.object({ kind: z.enum(DRAFT_KINDS).default('checklist'), language: z.enum(['en', 'hi']).default('en') }).strict();
const polishSchema = draftQuerySchema.extend({ contentVersion: z.string().min(1).max(1024), correctionVersion: z.number().int().nonnegative() });

@Injectable()
export class DraftsService {
  constructor(
    @Inject(DocumentsService) private readonly documents: DocumentsService,
    @Inject(PrivacyService) private readonly privacy: PrivacyService,
    @Inject(RedactorService) private readonly redactor: RedactorService,
    @Inject(ExternalAiGateway) private readonly gateway: ExternalAiGateway,
  ) {}

  async get(userId: string, itemId: string, query: unknown) {
    const parsed = draftQuerySchema.safeParse(query);
    if (!parsed.success) throw new BadRequestException('Choose a supported draft kind and en or hi language.');
    const document = await this.documents.get(userId, itemId);
    const template = renderDraft(document.extraction?.fields ?? emptyExtraction(), parsed.data.kind, parsed.data.language);
    const { protectedValues: _privateSlots, ...publicTemplate } = template;
    return { ...publicTemplate, generation: 'template' as const, sourceItemIds: [itemId],
      reviewRequired: !document.current || document.item.status !== 'done' || template.missingFields.length > 0,
      contentVersion: document.contentVersion, correctionVersion: document.correctionVersion };
  }

  async polish(userId: string, itemId: string, body: unknown) {
    const parsed = polishSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Provide draft kind, language, and current document versions.');
    const input = parsed.data;
    const document = await this.documents.get(userId, itemId);
    if (!document.current || document.item.status !== 'done' || !document.extraction
      || document.contentVersion !== input.contentVersion || document.correctionVersion !== input.correctionVersion) {
      throw new ConflictException('Review the current document before requesting wording polish.');
    }
    const template = renderDraft(document.extraction.fields, input.kind, input.language);
    const redacted = this.redactor.redact(template.text, {
      names: await this.privacy.getKnownNames(userId), protectedValues: template.protectedValues,
    });
    const result = await this.gateway.polish({ userId, itemId, contentVersion: input.contentVersion,
      correctionVersion: input.correctionVersion }, redacted, input.language);
    if (!result.text.trim() || result.text.length > 8000
      || !this.redactor.preservesPlaceholders(result.text, redacted)
      || !unchangedLiteralFacts(redacted.text, result.text)
      || !approvedWordingVariants(redacted.text, input.language).includes(result.text.trim())) {
      throw new BadGatewayException('The wording changed protected facts. Use the original template or approve a new attempt.');
    }
    const restored = this.redactor.restore(result.text, redacted);
    if (typeof restored !== 'string' || !unchangedLiteralFacts(template.text, restored)) {
      throw new BadGatewayException('The wording could not be restored safely. Use the original template.');
    }
    // A remote response must not be shown as current after a concurrent correction.
    const latest = await this.privacy.documentStatus(userId, itemId);
    if (!latest.inScope || latest.contentVersion !== input.contentVersion || latest.correctionVersion !== input.correctionVersion) {
      throw new ConflictException('The document changed during polishing. Reload it and use the current template.');
    }
    const { protectedValues: _privateSlots, ...publicTemplate } = template;
    return { ...publicTemplate, text: restored, generation: 'polished' as const, sourceItemIds: [itemId],
      reviewRequired: true, contentVersion: input.contentVersion, correctionVersion: input.correctionVersion };
  }
}
