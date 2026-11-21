import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { PDFParse } from 'pdf-parse';
import { parseTesseractTsv, supportedRasterDimensions, type OcrOptions, type OcrResult } from './ocr';
import { preprocessImage } from './image-preprocess';
import { installNetworkGuard } from '../common/network-guard';

let activeChild: ChildProcessWithoutNullStreams | undefined;

/** No shell, network, output files, raw logging, or implicit language downloads. */
async function runTesseract(options: OcrOptions, args: string[], input: Buffer | undefined, deadline: number): Promise<string> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new Error('ocr_timeout');
  return new Promise((resolve, reject) => {
    const child = spawn(options.enginePath, args, { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    activeChild = child;
    let settled = false;
    let bytes = 0;
    const chunks: Buffer[] = [];
    const maxOutputBytes = Math.min(8_000_000, Math.max(100_000, options.maxChars * 80));
    const finish = (error?: string) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      if (activeChild === child) activeChild = undefined;
      if (error) { child.kill('SIGKILL'); reject(new Error(error)); }
      else resolve(Buffer.concat(chunks).toString('utf8'));
    };
    const timer = setTimeout(() => finish('ocr_timeout'), remaining);
    child.on('error', () => finish('ocr_unavailable'));
    child.stdout.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > maxOutputBytes) finish('ocr_output_limit');
      else chunks.push(chunk);
    });
    // Drain stderr without retaining OCR diagnostics, which can contain source text.
    child.stderr.on('data', () => undefined);
    child.stdin.on('error', () => finish('ocr_failed'));
    child.on('close', (code) => finish(code === 0 ? undefined : 'ocr_failed'));
    child.stdin.end(input);
  });
}

export async function recognizeLocally(data: Buffer, options: OcrOptions): Promise<OcrResult> {
  const deadline = Date.now() + options.timeoutMs;
  const languages = await runTesseract(options, ['--list-langs'], undefined, deadline);
  const installed = new Set(languages.split(/\s+/));
  if (!installed.has('eng') || !installed.has('hin')) {
    return { text: '', confidence: 0, complete: false, reviewReasons: ['ocr_languages_unavailable'] };
  }
  const reasons: string[] = [];
  const texts: string[] = [];
  let confidenceSum = 0;
  let words = 0;
  let chars = 0;
  const locations: NonNullable<OcrResult['locations']> = [];
  const preprocessing: NonNullable<OcrResult['preprocessing']> = [];
  const readImage = async (image: Buffer, page: number) => {
    if (!supportedRasterDimensions(image)) throw new Error('ocr_image_dimensions_unsupported');
    const prepared = await preprocessImage(image);
    preprocessing.push({ page, scale: prepared.scale, deskewDegrees: prepared.deskewDegrees, threshold: prepared.threshold });
    // Set TSV output explicitly instead of depending on a separate tessdata/configs/tsv file.
    const result = parseTesseractTsv(await runTesseract(options, ['stdin', 'stdout', '-l', 'eng+hin', '--dpi', '300', '--psm', '3', '-c', 'tessedit_create_tsv=1'], prepared.data, deadline), options.maxChars - chars);
    locations.push(...result.locations.map((entry) => ({ ...entry, page })));
    texts.push(result.text); chars += result.text.length;
    confidenceSum += result.confidence * result.text.length; words += result.text.length;
    if (result.truncated) reasons.push('ocr_text_truncated');
  };
  if (options.kind === 'image') await readImage(data, 1);
  else {
    const parser = new PDFParse({ data, verbosity: 0, isEvalSupported: false, useWorkerFetch: false,
      maxImageSize: 20_000_000, canvasMaxAreaInBytes: 80_000_000 });
    try {
      const info = await parser.getInfo({ parsePageInfo: false });
      if (info.total > options.maxPages) reasons.push('ocr_page_limit');
      for (let page = 1; page <= Math.min(info.total, options.maxPages); page++) {
        if (chars >= options.maxChars) { reasons.push('ocr_text_truncated'); break; }
        const pageInfo = (await parser.getInfo({ partial: [page], parsePageInfo: true })).pages[0];
        // Avoid excessive pixel allocations before the PDF rasterizer sees a page.
        if (pageInfo && (pageInfo.width <= 0 || pageInfo.height <= 0 || pageInfo.height / pageInfo.width > 4 || pageInfo.width / pageInfo.height > 4)) {
          reasons.push('ocr_page_dimensions_unsupported'); continue;
        }
        if (Date.now() >= deadline) throw new Error('ocr_timeout');
        const rendered = await parser.getScreenshot({ partial: [page], desiredWidth: 1800, imageBuffer: true, imageDataUrl: false });
        const screenshot = rendered.pages[0];
        if (!screenshot || !screenshot.data.length || screenshot.data.length > 24_000_000) {
          reasons.push('ocr_page_render_failed'); continue;
        }
        await readImage(Buffer.from(screenshot.data), page);
      }
    } finally { await parser.destroy(); }
  }
  const combined = texts.join('\n\n');
  if (combined.length > options.maxChars) reasons.push('ocr_text_truncated');
  const text = combined.slice(0, options.maxChars);
  const confidence = words ? confidenceSum / words : 0;
  if (!text.trim()) reasons.push('no_readable_text');
  if (confidence < 0.7) reasons.push('ocr_low_confidence');
  return { text, confidence, complete: reasons.length === 0, reviewReasons: [...new Set(reasons)], locations, preprocessing };
}

async function main(): Promise<void> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += data.length;
    if (bytes > 52_431_000) throw new Error('ocr_input_limit');
    chunks.push(data);
  }
  const body = Buffer.concat(chunks);
  const split = body.indexOf(10);
  if (split < 0 || split > 4096) throw new Error('ocr_invalid_request');
  const options = JSON.parse(body.subarray(0, split).toString('utf8')) as OcrOptions;
  if (!['image', 'pdf'].includes(options.kind) || typeof options.enginePath !== 'string' || options.enginePath.length > 1000 ||
      !Number.isInteger(options.maxPages) || options.maxPages < 1 || options.maxPages > 30 ||
      !Number.isInteger(options.maxChars) || options.maxChars < 1 || options.maxChars > 100000 ||
      !Number.isInteger(options.timeoutMs) || options.timeoutMs < 1 || options.timeoutMs > 60000) throw new Error('ocr_invalid_request');
  const result = await recognizeLocally(body.subarray(split + 1), options);
  process.stdout.write(JSON.stringify(result));
}

if (typeof require !== 'undefined' && require.main === module) {
  installNetworkGuard();
  process.on('SIGTERM', () => { activeChild?.kill('SIGKILL'); process.exit(1); });
  void main().catch((error: unknown) => {
    const allowed = new Set(['ocr_timeout', 'ocr_unavailable', 'ocr_output_limit', 'ocr_failed', 'ocr_input_limit', 'ocr_image_dimensions_unsupported']);
    const code = error instanceof Error && allowed.has(error.message) ? error.message : 'ocr_failed';
    process.stdout.write(JSON.stringify({ text: '', confidence: 0, complete: false, reviewReasons: [code] }));
    process.exitCode = 1;
  });
}
