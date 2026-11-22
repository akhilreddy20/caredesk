import { Module } from '@nestjs/common';
import { UsersService } from './users.service';
import { UsersController } from './users.controller';
import { TriageModule } from '../triage/triage.module';
@Module({ imports: [TriageModule], providers: [UsersService], controllers: [UsersController], exports: [UsersService] })
export class UsersModule {}
