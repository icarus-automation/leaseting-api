import { BillType } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsDateString,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

import { MAX_PESO_AMOUNT, MAX_PESO_MESSAGE } from '../../../common/constants/peso.const';
import { MANUAL_BILL_TYPES, manualBillTypeMessage } from '../../bills/bill-type-labels.const';

/** A bill raised for what the deposit is withheld for, such as damages or cleaning. */
export class WithholdingBillDTO {
  @IsIn(MANUAL_BILL_TYPES, { message: manualBillTypeMessage })
  type!: BillType;

  /** Names the bill after this charge item and takes its type, as when adding a bill. */
  @IsOptional()
  @IsUUID()
  chargeItemId?: string;

  /** The bill's full amount. The deposit may cover only part of it. */
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(MAX_PESO_AMOUNT, { message: MAX_PESO_MESSAGE })
  amount!: number;

  /** Left out: the day the deposit is applied. */
  @IsOptional()
  @IsDateString()
  dueDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;
}

/**
 * Held deposit funds used to pay one of the lease's bills, which turns that portion into
 * revenue. Name an unpaid bill (billId) or raise one (newBill), never both, so withheld
 * funds always settle a bill and never sit as unapplied credit.
 */
export class ApplyDepositDTO {
  @IsOptional()
  @IsUUID()
  billId?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => WithholdingBillDTO)
  newBill?: WithholdingBillDTO;

  /** How much of the deposit to apply: no more than the lease holds or the bill still owes. */
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(MAX_PESO_AMOUNT, { message: MAX_PESO_MESSAGE })
  amount!: number;

  /** Left out: today. Not after today. */
  @IsOptional()
  @IsDateString()
  appliedOn?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
