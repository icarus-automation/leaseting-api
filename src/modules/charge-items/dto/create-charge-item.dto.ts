import { BillType } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsIn, IsNumber, IsOptional, IsString, MaxLength, Min, MinLength } from 'class-validator';

import { MANUAL_BILL_TYPES, MANUAL_BILL_TYPE_MESSAGE } from '../../bills/bill-type-labels.const';

export class CreateChargeItemDTO {
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  name!: string;

  @IsOptional()
  @IsIn(MANUAL_BILL_TYPES, { message: MANUAL_BILL_TYPE_MESSAGE })
  billType?: BillType;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  defaultAmount?: number | null;
}
