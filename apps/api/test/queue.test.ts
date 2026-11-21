import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ instances: 0, closes: 0 }));
vi.mock('bullmq', () => ({
  Queue: class {
    private readonly instance = ++state.instances;
    on() { return this; }
    async waitUntilReady() {
      if (this.instance === 1) throw new Error('Redis has not started');
      return { status: 'ready' };
    }
    async close() { state.closes += 1; }
  },
}));
import { QueueService } from '../src/common/queue.service';

describe('Redis startup recovery', () => {
  it('recreates a failed connection on the next readiness check', async () => {
    const service = new QueueService(new ConfigService({ REDIS_URL: 'redis://127.0.0.1:6379' }));
    await expect(service.isReady()).resolves.toBe(false);
    await expect(service.isReady()).resolves.toBe(true);
    expect(state.instances).toBe(2);
    expect(state.closes).toBe(1);
    await service.onApplicationShutdown();
  });
});
