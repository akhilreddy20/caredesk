import { Body, Controller, Delete, Get, HttpCode, Inject, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { CurrentUser } from '../common/current-user.decorator';
import type { AuthenticatedUser } from '../common/types';
import { PrivacyService } from './privacy.service';

@Controller('privacy')
export class PrivacyController {
  constructor(@Inject(PrivacyService) private readonly privacy: PrivacyService) {}
  @Get('settings') settings(@CurrentUser() user: AuthenticatedUser) { return this.privacy.getSettings(user.id); }
  @Patch('settings') update(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) { return this.privacy.updateSettings(user.id, body); }
  @Get('documents/:id') document(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) { return this.privacy.documentStatus(user.id, id); }
  @Post('approvals') approval(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) { return this.privacy.createApproval(user.id, body); }
  @Delete('approvals/:id') @HttpCode(204)
  revoke(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) { return this.privacy.revokeApproval(user.id, id); }
  @Get('audit') audit(@CurrentUser() user: AuthenticatedUser) { return this.privacy.getAudit(user.id); }
}
