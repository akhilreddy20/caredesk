import { BadRequestException, Body, Controller, Get, Headers, Inject, Param, ParseUUIDPipe, Patch, Res } from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser } from '../common/current-user.decorator';
import type { AuthenticatedUser } from '../common/types';
import { correctionPrecondition } from './documents.dto';
import { DocumentsService } from './documents.service';

@Controller('documents')
export class DocumentsController {
  constructor(@Inject(DocumentsService) private readonly documents: DocumentsService) {}

  @Get(':id')
  async get(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) response: Response) {
    const document = await this.documents.get(user.id, id);
    response.setHeader('ETag', `"${document.correctionVersion}"`);
    return document;
  }

  @Patch(':id/fields')
  async correct(
    @CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown, @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    let version: number | undefined;
    try { version = correctionPrecondition(ifMatch); }
    catch { throw new BadRequestException('If-Match must contain the quoted correctionVersion from GET /documents/:id.'); }
    const document = await this.documents.correct(user.id, id, body, version);
    response.setHeader('ETag', `"${document.correctionVersion}"`);
    return document;
  }
}

@Controller('family')
export class FamilyOverviewController {
  constructor(@Inject(DocumentsService) private readonly documents: DocumentsService) {}

  @Get(':id/overview')
  overview(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.documents.familyOverview(user.id, id);
  }
}
