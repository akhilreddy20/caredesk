import { BadRequestException, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { DRAFT_KINDS, type DocumentDraft } from '@caredesk/shared';
import { z } from 'zod';
import { DocumentsService } from '../documents/documents.service';
import { LOCAL_ONLY_MESSAGE } from '../privacy/privacy.service';
import { DraftContextService } from './draft-context.service';
import { getDraftTemplateCatalog, listDraftLanguages, renderDraft } from './draft-templates';

const draftQuerySchema = z.object({
  kind: z.enum(DRAFT_KINDS).default('checklist'),
  language: z.string().regex(/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/).max(35).default('en'),
}).strict();

@Injectable()
export class DraftsService {
  constructor(
    @Inject(DocumentsService) private readonly documents: DocumentsService,
    @Inject(DraftContextService) private readonly contexts: DraftContextService,
  ) {}

  languages() { return { languages: listDraftLanguages() }; }

  async get(userId: string, itemId: string, query: unknown): Promise<DocumentDraft> {
    const parsed = draftQuerySchema.safeParse(query);
    if (!parsed.success || !getDraftTemplateCatalog().has(parsed.data.language)) {
      throw new BadRequestException('Choose a supported draft kind and an available template language.');
    }
    const document = await this.documents.get(userId, itemId);
    const context = await this.contexts.get(userId, itemId, document);
    const template = renderDraft(context, parsed.data.kind, parsed.data.language);
    const { protectedValues: _privateSlots, ...publicTemplate } = template;
    // The fingerprint changes for linked corrections, source revisions, selected
    // facts and template wording. It does not authorize sending or approval.
    const contextVersion = createHash('sha256').update(JSON.stringify({
      context, kind: template.kind, language: template.language, templateVersion: template.templateVersion,
    })).digest('hex');
    return { ...publicTemplate, generation: 'template', sources: context.sources,
      sourceItemIds: context.sources.map((source) => source.itemId), fieldSources: context.fieldSources,
      reviewRequired: !document.current || document.item.status !== 'done' || template.missingFields.length > 0
        || context.warnings.length > 0 || context.sources.some((source) => !source.current || source.needsReview),
      contentVersion: document.contentVersion, correctionVersion: document.correctionVersion, contextVersion };
  }

  /** Retained URL for older clients; there is no model or network implementation. */
  async polish(_userId: string, _itemId: string, _body: unknown): Promise<never> {
    throw new ForbiddenException(LOCAL_ONLY_MESSAGE);
  }
}
