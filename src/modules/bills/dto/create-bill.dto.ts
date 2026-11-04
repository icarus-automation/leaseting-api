import { BillType } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsDateString,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

import { MANUAL_BILL_TYPES, manualBillTypeMessage } from '../bill-type-labels.const';
import { UtilityDetailDTO } from './utility-detail.dto';

export class CreateBillDTO {
  @IsIn(MANUAL_BILL_TYPES, { message: manualBillTypeMessage })
  type!: BillType;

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
