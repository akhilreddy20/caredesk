import { Inject, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { PrivacyService } from '../privacy/privacy.service';
import { normalizeSenderAllowlist, TRIAGE_RULES_VERSION, triageDocument, triageMetadata,
  type TriageInput, type TriageResult } from './triage.rules';

export const TRIAGE_CACHE_LIMIT = 512;
export const TRIAGE_CACHE_PER_USER_LIMIT = 64;
export const TRIAGE_CACHE_TTL_MS = 5 * 60 * 1000;
interface CachedDecision { ownerHash: string; result: TriageResult; expiresAt: number }
export interface CachedTriageResult extends TriageResult { cacheStatus: 'hit' | 'miss' | 'bypassed' }

function hash(value: string): string { return createHash('sha256').update(value).digest('hex'); }
function copy(result: TriageResult, cacheStatus: CachedTriageResult['cacheStatus']): CachedTriageResult {
  return { ...result, reasons: [...result.reasons], reviewReasons: [...result.reviewReasons], cacheStatus };
}

@Injectable()
export class TriageService {
  // Only bounded classification results live here. No body, OCR text, original
  // bytes, filenames or full sender addresses are retained by the cache.
  private readonly cache = new Map<string, CachedDecision>();
  // These cancellation tokens live only while a lookup is active; there is no
  // permanent per-user tombstone/generation map after an account is deleted.
  private readonly lookups = new Set<{ ownerHash: string; cancelled: boolean }>();
  constructor(@Inject(PrivacyService) private readonly privacy: PrivacyService) {}

  clearUser(userId: string): void {
    const ownerHash = hash(userId);
    for (const [key, value] of this.cache) if (value.ownerHash === ownerHash) this.cache.delete(key);
    for (const lookup of this.lookups) if (lookup.ownerHash === ownerHash) lookup.cancelled = true;
  }

  async classify(userId: string, input: TriageInput): Promise<CachedTriageResult> {
    const ownerHash = hash(userId);
    const lookup = { ownerHash, cancelled: false };
    this.lookups.add(lookup);
    try {
      // The lookup also verifies that the account still exists. A Drive worker
      // can resume after deletion while awaiting download; it must not recreate
      // that account's cache. Drive does not use sender allow-list rules.
      const currentAllowlist = await this.privacy.getSenderAllowlist(userId);
      // Read current settings even on a hit: a revoked sender must not inherit an
      // earlier allow-list decision. Order/case/duplicate normalization is semantic.
      const allowlist = normalizeSenderAllowlist(input.sourceType === 'gmail' ? currentAllowlist : []);
      const now = Date.now();
      for (const [key, value] of this.cache) if (value.expiresAt <= now) this.cache.delete(key);
      if (lookup.cancelled || !input.contentHash || !/^[a-f0-9]{64}$/iu.test(input.contentHash)) {
        return copy(triageDocument(input, allowlist), 'bypassed');
      }
      const key = hash(JSON.stringify({ ownerHash, contentHash: input.contentHash.toLowerCase(),
        version: TRIAGE_RULES_VERSION, metadata: triageMetadata(input), allowlist }));
      const existing = this.cache.get(key);
      if (existing) {
        this.cache.delete(key);
        this.cache.set(key, existing);
        return copy(existing.result, 'hit');
      }
      const result = triageDocument(input, allowlist);
      let owned = [...this.cache.values()].filter((entry) => entry.ownerHash === ownerHash).length;
      for (const [oldKey, value] of this.cache) {
        if (owned < TRIAGE_CACHE_PER_USER_LIMIT) break;
        if (value.ownerHash === ownerHash) { this.cache.delete(oldKey); owned--; }
      }
      while (this.cache.size >= TRIAGE_CACHE_LIMIT) this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(key, { ownerHash, result, expiresAt: now + TRIAGE_CACHE_TTL_MS });
      return copy(result, 'miss');
    } finally {
      this.lookups.delete(lookup);
    }
  }
}
