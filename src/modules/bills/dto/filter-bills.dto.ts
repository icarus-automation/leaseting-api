import { BillStatus, BillType } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsBoolean, IsEnum, IsOptional, IsUUID } from 'class-validator';

import { PaginationQueryDTO } from '../../../common/dto/pagination-query.dto';

const toBoolean = ({ value }: { value: unknown }): unknown =>
  value === 'true' ? true : value === 'false' ? false : value;

export class FilterBillsDTO extends PaginationQueryDTO {
  @IsOptional()
  @IsUUID()
  leaseId?: string;

  /** All bills across the tenant's leases (tenant-profile "view in Bills"). */
  @IsOptional()
  @IsUUID()
  tenantId?: string;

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
}
