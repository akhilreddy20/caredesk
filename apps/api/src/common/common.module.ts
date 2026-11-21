import { Global, Module } from '@nestjs/common';
import { DatabaseService } from './database.service';
import { CryptoService } from './crypto.service';
import { QueueService } from './queue.service';
import { HealthController } from './health.controller';
import { EmbeddingService } from './embedding.service';

@Global()
@Module({ providers: [DatabaseService, CryptoService, QueueService, EmbeddingService], controllers: [HealthController], exports: [DatabaseService, CryptoService, QueueService, EmbeddingService] })
export class CommonModule {}
