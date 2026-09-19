import { BillType } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsBoolean, IsEnum, IsIn, IsNumber, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';

import { PaginationQueryDTO } from '../../../common/dto/pagination-query.dto';
import { toBoolean, toNumber } from '../../../common/dto/query-transforms';

export type TenantScope = 'active' | 'archived' | 'all';

export class FilterTenantsDTO extends PaginationQueryDTO {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;

  @IsOptional()
  @IsIn(['active', 'archived', 'all'])
  scope?: TenantScope;

  @IsOptional()
  @IsUUID()
  propertyId?: string;

  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  hasBalance?: boolean;

  @IsOptional()
  @Transform(toNumber)
  @IsNumber()
  @Min(0)
  balanceMin?: number;

  @IsOptional()
  @IsEnum(BillType)
  billType?: BillType;

  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  overdueOnly?: boolean;
}
