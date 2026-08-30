import { PaymentMethod } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsDateString, IsEnum, IsNumber, IsOptional, IsString, MaxLength, Min, MinLength } from 'class-validator';

// Arrives as multipart/form-data (optional receipt file), so number fields
// need explicit coercion. `notes` is the collection memo — required so a
// staff-recorded payment always explains how the money was received.
export class CreatePaymentDTO {
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  amount!: number;

  @IsDateString()
  paidOn!: string;

  @IsEnum(PaymentMethod)
  method!: PaymentMethod;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  referenceNo?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  notes!: string;
}
