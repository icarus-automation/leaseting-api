import { PaymentMethod } from '@prisma/client';
import { IsDateString, IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

import { COLLECTED_PAYMENT_METHODS, COLLECTED_PAYMENT_METHOD_MESSAGE } from '../payment-method.rules';

/**
 * How a staff member received money. Whether the fields fit the method is checked by
 * assertPaymentMethodShape; whether the destination is usable at the property by
 * PaymentDestinationsService.resolvePaymentMethod.
 */
export class PaymentMethodFieldsDTO {
  @IsIn(COLLECTED_PAYMENT_METHODS, { message: COLLECTED_PAYMENT_METHOD_MESSAGE })
  method!: PaymentMethod;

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
}
