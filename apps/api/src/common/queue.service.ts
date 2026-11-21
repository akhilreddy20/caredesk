import { Injectable, ServiceUnavailableException, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue, type ConnectionOptions } from 'bullmq';

export const INGESTION_QUEUE = 'caredesk-ingestion';
export const ACTIONS_QUEUE = 'caredesk-actions';
export interface ProcessingJob { userId: string; itemId: string; version: string }
export function processingJobId(input: ProcessingJob): string { return `${input.itemId}-${input.version}`; }

@Injectable()
export class QueueService implements OnApplicationShutdown {
  private queue: Queue | undefined;
  private daily: Queue | undefined;
  constructor(private readonly config: ConfigService) {}

  connection(worker = false): ConnectionOptions {
    const url = new URL(this.config.getOrThrow<string>('REDIS_URL'));
    return {
      host: url.hostname, port: Number(url.port || 6379),
      username: url.username ? decodeURIComponent(url.username) : undefined,
      password: url.password ? decodeURIComponent(url.password) : undefined,
      db: Number(url.pathname.slice(1) || 0),
      ...(url.protocol === 'rediss:' ? { tls: {} } : {}),
      maxRetriesPerRequest: worker ? null : 1,
      retryStrategy: worker ? (attempt: number) => Math.min(attempt * 500, 10000) : () => null,
      connectTimeout: 3000,
      ...(!worker ? { commandTimeout: 5000 } : {}),
      enableOfflineQueue: worker,
    };
  }

  get ingestionQueue(): Queue {
    if (!this.queue) {
      this.queue = new Queue(INGESTION_QUEUE, {
        connection: this.connection(),
        defaultJobOptions: { attempts: 4, backoff: { type: 'exponential', delay: 1000 }, removeOnComplete: true, removeOnFail: true },
      });
      this.queue.on('error', () => { /* Payloads and credentials are never logged. */ });
    }
    return this.queue;
  }

  get actionsQueue(): Queue {
    if (!this.daily) {
      this.daily = new Queue(ACTIONS_QUEUE, {
        connection: this.connection(),
        defaultJobOptions: { attempts: 4, backoff: { type: 'exponential', delay: 2000 }, removeOnComplete: true, removeOnFail: true },
      });
      this.daily.on('error', () => undefined);
    }
    return this.daily;
  }

  async enqueue(input: ProcessingJob): Promise<string> {
    if (!await this.isReady()) throw new ServiceUnavailableException('Redis is unavailable. Start Redis and retry sync.');
    const id = processingJobId(input);
    await this.ingestionQueue.add('process-item', input, { jobId: id });
    return id;
  }

  async scheduleDaily(): Promise<void> {
    const queue = this.actionsQueue;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([queue.waitUntilReady(), new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Scheduler readiness timed out')), 3000);
      })]);
      await queue.upsertJobScheduler('daily-actions', { pattern: '0 6 * * *', tz: 'Asia/Kolkata' }, {
        name: 'rebuild-actions', data: {},
        opts: { attempts: 4, backoff: { type: 'exponential', delay: 2000 }, removeOnComplete: true, removeOnFail: true },
      });
    } catch {
      if (this.daily === queue) this.daily = undefined;
      void queue.close().catch(() => undefined);
      throw new ServiceUnavailableException('The daily scheduler will retry when Redis is available.');
    } finally { if (timer) clearTimeout(timer); }
  }

  async removeUserJobs(userId: string): Promise<void> {
    if (!await this.isReady()) return;
    const jobs = await this.ingestionQueue.getJobs(['waiting', 'delayed', 'paused', 'failed', 'completed']);
    for (const job of jobs) {
      const data = job.data as Partial<ProcessingJob>;
      if (data.userId === userId) await job.remove().catch(() => undefined);
    }
    // Active work rechecks ownership before persistence and contains identifiers only.
  }

  async isReady(): Promise<boolean> {
    const queue = this.ingestionQueue;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const ready = await Promise.race([
        queue.waitUntilReady(),
        new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('Redis readiness timed out')), 3000); }),
      ]);
      if (ready.status !== 'ready') throw new Error('Redis is not ready');
      return true;
    } catch {
      if (this.queue === queue) this.queue = undefined;
      void queue.close().catch(() => undefined);
      return false;
    } finally { if (timer) clearTimeout(timer); }
  }

  async onApplicationShutdown() {
    await Promise.allSettled([this.queue?.close(), this.daily?.close()]);
  }
}
