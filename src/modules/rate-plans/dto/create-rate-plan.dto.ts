import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsNumber,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { ParkingBillingPeriod } from '@prisma/client';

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

  @IsEnum(ParkingBillingPeriod)
  billingPeriod!: ParkingBillingPeriod;

  @IsArray()
  @ArrayMinSize(1, { message: 'Set a price for at least one vehicle type' })
  @ValidateNested({ each: true })
  @Type(() => RatePlanAmountDTO)
  amounts!: RatePlanAmountDTO[];
}
