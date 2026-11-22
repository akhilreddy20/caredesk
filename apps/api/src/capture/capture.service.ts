import { BadRequestException, HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { CAPTURE_MAX_IMAGE_BYTES, capturePreviewRequestSchema, docTypeSchema,
  type CapturePreviewRequest, type CapturePreviewResult } from '@caredesk/shared';
import { maskSensitiveText } from '../common/privacy';
import type { ExtractionInput, PreparedText } from '../extraction/extractor';
import { LocalRulesExtractor } from '../extraction/local-rules.extractor';
import { supportedRasterDimensions } from '../extraction/ocr';

export interface CaptureImage {
  buffer: Buffer;
  mimetype: string;
  originalname: string;
  size: number;
}
export const CAPTURE_MAX_ACTIVE_PREVIEWS = 4;
const MIME_TYPES = new Set(['image/png', 'image/jpeg']);
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const UNAVAILABLE_REASONS = new Set([
  'ocr_disabled', 'ocr_unavailable', 'ocr_worker_unavailable', 'ocr_languages_unavailable', 'ocr_timeout',
  'ocr_failed', 'ocr_output_limit', 'ocr_input_limit', 'ocr_input_unavailable', 'ocr_unsupported_input',
  'ocr_invalid_request', 'ocr_confidence_unavailable', 'capture_processing_unavailable',
]);
const QUALITY_REASONS = new Set([
  ...UNAVAILABLE_REASONS, 'ocr_low_confidence', 'no_readable_text', 'manual_entry_required',
  'ocr_image_dimensions_unsupported', 'ocr_text_truncated', 'ocr_page_limit', 'ocr_page_dimensions_unsupported',
  'ocr_page_render_failed', 'input_truncated', 'extracted_fields_need_review',
]);

/** No arbitrary extractor text is returned in a quality response. */
function safeReasons(reasons: readonly string[]): string[] {
  const known = reasons.filter((reason) => QUALITY_REASONS.has(reason));
  if (reasons.some((reason) => !QUALITY_REASONS.has(reason))) known.push('extracted_fields_need_review');
  return [...new Set(known)];
}

function fraction(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1 ? value : null;
}

function validateImage(image: CaptureImage | undefined): asserts image is CaptureImage {
  if (!image || !Buffer.isBuffer(image.buffer) || !image.buffer.length) {
    throw new BadRequestException('Choose one JPEG or PNG image.');
  }
  if (image.buffer.length > CAPTURE_MAX_IMAGE_BYTES || image.size !== image.buffer.length) {
    throw new BadRequestException('The image must be no larger than 10 MiB.');
  }
  const png = image.buffer.length >= PNG_SIGNATURE.length && image.buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE);
  const jpeg = image.buffer.length >= 3 && image.buffer[0] === 255 && image.buffer[1] === 216 && image.buffer[2] === 255;
  if (!MIME_TYPES.has(image.mimetype) || (image.mimetype === 'image/png' ? !png : !jpeg)) {
    throw new BadRequestException('The image bytes must match a JPEG or PNG file.');
  }
  if (!supportedRasterDimensions(image.buffer)) {
    throw new BadRequestException('Choose a valid JPEG or PNG no larger than 20 megapixels and 10,000 pixels on either side.');
  }
}

function inputFor(image: CaptureImage): ExtractionInput {
  const name = maskSensitiveText(image.originalname.replace(/^.*[\\/]/u, '').replace(/[\u0000-\u001f\u007f]/gu, ' ').slice(0, 120));
  return { kind: 'image', sourceType: 'drive', title: name || 'Photo preview', mimeType: image.mimetype, data: image.buffer };
}

function unavailable(request: CapturePreviewRequest, reason: string): CapturePreviewResult {
  return { ...request, ocrConfidence: null, quality: 'unavailable', docType: 'other', extractionConfidence: 0,
    reviewReasons: safeReasons([reason]), stored: false, aiBytesSent: 0 };
}

@Injectable()
export class CaptureService {
  private readonly activeUsers = new Set<string>();
  constructor(@Inject(LocalRulesExtractor) private readonly extractor: LocalRulesExtractor) {}

  /** In-memory preflight. No database, queue, original-file store or external service is used. */
  async preview(userId: string, body: unknown, image: CaptureImage | undefined): Promise<CapturePreviewResult> {
    let acquired = false;
    try {
      const parsed = capturePreviewRequestSchema.safeParse(body);
      if (!parsed.success) throw new BadRequestException('Provide one selectionId UUID and a camera or whatsapp channel.');
      validateImage(image);
      if (this.activeUsers.has(userId)) throw new HttpException('A photo check is already running for your account. Wait for it to finish.', HttpStatus.TOO_MANY_REQUESTS);
      if (this.activeUsers.size >= CAPTURE_MAX_ACTIVE_PREVIEWS) throw new HttpException('Photo checks are busy. Try again shortly.', HttpStatus.TOO_MANY_REQUESTS);
      this.activeUsers.add(userId); acquired = true;
      const input = inputFor(image);
      let prepared: PreparedText;
      let extracted: ReturnType<LocalRulesExtractor['fromPrepared']>;
      try {
        prepared = await this.extractor.prepare(input);
        extracted = this.extractor.fromPrepared(prepared, input);
      } catch {
        // Parser/worker exceptions may contain personal source text. Expose only
        // a fixed availability reason and never log the exception or request.
        return unavailable(parsed.data, 'capture_processing_unavailable');
      }
      const reviewReasons = safeReasons([...prepared.reviewReasons, ...extracted.reviewReasons]);
      if (reviewReasons.some((reason) => UNAVAILABLE_REASONS.has(reason))) {
        return { ...unavailable(parsed.data, 'capture_processing_unavailable'), reviewReasons };
      }
      const aggregateConfidence = fraction(prepared.ocrConfidence);
      const evidenceConfidence = fraction(extracted.data.processing?.ocrConfidence);
      // A strong document average must not conceal a weak line that supplies an
      // extracted field. Other field ambiguity remains separate from image quality.
      const ocrConfidence = aggregateConfidence === null ? null
        : Math.min(aggregateConfidence, evidenceConfidence ?? aggregateConfidence);
      const noText = !prepared.text.trim() || reviewReasons.includes('no_readable_text');
      if (!noText && ocrConfidence === null) return unavailable(parsed.data, 'ocr_confidence_unavailable');
      const quality = noText || (ocrConfidence !== null && ocrConfidence < 0.7) || reviewReasons.includes('ocr_low_confidence') ? 'retake' : 'readable';
      if (noText && !reviewReasons.includes('no_readable_text')) reviewReasons.push('no_readable_text');
      if (ocrConfidence !== null && ocrConfidence < 0.7 && !reviewReasons.includes('ocr_low_confidence')) reviewReasons.push('ocr_low_confidence');
      const type = docTypeSchema.safeParse(extracted.data.doc_type);
      return {
        ...parsed.data, ocrConfidence, quality, docType: type.success ? type.data : 'other',
        extractionConfidence: fraction(extracted.data.confidence) ?? 0, reviewReasons,
        stored: false, aiBytesSent: 0,
      };
    } finally {
      if (acquired) this.activeUsers.delete(userId);
      // This request's uploaded buffer is scrubbed on success, rejection and failure.
      // Nothing here claims secure erasure of JavaScript strings or transport buffers.
      if (image && Buffer.isBuffer(image.buffer)) image.buffer.fill(0);
    }
  }
}
