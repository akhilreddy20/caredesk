import { Global, Module } from '@nestjs/common';
import { DatabaseService } from './database.service';
import { CryptoService } from './crypto.service';
import { QueueService } from './queue.service';
import { HealthController } from './health.controller';

@Global()
@Module({ providers: [DatabaseService, CryptoService, QueueService], controllers: [HealthController], exports: [DatabaseService, CryptoService, QueueService] })
export class CommonModule {}
