import { Type } from 'class-transformer';
import {
  IsArray,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { ParkingBillingBasis } from '@prisma/client';

import { RatePlanAmountDTO } from './create-rate-plan.dto';

export class UpdateRatePlanDTO {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  name?: string;

  @IsOptional()
  @IsEnum(ParkingBillingBasis)
  billingBasis?: ParkingBillingBasis;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(365)
  increment?: number;

  /** Replace-all when present. Omit to leave prices unchanged. */
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => RatePlanAmountDTO)
  amounts?: RatePlanAmountDTO[];
}
