import { Body, Controller, Get, Inject, Param, ParseUUIDPipe, Patch, Query } from '@nestjs/common';
import { CurrentUser } from '../common/current-user.decorator';
import type { AuthenticatedUser } from '../common/types';
import { ActionsQuery, UpdateActionBody } from './actions.dto';
import { ActionsService } from './actions.service';

@Controller('actions')
export class ActionsController {
  constructor(@Inject(ActionsService) private readonly actions: ActionsService) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ActionsQuery) {
    return this.actions.list(user.id, { ...query, language: query.language ?? user.language });
  }

  @Patch(':id')
  update(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateActionBody) {
    return this.actions.update(user.id, id, body, user.language);
  }
}
