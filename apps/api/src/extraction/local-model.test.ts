import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConfigService } from '@nestjs/config';
import { localModelOrigin, localJson, LocalModelClient, LocalModelError } from './local-model.client';
import { LocalModelExtractor } from './local-model.extractor';
import { RulesExtractor } from './rules.extractor';
import { parseDocumentText } from './text-parser';
import { validateModelExtraction } from './extraction-output';
import type { ExtractionInput } from './extractor';
import type { LocalOcrService } from './local-ocr.service';
import { buildLinks, type LinkDocument } from '../linking/linking.rules';

const source = 'Health insurance policy\nInsured person: Ramesh Kumar\nProvider: Star Health\nPolicy number: SH-123456789\nExpiry date: 15/12/2026';
const input: ExtractionInput = { kind: 'text', text: source, title: 'Policy', sourceType: 'drive', mimeType: 'text/plain' };
const ready = { origin: new URL('http://127.0.0.1:11434'), model: 'test-local', timeoutMs: 1000 };
const servers: Server[] = [];
async function server(handler: (request: IncomingMessage, response: ServerResponse) => void): Promise<string> {
  const instance = createServer(handler); servers.push(instance);
  await new Promise<void>((resolve) => instance.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(instance.address() as AddressInfo).port}`;
}
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }))); });

describe('local endpoint privacy boundary', () => {
  it.each(['https://api.anthropic.com', 'http://example.com:11434', 'http://192.168.1.2:11434', 'http://127.0.0.1.evil.test', 'http://user:password@127.0.0.1:11434', 'http://127.0.0.1:11434/path', 'http://127.0.0.1:11434/?x=1', 'http://0.0.0.0:11434', 'file:///tmp/model'])('rejects %s', (url) => {
    expect(() => localModelOrigin(url)).toThrow('local_model_endpoint_blocked');
  });
  it('pins localhost to a numeric loopback address', () => {
    expect(localModelOrigin('http://localhost:11434').hostname).toBe('127.0.0.1');
    expect(localModelOrigin('http://[::1]:11434').hostname).toBe('[::1]');
  });
  it('rejects redirects without following their target', async () => {
    const visited: string[] = [];
    const url = await server((req, res) => { visited.push(req.url!); res.writeHead(302, { Location: 'https://external.invalid' }); res.end(); });
    await expect(localJson(new URL(url), '/api/status', undefined, 1000)).rejects.toThrow('local_model_redirect_blocked');
    expect(visited).toEqual(['/api/status']);
  });
  it('does not send document text while Ollama cloud features are enabled', async () => {
    const paths: string[] = [];
    const url = await server((req, res) => { paths.push(req.url!); res.end(JSON.stringify({ cloud: { disabled: false } })); });
    await expect(new LocalModelClient(new ConfigService({ LOCAL_MODEL_URL: url })).assertReady()).rejects.toThrow('local_cloud_not_disabled');
    expect(paths).toEqual(['/api/status']);
  });
  it('rejects a cloud-backed alias before any document request', async () => {
    const paths: string[] = [];
    const url = await server((req, res) => { paths.push(req.url!); res.end(JSON.stringify(req.url === '/api/status' ? { cloud: { disabled: true } } : { remote_host: 'https://ollama.com', remote_model: 'cloud-model' })); });
    await expect(new LocalModelClient(new ConfigService({ LOCAL_MODEL_URL: url })).assertReady()).rejects.toThrow('local_cloud_model_blocked');
    expect(paths).toEqual(['/api/status', '/api/show']);
  });
  it('blocks a cloud model name before even contacting loopback', async () => {
    await expect(new LocalModelClient(new ConfigService({ LOCAL_MODEL_NAME: 'large-model:cloud' })).assertReady()).rejects.toThrow('local_cloud_model_blocked');
  });
  it('bounds HTTP response bytes and elapsed time', async () => {
    const url = await server((req, res) => { if (req.url === '/api/status') res.end('x'.repeat(1_000_001)); });
    await expect(localJson(new URL(url), '/api/status', undefined, 1000)).rejects.toThrow('local_model_output_limit');
    await expect(localJson(new URL(url), '/api/show', {}, 10)).rejects.toThrow('local_model_timeout');
  });
});

describe('local extraction validates outputs and records honest fallbacks', () => {
  it('returns validated local fields and never invokes an external provider', async () => {
    const client = { assertReady: vi.fn().mockResolvedValue(ready), generate: vi.fn().mockResolvedValue(parseDocumentText(source).data) };
    const result = await new LocalModelExtractor(new RulesExtractor(new ConfigService()), client as unknown as LocalModelClient).extract(input);
    expect(result.modeUsed).toBe('local'); expect(result.externalAttempted).toBe(false);
    expect(result.data.reference_last4).toBe('6789'); expect(JSON.stringify(result)).not.toContain('SH-123456789');
  });
  it('retries invalid JSON/schema exactly once and accepts a grounded second output', async () => {
    const generate = vi.fn().mockRejectedValueOnce(new LocalModelError('local_model_invalid_response')).mockResolvedValue(parseDocumentText(source).data);
    const client = { assertReady: vi.fn().mockResolvedValue(ready), generate };
    const result = await new LocalModelExtractor(new RulesExtractor(new ConfigService()), client as unknown as LocalModelClient).extract(input);
    expect(result).toMatchObject({ modeUsed: 'local', attempts: 2 }); expect(generate).toHaveBeenCalledTimes(2);
  });
  it('does not retry transport failures and marks the rules fallback explicitly', async () => {
    const generate = vi.fn().mockRejectedValue(new LocalModelError('local_model_timeout'));
    const client = { assertReady: vi.fn().mockResolvedValue(ready), generate };
    const result = await new LocalModelExtractor(new RulesExtractor(new ConfigService()), client as unknown as LocalModelClient).extract(input);
    expect(result).toMatchObject({ modeUsed: 'rules', unavailableReason: 'local_model_timeout', attempts: 1 });
    expect(result.reviewReasons).toContain('local_model_timeout'); expect(generate).toHaveBeenCalledTimes(1);
  });
  it('does not claim local model accuracy when the endpoint is unavailable', async () => {
    const client = { assertReady: vi.fn().mockRejectedValue(new LocalModelError('local_model_unavailable')), generate: vi.fn() };
    const result = await new LocalModelExtractor(new RulesExtractor(new ConfigService()), client as unknown as LocalModelClient).extract(input);
    expect(result).toMatchObject({ modeUsed: 'rules', unavailableReason: 'local_model_unavailable' });
    expect(result.data.confidence).toBeLessThan(0.7); expect(client.generate).not.toHaveBeenCalled();
  });
  it('rejects invented quotes, unsupported person values and cropped historical dates', () => {
    const valid = parseDocumentText(source).data;
    expect(() => validateModelExtraction({ ...valid, evidence: [...valid.evidence, { field: 'summary', quote: 'not in source' }] }, source)).toThrow();
    expect(() => validateModelExtraction({ ...valid, person_name: 'Someone Else' }, source)).toThrow('model_field_not_grounded');
    expect(() => validateModelExtraction(valid, source.replace('Expiry date:', 'Previous policy Expiry date:'))).toThrow('model_historical_date');
  });
  it.each([
    ['expiry_date', 'Payment due date: 15/12/2026'],
    ['due_date', 'Issue date: 15/12/2026'],
    ['coverage_start_date', 'Issue date: 15/12/2026'],
    ['issue_date', 'Policy expiry date: 15/12/2026'],
  ] as const)('rejects %s supplied by a differently labelled date', (field, quote) => {
    const facts = parseDocumentText(source).data;
    const modified = { ...facts, [field]: '2026-12-15', evidence: [...facts.evidence.filter((entry) => entry.field !== field), { field, quote }] };
    expect(() => validateModelExtraction(modified, `${source}\n${quote}`)).toThrow('model_date_role_unproven');
  });
  it('does not take another column date from a quote containing several labelled dates', () => {
    const quote = 'Issue date: 01/01/2026 Expiry date: 31/12/2026 Payment due date: 15/12/2026';
    const facts = parseDocumentText(source).data;
    const modified = { ...facts, evidence: [...facts.evidence.filter((entry) => entry.field !== 'expiry_date'), { field: 'expiry_date' as const, quote }] };
    expect(() => validateModelExtraction(modified, `${source}\n${quote}`)).toThrow('model_date_role_unproven');
  });
  it('accepts a correctly labelled date split across two source lines', () => {
    const split = source.replace('Expiry date: 15/12/2026', 'Expiry date:\n15/12/2026');
    expect(validateModelExtraction(parseDocumentText(split).data, split).expiry_date).toBe('2026-12-15');
  });
  it('caps local model confidence at the confidence of its OCR source', async () => {
    const ocr = { recognize: vi.fn().mockResolvedValue({ text: source, confidence: 0.75, complete: true, reviewReasons: [] }) };
    const client = { assertReady: vi.fn().mockResolvedValue(ready), generate: vi.fn().mockResolvedValue({ ...parseDocumentText(source).data, confidence: 0.99 }) };
    const result = await new LocalModelExtractor(new RulesExtractor(new ConfigService(), ocr as unknown as LocalOcrService), client as unknown as LocalModelClient).extract({ ...input, kind: 'image' });
    expect(result).toMatchObject({ modeUsed: 'local', ocrUsed: true });
    expect(result.data.confidence).toBe(0.75);
  });
  it('rejects a date beneath a separate historical heading', () => {
    const facts = parseDocumentText(source).data;
    expect(() => validateModelExtraction(facts, source.replace('Expiry date:', 'Previous policy\nExpiry date:'))).toThrow('model_date_role_unproven');
  });
  it('does not treat sum insured as an amount payable', () => {
    const facts = parseDocumentText(source).data;
    const quote = 'Sum insured: Rs. 5 lakh';
    expect(() => validateModelExtraction({ ...facts, amount: { value: 500000, currency: 'INR' }, evidence: [...facts.evidence, { field: 'amount', quote }] }, `${source}\n${quote}`)).toThrow('model_amount_not_grounded');
  });
  it('requires document-type evidence and refuses a conflict with explicit classification', () => {
    const facts = parseDocumentText(source).data;
    expect(() => validateModelExtraction({ ...facts, evidence: facts.evidence.filter((entry) => entry.field !== 'doc_type') }, source)).toThrow('model_field_without_evidence');
    expect(() => validateModelExtraction({ ...facts, doc_type: 'motor_insurance' }, source)).toThrow('model_document_type_conflict');
  });
  it('does not treat a substring inside another person name as the extracted person', () => {
    const text = 'Lab report\nPatient name: Ramesh';
    const facts = parseDocumentText(text).data;
    expect(() => validateModelExtraction({ ...facts, person_name: 'Ram' }, text)).toThrow('model_field_not_grounded');
    const covered = `${source}\nCovered persons: Ramesh Kumar`;
    expect(() => validateModelExtraction({ ...parseDocumentText(covered).data, covered_persons: ['Ram'] }, covered)).toThrow('model_field_not_grounded');
  });
  it('replaces invented model prose with a local summary and removes unlabelled product evidence', () => {
    const text = `${source}\nAn agent mentioned Infinity Platinum coverage.`;
    const fields = parseDocumentText(text).data;
    const result = validateModelExtraction({ ...fields, summary: 'Infinity Platinum covers the whole family forever.',
      evidence: [...fields.evidence, { field: 'summary', quote: 'An agent mentioned Infinity Platinum coverage.' },
        { field: 'product_name', quote: 'An agent mentioned Infinity Platinum coverage.' }] }, text);
    expect(result.summary).toBe('health insurance document.');
    expect(result.evidence.some((entry) => entry.field === 'summary' || entry.field === 'product_name')).toBe(false);
    expect(JSON.stringify(result)).not.toContain('Infinity Platinum');
  });
  it('preserves product terms only from explicit source labels and cannot link two invented product summaries', () => {
    const policyText = source.replace('Policy number: SH-123456789\n', '');
    const noticeText = 'Renewal notice\nInsured person: Ramesh Kumar\nProvider: Star Health\nPremium due: Rs. 500\nPayment due date: 10/12/2026';
    const doc = (itemId: string, sourceType: 'drive' | 'gmail', text: string): LinkDocument => ({
      itemId, userId: 'same-user', memberId: 'same-member', sourceType, coveredMemberIds: [], status: 'done',
      fields: validateModelExtraction({ ...parseDocumentText(text).data, summary: 'Infinity Platinum plan for the whole family.' }, text),
    });
    const ungrounded = [doc('policy', 'drive', policyText), doc('notice', 'gmail', noticeText)];
    expect(buildLinks(ungrounded)).toEqual([]);
    const supported = [doc('policy', 'drive', `${policyText}\nProduct: Infinity Platinum`),
      doc('notice', 'gmail', `${noticeText}\nProduct: Infinity Platinum`)];
    expect(supported[0]!.fields.summary).toBe('health insurance: Infinity Platinum.');
    expect(supported[1]!.fields.evidence).toContainEqual({ field: 'product_name', quote: 'Product: Infinity Platinum' });
    expect(buildLinks(supported)).toHaveLength(1);
  });
});
