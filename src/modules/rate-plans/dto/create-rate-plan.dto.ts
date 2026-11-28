import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { ParkingBillingBasis } from '@prisma/client';

import { MAX_PESO_AMOUNT, MAX_PESO_MESSAGE } from '../../../common/constants/peso.const';

export class RatePlanAmountDTO {
  @IsUUID()
  vehicleTypeId!: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_PESO_AMOUNT, { message: MAX_PESO_MESSAGE })
  amount!: number;
}

export class RatePlanDurationTierDTO {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10080)
  incrementCount!: number;

  @IsArray()
  @ArrayMinSize(1, { message: 'Set a price for at least one vehicle type on each opening band' })
  @ValidateNested({ each: true })
  @Type(() => RatePlanAmountDTO)
  amounts!: RatePlanAmountDTO[];
}

export class CreateRatePlanDTO {
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  name!: string;

  @IsEnum(ParkingBillingBasis)
  billingBasis!: ParkingBillingBasis;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(365)
  increment!: number;

  @IsArray()
  @ArrayMinSize(1, { message: 'Set a price for at least one vehicle type' })
  @ValidateNested({ each: true })
  @Type(() => RatePlanAmountDTO)
  amounts!: RatePlanAmountDTO[];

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
