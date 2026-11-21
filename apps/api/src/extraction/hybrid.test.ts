import { describe, expect, it, vi } from 'vitest';
import { ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RulesExtractor } from './rules.extractor';
import { HybridExtractor } from './hybrid.extractor';
import { ExtractionService } from './extraction.service';
import { parseDocumentText } from './text-parser';
import { RedactorService } from '../privacy/redactor.service';
import type { PrivacyService } from '../privacy/privacy.service';
import type { ExternalAiGateway } from '../privacy/external-ai.gateway';
import { ExternalAiDispatchError } from '../privacy/external-ai.gateway';
import type { LocalOcrService } from './local-ocr.service';
import type { ExtractionInput } from './extractor';

const context = { userId: '11111111-1111-4111-8111-111111111111', itemId: '22222222-2222-4222-8222-222222222222', contentVersion: 'revision-1', correctionVersion: 0 };
const source = 'Health insurance policy\nInsured person: Ramesh Kumar\nProvider: Star Health\nPolicy number: SH-123456789\nExpiry date: 15/12/2026';
const input: ExtractionInput = { kind: 'text', text: source, title: 'Policy for Ramesh Kumar', sourceType: 'drive', mimeType: 'text/plain', context };
function harness(threshold = 0.7, rules?: RulesExtractor) {
  const config = new ConfigService({ HYBRID_CONFIDENCE_THRESHOLD: threshold });
  const privacy = { getKnownNames: vi.fn().mockResolvedValue(['Ramesh Kumar']) };
  const redactor = new RedactorService();
  const external = { extract: vi.fn() };
  return { privacy, redactor, external, service: new HybridExtractor(config, rules ?? new RulesExtractor(config), privacy as unknown as PrivacyService, redactor, external as unknown as ExternalAiGateway) };
}

describe('hybrid extraction is rules first and consent guarded', () => {
  it('does not prepare or send data when rules meet the threshold', async () => {
    const { service, external, privacy } = harness();
    const result = await service.extract(input);
    expect(result.modeUsed).toBe('rules'); expect(result.data.confidence).toBeGreaterThanOrEqual(0.7);
    expect(external.extract).not.toHaveBeenCalled(); expect(privacy.getKnownNames).not.toHaveBeenCalled();
  });
  it('sends only an opaque redacted payload to the consent gateway', async () => {
    const { service, external, redactor } = harness(0.99);
    external.extract.mockImplementation(async (_context, payload) => {
      redactor.assertRedacted(payload);
      expect(payload.text).not.toContain('Ramesh Kumar'); expect(payload.text).not.toContain('SH-123456789');
      expect(Object.keys(payload)).toEqual(['text', 'redactionCount']);
      return parseDocumentText(source).data;
    });
    const result = await service.extract(input);
    expect(external.extract).toHaveBeenCalledTimes(1);
    expect(external.extract.mock.calls[0]![0]).toEqual(context);
    expect(result).toMatchObject({ modeUsed: 'hybrid', externalAttempted: true });
    expect(JSON.stringify(result)).not.toContain('SH-123456789');
  });
  it('keeps rules output and requests review when consent is off or approval absent', async () => {
    const { service, external } = harness(0.99);
    external.extract.mockRejectedValue(new ForbiddenException('External AI is not allowed.'));
    const result = await service.extract(input);
    expect(result).toMatchObject({ modeUsed: 'rules', externalAttempted: false, unavailableReason: 'external_ai_not_approved' });
    expect(result.reviewReasons).toContain('external_ai_not_approved');
  });
  it('does not make even a gateway attempt without an owned document context', async () => {
    const { service, external } = harness(0.99);
    const result = await service.extract({ ...input, context: undefined });
    expect(result.unavailableReason).toBe('external_ai_not_approved'); expect(external.extract).not.toHaveBeenCalled();
  });
  it('refuses to send partial OCR or truncated source text', async () => {
    const config = new ConfigService({ EXTRACT_MAX_INPUT_CHARS: 50 });
    const { service, external } = harness(0.99, new RulesExtractor(config));
    expect((await service.extract(input)).unavailableReason).toBe('hybrid_incomplete_input');
    expect(external.extract).not.toHaveBeenCalled();
    const ocr = { recognize: vi.fn().mockResolvedValue({ text: source, confidence: 0.9, complete: false, reviewReasons: ['ocr_page_limit'] }) };
    const partial = harness(0.99, new RulesExtractor(new ConfigService(), ocr as unknown as LocalOcrService));
    expect((await partial.service.extract({ ...input, kind: 'pdf' })).unavailableReason).toBe('hybrid_incomplete_input');
    expect(partial.external.extract).not.toHaveBeenCalled();
  });
  it('does not retry an invalid external response with another paid send', async () => {
    const { service, external } = harness(0.99);
    external.extract.mockResolvedValue({ unexpected: 'schema does not match' });
    const result = await service.extract(input);
    expect(result).toMatchObject({ modeUsed: 'rules', externalAttempted: true, unavailableReason: 'external_ai_invalid_response' });
    expect(external.extract).toHaveBeenCalledTimes(1);
  });
  it('reports a real attempted send even if the provider fails afterward', async () => {
    const { service, external } = harness(0.99);
    external.extract.mockRejectedValue(new ExternalAiDispatchError(true));
    const result = await service.extract(input);
    expect(result).toMatchObject({ modeUsed: 'rules', externalAttempted: true, unavailableReason: 'external_ai_unavailable', attempts: 2 });
    expect(external.extract).toHaveBeenCalledTimes(1);
  });
  it('caps external model confidence at the confidence of locally recovered scan text', async () => {
    const ocr = { recognize: vi.fn().mockResolvedValue({ text: source, confidence: 0.75, complete: true, reviewReasons: [] }) };
    const { service, external } = harness(0.9, new RulesExtractor(new ConfigService(), ocr as unknown as LocalOcrService));
    external.extract.mockResolvedValue({ ...parseDocumentText(source).data, confidence: 0.99 });
    const result = await service.extract({ ...input, kind: 'image' });
    expect(result).toMatchObject({ modeUsed: 'hybrid', ocrUsed: true }); expect(result.data.confidence).toBe(0.75);
  });
  it('does not treat filename facts as evidence', async () => {
    const { service, external } = harness(0.99);
    const fields = parseDocumentText(source).data;
    external.extract.mockResolvedValue({ ...fields, expiry_date: '2027-01-01', evidence: fields.evidence.map((entry) => entry.field === 'expiry_date' ? { ...entry, quote: 'Expiry date: 01/01/2027' } : entry) });
    const result = await service.extract({ ...input, title: 'Expiry date: 01/01/2027' });
    expect(result.modeUsed).toBe('rules'); expect(result.data.expiry_date).toBe('2026-12-15');
  });
  it('standalone evaluators cannot bypass absent DB-backed consent services', async () => {
    const result = await new ExtractionService(new ConfigService({ EXTRACTION_MODE: 'hybrid' })).extract(input);
    expect(result).toMatchObject({ modeUsed: 'rules', externalAttempted: false, unavailableReason: 'external_ai_not_approved' });
  });
});
