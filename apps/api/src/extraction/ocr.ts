/** Internal protocol between the API and its isolated, local OCR process. */
export interface OcrOptions {
  kind: 'image' | 'pdf';
  enginePath: string;
  maxPages: number;
  maxChars: number;
  timeoutMs: number;
}
export interface OcrResult {
  text: string;
  confidence: number;
  complete: boolean;
  reviewReasons: string[];
}

/** Reject compressed-image dimension bombs before invoking a native image decoder. */
export function supportedRasterDimensions(data: Buffer): { width: number; height: number } | null {
  let width = 0;
  let height = 0;
  if (data.length >= 24 && data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
    data.subarray(12, 16).toString('ascii') === 'IHDR') {
    width = data.readUInt32BE(16); height = data.readUInt32BE(20);
  } else if (data.length >= 4 && data[0] === 255 && data[1] === 216) {
    let position = 2;
    const startOfFrame = new Set([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207]);
    while (position + 4 <= data.length) {
      if (data[position] !== 255) return null;
      while (data[position] === 255) position++;
      const marker = data[position++];
      if (marker === undefined || marker === 217 || marker === 218) break;
      if (marker === 216 || marker === 1 || (marker >= 208 && marker <= 215)) continue;
      if (position + 2 > data.length) return null;
      const length = data.readUInt16BE(position);
      if (length < 2 || position + length > data.length) return null;
      if (startOfFrame.has(marker)) {
        if (length < 8) return null;
        height = data.readUInt16BE(position + 3); width = data.readUInt16BE(position + 5); break;
      }
      position += length;
    }
  }
  return width > 0 && height > 0 && width <= 10000 && height <= 10000 && width * height <= 20_000_000
    ? { width, height } : null;
}

/** Tesseract TSV preserves line boundaries and provides a conservative aggregate score. */
export function parseTesseractTsv(tsv: string, maxChars: number): { text: string; confidence: number; truncated: boolean } {
  const lines = new Map<string, string[]>();
  let confidenceSum = 0;
  let weight = 0;
  for (const row of tsv.split(/\r?\n/)) {
    const columns = row.split('\t');
    if (columns[0] !== '5' || columns.length < 12) continue;
    const word = columns.slice(11).join(' ').trim();
    const confidence = Number(columns[10]);
    if (!word || !Number.isFinite(confidence) || confidence < 0 || confidence > 100) continue;
    const key = columns.slice(1, 5).join('/');
    const words = lines.get(key) ?? [];
    words.push(word); lines.set(key, words);
    confidenceSum += confidence / 100 * word.length;
    weight += word.length;
  }
  const text = [...lines.values()].map((words) => words.join(' ')).join('\n');
  return { text: text.slice(0, maxChars), confidence: weight ? confidenceSum / weight : 0, truncated: text.length > maxChars };
}
