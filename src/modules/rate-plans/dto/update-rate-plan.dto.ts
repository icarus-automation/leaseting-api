import { Type } from 'class-transformer';
import { IsArray, IsEnum, IsOptional, IsString, MaxLength, MinLength, ValidateNested } from 'class-validator';
import { ParkingBillingPeriod } from '@prisma/client';

import { RatePlanAmountDTO } from './create-rate-plan.dto';

export class UpdateRatePlanDTO {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  name?: string;

  @IsOptional()
  @IsEnum(ParkingBillingPeriod)
  billingPeriod?: ParkingBillingPeriod;

  /** Replace-all when present. Omit to leave prices unchanged. */
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => RatePlanAmountDTO)
  amounts?: RatePlanAmountDTO[];
}
