import { Type } from 'class-transformer';
import { IsDateString, IsNumber, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';

export class CreatePaymentSubmissionDTO {
  @IsUUID()
  billId!: string;

  @IsUUID()
  destinationId!: string;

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

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  residentNote?: string;
}
