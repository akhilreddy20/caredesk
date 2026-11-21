import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { CurrentUser } from '../common/current-user.decorator';
import type { AuthenticatedUser } from '../common/types';
import { UpsertMemberBody } from './family.dto';
import { FamilyService } from './family.service';

@Controller('family')
export class FamilyController {
  constructor(private readonly family: FamilyService) {}
  @Get()
  list(@CurrentUser() user: AuthenticatedUser) { return this.family.list(user.id); }
  @Post()
  upsert(@CurrentUser() user: AuthenticatedUser, @Body() body: UpsertMemberBody) { return this.family.upsert(user.id, body); }
  @Delete(':id') @HttpCode(204)
  remove(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) { return this.family.remove(user.id, id); }
}
