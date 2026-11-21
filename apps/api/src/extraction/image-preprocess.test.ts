import { describe, expect, it } from 'vitest';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { estimateDeskew, otsuThreshold, preprocessImage } from './image-preprocess';

describe('bounded local OCR preprocessing', () => {
  it('separates a bimodal gray histogram without interpreting document contents', () => {
    const threshold = otsuThreshold(Uint8Array.from([20, 20, 30, 30, 220, 220, 240, 240]));
    expect(threshold).toBeGreaterThanOrEqual(20);
    expect(threshold).toBeLessThan(220);
  });

  it('estimates a corrective angle for synthetic skewed text lines', () => {
    const width = 500; const height = 400;
    const gray = new Uint8Array(width * height).fill(255);
    for (let line = 50; line < 340; line += 35) {
      for (let x = 35; x < 460; x++) {
        const y = Math.round(line + x * Math.tan(3 * Math.PI / 180));
        for (let dy = 0; dy < 3; dy++) gray[(y + dy) * width + x] = 0;
      }
    }
    expect(estimateDeskew(gray, width, height)).toBeCloseTo(-3, 0);
  });

  it('composites, upscales, converts to grayscale and thresholds real PNG bytes in memory', async () => {
    const canvas = createCanvas(240, 120);
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff'; context.fillRect(0, 0, 240, 120);
    context.fillStyle = '#164a70'; context.fillRect(20, 35, 190, 8);
    context.fillRect(20, 65, 140, 8);
    const result = await preprocessImage(canvas.toBuffer('image/png'));
    expect(result.scale).toBe(2);
    const image = await loadImage(result.data);
    const output = createCanvas(image.width, image.height);
    const outputContext = output.getContext('2d');
    outputContext.drawImage(image, 0, 0);
    const pixels = outputContext.getImageData(0, 0, image.width, image.height).data;
    let black = 0; let white = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      expect(pixels[i]).toBe(pixels[i + 1]); expect(pixels[i]).toBe(pixels[i + 2]);
      expect(pixels[i + 3]).toBe(255);
      if (pixels[i] === 0) black++; else if (pixels[i] === 255) white++;
      else throw new Error('Thresholded output contains a non-binary pixel.');
    }
    expect(black).toBeGreaterThan(0); expect(white).toBeGreaterThan(black);
  });

  it('rejects unsupported or oversized headers before native image decoding', async () => {
    await expect(preprocessImage(Buffer.from('not a picture'))).rejects.toThrow('ocr_image_dimensions_unsupported');
    const png = Buffer.alloc(24);
    Buffer.from([137,80,78,71,13,10,26,10]).copy(png); png.write('IHDR',12,'ascii');
    png.writeUInt32BE(10000,16); png.writeUInt32BE(10000,20);
    await expect(preprocessImage(png)).rejects.toThrow('ocr_image_dimensions_unsupported');
  });
});
