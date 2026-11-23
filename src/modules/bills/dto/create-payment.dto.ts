import { Type } from 'class-transformer';
import { IsDateString, IsNumber, IsOptional, IsString, MaxLength, Min, MinLength } from 'class-validator';

import { PaymentMethodFieldsDTO } from '../../payment-destinations/dto/payment-method-fields.dto';

export class CreatePaymentDTO extends PaymentMethodFieldsDTO {
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  amount!: number;

  @IsDateString()
  paidOn!: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  referenceNo?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  notes!: string;
}
