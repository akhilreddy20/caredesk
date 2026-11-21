import { Controller, Get, Inject, Query } from '@nestjs/common';
import { CurrentUser } from '../common/current-user.decorator';
import type { AuthenticatedUser } from '../common/types';
import { GmailPreviewQueryDto } from './gmail.dto';
import { GmailService } from './gmail.service';

@Controller('gmail')
export class GmailController {
  constructor(@Inject(GmailService) private readonly gmail: GmailService) {}

  @Get('labels')
  labels(@CurrentUser() user: AuthenticatedUser) {
    return this.gmail.listLabels(user.id);
  }

  @Get('preview')
  preview(@CurrentUser() user: AuthenticatedUser, @Query() query: GmailPreviewQueryDto) {
    return this.gmail.previewMessages(user.id, query);
  }
}
