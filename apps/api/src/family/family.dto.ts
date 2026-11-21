import { Transform } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsISO8601, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import { RELATIONS, type Relation } from '@caredesk/shared';

export class UpsertMemberBody {
  @IsOptional() @IsUUID('4')
  id?: string;

  @IsString() @MinLength(1) @MaxLength(120)
  @Transform(({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value)
  name!: string;

  @IsIn(RELATIONS)
  relation!: Relation;

  @IsOptional() @IsISO8601({ strict: true })
  dateOfBirth?: string | null;

  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @MinLength(1, { each: true }) @MaxLength(120, { each: true })
  aliases?: string[];
}
