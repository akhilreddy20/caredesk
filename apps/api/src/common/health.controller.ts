import { Controller, Get, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from './public.decorator';
import { DatabaseService } from './database.service';
import { QueueService } from './queue.service';

@Controller('health')
export class HealthController {
  constructor(private readonly db: DatabaseService, private readonly queue: QueueService) {}
  @Public()
  @Get()
  async check(@Res({ passthrough: true }) response: Response) {
    const [database, redis] = await Promise.allSettled([
      this.db.query('SELECT 1 FROM public.users LIMIT 0').then(() => true), this.queue.isReady(),
    ]);
    const dbReady = database.status === 'fulfilled' && database.value;
    const redisReady = redis.status === 'fulfilled' && redis.value;
    const ready = dbReady && redisReady;
    response.status(ready ? 200 : 503);
    return { status: ready ? 'ok' : 'degraded', phase: 2, processingMode: 'rules', externalAi: false,
      database: dbReady ? 'ok' : 'unavailable', redis: redisReady ? 'ok' : 'unavailable' };
  }
}
