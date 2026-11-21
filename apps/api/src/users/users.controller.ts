import { Body, Controller, Delete, Get, HttpCode, Patch, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { IsIn } from 'class-validator';
import type { Response } from 'express';
import { LANGUAGES, type Language } from '@caredesk/shared';
import { CurrentUser } from '../common/current-user.decorator';
import type { AuthenticatedUser } from '../common/types';
import { clearSessionCookies } from '../auth/cookies';
import { UsersService } from './users.service';

class UpdateLanguageBody {
  @IsIn(LANGUAGES)
  language!: Language;
}

@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService, private readonly config: ConfigService) {}
  @Get('me')
  getMe(@CurrentUser() user: AuthenticatedUser) { return this.users.getById(user.id); }
  @Patch('me')
  updateMe(@CurrentUser() user: AuthenticatedUser, @Body() body: UpdateLanguageBody) {
    return this.users.updateLanguage(user.id, body.language);
  }
  @Delete('me')
  @HttpCode(204)
  async deleteMe(@CurrentUser() user: AuthenticatedUser, @Res({ passthrough: true }) response: Response) {
    await this.users.deleteAllData(user.id);
    clearSessionCookies(response, this.config);
  }
}
