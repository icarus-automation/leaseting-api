import { AuditAction } from '@prisma/client';
import { IsEnum, IsOptional, IsUUID, Matches } from 'class-validator';

import { PaginationQueryDTO } from '../../../common/dto/pagination-query.dto';

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DATE_ONLY_MESSAGE = '$property must be a date like 2026-10-30';

export class FilterAuditEventsDTO extends PaginationQueryDTO {
  /** User id of whoever made the change. */
  @IsOptional()
  @IsUUID()
  actorId?: string;

  @IsOptional()
  @IsEnum(AuditAction)
  action?: AuditAction;

  /** First Manila day to include. */
  @IsOptional()
  @Matches(DATE_ONLY, { message: DATE_ONLY_MESSAGE })
  from?: string;

  /** Last Manila day to include. */
  @IsOptional()
  @Matches(DATE_ONLY, { message: DATE_ONLY_MESSAGE })
  to?: string;
}
