import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsInt,
  IsNumber,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { ParkingBillingBasis } from '@prisma/client';

export class RatePlanAmountDTO {
  @IsUUID()
  vehicleTypeId!: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  amount!: number;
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
}
