import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsDateString, IsNumber, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';

import { MAX_PESO_AMOUNT, MAX_PESO_MESSAGE } from '../../../common/constants/peso.const';
import { PaymentMethodFieldsDTO } from '../../payment-destinations/dto/payment-method-fields.dto';

export class CreatePaymentDTO extends PaymentMethodFieldsDTO {
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(MAX_PESO_AMOUNT, { message: MAX_PESO_MESSAGE })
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

  /** Multipart forms send this as the string "true". Absent means do not override a pending proof. */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  confirmPendingProof?: boolean;
}
