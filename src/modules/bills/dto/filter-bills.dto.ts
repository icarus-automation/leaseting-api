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
  @IsOptional()
  @IsUUID()
  billId?: string;

  @IsOptional()
  @IsUUID()
  leaseId?: string;

  @IsOptional()
  @IsUUID()
  ownershipId?: string;

  @IsOptional()
  @IsUUID()
  residentId?: string;

  @IsOptional()
  @IsUUID()
  propertyId?: string;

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

  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  dueToday?: boolean;

  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  overdue?: boolean;

  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  hasReading?: boolean;

  @IsOptional()
  @IsDateString()
  dueFrom?: string;

  @IsOptional()
  @IsDateString()
  dueTo?: string;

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
