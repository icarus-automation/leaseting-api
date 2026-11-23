import { BillType, ChargeFrequency } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsEnum, IsIn, IsNumber, IsOptional, IsString, MaxLength, Min, MinLength } from 'class-validator';

import { MANUAL_BILL_TYPES, manualBillTypeMessage } from '../../bills/bill-type-labels.const';

export class CreateChargeItemDTO {
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  name!: string;

  @IsOptional()
  @IsIn(MANUAL_BILL_TYPES, { message: manualBillTypeMessage })
  billType?: BillType;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  defaultAmount?: number | null;

  /** MONTHLY (the default) can be a lease line; ONE_TIME is billed once, on its own. */
  @IsOptional()
  @IsEnum(ChargeFrequency)
  frequency?: ChargeFrequency;
}
