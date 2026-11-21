import { describe, expect, it } from 'vitest';
import { collectMimeParts, decodeMimeHeader, decodeTextPart, htmlToPlainText } from './mime';

describe('Gmail MIME content handling', () => {
  it('decodes mixed Hindi and English text from base64url', () => {
    const text = 'रमेश जी — Premium ₹12,500 due on 21/12/2026';
    expect(decodeTextPart(Buffer.from(text).toString('base64url'))).toBe(text);
    expect(decodeMimeHeader(`=?UTF-8?B?${Buffer.from('माँ की रिपोर्ट').toString('base64')}?=`)).toBe('माँ की रिपोर्ट');
    expect(decodeMimeHeader('=?ISO-8859-1?Q?Andr=E9_report?=')).toBe('André report');
  });

  it('separates attachment metadata from nested body text and never decodes attachment bytes', () => {
    const parsed = collectMimeParts({
      mimeType: 'multipart/mixed',
      parts: [
        { mimeType: 'multipart/alternative', parts: [
          { mimeType: 'text/plain', body: { data: Buffer.from('Report ready').toString('base64url'), size: 12 } },
          { mimeType: 'text/html', body: { attachmentId: 'html-body', size: 30 } },
        ] },
        { mimeType: 'application/pdf', filename: 'रिपोर्ट.pdf', body: { attachmentId: 'report-attachment', size: 99 } },
        { mimeType: 'text/plain', filename: 'private.txt', body: { data: 'never-decode-this', size: 30 } },
      ],
    });
    expect(parsed.textParts).toHaveLength(2);
    expect(parsed.attachments).toEqual([
      { attachmentId: 'report-attachment', filename: 'रिपोर्ट.pdf', mimeType: 'application/pdf', size: 99 },
      { attachmentId: null, filename: 'private.txt', mimeType: 'text/plain', size: 30 },
    ]);
    expect(parsed.textParts.some((part) => part.data === 'never-decode-this')).toBe(false);
  });

  it('turns HTML fallback into inert text while excluding script/style content', () => {
    expect(htmlToPlainText('<head><style>secret{}</style></head><p>Dear माँ &amp; Dad</p><script>alert(1)</script><p>Due &#8377;500<br>Tomorrow</p>'))
      .toBe('Dear माँ & Dad\nDue ₹500\nTomorrow');
  });
});
