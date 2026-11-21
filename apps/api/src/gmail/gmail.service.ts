import { ConflictException, Inject, Injectable, NotFoundException, PayloadTooLargeException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { gmail as createGmailClient, type gmail_v1 } from 'googleapis/build/src/apis/gmail';
import type { GmailLabel, GmailMessagePreview } from '@caredesk/shared';
import { AuthService } from '../auth/auth.service';
import { DatabaseService } from '../common/database.service';
import { maskSensitiveText } from '../common/privacy';
import { contentVersion } from '../common/source-version';
import { googleError } from '../drive/google-error';
import type { GmailPreviewQueryDto } from './gmail.dto';
import { collectMimeParts, decodeMimeHeader, decodeTextPart, htmlToPlainText, type AttachmentMetadata } from './mime';

function header(message: gmail_v1.Schema$Message, name: string): string {
  return decodeMimeHeader(message.payload?.headers?.find((entry) => entry.name?.toLowerCase() === name)?.value ?? '');
}

function messageTimestamp(message: gmail_v1.Schema$Message): string | null {
  const internalDate = Number(message.internalDate);
  if (!Number.isFinite(internalDate) || internalDate <= 0) return null;
  const timestamp = new Date(internalDate);
  return Number.isNaN(timestamp.getTime()) ? null : timestamp.toISOString();
}

export function messagePreview(message: gmail_v1.Schema$Message, accountEmail: string): GmailMessagePreview {
  if (!message.id) throw new NotFoundException('Google returned a message without an identifier.');
  const threadId = message.threadId ?? message.id;
  return {
    id: message.id,
    threadId,
    title: maskSensitiveText(header(message, 'subject') || '(No subject)'),
    from: maskSensitiveText(header(message, 'from')),
    receivedAt: messageTimestamp(message),
    externalLink: `https://mail.google.com/mail/?authuser=${encodeURIComponent(accountEmail)}#all/${encodeURIComponent(threadId)}`,
  };
}

@Injectable()
export class GmailService {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  async listLabels(userId: string): Promise<{ labels: GmailLabel[] }> {
    try {
      const gmail = createGmailClient({ version: 'v1', auth: await this.auth.getGoogleClient(userId) });
      const { data } = await gmail.users.labels.list({ userId: 'me', fields: 'labels(id,name)' }, { timeout: 20_000 });
      return {
        labels: (data.labels ?? [])
          .filter((label): label is gmail_v1.Schema$Label & { id: string; name: string } => Boolean(label.id && label.name))
          .map((label) => ({ id: label.id, name: maskSensitiveText(label.name) }))
          .sort((left, right) => left.name.localeCompare(right.name)),
      };
    } catch (error) { throw googleError(error, 'Gmail'); }
  }

  async validateLabel(userId: string, labelId: string): Promise<void> {
    try {
      const gmail = createGmailClient({ version: 'v1', auth: await this.auth.getGoogleClient(userId) });
      await gmail.users.labels.get({ userId: 'me', id: labelId, fields: 'id' }, { timeout: 20_000 });
    } catch (error) { throw googleError(error, 'Gmail'); }
  }

  async previewMessages(userId: string, options: GmailPreviewQueryDto): Promise<{
    messages: GmailMessagePreview[];
    nextPageToken?: string;
    resultSizeEstimate: number;
  }> {
    try {
      const gmail = createGmailClient({ version: 'v1', auth: await this.auth.getGoogleClient(userId) });
      const account = await this.database.query<{ email: string }>('SELECT email FROM users WHERE id = $1', [userId]);
      const email = account.rows[0]?.email;
      if (!email) throw new NotFoundException('Account not found.');
      const { data } = await gmail.users.messages.list({
        userId: 'me', q: options.query, maxResults: 50, includeSpamTrash: false,
        fields: 'messages(id),nextPageToken,resultSizeEstimate',
        ...(options.labelId ? { labelIds: [options.labelId] } : {}),
        ...(options.pageToken ? { pageToken: options.pageToken } : {}),
      }, { timeout: 20_000 });
      const messages: GmailMessagePreview[] = [];
      const references = data.messages ?? [];
      // Bound concurrent requests; large mailboxes must not produce unbounded fan-out.
      for (let offset = 0; offset < references.length; offset += 5) {
        const batch = await Promise.all(references.slice(offset, offset + 5).map(async (message) => {
          if (!message.id) return null;
          try {
            const result = await gmail.users.messages.get({
              userId: 'me', id: message.id, format: 'metadata',
              metadataHeaders: ['Subject', 'From'],
              fields: 'id,threadId,internalDate,payload(headers)',
            }, { timeout: 20_000 });
            return messagePreview(result.data, email);
          } catch (error) {
            const translated = googleError(error, 'Gmail');
            // A message can disappear between list/get. Skip it, preserving the provider cursor.
            if (translated instanceof NotFoundException) return null;
            throw translated;
          }
        }));
        messages.push(...batch.filter((message): message is GmailMessagePreview => message !== null));
      }
      return {
        messages,
        resultSizeEstimate: Math.max(0, data.resultSizeEstimate ?? messages.length),
        ...(data.nextPageToken ? { nextPageToken: data.nextPageToken } : {}),
      };
    } catch (error) { throw googleError(error, 'Gmail'); }
  }

  /** Internal-only hook: full text is transient and is never written to the database or a queue. */
  async fetchMessageText(userId: string, messageId: string, expectedVersion?: string): Promise<{
    messageId: string;
    text: string;
    sender: string;
    subject: string;
    date: string | null;
    attachments: AttachmentMetadata[];
  }> {
    try {
      const maxBytes = this.config.get<number>('GOOGLE_DOWNLOAD_MAX_BYTES', 20 * 1024 * 1024);
      const gmail = createGmailClient({ version: 'v1', auth: await this.auth.getGoogleClient(userId) });
      const metadata = await gmail.users.messages.get({
        userId: 'me', id: messageId, format: 'minimal', fields: 'id,sizeEstimate',
      }, { timeout: 20_000 });
      if ((metadata.data.sizeEstimate ?? 0) > maxBytes) throw new PayloadTooLargeException('Message exceeds the read size limit.');
      if (metadata.data.id != null && metadata.data.id !== messageId) throw new ConflictException('Google returned a different message. Retry sync.');
      const { data } = await gmail.users.messages.get({
        userId: 'me', id: messageId, format: 'full', fields: 'id,internalDate,payload',
      }, { timeout: 20_000, maxContentLength: maxBytes * 2 });
      if (data.id !== messageId) throw new ConflictException('Google returned a different message. Retry sync.');
      const receivedAt = messageTimestamp(data);
      if (expectedVersion !== undefined) {
        const version = contentVersion('gmail', { externalId: messageId,
          title: maskSensitiveText(header(data, 'subject') || '(No subject)'), mimeType: 'message/rfc822',
          modifiedAt: receivedAt, externalLink: '' });
        if (!receivedAt || version !== expectedVersion) {
          throw new ConflictException('The Gmail message no longer matches its inventory. Sync and review the current revision before processing.');
        }
      }
      const { textParts, attachments } = collectMimeParts(data.payload);
      const plainParts = textParts.filter((part) => part.mimeType === 'text/plain');
      const selected = plainParts.length ? plainParts : textParts.filter((part) => part.mimeType === 'text/html');
      const text: string[] = [];
      let totalBytes = 0;
      for (const part of selected) {
        if (totalBytes + part.size > maxBytes) throw new PayloadTooLargeException('Message text exceeds the read size limit.');
        let encoded = part.data;
        if (!encoded && part.attachmentId) {
          const attachment = await gmail.users.messages.attachments.get({
            userId: 'me', messageId, id: part.attachmentId,
          }, { timeout: 20_000, maxContentLength: maxBytes * 2 });
          encoded = attachment.data.data ?? undefined;
        }
        if (!encoded) continue;
        if (encoded.length > Math.ceil(maxBytes * 4 / 3) + 4) throw new PayloadTooLargeException('Message text exceeds the read size limit.');
        const decoded = decodeTextPart(encoded, part.charset);
        totalBytes += Buffer.byteLength(decoded, 'utf-8');
        if (totalBytes > maxBytes) throw new PayloadTooLargeException('Message text exceeds the read size limit.');
        text.push(part.mimeType === 'text/html' ? htmlToPlainText(decoded) : decoded);
      }
      return {
        messageId,
        text: text.join('\n\n'),
        sender: maskSensitiveText(header(data, 'from')),
        subject: maskSensitiveText(header(data, 'subject')),
        date: receivedAt,
        attachments: attachments.map((attachment) => ({ ...attachment, filename: maskSensitiveText(attachment.filename) })),
      };
    } catch (error) { throw googleError(error, 'Gmail'); }
  }
}
