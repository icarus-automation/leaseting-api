import { PaymentMethod } from '@prisma/client';
import { IsDateString, IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

import { COLLECTED_PAYMENT_METHODS, COLLECTED_PAYMENT_METHOD_MESSAGE } from '../../payment-destinations/payment-method.rules';

/**
 * How a pass month was paid, with the same rules as a bill payment. `method` may be
 * left out by terminal builds that predate it: then a destination means ONLINE and
 * none means CASH (see inferPassPaymentMethod).
 */
export class PassPaymentFieldsDTO {
  @IsOptional()
  @IsIn(COLLECTED_PAYMENT_METHODS, { message: COLLECTED_PAYMENT_METHOD_MESSAGE })
  method?: PaymentMethod;

  /** Required for ONLINE: the destination the money went to. */
  @IsOptional()
  @IsUUID()
  destinationId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  checkNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  checkBank?: string;

  @IsOptional()
  @IsDateString()
  checkDate?: string;

  /** An attendant's open shift. Staff leave it out. */
  @IsOptional()
  @IsUUID()
  shiftId?: string;
}
