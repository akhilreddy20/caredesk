import { Body, Controller, Get, Inject, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { CurrentUser } from '../common/current-user.decorator';
import type { AuthenticatedUser } from '../common/types';
import { DraftsService } from './drafts.service';

@Controller('documents')
export class DraftsController {
  constructor(@Inject(DraftsService) private readonly drafts: DraftsService) {}
  @Get('drafts/languages')
  languages() { return this.drafts.languages(); }
  @Get(':id/drafts')
  get(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string, @Query() query: unknown) {
    return this.drafts.get(user.id, id, query);
  }
  @Post(':id/drafts/polish')
  polish(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.drafts.polish(user.id, id, body);
  }
}
