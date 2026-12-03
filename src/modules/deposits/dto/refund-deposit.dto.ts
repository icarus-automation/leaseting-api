import { Type } from 'class-transformer';
import { IsDateString, IsNumber, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';

import { MAX_PESO_AMOUNT, MAX_PESO_MESSAGE } from '../../../common/constants/peso.const';

/** Held deposit funds returned to the tenant, mid-lease or at move-out. */
export class RefundDepositDTO {
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(MAX_PESO_AMOUNT, { message: MAX_PESO_MESSAGE })
  amount!: number;

  /** The day the money went back to the tenant. Not after today. */
  @IsDateString()
  refundedOn!: string;

  /** A check number or transfer reference, when there is one. */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  referenceNo?: string;

  /** How and why it was returned, for the ledger and the audit log. */
  @IsString()
  @MinLength(1, { message: 'Add a note on how the deposit was returned' })
  @MaxLength(500)
  note!: string;
}
