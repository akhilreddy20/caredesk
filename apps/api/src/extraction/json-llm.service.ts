import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import type { Message, MessageCreateParamsNonStreaming, ContentBlockParam } from '@anthropic-ai/sdk/resources/messages';
import type { z } from 'zod';

export interface JsonLlmRequest<T> {
  system: string;
  text: string;
  schema: z.ZodType<T>;
  media?: { mimeType: string; data: Buffer };
  maxTokens?: number;
  onAttempt?: (attempt: number) => void;
}

export class InvalidLlmOutputError extends Error {
  readonly code = 'invalid_llm_output';
  constructor() { super('The model returned invalid structured data after two attempts.'); }
}

export class LlmProviderError extends Error {
  readonly code = 'llm_provider_error';
  constructor(message = 'The language model service is unavailable. Retry the item later.') { super(message); }
}

/** Stateless provider adapter. It never logs requests, responses, tokens, or media bytes. */
@Injectable()
export class JsonLlmService {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  private createClient(): Anthropic {
    const key = this.config.get<string>('ANTHROPIC_API_KEY');
    if (!key) throw new ServiceUnavailableException('ANTHROPIC_API_KEY is required for document processing.');
    return new Anthropic({
      apiKey: key,
      maxRetries: 0, // BullMQ owns transport retries; validation gets exactly one local retry.
      timeout: this.config.get<number>('LLM_TIMEOUT_MS', 60_000),
    });
  }

  async generate<T>(request: JsonLlmRequest<T>): Promise<T> {
    const client = this.createClient();
    const format = zodOutputFormat(request.schema);
    // Native JSON grammar cannot express every Unicode regexp. Local Zod checks
    // remain authoritative and still enforce all patterns, evidence, and limits.
    const cleanSchema = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(cleanSchema);
      if (!value || typeof value !== 'object') return value;
      return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'pattern').map(([key, child]) => [key, cleanSchema(child)]));
    };
    const schema = cleanSchema(format.schema) as Record<string, unknown>;
    const model = this.config.get<string>('ANTHROPIC_MODEL', 'claude-sonnet-4-6');

    for (let attempt = 1; attempt <= 2; attempt += 1) {
      request.onAttempt?.(attempt);
      const content: ContentBlockParam[] = [];
      if (request.media) {
        const data = request.media.data.toString('base64');
        if (request.media.mimeType === 'application/pdf') {
          content.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } });
        } else if (request.media.mimeType === 'image/jpeg' || request.media.mimeType === 'image/png') {
          content.push({ type: 'image', source: { type: 'base64', media_type: request.media.mimeType, data } });
        } else {
          throw new LlmProviderError('This document format cannot be sent as vision input.');
        }
      }
      content.push({ type: 'text', text: request.text + (attempt === 2
        ? '\n\nThe previous output did not pass JSON/schema/evidence validation. Return a corrected, source-grounded JSON object. Missing or unsupported facts must be null. Do not guess.'
        : '') });
      const params: MessageCreateParamsNonStreaming = {
        model,
        max_tokens: Math.min((request.maxTokens ?? 4096) * attempt, 8192),
        system: request.system,
        messages: [{ role: 'user', content }],
        output_config: { format: { type: 'json_schema', schema } },
      };
      let response: Message;
      try { response = await client.messages.create(params); }
      catch (error) {
        const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined;
        if (status === 401 || status === 403) throw new LlmProviderError('The language model credentials or model access need attention.');
        throw new LlmProviderError();
      }
      if (!('content' in response)) throw new LlmProviderError();
      if (response.stop_reason === 'refusal') throw new LlmProviderError('The language model could not process this document. Review it manually.');
      const raw = response.content.filter((block) => block.type === 'text').map((block) => block.text).join('\n');
      try {
        const parsed: unknown = JSON.parse(raw);
        const validated = request.schema.safeParse(parsed);
        if (validated.success) return validated.data;
      } catch { /* Retry validation once; never include source/model content in an error. */ }
    }
    throw new InvalidLlmOutputError();
  }
}
