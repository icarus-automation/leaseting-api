import { PaymentMethod } from '@prisma/client';
import { IsDateString, IsEnum, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

/**
 * How a staff member received money. Whether the fields fit the method is checked by
 * assertPaymentMethodShape; whether the destination is usable at the property by
 * PaymentDestinationsService.resolvePaymentMethod.
 */
export class PaymentMethodFieldsDTO {
  @IsEnum(PaymentMethod)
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
