import { createHash } from 'node:crypto';
import { UnauthorizedException } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PrivacyService } from '../privacy/privacy.service';
import type { TriageInput } from './triage.rules';
import { TRIAGE_CACHE_LIMIT, TRIAGE_CACHE_PER_USER_LIMIT, TRIAGE_CACHE_TTL_MS, TriageService } from './triage.service';

const contentHash = (value: string) => createHash('sha256').update(value).digest('hex');
const email: TriageInput = { sourceType: 'gmail', title: 'Renewal reminder', sender: 'notice@insurance.example',
  mimeType: 'message/rfc822', contentHash: contentHash('synthetic message one') };

function setup(initialAllowlist: string[] = ['insurance.example']) {
  const getSenderAllowlist = vi.fn().mockResolvedValue(initialAllowlist);
  const service = new TriageService({ getSenderAllowlist } as unknown as PrivacyService);
  return { service, getSenderAllowlist };
}

afterEach(() => vi.restoreAllMocks());

describe('account-scoped metadata-only content-hash cache', () => {
  it('reuses a classification for the same owner/content/metadata without retaining body text', async () => {
    const { service } = setup();
    const first = await service.classify('user-a', { ...email, text: 'Sensitive entire body must never be cached.' });
    const second = await service.classify('user-a', { ...email, text: 'A different ignored body supplied by a legacy caller.' });
    expect(first.cacheStatus).toBe('miss');
    expect(second.cacheStatus).toBe('hit');
    expect({ ...first, cacheStatus: 'hit' }).toEqual(second);
    const entries = (service as unknown as { cache: Map<string, unknown> }).cache;
    const retained = JSON.stringify([...entries]);
    expect(retained).not.toContain('Sensitive entire body');
    expect(retained).not.toContain('notice@insurance.example');
    expect(retained).not.toContain(email.title);
    expect(retained).not.toContain('user-a');
  });
  it('does not share cached results between accounts', async () => {
    const { service, getSenderAllowlist } = setup();
    await service.classify('user-a', email);
    getSenderAllowlist.mockResolvedValue([]);
    const result = await service.classify('user-b', email);
    expect(result).toMatchObject({ cacheStatus: 'miss', senderStatus: 'unlisted', reviewReasons: ['sender_not_allowlisted'] });
  });
  it('reads the current allow-list before a cache hit and invalidates changed settings', async () => {
    const { service, getSenderAllowlist } = setup();
    expect((await service.classify('user-a', email)).senderStatus).toBe('allowlisted');
    getSenderAllowlist.mockResolvedValue([]);
    expect(await service.classify('user-a', email)).toMatchObject({ cacheStatus: 'miss', senderStatus: 'unlisted' });
    expect(getSenderAllowlist).toHaveBeenCalledTimes(2);
  });
  it('treats semantically equivalent normalized allow-lists and hash case as one cache entry', async () => {
    const { service, getSenderAllowlist } = setup(['insurance.example', 'labs.test']);
    await service.classify('user-a', email);
    getSenderAllowlist.mockResolvedValue([' LABS.TEST ', 'Insurance.Example', 'insurance.example']);
    expect((await service.classify('user-a', { ...email, contentHash: email.contentHash!.toUpperCase() })).cacheStatus).toBe('hit');
  });
  it.each([
    { contentHash: contentHash('modified source bytes') },
    { title: 'Overdue premium receipt' },
    { filename: 'health-policy.pdf' },
    { sender: 'attacker@elsewhere.example' },
    { sender: 'not a valid mailbox' },
    { mimeType: 'application/zip' },
    { sourceType: 'drive' as const, title: 'Health insurance.pdf', mimeType: 'application/pdf' },
  ])('does not reuse decisions after a relevant content/metadata change: %j', async (change) => {
    const { service } = setup();
    await service.classify('user-a', email);
    expect((await service.classify('user-a', { ...email, ...change })).cacheStatus).toBe('miss');
  });
  it.each([undefined, '', 'not-a-hash', 'a'.repeat(63), 'a'.repeat(65), 'g'.repeat(64)])
    ('bypasses caching for an absent or invalid server hash: %s', async (hash) => {
      const { service } = setup();
      for (let i = 0; i < 2; i++) {
        expect(await service.classify('user-a', { ...email, contentHash: hash }))
          .toMatchObject({ cacheStatus: 'bypassed', documentTypeHint: 'renewal_notice' });
      }
    });
  it('copies cached arrays so a caller cannot poison another classification', async () => {
    const { service } = setup([]);
    const first = await service.classify('user-a', email);
    first.reviewReasons.length = 0;
    first.reasons.push('caller-modified');
    const next = await service.classify('user-a', email);
    expect(next.reviewReasons).toEqual(['sender_not_allowlisted']);
    expect(next.reasons).not.toContain('caller-modified');
  });
  it('expires entries even when a frequently used key was recently hit', async () => {
    const { service } = setup();
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    await service.classify('user-a', email);
    now += TRIAGE_CACHE_TTL_MS - 1;
    expect((await service.classify('user-a', email)).cacheStatus).toBe('hit');
    now += 1;
    expect((await service.classify('user-a', email)).cacheStatus).toBe('miss');
  });
  it('bounds each account and evicts the least recently used owned entry', async () => {
    const { service } = setup();
    for (let i = 0; i < TRIAGE_CACHE_PER_USER_LIMIT; i++) {
      await service.classify('user-a', { ...email, contentHash: contentHash(`per-user-${i}`) });
    }
    const retained = { ...email, contentHash: contentHash('per-user-0') };
    expect((await service.classify('user-a', retained)).cacheStatus).toBe('hit');
    await service.classify('user-a', { ...email, contentHash: contentHash('additional-entry') });
    expect((await service.classify('user-a', retained)).cacheStatus).toBe('hit');
    expect((await service.classify('user-a', { ...email, contentHash: contentHash('per-user-1') })).cacheStatus).toBe('miss');
  });
  it('bounds the total cache across accounts', async () => {
    const { service } = setup();
    for (let i = 0; i < TRIAGE_CACHE_LIMIT; i++) await service.classify(`user-${i}`, email);
    await service.classify('one-more-user', email);
    expect((service as unknown as { cache: Map<string, unknown> }).cache.size).toBe(TRIAGE_CACHE_LIMIT);
    expect((await service.classify('user-0', email)).cacheStatus).toBe('miss');
  });
  it('can discard one deleted account without clearing another account', async () => {
    const { service } = setup();
    await service.classify('user-a', email);
    await service.classify('user-b', email);
    service.clearUser('user-a');
    expect((await service.classify('user-b', email)).cacheStatus).toBe('hit');
    expect((await service.classify('user-a', email)).cacheStatus).toBe('miss');
  });
  it('does not repopulate the cache after deletion during an in-flight settings lookup', async () => {
    const { service, getSenderAllowlist } = setup();
    let resolveSettings!: (domains: string[]) => void;
    getSenderAllowlist.mockImplementationOnce(() => new Promise<string[]>((resolve) => { resolveSettings = resolve; }));
    const pending = service.classify('user-a', email);
    service.clearUser('user-a');
    resolveSettings(['insurance.example']);
    expect((await pending).cacheStatus).toBe('bypassed');
    expect((service as unknown as { cache: Map<string, unknown> }).cache.size).toBe(0);
    expect((service as unknown as { lookups: Set<unknown> }).lookups.size).toBe(0);
    expect((await service.classify('user-a', email)).cacheStatus).toBe('miss');
  });
  it('cleans active lookup tokens when sender settings fail', async () => {
    const { service, getSenderAllowlist } = setup();
    getSenderAllowlist.mockRejectedValueOnce(new Error('settings unavailable'));
    await expect(service.classify('user-a', email)).rejects.toThrow('settings unavailable');
    expect((service as unknown as { lookups: Set<unknown> }).lookups.size).toBe(0);
  });
  it('rejects a Drive worker that starts triage after its account has been deleted', async () => {
    const { service, getSenderAllowlist } = setup();
    const drive: TriageInput = { sourceType: 'drive', title: 'Health policy.pdf', mimeType: 'application/pdf', contentHash: contentHash('pdf') };
    await service.classify('user-a', drive);
    service.clearUser('user-a');
    getSenderAllowlist.mockRejectedValue(new UnauthorizedException('Your session has ended.'));
    // Represents an active worker whose Google download completed after deletion.
    await expect(service.classify('user-a', drive)).rejects.toBeInstanceOf(UnauthorizedException);
    expect((service as unknown as { cache: Map<string, unknown> }).cache.size).toBe(0);
    expect((service as unknown as { lookups: Set<unknown> }).lookups.size).toBe(0);
  });
  it('checks account existence for Drive without applying sender rules or making an outbound call', async () => {
    const { service, getSenderAllowlist } = setup();
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(() => { throw new Error('Unexpected network call'); });
    const result = await service.classify('user-a', { sourceType: 'drive', title: 'Health policy.pdf', sender: 'unlisted@unknown.test',
      mimeType: 'application/pdf', contentHash: contentHash('pdf') });
    expect(result).toMatchObject({ senderStatus: 'not_applicable', senderDomain: null, reviewReasons: [] });
    expect(fetch).not.toHaveBeenCalled();
    expect(getSenderAllowlist).toHaveBeenCalledWith('user-a');
  });
});
