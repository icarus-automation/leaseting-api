import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

import { MAX_PESO_AMOUNT, MAX_PESO_MESSAGE } from '../../../common/constants/peso.const';

export class CreateLeaseDTO {
  @IsUUID()
  unitId!: string;

  @IsUUID()
  residentId!: string;

  @IsDateString()
  startDate!: string;

  @IsDateString()
  endDate!: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_PESO_AMOUNT, { message: MAX_PESO_MESSAGE })
  monthlyRent!: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(31)
  dueDay!: number;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;

  /** Whether Leaseting bills this lease's electricity. Left out: the property's default. */
  @IsOptional()
  @IsBoolean()
  billsElectricity?: boolean;

  /** Whether Leaseting bills this lease's water. Left out: the property's default. */
  @IsOptional()
  @IsBoolean()
  billsWater?: boolean;
}
