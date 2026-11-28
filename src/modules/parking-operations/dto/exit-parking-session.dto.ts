import { Type } from 'class-transformer';
import { IsNumber, IsOptional, IsUUID, Max, Min } from 'class-validator';

import { MAX_PESO_AMOUNT, MAX_PESO_MESSAGE } from '../../../common/constants/peso.const';

export class ExitParkingSessionDTO {
  @IsUUID()
  shiftId!: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_PESO_AMOUNT, { message: MAX_PESO_MESSAGE })
  amountTendered!: number;

  @IsOptional()
  @IsUUID()
  ratePlanId?: string;
}
