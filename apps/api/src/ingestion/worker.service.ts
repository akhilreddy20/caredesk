import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Worker, type Job } from 'bullmq';
import { ACTIONS_QUEUE, INGESTION_QUEUE, QueueService, type ProcessingJob } from '../common/queue.service';
import { DatabaseService } from '../common/database.service';
import { LinkingService } from '../linking/linking.service';
import { ActionsService } from '../actions/actions.service';
import { ProcessingService } from './processing.service';
import { RecordStoreService } from './record-store.service';
import { RecoveryService } from './recovery.service';

@Injectable()
export class WorkerService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(WorkerService.name);
  private workers: Worker[] = [];
  private schedulerRetry: ReturnType<typeof setInterval> | undefined;
  private scheduling = false;
  private recoveryTimer: ReturnType<typeof setInterval> | undefined;
  private recovering = false;
  private stopping = false;
  constructor(
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(QueueService) private readonly queues: QueueService,
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ProcessingService) private readonly processing: ProcessingService,
    @Inject(RecordStoreService) private readonly records: RecordStoreService,
    @Inject(LinkingService) private readonly linking: LinkingService,
    @Inject(ActionsService) private readonly actions: ActionsService,
    @Inject(RecoveryService) private readonly recovery: RecoveryService,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.get<string>('NODE_ENV') === 'test' || !this.config.get<boolean>('WORKER_ENABLED', true)) return;
    const ingestion = new Worker<ProcessingJob>(INGESTION_QUEUE, async (job: Job<ProcessingJob>) => {
      return this.processing.processItem(job.data, job.attemptsMade + 1 >= (job.opts.attempts ?? 1));
    }, { connection: this.queues.connection(true), concurrency: this.config.get<number>('WORKER_CONCURRENCY', 2), maxStalledCount: 2 });
    ingestion.on('failed', (job, error) => {
      if (job && (job.attemptsMade >= (job.opts.attempts ?? 1) || error.message.includes('stalled more than allowable limit'))) {
        void this.processing.reconcileTerminalFailure(job.data).catch(() => this.logger.warn('A failed job needs reconciliation on the next sync.'));
      }
    });
    const daily = new Worker(ACTIONS_QUEUE, async () => {
      const result = await this.db.query<{ id: string }>('SELECT id FROM users ORDER BY id');
      for (const user of result.rows) {
        await this.records.reassignUser(user.id);
        await this.linking.rebuild(user.id);
        await this.actions.rebuild(user.id);
      }
      return { accounts: result.rows.length };
    }, { connection: this.queues.connection(true), concurrency: 1 });
    this.workers = [ingestion, daily];
    for (const worker of this.workers) worker.on('error', () => this.logger.warn('A worker connection is unavailable; it will reconnect.'));
    const schedule = async () => {
      if (this.scheduling) return;
      this.scheduling = true;
      try {
        await this.queues.scheduleDaily();
        if (this.schedulerRetry) { clearInterval(this.schedulerRetry); this.schedulerRetry = undefined; }
      } catch { /* Retried without leaking Redis addresses or job content. */ }
      finally { this.scheduling = false; }
    };
    this.schedulerRetry = setInterval(() => { void schedule(); }, 30000);
    this.schedulerRetry.unref();
    void schedule();

    const recover = async () => {
      if (this.recovering || this.stopping) return;
      this.recovering = true;
      try { await this.recovery.recoverRequested(); }
      catch { this.logger.warn('Pending processing recovery will retry when its dependencies are available.'); }
      finally { this.recovering = false; }
    };
    // This interval remains active after the daily scheduler has registered.
    this.recoveryTimer = setInterval(() => { void recover(); }, 30000);
    this.recoveryTimer.unref();
    void recover();
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopping = true;
    if (this.schedulerRetry) clearInterval(this.schedulerRetry);
    if (this.recoveryTimer) clearInterval(this.recoveryTimer);
    await Promise.allSettled(this.workers.map((worker) => worker.close()));
  }
}
