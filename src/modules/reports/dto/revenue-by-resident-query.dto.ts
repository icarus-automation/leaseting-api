import { IsDateString, IsEnum, IsOptional, IsUUID } from 'class-validator';

import { TenantDetailQueryDTO } from './tenant-detail-query.dto';

export enum RevenueBasis {
  BILLED = 'BILLED',
  COLLECTED = 'COLLECTED',
}

export class RevenueByResidentQueryDTO extends TenantDetailQueryDTO {
  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;

  @IsOptional()
  @IsEnum(RevenueBasis)
  basis: RevenueBasis = RevenueBasis.BILLED;

  @IsOptional()
  @IsUUID()
  propertyId?: string;
}
