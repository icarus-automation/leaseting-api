import { BillType } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsDateString,
  IsEnum,
  IsIn,
  IsNumber,
  IsOptional,
  IsPositive,
  IsUUID,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

import { MAX_PESO_AMOUNT, MAX_PESO_MESSAGE } from '../../../common/constants/peso.const';
import { DEFAULT_UTILITY_TAX_BASIS, UTILITY_TAX_BASES, type UtilityTaxBasis } from '../utility-detail.util';

export class PreviewUtilityRunDTO {
  @IsUUID()
  propertyId!: string;

  @IsEnum(BillType)
  type!: BillType;
}

export class UtilityRunRowDTO {
  @IsOptional()
  @IsUUID()
  leaseId?: string;

  @IsOptional()
  @IsUUID()
  ownershipId?: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  previousReading!: number;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  presentReading!: number;
}

export class CreateUtilityRunDTO {
  @IsUUID()
  propertyId!: string;

  @IsEnum(BillType)
  type!: BillType;

  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'billingMonth must be yyyy-MM' })
  billingMonth!: string;

  @IsDateString()
  periodFrom!: string;

  @IsDateString()
  periodTo!: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Max(1)
  adminFeeRate: number = 0;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Max(1)
  vatRate: number = 0;

  /** What VAT and withholding are charged on: the whole charge (usage plus admin fee) or the admin fee only. */
  @IsOptional()
  @IsIn(UTILITY_TAX_BASES)
  taxBasis: UtilityTaxBasis = DEFAULT_UTILITY_TAX_BASIS;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Max(1)
  whtRate: number = 0;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 4 })
  @IsPositive()
  @Max(MAX_PESO_AMOUNT, { message: MAX_PESO_MESSAGE })
  ratePerUnit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @IsPositive()
  @Max(MAX_PESO_AMOUNT, { message: MAX_PESO_MESSAGE })
  totalBillAmount?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @IsPositive()
  totalConsumption?: number;

  @ArrayNotEmpty()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => UtilityRunRowDTO)
  rows!: UtilityRunRowDTO[];
}
