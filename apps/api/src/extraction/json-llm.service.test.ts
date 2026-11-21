import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';
import { extractionOutputSchema } from '@caredesk/shared';

const { create, construct } = vi.hoisted(() => ({ create: vi.fn(), construct: vi.fn() }));
vi.mock('@anthropic-ai/sdk', () => ({ default: class Anthropic { messages = { create }; constructor(options: unknown) { construct(options); } } }));
import { InvalidLlmOutputError, JsonLlmService } from './json-llm.service';

const response = (text: string, stop_reason = 'end_turn') => ({ content: [{ type: 'text', text }], stop_reason });
const service = () => new JsonLlmService(new ConfigService({ ANTHROPIC_API_KEY: 'synthetic-test-key', LLM_TIMEOUT_MS: 1234 }));
const request = () => ({ system: 'Only extract facts', text: 'Synthetic document', schema: z.object({ answer: z.number().int().min(1) }).strict() });

beforeEach(() => { create.mockReset(); construct.mockReset(); });

describe('native JSON LLM adapter', () => {
  it('uses native structured output and validates the typed result', async () => {
    create.mockResolvedValue(response('{"answer":1}'));
    await expect(service().generate(request())).resolves.toEqual({ answer: 1 });
    expect(construct).toHaveBeenCalledWith(expect.objectContaining({ maxRetries: 0, timeout: 1234 }));
    expect(create.mock.calls[0]![0]).toMatchObject({ model: 'claude-sonnet-4-6', output_config: { format: { type: 'json_schema', schema: { additionalProperties: false } } } });
  });
  it('retries invalid JSON once, then succeeds', async () => {
    create.mockResolvedValueOnce(response('{bad JSON')).mockResolvedValueOnce(response('{"answer":2}'));
    const onAttempt = vi.fn();
    await expect(service().generate({ ...request(), onAttempt })).resolves.toEqual({ answer: 2 });
    expect(onAttempt.mock.calls).toEqual([[1], [2]]);
    expect(create).toHaveBeenCalledTimes(2);
  });
  it('retries schema violations and stops after two attempts', async () => {
    create.mockResolvedValue(response('{"answer":0,"unknown":"ignored?"}'));
    await expect(service().generate(request())).rejects.toBeInstanceOf(InvalidLlmOutputError);
    expect(create).toHaveBeenCalledTimes(2);
  });
  it('does not bypass custom date-evidence validation', async () => {
    const unsupportedDate = { doc_type: 'lab_report', person_name: null, provider: null, reference_last4: null, amount: null, issue_date: '2026-11-20', expiry_date: null, due_date: null, covered_persons: [], vehicle_reg: null, summary: 'A report.', confidence: 0.9, evidence: [] };
    create.mockResolvedValue(response(JSON.stringify(unsupportedDate)));
    await expect(service().generate({ ...request(), schema: extractionOutputSchema })).rejects.toBeInstanceOf(InvalidLlmOutputError);
    expect(create).toHaveBeenCalledTimes(2);
  });
  it('sends image and PDF bytes as base64 content blocks without uploading files', async () => {
    create.mockResolvedValue(response('{"answer":1}'));
    const imageBytes = Buffer.from('synthetic image');
    await service().generate({ ...request(), media: { mimeType: 'image/png', data: imageBytes } });
    expect(create.mock.calls[0]![0].messages[0].content[0]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: imageBytes.toString('base64') } });
    await service().generate({ ...request(), media: { mimeType: 'application/pdf', data: imageBytes } });
    expect(create.mock.calls[1]![0].messages[0].content[0]).toEqual({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: imageBytes.toString('base64') } });
  });
  it('returns a safe error without leaking provider request data', async () => {
    create.mockRejectedValue({ status: 500, message: 'API SECRET document body' });
    await expect(service().generate(request())).rejects.toThrow('language model service is unavailable');
    expect(create).toHaveBeenCalledTimes(1);
  });
  it('does not treat a model refusal as valid JSON or silently fake a response', async () => {
    create.mockResolvedValue(response('I cannot process this', 'refusal'));
    await expect(service().generate(request())).rejects.toThrow('Review it manually');
    expect(create).toHaveBeenCalledTimes(1);
  });
  it('allows the application to boot without a key but fails the processing call', async () => {
    const noKey = new JsonLlmService(new ConfigService({ ANTHROPIC_API_KEY: '' }));
    await expect(noKey.generate(request())).rejects.toThrow('ANTHROPIC_API_KEY');
    expect(create).not.toHaveBeenCalled();
  });
});
