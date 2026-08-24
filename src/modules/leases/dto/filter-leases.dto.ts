import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

import { PaginationQueryDTO } from '../../../common/dto/pagination-query.dto';
import { toBoolean, toNumber } from '../../../common/dto/query-transforms';
import { MAX_EXPIRY_HORIZON_DAYS } from '../lease-expiry.const';

export class FilterLeasesDTO extends PaginationQueryDTO {
  @IsOptional()
  @IsUUID()
  unitId?: string;

  @IsOptional()
  @IsUUID()
  tenantId?: string;

  /** Leases on units in this property. */
  @IsOptional()
  @IsUUID()
  propertyId?: string;

  /** Case-insensitive match against the tenant's name. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;

  // true = only leases currently in force; false = only past/terminated/future ones.
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  active?: boolean;

  /**
   * Leases whose term ends within this many days — the renewal queue.
   *
   * Terminated leases are excluded: an early termination has already answered
   * the question this filter asks, and listing it beside live leases due for
   * renewal invites someone to chase a tenant who has gone.
   */
  @IsOptional()
  @Transform(toNumber)
  @IsInt()
  @Min(0)
  @Max(MAX_EXPIRY_HORIZON_DAYS)
  expiringInDays?: number;

  /** Inclusive end-date window (yyyy-MM-dd), for an explicit range. */
  @IsOptional()
  @IsDateString()
  endFrom?: string;

  @IsOptional()
  @IsDateString()
  endTo?: string;
}
