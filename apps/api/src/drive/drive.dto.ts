import { Transform } from 'class-transformer';
import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export class FolderQueryDto {
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9_-]+$/)
  @MaxLength(200)
  parentId?: string;

  @IsOptional()
  @IsString()
  @Transform(({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value)
  @MaxLength(200)
  q?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  pageToken?: string;
}

export class DriveFilesQueryDto {
  @IsString()
  @Matches(/^[A-Za-z0-9_-]+$/)
  @MaxLength(200)
  folderId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  pageToken?: string;
}
