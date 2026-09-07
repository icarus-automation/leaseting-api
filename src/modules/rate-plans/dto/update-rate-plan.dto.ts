import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { ParkingBillingBasis } from '@prisma/client';

import { RatePlanAmountDTO, RatePlanDurationTierDTO } from './create-rate-plan.dto';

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

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @ValidateNested({ each: true })
  @Type(() => RatePlanDurationTierDTO)
  durationTiers?: RatePlanDurationTierDTO[];

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1439)
  windowStartMinute?: number | null;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1439)
  windowEndMinute?: number | null;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => RatePlanAmountDTO)
  overtimeAmounts?: RatePlanAmountDTO[];
}
