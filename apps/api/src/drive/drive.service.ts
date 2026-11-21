import { BadRequestException, Inject, Injectable, PayloadTooLargeException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { drive as createDriveClient, type drive_v3 } from 'googleapis/build/src/apis/drive';
import type { DriveFile, DriveFolder } from '@caredesk/shared';
import { AuthService } from '../auth/auth.service';
import { maskSensitiveText } from '../common/privacy';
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
  return {
    id: file.id,
    name: maskSensitiveText(file.name ?? 'Untitled document'),
    mimeType: file.mimeType,
    modifiedTime: file.modifiedTime ?? null,
    webViewLink: `https://drive.google.com/file/d/${encodeURIComponent(file.id)}/view`,
  };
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
        fields: 'nextPageToken,files(id,name,mimeType,modifiedTime)',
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

  /** Internal future ingestion hook. Bytes exist only in memory and are never written to disk. */
  async downloadFile(userId: string, fileId: string): Promise<Buffer> {
    try {
      const maxBytes = this.config.get<number>('GOOGLE_DOWNLOAD_MAX_BYTES', 20 * 1024 * 1024);
      const drive = createDriveClient({ version: 'v3', auth: await this.auth.getGoogleClient(userId) });
      const metadata = await drive.files.get({
        fileId, fields: 'mimeType,size,capabilities(canDownload),trashed', supportsAllDrives: true,
      }, { timeout: 20_000 });
      if (metadata.data.trashed || !SUPPORTED_DRIVE_MIME_TYPES.some((type) => type === metadata.data.mimeType)) {
        throw new BadRequestException('This file type is not supported for CareDesk.');
      }
      if (metadata.data.capabilities?.canDownload === false) {
        throw new BadRequestException('The file owner has disabled downloading this document.');
      }
      if (Number(metadata.data.size ?? 0) > maxBytes) throw new PayloadTooLargeException('Document exceeds the download size limit.');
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
        return Buffer.concat(chunks, length);
      } finally {
        response.data.destroy();
      }
    } catch (error) { throw googleError(error, 'Drive'); }
  }
}
