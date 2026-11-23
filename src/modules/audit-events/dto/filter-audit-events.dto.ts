import { AuditAction } from '@prisma/client';
import { IsEnum, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';

import { PaginationQueryDTO } from '../../../common/dto/pagination-query.dto';
import { AUDIT_AREAS } from '../audit-areas';
import type { AuditArea } from '../audit-areas';

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DATE_ONLY_MESSAGE = '$property must be a date like 2026-10-30';

export class FilterAuditEventsDTO extends PaginationQueryDTO {
  /** User id of whoever made the change. */
  @IsOptional()
  @IsUUID()
  actorId?: string;

  @IsOptional()
  @IsIn([...AUDIT_AREAS])
  area?: AuditArea;

  @IsOptional()
  @IsEnum(AuditAction)
  action?: AuditAction;

  /** A property the target belongs to. */
  @IsOptional()
  @IsUUID()
  propertyId?: string;

  /** First Manila day to include. */
  @IsOptional()
  @Matches(DATE_ONLY, { message: DATE_ONLY_MESSAGE })
  from?: string;

  /** Last Manila day to include. */
  @IsOptional()
  @Matches(DATE_ONLY, { message: DATE_ONLY_MESSAGE })
  to?: string;

  /** Case-insensitive match on the target's name. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;
}
