export const MAX_CAPTURE_BYTES = 10 * 1024 * 1024;
export const MAX_CAPTURE_PIXELS = 20_000_000;
export const MAX_CAPTURE_DIMENSION = 10_000;
export const CAPTURE_ANALYSIS_EDGE = 384;

export type CaptureIssue = "small_image" | "too_dark" | "washed_out" | "low_contrast" | "likely_blur" | "uneven_light";
export interface ImageDimensions { width: number; height: number; mimeType: "image/jpeg" | "image/png" }
export interface ImageQualityAssessment {
  status: "looks_readable" | "retake_recommended";
  width: number;
  height: number;
  issues: CaptureIssue[];
  measurements: { meanBrightness: number; contrast: number; edgeVariance: number; lightingRange: number };
}
export type CaptureFileErrorCode = "file_too_large" | "unsupported_image" | "invalid_image" | "image_too_large" | "image_unreadable";
export class CaptureFileError extends Error {
  readonly code: CaptureFileErrorCode;
  constructor(code: CaptureFileErrorCode) { super(code); this.code = code; }
}

function checkedDimensions(width: number, height: number, mimeType: ImageDimensions["mimeType"]): ImageDimensions {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) throw new CaptureFileError("invalid_image");
  if (width > MAX_CAPTURE_DIMENSION || height > MAX_CAPTURE_DIMENSION || width * height > MAX_CAPTURE_PIXELS) throw new CaptureFileError("image_too_large");
  return { width, height, mimeType };
}

/** Read dimensions before browser decoding so a tiny compressed file cannot request an unbounded bitmap. */
export function imageDimensions(bytes: Uint8Array): ImageDimensions {
  if (bytes.byteLength > MAX_CAPTURE_BYTES) throw new CaptureFileError("file_too_large");
  if (bytes.length >= 24 && [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value)) {
    if (bytes[12] !== 73 || bytes[13] !== 72 || bytes[14] !== 68 || bytes[15] !== 82) throw new CaptureFileError("invalid_image");
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(8) !== 13) throw new CaptureFileError("invalid_image");
    return checkedDimensions(view.getUint32(16), view.getUint32(20), "image/png");
  }
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new CaptureFileError("unsupported_image");
  const startOfFrame = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
  const limit = Math.min(bytes.length, 1024 * 1024);
  let offset = 2;
  while (offset + 3 < limit) {
    if (bytes[offset] !== 0xff) throw new CaptureFileError("invalid_image");
    while (bytes[offset] === 0xff && offset < limit) offset++;
    const marker = bytes[offset++];
    if (marker === undefined || marker === 0x00 || marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 1 >= limit) break;
    const size = bytes[offset]! * 256 + bytes[offset + 1]!;
    if (size < 2 || offset + size > bytes.length || offset + size > limit) throw new CaptureFileError("invalid_image");
    if (startOfFrame.has(marker)) {
      if (size < 8) throw new CaptureFileError("invalid_image");
      return checkedDimensions(bytes[offset + 5]! * 256 + bytes[offset + 6]!, bytes[offset + 3]! * 256 + bytes[offset + 4]!, "image/jpeg");
    }
    offset += size;
  }
  throw new CaptureFileError("invalid_image");
}

interface PixelFrame { width: number; height: number; data: Uint8ClampedArray }
const rounded = (value: number) => Math.round(value * 100) / 100;

/** Advisory pixel heuristics only. This is not OCR and is not a calibrated extraction confidence. */
export function assessImageQuality(frame: PixelFrame, original: Pick<ImageDimensions, "width" | "height">): ImageQualityAssessment {
  const { width, height, data } = frame;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 3 || height < 3
    || width > CAPTURE_ANALYSIS_EDGE || height > CAPTURE_ANALYSIS_EDGE || data.length !== width * height * 4) {
    throw new CaptureFileError("invalid_image");
  }
  checkedDimensions(original.width, original.height, "image/png");
  const count = width * height;
  const grey = new Float32Array(count);
  const cells = Array.from({ length: 9 }, () => ({ sum: 0, count: 0 }));
  let sum = 0; let squares = 0; let dark = 0;
  for (let index = 0; index < count; index++) {
    const start = index * 4;
    const alpha = data[start + 3]! / 255;
    const value = (0.2126 * data[start]! + 0.7152 * data[start + 1]! + 0.0722 * data[start + 2]!) * alpha + 255 * (1 - alpha);
    grey[index] = value; sum += value; squares += value * value;
    if (value < 60) dark++;
    const x = index % width; const y = Math.floor(index / width);
    const cell = cells[Math.min(2, Math.floor(y * 3 / height)) * 3 + Math.min(2, Math.floor(x * 3 / width))]!;
    cell.sum += value; cell.count++;
  }
  const mean = sum / count;
  const contrast = Math.sqrt(Math.max(0, squares / count - mean * mean));
  let edgeSum = 0; let edgeSquares = 0; let edgeCount = 0;
  for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
    const index = y * width + x;
    const edge = 4 * grey[index]! - grey[index - 1]! - grey[index + 1]! - grey[index - width]! - grey[index + width]!;
    edgeSum += edge; edgeSquares += edge * edge; edgeCount++;
  }
  const edgeVariance = Math.max(0, edgeSquares / edgeCount - (edgeSum / edgeCount) ** 2);
  const cellMeans = cells.filter(cell => cell.count > 0).map(cell => cell.sum / cell.count);
  const lightingRange = Math.max(...cellMeans) - Math.min(...cellMeans);
  const issues: CaptureIssue[] = [];
  if (Math.min(original.width, original.height) < 600 || Math.max(original.width, original.height) < 900) issues.push("small_image");
  if (mean < 70) issues.push("too_dark");
  if (mean > 240 && contrast < 14) issues.push("washed_out");
  if (contrast < 12) issues.push("low_contrast");
  if (contrast >= 12 && edgeVariance < 75) issues.push("likely_blur");
  if (lightingRange > 85 && dark / count > 0.15) issues.push("uneven_light");
  return { status: issues.length ? "retake_recommended" : "looks_readable", width: original.width, height: original.height, issues,
    measurements: { meanBrightness: rounded(mean), contrast: rounded(contrast), edgeVariance: rounded(edgeVariance), lightingRange: rounded(lightingRange) } };
}

/** Decode only the selected local File; all analysis stays in browser memory. */
export async function inspectCapture(file: File): Promise<ImageQualityAssessment> {
  if (file.size > MAX_CAPTURE_BYTES) throw new CaptureFileError("file_too_large");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const original = imageDimensions(bytes);
  const scale = Math.min(1, CAPTURE_ANALYSIS_EDGE / Math.max(original.width, original.height));
  const width = Math.max(3, Math.round(original.width * scale));
  const height = Math.max(3, Math.round(original.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width; canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new CaptureFileError("image_unreadable");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, width, height);
  let bitmap: ImageBitmap | undefined;
  let image: HTMLImageElement | undefined;
  let temporaryUrl: string | undefined;
  try {
    if (typeof createImageBitmap === "function") {
      bitmap = await createImageBitmap(file, { resizeWidth: width, resizeHeight: height, resizeQuality: "high" });
      context.drawImage(bitmap, 0, 0, width, height);
    } else {
      temporaryUrl = URL.createObjectURL(file);
      image = new Image();
      const loaded = new Promise<void>((resolve, reject) => {
        image!.onload = () => resolve();
        image!.onerror = () => reject(new CaptureFileError("image_unreadable"));
      });
      image.src = temporaryUrl;
      await loaded;
      context.drawImage(image, 0, 0, width, height);
    }
    return assessImageQuality(context.getImageData(0, 0, width, height), original);
  } catch (error) {
    if (error instanceof CaptureFileError) throw error;
    throw new CaptureFileError("image_unreadable");
  } finally {
    bitmap?.close();
    if (image) { image.onload = null; image.onerror = null; image.src = ""; }
    if (temporaryUrl) URL.revokeObjectURL(temporaryUrl);
    context.clearRect(0, 0, width, height);
    canvas.width = 0; canvas.height = 0;
  }
}
