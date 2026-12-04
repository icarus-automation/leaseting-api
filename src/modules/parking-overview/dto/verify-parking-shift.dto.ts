import { Type } from 'class-transformer';
import { IsNumber, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

import { MAX_PESO_AMOUNT, MAX_PESO_MESSAGE } from '../../../common/constants/peso.const';

export class VerifyParkingShiftDTO {
  /** The cash the supervisor counted from the attendant's drawer. */
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_PESO_AMOUNT, { message: MAX_PESO_MESSAGE })
  receivedCash!: number;

  /** Optional, also when the received cash differs from the declared cash. */
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;
}
