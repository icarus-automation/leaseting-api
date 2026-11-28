import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsNumber, IsOptional, IsUUID, Max, Min, ValidateIf } from 'class-validator';
import { ParkingRoundingMode } from '@prisma/client';

import { MAX_PESO_AMOUNT, MAX_PESO_MESSAGE } from '../../../common/constants/peso.const';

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

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_PESO_AMOUNT, { message: MAX_PESO_MESSAGE })
  lostTicketFee?: number | null;
}
