import { BadRequestException, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { DocumentsService } from '../documents/documents.service';
import { emptyExtraction } from '../extraction/extraction.service';
import { LOCAL_ONLY_MESSAGE } from '../privacy/privacy.service';
import { DRAFT_KINDS, renderDraft } from './draft-templates';

const draftQuerySchema = z.object({ kind: z.enum(DRAFT_KINDS).default('checklist'), language: z.enum(['en', 'hi']).default('en') }).strict();

@Injectable()
export class DraftsService {
  constructor(@Inject(DocumentsService) private readonly documents: DocumentsService) {}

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

  /** Retained URL for older clients; there is no model or network implementation. */
  async polish(_userId: string, _itemId: string, _body: unknown): Promise<never> {
    throw new ForbiddenException(LOCAL_ONLY_MESSAGE);
  }
}
