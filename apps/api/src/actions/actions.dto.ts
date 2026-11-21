import { Type } from 'class-transformer';
import { IsIn, IsInt, IsISO8601, IsOptional, IsUUID, Max, Min } from 'class-validator';
import type { Language } from '@caredesk/shared';
import type { ActionKind, ActionSeverity } from './action-rules';

export class ActionsQuery {
  @IsOptional() @IsUUID()
  memberId?: string;

  @IsOptional() @IsIn(['expiring', 'overdue', 'missing', 'mismatch', 'payment_due'])
  kind?: ActionKind;

  @IsOptional() @IsIn(['info', 'warn', 'critical'])
  severity?: ActionSeverity;

  @IsOptional() @IsIn(['open', 'snoozed', 'handled'])
  status?: 'open' | 'snoozed' | 'handled';

  @IsOptional() @IsIn(['en', 'hi'])
  language?: Language;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100000)
  page?: number;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  pageSize?: number;
}

export class UpdateActionBody {
  @IsIn(['handled', 'snoozed'])
  status!: 'handled' | 'snoozed';

  @IsOptional() @IsISO8601({ strict: true, strictSeparator: true })
  snoozedUntil?: string;
}
