import { BillType, ChargeFrequency } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsBoolean, IsEnum, IsIn, IsNumber, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';

import { MAX_PESO_AMOUNT, MAX_PESO_MESSAGE } from '../../../common/constants/peso.const';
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
  @Max(MAX_PESO_AMOUNT, { message: MAX_PESO_MESSAGE })
  defaultAmount?: number | null;

  /** MONTHLY (the default) can be a lease line; ONE_TIME is billed once, on its own. */
  @IsOptional()
  @IsEnum(ChargeFrequency)
  frequency?: ChargeFrequency;

  /**
   * Track as refundable deposit: payments on its bills are held on the lease's deposit
   * ledger instead of counting as revenue. Only one-time items billed as OTHER. Left out: no.
   */
  @IsOptional()
  @IsBoolean()
  isDeposit?: boolean;
}
