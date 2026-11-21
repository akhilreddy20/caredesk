import { Controller, Delete, Get, HttpCode, Inject, Param, ParseUUIDPipe } from '@nestjs/common';
import { CurrentUser } from '../common/current-user.decorator';
import type { AuthenticatedUser } from '../common/types';
import { CorrectionsService } from './corrections.service';

@Controller('correction-rules')
export class CorrectionsController {
  constructor(@Inject(CorrectionsService) private readonly corrections: CorrectionsService) {}
  @Get() list(@CurrentUser() user: AuthenticatedUser) { return this.corrections.list(user.id); }
  @Get('audit') audit(@CurrentUser() user: AuthenticatedUser) { return this.corrections.audit(user.id); }
  @Delete(':id') @HttpCode(204)
  delete(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) { return this.corrections.delete(user.id, id); }
}
