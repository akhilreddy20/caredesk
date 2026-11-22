import { randomUUID } from 'node:crypto';
import { BadRequestException, HttpException } from '@nestjs/common';
import { CAPTURE_MAX_IMAGE_BYTES } from '@caredesk/shared';
import { describe, expect, it, vi } from 'vitest';
import { emptyExtraction } from '../extraction/extraction-output';
import type { PreparedText } from '../extraction/extractor';
import type { LocalRulesExtractor } from '../extraction/local-rules.extractor';
import { CAPTURE_MAX_ACTIVE_PREVIEWS, CaptureService, type CaptureImage } from './capture.service';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64');
const body = () => ({ selectionId: randomUUID(), channel: 'camera' });
function image(overrides: Partial<CaptureImage> = {}): CaptureImage {
  return { buffer: Buffer.from(PNG), originalname: 'photo.png', mimetype: 'image/png', size: PNG.length, ...overrides };
}
function prepared(overrides: Partial<PreparedText> = {}): PreparedText {
  return { text: 'Health insurance policy\nPolicy holder: Ramesh Kumar\nPolicy number: SECRET123456',
    reviewReasons: [], complete: true, ocrUsed: true, ocrConfidence: 0.92, ...overrides };
}
function setup(output = prepared()) {
  const prepare = vi.fn().mockResolvedValue(output);
  const fromPrepared = vi.fn().mockReturnValue({ data: { ...emptyExtraction(), doc_type: 'health_insurance',
    person_name: 'Ramesh Kumar', provider: 'Sensitive Provider', reference_last4: '3456', summary: 'Private summary', confidence: 0.83 },
  reviewReasons: [], attempts: 1, sourceText: 'Private raw source content', modeUsed: 'rules', externalAttempted: false, ocrUsed: true });
  const service = new CaptureService({ prepare, fromPrepared } as unknown as LocalRulesExtractor);
  return { service, prepare, fromPrepared };
}
function allZero(buffer: Buffer): boolean { return buffer.every((byte) => byte === 0); }

describe('ephemeral local photo preview', () => {
  it('returns only quality/type metadata for the supplied selection and clears the uploaded buffer', async () => {
    const { service, prepare, fromPrepared } = setup();
    const selected = body();
    const photo = image({ originalname: 'C:\\private\\Policy-123456789.png' });
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(() => { throw new Error('No network'); });
    try {
      const result = await service.preview('user-a', selected, photo);
      expect(result).toEqual({ ...selected, ocrConfidence: 0.92, quality: 'readable', docType: 'health_insurance',
        extractionConfidence: 0.83, reviewReasons: [], stored: false, aiBytesSent: 0 });
      expect(prepare).toHaveBeenCalledOnce();
      expect(fromPrepared).toHaveBeenCalledOnce();
      expect(prepare.mock.calls[0]?.[0]).toMatchObject({ kind: 'image', mimeType: 'image/png' });
      expect(prepare.mock.calls[0]?.[0].title).not.toContain('C:');
      expect(JSON.stringify(result)).not.toMatch(/Ramesh|Sensitive|SECRET|123456|3456|summary|sourceText|Policy/);
      expect(allZero(photo.buffer)).toBe(true);
      expect(fetch).not.toHaveBeenCalled();
    } finally { fetch.mockRestore(); }
  });
  it('preserves whatsapp only as the selected photo origin, without sending or storing anything', async () => {
    const { service } = setup();
    const request = { ...body(), channel: 'whatsapp' };
    expect(await service.preview('user-a', request, image())).toMatchObject({ ...request, stored: false, aiBytesSent: 0 });
  });
  it.each([0, 0.2, 0.699])('prompts retake below the OCR threshold: %s', async (ocrConfidence) => {
    const { service } = setup(prepared({ ocrConfidence }));
    expect(await service.preview('user-a', body(), image())).toMatchObject({ quality: 'retake', ocrConfidence, reviewReasons: ['ocr_low_confidence'] });
  });
  it('accepts the exact OCR threshold while keeping field uncertainty separate', async () => {
    const { service, fromPrepared } = setup(prepared({ ocrConfidence: 0.7 }));
    fromPrepared.mockReturnValue({ data: { ...emptyExtraction(), confidence: 0.2 }, reviewReasons: ['missing_expiry_date', 'low_confidence'] });
    expect(await service.preview('user-a', body(), image())).toMatchObject({ quality: 'readable', ocrConfidence: 0.7,
      extractionConfidence: 0.2, reviewReasons: ['extracted_fields_need_review'] });
  });
  it('uses weak field-evidence OCR confidence even when the document average is high', async () => {
    const { service, fromPrepared } = setup(prepared({ ocrConfidence: 0.95 }));
    fromPrepared.mockReturnValue({ data: { ...emptyExtraction(), confidence: 0.3, processing: { ocrConfidence: 0.4 } },
      reviewReasons: ['low_confidence'] });
    expect(await service.preview('user-a', body(), image())).toMatchObject({ quality: 'retake', ocrConfidence: 0.4,
      extractionConfidence: 0.3, reviewReasons: ['extracted_fields_need_review', 'ocr_low_confidence'] });
  });
  it('prompts retake for no readable text or an explicit low-OCR warning', async () => {
    const blank = setup(prepared({ text: '', ocrConfidence: null, ocrUsed: false, complete: false, reviewReasons: ['no_readable_text'] }));
    expect(await blank.service.preview('user-a', body(), image())).toMatchObject({ quality: 'retake', ocrConfidence: null });
    const warned = setup(prepared({ ocrConfidence: 0.9, reviewReasons: ['ocr_low_confidence'] }));
    expect((await warned.service.preview('user-a', body(), image())).quality).toBe('retake');
  });
  it.each(['ocr_disabled', 'ocr_unavailable', 'ocr_worker_unavailable', 'ocr_languages_unavailable', 'ocr_timeout', 'ocr_failed', 'ocr_output_limit'])
    ('reports installation/worker failure as unavailable, not retake: %s', async (reason) => {
      const { service } = setup(prepared({ text: '', ocrUsed: false, ocrConfidence: null, complete: false,
        reviewReasons: [reason, 'no_readable_text', 'manual_entry_required'] }));
      const result = await service.preview('user-a', body(), image());
      expect(result).toMatchObject({ quality: 'unavailable', ocrConfidence: null, docType: 'other', extractionConfidence: 0 });
      expect(result.reviewReasons).toContain(reason);
    });
  it('does not claim readability without a valid OCR confidence', async () => {
    for (const ocrConfidence of [null, Number.NaN, -1, 2]) {
      const { service } = setup(prepared({ ocrConfidence }));
      expect(await service.preview('user-a', body(), image())).toMatchObject({ quality: 'unavailable',
        ocrConfidence: null, reviewReasons: ['ocr_confidence_unavailable'] });
    }
  });
  it('drops arbitrary extractor messages rather than exposing personal text', async () => {
    const { service, fromPrepared } = setup();
    fromPrepared.mockReturnValue({ data: { ...emptyExtraction(), confidence: 0.5 },
      reviewReasons: ['Private account number 123456789', 'aadhaar_123456789012'] });
    const result = await service.preview('user-a', body(), image());
    expect(result.reviewReasons).toEqual(['extracted_fields_need_review']);
    expect(JSON.stringify(result)).not.toContain('123456789');
  });
  it('releases capacity and clears bytes when the OCR worker or parser throws', async () => {
    const { service, prepare, fromPrepared } = setup();
    const first = image();
    prepare.mockRejectedValueOnce(new Error('Private content must not be returned'));
    expect(await service.preview('user-a', body(), first)).toMatchObject({ quality: 'unavailable', reviewReasons: ['capture_processing_unavailable'] });
    expect(allZero(first.buffer)).toBe(true);
    const second = image();
    fromPrepared.mockImplementationOnce(() => { throw new Error('Private parser error'); });
    expect((await service.preview('user-a', body(), second)).quality).toBe('unavailable');
    expect(allZero(second.buffer)).toBe(true);
    expect((await service.preview('user-a', body(), image())).quality).toBe('readable');
  });
  it.each([
    {}, { selectionId: 'not-a-uuid', channel: 'camera' }, { selectionId: randomUUID(), channel: 'email' },
    { selectionId: randomUUID(), channel: 'camera', unexpected: 'not accepted' },
    { selectionId: [randomUUID(), randomUUID()], channel: 'camera' },
  ])('validates request fields strictly and clears uploaded bytes on rejection: %j', async (request) => {
    const { service, prepare } = setup();
    const photo = image();
    await expect(service.preview('user-a', request, photo)).rejects.toBeInstanceOf(BadRequestException);
    expect(allZero(photo.buffer)).toBe(true);
    expect(prepare).not.toHaveBeenCalled();
  });
  it('rejects a missing image', async () => {
    const { service, prepare } = setup();
    await expect(service.preview('user-a', body(), undefined)).rejects.toBeInstanceOf(BadRequestException);
    expect(prepare).not.toHaveBeenCalled();
  });
  it('rejects MIME mismatches, untrusted headers, oversized files and dimension bombs before OCR', async () => {
    const large = Buffer.alloc(CAPTURE_MAX_IMAGE_BYTES + 1, 1);
    const bomb = Buffer.from(PNG); bomb.writeUInt32BE(10001, 16);
    const tooManyPixels = Buffer.from(PNG); tooManyPixels.writeUInt32BE(5000, 16); tooManyPixels.writeUInt32BE(5000, 20);
    for (const photo of [image({ mimetype: 'image/jpeg' }), image({ mimetype: 'image/gif' }),
      image({ buffer: Buffer.from('%PDF-1.0 fake image'), size: 19 }), image({ buffer: large, size: large.length }),
      image({ buffer: bomb }), image({ buffer: tooManyPixels }), image({ size: PNG.length + 1 })]) {
      const { service, prepare } = setup();
      await expect(service.preview('user-a', body(), photo)).rejects.toBeInstanceOf(BadRequestException);
      expect(allZero(photo.buffer)).toBe(true);
      expect(prepare).not.toHaveBeenCalled();
    }
  });
  it('rejects an overlapping same-user preview without releasing the original request capacity', async () => {
    const { service, prepare } = setup();
    let resolve!: (value: PreparedText) => void;
    prepare.mockImplementationOnce(() => new Promise<PreparedText>((done) => { resolve = done; }));
    const firstPhoto = image();
    const first = service.preview('user-a', body(), firstPhoto);
    const overlapping = image();
    await expect(service.preview('user-a', body(), overlapping)).rejects.toMatchObject({ status: 429 });
    expect(allZero(overlapping.buffer)).toBe(true);
    expect(allZero(firstPhoto.buffer)).toBe(false);
    await expect(service.preview('user-a', body(), image())).rejects.toBeInstanceOf(HttpException);
    resolve(prepared()); await first;
    expect(allZero(firstPhoto.buffer)).toBe(true);
    expect((await service.preview('user-a', body(), image())).quality).toBe('readable');
  });
  it('caps active OCR across accounts and returns each response to its original selection', async () => {
    const { service, prepare } = setup();
    const finish: Array<(value: PreparedText) => void> = [];
    prepare.mockImplementation(() => new Promise<PreparedText>((resolve) => { finish.push(resolve); }));
    const requests = Array.from({ length: CAPTURE_MAX_ACTIVE_PREVIEWS }, () => body());
    const pending = requests.map((request, index) => service.preview(`user-${index}`, request, image()));
    await expect(service.preview('extra-user', body(), image())).rejects.toMatchObject({ status: 429 });
    finish.forEach((resolve) => resolve(prepared()));
    const results = await Promise.all(pending);
    expect(results.map((result) => result.selectionId)).toEqual(requests.map((request) => request.selectionId));
    prepare.mockResolvedValue(prepared());
    expect((await service.preview('extra-user', body(), image())).quality).toBe('readable');
  });
});
