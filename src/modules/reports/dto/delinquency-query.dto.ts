import { Type } from 'class-transformer';
import { IsDateString, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';

import { TenantDetailQueryDTO } from './tenant-detail-query.dto';

export class DelinquencyQueryDTO extends TenantDetailQueryDTO {
  @IsOptional()
  @IsDateString()
  asOf?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(36)
  months: number = 12;

  @IsOptional()
  @IsUUID()
  propertyId?: string;
}
