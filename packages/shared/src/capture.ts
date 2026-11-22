import { z } from 'zod';
import type { DocType } from './index';

export const CAPTURE_CHANNELS = ['camera', 'whatsapp'] as const;
export type CaptureChannel = typeof CAPTURE_CHANNELS[number];
export const CAPTURE_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const capturePreviewRequestSchema = z.object({
  selectionId: z.string().uuid(),
  channel: z.enum(CAPTURE_CHANNELS),
}).strict();
export type CapturePreviewRequest = z.infer<typeof capturePreviewRequestSchema>;

/** Ephemeral quality feedback only. No source item or extracted personal fields are returned. */
export interface CapturePreviewResult {
  selectionId: string;
  channel: CaptureChannel;
  ocrConfidence: number | null;
  quality: 'readable' | 'retake' | 'unavailable';
  docType: DocType;
  extractionConfidence: number;
  reviewReasons: string[];
  stored: false;
  aiBytesSent: 0;
}
