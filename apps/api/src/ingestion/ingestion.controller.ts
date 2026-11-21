import { Body, Controller, Get, Inject, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { CurrentUser } from '../common/current-user.decorator';
import type { AuthenticatedUser } from '../common/types';
import { ItemsQueryDto, SyncSourceDto } from './ingestion.dto';
import { IngestionService } from './ingestion.service';

@Controller()
export class IngestionController {
  constructor(@Inject(IngestionService) private readonly ingestion: IngestionService) {}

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
