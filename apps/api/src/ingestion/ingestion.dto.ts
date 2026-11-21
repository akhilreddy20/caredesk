import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import type { SourceType } from '@caredesk/shared';

export class SyncSourceDto {
  @IsOptional()
  @IsString()
  @MaxLength(8192)
  pageToken?: string;
}

export class ItemsQueryDto {
  @IsOptional()
  @IsIn(['drive', 'gmail'])
  sourceType?: SourceType;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  page = 1;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize = 25;
}
