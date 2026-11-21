import { Injectable, Inject } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import type { ExtractionInput } from './extractor';
import { supportedRasterDimensions, type OcrOptions, type OcrResult } from './ocr';

const failed = (reason: string): OcrResult => ({ text: '', confidence: 0, complete: false, reviewReasons: [reason] });

/** Isolate image/PDF parsing with an overall time limit and bounded stdout. */
@Injectable()
export class LocalOcrService {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  async recognize(input: ExtractionInput): Promise<OcrResult> {
    if (!this.config.get<boolean>('OCR_ENABLED', true)) return failed('ocr_disabled');
    if (!input.data?.length) return failed('ocr_input_unavailable');
    if (input.data.length > this.config.get<number>('GOOGLE_DOWNLOAD_MAX_BYTES', 20971520)) return failed('ocr_input_limit');
    if (input.kind !== 'image' && input.kind !== 'pdf') return failed('ocr_unsupported_input');
    if (input.kind === 'image' && !supportedRasterDimensions(input.data)) return failed('ocr_image_dimensions_unsupported');
    const workerPath = join(__dirname, 'ocr.worker.js');
    // Source-level tests need not compile/spawn a worker; production build always includes it.
    if (!existsSync(workerPath)) return failed('ocr_worker_unavailable');
    const options: OcrOptions = {
      kind: input.kind,
      enginePath: this.config.get<string>('TESSERACT_PATH', 'tesseract'),
      maxPages: this.config.get<number>('OCR_MAX_PAGES', 10),
      maxChars: this.config.get<number>('EXTRACT_MAX_INPUT_CHARS', 40000),
      timeoutMs: this.config.get<number>('OCR_TIMEOUT_MS', 30000),
    };
    return new Promise((resolve) => {
      // Do not pass API keys, database credentials, Node preload options, or proxies.
      const env: NodeJS.ProcessEnv = { OMP_THREAD_LIMIT: '1' };
      for (const key of ['PATH', 'Path', 'SystemRoot', 'WINDIR', 'TESSDATA_PREFIX']) if (process.env[key]) env[key] = process.env[key];
      const child = spawn(process.execPath, ['--max-old-space-size=256', workerPath], { shell: false, windowsHide: true,
        detached: process.platform !== 'win32', env, stdio: ['pipe', 'pipe', 'pipe'] });
      const chunks: Buffer[] = [];
      let bytes = 0;
      let settled = false;
      const stop = () => {
        if (process.platform !== 'win32' && child.pid) {
          try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
        } else if (child.pid) {
          // Killing only node.exe would orphan its Tesseract child on Windows.
          const killer = spawn(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'),
            ['/PID', String(child.pid), '/T', '/F'], { shell: false, windowsHide: true, stdio: 'ignore' });
          killer.once('error', () => child.kill('SIGKILL'));
          killer.once('close', (code) => { if (code !== 0) child.kill('SIGKILL'); });
        }
      };
      const finish = (result: OcrResult, kill = false) => {
        if (settled) return;
        settled = true; clearTimeout(timer); if (kill) stop(); resolve(result);
      };
      const timer = setTimeout(() => finish(failed('ocr_timeout'), true), options.timeoutMs + 1000);
      child.on('error', () => finish(failed('ocr_unavailable'), true));
      child.stdout.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > options.maxChars * 40 + 20000) finish(failed('ocr_output_limit'), true);
        else chunks.push(chunk);
      });
      child.stderr.on('data', () => undefined);
      child.stdin.on('error', () => finish(failed('ocr_failed'), true));
      child.on('close', () => {
        try {
          const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (!parsed || typeof parsed !== 'object') throw new Error();
          const value = parsed as OcrResult;
          if (typeof value.text !== 'string' || value.text.length > options.maxChars || typeof value.complete !== 'boolean' ||
            typeof value.confidence !== 'number' || value.confidence < 0 || value.confidence > 1 || !Array.isArray(value.reviewReasons) ||
            value.reviewReasons.some((reason) => typeof reason !== 'string' || !/^[a-z_]+$/.test(reason))) throw new Error();
          if (value.locations && (!Array.isArray(value.locations) || value.locations.length > options.maxChars || value.locations.some((entry) =>
            !Number.isInteger(entry.page) || entry.page < 1 || entry.page > options.maxPages || !Number.isInteger(entry.line) || entry.line < 1 ||
            typeof entry.text !== 'string' || entry.text.length > options.maxChars || !Number.isFinite(entry.ocrConfidence) || entry.ocrConfidence < 0 || entry.ocrConfidence > 1))) throw new Error();
          finish(value);
        } catch { finish(failed('ocr_failed')); }
      });
      child.stdin.write(`${JSON.stringify(options)}\n`);
      child.stdin.end(input.data);
    });
  }
}
