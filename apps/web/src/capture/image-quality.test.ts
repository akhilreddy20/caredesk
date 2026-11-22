import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assessImageQuality, CaptureFileError, imageDimensions, MAX_CAPTURE_BYTES } from "./image-quality.ts";

function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(33);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  bytes.set([0, 0, 0, 13, 73, 72, 68, 82], 8);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width); view.setUint32(20, height);
  return bytes;
}
function frame(pixel: (x: number, y: number) => number, alpha = 255) {
  const width = 64; const height = 64;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const start = (y * width + x) * 4; const value = pixel(x, y);
    data[start] = value; data[start + 1] = value; data[start + 2] = value; data[start + 3] = alpha;
  }
  return { width, height, data };
}
const normalSize = { width: 1200, height: 1600 };
const failsWith = (code: CaptureFileError["code"]) => (error: unknown) => error instanceof CaptureFileError && error.code === code;

describe("bounded client-side photo checks", () => {
  it("reads PNG dimensions from content before decoding", () => {
    assert.deepEqual(imageDimensions(png(1200, 1600)), { width: 1200, height: 1600, mimeType: "image/png" });
  });
  it("reads JPEG frame dimensions", () => {
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 7, 0xd0, 0x0b, 0xb8, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0, 0xff, 0xd9]);
    assert.deepEqual(imageDimensions(bytes), { width: 3000, height: 2000, mimeType: "image/jpeg" });
  });
  it("enforces the server's 20-megapixel limit", () => {
    assert.equal(imageDimensions(png(5000, 4000)).width, 5000);
    assert.throws(() => imageDimensions(png(6000, 4000)), failsWith("image_too_large"));
  });
  it("enforces the server's 10,000-pixel edge limit", () => {
    assert.throws(() => imageDimensions(png(10001, 1000)), failsWith("image_too_large"));
  });
  it("rejects a large file before inspecting image contents", () => {
    assert.throws(() => imageDimensions(new Uint8Array(MAX_CAPTURE_BYTES + 1)), failsWith("file_too_large"));
  });
  it("rejects missing, zero or malformed image dimensions", () => {
    assert.throws(() => imageDimensions(png(0, 1200)), failsWith("invalid_image"));
    const malformed = png(1200, 1600); malformed[12] = 0;
    assert.throws(() => imageDimensions(malformed), failsWith("invalid_image"));
    assert.throws(() => imageDimensions(new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 17])), failsWith("invalid_image"));
  });
  it("does not accept SVG or an arbitrary file renamed as an image", () => {
    assert.throws(() => imageDimensions(new TextEncoder().encode("<svg><script>anything</script></svg>")), failsWith("unsupported_image"));
  });
  it("reports a dark photograph without claiming an OCR score", () => {
    const result = assessImageQuality(frame(() => 25), normalSize);
    assert.equal(result.status, "retake_recommended");
    assert.ok(result.issues.includes("too_dark"));
    assert.equal("confidence" in result, false);
  });
  it("recognizes a washed-out or empty white photo", () => {
    const result = assessImageQuality(frame(() => 250), normalSize);
    assert.ok(result.issues.includes("washed_out"));
    assert.ok(result.issues.includes("low_contrast"));
  });
  it("flags smooth low-edge contrast as possible blur", () => {
    const result = assessImageQuality(frame(x => 60 + x * 2.5), normalSize);
    assert.ok(result.issues.includes("likely_blur"));
  });
  it("detects a large shadow across the page", () => {
    const result = assessImageQuality(frame(x => x < 24 ? 25 : 230), normalSize);
    assert.ok(result.issues.includes("uneven_light"));
  });
  it("suggests a closer photo when the original resolution is small", () => {
    const result = assessImageQuality(frame((x, y) => x % 12 < 3 && y % 10 < 2 ? 40 : 235), { width: 500, height: 700 });
    assert.ok(result.issues.includes("small_image"));
  });
  it("allows clear high-contrast document-like detail through the advisory checks", () => {
    const result = assessImageQuality(frame((x, y) => x % 12 < 3 && y % 10 < 2 ? 40 : 235), normalSize);
    assert.deepEqual(result.issues, []);
    assert.equal(result.status, "looks_readable");
  });
  it("composites transparency over white", () => {
    const result = assessImageQuality(frame(() => 0, 0), normalSize);
    assert.equal(result.measurements.meanBrightness, 255);
    assert.ok(result.issues.includes("washed_out"));
  });
  it("rejects malformed or oversized pixel buffers", () => {
    assert.throws(() => assessImageQuality({ width: 64, height: 64, data: new Uint8ClampedArray(1) }, normalSize), failsWith("invalid_image"));
    assert.throws(() => assessImageQuality({ width: 1000, height: 1000, data: new Uint8ClampedArray(4) }, normalSize), failsWith("invalid_image"));
  });
  it("works with network fetch unavailable", () => {
    const original = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = async () => { calls++; throw new Error("Network access is forbidden in photo checks"); };
    try {
      const dimensions = imageDimensions(png(1200, 1600));
      assessImageQuality(frame((x, y) => x % 12 < 3 && y % 10 < 2 ? 40 : 235), dimensions);
      assert.equal(calls, 0);
    } finally { globalThis.fetch = original; }
  });
});
