import { Type } from 'class-transformer';
import { IsDateString, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';

import { MAX_PESO_AMOUNT, MAX_PESO_MESSAGE } from '../../../common/constants/peso.const';

export class CreatePaymentSubmissionDTO {
  @IsUUID()
  billId!: string;

  @IsUUID()
  destinationId!: string;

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

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  residentNote?: string;
}
