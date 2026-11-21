import { describe, expect, it, vi } from 'vitest';
import { ConfigService } from '@nestjs/config';
import { parseTesseractTsv, supportedRasterDimensions } from './ocr';
import { LocalOcrService } from './local-ocr.service';
import { LocalRulesExtractor } from './local-rules.extractor';
import type { ExtractionInput } from './extractor';

const image: ExtractionInput = { kind: 'image', sourceType: 'drive', mimeType: 'image/png', title: 'Scan', data: Buffer.from('invalid') };
function png(width: number, height: number): Buffer {
  const data = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(data);
  data.write('IHDR', 12, 'ascii'); data.writeUInt32BE(width, 16); data.writeUInt32BE(height, 20);
  return data;
}

describe('local OCR limits and text reconstruction', () => {
  it('preserves Hindi/English line order and measures returned word confidence', () => {
    const tsv = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n' +
      '5\t1\t1\t1\t1\t1\t0\t0\t1\t1\t90\tनाम:\n' +
      '5\t1\t1\t1\t1\t2\t0\t0\t1\t1\t90\tरमेश\n' +
      '5\t1\t1\t1\t2\t1\t0\t0\t1\t1\t90\tExpiry:\n' +
      '5\t1\t1\t1\t2\t2\t0\t0\t1\t1\t90\t15/12/2026\n';
    const result = parseTesseractTsv(tsv, 1000);
    expect(result.text).toBe('नाम: रमेश\nExpiry: 15/12/2026');
    expect(result.confidence).toBeCloseTo(0.9);
    expect(parseTesseractTsv(tsv, 5)).toMatchObject({ truncated: true, text: 'नाम: ' });
  });
  it('rejects invalid confidence and structural TSV rows', () => {
    expect(parseTesseractTsv('1\t1\t1\t1\t1\t1\t0\t0\t1\t1\t-1\tSecret\n5\t1\t1\t1\t1\t1\t0\t0\t1\t1\t101\tBad', 100)).toEqual({ text: '', confidence: 0, truncated: false, locations: [] });
  });
  it('bounds raster dimensions before native decoding', () => {
    expect(supportedRasterDimensions(png(2480, 3508))).toEqual({ width: 2480, height: 3508 });
    expect(supportedRasterDimensions(png(10000, 10000))).toBeNull();
    expect(supportedRasterDimensions(png(0, 100))).toBeNull();
    expect(supportedRasterDimensions(Buffer.from('not an image'))).toBeNull();
  });
  it('accepts supported JPEG size headers and rejects incomplete ones', () => {
    const bytes = Buffer.from([255, 216, 255, 192, 0, 8, 8, 1, 44, 2, 88, 1]);
    expect(supportedRasterDimensions(bytes)).toEqual({ width: 600, height: 300 });
    expect(supportedRasterDimensions(bytes.subarray(0, 9))).toBeNull();
  });
  it('keeps disabled, missing and oversized input under review without spawning', async () => {
    expect((await new LocalOcrService(new ConfigService({ OCR_ENABLED: false })).recognize(image)).reviewReasons).toContain('ocr_disabled');
    expect((await new LocalOcrService(new ConfigService()).recognize({ ...image, data: undefined })).reviewReasons).toContain('ocr_input_unavailable');
    expect((await new LocalOcrService(new ConfigService({ GOOGLE_DOWNLOAD_MAX_BYTES: 1 })).recognize(image)).reviewReasons).toContain('ocr_input_limit');
    expect((await new LocalOcrService(new ConfigService()).recognize(image)).reviewReasons).toContain('ocr_image_dimensions_unsupported');
  });
  it('can complete a scan from local OCR and returns bounded masked source text', async () => {
    const text = 'Health insurance policy\nInsured person: Ramesh Kumar\nProvider: Star Health\nPolicy number: SH-123456789\nPolicy expiry date: 15/12/2026\n' + 'Additional details. '.repeat(40);
    const ocr = { recognize: vi.fn().mockResolvedValue({ text, confidence: 0.95, complete: true, reviewReasons: [] }) };
    const rules = new LocalRulesExtractor(new ConfigService(), ocr as unknown as LocalOcrService);
    const result = await rules.extract(image);
    expect(result.reviewReasons).toEqual([]);
    expect(result.data).toMatchObject({ person_name: 'Ramesh Kumar', expiry_date: '2026-12-15', reference_last4: '6789' });
    expect(result.ocrUsed).toBe(true);
    expect(result.sourceText!.length).toBeGreaterThan(500);
    expect(result.sourceText).not.toContain('SH-123456789');
  });
  it('partial or uncertain OCR never establishes complete coverage', async () => {
    const ocr = { recognize: vi.fn().mockResolvedValue({ text: 'Health insurance policy\nInsured person: Ramesh\nExpiry date: 15/12/2026', confidence: 0.95, complete: false, reviewReasons: ['ocr_page_limit'] }) };
    const result = await new LocalRulesExtractor(new ConfigService(), ocr as unknown as LocalOcrService).extract(image);
    expect(result.data.expiry_date).toBe('2026-12-15');
    expect(result.data.confidence).toBeLessThan(0.7);
    expect(result.reviewReasons).toContain('ocr_page_limit');
    expect(result.reviewReasons).toContain('manual_entry_required');
  });
});
