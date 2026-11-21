import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueueService } from '../common/queue.service';
import type { DatabaseService } from '../common/database.service';
import type { ProcessingService } from './processing.service';
import type { RecordStoreService } from './record-store.service';
import type { LinkingService } from '../linking/linking.service';
import type { ActionsService } from '../actions/actions.service';
import type { RecoveryService } from './recovery.service';

const { workers } = vi.hoisted(() => ({ workers: [] as Array<{ close: ReturnType<typeof vi.fn>; on: ReturnType<typeof vi.fn> }> }));
vi.mock('bullmq', async (importOriginal) => {
  const actual = await importOriginal<typeof import('bullmq')>();
  return { ...actual, Worker: class Worker {
    close = vi.fn(async () => undefined);
    on = vi.fn(() => this);
    constructor() { workers.push(this); }
  } };
});
import { WorkerService } from './worker.service';

function harness(environment: Record<string, unknown> = {}) {
  const scheduleDaily = vi.fn(async () => undefined);
  const recoverRequested = vi.fn(async () => 0);
  const service = new WorkerService(
    new ConfigService({ NODE_ENV: 'development', WORKER_ENABLED: true, ...environment }),
    { connection: () => ({}), scheduleDaily } as unknown as QueueService,
    { query: vi.fn(async () => ({ rows: [] })) } as unknown as DatabaseService,
    { processItem: vi.fn(), reconcileTerminalFailure: vi.fn() } as unknown as ProcessingService,
    { reassignUser: vi.fn() } as unknown as RecordStoreService,
    { rebuild: vi.fn() } as unknown as LinkingService,
    { rebuild: vi.fn() } as unknown as ActionsService,
    { recoverRequested } as unknown as RecoveryService,
  );
  return { service, scheduleDaily, recoverRequested };
}

beforeEach(() => { vi.useFakeTimers(); workers.length = 0; });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe('worker recovery lifecycle', () => {
  it('recovers at startup and every 30 seconds after daily scheduling succeeds', async () => {
    const { service, scheduleDaily, recoverRequested } = harness();
    service.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(0);
    expect(recoverRequested).toHaveBeenCalledTimes(1);
    expect(scheduleDaily).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60000);
    expect(recoverRequested).toHaveBeenCalledTimes(3);
    expect(scheduleDaily).toHaveBeenCalledTimes(1);
    await service.onApplicationShutdown();
    await vi.advanceTimersByTimeAsync(60000);
    expect(recoverRequested).toHaveBeenCalledTimes(3);
    expect(workers.every((worker) => worker.close.mock.calls.length === 1)).toBe(true);
  });

  it('does not overlap a slow recovery pass with later timer ticks', async () => {
    const { service, recoverRequested } = harness();
    let finish!: (count: number) => void;
    recoverRequested.mockReturnValueOnce(new Promise<number>((resolve) => { finish = resolve; }));
    service.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(90000);
    expect(recoverRequested).toHaveBeenCalledTimes(1);
    finish(1); await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(30000);
    expect(recoverRequested).toHaveBeenCalledTimes(2);
    await service.onApplicationShutdown();
  });

  it('retries later after dependency failure without logging raw error data', async () => {
    const warning = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { service, recoverRequested } = harness();
    recoverRequested.mockRejectedValueOnce(new Error('synthetic-private-provider-details'));
    service.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(30000);
    expect(recoverRequested).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(warning.mock.calls)).not.toContain('synthetic-private-provider-details');
    await service.onApplicationShutdown();
  });

  it.each([{ NODE_ENV: 'test' }, { WORKER_ENABLED: false }])('does not start recovery when workers are disabled: %o', async (environment) => {
    const { service, recoverRequested, scheduleDaily } = harness(environment);
    service.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(60000);
    expect(recoverRequested).not.toHaveBeenCalled();
    expect(scheduleDaily).not.toHaveBeenCalled();
    expect(workers).toHaveLength(0);
    await service.onApplicationShutdown();
  });
});
