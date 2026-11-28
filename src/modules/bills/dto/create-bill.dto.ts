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
import { MANUAL_BILL_TYPES, manualBillTypeMessage } from '../bill-type-labels.const';
import { UtilityDetailDTO } from './utility-detail.dto';

export class CreateBillDTO {
  @IsIn(MANUAL_BILL_TYPES, { message: manualBillTypeMessage })
  type!: BillType;

  /** Names the bill after this charge item, such as Key Replacement, and takes its type. */
  @IsOptional()
  @IsUUID()
  chargeItemId?: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(MAX_PESO_AMOUNT, { message: MAX_PESO_MESSAGE })
  amount!: number;

  @IsDateString()
  dueDate!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => UtilityDetailDTO)
  utilityDetail?: UtilityDetailDTO;
}
