import { BillType } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsDateString,
  IsEnum,
  IsNumber,
  IsOptional,
  IsPositive,
  IsUUID,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

export class PreviewUtilityRunDTO {
  @IsUUID()
  propertyId!: string;

  /** ELECTRICITY or WATER — the service re-asserts. */
  @IsEnum(BillType)
  type!: BillType;
}

export class UtilityRunRowDTO {
  @IsUUID()
  leaseId!: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  previousReading!: number;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  presentReading!: number;
}

// One monthly meter-reading pass over a property: shared period/rates, one
// row per lease. Exactly one rate source must be given — ratePerUnit
// (Meralco-style ₱/kWh) or totalBillAmount + totalConsumption (Maynilad-style
// derived rate); the service enforces the XOR.
export class CreateUtilityRunDTO {
  @IsUUID()
  propertyId!: string;

  @IsEnum(BillType)
  type!: BillType;

  /** Month being billed, e.g. "2026-07" — becomes the bills' billingPeriod.
   *  Each bill's due date is the tenant's own lease due day in this month, so
   *  utilities fall due alongside rent — no per-run due date to type. */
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

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Max(1)
  whtRate: number = 0;

  /** Direct rate per unit (₱/kWh) — electricity path. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 4 })
  @IsPositive()
  ratePerUnit?: number;

  /** Provider bill total — water path; rate = total ÷ consumption. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @IsPositive()
  totalBillAmount?: number;

  /** Provider bill total consumption (cu.m) — water path. */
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
