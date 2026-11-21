import { Transform } from 'class-transformer';
import { IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { DEFAULT_GMAIL_QUERY } from '@caredesk/shared';

export class SelectDriveSourceDto {
  @IsString()
  @Matches(/^[A-Za-z0-9_-]+$/)
  @MaxLength(200)
  folderId!: string;
}

export class SelectGmailSourceDto {
  @IsString()
  @Transform(({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value)
  @MinLength(1)
  @MaxLength(2000)
  query = DEFAULT_GMAIL_QUERY;

  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9_-]+$/)
  @MaxLength(200)
  labelId?: string;
}
