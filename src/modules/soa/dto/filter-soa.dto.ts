import { SoaSmsStatus } from '@prisma/client';
import { IsEnum, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

import { IsDateOnly } from '../../../common/dto/date-only.decorator';
import { PaginationQueryDTO } from '../../../common/dto/pagination-query.dto';

export class FilterSoaDTO extends PaginationQueryDTO {
  @IsOptional()
  @IsUUID()
  leaseId?: string;

  @IsOptional()
  @IsUUID()
  ownershipId?: string;

  @IsOptional()
  @IsUUID()
  residentId?: string;

  /** The property of the statement's lease or ownership unit. */
  @IsOptional()
  @IsUUID()
  propertyId?: string;

  /** Words in the SOA number, the tenant's name or the unit number. Every word must match. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;

  @IsOptional()
  @IsEnum(SoaSmsStatus)
  smsStatus?: SoaSmsStatus;

  /** First statement date to include. */
  @IsOptional()
  @IsDateOnly()
  statementFrom?: string;

  /** Last statement date to include. */
  @IsOptional()
  @IsDateOnly()
  statementTo?: string;
}
