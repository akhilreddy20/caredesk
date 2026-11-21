import { BadRequestException, ConflictException, Inject, Injectable, PayloadTooLargeException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { drive as createDriveClient, type drive_v3 } from 'googleapis/build/src/apis/drive';
import type { DriveFile, DriveFolder } from '@caredesk/shared';
import { AuthService } from '../auth/auth.service';
import { maskSensitiveText } from '../common/privacy';
import { contentVersion } from '../common/source-version';
import type { DriveFilesQueryDto, FolderQueryDto } from './drive.dto';
import { googleError } from './google-error';

export const SUPPORTED_DRIVE_MIME_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
] as const;

export function escapeDriveQuery(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export function folderSearchQuery(options: Pick<FolderQueryDto, 'parentId' | 'q'>): string {
  const clauses = ["trashed = false", "mimeType = 'application/vnd.google-apps.folder'"];
  if (options.parentId) clauses.push(`'${escapeDriveQuery(options.parentId)}' in parents`);
  if (options.q) clauses.push(`name contains '${escapeDriveQuery(options.q)}'`);
  return clauses.join(' and ');
}

function folderFromGoogle(file: drive_v3.Schema$File): DriveFolder {
  if (!file.id) throw new BadRequestException('Google returned a folder without an identifier.');
  return {
    id: file.id,
    name: maskSensitiveText(file.name ?? 'Untitled folder'),
    webViewLink: `https://drive.google.com/drive/folders/${encodeURIComponent(file.id)}`,
  };
}

function fileFromGoogle(file: drive_v3.Schema$File): DriveFile {
  if (!file.id || !file.mimeType) throw new BadRequestException('Google returned incomplete file metadata.');
  if (file.version != null && !/^\d{1,30}$/.test(file.version)) throw new BadRequestException('Google returned an invalid file revision.');
  if (file.md5Checksum != null && !/^[a-f0-9]{32}$/i.test(file.md5Checksum)) throw new BadRequestException('Google returned an invalid file checksum.');
  return {
    id: file.id,
    name: maskSensitiveText(file.name ?? 'Untitled document'),
    mimeType: file.mimeType,
    modifiedTime: file.modifiedTime ?? null,
    webViewLink: `https://drive.google.com/file/d/${encodeURIComponent(file.id)}/view`,
    ...(file.version != null ? { version: file.version } : {}),
    ...(file.md5Checksum != null ? { md5Checksum: file.md5Checksum.toLowerCase() } : {}),
  };
}

function metadataVersion(file: drive_v3.Schema$File, requestedId: string): string {
  const canonical = fileFromGoogle(file);
  if (canonical.id !== requestedId) throw new ConflictException('Google returned a different document. Sync again before processing.');
  return contentVersion('drive', {
    externalId: canonical.id, title: canonical.name, mimeType: canonical.mimeType,
    modifiedAt: canonical.modifiedTime, externalLink: canonical.webViewLink,
    ...(canonical.version !== undefined ? { sourceVersion: canonical.version } : {}),
    ...(canonical.md5Checksum !== undefined ? { contentChecksum: canonical.md5Checksum } : {}),
  });
}

@Injectable()
export class DriveService {
  constructor(@Inject(AuthService) private readonly auth: AuthService, @Inject(ConfigService) private readonly config: ConfigService) {}

  async listFolders(userId: string, options: FolderQueryDto): Promise<{ folders: DriveFolder[]; nextPageToken?: string }> {
    try {
      const drive = createDriveClient({ version: 'v3', auth: await this.auth.getGoogleClient(userId) });
      const { data } = await drive.files.list({
        q: folderSearchQuery(options),
        spaces: 'drive',
        pageSize: 50,
        orderBy: 'name_natural',
        fields: 'nextPageToken,files(id,name)',
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
        ...(options.pageToken ? { pageToken: options.pageToken } : {}),
      }, { timeout: 20_000 });
      return {
        folders: (data.files ?? []).map(folderFromGoogle),
        ...(data.nextPageToken ? { nextPageToken: data.nextPageToken } : {}),
      };
    } catch (error) { throw googleError(error, 'Drive'); }
  }

  async getFolder(userId: string, folderId: string): Promise<DriveFolder> {
    try {
      const drive = createDriveClient({ version: 'v3', auth: await this.auth.getGoogleClient(userId) });
      const { data } = await drive.files.get({
        fileId: folderId,
        fields: 'id,name,mimeType,trashed',
        supportsAllDrives: true,
      }, { timeout: 20_000 });
      if (data.trashed || data.mimeType !== 'application/vnd.google-apps.folder') {
        throw new BadRequestException('Choose an available Google Drive folder.');
      }
      return folderFromGoogle(data);
    } catch (error) { throw googleError(error, 'Drive'); }
  }

  async listFiles(userId: string, options: DriveFilesQueryDto): Promise<{ files: DriveFile[]; nextPageToken?: string }> {
    try {
      const drive = createDriveClient({ version: 'v3', auth: await this.auth.getGoogleClient(userId) });
      const supported = SUPPORTED_DRIVE_MIME_TYPES.map((mime) => `mimeType = '${mime}'`).join(' or ');
      const { data } = await drive.files.list({
        q: `trashed = false and '${escapeDriveQuery(options.folderId)}' in parents and (${supported})`,
        spaces: 'drive',
        pageSize: 50,
        orderBy: 'modifiedTime desc,name',
        fields: 'nextPageToken,files(id,name,mimeType,modifiedTime,version,md5Checksum)',
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
        ...(options.pageToken ? { pageToken: options.pageToken } : {}),
      }, { timeout: 20_000 });
      return {
        files: (data.files ?? []).map(fileFromGoogle),
        ...(data.nextPageToken ? { nextPageToken: data.nextPageToken } : {}),
      };
    } catch (error) { throw googleError(error, 'Drive'); }
  }

  /** Bytes stay in memory and are released only after source revision/checksum checks. */
  async downloadFile(userId: string, fileId: string, expectedVersion?: string): Promise<Buffer> {
    try {
      const maxBytes = this.config.get<number>('GOOGLE_DOWNLOAD_MAX_BYTES', 20 * 1024 * 1024);
      const drive = createDriveClient({ version: 'v3', auth: await this.auth.getGoogleClient(userId) });
      const readMetadata = async (): Promise<drive_v3.Schema$File> => {
        const { data } = await drive.files.get({
          fileId, fields: 'id,name,mimeType,modifiedTime,version,md5Checksum,size,capabilities(canDownload),trashed', supportsAllDrives: true,
        }, { timeout: 20_000 });
        if (data.trashed || !SUPPORTED_DRIVE_MIME_TYPES.some((type) => type === data.mimeType)) {
          throw new BadRequestException('This file type is not supported for CareDesk.');
        }
        if (data.capabilities?.canDownload === false) throw new BadRequestException('The file owner has disabled downloading this document.');
        if (Number(data.size ?? 0) > maxBytes) throw new PayloadTooLargeException('Document exceeds the download size limit.');
        return data;
      };
      const before = await readMetadata();
      const beforeVersion = metadataVersion(before, fileId);
      if (expectedVersion !== undefined && beforeVersion !== expectedVersion) {
        throw new ConflictException('The Drive document changed after inventory. Sync and review the current revision before processing.');
      }
      const response = await drive.files.get({ fileId, alt: 'media', supportsAllDrives: true }, {
        responseType: 'stream', timeout: 30_000,
      });
      const chunks: Buffer[] = [];
      let length = 0;
      try {
        for await (const chunk of response.data as AsyncIterable<unknown>) {
          if (!(chunk instanceof Uint8Array) && typeof chunk !== 'string') {
            throw new BadRequestException('Google returned invalid document bytes.');
          }
          const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk);
          length += buffer.length;
          if (length > maxBytes) throw new PayloadTooLargeException('Document exceeds the download size limit.');
          chunks.push(buffer);
        }
        const bytes = Buffer.concat(chunks, length);
        const after = await readMetadata();
        const afterVersion = metadataVersion(after, fileId);
        if (beforeVersion !== afterVersion || (expectedVersion !== undefined && afterVersion !== expectedVersion)) {
          throw new ConflictException('The Drive document changed during download. Sync and review the current revision before processing.');
        }
        if ((before.size != null && Number(before.size) !== bytes.length) || (after.size != null && Number(after.size) !== bytes.length)) {
          throw new ConflictException('The downloaded document size did not match its source revision. Retry sync.');
        }
        const digest = createHash('md5').update(bytes).digest('hex');
        if ((before.md5Checksum && before.md5Checksum.toLowerCase() !== digest) || (after.md5Checksum && after.md5Checksum.toLowerCase() !== digest)) {
          throw new ConflictException('The downloaded document did not match its source checksum. Retry sync.');
        }
        return bytes;
      } finally {
        response.data.destroy();
      }
    } catch (error) { throw googleError(error, 'Drive'); }
  }
}
