import { Type } from 'class-transformer';
import { IsIn, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';

import { MAX_PESO_AMOUNT, MAX_PESO_MESSAGE } from '../../../common/constants/peso.const';
import {
  EXIT_PAYMENT_METHODS,
  EXIT_PAYMENT_METHOD_MESSAGE,
  type ExitPaymentMethod,
} from '../parking-exit-payment.util';

export class ExitParkingSessionDTO {
  @IsUUID()
  shiftId!: string;

  /** Cash handed over, or for a non-cash payment the amount the payer sent: the quoted fee. */
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_PESO_AMOUNT, { message: MAX_PESO_MESSAGE })
  amountTendered!: number;

  /** A plan other than the best rate, picked by the attendant. Omitted: the best rate. */
  @IsOptional()
  @IsUUID()
  ratePlanId?: string;

  /** Omitted by builds that predate non-cash exits: cash. */
  @IsOptional()
  @IsIn(EXIT_PAYMENT_METHODS, { message: EXIT_PAYMENT_METHOD_MESSAGE })
  method?: ExitPaymentMethod;

  /** ONLINE only: an enabled payment destination of the shift's property. */
  @IsOptional()
  @IsUUID()
  destinationId?: string;

  /** ONLINE only, required: the last 4 characters of the payer's reference number. */
  @IsOptional()
  @IsString()
  @MaxLength(8)
  referenceLast4?: string;

  /** ONLINE only, optional: the payer's whole reference number. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  reference?: string;
}
