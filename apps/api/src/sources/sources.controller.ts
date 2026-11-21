import { Body, Controller, Get, Inject, Post } from '@nestjs/common';
import { CurrentUser } from '../common/current-user.decorator';
import type { AuthenticatedUser } from '../common/types';
import { SelectDriveSourceDto, SelectGmailSourceDto } from './sources.dto';
import { SourcesService } from './sources.service';

@Controller('sources')
export class SourcesController {
  constructor(@Inject(SourcesService) private readonly sources: SourcesService) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser) { return this.sources.list(user.id); }

  @Post('drive')
  selectDrive(@CurrentUser() user: AuthenticatedUser, @Body() input: SelectDriveSourceDto) {
    return this.sources.selectDrive(user.id, input.folderId);
  }

  @Post('gmail')
  selectGmail(@CurrentUser() user: AuthenticatedUser, @Body() input: SelectGmailSourceDto) {
    return this.sources.selectGmail(user.id, input);
  }
}
