import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';

@Injectable()
export class QueueService implements OnApplicationShutdown {
  private queue: Queue | undefined;
  constructor(private readonly config: ConfigService) {}

  // Phase 1 establishes the queue boundary but never creates a worker or adds jobs.
  get ingestionQueue(): Queue {
    if (!this.queue) {
      const url = new URL(this.config.getOrThrow<string>('REDIS_URL'));
      this.queue = new Queue('caredesk-ingestion', {
        connection: {
          host: url.hostname,
          port: Number(url.port || 6379),
          username: url.username ? decodeURIComponent(url.username) : undefined,
          password: url.password ? decodeURIComponent(url.password) : undefined,
          db: Number(url.pathname.slice(1) || 0),
          ...(url.protocol === 'rediss:' ? { tls: {} } : {}),
          maxRetriesPerRequest: 1,
          retryStrategy: () => null,
        },
        defaultJobOptions: { removeOnComplete: true, removeOnFail: true },
      });
      this.queue.on('error', () => { /* no payload-bearing logging */ });
    }
    return this.queue;
  }
  async isReady(): Promise<boolean> {
    const queue = this.ingestionQueue;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const ready = await Promise.race([
        queue.waitUntilReady(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('Redis readiness timed out')), 3000);
        }),
      ]);
      if (ready.status !== 'ready') throw new Error('Redis is not ready');
      return true;
    } catch {
      // A health request before Redis starts must not permanently poison this process.
      if (this.queue === queue) this.queue = undefined;
      void queue.close().catch(() => undefined);
      return false;
    } finally { if (timer) clearTimeout(timer); }
  }
  async onApplicationShutdown() { if (this.queue) await this.queue.close(); }
}
