import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsNumber, IsOptional, IsUUID, Max, Min, ValidateIf } from 'class-validator';
import { ParkingRoundingMode } from '@prisma/client';

export class UpdateParkingRulesDTO {
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1440)
  graceMinutes!: number;

  @IsUUID()
  defaultTransientRatePlanId!: string;

  @IsEnum(ParkingRoundingMode)
  roundingMode!: ParkingRoundingMode;

  /** Stored for a later surcharge; unused in v1. Null clears it. */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  lostTicketFee?: number | null;
}
