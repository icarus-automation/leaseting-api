import { Type } from 'class-transformer';
import { IsDateString, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';

import { MAX_PESO_AMOUNT, MAX_PESO_MESSAGE } from '../../../common/constants/peso.const';

/** A deposit bill raised on a lease after move-in. Its payment is recorded as for any bill. */
export class PostDepositChargeDTO {
  /** A charge item tracked as a refundable deposit, such as the system Security Deposit. */
  @IsUUID()
  chargeItemId!: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(MAX_PESO_AMOUNT, { message: MAX_PESO_MESSAGE })
  amount!: number;

  @IsDateString()
  dueDate!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;
}
