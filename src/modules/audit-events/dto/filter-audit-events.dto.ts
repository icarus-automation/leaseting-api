import { AuditAction } from '@prisma/client';
import { IsEnum, IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

import { IsDateOnly } from '../../../common/dto/date-only.decorator';
import { PaginationQueryDTO } from '../../../common/dto/pagination-query.dto';
import { AUDIT_AREAS } from '../audit-areas';
import type { AuditArea } from '../audit-areas';

export class FilterAuditEventsDTO extends PaginationQueryDTO {
  /** User id of whoever made the change. */
  @IsOptional()
  @IsUUID()
  actorId?: string;

  /** Words in the name or email of whoever made the change. Every word must match. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  actor?: string;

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
  @IsDateOnly()
  from?: string;

  /** Last Manila day to include. */
  @IsOptional()
  @IsDateOnly()
  to?: string;

  /**
   * Words matched against the target label, the action, the target type, and
   * the before/after snapshot. Every word must match somewhere on the entry.
   */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;
}
