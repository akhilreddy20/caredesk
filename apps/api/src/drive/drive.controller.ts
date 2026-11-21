import { Controller, Get, Inject, Query } from '@nestjs/common';
import { CurrentUser } from '../common/current-user.decorator';
import type { AuthenticatedUser } from '../common/types';
import { DriveFilesQueryDto, FolderQueryDto } from './drive.dto';
import { DriveService } from './drive.service';

@Controller('drive')
export class DriveController {
  constructor(@Inject(DriveService) private readonly drive: DriveService) {}

  @Get('folders')
  folders(@CurrentUser() user: AuthenticatedUser, @Query() query: FolderQueryDto) {
    return this.drive.listFolders(user.id, query);
  }

  @Get('files')
  files(@CurrentUser() user: AuthenticatedUser, @Query() query: DriveFilesQueryDto) {
    return this.drive.listFiles(user.id, query);
  }
}
