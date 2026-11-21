import type { gmail_v1 } from 'googleapis/build/src/apis/gmail';
import type { AttachmentMetadata } from '@caredesk/shared';
export type { AttachmentMetadata } from '@caredesk/shared';

export interface TextPart {
  mimeType: 'text/plain' | 'text/html';
  charset: string;
  data?: string;
  attachmentId?: string;
  size: number;
}

function decodeWithCharset(bytes: Uint8Array, charset: string): string {
  try { return new TextDecoder(charset).decode(bytes); }
  catch { return new TextDecoder('utf-8').decode(bytes); }
}

export function decodeTextPart(data: string, charset = 'utf-8'): string {
  return decodeWithCharset(Buffer.from(data, 'base64url'), charset);
}

/** MIME encoded words preserve Hindi names/subjects without requiring an HTML renderer. */
export function decodeMimeHeader(value: string): string {
  return value.replace(/(\?=)\s+(=\?)/g, '$1$2').replace(
    /=\?([^?]+)\?([bq])\?([^?]*)\?=/gi,
    (match: string, charset: string, encoding: string, encoded: string) => {
      try {
        if (encoding.toLowerCase() === 'b') return decodeWithCharset(Buffer.from(encoded, 'base64'), charset);
        const bytes: number[] = [];
        const text = encoded.replace(/_/g, ' ');
        for (let index = 0; index < text.length; index += 1) {
          if (text[index] === '=' && /^[0-9a-f]{2}$/i.test(text.slice(index + 1, index + 3))) {
            bytes.push(Number.parseInt(text.slice(index + 1, index + 3), 16));
            index += 2;
          } else bytes.push(text.charCodeAt(index));
        }
        return decodeWithCharset(Uint8Array.from(bytes), charset);
      } catch { return match; }
    },
  );
}

export function collectMimeParts(payload: gmail_v1.Schema$MessagePart | undefined): {
  textParts: TextPart[];
  attachments: AttachmentMetadata[];
} {
  const textParts: TextPart[] = [];
  const attachments: AttachmentMetadata[] = [];
  const walk = (part: gmail_v1.Schema$MessagePart, depth: number): void => {
    if (depth > 30) return;
    const filename = part.filename ?? '';
    const mimeType = part.mimeType ?? 'application/octet-stream';
    const size = Math.max(0, part.body?.size ?? 0);
    const contentType = part.headers?.find((header) => header.name?.toLowerCase() === 'content-type')?.value ?? '';
    const charset = /charset\s*=\s*["']?([^\s;"']+)/i.exec(contentType)?.[1] ?? 'utf-8';
    const disposition = part.headers?.find((header) => header.name?.toLowerCase() === 'content-disposition')?.value ?? '';
    const isAttachment = Boolean(filename) || /^attachment\b/i.test(disposition);
    if (isAttachment) {
      attachments.push({ attachmentId: part.body?.attachmentId ?? null, filename: decodeMimeHeader(filename || 'attachment'), mimeType, size });
      // Attached messages/documents are not part of the enclosing message's text.
      return;
    }
    if (mimeType === 'text/plain' || mimeType === 'text/html') {
      textParts.push({
        mimeType,
        charset,
        size,
        ...(part.body?.data ? { data: part.body.data } : {}),
        ...(part.body?.attachmentId ? { attachmentId: part.body.attachmentId } : {}),
      });
    } else if (part.body?.attachmentId) {
      attachments.push({ attachmentId: part.body.attachmentId, filename: 'inline attachment', mimeType, size });
    }
    for (const child of part.parts ?? []) walk(child, depth + 1);
  };
  if (payload) walk(payload, 0);
  return { textParts, attachments };
}

/** Plain text only. This result is never inserted as HTML in a browser. */
export function htmlToPlainText(html: string): string {
  return html
    .replace(/<(script|style|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<!--([\s\S]*?)-->/g, '')
    .replace(/<(?:br|hr)\b[^>]*>|<\/(?:p|div|tr|li|h[1-6])\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(?:#(\d+)|#x([0-9a-f]+)|(amp|lt|gt|quot|apos|nbsp));/gi,
      (match: string, decimal: string | undefined, hex: string | undefined, named: string | undefined) => {
        if (decimal || hex) {
          const code = Number.parseInt(decimal ?? hex ?? '', decimal ? 10 : 16);
          return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : match;
        }
        const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
        return entities[named?.toLowerCase() ?? ''] ?? match;
      })
    .replace(/[\t ]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
