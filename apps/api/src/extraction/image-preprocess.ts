import { createCanvas, loadImage } from '@napi-rs/canvas';
import { supportedRasterDimensions } from './ocr';

const MAX_PIXELS = 10_000_000;

/** Global Otsu threshold; the implementation receives pixels, never source URLs. */
export function otsuThreshold(gray: Uint8Array): number {
  const histogram = new Uint32Array(256);
  for (const value of gray) histogram[value] = (histogram[value] ?? 0) + 1;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * (histogram[i] ?? 0);
  let backgroundCount = 0;
  let backgroundSum = 0;
  let maximum = -1;
  let threshold = 127;
  for (let i = 0; i < 255; i++) {
    backgroundCount += histogram[i] ?? 0;
    if (!backgroundCount) continue;
    const foregroundCount = gray.length - backgroundCount;
    if (!foregroundCount) break;
    backgroundSum += i * (histogram[i] ?? 0);
    const difference = backgroundSum / backgroundCount - (sum - backgroundSum) / foregroundCount;
    const variance = backgroundCount * foregroundCount * difference * difference;
    if (variance > maximum) { maximum = variance; threshold = i; }
  }
  return Math.max(1, Math.min(254, threshold));
}

function grayscale(pixels: Uint8ClampedArray): Uint8Array {
  const gray = new Uint8Array(pixels.length / 4);
  for (let i = 0; i < gray.length; i++) {
    const start = i * 4;
    gray[i] = ((pixels[start] ?? 255) * 77 + (pixels[start + 1] ?? 255) * 150 + (pixels[start + 2] ?? 255) * 29 + 128) >> 8;
  }
  return gray;
}

/** Bounded projection-profile search for the small skew typical of document photos. */
export function estimateDeskew(gray: Uint8Array, width: number, height: number, threshold = otsuThreshold(gray)): number {
  const step = Math.max(1, Math.ceil(Math.max(width, height) / 550));
  const points: Array<[number, number]> = [];
  const marginX = Math.max(1, Math.floor(width * 0.02));
  const marginY = Math.max(1, Math.floor(height * 0.02));
  for (let y = marginY; y < height - marginY; y += step) {
    for (let x = marginX; x < width - marginX; x += step) {
      if ((gray[y * width + x] ?? 255) <= threshold) points.push([x / step, y / step]);
    }
  }
  if (points.length < 30 || points.length > 120000) return 0;
  const extent = Math.ceil(Math.hypot(width, height) / step) * 2 + 8;
  const score = (angle: number): number => {
    const radians = angle * Math.PI / 180;
    const sine = Math.sin(radians); const cosine = Math.cos(radians);
    const rows = new Uint32Array(extent);
    for (const [x, y] of points) {
      const row = Math.round(x * sine + y * cosine + extent / 4);
      if (row >= 0 && row < rows.length) rows[row] = (rows[row] ?? 0) + 1;
    }
    let total = 0;
    for (const count of rows) total += count * count;
    return total;
  };
  const original = score(0);
  let bestScore = original;
  let bestAngle = 0;
  for (let angle = -7; angle <= 7; angle += 0.5) {
    const candidate = score(angle);
    if (candidate > bestScore) { bestScore = candidate; bestAngle = angle; }
  }
  return bestScore > original * 1.05 ? bestAngle : 0;
}

export interface PreparedImage {
  data: Buffer;
  width: number;
  height: number;
  scale: number;
  deskewDegrees: number;
  threshold: number;
}

/** Decode only in-memory PNG/JPEG; composite, grayscale, upscale, deskew, threshold. */
export async function preprocessImage(data: Buffer): Promise<PreparedImage> {
  const dimensions = supportedRasterDimensions(data);
  if (!dimensions) throw new Error('ocr_image_dimensions_unsupported');
  const decoded = await loadImage(data);
  if (decoded.width !== dimensions.width || decoded.height !== dimensions.height) throw new Error('ocr_image_dimensions_unsupported');
  const scale = Math.min(Math.max(1, Math.min(2, 1800 / dimensions.width)), Math.sqrt(MAX_PIXELS / (dimensions.width * dimensions.height)));
  const width = Math.max(1, Math.round(dimensions.width * scale));
  const height = Math.max(1, Math.round(dimensions.height * scale));
  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff'; context.fillRect(0, 0, width, height);
  context.imageSmoothingEnabled = true;
  context.drawImage(decoded, 0, 0, width, height);
  const first = context.getImageData(0, 0, width, height);
  const gray = grayscale(first.data);
  let dark = 0;
  const firstThreshold = otsuThreshold(gray);
  for (const value of gray) if (value <= firstThreshold) dark++;
  const invert = dark > gray.length * 0.6;
  for (let i = 0; i < gray.length; i++) {
    const value = invert ? 255 - (gray[i] ?? 255) : gray[i] ?? 255;
    gray[i] = value;
    first.data[i * 4] = value; first.data[i * 4 + 1] = value; first.data[i * 4 + 2] = value; first.data[i * 4 + 3] = 255;
  }
  context.putImageData(first, 0, 0);
  const deskewDegrees = estimateDeskew(gray, width, height);
  const radians = deskewDegrees * Math.PI / 180;
  const rotatedWidth = Math.ceil(width * Math.abs(Math.cos(radians)) + height * Math.abs(Math.sin(radians)));
  const rotatedHeight = Math.ceil(height * Math.abs(Math.cos(radians)) + width * Math.abs(Math.sin(radians)));
  if (rotatedWidth * rotatedHeight > 12_000_000) throw new Error('ocr_image_dimensions_unsupported');
  const rotated = createCanvas(rotatedWidth, rotatedHeight);
  const rotatedContext = rotated.getContext('2d');
  rotatedContext.fillStyle = '#fff'; rotatedContext.fillRect(0, 0, rotatedWidth, rotatedHeight);
  rotatedContext.translate(rotatedWidth / 2, rotatedHeight / 2);
  rotatedContext.rotate(radians);
  rotatedContext.drawImage(canvas, -width / 2, -height / 2);
  const image = rotatedContext.getImageData(0, 0, rotatedWidth, rotatedHeight);
  const finalGray = grayscale(image.data);
  const threshold = otsuThreshold(finalGray);
  for (let i = 0; i < finalGray.length; i++) {
    const value = (finalGray[i] ?? 255) <= threshold ? 0 : 255;
    image.data[i * 4] = value; image.data[i * 4 + 1] = value; image.data[i * 4 + 2] = value; image.data[i * 4 + 3] = 255;
  }
  rotatedContext.putImageData(image, 0, 0);
  return { data: rotated.toBuffer('image/png'), width: rotatedWidth, height: rotatedHeight, scale, deskewDegrees, threshold };
}
