import { BillType } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsDateString,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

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
