import { IsDateString, IsEnum, IsOptional, IsUUID } from 'class-validator';

export enum RevenueBasis {
  BILLED = 'BILLED',
  COLLECTED = 'COLLECTED',
}

export class RevenueByTenantQueryDTO {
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
