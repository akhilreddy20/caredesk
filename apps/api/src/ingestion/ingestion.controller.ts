import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { CurrentUser } from '../common/current-user.decorator';
import type { AuthenticatedUser } from '../common/types';
import { ItemsQueryDto, SyncSourceDto } from './ingestion.dto';
import { IngestionService } from './ingestion.service';
import { SyncService } from './sync.service';

@Controller()
export class IngestionController {
  constructor(@Inject(IngestionService) private readonly ingestion: IngestionService, @Inject(SyncService) private readonly fullSync: SyncService) {}

  @Post('sync')
  @HttpCode(202)
  syncAll(@CurrentUser() user: AuthenticatedUser) { return this.fullSync.sync(user.id); }

  @Post('documents/:id/reprocess')
  @HttpCode(202)
  reprocess(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.fullSync.reprocess(user.id, id, body);
  }

  @Post('sources/:id/sync')
  sync(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) sourceId: string,
    @Body() input: SyncSourceDto,
  ) {
    return this.ingestion.syncPreview(user.id, sourceId, input.pageToken);
  }

  @Get('items')
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ItemsQueryDto) {
    return this.ingestion.listItems(user.id, query);
  }
}
