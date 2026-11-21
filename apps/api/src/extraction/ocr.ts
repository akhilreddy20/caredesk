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
  locations?: { page: number; line: number; text: string; ocrConfidence: number }[];
  preprocessing?: { page: number; scale: number; deskewDegrees: number; threshold: number }[];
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
export function parseTesseractTsv(tsv: string, maxChars: number): { text: string; confidence: number; truncated: boolean; locations: NonNullable<OcrResult['locations']> } {
  const lines = new Map<string, string[]>();
  const lineScores = new Map<string, { sum: number; weight: number; page: number }>();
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
    const lineScore = lineScores.get(key) ?? { sum: 0, weight: 0, page: Number(columns[1]) || 1 };
    lineScore.sum += confidence / 100 * word.length; lineScore.weight += word.length;
    lineScores.set(key, lineScore);
    confidenceSum += confidence / 100 * word.length;
    weight += word.length;
  }
  const text = [...lines.values()].map((words) => words.join(' ')).join('\n');
  let remaining = maxChars;
  const pageLines = new Map<number, number>();
  const locations: NonNullable<OcrResult['locations']> = [];
  for (const [key, words] of lines) {
    if (remaining <= 0) break;
    const value = lineScores.get(key)!;
    const line = (pageLines.get(value.page) ?? 0) + 1; pageLines.set(value.page, line);
    const lineText = words.join(' ').slice(0, remaining);
    locations.push({ page: value.page, line, text: lineText, ocrConfidence: value.sum / value.weight });
    remaining -= lineText.length + 1;
  }
  return { text: text.slice(0, maxChars), confidence: weight ? confidenceSum / weight : 0, truncated: text.length > maxChars, locations };
}
