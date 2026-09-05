import { BillStatus, BillType } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
} from 'class-validator';

import { PaginationQueryDTO } from '../../../common/dto/pagination-query.dto';
import { toBoolean, toNumber } from '../../../common/dto/query-transforms';

export class FilterBillsDTO extends PaginationQueryDTO {
  /** Exact source record, used by calendar entry links. Still tenant-scoped. */
  @IsOptional()
  @IsUUID()
  billId?: string;

  @IsOptional()
  @IsUUID()
  leaseId?: string;

  /** All bills across the tenant's leases (tenant-profile "view in Bills"). */
  @IsOptional()
  @IsUUID()
  tenantId?: string;

  /** Every bill raised against a unit in this property. */
  @IsOptional()
  @IsUUID()
  propertyId?: string;

  /** Case-insensitive match against the billed tenant's name. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;

  @IsOptional()
  @IsEnum(BillStatus)
  status?: BillStatus;

  @IsOptional()
  @IsEnum(BillType)
  type?: BillType;

  /** Unpaid bills whose due date is today. */
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  dueToday?: boolean;

  /** Unpaid bills past their due date. */
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  overdue?: boolean;

  /** Only bills carrying a meter-reading breakdown (previous-reading autofill). */
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  hasReading?: boolean;

  /** Inclusive due-date window (yyyy-MM-dd) — "bills due in August". */
  @IsOptional()
  @IsDateString()
  dueFrom?: string;

  @IsOptional()
  @IsDateString()
  dueTo?: string;

  /**
   * Bounds on the bill's face amount, not its open balance.
   *
   * Face value is what the grid's Amount column shows and what a manager means
   * by "bills over ₱1,000". Filtering the balance instead would make a partly
   * paid ₱5,000 bill vanish from a "over ₱1,000" list once ₱4,500 landed,
   * which reads as data loss rather than as a filter.
   */
  @IsOptional()
  @Transform(toNumber)
  @IsNumber()
  @Min(0)
  amountMin?: number;

  @IsOptional()
  @Transform(toNumber)
  @IsNumber()
  @Min(0)
  amountMax?: number;
}
