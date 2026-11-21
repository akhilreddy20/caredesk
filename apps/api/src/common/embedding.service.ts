import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';

export const EMBEDDING_DIMENSIONS = 1024;
const responseSchema = z.object({
  data: z.array(z.object({
    index: z.number().int().nonnegative(),
    embedding: z.array(z.number().finite()).length(EMBEDDING_DIMENSIONS),
  })),
});

/** Anthropic does not issue embeddings. Voyage receives only redacted short chunks. */
@Injectable()
export class EmbeddingService {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}
  get model(): string { return this.config.get<string>('EMBEDDING_MODEL', 'voyage-3.5'); }

  async embed(texts: string[], inputType: 'document' | 'query' = 'document'): Promise<number[][]> {
    if (!texts.length) return [];
    const key = this.config.get<string>('VOYAGE_API_KEY');
    if (!key) throw new ServiceUnavailableException('VOYAGE_API_KEY is required for document embeddings.');
    const output: number[][] = [];
    for (let start = 0; start < texts.length; start += 32) {
      const input = texts.slice(start, start + 32);
      try {
        const response = await fetch('https://api.voyageai.com/v1/embeddings', {
          method: 'POST',
          headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ input, model: this.model, input_type: inputType, output_dimension: EMBEDDING_DIMENSIONS, truncation: false }),
          signal: AbortSignal.timeout(this.config.get<number>('LLM_TIMEOUT_MS', 60000)),
        });
        if (!response.ok) throw new Error('Provider request failed');
        const parsed = responseSchema.parse(await response.json());
        const sorted = [...parsed.data].sort((a, b) => a.index - b.index);
        if (sorted.length !== input.length || sorted.some((entry, index) => entry.index !== index)) throw new Error('Invalid provider batch');
        output.push(...sorted.map((entry) => entry.embedding));
      } catch {
        throw new ServiceUnavailableException('The embedding service is unavailable. Check its key and model, then retry.');
      }
    }
    return output;
  }
}

export function pgVector(vector: number[]): string {
  if (vector.length !== EMBEDDING_DIMENSIONS || vector.some((value) => !Number.isFinite(value))) throw new Error('Invalid embedding dimensions');
  return `[${vector.join(',')}]`;
}
